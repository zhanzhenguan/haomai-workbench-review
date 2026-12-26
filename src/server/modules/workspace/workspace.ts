import {permissionFlags} from '../../permission-flags.js';
import {workspaceDeliveries} from './workspace-delivery.js';
import {attachWorkspaceFilterData,type WorkspaceFilterItemSource} from './workspace-filter-data.js';
import {workspaceEditingQueue} from './workspace-editing-queue.js';
import {readReviewMarks,saveReviewMarks} from '../../review-marks.js';
import {publishDraftPatch,type PublishDraft} from '../../../shared/publish-draft.js';
import {libraryProduct} from '../../library-domain.js';
import {readClonePriceReview} from '../../clone-price-review.js';
import {rewriteCloneLines,sourceLines as cloneSourceLines} from '../../clone-lines.js';
import {perfEnabled} from '../../perf.js';
import {latestAccountStats} from '../../account-stats-cache.js';
import {accountUserSql,isAccountUser,resolveAccountId} from '../../account-identity.js';
import { aliasLooksWrong } from "../../../shared/product-word.js";
import {dedupFileProduct} from '../../../shared/product-guess.js';
import {sameProduct} from '../../../shared/product-names.js';
import { refreshCommentSelectionHabit } from '../../comment-selection.js';
import type { FastifyInstance, FastifyRequest } from "fastify";
import {videoDataRewriteSource} from '../../video-data.js';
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
import { ApiError, audit, DAY, getUser, type UserRow } from "../../auth.js";
import type { LedgerDatabase } from "../../db.js";
import {digitalHumanEnabled,videoPreviewEnabled,type Config} from "../../config.js";
import {signStableImage,signVideoPlay,videoPreviewLookup} from '../../video-preview-storage.js';
import { dayStart } from "../../dashboard.js";
import {groupHotRanking, hotRanking, hotThreshold, hotPreviewLookup, requestHotPreviews, visibleHot} from '../../hot-ranking.js';
import {registerHotRemovals} from '../../hot-removals.js';
import { projectVideo, invalidateChangedPreview } from "../../ingest.js";
import {
  fileReference,
  type FolderRegistrationSkip,
  uuid,
  chatAction,
  modelResultAction,
  publishingPlan,
} from "../../../shared/workspace.js";
import { MockEditorialProvider, checkDraft, type Draft } from "../../editorial.js";
import { RelayClient,memberAiFailure } from "../../ai-client.js";
import { AiSettingsStore, beijingDay } from "../../ai-settings.js";
import { RelayEditorialProvider, productOutput, withImages } from "../../relay-editorial.js";
import { PRODUCT } from "../../editorial-prompts.js";
import {editorialProduct,submitProduct} from '../../../shared/editorial-product.js';
import {assertQihaoRegistration,checkQihaoPublish,registerQihaoMade} from '../../qihao.js';
import {NativeModelRequired,requireAiBridge,requireNativeAiRequest,type NativeAiOperation} from '../../native-ai.js';

import { eventBatch } from "../../../shared/ingest.js";
import { productLink } from "../../../shared/publication.js";
import {publishingAccount,publishingAccounts,currentStatsAccountIds} from '../../publish-accounts.js';
import {beginPublishAttempt,preparePublish,recheckPublishIntro,missingPublishIntroObject,recoverPublishAttempt,failUnstarted,recoverNeverPrepared,publishIntroMismatch,hasRemotePrepare,introDeviceSupports,introUnavailable,failPublishIntro,failPublishPreflight,hasQihaoPublishSession} from '../../publish-start.js';
import {publishScheduleProblem} from '../../../shared/publish-schedule.js';
import {failedNeedsReview,platformIdentityAvailable} from '../../publication-capture.js';
import {canConfirmAbsent,captureCheckProblem,confirmAbsent,legacyCaptureDevice,recordCaptureCheck,captureAccountRead,publicationAutoCheck} from '../../publication-review.js';
import {titledVideos} from '../../video-names.js';
import {folderFileStem, workspaceVideoLabels} from '../../../shared/folder-label.js';
import {workspacePublishDay} from '../../publish-day.js';
import {editableRepeat,ownedRepeat,repeatCreation,repeatPublishLock,updateRepeatMetadata,workspaceRepeats} from '../../publish-repeats.js';
import {benchmarkRow} from '../../benchmark-domain.js';
import {workspacePoll} from './workspace-poll.js';
import {workspaceCatalogKeys,workspaceIntroKeys,workspaceQihaoSlotRef,workspaceRevisionReader} from './workspace-revisions.js';
import {introEnabled,introPayload,introList,introTalentPortrait,rankIntroChoices,suggestIntro,findIntro,requireSelectableIntro,recordIntroUse,introClientVersion} from '../intro/intros.js';
import {introProductCatalog} from '../intro/intro-products.js';
import {fixedIntroForVideo,introAllowed,introTalentError,introTalentResolver} from '../intro/intro-talent.js';
import {INTRO_ERRORS,WORKSPACE_INTRO_BATCH_SIZE,introError,supportsIntro,type IntroContextResult} from '../../../shared/intro.js';

