import { DAY, type UserRow } from '../../auth/auth.js';
import type { LedgerDatabase } from '../../db.js';
import { dayStart } from '../dashboard/dashboard.js';
import { accountUserSql, resolveAccountId } from '../../auth/account-identity.js';
import { latestAccountStats } from '../account/account-stats-cache.js';
import { captureAccountRead } from '../publish/publication-review.js';
import { currentStatsAccountIds, publishingAccounts } from '../publish/publish-accounts.js';
import { workspacePublishDay } from '../publish/publish-day.js';
import { repeatPublishLock, workspaceRepeats } from '../publish/publish-repeats.js';
import { readReviewMarks } from '../review/review-marks.js';
import { groupHotRanking } from '../hot/hot-ranking.js';
import { videoDataRewriteSource } from '../video/video-data.js';
import { titledVideos } from '../video/video-names.js';
import { workspaceDeliveries } from '../workspace/workspace-delivery.js';
import { attachWorkspaceFilterData, type WorkspaceFilterItemSource } from '../workspace/workspace-filter-data.js';
import { workspaceEditingQueue } from '../workspace/workspace-editing-queue.js';
import { workspaceQihaoSlotRef } from '../workspace/workspace-revisions.js';
import { workspaceVideoLabels } from '../../../shared/workspace/folder-label.js';
import { dedupFileProduct } from '../../../shared/workspace/product-guess.js';
import type { PublishDraft } from '../../../shared/publish/publish-draft.js';

const emptyImage =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='640'/%3E";
const dateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
}).format;

function readProductCatalog(db: LedgerDatabase, user: UserRow) {
  const params = { group: user.group_id, demo: user.demo };
  const names = db.prepare(`
    SELECT DISTINCT v.product name FROM users u CROSS JOIN videos v INDEXED BY videos_workspace_product
      ON v.user_id=u.id WHERE u.group_id=@group AND u.demo=@demo AND v.demo=@demo
    UNION SELECT product name FROM product_aliases WHERE group_id=@group AND demo=@demo
    UNION SELECT s.product name FROM product_shots s JOIN users u ON u.id=s.user_id
      WHERE u.group_id=@group AND u.demo=@demo AND s.demo=@demo
    UNION SELECT name FROM library_products WHERE demo=@demo AND deleted_at IS NULL ORDER BY name
  `).pluck().all(params).filter(Boolean) as string[];
  const aliases = db.prepare(`
    SELECT alias,product FROM (
      SELECT alias,product,0 priority FROM product_aliases WHERE group_id=@group AND demo=@demo
      UNION ALL SELECT a.alias,p.name product,1 priority FROM library_product_aliases a
        JOIN library_products p ON p.id=a.product_id WHERE p.demo=@demo AND p.deleted_at IS NULL
    ) GROUP BY alias,product ORDER BY length(alias) DESC,alias,MIN(priority),product
  `).all(params) as { alias: string; product: string }[];
  return { names, aliases };
}
function productChoice(name: string) {
  const text = name.normalize('NFKC').trim().replace(/[‐‑‒–—﹘﹣－]/gu, '-');
  return text !== "流量视频" && !/^(?:待识别[-－—]|待选产品)/u.test(text) &&
    !/^(?:\d{4}[-.]\d{1,2}[-.]\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\.\d{1,2})$/u.test(text) &&
    !/^\d{1,2}\.\d{1,2}\s*-/u.test(text) &&
    !/\p{Script=Han}\s*-\s*\p{Script=Han}/u.test(text) && text.split('-').length < 3;
}

const STALLED_PUBLISH_REASON = '上次发到一半停了，先去视频号看看；手动发了或不要了，可以收掉';
const ACTIVE_PUBLISH_REASON = '好麦正在发这条';
// 好麦先登记成片，再报 ready 事件。这两个回执之间，文件编号和成品命名已经可用。
function dedupOutput(line:string,fileKey:string|undefined,filename:string|undefined){
  return line==='dedup'||line==='autoedit'&&fileKey?.startsWith('make:')===true&&/[-\s]去重(?:[a-f]|\d{1,2})(?:\(\d+\))?\.mp4$/iu.test(filename||'');
}
// Editing the original changes the source of every repeat. A repeat edits only its own metadata.
const originalMetadataLockSql = (video:string) => `SELECT CASE WHEN p.result='failed' THEN 'uncertain' ELSE p.result END AS lock
  FROM publish_items p WHERE p.video_id=${video} AND (p.result IN ('pending','scheduled','published','uncertain') OR (p.result='failed' AND p.not_started=0))
  ORDER BY CASE p.result WHEN 'failed' THEN 1 WHEN 'uncertain' THEN 1 WHEN 'pending' THEN 2 WHEN 'scheduled' THEN 3 ELSE 4 END LIMIT 1`;

