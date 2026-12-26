import {permissionFlags} from '../../auth/permission-flags.js';
import {workspaceDeliveries} from './workspace-delivery.js';
import {attachWorkspaceFilterData,type WorkspaceFilterItemSource} from './workspace-filter-data.js';
import {workspaceEditingQueue} from './workspace-editing-queue.js';
import {readReviewMarks,saveReviewMarks} from '../review/review-marks.js';
import {publishDraftPatch,type PublishDraft} from '../../../shared/publish/publish-draft.js';
import {libraryProduct} from '../library/library-domain.js';
import {readClonePriceReview} from '../clone/clone-price-review.js';
import {rewriteCloneLines,sourceLines as cloneSourceLines} from '../clone/clone-lines.js';
import {perfEnabled} from '../perf/perf.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import {accountUserSql,isAccountUser,resolveAccountId} from '../../auth/account-identity.js';
import { aliasLooksWrong } from "../../../shared/workspace/product-word.js";
import {dedupFileProduct} from '../../../shared/workspace/product-guess.js';
import {sameProduct} from '../../../shared/product-names.js';
import { refreshCommentSelectionHabit } from '../../utils/comment-selection.js';
import type { FastifyInstance, FastifyRequest } from "fastify";
import {videoDataRewriteSource} from '../video/video-data.js';
import { randomUUID, createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { ApiError, audit, DAY, getUser, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import {digitalHumanEnabled,videoPreviewEnabled,type Config} from "../../infra/config.js";
import {signStableImage,signVideoPlay,videoPreviewLookup} from '../video/video-preview-storage.js';
import { dayStart } from "../dashboard/dashboard.js";
import {groupHotRanking, hotRanking, hotThreshold, hotPreviewLookup, requestHotPreviews, visibleHot} from '../hot/hot-ranking.js';
import {registerHotRemovals} from '../hot/hot-removals.js';
import { projectVideo, invalidateChangedPreview } from "../ingest/ingest.js";
import {
  fileReference,
  type FolderRegistrationSkip,
  uuid,
  chatAction,
  modelResultAction,
  publishingPlan,
} from "../../../shared/workspace/workspace.js";
import { MockEditorialProvider, checkDraft, type Draft } from "../ai/editorial.js";
import { RelayClient,memberAiFailure } from "../ai/ai-client.js";
import { AiSettingsStore, beijingDay } from "../ai/ai-settings.js";
import { RelayEditorialProvider, productOutput, withImages } from "../ai/relay-editorial.js";
import { PRODUCT } from "../ai/editorial-prompts.js";
import {editorialProduct,submitProduct} from '../../../shared/editorial-product.js';
import {assertQihaoRegistration,checkQihaoPublish,registerQihaoMade} from '../qihao/qihao.js';
import {NativeModelRequired,requireAiBridge,requireNativeAiRequest,type NativeAiOperation} from '../ai/native-ai.js';

import { eventBatch } from "../../../shared/workspace/ingest.js";
import { productLink } from "../../../shared/publish/publication.js";
import {publishingAccount,publishingAccounts,currentStatsAccountIds} from '../publish/publish-accounts.js';
import {beginPublishAttempt,preparePublish,recheckPublishIntro,missingPublishIntroObject,recoverPublishAttempt,failUnstarted,recoverNeverPrepared,publishIntroMismatch,hasRemotePrepare,introDeviceSupports,introUnavailable,failPublishIntro,failPublishPreflight,hasQihaoPublishSession} from '../publish/publish-start.js';
import {publishScheduleProblem} from '../../../shared/publish-schedule.js';
import {failedNeedsReview,platformIdentityAvailable} from '../publish/publication-capture.js';
import {canConfirmAbsent,captureCheckProblem,confirmAbsent,legacyCaptureDevice,recordCaptureCheck,captureAccountRead,publicationAutoCheck} from '../publish/publication-review.js';
import {titledVideos} from '../video/video-names.js';
import {folderFileStem, workspaceVideoLabels} from '../../../shared/workspace/folder-label.js';
import {workspacePublishDay} from '../publish/publish-day.js';
import {editableRepeat,ownedRepeat,repeatCreation,repeatPublishLock,updateRepeatMetadata,workspaceRepeats} from '../publish/publish-repeats.js';
import {benchmarkRow} from '../benchmark/benchmark-domain.js';
import {workspacePoll} from './workspace-poll.js';
import {workspaceCatalogKeys,workspaceIntroKeys,workspaceQihaoSlotRef,workspaceRevisionReader} from './workspace-revisions.js';
import {introEnabled,introPayload,introList,introTalentPortrait,rankIntroChoices,suggestIntro,findIntro,requireSelectableIntro,recordIntroUse,introClientVersion} from '../intro/intros.js';
import {introProductCatalog} from '../intro/intro-products.js';
import {fixedIntroForVideo,introAllowed,introTalentError,introTalentResolver} from '../intro/intro-talent.js';
import {INTRO_ERRORS,WORKSPACE_INTRO_BATCH_SIZE,introError,supportsIntro,type IntroContextResult} from '../../../shared/intro.js';

import {ACTIVE_PUBLISH_REASON, STALLED_PUBLISH_REASON, activePendingJobs, chatDto, chatVisibleSql, dateTime, dedupOutput, discardBlock, emptyImage, groupHot, links, originalMetadataLockSql, productCatalog, productChoice, publishWorkResult} from './domain.js';
export function getWorkspace(
  db: LedgerDatabase,
  config: Config,
  user: UserRow,
  now: number,
) {
  recoverNeverPrepared(db,user,now);
  const accounts = db
    .prepare(
      `SELECT a.id,a.name,COALESCE(h.is_original,1) isOriginal,COALESCE(h.comment_selection,0) commentSelection FROM accounts a LEFT JOIN account_habits h ON h.account_id=a.id WHERE ${accountUserSql()} ORDER BY a.rowid`,
    )
    .all(user.id,user.id) as any[];
  const accountReads=new Map(accounts.map(account=>[account.id,captureAccountRead(db,account.id,now)]));
  for(const account of accounts)account.accountRead=accountReads.get(account.id);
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
      "SELECT p.*,j.rename_after FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.result='scheduled'",
    )
    .all(user.id) as {video_id:string;scheduled_at:number;repeat_id:string|null}[];
  const scheduleByVideo = new Map<string, (typeof scheduled)[number]>();
  for (const item of scheduled) {
    if (!item.repeat_id&&!scheduleByVideo.has(item.video_id)) scheduleByVideo.set(item.video_id, item);
  }
  const jobRecords = db.prepare(
    "SELECT p.publication_id publicationId,p.account_id accountId,p.video_id videoId,p.repeat_id repeatId,p.scheduled_at scheduledAt,p.description,p.result,p.short_title shortTitle,p.job_id jobId,p.external_id externalId,p.published_at publishedAt,p.not_started notStarted,p.updated_at updatedAt FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND (p.result IN ('scheduled','pending','uncertain') OR (p.result='published' AND p.external_id IS NULL) OR (p.result='failed' AND p.not_started=0)) ORDER BY p.updated_at DESC",
  ).all(user.id) as any[];
  const activeJobs = activePendingJobs(db, user.id, now);
  const publishResults = new Map<string, string[]>();
  for (const record of jobRecords) {
    const rowId=record.repeatId||record.videoId;
    const results = publishResults.get(rowId) || [];
    results.push(record.result==='failed'?'uncertain':publishWorkResult(record, activeJobs));
    publishResults.set(rowId, results);
  }
  const pendingRecords = jobRecords.map(({jobId, ...record}:any) => {
    const item={result:record.result,job_id:jobId,publication_id:record.publicationId,video_id:record.videoId,
      account_id:record.accountId,scheduled_at:record.scheduledAt,external_id:record.externalId,not_started:record.notStarted,updated_at:record.updatedAt};
    return {...record,...publicationAutoCheck(db,item,now,accountReads.get(item.account_id)),canConfirmAbsent:canConfirmAbsent(db,item,now)};
  });
  const raw = db
    .prepare(
      `SELECT v.*,a.name account,s.file_key,s.filename,s.folder_ref,s.origin,s.product_confirmed,
        CASE WHEN v.status='ready' THEN (${originalMetadataLockSql('v.id')}) END metadata_lock,
        CASE WHEN json_valid(s.source_json) THEN s.source_json END source_json,s.created_at source_created_at,d.draft_json,r.new_video_id recut_video_id
      FROM videos v LEFT JOIN accounts a ON a.id=v.account_id LEFT JOIN source_files s ON s.video_id=v.id
      LEFT JOIN workspace_publish_drafts d ON d.video_id=v.id AND d.user_id=v.user_id
      LEFT JOIN editing_recuts r ON r.old_video_id=v.id AND r.replaced_at IS NULL
      WHERE v.user_id=? AND v.merged_into_video_id IS NULL AND v.status!='discarded' AND
        (v.status!='published' OR v.published_at>=? OR EXISTS (
          SELECT 1 FROM json_each(?) ids WHERE ids.value=v.id))
        AND (v.status<>'ready' OR ${workspaceQihaoSlotRef} IS NULL OR EXISTS(
          SELECT 1 FROM qihao_slots q WHERE q.id=${workspaceQihaoSlotRef}
            AND q.day=? AND q.status='planned'))
      ORDER BY v.submitted_at DESC,v.id`,
    )
    .all(user.id, today,JSON.stringify([...new Set(repeats.map(row=>row.video_id))]),today) as any[];
  const queueStates = workspaceEditingQueue(db,user.id,now);
  const deliveries = workspaceDeliveries(db,user.id);
  const catalog=productCatalog(db,user);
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
      fileKey: v.file_key || v.id,
      folderRef: v.folder_ref || "",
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
    const account=done||lock?row.account:accountId?db.prepare('SELECT name FROM accounts WHERE id=?').pluck().get(resolveAccountId(db,accountId)):'';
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
  const chats = db
    .prepare(
      `SELECT * FROM conversations WHERE user_id=? AND ${chatVisibleSql} ORDER BY updated_at DESC,id`,
    )
    .all(user.id) as any[];
  const hot = groupHot(db, config, user, now);
  const descriptions = Object.fromEntries(
    (
      db
        .prepare(
          "SELECT product,description FROM product_descriptions WHERE user_id=?",
        )
        .all(user.id) as any[]
    ).map((d) => [d.product, d.description]),
  );
  // 兼容旧版本发布记录：还没有产品描述投影的，直接取最后成功的一条。
  for (const p of db
    .prepare(
      "SELECT v.product,p.description FROM publications p JOIN videos v ON v.id=p.video_id WHERE v.user_id=? AND p.result='published' ORDER BY p.published_at DESC",
    )
    .all(user.id) as any[])
    if (!descriptions[p.product] && p.description)
      descriptions[p.product] = p.description;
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
  const knownFiles = db
    .prepare(
      "SELECT s.file_key fileKey,v.account_id accountId,v.status,json_type(s.source_json,'$.traffic')='true' traffic FROM source_files s JOIN videos v ON v.id=s.video_id WHERE s.user_id=?",
    )
    .all(user.id).map((row: any) => ({...row, traffic: row.traffic === 1}));
  const publishAccounts=publishingAccounts(db,user);
  const libraryRoot = user.group_id
    ? (db.prepare("SELECT library_root FROM groups WHERE id=?").get(user.group_id) as { library_root: string } | undefined)?.library_root.trim() ?? ""
    : "";
  const avatarUrls = new Map<string, string>();
  const filterData = attachWorkspaceFilterData(db, {
    demo: user.demo,
    items,
    publishRepeats,
    sourcesByVideoId,
    signAvatar: config.videoStorage ? (image) => {
      if (!avatarUrls.has(image)) avatarUrls.set(image, signStableImage(config.videoStorage!, image, now));
      return avatarUrls.get(image)!;
    } : undefined,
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
    hot,
    catalog: {...publishedCatalog, recognitionNames: catalog.names},
    publishAccounts,
    publishCommentSelection: 1,
    statsAccountIds:readAccountIds,
    videoDataAccountIds:readAccountIds,
    links: links(db, user),
    descriptions,
    chats: chats.filter(c=>JSON.parse(c.state_json).cards.length).slice(0,20).map((c) => chatDto(db, c)),
    todayDrafts: chats.reduce((n,c)=>n+(JSON.parse(c.state_json).draftDays?.[String(today)] || 0),0),
    todayPublished,
    publishDay:workspacePublishDay(db,user.id,today,now,scheduled.reduce<number|null>((next,row)=>row.scheduled_at>now?Math.min(next??Infinity,row.scheduled_at):next,null)),
    knownFiles,
    pendingRecords,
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
    config: {
      perfEnabled: perfEnabled(db),
      enableVideoDownload: config.enableVideoDownload,
      enableVideoReport: config.enableVideoReport,
      modelProvider: config.modelProvider,
      enableMock: !!user.demo,
      enableMake: true,
      unifiedNaming: 1,
      enableDigitalHuman: digitalHumanEnabled(config,user.phone),
      // The empty string preserves the existing host contract.
      libraryRoot,
      libraryRootConfigured: libraryRoot !== "",
    },
  };
}
