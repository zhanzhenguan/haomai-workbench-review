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

export type Guard = (req: FastifyRequest) => Promise<void>;
export const emptyImage =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='640'/%3E";
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const dateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
}).format;
export function ownVideo(db: LedgerDatabase, user: UserRow, id: string) {
  const video = db
    .prepare("SELECT * FROM videos WHERE id=? AND user_id=?")
    .get(id, user.id) as any;
  if (!video) throw new ApiError(403, "VIDEO_SCOPE", "这条片子不属于你");
  return video;
}
export function ownAccount(db: LedgerDatabase, user: UserRow, id: string) {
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
export function readProductCatalog(db: LedgerDatabase, user: UserRow) {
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
export type Catalog=ReturnType<typeof readProductCatalog>;
export const catalogs=new WeakMap<LedgerDatabase,Map<string,{revision:string;value:Catalog}>>();
export function productCatalog(db: LedgerDatabase, user: UserRow):Catalog {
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
export function photos(db: LedgerDatabase, userId: string, product: string) {
  return db
    .prepare(
      "SELECT id,name,product,bytes,mime FROM product_shots WHERE user_id=? AND (product=? OR product IN (SELECT product FROM product_facts WHERE user_id=? AND detected=?)) ORDER BY created_at,id LIMIT 6",
    )
    .all(userId, product, userId, product)
    .map((p: any) => ({ ...p, url: "/api/product-shots/" + p.id }));
}
export function productFacts(db:LedgerDatabase,userId:string,product:string) {
  return db.prepare("SELECT detected,facts_json FROM product_facts WHERE user_id=? AND (product=? OR detected=?) ORDER BY CASE WHEN product=? THEN 0 ELSE 1 END,updated_at DESC LIMIT 1").get(userId,product,product,product) as any;
}
// Keep hidden history intact despite the legacy UNIQUE(user_id,source_key,product).
// New rows have their own storage key; the original source identity stays in state.
export const chatSourceSql = "COALESCE(json_extract(state_json,'$.sourceKey'),source_key)";
export const chatVisibleSql = "json_extract(state_json,'$.hiddenAt') IS NULL";
export function chatSource(row:any):string { return JSON.parse(row.state_json).sourceKey || row.source_key; }
export function activeChat(db:LedgerDatabase,userId:string,key:string,product?:string,exceptId="") {
  return db.prepare(`SELECT * FROM conversations WHERE user_id=? AND ${chatSourceSql}=? AND ${chatVisibleSql} AND id<>?${product===undefined?'':' AND product=?'} ORDER BY updated_at DESC,id LIMIT 1`)
    .get(userId,key,exceptId,...(product===undefined?[]:[product])) as any;
}
export function chatContext(db:LedgerDatabase,userId:string,key:string) {
  return hash(db.prepare(`SELECT id,version,state_json,product,source_product,source_text FROM conversations WHERE user_id=? AND ${chatSourceSql}=? ORDER BY id`).all(userId,key));
}
export function chatDto(db: LedgerDatabase, row: any) {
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
export function links(db: LedgerDatabase, user: UserRow) {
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
export function productChoice(name: string) {
  const text = name.normalize('NFKC').trim().replace(/[‐‑‒–—﹘﹣－]/gu, '-');
  return text !== "流量视频" && !/^(?:待识别[-－—]|待选产品)/u.test(text) &&
    !/^(?:\d{4}[-.]\d{1,2}[-.]\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\.\d{1,2})$/u.test(text) &&
    !/^\d{1,2}\.\d{1,2}\s*-/u.test(text) &&
    !/\p{Script=Han}\s*-\s*\p{Script=Han}/u.test(text) && text.split('-').length < 3;
}

export const STALLED_PUBLISH_REASON = '上次发到一半停了，先去视频号看看；手动发了或不要了，可以收掉';
export const ACTIVE_PUBLISH_REASON = '好麦正在发这条';
// 好麦先登记成片，再报 ready 事件。这两个回执之间，文件编号和成品命名已经可用。
export function dedupOutput(line:string,fileKey:string|undefined,filename:string|undefined){
  return line==='dedup'||line==='autoedit'&&fileKey?.startsWith('make:')===true&&/[-\s]去重(?:[a-f]|\d{1,2})(?:\(\d+\))?\.mp4$/iu.test(filename||'');
}
// Editing the original changes the source of every repeat. A repeat edits only its own metadata.
export const originalMetadataLockSql = (video:string) => `SELECT CASE WHEN p.result='failed' THEN 'uncertain' ELSE p.result END AS lock
  FROM publish_items p WHERE p.video_id=${video} AND (p.result IN ('pending','scheduled','published','uncertain') OR (p.result='failed' AND p.not_started=0))
  ORDER BY CASE p.result WHEN 'failed' THEN 1 WHEN 'uncertain' THEN 1 WHEN 'pending' THEN 2 WHEN 'scheduled' THEN 3 ELSE 4 END LIMIT 1`;

export function activePendingJobs(db: LedgerDatabase, userId: string, at: number) {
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

export function publishWorkResult(row: {result: string; jobId: string}, activeJobs: ReadonlySet<string>) {
  return row.result === 'pending' && !activeJobs.has(row.jobId) ? 'stalled' : row.result;
}

export function discardBlock(results: readonly string[]) {
  if (results.includes('scheduled')) return '这条已经定时，先去视频号撤掉';
  if (results.includes('pending')) return ACTIVE_PUBLISH_REASON;
  return '';
}

export function recentDiscards(db: LedgerDatabase, user: UserRow, at: number) {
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