function activePendingJobs(db: LedgerDatabase, userId: string, at: number) {
  const cutoff = at - 30 * 60_000;
  const jobs = db.prepare(`
    WITH pending_jobs AS (
      SELECT DISTINCT j.id, j.created_at FROM publish_jobs j
      JOIN publish_items p ON p.job_id=j.id
      WHERE j.user_id=? AND p.result='pending'
    )
    SELECT DISTINCT j.id FROM pending_jobs j JOIN publish_items p ON p.job_id=j.id
    WHERE p.updated_at>=? OR EXISTS (
      SELECT 1 FROM video_events e
      WHERE e.video_id=p.video_id AND e.received_at>=j.created_at AND e.received_at>=?
        AND e.type IN ('queued','publishing','scan_required','publication_result')
    )
  `).all(userId, cutoff, cutoff) as {id: string}[];
  return new Set(jobs.map(job => job.id));
}

function publishWorkResult(row: {result: string; jobId: string}, activeJobs: ReadonlySet<string>) {
  return row.result === 'pending' && !activeJobs.has(row.jobId) ? 'stalled' : row.result;
}

function discardBlock(results: readonly string[]) {
  if (results.includes('scheduled')) return '这条已经定时，先去视频号撤掉';
  if (results.includes('pending')) return ACTIVE_PUBLISH_REASON;
  return '';
}