type Guard = (req: FastifyRequest) => Promise<void>;
const emptyImage =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='640'/%3E";
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const dateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
}).format;
function ownVideo(db: LedgerDatabase, user: UserRow, id: string) {
  const video = db
    .prepare("SELECT * FROM videos WHERE id=? AND user_id=?")
    .get(id, user.id) as any;
  if (!video) throw new ApiError(403, "VIDEO_SCOPE", "这条片子不属于你");
  return video;
}
function ownAccount(db: LedgerDatabase, user: UserRow, id: string) {
  const account = db
    .prepare(`SELECT * FROM accounts a WHERE id=? AND ${accountUserSql()}`)
    .get(resolveAccountId(db,id), user.id,user.id) as any;
  if (!account) throw new ApiError(403, "ACCOUNT_SCOPE", "这个号不属于你");
  return account;
}
export function appendWorkspaceEvent(
  db: LedgerDatabase,
  user: UserRow,
  videoId: string,
  type: string,
  data: Record<string, unknown>,
  at: number,
  eventId: string = randomUUID(),
) {
  const old = db
    .prepare(
      "SELECT user_id,payload_json FROM video_events WHERE client_event_id=?",
    )
    .get(eventId) as any;
  if (old) {
    const payload = JSON.parse(old.payload_json);
    if (
      old.user_id !== user.id ||
      payload.video_id !== videoId ||
      payload.type !== type ||
      JSON.stringify(payload.data) !== JSON.stringify(data)
    )
      throw new ApiError(409, "EVENT_CONFLICT", "报数编号冲突");
    return;
  }
  const latest = db
    .prepare(
      "SELECT MAX(occurred_at) t FROM video_events WHERE json_extract(payload_json,'$.video_id')=?",
    )
    .get(videoId) as any;
  if (latest?.t !== null && latest?.t !== undefined)
    at = Math.max(at, latest.t + 1);
  db.prepare(
    "INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    randomUUID(),
    eventId,
    db.prepare("SELECT 1 FROM videos WHERE id=?").get(videoId) ? videoId : null,
    user.id,
    type,
    at,
    at,
    JSON.stringify({
      client_event_id: eventId,
      video_id: videoId,
      occurred_at: at,
      type,
      data,
    }),
    user.demo,
  );
  invalidateChangedPreview(db, videoId, type, at);
  projectVideo(db, videoId, user, at);
}
export function groupHot(
  db: LedgerDatabase,
  config: Config,
  user: UserRow,
  now: number,
) {
  return groupHotRanking(db,user,now);
}
function readProductCatalog(db: LedgerDatabase, user: UserRow) {
  const names = (
    db
      .prepare(
        `SELECT DISTINCT v.product name FROM users u CROSS JOIN videos v INDEXED BY videos_workspace_product ON v.user_id=u.id WHERE u.group_id=?
         UNION SELECT product name FROM product_aliases WHERE group_id=?
         UNION SELECT s.product name FROM product_shots s JOIN users u ON u.id=s.user_id WHERE u.group_id=?
         UNION SELECT name FROM library_products WHERE demo=? AND deleted_at IS NULL ORDER BY name`,
      )
      .all(user.group_id, user.group_id, user.group_id, user.demo) as { name: string }[]
  )
    .map((x) => x.name)
    .filter(Boolean);
  const aliases = db
    .prepare(
      `SELECT alias,product FROM (
         SELECT alias,product,0 priority FROM product_aliases WHERE group_id=?
         UNION ALL SELECT a.alias,p.name product,1 priority FROM library_product_aliases a JOIN library_products p ON p.id=a.product_id WHERE p.demo=? AND p.deleted_at IS NULL
       ) GROUP BY alias,product ORDER BY length(alias) DESC,alias,MIN(priority),product`,
    )
    .all(user.group_id, user.demo) as { alias: string; product: string }[];
  return { names, aliases };
}
type Catalog=ReturnType<typeof readProductCatalog>;
const catalogs=new WeakMap<LedgerDatabase,Map<string,{revision:string;value:Catalog}>>();
function productCatalog(db: LedgerDatabase, user: UserRow):Catalog {
  if(db.inTransaction)return readProductCatalog(db,user);
  let entries=catalogs.get(db);
  if(!entries){entries=new Map();catalogs.set(db,entries);}
  const key=JSON.stringify([user.group_id,user.demo]);
  const revision=workspaceRevisionReader(db)(workspaceCatalogKeys(user.group_id));
  const cached=entries.get(key);
  if(cached?.revision===revision)return cached.value;
  const value=readProductCatalog(db,user);
  if(entries.size>=64)entries.delete(entries.keys().next().value!);
  entries.set(key,{revision,value});
  return value;
}
export function recognizeProduct(
  filename: string,
  catalog: ReturnType<typeof productCatalog>,
) {
  const exact = [...catalog.names]
    .sort((a, b) => b.length - a.length)
    .find((p) => filename.includes(p));
  if (exact) return exact;
  const alias = catalog.aliases.find((a) => filename.includes(a.alias));
  if (alias) return alias.product;
  for (let n = 8; n >= 2; n--) {
    const matches = catalog.names.filter(
      (p) => p.length >= n && filename.includes(p.slice(-n)),
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return "";
  }
  return "";
}
function photos(db: LedgerDatabase, userId: string, product: string) {
  return db
    .prepare(
      "SELECT id,name,product,bytes,mime FROM product_shots WHERE user_id=? AND (product=? OR product IN (SELECT product FROM product_facts WHERE user_id=? AND detected=?)) ORDER BY created_at,id LIMIT 6",
    )
    .all(userId, product, userId, product)
    .map((p: any) => ({ ...p, url: "/api/product-shots/" + p.id }));
}
function productFacts(db:LedgerDatabase,userId:string,product:string) {
  return db.prepare("SELECT detected,facts_json FROM product_facts WHERE user_id=? AND (product=? OR detected=?) ORDER BY CASE WHEN product=? THEN 0 ELSE 1 END,updated_at DESC LIMIT 1").get(userId,product,product,product) as any;
}
// Keep hidden history intact despite the legacy UNIQUE(user_id,source_key,product).
// New rows have their own storage key; the original source identity stays in state.
const chatSourceSql = "COALESCE(json_extract(state_json,'$.sourceKey'),source_key)";
const chatVisibleSql = "json_extract(state_json,'$.hiddenAt') IS NULL";
function chatSource(row:any):string { return JSON.parse(row.state_json).sourceKey || row.source_key; }
function activeChat(db:LedgerDatabase,userId:string,key:string,product?:string,exceptId="") {
  return db.prepare(`SELECT * FROM conversations WHERE user_id=? AND ${chatSourceSql}=? AND ${chatVisibleSql} AND id<>?${product===undefined?'':' AND product=?'} ORDER BY updated_at DESC,id LIMIT 1`)
    .get(userId,key,exceptId,...(product===undefined?[]:[product])) as any;
}
function chatContext(db:LedgerDatabase,userId:string,key:string) {
  return hash(db.prepare(`SELECT id,version,state_json,product,source_product,source_text FROM conversations WHERE user_id=? AND ${chatSourceSql}=? ORDER BY id`).all(userId,key));
}
function chatDto(db: LedgerDatabase, row: any) {
  const state = JSON.parse(row.state_json);
  const product=editorialProduct(row.product),sourceProduct=editorialProduct(row.source_product);
  state.product=editorialProduct(state.product);
  state.msgs=state.msgs.map((m:any)=>({...m,text:typeof m.text==='string'?m.text.replace(/^(仿写|改写) 3 篇 · 原文里的产品 · /,'$1 3 篇 · '):m.text}));
  const known = productFacts(db,row.user_id,row.product);
  const detected=editorialProduct(known?.detected || state.detected || row.product);
  const facts=known ? JSON.parse(known.facts_json) : state.facts || [];
  return {
    id: row.id,
    benchmarkId:row.benchmark_id||null,
    hotId: state.sourceKey || row.source_key,
    product,
    sourceProduct,
    source: row.source_text,
    image: row.source_img,
    coverId: /^\/api\/hot-source-covers\/([\da-f-]{36})$/i.exec(row.source_img)?.[1] || "",
    coverUrl: /^https:\/\//.test(row.source_img) ? row.source_img : "",
    version: row.version,
    state: {...state,detected,facts},
    detected, facts, mode:state.mode, talent:state.talent,
    count:state.cards.length, revisions:state.revisionCount || 0,
    updatedAt:row.updated_at, from:state.from || (row.source_video_id?"group":"text"),
    platform:state.platform || "", author:state.author || "", title:state.title || "",
    shots: photos(db, row.user_id, row.product),
  };
}
function links(db: LedgerDatabase, user: UserRow) {
  const rows = db
    .prepare(
      "SELECT * FROM product_links WHERE user_id=? ORDER BY last_success_at DESC,added_at DESC,id",
    )
    .all(user.id) as any[];
  return {
    common: rows
      .filter(
        (r, i) =>
          r.last_success_at !== null &&
          rows.findIndex(
            (x) => x.product === r.product && x.last_success_at !== null,
          ) === i,
      )
      .map((r) => ({
        id: r.id,
        product: r.product,
        name: r.product,
        url: r.url,
        productName: r.product_name,
        note:
          dateTime(r.last_success_at) +
          " 发成功 · " +
          r.url.replace(/^https?:\/\//, ""),
      })),
    pending: rows
      .filter(
        (r, i) =>
          r.last_success_at === null &&
          rows.findIndex(
            (x) => x.product === r.product && x.last_success_at === null,
          ) === i,
      )
      .map((r) => ({ product: r.product, name: r.product_name, url: r.url })),
  };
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

function recentDiscards(db: LedgerDatabase, user: UserRow, at: number) {
  const rows = db.prepare(`
    SELECT v.id videoId, v.product, s.filename, v.submitted_at submittedAt, e.client_event_id eventId, e.occurred_at at,
      json_extract(e.payload_json,'$.data.reason') reason
    FROM videos v
    JOIN video_events e ON e.rowid=(
      SELECT rowid FROM video_events
      WHERE video_id=v.id AND type IN ('discarded','restored')
      ORDER BY occurred_at DESC,rowid DESC LIMIT 1
    )
    LEFT JOIN source_files s ON s.video_id=v.id
    WHERE v.user_id=? AND v.status='discarded' AND e.type='discarded' AND e.occurred_at>?
      AND json_extract(e.payload_json,'$.data.reason') IN ('manual','unwanted','editing_replaced')
    ORDER BY e.occurred_at DESC,v.id
  `).all(user.id, at - 7 * DAY) as {
    videoId: string; product: string; filename?: string; eventId: string;
    at: number; submittedAt: number | null; reason: 'manual' | 'unwanted' | 'editing_replaced';
  }[];
  return rows.map(row => ({...row, name: folderFileStem(row.filename || '') || row.product}));
}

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
export function registerWorkspace(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  relayClient?: RelayClient,
) {
  const ai = relayClient || new RelayClient(new AiSettingsStore(db,config,now));
  const log = (
    u: UserRow,
    action: string,
    target: string | null,
    detail: unknown = {},
  ) => {
    if (u.role === "admin") audit(db, u, action, target, detail, now());
  };
  app.get("/api/workspace/hot", {preHandler:auth}, async(req,reply)=>{
    const scope=z.enum(['group','company']).default('group').parse((req.query as any).scope);
    const user=req.auth!.user, at=now(), hot=permissionFlags.isolateDemo&&user.demo?[]:scope==='company'?hotRanking(db,at,undefined,undefined,user.id):groupHotRanking(db,user,at);
    requestHotPreviews(db,hot,at,user,config);
    const dto={hot,sharesThreshold:hotThreshold(db),scope};
    const tag='W/"'+createHash('sha1').update(JSON.stringify(dto)).digest('base64url')+'"';
    reply.header('etag',tag).header('cache-control','private, no-cache');
    if(req.headers['if-none-match']===tag)return reply.code(304).send();
    return dto;
  });
  registerHotRemovals(app,db,now,auth);
  app.post('/api/workspace/intros/context',{preHandler:auth},async (req,reply)=>{
    const u=req.auth!.user,enabled=introEnabled(db,req);
    if(!enabled)return {enabled:false,items:[]};
    const hasMode=req.body!==null&&typeof req.body==='object'&&Object.hasOwn(req.body,'mode');
    const input=z.object({
      mode:z.enum(['summary','picker']).optional(),
      items:z.array(z.object({videoId:uuid,repeat:z.literal(true).optional(),accountId:uuid.nullable().optional(),overrideId:uuid.optional()}).strict()).max(hasMode?WORKSPACE_INTRO_BATCH_SIZE:2000),
    }).strict().parse(req.body);
    const at=now(),cache=new Map<string,ReturnType<typeof introList>>();
    const productCatalog=introProductCatalog(db,u.demo),resolveProduct=productCatalog.forGroup(u.group_id);
    const ranked=new Map<string,{choices:ReturnType<typeof rankIntroChoices>;suggestion:ReturnType<typeof suggestIntro>}>();
    const fixedForVideo=fixedIntroForVideo(db,u.demo),portraits=new Map<string,ReturnType<typeof introTalentPortrait>>(),talents=introTalentResolver(db,u.demo);
    const groups=db.prepare('SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id').all(u.demo) as {id:string;name:string}[];
    const getAccount=db.prepare('SELECT group_id FROM accounts WHERE id=? AND demo=?');
    const getSelection=db.prepare('SELECT intro_id FROM video_intros WHERE video_id=?');
    const getFailure=db.prepare(`SELECT p.intro_error_code code,p.intro_id introId,p.publication_id publicationId,p.message,i.name
      FROM publish_items p LEFT JOIN intros i ON i.id=p.intro_id
      WHERE p.video_id=? AND p.repeat_id IS ? AND (p.account_id=? OR ?='') AND p.result='failed' AND p.intro_error_code IS NOT NULL
      ORDER BY p.updated_at DESC,p.rowid DESC LIMIT 1`);
    reply.header('cache-control','private, no-store');
    const contextFor=(item:typeof input.items[number]):IntroContextResult=>{
      try {
        const repeat=item.repeat?editableRepeat(db,u,item.videoId):undefined;
        const v=ownVideo(db,u,repeat?.video_id??item.videoId);
        if(v.status!=='ready'&&!repeat)throw new ApiError(409,'STATE_CHANGED','这条片子的状态变了，请刷新后再试');
        const accountRef=repeat?item.accountId:item.accountId??v.account_id;
        let accountId=accountRef?resolveAccountId(db,accountRef):'';
        if(accountId){
          try{publishingAccount(db,u,accountId);}
          catch(error){
            // Older callers can still read general choices without using an inaccessible implicit account.
            if(input.mode||item.accountId||!(error instanceof ApiError)||error.status!==403)throw error;
            accountId='';
          }
        }
        const account=accountId?getAccount.get(accountId,u.demo) as {group_id:string}|undefined:undefined;
        const groupId=account?.group_id||u.group_id||'',talentId=talents.forVideo(v.id,accountId||null);
        if(!cache.has(accountId))cache.set(accountId,introList(db,config,u.demo,at,accountId,true,undefined,productCatalog));
        const entries=cache.get(accountId)!,selection=getSelection.get(v.id) as {intro_id:string|null}|undefined;
        const product=resolveProduct(v.product,true);
        const key=JSON.stringify([accountId,talentId,product]);
        if(!ranked.has(key))ranked.set(key,{choices:rankIntroChoices(entries,talentId,product),suggestion:suggestIntro(entries,groupId,product,talentId)});
        const {choices,suggestion}=ranked.get(key)!;
        if(talentId&&!portraits.has(talentId))portraits.set(talentId,introTalentPortrait(db,config,u.demo,talentId,at));
        const fixedIntro=fixedForVideo(v.id);
        const failure=getFailure.get(v.id,repeat?.id??null,accountId,accountId) as {code:string;introId:string|null;name:string|null;publicationId:string;message:string}|undefined;
        const failedIntro=failure&&entries.find(i=>i.id===failure.introId);
        if(failure&&failedIntro&&!introAllowed(failedIntro,talentId)){failure.introId=null;failure.name=null;}
        // Hiding product-specific candidates must not unset an explicit choice.
        const selectable=(id:string|null|undefined)=>id?entries.find(i=>i.id===id&&!i.deletedAt&&introAllowed(i,talentId))??null:null;
        const selected=selectable(selection?.intro_id);
        return {videoId:item.videoId,talentId,talent:talentId?portraits.get(talentId)??null:null,product,
          ...(input.mode==='summary'?{}:{choices}),fixedIntro:fixedIntro===true,fixedIntroKnown:fixedIntro!==undefined,selected,
          ...(item.overrideId?{override:selectable(item.overrideId)}:{}),
          selectionInvalid:!!selection?.intro_id&&!selected,
          explicit:!!selection,suggestion:fixedIntro?null:suggestion,failure:failure||null};
      } catch(error) {
        if(!(error instanceof ApiError))throw error;
        return {videoId:item.videoId,error:{code:error.code,message:error.message}};
      }
    };
    const items:IntroContextResult[]=[];
    for(let start=0;start<input.items.length;start+=WORKSPACE_INTRO_BATCH_SIZE){
      if(start)await new Promise<void>(resolve=>setImmediate(resolve));
      items.push(...input.items.slice(start,start+WORKSPACE_INTRO_BATCH_SIZE).map(contextFor));
    }
    return {enabled:true,groups,items};
  });
  app.patch('/api/workspace/intros/selection',{preHandler:auth},async req=>{
    if(!introEnabled(db,req))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    const u=req.auth!.user,input=z.object({items:z.array(z.object({videoId:uuid,introId:uuid.nullable(),accountId:uuid.nullable().optional()}).strict()).min(1).max(2000)}).strict().parse(req.body);
    db.transaction(()=>{for(const item of input.items){const v=ownVideo(db,u,item.videoId);if(v.status!=='ready')throw new ApiError(409,'STATE_CHANGED','只能给可以发的片子选开头');
      if(item.accountId)publishingAccount(db,u,item.accountId);
      if(item.introId)requireSelectableIntro(db,u.demo,item.introId,v.id,item.accountId??v.account_id);
      db.prepare('INSERT INTO video_intros VALUES(?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET intro_id=excluded.intro_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(v.id,item.introId,u.id,now());
    }}).immediate();return {ok:true};
  });
  app.patch('/api/workspace/publish-records/:publicationId/intro',{preHandler:auth},async req=>{
    if(!introEnabled(db,req))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    const u=req.auth!.user,input=z.object({introId:uuid.nullable()}).strict().parse(req.body),publicationId=uuid.parse((req.params as any).publicationId);
    db.transaction(()=>{
      const p=db.prepare('SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=? AND j.user_id=?').get(publicationId,u.id) as any;
      if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');
      if(p.result!=='failed'||!p.not_started||!introError(p.intro_error_code))throw new ApiError(409,'INTRO_RETRY_STATE','这条还不能重发');
      if(input.introId)requireSelectableIntro(db,u.demo,input.introId,p.video_id,p.account_id);
      db.prepare('UPDATE publish_items SET intro_id=?,intro_error_code=NULL WHERE id=?').run(input.introId,p.id);
      if(!p.repeat_id)db.prepare('INSERT INTO video_intros VALUES(?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET intro_id=excluded.intro_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(p.video_id,input.introId,u.id,now());
    }).immediate();return {ok:true};
  });
  function workspaceFor(req:FastifyRequest,at:number,enabled=introEnabled(db,req)){
    const user=req.auth!.user,dto={...getWorkspace(db,config,user,at),publishDrafts:1,publishRepeat:1};
    if(!enabled)return dto;
    const introVersion=workspaceRevisionReader(db)(JSON.stringify(workspaceIntroKeys(user)));
    return {...dto,introVersion:JSON.stringify([introVersion,Math.floor((at+8*3600000)/86400000)])};
  }
  const serveCached=workspacePoll(app,db,config);
  app.get("/api/workspace", { preHandler: auth }, async (req, reply) => {
    while(!reply.raw.destroyed){
      const at=now(),enabled=introEnabled(db,req);
      const cached=serveCached(req,reply,at,enabled);
      if(cached===true)return reply;
      if(cached===false)return workspaceFor(req,at,enabled);
      // Another response is in serialization. Recheck this viewer and the clock after it finishes.
      await cached;
    }
    return reply;
  });
  app.get('/api/workspace/publish-day',{preHandler:auth},async req=>{
    const user=req.auth!.user,at=now();
    const {planned,published}=workspacePublishDay(db,user.id,dayStart(at),at,null);
    return {now:at,planned,published};
  });
  app.post('/api/workspace/review-marks', {preHandler:auth}, async req =>
    saveReviewMarks(db,req.auth!.user,req.body,now()));
  app.get('/api/workspace/publish-repeats/sources',{preHandler:auth},async req=>{
    const user=req.auth!.user,{name}=z.object({name:z.string().trim().max(255).default('')}).strict().parse(req.query);
    const items=db.prepare(`
      SELECT v.id,s.filename file,
        CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.folderName') END folderName,
        MAX(p.published_at) publishedAt
      FROM videos v JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id
      JOIN publications p ON p.video_id=v.id AND p.result='published' AND p.published_at<=?
      WHERE v.user_id=? AND v.status IN ('ready','published') AND v.merged_into_video_id IS NULL
        AND ${workspaceQihaoSlotRef} IS NULL AND s.file_key NOT LIKE 'repost:%'
        AND (?='' OR instr(lower(s.filename),lower(?))>0)
      GROUP BY v.id ORDER BY publishedAt DESC,v.id LIMIT 12
    `).all(now(),user.id,name,name);
    return {items};
  });
  app.post('/api/workspace/publish-repeats',{preHandler:auth},async req=>{
    const user=req.auth!.user,{rows}=repeatCreation.parse(req.body);
    const insert=db.prepare('INSERT INTO workspace_publish_repeats(id,video_id,user_id,metadata_json) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING');
    const sourceFor=db.prepare(`SELECT ${workspaceQihaoSlotRef} slot,s.product_confirmed,
      CASE WHEN json_valid(s.source_json) THEN s.source_json END source_json
      FROM videos v LEFT JOIN source_files s ON s.video_id=v.id WHERE v.id=?`);
    const skipped:{id:string;publishLock:string}[]=[];
    db.transaction(()=>{
      for(const {id,videoId,metadata,pasteFrom} of rows){
        const v=ownVideo(db,user,videoId);
        if(pasteFrom){
          const from=pasteFrom===videoId?undefined:ownedRepeat(db,user,pasteFrom);
          if(from&&from.video_id!==videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','粘表时原片已经变了');
          const lock=from?repeatPublishLock(from):v.status==='published'?'published':db.prepare(originalMetadataLockSql('?')).pluck().get(videoId);
          if(lock){skipped.push({id,publishLock:String(lock)});continue;}
        }
        const source=sourceFor.get(videoId) as {slot:string|null;product_confirmed:number|null;source_json:string|null};
        if(!['ready','published'].includes(v.status)||v.merged_into_video_id||source.slot)
          throw new ApiError(409,'STATE_CHANGED','这条片子现在不能再加发布安排');
        const info=source.source_json?JSON.parse(source.source_json):{};
        const initial={product:source.product_confirmed===0?'':v.product,
          traffic:info.traffic===true,publishDescription:typeof info.publishDescription==='string'
            ?info.publishDescription:info.traffic===true?'':v.copy.slice(0,2000),
          ...metadata};
        if(!insert.run(id,videoId,user.id,JSON.stringify(initial)).changes){
          const repeat=editableRepeat(db,user,id);
          if(repeat.video_id!==videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','这条发布安排对应另一条片子');
        }
      }
    }).immediate();
    return {ok:true,...(skipped.length?{skipped}:{})};
  });
  app.patch('/api/workspace/publish-repeats/:id',{preHandler:auth},async req=>
    updateRepeatMetadata(db,req.auth!.user,uuid.parse((req.params as any).id),req.body));
  app.delete('/api/workspace/publish-repeats/:id',{preHandler:auth},async req=>{
    const user=req.auth!.user,id=uuid.parse((req.params as any).id);
    const {confirmInterrupted}=z.object({confirmInterrupted:z.literal(true).optional()}).strict().parse(req.body??{});
    db.transaction(()=>{
      const row=ownedRepeat(db,user,id,true);
      if(row.removed)return;
      const lock=repeatPublishLock(row);
      if(lock){
        const interrupted=lock==='uncertain'||(lock==='pending'&&!activePendingJobs(db,user.id,now()).has(row.job_id!));
        if(!interrupted||!confirmInterrupted)throw new ApiError(409,'PUBLISH_ROW_LOCKED',
          interrupted?'这条可能已经发出去了，请先确认从发布单拿掉':'这条发布安排已锁定，无法拿掉');
      }
      db.prepare('UPDATE workspace_publish_repeats SET removed=1 WHERE id=?').run(id);
    }).immediate();
    return {ok:true};
  });
  app.patch('/api/workspace/publish-drafts',{preHandler:auth},async req=>{
    const user=req.auth!.user;
    const {rows,paste}=z.object({paste:z.literal(true).optional(),rows:z.array(z.object({
      videoId:uuid,repeat:z.literal(true).optional(),changes:publishDraftPatch.nullable(),
    }).strict()).min(1).max(200)}).strict().parse(req.body);
    const clear=db.prepare('DELETE FROM workspace_publish_drafts WHERE video_id=? AND user_id=?');
    const read=db.prepare('SELECT draft_json FROM workspace_publish_drafts WHERE video_id=? AND user_id=?').pluck();
    const write=db.prepare(`INSERT INTO workspace_publish_drafts(video_id,user_id,draft_json) VALUES(?,?,?)
      ON CONFLICT(video_id) DO UPDATE SET draft_json=excluded.draft_json
      WHERE user_id=excluded.user_id AND draft_json<>excluded.draft_json`);
    const scheduled=db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND repeat_id IS NULL AND result IN ('scheduled','published') LIMIT 1");
    const pasteLock=db.prepare(originalMetadataLockSql('?')).pluck();
    const skipped:{id:string;publishLock:string;draft:PublishDraft}[]=[];
    const writeRepeat=db.prepare('UPDATE workspace_publish_repeats SET draft_json=? WHERE id=?');
    db.transaction(()=>{
      for(const {videoId,repeat,changes} of rows){
        const row=repeat?ownedRepeat(db,user,videoId,true):undefined;
        if(row?.removed)continue;
        if(paste&&changes){
          const lock=row?repeatPublishLock(row):pasteLock.get(videoId);
          if(lock){
            if(!row)ownVideo(db,user,videoId);
            const draft=JSON.parse(row?.draft_json??(read.get(videoId,user.id) as string|undefined)??'{}');
            skipped.push({id:videoId,publishLock:String(lock),draft});continue;
          }
        }
        if(row&&repeatPublishLock(row))continue;
        if(!changes){if(row)writeRepeat.run('{}',row.id);else clear.run(videoId,user.id);continue;}
        const video=ownVideo(db,user,row?.video_id??videoId);
        // Late saves cannot recreate a draft after a successful publication.
        if(!row&&(video.status!=='ready'||video.merged_into_video_id||scheduled.get(videoId)))continue;
        if(changes.intro?.id)requireSelectableIntro(db,user.demo,changes.intro.id,video.id,
          (row&&JSON.parse(row.metadata_json).accountId)??video.account_id);
        const draft=JSON.parse(row?.draft_json??(read.get(videoId,user.id) as string|undefined)??'{}') as Record<string,unknown>;
        for(const [field,value] of Object.entries(changes)){
          if(value===null)delete draft[field];
          else draft[field]=value;
        }
        if(row)writeRepeat.run(JSON.stringify(draft),row.id);
        else if(Object.keys(draft).length)write.run(videoId,user.id,JSON.stringify(draft));
        else clear.run(videoId,user.id);
      }
    }).immediate();
    return {ok:true,...(skipped.length?{skipped}:{})};
  });
  app.get('/api/workspace/discarded', {preHandler: auth}, async req => ({
    items: recentDiscards(db, req.auth!.user, now()),
  }));
  app.post('/api/workspace/discarded', {preHandler: auth}, async req => {
    const input = z.object({
      videoIds: z.array(uuid).min(1).max(2000),
      reason: z.enum(['manual', 'unwanted']),
    }).strict().parse(req.body);
    const user = req.auth!.user;
    const resultsFor = db.prepare("SELECT result,job_id jobId FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled')");
    return db.transaction(() => {
      const at = now();
      const activeJobs = activePendingJobs(db, user.id, at);
      const discarded: {videoId: string; eventId: string}[] = [];
      const blocked: {videoId: string; reason: string}[] = [];
      for (const videoId of new Set(input.videoIds)) {
        const video = ownVideo(db, user, videoId);
        const results = resultsFor.all(videoId) as {result: string; jobId: string}[];
        const reason = discardBlock(results.map(row => publishWorkResult(row, activeJobs))) ||
          (video.status === 'ready' ? '' : '这条已不在“可以发”里');
        if (reason) {
          blocked.push({videoId, reason});
          continue;
        }
        const eventId = randomUUID();
        appendWorkspaceEvent(db, user, videoId, 'discarded', {reason: input.reason}, at, eventId);
        discarded.push({videoId, eventId});
      }
      return {discarded, blocked};
    })();
  });
  app.post('/api/workspace/discarded/restore', {preHandler: auth}, async req => {
    const {items} = z.object({
      items: z.array(z.object({videoId: uuid, eventId: uuid}).strict()).min(1).max(2000),
    }).strict().parse(req.body);
    const user = req.auth!.user;
    return db.transaction(() => {
      const recent = new Map(recentDiscards(db, user, now()).filter(item=>item.reason!=='editing_replaced').map(item => [item.videoId, item.eventId]));
      const restored: string[] = [];
      for (const {videoId, eventId} of items) {
        ownVideo(db, user, videoId);
        if (recent.get(videoId) !== eventId) continue;
        appendWorkspaceEvent(db, user, videoId, 'restored', {}, now());
        recent.delete(videoId);
        restored.push(videoId);
      }
      return {restored};
    })();
  });
  app.post('/api/workspace/video-names', {preHandler: auth}, async req => {
    const user = req.auth!.user;
    const input = z.object({items: z.array(z.object({
      videoId: uuid,
      taskId: z.string().regex(/^[a-f0-9-]{36}(?:\.\d+)?$/iu),
      talent: z.string().trim().max(80).optional(),
    }).strict()).max(200)}).strict().parse(req.body);
    const talents=introTalentResolver(db,user.demo);
    db.transaction(() => {
      for (const item of input.items) {
        ownVideo(db, user, item.videoId);
        const row = db.prepare('SELECT source_json FROM source_files WHERE video_id=? AND user_id=?').get(item.videoId, user.id) as any;
        if (!row) continue;
        const saved = JSON.parse(row.source_json || '{}');
        if(item.talent&&item.talent!==saved.talent)delete saved.talentId;
        db.prepare('UPDATE source_files SET source_json=? WHERE video_id=? AND user_id=?').run(
          JSON.stringify({...saved, taskId: item.taskId, ...(item.talent ? {talent: item.talent} : {})}), item.videoId, user.id,
        );
        talents.remember(item.videoId);
      }
    })();
    return {ok: true};
  });
  app.post("/api/workspace/mock-events", { preHandler: auth }, async (req) => {
    const u = req.auth!.user;
    if (!u.demo) throw new ApiError(403, "DEMO_ONLY", "请用演示账号验收");
    const input = eventBatch.parse(req.body);
    db.transaction(() => {
      for (const e of input.events) {
        if (e.type === "heartbeat" || !e.video_id)
          throw new ApiError(400, "MOCK_VIDEO_REQUIRED", "演示需要指定片子");
        if (e.user_id && e.user_id !== u.id)
          throw new ApiError(403, "VIDEO_SCOPE", "演示只能改自己的片子");
        ownVideo(db, u, e.video_id);
        if (e.type === "publication_result" || e.type === "submitted")
          throw new ApiError(400, "USE_WORKSPACE", "提交和发布请走发布单");
        appendWorkspaceEvent(
          db,
          u,
          e.video_id,
          e.type,
          e.data,
          now(),
          e.client_event_id,
        );
      }
    })();
    return { ok: true };
  });
  app.post('/api/workspace/submission-hashes',{preHandler:auth},async req=>{
    const {files}=z.object({files:z.array(z.object({fileKey:z.string().min(1).max(200),hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).max(20)}).strict().parse(req.body),u=req.auth!.user;
    db.transaction(()=>{for(const file of files){const row=db.prepare("SELECT s.video_id,s.source_json FROM source_files s JOIN videos v ON v.id=s.video_id WHERE s.user_id=? AND s.file_key=? AND s.origin='submit' AND v.status!='discarded' ORDER BY v.submitted_at DESC LIMIT 1").get(u.id,file.fileKey) as any;if(row){const source=JSON.parse(row.source_json);db.prepare('UPDATE source_files SET source_json=? WHERE video_id=?').run(JSON.stringify({...source,contentSha256:file.hash}),row.video_id);}}})();return {ok:true};
  });
  app.post('/api/workspace/submission-duplicates',{preHandler:auth},async req=>{
    const {hashes}=z.object({hashes:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(200)}).strict().parse(req.body),u=req.auth!.user;
    const rows=db.prepare("SELECT hash,name,at FROM (SELECT json_extract(s.source_json,'$.contentSha256') hash,u.name,v.submitted_at at,ROW_NUMBER() OVER (PARTITION BY json_extract(s.source_json,'$.contentSha256') ORDER BY v.submitted_at DESC) n FROM source_files s JOIN videos v ON v.id=s.video_id JOIN users u ON u.id=s.user_id WHERE (u.id=? OR (u.group_id=? AND u.status='active')) AND s.origin='submit' AND s.created_at>=? AND v.status!='discarded' AND json_extract(s.source_json,'$.contentSha256') IN ("+hashes.map(()=>'?').join(',')+")) WHERE n=1 ORDER BY at DESC LIMIT 200").all(u.id,u.group_id,now()-2*DAY,...hashes) as any[];
    return {duplicates:rows};
  });
  app.post("/api/workspace/files", { preHandler: auth }, async (req) => {
    const input = z
        .object({
          origin: z.enum(["submit", "folder", "clone", "ai-write"]),
          files: z.array(fileReference).min(1).max(200),
          requirements: z.string().max(2000).default(""),
          recut: z.object({videoId:uuid,sourceTaskId:z.string().min(1).max(100),taskId:z.string().regex(/^[a-f0-9-]{36}\.1$/i)}).strict().optional(),
          trafficRepost: z.boolean().optional(),
          folderExportMatch: z.boolean().optional(),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    const recut=input.recut;
    if(recut&&(input.origin!=='submit'||input.files.length!==1||input.files[0].fileKey!=='recut:'+recut.taskId))
      throw new ApiError(400,'EDIT_RECUT_SOURCE','重剪任务和原片没有对上');
    if(input.files.some(f=>f.qihao)){
      requireNativeAiRequest(req);
      if(input.origin!=='folder'&&input.files.some(f=>f.qihao&&'slotId' in f.qihao))
        throw new ApiError(400,'QIHAO_ORIGIN','备好的起号片请登记到可以发');
    }
    const trafficRepost = input.origin === 'folder' && input.trafficRepost === true;
    const folderExportMatch = input.origin === 'folder' && input.folderExportMatch === true;
    const generatedOrigin = input.origin === 'clone' || input.origin === 'ai-write' ? input.origin : undefined;
    if(generatedOrigin) {
      for(const file of input.files){
        const job = file.makeJobId ? db.prepare('SELECT * FROM make_jobs WHERE id=? AND user_id=? AND demo=?').get(file.makeJobId,u.id,u.demo) as any : undefined;
        if(!job || job.status!=='completed' || job.kind!==(generatedOrigin==='clone'?'clone':'write'))throw new ApiError(409,'MAKE_REGISTRATION','请带已做好的本人出片任务号');
        if(!file.subtitles)throw new ApiError(400,'MAKE_SUBTITLES_REQUIRED','请同时登记无字幕成片和逐字字幕文件');
        const result=JSON.parse(job.result_json||'{}');
        if(result.burnedKey&&!file.clean)throw new ApiError(400,'MAKE_CLEAN_REQUIRED','请同时登记无字幕主片伴随文件');
        file.subtitleBurned=!!result.burnedKey;
        const data=JSON.parse(job.input_json);
        // Making takes hours. If the account was retired or moved meanwhile, keep the finished video and drop only the account.
        file.accountId=job.account_id&&isAccountUser(db,job.account_id,u.id)?job.account_id:null;file.product=job.product;file.traffic=!!data.traffic;
      }
      input.origin='folder';
    } else if(input.files.some(f=>f.makeJobId||f.subtitles||f.clean||f.subtitleBurned))throw new ApiError(400,'MAKE_ORIGIN_REQUIRED','出片任务请使用复刻或 AI 写来源');
    const accepted: string[] = [], duplicates: string[] = [], restored: string[] = [], reposted: string[] = [], recognized: string[] = [];
    const skipped: FolderRegistrationSkip[] = [];
    const findSource = db.prepare(
      "SELECT s.video_id,s.source_json,v.status,v.line FROM source_files s JOIN videos v ON v.id=s.video_id WHERE s.user_id=? AND s.file_key=?",
    );
    const lastDiscard = db.prepare(
      "SELECT type,json_extract(payload_json,'$.data.reason') reason FROM video_events WHERE video_id=? AND user_id=? AND type IN ('discarded','restored') ORDER BY occurred_at DESC,rowid DESC LIMIT 1",
    );
    const restoreSource = db.prepare(
      "UPDATE source_files SET filename=?,folder_ref=?,source_json=json_patch(source_json,?) WHERE video_id=? AND user_id=?",
    );
    const scheduled = db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result='scheduled' LIMIT 1");
    const unsettled = db.prepare("SELECT 1 WHERE EXISTS (SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('pending','uncertain')) OR EXISTS (SELECT 1 FROM publications WHERE video_id=? AND result='uncertain')");
    const findMakeRegistration=db.prepare('SELECT video_id FROM make_registrations WHERE job_id=?');
    const registerMakeJob=db.prepare('INSERT INTO make_registrations(job_id,video_id) VALUES(?,?)');
    const registeredTalents=introTalentResolver(db,u.demo);
    db.transaction(() => {
      if(recut){
        const original=ownVideo(db,u,recut.videoId);
        if(original.status==='published'||original.published_at||db.prepare("SELECT 1 FROM publications WHERE video_id=? AND result='published' UNION ALL SELECT 1 FROM publish_items WHERE video_id=? AND result='published' LIMIT 1").get(original.id,original.id))
          throw new ApiError(409,'EDIT_PUBLISHED','已经发出去了，不能重剪');
        const link=db.prepare('SELECT task_id FROM editing_recuts WHERE old_video_id=?').get(original.id) as {task_id:string}|undefined;
        if(link&&link.task_id!==recut.taskId)throw new ApiError(409,'EDIT_RECUT_ACTIVE','这条已经安排重剪，请看新版任务');
        if(!link){
          const source=db.prepare("SELECT source_json FROM source_files WHERE video_id=? AND origin='submit'").get(original.id) as {source_json:string}|undefined;
          const saved=source&&JSON.parse(source.source_json);
          if(!saved||original.merged_into_video_id||!['making','in_jianying','ready'].includes(original.status)||
            saved.taskId&&saved.taskId!==recut.sourceTaskId||saved.contentSha256&&saved.contentSha256!==input.files[0].contentSha256)
            throw new ApiError(409,'EDIT_STATE_CHANGED','原剪辑任务变了，请刷新再看');
          if(scheduled.get(original.id)||unsettled.get(original.id,original.id))
            throw new ApiError(409,'EDIT_PUBLISH_BUSY','这条正在发布、已定时或等核对，暂时不能重剪');
        }
      }
      for (const f of input.files) {
        const qihao=f.qihao;
        if(f.fileKey.startsWith('qihao:')&&(!qihao||!('slotId' in qihao)))
          throw new ApiError(400,'QIHAO_FILE','起号文件缺少排片信息');
        if(qihao){
          f.traffic=true;
          if('slotId' in qihao){
            const slot=assertQihaoRegistration(db,u,now(),qihao);
            if(f.fileKey!=='qihao:'+qihao.slotId)throw new ApiError(400,'QIHAO_FILE','起号文件和排片对不上');
            f.accountId=slot.accountId;
            f.copy=slot.description;
            Object.assign(qihao,{coverUrl:slot.coverUrl});
          }else if(input.origin!=='folder'){
            throw new ApiError(400,'QIHAO_ORIGIN','新做的起号片请登记到可以发');
          }
        }
        if(generatedOrigin&&f.makeJobId){
          const existing=findMakeRegistration.get(f.makeJobId) as {video_id:string}|undefined;
          if(existing){duplicates.push(existing.video_id);continue;}
        }
        if(folderExportMatch&&f.videoId){
          const original=ownVideo(db,u,f.videoId);
          const source=db.prepare("SELECT file_key FROM source_files WHERE video_id=? AND user_id=? AND origin='submit'").get(f.videoId,u.id) as {file_key:string}|undefined;
          if(!source||source.file_key!==f.fileKey)throw new ApiError(409,'FOLDER_EXPORT_BINDING','原剪辑片关联已变化，请重新添加文件夹');
          if(original.status!=='ready')skipped.push({videoId:f.videoId,status:original.status});
          else if(scheduled.get(f.videoId))skipped.push({videoId:f.videoId,status:'scheduled'});
          else if(unsettled.get(f.videoId,f.videoId))duplicates.push(f.videoId);
          else{
            // The host reports exported through the existing event path. Never invent an export on the server.
            const exported=db.prepare("SELECT 1 FROM video_events WHERE video_id=? AND user_id=? AND type='exported' LIMIT 1").get(f.videoId,u.id);
            if(!exported)throw new ApiError(409,'FOLDER_EXPORT_SYNC_WAIT','原剪辑片还在同步，稍后再点添加');
            db.prepare("UPDATE source_files SET folder_ref=?,source_json=json_patch(source_json,?) WHERE video_id=? AND user_id=?").run(f.folderRef,JSON.stringify({folderRef:f.folderRef,folderName:f.folderName,folderAddedAt:now()}),f.videoId,u.id);
            if(!recognized.includes(f.videoId)){recognized.push(f.videoId);accepted.push(f.videoId);}
          }
          continue;
        }
        if (f.accountId) ownAccount(db, u, f.accountId);
        const old = findSource.get(u.id, f.fileKey) as {
          video_id: string; source_json: string; status: Exclude<FolderRegistrationSkip["status"], "scheduled"> | "ready"; line: string;
        } | undefined;
        if(generatedOrigin&&f.makeJobId&&old){
          registerMakeJob.run(f.makeJobId,old.video_id);
          duplicates.push(old.video_id);continue;
        }
        if (input.origin === "folder" && old?.status === "discarded") {
          const event = lastDiscard.get(old.video_id, u.id) as {type: string; reason?: string} | undefined;
          if (event?.type === "discarded" && (event.reason === "manual" || event.reason === "unwanted")) {
            const at = now();
            restoreSource.run(f.filename, f.folderRef, JSON.stringify({
              filename: f.filename, folderRef: f.folderRef, folderName: f.folderName, folderAddedAt: at,
            }), old.video_id, u.id);
            appendWorkspaceEvent(db, u, old.video_id, "restored", {}, at);
            restored.push(old.video_id);
            continue;
          }
        }
        const repost = trafficRepost && old && JSON.parse(old.source_json).traffic === true
          && (old.status === 'published' || (old.status === 'ready' && !!scheduled.get(old.video_id)))
          && !unsettled.get(old.video_id,old.video_id);
        if (repost) {
          // Release only the local binding key; the original lifecycle and publication history stay intact.
          db.prepare('UPDATE source_files SET file_key=? WHERE video_id=?').run('repost:'+old.video_id,old.video_id);
          f.traffic = true;
        } else if(old?.status==='discarded'&&input.origin==='submit'){
          if(db.prepare('SELECT 1 FROM editing_recuts WHERE old_video_id=? AND replaced_at IS NOT NULL').get(old.video_id))
            throw new ApiError(409,'EDIT_REPLACED','这条已被新版替换，请在新版卡片操作');
          // A new edit gets a new video lifecycle. Keep the canceled video's history intact.
          db.prepare('UPDATE source_files SET file_key=? WHERE video_id=?').run('withdrawn:'+old.video_id,old.video_id);
        } else if (old) {
          if (input.origin === "folder") {
            if (old.line === "remix" || old.line === "dedup")
              db.prepare("UPDATE source_files SET filename=?,folder_ref=?,source_json=json_patch(source_json,?) WHERE user_id=? AND file_key=?")
                .run(f.filename, f.folderRef, JSON.stringify({folderRef:f.folderRef,folderName:f.folderName,folderAddedAt:now()}), u.id, f.fileKey);
            if (old.status !== "ready") skipped.push({videoId: old.video_id, status: old.status});
            else if (scheduled.get(old.video_id)) skipped.push({videoId: old.video_id, status: "scheduled"});
          }
          if(recut&&!db.prepare('SELECT 1 FROM editing_recuts WHERE old_video_id=? AND new_video_id=? AND task_id=?').get(recut.videoId,old.video_id,recut.taskId))
            throw new ApiError(409,'EDIT_STATE_CHANGED','重剪登记和旧任务没有对上');
          if(qihao&&'made' in qihao){
            const previous=JSON.parse(old.source_json).qihao?.made;
            if(previous?.talentId===qihao.made.talentId){
              registerQihaoMade(db,u,now(),old.video_id,qihao.made.talentId);
              if(previous.fromText===undefined&&qihao.made.fromText!==undefined)
                db.prepare("UPDATE source_files SET source_json=json_set(source_json,'$.qihao.made.fromText',?) WHERE video_id=?")
                  .run(qihao.made.fromText,old.video_id);
            }
          }
          duplicates.push(old.video_id);
          continue;
        }
        if (f.fileKey.startsWith('make:') && !f.traffic && f.product && !productChoice(f.product)) {
          const catalog = productCatalog(db, u);
          const names = catalog.names.filter(productChoice);
          f.product = recognizeProduct(f.product, {
            names, aliases: catalog.aliases.filter(alias => names.includes(alias.product)),
          });
        }
        const id = randomUUID();
        appendWorkspaceEvent(
          db,
          u,
          id,
          "submitted",
          {
            line: "autoedit",
            accountId: f.accountId?resolveAccountId(db,f.accountId):null,
            product: f.traffic ? "流量视频" : f.product || "待选产品",
            copy: f.copy,
            duration: f.duration || 1,
          },
          now(),
        );
        db.prepare(
          "INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        ).run(
          randomUUID(),
          id,
          u.id,
          f.fileKey,
          f.filename,
          f.folderRef,
          input.origin,
          !f.traffic && f.product ? 1 : 0,
          JSON.stringify({ ...f, requirements: input.requirements, ...(recut?{taskId:recut.taskId}:{}), ...(repost?{traffic:true,cartRequiresChoice:false}:{}), ...(generatedOrigin?{generatedOrigin,subtitleBurned:!!f.subtitleBurned}: {}) }),
          now(),
          u.demo,
        );
        if(recut)db.prepare('INSERT INTO editing_recuts(old_video_id,new_video_id,task_id) VALUES(?,?,?)').run(recut.videoId,id,recut.taskId);
        else if(old?.status==='discarded'&&input.origin==='submit')
          db.prepare('UPDATE editing_recuts SET new_video_id=? WHERE new_video_id=? AND replaced_at IS NULL').run(id,old.video_id);
        if(generatedOrigin&&f.makeJobId)registerMakeJob.run(f.makeJobId,id);
        registeredTalents.remember(id);
        if (input.origin === "folder")
          appendWorkspaceEvent(db, u, id, "ready", {}, now() + 1);
        if(qihao&&'made' in qihao)registerQihaoMade(db,u,now(),id,qihao.made.talentId);
        accepted.push(id);
        if (repost) reposted.push(id);
      }
      log(u, "workspace_files", null, {
        count: accepted.length,
        restored: restored.length,
        origin: input.origin,
      });
    }).immediate();
    return {
      accepted,
      duplicates,
      ...(input.origin === "folder" ? {restored, skipped, reposted,...(folderExportMatch?{recognized}:{})} : {}),
      workspace: workspaceFor(req,now()),
    };
  });
  app.patch("/api/workspace/videos/:id", { preHandler: auth }, async (req) => {
    const id = uuid.parse((req.params as any).id),
      u = req.auth!.user;
    const video=ownVideo(db, u, id);
    const {traffic, publishDescription, ...change} = z
      .object({
        traffic: z.boolean().optional(),
        // 11-04: "" puts the video back to “没填产品” (undo of 同名的一起填).
        product: z.string().trim().min(1).max(200).or(z.literal("")).optional(),
        accountId: uuid.nullable().optional(),
        copy: z.string().max(100000).optional(),
        publishDescription: z.string().max(2000).optional(),
      })
      .strict()
      .parse(req.body);
    if (change.accountId) {change.accountId=resolveAccountId(db,change.accountId);publishingAccount(db, u, change.accountId);}
    if(traffic===false&&db.prepare("SELECT 1 FROM source_files WHERE video_id=? AND json_extract(CASE WHEN json_valid(source_json) THEN source_json END,'$.qihao.slotId') IS NOT NULL").get(id))
      throw new ApiError(409,'QIHAO_TRAFFIC','起号片不挂车');
    const clearProduct = change.product === "";
    if (clearProduct && !db.prepare("SELECT 1 FROM source_files WHERE video_id=?").get(id))
      throw new ApiError(400, "PRODUCT_REQUIRED", "这条要选一个产品");
    db.transaction(() => {
      const lock=db.prepare(originalMetadataLockSql('?')).pluck().get(id);
      if(lock)throw new ApiError(409,'STATE_CHANGED','这条已经交给发布流程，先核对结果再改',{publishLock:lock});
      if (traffic !== undefined) {
        const patch = JSON.stringify({traffic, cartRequiresChoice: !traffic});
        const update = db.prepare("UPDATE source_files SET source_json=json_patch(source_json,?) WHERE video_id=? AND user_id=?")
          .run(patch, id, u.id);
        if (!update.changes && traffic) {
          // Legacy event-only videos already use their video ID as the workspace file key.
          db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at,demo) VALUES (?,?,?,?,'','','submit',?,?,?)")
            .run(randomUUID(), id, u.id, id, patch, now(), u.demo);
        }
      }
      if (publishDescription !== undefined) {
        const update = db.prepare("UPDATE source_files SET source_json=json_set(source_json,'$.publishDescription',?) WHERE video_id=? AND user_id=?")
          .run(publishDescription, id, u.id);
        if (!update.changes) throw new ApiError(409, "STATE_CHANGED", "这条的原片资料变了，请刷新后再试");
      }
      if (Object.keys(change).length)
        appendWorkspaceEvent(db, u, id, "metadata_updated", clearProduct ? {...change, product: "待选产品"} : change, now());
      if (change.product)
        db.prepare(
          "UPDATE source_files SET product_confirmed=1,source_json=CASE WHEN ? THEN json_set(source_json,'$.reviewedDedupProduct',?) ELSE source_json END WHERE video_id=?",
        ).run(Number(video.line==='dedup'),change.product,id);
      if (clearProduct)
        db.prepare(
          "UPDATE source_files SET product_confirmed=0 WHERE video_id=?",
        ).run(id);
      log(u, "workspace_metadata", id, {...change, traffic, ...(publishDescription !== undefined ? {publishDescriptionUpdated: true} : {})});
    })();
    return { ok: true };
  });
  app.post("/api/workspace/imported", { preHandler: auth }, async (req) => {
    const input = z
        .object({ videoIds: z.array(uuid).min(1).max(20), operationId: uuid })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    db.transaction(() => {
      for (const id of input.videoIds) {
        const v = ownVideo(db, u, id);
        if (v.imported_at != null) continue;
        if (v.status !== "ready" && v.status !== "in_jianying")
          throw new ApiError(409, "STATE_CHANGED", "片子状态变了，请刷新");
        const key = createHash("sha256")
          .update(input.operationId + id)
          .digest("hex")
          .slice(0, 32);
        appendWorkspaceEvent(
          db,
          u,
          id,
          "imported",
          {},
          now(),
          key.slice(0, 8) +
            "-" +
            key.slice(8, 12) +
            "-4" +
            key.slice(13, 16) +
            "-a" +
            key.slice(17, 20) +
            "-" +
            key.slice(20),
        );
      }
      log(u, "workspace_imported", null, input);
    })();
    return { ok: true };
  });
  app.post("/api/workspace/report", { preHandler: auth }, async (req) => {
    if (!config.enableVideoReport)
      throw new ApiError(403, "DISABLED", "这个入口已关闭");
    const i = z
        .object({
          videoId: uuid,
          reason: z.enum([
            "字幕有错字",
            "读错字",
            "画面不对",
            "产品不对",
            "其他",
          ]),
          detail: z.string().max(2000).default(""),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    const v = ownVideo(db, u, i.videoId);
    if (v.status !== "ready")
      throw new ApiError(409, "STATE_CHANGED", "只有可以发的片子能交回重做");
    if (
      db
        .prepare(
          "SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled','published','uncertain')",
        )
        .get(i.videoId)
    )
      throw new ApiError(
        409,
        "STATE_CHANGED",
        "这条已经交给发布流程，请先核对结果",
      );
    db.transaction(() => {
      appendWorkspaceEvent(
        db,
        u,
        i.videoId,
        "problem",
        { reason: i.reason + (i.detail ? "：" + i.detail : "") },
        now(),
      );
      log(u, "workspace_report", i.videoId, { reason: i.reason });
    })();
    return { ok: true };
  });
  const previewLookup=videoPreviewLookup(db);
  const generatedPreviewJob=db.prepare(`SELECT j.result_json FROM videos v
    JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id AND s.demo=v.demo
    JOIN make_jobs j ON j.id=CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.makeJobId') END
      AND j.user_id=v.user_id AND j.demo=v.demo
    WHERE v.id=? AND j.status='completed' AND j.kind IN ('clone','write')`);
  const mergedPreviewVideo=db.prepare(`SELECT f.id FROM folder_original_merges m
    JOIN videos v ON v.id=m.original_video_id
    JOIN videos f ON f.id=m.folder_video_id AND f.user_id=v.user_id AND f.demo=v.demo
    WHERE m.original_video_id=? AND m.undone_at IS NULL`);
  const generatedPreview=(videoId:string)=>{
    if(!config.videoStorage)return;
    // Match previewLookup's direct-then-active-merge order. A hot viewer may
    // read another owner's video, but its source and job must belong to that owner.
    const merged=mergedPreviewVideo.get(videoId) as {id:string}|undefined;
    for(const id of [videoId,...(merged?[merged.id]:[])]){
      const job=generatedPreviewJob.get(id) as {result_json:string|null}|undefined;
      if(!job)continue;
      let result;
      try{result=JSON.parse(job.result_json||'{}');}catch{continue;}
      const key=[result?.burnedKey,result?.videoKey].find(key=>typeof key==='string'&&key.trim());
      if(key)return {url:signVideoPlay(config.videoStorage,key,now()),pending:false};
    }
  };
  const storedPreview=(videoId:string,user:UserRow,key?:string)=>{
    if(!config.videoStorage||!videoPreviewEnabled(config,user.phone))return;
    key=key||previewLookup(videoId,'','');
    if(key)return {url:signVideoPlay(config.videoStorage,key,now()),pending:false};
  };
  app.post("/api/workspace/preview", { preHandler: auth }, async (req) => {
    const { videoId } = z.object({ videoId: uuid }).strict().parse(req.body),
      u = req.auth!.user,
      v = ownVideo(db, u, videoId);
    const generated=generatedPreview(videoId);if(generated)return generated;
    const stored=storedPreview(videoId,u);if(stored)return stored;
    if (!v.preview_path)
      db.prepare(
        "UPDATE videos SET preview_requested_at=COALESCE(preview_requested_at,?) WHERE id=?",
      ).run(now(), videoId);
    return { url: v.preview_path, pending: !v.preview_path };
  });
  app.post("/api/workspace/hot-preview", { preHandler: auth }, async (req) => {
    const { videoId } = z.object({ videoId: uuid }).strict().parse(req.body),
      u = req.auth!.user;
    if (!visibleHot(db,u,now(),videoId))
      throw new ApiError(403, "HOT_SCOPE", "只能看本组或全公司近7天榜单里的爆款");
    const generated=generatedPreview(videoId);if(generated)return generated;
    const key=config.videoStorage&&videoPreviewEnabled(config,u.phone)?hotPreviewLookup(db,now())(videoId):undefined;
    const stored=storedPreview(videoId,u,key);if(stored)return stored;
    const video = db
      .prepare("SELECT preview_path FROM videos WHERE id=?")
      .get(videoId) as any;
    if (!video.preview_path)
      db.prepare(
        "UPDATE videos SET preview_requested_at=COALESCE(preview_requested_at,?) WHERE id=?",
      ).run(now(), videoId);
    return { url: video.preview_path, pending: !video.preview_path };
  });
  app.post("/api/workspace/aliases", { preHandler: auth }, async (req) => {
    const i = z
        .object({
          alias: z.string().trim().min(1).max(200),
          product: z.string().trim().min(1).max(200),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    if (!u.group_id)
      throw new ApiError(403, "GROUP_REQUIRED", "需要归属一个组");
    // 11-03: talent names (contained in a group account name) and dates are not product aliases. Skip quietly so old pages keep working.
    if (aliasLooksWrong(i.alias, i.product) || db.prepare("SELECT 1 FROM accounts WHERE group_id=? AND instr(name,?)>0").get(u.group_id, i.alias))
      return { ok: true, skipped: true };
    db.prepare(
      "INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES (?,?,?,?,?,?) ON CONFLICT(group_id,alias) DO UPDATE SET product=excluded.product,actor_id=excluded.actor_id,updated_at=excluded.updated_at",
    ).run(u.group_id, i.alias, i.product, u.id, now(), u.demo);
    log(u, "product_alias", i.alias, i);
    return { ok: true };
  });
  app.post(
    "/api/workspace/product-links",
    { preHandler: auth },
    async (req) => {
      const i = z
          .object({
            product: z.string().trim().min(1).max(200),
            name: z.string().trim().min(1).max(200),
            url: productLink,
          })
          .strict()
          .parse(req.body),
        u = req.auth!.user;
      db.prepare(
        "INSERT INTO product_links(id,user_id,product,url,product_name,last_success_at,added_at,demo) VALUES (?,?,?,?,?,NULL,?,?) ON CONFLICT(user_id,product,url) DO UPDATE SET product_name=excluded.product_name,added_at=excluded.added_at",
      ).run(randomUUID(), u.id, i.product, i.url, i.name, now(), u.demo);
      log(u, "paste_product_link", null, { product: i.product });
      return links(db, u);
    },
  );
  const runProductRead=async(operation:NativeAiOperation)=>{
    const {product,shotId,messages}=operation.input;
    const shots=photos(db,operation.userId,product);
    if(operation.contextHash!==hash(shots.map((s:any)=>s.id))){ai.jobs.discard(operation);throw new ApiError(409,'PRODUCT_SHOTS_CHANGED','产品截图刚变过，请重新试一次');}
    try{
      const result=await ai.forOperation(operation).chat(operation.userId,'认产品',messages,v=>productOutput.parse(v));
      const response={id:shotId,product,shots,provider:'auto',detected:result.product,facts:result.facts};
      db.transaction(()=>{
        if(operation.contextHash!==hash(photos(db,operation.userId,product).map((s:any)=>s.id)))throw new ApiError(409,'PRODUCT_SHOTS_CHANGED','产品截图刚变过，请重新试一次');
        db.prepare('INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at').run(operation.userId,product,result.product,JSON.stringify(result.facts),now());
        ai.jobs.complete(operation,response);
      })();return response;
    }catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};ai.jobs.discard(operation);return memberAiFailure(e,'这次没认出产品，请再试一次，或者找管理员');}
  };
  app.post('/api/workspace/product-shots/model-result',{preHandler:auth,bodyLimit:3*1024*1024},async req=>{
    const actor=requireAiBridge(req),result=modelResultAction.parse(req.body);
    const operation=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'product-shots',subjectId:actor.userId});
    return operation.cached!==undefined?operation.cached:runProductRead(operation);
  });
  app.post(
    "/api/workspace/product-shots",
    { preHandler: auth, bodyLimit:4*1024*1024 },
    async (req) => {
      const product = z
          .string()
          .trim()
          .min(1)
          .max(200)
          .parse((req.query as any).product),
        u = req.auth!.user;
      if(ai.settings.ready())requireAiBridge(req);
      if (photos(db, u.id, product).length >= 6)
        throw new ApiError(400, "SHOT_LIMIT", "每个产品最多6张截图");
      let part, buffer: Buffer;
      try {
        part = await req.file({
          limits: { files: 1, fields: 0, fileSize: 3 * 1024 * 1024 },
        });
        if (!part) throw new ApiError(400, "FILE_REQUIRED", "请选择截图");
        buffer = await part.toBuffer();
      } catch (e: any) {
        if (e.code === "FST_REQ_FILE_TOO_LARGE")
          throw new ApiError(413, "FILE_TOO_LARGE", "每张截图不能超过3MB");
        throw e;
      }
      if (!["image/jpeg", "image/png"].includes(part.mimetype))
        throw new ApiError(400, "IMAGE_REQUIRED", "产品截图只能是jpg或png");
      let format: string;
      try {
        const image = sharp(buffer, {
          limitInputPixels: 24_000_000,
          failOn: "error",
        });
        const meta = await image.metadata();
        format = meta.format!;
        if (!["jpeg", "png"].includes(format)) throw new Error();
        await image.clone().raw().toBuffer();
      } catch {
        throw new ApiError(400, "BAD_IMAGE", "截图不是有效的jpg或png");
      }
      const id = randomUUID(),
        filename = id + (format === "jpeg" ? ".jpg" : ".png"),
        dir = resolve(config.dataDir, "media");
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, filename), buffer, { flag: "wx" });
      try {
        db.transaction(() => {
          if (photos(db, u.id, product).length >= 6)
            throw new ApiError(400, "SHOT_LIMIT", "每个产品最多6张截图");
          db.prepare(
            "INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,?)",
          ).run(
            id,
            u.id,
            product,
            part.filename.slice(0, 200),
            filename,
            format === "jpeg" ? "image/jpeg" : "image/png",
            buffer.length,
            now(),
            u.demo,
          );
          log(u, "upload_product_shot", id, { product });
        })();
      } catch (e) {
        unlinkSync(resolve(dir, filename));
        throw e;
      }
      let detected="", facts:string[]=[];
      if(ai.settings.ready()) {
        const allImages=photos(db,u.id,product).map((p:any)=>{const shot=db.prepare("SELECT filename,mime FROM product_shots WHERE id=? AND user_id=?").get(p.id,u.id) as any;return `data:${shot.mime};base64,${readFileSync(resolve(config.dataDir,"media",shot.filename)).toString("base64")}`;});
        const messages=[{role:'user',content:withImages(PRODUCT,allImages)}],shots=photos(db,u.id,product);
        const operation=ai.jobs.begin(requireAiBridge(req),'product-shots',u.id,hash(shots.map((s:any)=>s.id)),{product,shotId:id,messages},'/workspace/product-shots/model-result');
        return runProductRead(operation);
      }
      db.prepare("INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at").run(u.id,product,detected,JSON.stringify(facts),now());
      return {
        id,
        product,
        shots: photos(db, u.id, product),
        provider: ai.settings.ready()?"auto":"mock",
        detected,facts,
      };
    },
  );
  app.get(
    "/api/product-shots/:id",
    { preHandler: auth },
    async (req, reply) => {
      const id = uuid.parse((req.params as any).id),
        u = req.auth!.user,
        p = db
          .prepare("SELECT * FROM product_shots WHERE id=? AND user_id=?")
          .get(id, u.id) as any;
      if (!p || !/^[-a-f0-9]{36}\.(jpg|png)$/.test(p.filename))
        throw new ApiError(404, "NOT_FOUND", "截图没找到");
      const file = resolve(config.dataDir, "media", p.filename);
      if (!existsSync(file)) throw new ApiError(404, "NOT_FOUND", "截图没找到");
      return reply
        .type(p.mime)
        .header("Cache-Control", "private, no-store")
        .send(createReadStream(file));
    },
  );
  app.delete(
    "/api/workspace/product-shots/:id",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user,
        id = uuid.parse((req.params as any).id);
      const p = db
        .prepare("SELECT * FROM product_shots WHERE id=? AND user_id=?")
        .get(id, u.id) as any;
      if (!p) throw new ApiError(404, "NOT_FOUND", "截图没找到");
      db.prepare("DELETE FROM product_shots WHERE id=?").run(id);
      log(u, "remove_product_shot", id);
      return { ok: true };
    },
  );
  app.post("/api/workspace/chats/open", { preHandler: auth }, async (req) => {
    const i = z
        .object({
          benchmarkId:uuid.optional(),
          videoId: uuid.optional(),
          videoData: z.boolean().optional(),
          sourceKey: z.string().max(200).optional(),
          text: z.string().trim().max(12000).optional(),
          sourceProduct: z.string().max(200).optional(),
          product: z.string().max(200).optional(),
          from: z.enum(["link","video","shots","text"]).optional(),
          platform:z.enum(["douyin","wechat"]).optional(),
          author:z.string().max(200).optional(),
          title:z.string().max(2000).optional(),
          coverUrl:z.string().max(4096).refine(s=>!s || /^https:\/\//.test(s)).optional(),
          coverId:uuid.optional(),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    if(i.benchmarkId&&i.videoId)throw new ApiError(400,'SOURCE_CONFLICT','一次只能打开一条来源');
    const benchmark=i.benchmarkId?benchmarkRow(db,i.benchmarkId,u):null;
    if(benchmark){i.text=benchmark.text;i.sourceProduct=benchmark.category;i.title=benchmark.title;i.author=benchmark.author;i.platform=benchmark.platform==='file'?undefined:benchmark.platform;}
    const hot = i.videoId
      ? (i.videoData?videoDataRewriteSource(db,u,now(),i.videoId):visibleHot(db,u,now(),i.videoId))
      : undefined;
    if (i.videoId && !hot)
      throw new ApiError(403, "HOT_SCOPE", "只能打开本组或全公司近7天榜单里的爆款");
    // A ranked video can have no copy at all; without text there is nothing to write from (and source_text must not be undefined).
    if (hot && !String(hot.text || "").trim() && !i.text)
      throw new ApiError(400, "SOURCE_TEXT_MISSING", "这条爆款没登记文案，没法照着写");
    if(i.coverId&&(hot||!db.prepare('SELECT 1 FROM hot_source_covers WHERE id=? AND user_id=?').get(i.coverId,u.id)))throw new ApiError(403,'COVER_SCOPE','只能使用自己上传的外来爆款封面');
    if (!hot && !i.text)
      throw new ApiError(
        400,
        "SOURCE_REQUIRED",
        "先贴爆款原文，截图或视频请由好麦提取文字",
      );
    const key = benchmark?'benchmark:'+benchmark.id:hot?.id || i.sourceKey || "external-" + hash(JSON.stringify([i.from||"text",i.platform||"",i.author||"",i.title||"",i.text])),
      sourceProduct = editorialProduct(hot?.product || i.sourceProduct);
    const existing = activeChat(db,u.id,key,i.product);
    if (existing) return chatDto(db, existing);
    const id = randomUUID(),
      product = editorialProduct(i.product || sourceProduct);
    const state = {
      sourceKey:key,
      videoData:!!i.videoData,
      mode: null,
      product,
      detected: product,
      talent: "安然",
      cards: [],
      facts: [],
      sourceProductOverride:benchmark?sourceProduct:undefined,
      from:benchmark?'benchmark':hot?"group":i.from||"text",
      platform:i.platform||"",author:i.author||"",title:i.title||"",
      msgs: [
        {
          role: "ai",
          text: "爆款文案已经放在左边了。\n换产品：把产品截图拖进左边，点“仿写 3 篇”。\n不换产品：直接点“改写 3 篇”。",
        },
      ],
    };
    const recent = db
        .prepare("SELECT MAX(updated_at) t FROM conversations WHERE user_id=?")
        .get(u.id) as any,
      at = Math.max(now(), (recent.t || 0) + 1);
    db.prepare(
      "INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)",
    ).run(
      id,
      u.id,
      key+'#'+id,
      hot?.id || null,
      sourceProduct,
      hot?.text || i.text,
      benchmark?.cover_id?'/api/benchmark-covers/'+benchmark.cover_id:hot?.img || (i.coverId?'/api/hot-source-covers/'+i.coverId:'') || i.coverUrl || emptyImage,
      product,
      JSON.stringify(state),
      at,
      at,
      u.demo,
    );
    if(benchmark)db.prepare('UPDATE conversations SET benchmark_id=? WHERE id=?').run(benchmark.id,id);
    log(u, "open_editorial", id);
    return chatDto(
      db,
      db.prepare("SELECT * FROM conversations WHERE id=?").get(id),
    );
  });
  app.delete("/api/workspace/chats/:id", {preHandler:auth}, async(req)=>{
    const u=req.auth!.user,id=uuid.parse((req.params as any).id);
    const row=db.prepare("SELECT state_json FROM conversations WHERE id=? AND user_id=?").get(id,u.id) as any;
    if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
    if(JSON.parse(row.state_json).hiddenAt==null){
      db.prepare("UPDATE conversations SET state_json=json_set(state_json,'$.hiddenAt',?),version=version+1 WHERE id=? AND user_id=?").run(now(),id,u.id);
      log(u,"hide_editorial",id);
    }
    return {ok:true};
  });
  app.post(
    "/api/workspace/chats/:id/action",
    { preHandler: auth, bodyLimit:3*1024*1024 },
    async (req) => {
      const u = req.auth!.user,
        id = uuid.parse((req.params as any).id);
      let row = db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(id,u.id) as any;
      if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
      const hidden=JSON.parse(row.state_json).hiddenAt!=null;
      const sourceKey=chatSource(row),originId=row.id,originVersion=row.version;
      let flow:NativeAiOperation|undefined;
      let input;
      if((req.body as any)?.action==='modelResult'){
        const result=modelResultAction.parse(req.body),actor=requireAiBridge(req);
        flow=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'chat-action',subjectId:id});
        if(flow.kind!=='chat-action'||flow.subjectId!==id)throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到');
        if(hidden){if(flow.cached===undefined)ai.jobs.discard(flow);throw new ApiError(404,'NOT_FOUND','对话没找到');}
        if(flow.cached!==undefined)return flow.cached;
        input=chatAction.parse(flow.input);
      }else {if(hidden)throw new ApiError(404,'NOT_FOUND','对话没找到');input=chatAction.parse(req.body);}
      if (row.version !== input.expectedVersion){
        if(flow)ai.jobs.discard(flow);
        throw new ApiError(409, "CHAT_CHANGED", "这篇刚在别处改过，请重新打开");
      }
      const contextHash=chatContext(db,u.id,sourceKey);
      if(flow&&flow.contextHash!==contextHash){ai.jobs.discard(flow);throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');}
      if(!flow&&ai.settings.ready()&&['generate','revise','clone-lines'].includes(input.action))flow=ai.jobs.begin(requireAiBridge(req),'chat-action',id,contextHash,input,'/workspace/chats/'+id+'/action');
      const actionAi=flow?ai.forOperation(flow):ai;
      if(input.action==='clone-lines'){
        if(!flow)throw new ApiError(503,'AI_NOT_READY','模型还没准备好，请找管理员');
        try{
          const product=input.product??(input.cloneRequestId?'':row.product);let facts=JSON.parse(productFacts(db,u.id,product)?.facts_json||'[]'),detected:string|undefined;
          if(input.productImages?.length&&!facts.length){const recognized=await actionAi.chat(u.id,'认产品',[{role:'user',content:withImages(PRODUCT+'\n目标产品：'+product,input.productImages)}],v=>productOutput.parse(v));facts=recognized.facts;detected=recognized.product;}
          const review=input.cloneRequestId?readClonePriceReview(db,u.id,input.cloneRequestId,now()):undefined;
          const cents=review?review.price_cents:libraryProduct(db,product,u.demo)?.price_cents;
          const result=await rewriteCloneLines(actionAi,u.id,{...input,facts,price:cents==null?null:cents/100,sourceLines:cloneSourceLines.parse(input.sourceLines)});
          // Native results replay the complete operation. Persisting earlier skips
          // recognition on replay and changes the request occupying its first slot.
          if(detected!==undefined)db.prepare('INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at').run(u.id,product,detected,JSON.stringify(facts),now());
          return ai.jobs.complete(flow,{...result,facts});
        }
        catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};ai.jobs.discard(flow);throw e;}
      }
      let state = JSON.parse(row.state_json);
      if(input.supplement!==undefined){state.supplement=input.supplement;if(input.action==="talent")state.msgs.push({role:"me",text:input.supplement},{role:"ai",text:"补充的信息记住了，准备好后点左边出稿。"});}
      const known=productFacts(db,u.id,input.action==="product"?row.product:input.product||row.product);
      if(known){state.facts=JSON.parse(known.facts_json);state.detected=known.detected;}
      const images=()=>photos(db,u.id,input.product||row.product).map((p:any)=>{
        const shot=db.prepare("SELECT filename,mime FROM product_shots WHERE id=? AND user_id=?").get(p.id,u.id) as any;
        return /^[-a-f0-9]{36}\.(?:jpg|png)$/.test(shot.filename)?`data:${shot.mime};base64,${readFileSync(resolve(config.dataDir,"media",shot.filename)).toString("base64")}`:"";
      }).filter(Boolean);
      const makeProvider=()=>ai.settings.ready()?new RelayEditorialProvider(actionAi,u.id,{source:row.source_text,facts:(input.mode||state.mode)==='rewrite'?[]:state.facts||[],rewriteProduct:row.source_video_id?editorialProduct(row.source_product):editorialProduct(state.sourceProductOverride),supplement:input.supplement||state.supplement,images:input.action==="generate"&&!state.realGeneratedOnce?images():[],msgs:state.msgs,cards:state.cards,talent:state.talent}):new MockEditorialProvider();
      let provider=makeProvider();
      let renamedFrom="";
      let failed=false;
      let newConversation:any[]|undefined;
      let recognizedToSave:{product:string;detected:string;facts:string[]}|undefined;
      try {
      if (input.action === "generate") {
        const mode = input.mode || "rewrite";
        let product =
            mode === "rewrite"
              ? editorialProduct(state.sourceProductOverride || row.source_product)
              : input.product || row.product;
        if (mode === "imitate" && !photos(db, u.id, product).length)
          throw new ApiError(
            400,
            "SHOTS_REQUIRED",
            "先把要仿写的产品截图拖进左边",
          );
        if (product !== row.product) {
          const found = activeChat(db,u.id,sourceKey,product);
          if (found) {
            row = found;
            state = JSON.parse(row.state_json);
          } else {
            const nextId = randomUUID();
            newConversation=[
              nextId,
              u.id,
              sourceKey+'#'+nextId,
              row.source_video_id,
              row.source_product,
              row.source_text,
              row.source_img,
              product,
              JSON.stringify({...state,sourceKey,product,cards:[],generatedOnce:false,realGeneratedOnce:false}),
              now(),
              now(),
              u.demo,
            ];
            row = { ...row, id: nextId, source_key:sourceKey+'#'+nextId, product, version: 0 };
            state={...state,sourceKey,product,cards:[],generatedOnce:false,realGeneratedOnce:false};
          }
        }
        const recognized=productFacts(db,u.id,product);
        if(recognized?.detected){state.facts=JSON.parse(recognized.facts_json);state.detected=recognized.detected;}
        if(mode==="imitate"&&ai.settings.ready()&&!recognized?.detected&&!state.realGeneratedOnce){
          const result=await actionAi.chat(u.id,"认产品",[{role:"user",content:withImages(PRODUCT,images())}],v=>productOutput.parse(v));
          state.facts=result.facts;state.detected=result.product;
          recognizedToSave={product,detected:result.product,facts:result.facts};
        }
        provider=makeProvider();
        const drafts = await provider.generate({
          source: row.source_text,
          sourceProduct: row.source_product,
          product,
          mode,
          talent: input.talent || state.talent,
        });
        if(mode==='rewrite'&&!row.source_video_id){
          product=editorialProduct(state.sourceProductOverride ?? provider.lastProduct ?? row.source_product);
          const conflict=activeChat(db,u.id,sourceKey,product,row.id);
          if(conflict)throw new ApiError(409,'PRODUCT_CHAT_EXISTS','这个产品已有对话，请从我的仿写里接着改');
          row.product=product;row.source_product=product;
        }
        state = {
          ...state,
          mode,
          product,
          detected: mode==='rewrite'?product:state.detected || product,
          generatedOnce:true,
          realGeneratedOnce:provider instanceof RelayEditorialProvider || !!state.realGeneratedOnce,
          supplement:input.supplement || state.supplement || "",
          draftDays:{...state.draftDays,[String(beijingDay(now()))]:(state.draftDays?.[String(beijingDay(now()))]||0)+3},
          talent: input.talent || state.talent,
          cards: drafts.map((d, k) => ({
            n: k + 1,
            label: d.label,
            versions: [d.text],
            v: 0,
            checks: checkDraft(d.text, row.source_text, product),
          })),
          msgs: [
            ...state.msgs.map((m: any) => ({ ...m, cards: false })),
            {
              role: "me",
              text:
                (mode === "imitate" ? "仿写" : "改写") +
                " 3 篇 · " +
                [product,input.talent || state.talent].filter(Boolean).join(' · '),
            },
            {
              role: "ai",
              text: provider instanceof MockEditorialProvider?"写好了3篇示例稿，开头各不一样。点哪一句，就只改那一句。":((provider as RelayEditorialProvider).lastNote || "写好了3篇，开头各不一样。点哪一句，就只改那一句。"),
              cards: true,
            },
          ],
        };
      } else if (input.action === "talent") {
        state.talent = input.talent || state.talent;
      } else if(input.action === "source") {
        if(row.source_video_id || !sourceKey.startsWith("external-"))throw new ApiError(403,"SOURCE_READ_ONLY","本组爆款的原文不能改");
        if(!input.text)throw new ApiError(400,"SOURCE_REQUIRED","先把爆款原文给我");
        row.source_text=input.text;
        state.cards.forEach((card:Draft)=>card.checks=checkDraft(card.versions[card.v],row.source_text,row.product));
      } else if(input.action === "product") {
        if(!submitProduct(input.product))throw new ApiError(400,"PRODUCT_REQUIRED","先填产品全名");
        const sourceRole=input.productRole==='source'||input.productRole===undefined&&state.mode==='rewrite'&&!row.source_video_id;
        if(sourceRole&&row.source_video_id)throw new ApiError(403,'SOURCE_READ_ONLY','本组爆款使用已知的产品名');
        const other=activeChat(db,u.id,sourceKey,input.product,row.id);
        if(other)throw new ApiError(409,"PRODUCT_CHAT_EXISTS","这个产品已有对话，请从我的仿写里接着改");
        if(!sourceRole)renamedFrom=row.product;
        row.product=input.product;state.product=input.product;state.detected=input.product;
        if(sourceRole){row.source_product=input.product;state.sourceProductOverride=input.product;}
        state.cards.forEach((card:Draft)=>card.checks=checkDraft(card.versions[card.v],row.source_text,row.product));
      } else {
        const m = input.instruction.match(/第\s*([123一二三])\s*篇/),
          index = m
            ? (Number(m[1]) || ({ 一: 1, 二: 2, 三: 3 } as any)[m[1]]) - 1
            : input.card || 0;
        const card = state.cards[index] as Draft | undefined;
        if (!card)
          throw new ApiError(400, "DRAFT_REQUIRED", "先点“仿写3篇”或“改写3篇”");
        if (input.action === "undo") {
          card.v = Math.max(0, card.v - 1);
          card.checks = checkDraft(
            card.versions[card.v],
            row.source_text,
            row.product,
          );
        } else {
          if (!input.instruction.trim())
            throw new ApiError(400, "INSTRUCTION_REQUIRED", "先说说哪里要改");
          const kind =
            input.sentence !== undefined
              ? "sent"
              : input.kind ||
                (/开头|狠|钩子/.test(input.instruction)
                  ? "hook"
                  : /短|精简|删/.test(input.instruction)
                    ? "short"
                    : "oral");
          let revised;
          try {
            revised = await provider.revise({
              text: card.versions[card.v],
              sourceProduct: row.source_product,
              product: row.product,
              mode: state.mode,
              index,
              kind,
              sentence: input.sentence,
              instruction: input.instruction,
            });
          } catch (e) { throw e; }
          card.versions = card.versions
            .slice(0, card.v + 1)
            .concat(revised.text)
            .slice(-30);
          card.v = card.versions.length - 1;
          card.checks = checkDraft(revised.text, row.source_text, row.product);
          state.revisionCount=(state.revisionCount||0)+1;
          state.msgs.push(
            { role: "me", text: input.instruction },
            { role: "ai", text: revised.note },
          );
        }
      }
      } catch(e) {
        if(e instanceof NativeModelRequired)return {needModel:e.needModel};
        if(e instanceof ApiError && (e.status<500 || e.code==="AI_DAILY_LIMIT")){if(flow)ai.jobs.discard(flow);throw e;}
        if(!["generate","revise"].includes(input.action))throw e;
        failed=true;
        state.msgs.push({role:"me",text:input.instruction||(input.action==="generate"?"出 3 篇":"改稿")},{role:"ai",text:e instanceof ApiError&&['AI_NETWORK','AI_TIMEOUT','AI_CANCELED','AI_FORMAT'].includes(e.code)?e.message:"这次没写出来，再点一次"});
      }
      const recent = db
        .prepare("SELECT MAX(updated_at) t FROM conversations WHERE user_id=?")
        .get(u.id) as any;
      let nativeResponse:unknown;
      const saved = db.transaction(()=>{
        if(!db.prepare(`SELECT 1 FROM conversations WHERE id=? AND user_id=? AND version=? AND ${chatVisibleSql}`).get(originId,u.id,originVersion))throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');
        if(flow&&flow.contextHash!==chatContext(db,u.id,sourceKey))throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');
        if(newConversation){db.prepare('INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)').run(...newConversation);if(row.benchmark_id)db.prepare('UPDATE conversations SET benchmark_id=? WHERE id=?').run(row.benchmark_id,row.id);}
        if(db.prepare('SELECT 1 FROM conversations WHERE user_id=? AND source_key=? AND product=? AND id<>?').get(u.id,row.source_key,row.product,row.id)){
          row.source_key=sourceKey+'#'+row.id;state.sourceKey=sourceKey;
        }
        if(recognizedToSave)db.prepare('INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at').run(u.id,recognizedToSave.product,recognizedToSave.detected,JSON.stringify(recognizedToSave.facts),now());
        const result = db
        .prepare(
          `UPDATE conversations SET state_json=?,source_key=?,source_text=?,product=?,source_product=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND ${chatVisibleSql}`,
        )
        .run(
          JSON.stringify(state),
          row.source_key,
          row.source_text,
          row.product,
          row.source_product,
          Math.max(now(), (recent.t || 0) + 1),
          row.id,
          u.id,
          row.version,
        );
        if(!result.changes)throw new ApiError(409,"CHAT_CHANGED","这篇刚在别处改过，请重新打开");
        if(row.benchmark_id&&state.cards?.length){db.prepare('UPDATE conversations SET benchmark_first_generated_at=COALESCE(benchmark_first_generated_at,?) WHERE id=?').run(now(),row.id);db.prepare('UPDATE benchmark_assignments SET removed_at=? WHERE benchmark_id=? AND assignee_id=? AND removed_at IS NULL').run(now(),row.benchmark_id,u.id);}
        if(renamedFrom && known){
          db.prepare("UPDATE product_facts SET detected=?,updated_at=? WHERE user_id=? AND (product=? OR detected=?)").run(row.product,now(),u.id,renamedFrom,renamedFrom);
          db.prepare("INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at").run(u.id,row.product,row.product,known.facts_json,now());
        }
        if(flow)nativeResponse=ai.jobs.complete(flow,{...chatDto(db,db.prepare('SELECT * FROM conversations WHERE id=?').get(row.id)),provider:ai.settings.ready()?'auto':'mock',failed});
        return result;
      })();
      if (!saved.changes)
        throw new ApiError(409, "CHAT_CHANGED", "这篇刚在别处改过，请重新打开");
      log(u, "edit_editorial", row.id, { action: input.action });
      if(nativeResponse!==undefined)return nativeResponse;
      return {
        ...chatDto(
          db,
          db.prepare("SELECT * FROM conversations WHERE id=?").get(row.id),
        ),
        provider: ai.settings.ready()?"auto":"mock", failed,
      };
    },
  );
  app.post('/api/workspace/publish-jobs/recover-unstarted',{preHandler:auth},async req=>{
    const input=z.object({publicationIds:z.array(uuid).max(200),message:z.string().min(1).max(200),notStarted:z.boolean().optional()}).strict().parse(req.body);
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    return failUnstarted(db,req.auth!.user,input.publicationIds,input.message,now(),input.notStarted);
  });
  app.post('/api/workspace/publish-jobs/:id/prepare',{preHandler:auth},async req=>{
    const input=z.object({itemId:uuid}).strict().parse(req.body);
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    const {user,session}=req.auth!,jobId=uuid.parse((req.params as any).id),deviceId=session.device_id||'demo';
    const missing=await missingPublishIntroObject(db,config.videoStorage,user,jobId,input.itemId,deviceId,now());
    return preparePublish(db,user,jobId,input.itemId,deviceId,now(),undefined,missing);
  });
  app.post('/api/workspace/publish-jobs/:id/intro-check',{preHandler:auth},async req=>{
    const {session,user}=req.auth!;
    if(session.kind!=='token'&&!user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    const input=z.object({itemId:uuid,introId:uuid}).strict().parse(req.body);
    const jobId=uuid.parse((req.params as any).id),deviceId=session.device_id||'demo';
    const missing=await missingPublishIntroObject(db,config.videoStorage,user,jobId,input.itemId,deviceId,now(),input.introId);
    return recheckPublishIntro(db,user,jobId,input.itemId,input.introId,deviceId,now(),missing);
  });
  app.post('/api/workspace/publish-jobs/:id/attempt',{preHandler:auth},async req=>{
    const {session,user}=req.auth!;
    if(session.kind!=='token'&&!user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    const jobId=uuid.parse((req.params as any).id),deviceId=session.device_id||'demo',at=now();
    const input=z.discriminatedUnion('action',[
      z.object({action:z.literal('begin'),attemptId:uuid}).strict(),
      z.object({action:z.literal('prepare'),attemptId:uuid,itemId:uuid}).strict(),
      z.object({action:z.literal('recover'),attemptId:uuid,publicationIds:z.array(uuid).min(1).max(200),message:z.string().min(1).max(200)}).strict(),
    ]).parse(req.body);
    const attempt={attemptId:input.attemptId,deviceId};
    if(input.action==='begin')return beginPublishAttempt(db,user,jobId,attempt,at);
    if(input.action==='prepare'){
      const missing=await missingPublishIntroObject(db,config.videoStorage,user,jobId,input.itemId,deviceId,at);
      return preparePublish(db,user,jobId,input.itemId,deviceId,now(),input.attemptId,missing,session.id);
    }
    return recoverPublishAttempt(db,user,jobId,attempt,input.publicationIds,input.message,at);
  });
  app.post("/api/workspace/publish-jobs", { preHandler: auth }, async (req) => {
    const plan = publishingPlan.parse(req.body),
      {user:u,session}=req.auth!,
      digest = hash(plan);
    const qihaoSessionId=plan.qihaoPreparation===1&&session.kind==='token'&&session.device_id?session.id:undefined;
    if(plan.qihaoAuto){
      requireNativeAiRequest(req);
      if(!qihaoSessionId||plan.items.length!==1)throw new ApiError(403,'QIHAO_AUTO','好麦一次只能自动发一条起号片');
    }
    const requestedAccounts=plan.items.map(i=>({videoId:i.videoId,accountId:i.accountId,canonical:resolveAccountId(db,i.accountId)}));
    const echo=(job:ReturnType<typeof jobDto>)=>({...job,items:job.items.map((i:any)=>({...i,account_id:requestedAccounts.find(a=>a.videoId===i.video_id&&a.canonical===i.account_id)?.accountId||i.account_id}))});
    const existing = db
      .prepare("SELECT * FROM publish_jobs WHERE user_id=? AND request_id=?")
      .get(u.id, plan.requestId) as any;
    if (existing) {
      for (const item of plan.items) {
        ownVideo(db, u, item.videoId);
        item.accountId=resolveAccountId(db,item.accountId);publishingAccount(db, u, item.accountId);
      }
      if (existing.payload_hash !== digest)
        throw new ApiError(409, "PLAN_CONFLICT", "同一个发布编号不能改内容");
      return echo(jobDto(existing.id, u.id,req.auth!.session.device_id));
    }
    const id = randomUUID(),withIntros=introEnabled(db,req),createdAt=now();
    db.transaction(() => {
      const pairs = new Set();
      const slots=new Map<string,string>();
      let dedupCatalog:Catalog|undefined,dedupAccounts:string[]|undefined;
      const scheduledDuplicate=db.prepare(`SELECT 1 FROM publish_items
        WHERE video_id=? AND account_id=? AND scheduled_at IS ? AND (? OR repeat_id IS NOT NULL) AND
          (result IN ('pending','scheduled','uncertain') OR
            (result='published' AND scheduled_at IS NOT NULL) OR (result='failed' AND not_started=0)) LIMIT 1`);
      for (const i of plan.items) {
        const v = ownVideo(db, u, i.videoId);
        if(v.line==='dedup'||v.line==='autoedit'){
          const file=db.prepare("SELECT file_key,filename,product_confirmed,source_json FROM source_files WHERE video_id=? AND user_id=? AND (?='dedup' OR file_key LIKE 'make:%')").get(v.id,u.id,v.line) as any;
          if(file&&dedupOutput(v.line,file.file_key,file.filename)){
            const source=JSON.parse(file.source_json||'{}');
            const repeat=i.repeatId?JSON.parse(ownedRepeat(db,u,i.repeatId).metadata_json):undefined;
            if(!(repeat?.traffic??source.traffic)){
              if(!dedupCatalog){const group=productCatalog(db,u);dedupCatalog={names:group.names.filter(productChoice),aliases:group.aliases};}
              dedupAccounts??=db.prepare(`SELECT name FROM accounts a WHERE ${accountUserSql()}`).pluck().all(u.id,u.id) as string[];
              const product=file.product_confirmed===0?'':v.product;
              const clue=dedupFileProduct(file.filename,source.folderName||'',product,dedupCatalog,dedupAccounts,v.copy,source.reviewedDedupProduct===product);
              if(!product||clue!==undefined&&clue!==product)
                throw new ApiError(409,'DEDUP_PRODUCT_REVIEW','这条去重片的产品还要确认，请先在原片的发布单选对产品，再核对挂车');
              if(repeat?.product!==undefined&&!sameProduct(product,repeat.product,dedupCatalog.aliases))
                throw new ApiError(409,'DEDUP_PRODUCT_REVIEW','这条重发安排的产品和原片对不上，请选原片实际卖的产品，再核对挂车');
            }
          }
        }
        i.accountId=resolveAccountId(db,i.accountId);
        publishingAccount(db, u, i.accountId);
        if(i.repeatId){
          const repeat=editableRepeat(db,u,i.repeatId);
          if(repeat.video_id!==i.videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','这条发布安排对应另一条片子');
          if(pairs.has(i.repeatId))throw new ApiError(400,'DUPLICATE_FILE','同一行发布安排只能提交一次');
          pairs.add(i.repeatId);
        }
        if (pairs.has(i.videoId + ":" + i.accountId))
          throw new ApiError(400, "DUPLICATE_FILE", "同一个文件和号只能放一次");
        pairs.add(i.videoId + ":" + i.accountId);
        if (v.status !== "ready" && !(i.repeatId && v.status==='published'))
          throw new ApiError(409, "STATE_CHANGED", "只能发可以发的片子");
        if(db.prepare('SELECT 1 FROM editing_recuts WHERE old_video_id=? AND replaced_at IS NULL').get(v.id))
          throw new ApiError(409,'EDIT_RECUT_ACTIVE','这条正在重剪，请等新版收件');
        const slotId=checkQihaoPublish(db,u,createdAt,i,plan.qihaoAuto===1);
        if(plan.qihaoAuto&&!slotId)throw new ApiError(403,'QIHAO_AUTO','只有起号片可以自动发');
        if(slotId&&!qihaoSessionId)
          throw new ApiError(409,'QIHAO_HOST_OLD','请用支持起号排片的好麦发布这条片子');
        if(slotId)slots.set(i.videoId,slotId);
        if(scheduledDuplicate.get(i.videoId,i.accountId,Number.isSafeInteger(i.scheduledAt)?i.scheduledAt:null,Number(!!i.repeatId)))
          throw new ApiError(409,"ALREADY_QUEUED","同一个片子已经在这个号排了同一时间");
        if(i.repeatId)continue;
        const publication=db
            .prepare(
              "SELECT result FROM publications p WHERE video_id=? AND account_id=? AND NOT EXISTS (SELECT 1 FROM publish_items i WHERE i.publication_id=p.client_publication_id AND i.repeat_id IS NOT NULL) AND (result IN ('published','uncertain') OR (result='failed' AND NOT EXISTS (SELECT 1 FROM publish_items i WHERE i.publication_id=p.client_publication_id AND i.not_started=1)))",
            )
            .get(i.videoId, i.accountId) as any;
        const queued=db
            .prepare(
              "SELECT result FROM publish_items WHERE video_id=? AND account_id=? AND repeat_id IS NULL AND (result IN ('pending','scheduled','published','uncertain') OR (result='failed' AND not_started=0))",
            )
            .get(i.videoId, i.accountId) as any;
        if(publication||queued)
          throw new ApiError(
            409,
            "ALREADY_QUEUED",
            [publication?.result,queued?.result].some(result=>['published','scheduled'].includes(result))?'这条已经在这个号上发过了（或定好时了）':'这条已经开始过，先到视频号看一下有没有发出',
          );
      }
      db.prepare("INSERT INTO publish_jobs VALUES (?,?,?,?,?,?,?)").run(
        id,
        u.id,
        plan.requestId,
        digest,
        plan.renameAfter ? 1 : 0,
        createdAt,
        u.demo,
      );
      const trafficSource = db.prepare("SELECT 1 FROM source_files WHERE video_id=? AND json_extract(CASE WHEN json_valid(source_json) THEN source_json END,'$.traffic')=1");
      let talentResolver:ReturnType<typeof introTalentResolver>|undefined;
      const talentFor=(videoId:string,accountId:string)=>{
        talentResolver??=introTalentResolver(db,u.demo);
        return talentResolver.forVideo(videoId,accountId);
      };
      for (const i of plan.items) {
        const qihaoSlot=slots.get(i.videoId)??null;
        const repeat=i.repeatId?editableRepeat(db,u,i.repeatId):undefined;
        const repeatTraffic=repeat?JSON.parse(repeat.metadata_json).traffic:undefined;
        const traffic = !!qihaoSlot||(repeatTraffic??!!trafficSource.get(i.videoId)),itemId=randomUUID();
        const {introId,mismatch,missing}=withIntros&&!qihaoSlot?resolveIntro(i,u,talentFor):{introId:null,mismatch:null,missing:false};
        db.prepare(
          "INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_link,product_name,is_original,description,short_title,ai_label,updated_at,demo,comment_selection,intro_id,qihao_slot_id,qihao_auto,repeat_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ).run(
          itemId,
          id,
          i.videoId,
          i.accountId,
          randomUUID(),
          Number.isSafeInteger(i.scheduledAt)?i.scheduledAt:null,
          traffic ? null : i.productLink,
          traffic ? "" : i.productName,
          i.isOriginal ? 1 : 0,
          i.description,
          i.shortTitle,
          i.aiLabel,
          now(),
          u.demo,
          i.commentSelection ? 1 : 0,
          introId,
          qihaoSlot,
          plan.qihaoAuto??0,
          i.repeatId??null,
        );
        if(missing)failPublishIntro(db,itemId,INTRO_ERRORS.intro_missing,createdAt,'intro_missing');
        else if(mismatch)failPublishIntro(db,itemId,mismatch,createdAt);
        else {
          const schedule=publishScheduleProblem(i.scheduledAt,createdAt);
          if(schedule)failPublishPreflight(db,itemId,schedule.message,createdAt);
        }
      }
      // The attempt header predates Qihao. Keep the bridge opt-in on the creating login.
      if(slots.size) audit(db,u,"qihao_publish_session",id,{sessionId:qihaoSessionId},createdAt);
      log(u, "prepare_publish", id, { count: plan.items.length });
    }).immediate();
    return echo(jobDto(id, u.id,req.auth!.session.device_id));
  });
  function resolveIntro(item:{videoId:string;accountId:string;introId?:string|null},u:UserRow,talentFor:(videoId:string,accountId:string)=>string|null){
    const introId=item.introId===undefined
      ? (db.prepare('SELECT intro_id FROM video_intros WHERE video_id=?').get(item.videoId) as {intro_id:string|null}|undefined)?.intro_id??null
      : item.introId;
    const intro=introId?findIntro(db,introId,u.demo):undefined;
    const missing=!!introId&&introUnavailable(intro);
    const mismatch=intro?.kind==='talent'?introTalentError(intro,talentFor(item.videoId,item.accountId)):null;
    return {introId:intro?.id??null,mismatch,missing};
  }
  // checkAccounts=false only for reporting results: work already sent must come back even if
  // another row's account was retired or moved meanwhile (the job owner check above still applies).
  function jobDto(id: string, userId: string,deviceId:string|null=null,checkAccounts=true) {
    const j = db
      .prepare("SELECT * FROM publish_jobs WHERE id=? AND user_id=?")
      .get(id, userId) as any;
    if (!j) throw new ApiError(404, "NOT_FOUND", "发布单没找到");
    const items=db.prepare('SELECT p.*,a.name account,v.product,s.filename,s.folder_ref,s.file_key,q.day qihao_day FROM publish_items p JOIN accounts a ON a.id=p.account_id JOIN videos v ON v.id=p.video_id LEFT JOIN source_files s ON s.video_id=p.video_id LEFT JOIN qihao_slots q ON q.id=p.qihao_slot_id WHERE p.job_id=? ORDER BY p.rowid').all(id) as any[];
    const actor=getUser(db,userId)!;
    if(checkAccounts)for(const item of items)if(item.result==='pending')publishingAccount(db,actor,item.account_id);
    const withIntros=!!deviceId&&introDeviceSupports(db,userId,deviceId);
    let talentResolver:ReturnType<typeof introTalentResolver>|undefined;
    return {
      id: j.id,
      publishAttempt: 1,
      ...(items.some(item=>item.qihao_auto===1)?{qihaoAuto:1}:{}),
      introCheck: 1,
      renameAfter: !!j.rename_after,
      items:items.map(item=>{
        let intro=null;
        if(withIntros&&item.intro_id&&item.intro_error_code!=='intro_talent_mismatch'){
          talentResolver??=introTalentResolver(db,actor.demo);
          if(!publishIntroMismatch(db,actor.demo,item,talentResolver))intro=introPayload(db,config,item.intro_id,now());
        }
        return {...item,...(withIntros?{intro}:{}),can_retry:item.result==='failed'&&item.not_started===1,
          can_confirm_absent:canConfirmAbsent(db,item,now()),legacy_capture_device:legacyCaptureDevice(db,userId,deviceId),
          ...publicationAutoCheck(db,item,now())};
      }),
    };
  }
  app.get(
    "/api/workspace/publish-jobs/:id",
    { preHandler: auth },
    async (req) => {
      const job=jobDto(uuid.parse((req.params as any).id),req.auth!.user.id,req.auth!.session.device_id);
      const native=req.auth!.session.kind==='token'&&req.headers['x-haomai-request']!=='web';
      const legacy=native&&req.headers['x-haomai-publish-attempt']!=='1';
      if(native&&job.items.some(item=>item.result==='pending'&&item.qihao_slot_id)&&
          (legacy||!hasQihaoPublishSession(db,job.id,req.auth!.session.id))){
        job.items=job.items.filter(item=>!item.qihao_slot_id);
        if(!job.items.some(item=>item.result==='pending'))
          throw new ApiError(409,'QIHAO_HOST_OLD','请用支持起号排片的好麦发布这条片子');
      }
      if(native&&
          job.items.some(item=>item.result==='pending'&&item.intro_id)&&!hasRemotePrepare(introClientVersion(db,req)??null)&&!introEnabled(db,req))
        throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
      // Old native publishers throw if they see a server-rejected row in a live
      // batch. The web sheet still receives the whole job and each failed reason.
      if(legacy&&job.items.some(item=>item.result==='pending'))
        return {...job,items:job.items.filter(item=>item.result!=='failed'||item.not_started!==1)};
      return job;
    },
  );
  const reviewItem=(publicationId:string,userId:string)=>{
    const p=db.prepare('SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=? AND j.user_id=?').get(publicationId,userId) as any;
    if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');return p;
  };
  app.post('/api/workspace/publish-records/capture-checks',{preHandler:auth},async req=>{
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','作品核对请由好麦设备报数');
    const input=z.object({checks:z.array(z.object({publicationId:uuid,complete:z.literal(true),windowFrom:z.number().int().positive(),windowTo:z.number().int().positive(),checkedAt:z.number().int().positive()}).strict()).min(1).max(200)}).strict().parse(req.body);
    // 11-10: one check that did not cover its row used to refuse the whole batch, and with it every other row's check
    // and the reconcile after it. Keep the ones that cover their row; name the rest in the log (ids and times only).
    const u=req.auth!.user,at=now(),skipped:{publicationId:string;reason:string}[]=[];let recorded=0;
    db.transaction(()=>{for(const check of input.checks){
      let p:any;try{p=reviewItem(check.publicationId,u.id);}catch(e){if(!(e instanceof ApiError))throw e;skipped.push({publicationId:check.publicationId,reason:'not this user’s'});continue;}
      const problem=captureCheckProblem(db,p,check,at);if(problem){skipped.push({publicationId:check.publicationId,reason:problem});continue;}
      recordCaptureCheck(db,u,p,check,at);recorded++;
    }})();
    if(skipped.length)console.warn(JSON.stringify({msg:'publish capture checks skipped',userId:u.id,recorded,skipped}));
    return {ok:true,recorded,skipped:skipped.length};
  });
  app.post('/api/workspace/publish-records/:publicationId/confirm-absent',{preHandler:auth},async req=>{
    const publicationId=uuid.parse((req.params as any).publicationId);
    const input=z.object({confirmed:z.literal(true),legacyHost:z.boolean().optional()}).strict().parse(req.body);
    const u=req.auth!.user;
    db.transaction(()=>{
      const legacy=input.legacyHost===true&&(!!u.demo||legacyCaptureDevice(db,u.id,req.auth!.session.device_id));
      confirmAbsent(db,u,reviewItem(publicationId,u.id),now(),legacy);
    })();return {ok:true};
  });
  app.post(
    "/api/workspace/publish-records/reconcile",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user;
      if (req.auth!.session.kind !== "token" && !u.demo)
        throw new ApiError(
          403,
          "TOKEN_REQUIRED",
          "正式作品核对请由好麦设备报数",
        );
      const input = z
        .object({
          items: z
            .array(
              z
                .object({
                  publicationId: uuid,
                  externalId: z.string().min(1).max(200),
                  publishedAt: z.number().int().min(1),
                })
                .strict(),
            )
            .min(1)
            .max(200),
        })
        .strict()
        .parse(req.body);
      db.transaction(() => {
        for (const r of input.items) {
          const p = db
            .prepare(
              "SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.publication_id=?",
            )
            .get(u.id, r.publicationId) as any;
          if (!p)
            throw new ApiError(403, "PUBLICATION_SCOPE", "发布记录不属于你");
          if (r.publishedAt > now() + 300000)
            throw new ApiError(400, "FUTURE_TIME", "实际发布时间不能在未来");
          if(!platformIdentityAvailable(db,p.account_id,p.publication_id,r.externalId))throw new ApiError(409,'PLATFORM_WORK_CLAIMED','这个作品编号已经属于另一条发布记录，正在核对');
          const hex = createHash("sha256")
            .update(p.publication_id + ":" + r.externalId + ":" + r.publishedAt)
            .digest("hex");
          const key =
            hex.slice(0, 8) +
            "-" +
            hex.slice(8, 12) +
            "-4" +
            hex.slice(13, 16) +
            "-a" +
            hex.slice(17, 20) +
            "-" +
            hex.slice(20, 32);
          appendWorkspaceEvent(
            db,
            u,
            p.video_id,
            "publication_result",
            {
              publicationId: p.publication_id,
              externalId: r.externalId,
              accountId: p.account_id,
              result: "published",
              publishedAt: r.publishedAt,
              scheduledAt: p.scheduled_at,
              productLink: p.product_link,
              productName: p.product_name,
              isOriginal: !!p.is_original,
              description: p.description,
              shortTitle: p.short_title,
              aiLabel: p.ai_label,
            },
            now(),
            key,
          );
        }
      })();
      return { ok: true };
    },
  );
  app.post(
    "/api/workspace/publish-jobs/:id/results",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user;
      if (req.auth!.session.kind !== "token" && !u.demo)
        throw new ApiError(
          403,
          "TOKEN_REQUIRED",
          "正式发布结果请由好麦设备报数",
        );
      const id = uuid.parse((req.params as any).id);
      jobDto(id, u.id, null, false);
      const input = z
        .object({
          results: z
            .array(
              z
                .object({
                  itemId: uuid,
                  eventId: uuid,
                  result: z.enum([
                    "scheduled",
                    "published",
                    "failed",
                    "uncertain",
                  ]).optional(),
                  publishedAt: z.number().int().optional(),
                  externalId: z.string().min(1).max(200).optional(),
                  notStarted: z.boolean().optional(),
                  status: z.enum(['scheduled','published','failed','uncertain']).optional(),
                  code: z.enum(['intro_missing','disk_full','intro_splice_failed']).optional(),
                  introId: uuid.nullable().optional(),
                  message: z.string().max(200).default(""),
                })
                .strict().refine(r=>!!(r.result||r.status)&&(!r.result||!r.status||r.result===r.status),'发布结果不一致').transform(({status,...r})=>({...r,result:r.result||status!})),
            )
            .min(1)
            .max(200),
        })
        .strict()
        .parse(req.body);
      const submittedResults=new Map(input.results.map(result=>[result.itemId,{...result}]));
      db.transaction(() => {
        for (const r of input.results) {
          const p = db
            .prepare("SELECT * FROM publish_items WHERE id=? AND job_id=?")
            .get(r.itemId, id) as any;
          if (!p) throw new ApiError(403, "ITEM_SCOPE", "这行不属于这个发布单");
          if(p.intro_error_code==='intro_talent_mismatch'&&p.not_started===1&&!r.externalId&&['failed','uncertain'].includes(r.result))continue;
          if(r.introId!==undefined&&r.introId!==p.intro_id)throw new ApiError(409,'INTRO_RESULT_MISMATCH','开头和发布任务不一致');
          if(r.code){if(r.result!=='failed'||!p.intro_id)throw new ApiError(400,'INTRO_RESULT_INVALID','开头失败结果不对');r.notStarted=true;r.message=r.message||INTRO_ERRORS[r.code];}
          if(r.externalId&&!platformIdentityAvailable(db,p.account_id,p.publication_id,r.externalId))throw new ApiError(409,'PLATFORM_WORK_CLAIMED','这个作品编号已经属于另一条发布记录，正在核对');
          if(p.result==='failed'&&p.not_started===1&&!r.externalId&&['failed','uncertain'].includes(r.result)&&db.prepare("SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?").get(p.publication_id)){
            audit(db,u,'publish_stale_result_ack',p.publication_id,{eventId:r.eventId,result:r.result,afterAbsenceConfirmation:true},now());continue;
          }
          // A stale outbox entry must be acknowledged without undoing a later
          // confirmed publication. Old hosts require the submitted result in ACK.
          if((p.result==='published'&&r.result!=='published')||(p.result==='scheduled'&&!['scheduled','published'].includes(r.result))){
            if(r.result==='scheduled')audit(db,u,'publish_stale_result_ack',p.publication_id,{eventId:r.eventId,result:r.result},now());
            else appendWorkspaceEvent(db,u,p.video_id,'publication_result',{publicationId:p.publication_id,accountId:p.account_id,result:r.result,isOriginal:!!p.is_original,description:p.description,message:r.message},now(),r.eventId);
            continue;
          }
          // A failed outbox report cannot release a row already awaiting review.
          if(p.result==='uncertain'&&r.result==='failed'){
            audit(db,u,'publish_stale_result_ack',p.publication_id,{eventId:r.eventId,result:r.result},now());
            continue;
          }
          if(r.result==='failed'){
            if(!r.code&&failedNeedsReview(db,p.publication_id,r.notStarted,r.message,now())){
              r.result='uncertain';r.message='正在去作品列表核对；未确认前不会重复发布';
            }else r.notStarted=true;
          }
          if(r.result==='published')r.message='已发';
          if (r.publishedAt !== undefined && r.result !== "published")
            throw new ApiError(
              400,
              "PUBLICATION_TIME",
              "只有实际已发才带发出时间",
            );
          if (p.result_event_key === r.eventId) {
            const event = db
              .prepare(
                "SELECT payload_json FROM video_events WHERE client_event_id=?",
              )
              .get(r.eventId) as any;
            if (
              p.result !== r.result || p.message !== r.message ||
              (event &&
                r.publishedAt !== undefined &&
                JSON.parse(event.payload_json).data.publishedAt !==
                  r.publishedAt) || (event && r.externalId!==undefined&&JSON.parse(event.payload_json).data.externalId!==r.externalId)
            )
              throw new ApiError(
                409,
                "EVENT_CONFLICT",
                "同一结果编号不能改内容",
              );
            continue;
          }
          if (p.result === "published" && r.result !== "published")
            throw new ApiError(409, "PUBLISHED", "已经发布的记录不能倒退");
          if(p.result==='scheduled'&&!['published','scheduled'].includes(r.result))
            throw new ApiError(409,'SCHEDULED','已经排好的记录不能改成可重发，请先核对平台');
          if (r.result === "scheduled" && p.scheduled_at === null)
            throw new ApiError(400, "SCHEDULE_REQUIRED", "这行没有定时时间");
          const publishedAt = r.publishedAt ?? now();
          if (publishedAt > now() + 300000)
            throw new ApiError(
              400,
              "FUTURE_TIME",
              "实际发布成功时间不能在未来",
            );
          if (r.result !== "scheduled")
            appendWorkspaceEvent(
              db,
              u,
              p.video_id,
              "publication_result",
              {
                publicationId: p.publication_id,
                externalId: r.externalId,
                notStarted: r.notStarted,
                accountId: p.account_id,
                result: r.result,
                publishedAt: r.result === "published" ? publishedAt : undefined,
                scheduledAt: p.scheduled_at,
                productLink: p.product_link,
                productName: p.product_name,
                isOriginal: !!p.is_original,
                description: p.description,
                shortTitle: p.short_title,
                aiLabel: p.ai_label,
                message: r.message,
              },
              now(),
              r.eventId,
            );
          db.prepare(
            "UPDATE publish_items SET result=?,result_event_key=?,message=?,updated_at=?,external_id=COALESCE(?,external_id),published_at=?,not_started=? WHERE id=?",
          ).run(r.result, r.eventId, r.result==='published'?'已发':r.message, now(),r.externalId||null,r.result==='published'?publishedAt:null,r.result==='failed'&&r.notStarted?1:0, p.id);
          if(r.code)db.prepare('UPDATE publish_items SET intro_error_code=? WHERE id=?').run(r.code,p.id);
          if(p.intro_id&&r.result==='published'&&!db.prepare('SELECT 1 FROM publications WHERE client_publication_id=? AND result=\'published\'').get(p.publication_id))
            recordIntroUse(db,p,publishedAt);
          if (r.result === "scheduled") refreshCommentSelectionHabit(db, p.account_id);
        }
        log(u, "publish_results", id, { count: input.results.length });
      })();
      const current=jobDto(id,u.id,req.auth!.session.device_id,false);
      return {...current,items:current.items.map(item=>{
        const submitted=submittedResults.get(item.id);return submitted?{...item,effective_result:item.result,result:submitted.result,result_event_key:submitted.eventId}:item;
      })};
    },
  );
}