// A staff view projects committed business data without entering the employee's polling or recovery path.
export function readStaffWorkspace(db: LedgerDatabase, user: UserRow, now: number) {
  const accounts = db.prepare(`
    SELECT a.id,a.name,COALESCE(h.is_original,1) isOriginal,COALESCE(h.comment_selection,0) commentSelection
    FROM accounts a LEFT JOIN account_habits h ON h.account_id=a.id
    WHERE a.demo=? AND ${accountUserSql()} ORDER BY a.rowid
  `).all(user.demo,user.id,user.id).map((account: any) => ({
    ...account, accountRead: captureAccountRead(db,account.id,now),
  }));
  const today = dayStart(now), accountIds=accounts.map(a=>a.id);
  const readAccountIds=currentStatsAccountIds(db,user);
  const repeats = workspaceRepeats(db,user,today);
  const repeatedWorks = new Set((db.prepare(`SELECT p.account_id,p.external_id
    FROM workspace_publish_repeats r JOIN publish_items p ON p.repeat_id=r.id
    WHERE r.user_id=? AND p.external_id IS NOT NULL`).all(user.id) as {account_id:string;external_id:string}[])
    .map(row=>JSON.stringify([row.account_id,row.external_id])));
  // Seek once per work instead of loading and sorting every historical snapshot.
  // The unique (account_id,external_id,captured_at) key makes timestamp ties impossible.
  // Keep partition order: the first account/work for a video supplies its item counters.
  const stats = latestAccountStats(db,now,accountIds);
  const statByVideo = new Map<string, (typeof stats)[number]>();
  for (const stat of stats) {
    if (repeatedWorks.has(JSON.stringify([stat.account_id,stat.external_id]))) continue;
    if (stat.video_id !== null && !statByVideo.has(stat.video_id)) statByVideo.set(stat.video_id, stat);
  }
  const scheduled = db
    .prepare(
      "SELECT p.video_id,p.scheduled_at,p.repeat_id FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.result='scheduled'",
    )
    .all(user.id) as {video_id:string;scheduled_at:number;repeat_id:string|null}[];
  const scheduleByVideo = new Map<string, (typeof scheduled)[number]>();
  for (const item of scheduled) {
    if (!item.repeat_id&&!scheduleByVideo.has(item.video_id)) scheduleByVideo.set(item.video_id, item);
  }
  const jobRecords = db.prepare(`
    SELECT p.video_id videoId,p.repeat_id repeatId,p.result,p.job_id jobId
    FROM publish_jobs j JOIN publish_items p ON p.job_id=j.id
    WHERE j.user_id=? AND (p.result IN ('scheduled','pending','uncertain')
      OR (p.result='published' AND p.external_id IS NULL) OR (p.result='failed' AND p.not_started=0))
  `).all(user.id) as { videoId: string; repeatId: string | null; result: string; jobId: string }[];
  const activeJobs = activePendingJobs(db, user.id, now);
  const publishResults = new Map<string, string[]>();
  for (const record of jobRecords) {
    const rowId=record.repeatId||record.videoId;
    const results = publishResults.get(rowId) || [];
    results.push(record.result==='failed'?'uncertain':publishWorkResult(record, activeJobs));
    publishResults.set(rowId, results);
  }
  const raw = db
    .prepare(
      `SELECT v.*,a.name account,s.file_key,s.filename,s.origin,s.product_confirmed,
        CASE WHEN v.status='ready' THEN (${originalMetadataLockSql('v.id')}) END metadata_lock,
        CASE WHEN json_valid(s.source_json) THEN s.source_json END source_json,s.created_at source_created_at,d.draft_json,r.new_video_id recut_video_id
      FROM videos v LEFT JOIN accounts a ON a.id=v.account_id AND a.demo=v.demo LEFT JOIN source_files s ON s.video_id=v.id AND s.demo=v.demo
      LEFT JOIN workspace_publish_drafts d ON d.video_id=v.id AND d.user_id=v.user_id
      LEFT JOIN editing_recuts r ON r.old_video_id=v.id AND r.replaced_at IS NULL
      WHERE v.user_id=? AND v.demo=? AND v.merged_into_video_id IS NULL AND v.status!='discarded' AND
        (v.status!='published' OR v.published_at>=? OR EXISTS (
          SELECT 1 FROM json_each(?) ids WHERE ids.value=v.id))
        AND (v.status<>'ready' OR ${workspaceQihaoSlotRef} IS NULL OR EXISTS(
          SELECT 1 FROM qihao_slots q WHERE q.id=${workspaceQihaoSlotRef}
            AND q.day=? AND q.status='planned'))
      ORDER BY v.submitted_at DESC,v.id`,
    )
    .all(user.id, user.demo, today,JSON.stringify([...new Set(repeats.map(row=>row.video_id))]),today) as any[];
  const queueStates = workspaceEditingQueue(db,user.id,now);
  const deliveries = workspaceDeliveries(db,user.id);
  const catalog=readProductCatalog(db,user);
  const publishedCatalog={names:catalog.names.filter(productChoice),aliases:catalog.aliases};
  const accountNames=accounts.map(account=>account.name);
  const {rows,baseNames}=titledVideos(db,raw);
  const sourcesByVideoId=new Map<string,WorkspaceFilterItemSource>();
  const items = rows.map((v) => {
    const queue=queueStates.get(v.id);
    const draft = v.status === "in_jianying" && v.imported_at === null;
    const source = v.source_json ? JSON.parse(v.source_json) : {};
    sourcesByVideoId.set(v.id,{
      filename:v.filename,
      talentId:source.talentId,
      talent:source.talent,
      makeJobId:source.makeJobId,
      qihaoTalentId:source.qihao?.made?.talentId,
    });
    const timed = scheduleByVideo.get(v.id),
      sample = statByVideo.get(v.id);
    const results = publishResults.get(v.id) || [];
    const publishing = results.includes('pending');
    const publishStalled = !publishing && results.includes('stalled');
    const publishLock = publishing || publishStalled ? 'pending' : results.includes('uncertain') ? 'uncertain' : null;
    const product=v.product_confirmed===0?'':v.product;
    const dedup=dedupOutput(v.line,v.file_key,v.filename);
    const reviewDedup=dedup&&v.status==='ready'&&!timed&&!publishLock&&!source.traffic;
    const fileProduct=reviewDedup&&product
      ? dedupFileProduct(v.filename||'',source.folderName||'',product,publishedCatalog,accountNames,v.copy,source.reviewedDedupProduct===product):undefined;
    const dedupProductReview=reviewDedup&&(!product||fileProduct!==undefined&&fileProduct!==product);
    return {
      id: v.id,
      ...(v.status==='published'&&v.published_at<today?{repeatSourceOnly:true}:{}),
      title: v.title, displayName: v.title, namingInput: v.namingInput, taskId:v.taskId,
      line: dedup?'dedup':v.line,
      parentVideoIds: JSON.parse(v.parent_video_ids || "[]"),
      makeInfo: JSON.parse(v.make_info || "{}"),
      st:
        timed || v.status === "published"
          ? "done"
          : ({ making: "make", ready: "pub", in_jianying: "jy" } as any)[
              v.status
            ],
      ...(v.origin==='submit'?{editingSubmission:true}:{}),
      ...(v.recut_video_id?{recutVideoId:v.recut_video_id}:{}),
      ...(queue ? {editingQueueState:queue.state,
        ...(queue.state==='awaiting_receipt'?{submitterId:user.id,submitterName:user.name,queueRequestedAt:queue.requestedAt,localSubmittedAt:queue.localSubmittedAt}:{}),
        ...(queue.state==='returned'||queue.state==='stuck'?{editingQueueReason:queue.reason}:{})} : {}),
      coverPath: v.cover_path,
      img: v.status === "making" ? v.cover_path || "" : draft ? source.draftThumbnail || v.cover_path || emptyImage : v.cover_path || source.qihao?.coverUrl || emptyImage,
      draft,
      delivery: deliveries.get(v.id) || 'draft',
      submittedAt: v.submitted_at,
      importedAt: v.imported_at,
      // 1.2.21: when the 剪辑 finished (ms); the page counts DRAFT_KEEP_DAYS from it for 「导入剪映」.
      completedAt: v.status === "making" ? null : (v.completed_at ?? v.ready_at ?? null),
      video: v.status === "making" ? "" : v.preview_path || "",
      account: v.account || "",
      accountId: v.account_id,
      talentId: undefined as string | undefined,
      product: dedupProductReview?'':product,
      ...(dedupProductReview?{dedupProductReview:true}:{}),
      traffic: source.traffic === true,
      ...(source.qihao?.slotId?{qihao:source.qihao}:{}),
      makeJobId: source.makeJobId,
      clean: source.clean,
      subtitles: source.subtitles,
      subtitleBurned: source.subtitleBurned,
      generatedOrigin: source.generatedOrigin,
      cartRequiresChoice: source.cartRequiresChoice === true,
      source: timed
        ? "定时"
        : v.status === "in_jianying"
          ? draft ? "草稿" : "剪映里"
          : v.status === "published"
            ? "已发"
            : v.status === "making"
                ? queue?.state==='queued' ? "排队" : queue?.state==='awaiting_import' ? "待导入" : queue?.state==='returned' ? "退回" : "正在做"
              : v.line === "dedup" ? "去重" : v.line === "remix" ? "混剪" : source.generatedOrigin === 'clone' ? '复刻' : source.generatedOrigin === 'ai-write' ? 'AI 写' : v.origin === "folder"
                ? "文件夹"
                : "成片",
      dur: v.duration
        ? Math.floor(v.duration / 60) +
          ":" +
          String(Math.round(v.duration % 60)).padStart(2, "0")
        : "",
      desc: v.copy.slice(0, 2000),
      publishDescription: typeof source.publishDescription === 'string' ? source.publishDescription : undefined,
      ...(v.draft_json?{publishDraft:JSON.parse(v.draft_json) as PublishDraft}:{}),
      script: v.copy,
      file: v.filename || "",
      fromFolder: v.origin === "folder",
      folderAddedAt: source.folderAddedAt ?? (v.origin === "folder" ? v.source_created_at : undefined),
      folderName: (v.origin === "folder" || source.folderAddedAt) && typeof source.folderName === "string" ? source.folderName : undefined,
      publishLock: v.recut_video_id?'recut':publishLock,
      publishMetadataLock: v.metadata_lock,
      duration: v.duration,
      publishStalled,
      publishLockReason: v.recut_video_id?'正在按新要求重剪':publishing ? ACTIVE_PUBLISH_REASON : publishStalled ? STALLED_PUBLISH_REASON
        : publishLock === 'uncertain' ? '好麦没收到明确的发表结果，视频号可能已经发出' : '',
      discardBlock: discardBlock(results),
      pct: 0,
      note: "",
      sel: false,
      when: timed
        ? "定时 · " + dateTime(timed.scheduled_at)
        : v.published_at
          ? dateTime(v.published_at) + " 已发"
          : "",
      plays: sample ? sample.plays.toLocaleString("en-US") : "—",
      likes: sample ? sample.likes.toLocaleString("en-US") : "—",
    };
  });
  const byStatus=new Map<string,number[]>();
  for(const [index,item] of items.entries()){
    let positions=byStatus.get(item.st);
    if(!positions){positions=[];byStatus.set(item.st,positions);}
    positions.push(index);
  }
  for(const positions of byStatus.values()){
    const names=workspaceVideoLabels(positions.map(index=>items[index]),positions.map(index=>baseNames[index]));
    positions.forEach((index,offset)=>{items[index].displayName=names[offset];});
  }
  const itemsById=new Map(items.map(item=>[item.id,item]));
  const publishRepeats=repeats.flatMap(row=>{
    const base=itemsById.get(row.video_id);
    if(!base)return [];
    const metadata=JSON.parse(row.metadata_json);
    const done=row.result==='published'||row.result==='scheduled';
    const lock=repeatPublishLock(row);
    const publishStalled=lock==='pending'&&!activeJobs.has(row.job_id!);
    const accountId=done||lock?row.account_id:metadata.accountId??null;
    const account=done||lock?row.account:accountId?db.prepare('SELECT name FROM accounts WHERE id=? AND demo=?').pluck().get(resolveAccountId(db,accountId),user.demo):'';
    return [{...base,...metadata,
      id:row.id, sourceVideoId:base.id, repeatSourceOnly:false, accountId,account:account||'',
      publishDescription:done?row.description:metadata.publishDescription??base.publishDescription,
      publishDraft:JSON.parse(row.draft_json), publishLock:lock,publishMetadataLock:lock,
      publishStalled,
      publishLockReason:publishStalled?STALLED_PUBLISH_REASON:lock==='pending'?ACTIVE_PUBLISH_REASON:lock==='uncertain'?'好麦没收到明确的发表结果，视频号可能已经发出':'',
      st:done?'done':'pub', source:row.result==='scheduled'?'定时':done?'已发':base.source,
      when:row.result==='scheduled'&&row.scheduled_at?'定时 · '+dateTime(row.scheduled_at):row.published_at?dateTime(row.published_at)+' 已发':'',
      plays:row.plays?.toLocaleString('en-US')??'—', likes:row.likes?.toLocaleString('en-US')??'—',
      publicationId:row.publication_id, externalId:row.external_id, scheduledAt:row.scheduled_at,
    }];
  });
  const todayDrafts = db.prepare(`
    SELECT COALESCE(sum(json_extract(state_json,?)),0) FROM conversations
    WHERE user_id=? AND demo=? AND json_extract(state_json,'$.hiddenAt') IS NULL
  `).pluck().get('$.draftDays."' + today + '"', user.id, user.demo) as number;
  const countPublished = db.prepare(`SELECT COUNT(DISTINCT COALESCE(i.repeat_id,p.video_id))
    FROM publications p JOIN videos v ON v.id=p.video_id LEFT JOIN publish_items i ON i.publication_id=p.client_publication_id
    WHERE v.user_id=? AND p.result='published' AND p.published_at>=? AND p.published_at<? AND p.published_at<=?`).pluck();
  const todayPublished = countPublished.get(user.id,today,today+DAY,now) as number;
  const series = Array.from({ length: 7 }, (_, k) => {
    const start = today - (6 - k) * DAY,
      ss = stats.filter(
        (s) => s.published_at >= start && s.published_at < start + DAY,
      );
    return {
      plays: ss.reduce((t, s) => t + s.plays, 0),
      likes: ss.reduce((t, s) => t + s.likes, 0),
      shares: ss.reduce((t, s) => t + s.shares, 0),
      pub: countPublished.get(user.id,start,start+DAY,now),
    };
  });
  // The normal workspace signs private avatar URLs. No signed URL is issued for a staff view.
  const filterData = attachWorkspaceFilterData(db, {
    demo: user.demo,
    items,
    publishRepeats,
    sourcesByVideoId,
  });
  const reviewMarks = readReviewMarks(db,user.id);
  const readyIds: string[] = [], reviewed: {id:string; markedAt:number; submittedAt:number}[] = [];
  for (const item of items) {
    if (item.st!=='pub') continue;
    const markedAt = reviewMarks.markedAt?.[item.id];
    if (markedAt === undefined) readyIds.push(item.id);
    else reviewed.push({id:item.id,markedAt,submittedAt:item.submittedAt});
  }
  return {
    now,
    items,
    publishRepeats,
    reviewMarks,
    reviewQueue:{readyIds,reviewed,readyCount:readyIds.length,reviewedCount:reviewed.length},
    accounts,
    filterData,
    hot: user.demo ? [] : groupHotRanking(db,user,now),
    catalog: {...publishedCatalog, recognitionNames: catalog.names},
    publishAccounts: publishingAccounts(db,user),
    publishCommentSelection: 1,
    statsAccountIds:readAccountIds,
    videoDataAccountIds:readAccountIds,
    todayDrafts,
    todayPublished,
    publishDay:workspacePublishDay(db,user.id,today,now,scheduled.reduce<number|null>((next,row)=>row.scheduled_at>now?Math.min(next??Infinity,row.scheduled_at):next,null)),
    stats: {
      plays: series.reduce((t, s) => t + s.plays, 0),
      likes: series.reduce((t, s) => t + s.likes, 0),
      shares: series.reduce((t, s) => t + s.shares, 0),
      series,
    },
    assignments: db
      .prepare(
        "SELECT a.id,a.video_id videoId,a.note,a.created_at createdAt FROM assignments a WHERE a.assignee_id=? ORDER BY a.created_at DESC",
      )
      .all(user.id).map((a:any)=>({...a,source:videoDataRewriteSource(db,user,now,a.videoId)??null})),
  };
}
