import {appendWorkspaceEvent} from '../workspace/workspace.js';
import type {DeviceDiagnosticQueue} from '../ops/device-diagnostic-queue.js';
import type {HealthSample} from '../ops/device-diagnostic-store.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {recordIntroUse} from '../intro/intros.js';
import {coverCache,missingCover} from '../media/cover-cache.js';
import {registerAccountIngest} from '../account/account-ingest.js';
import {isAccountUser,resolveAccountId,recordAccountFinder,accountUserSql} from '../../auth/account-identity.js';
import {publicationMatcher} from '../publish/publication-match.js';
import {validMp4} from '../media/verified-upload.js';
import {captureCandidates,failedNeedsReview,platformIdentityAvailable,preparedOnDevice,type CaptureItem} from '../publish/publication-capture.js';
import { refreshCommentSelectionHabit } from '../../utils/comment-selection.js';
import {hasPublishRepeats} from '../publish/publish-repeats.js';
import {isTeamMember} from "../../auth/team-access.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { eventBatch, statsBatch, readStatsBatch, accountReadBatch, isoMillis, type IngestEvent, type AccountReading, type AccountStats } from "../../../shared/workspace/ingest.js";
import {requireLegacyRead,stageReadBatch,stageReadReceipt} from '../video/video-read-upload.js';
import {registerStatsCovers} from '../video/video-data-covers.js';
import {registerVideoPreviews} from '../video/video-preview.js';
import {registerVideoShares,wantedVideoShares} from '../video/video-share.js';
import {canReadPersonalVideoCover} from '../video/video-data.js';
import {isTalentBoardVideo} from '../../auth/talent-board-access.js';
import { ApiError, audit, getUser, type AuthContext, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import {videoPreviewEnabled, type Config} from "../../infra/config.js";
import { assertScope } from "../../auth/access.js";
import { visibleHot } from "../hot/hot-ranking.js";
import {sameProduct} from '../../../shared/product-names.js';
import {groupProductAliases} from '../product/product-names.js';
import {accountOwnerDevice,publishingAccount,requireStatsAccount,type StatsAccount as Account} from '../publish/publish-accounts.js';
import { getDashboard, oldVersion } from "../dashboard/dashboard.js";
import {createHash} from 'node:crypto';
import {notificationBatch} from '../../../shared/editing/make-observations.js';
import {statsCarry,comparableStatsExtra} from '../account/account-stats-carry.js';
import type {Statement} from 'better-sqlite3';
// Old schema migration fixtures also replay video events through this projector.
const recutDatabases=new WeakSet<LedgerDatabase>();
function hasEditingRecuts(db:LedgerDatabase){
  if(recutDatabases.has(db))return true;
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='editing_recuts'").get())return false;
  recutDatabases.add(db);return true;
}

type Guard = (req: FastifyRequest) => Promise<void>;
function statsExtra(s: Record<string, unknown>) {
  return JSON.stringify(Object.fromEntries(["favorites","fullPlayRate","avgPlayTimeSec","fastFlipRate","isOriginal","product","follows","sharesChat","sharesSns"].filter(k=>s[k]!==undefined).map(k=>[k,s[k]])));
}
type Video = {
  id: string;
  user_id: string;
  account_id: string | null;
  product: string;
  copy: string;
  line: string;
  duration: number | null;
  cover_path: string | null;
  preview_path: string | null;
  preview_requested_at: number | null;
  status: string;
  stuck_reason: string | null;
  submitted_at: number;
  ready_at: number | null;
  imported_at: number | null;
  published_at: number | null;
  demo: number;
  updated_at: number;
};
function account(
  db: LedgerDatabase,
  actor: UserRow,
  accountId: string,
  ownerId?: string,
  mode:'owned'|'publish'|'stats'='owned',
) {
  accountId=resolveAccountId(db,accountId);
  if(mode==='stats')return requireStatsAccount(db,actor,accountId);
  const row = db.prepare("SELECT * FROM accounts WHERE id=?").get(accountId) as
    | Account
    | undefined;
  if(mode==='publish'){
    const publisher=ownerId?getUser(db,ownerId):actor;if(!publisher)throw new ApiError(403,'ACCOUNT_SCOPE','发布同事不存在');
    assertScope(actor,publisher);publishingAccount(db,publisher,accountId);
    return row!;
  }
  if (!row || row.retired_at!=null || (ownerId && !isAccountUser(db,row.id,ownerId)))
    throw new ApiError(403, "ACCOUNT_SCOPE", "视频号不属于这位同事");
  if(row.demo!==actor.demo)throw new ApiError(403,"ACCOUNT_SCOPE","视频号不属于这位同事");
  if(!isAccountUser(db,row.id,actor.id))assertScope(actor, getUser(db, row.user_id));
  return row;
}
function ownedVideo(db: LedgerDatabase, actor: UserRow, videoId: string) {
  const row = db.prepare("SELECT * FROM videos WHERE id=?").get(videoId) as
    | Video
    | undefined;
  if (!row) throw new ApiError(404, "NOT_FOUND", "还没收到这条片子的提交记录");
  if (permissionFlags.isolateDemo && row.demo !== actor.demo) throw new ApiError(404, "NOT_FOUND", "还没收到这条片子的提交记录");
  assertScope(actor, getUser(db, row.user_id));
  return row;
}
function future(value: number, now: number) {
  if (value > now + 300000)
    throw new ApiError(400, "FUTURE_TIME", "报数时间不能超过服务器五分钟");
}
function compare(
  a: { at: number; key: string },
  b: { at: number; key: string },
) {
  return a.at - b.at || a.key.localeCompare(b.key);
}

// 所有状态都从不可变事件按业务时间重新投影，网络到达顺序不参与结果。
export function invalidateChangedPreview(
  db: LedgerDatabase,
  videoId: string,
  type: string,
  at: number,
) {
  if (type !== "exported" && type !== "problem") return;
  const latest = db
    .prepare(
      "SELECT MAX(occurred_at) t FROM video_events WHERE json_extract(payload_json,'$.video_id')=? AND type IN ('ready','exported','problem')",
    )
    .get(videoId) as any;
  if (latest.t === null || at >= latest.t)
    db.prepare(
      "UPDATE videos SET preview_path=NULL,preview_requested_at=NULL WHERE id=?",
    ).run(videoId);
}
export function projectVideo(
  db: LedgerDatabase,
  videoId: string,
  owner: UserRow,
  receivedAt: number,
) {
  const existing = db
    .prepare("SELECT * FROM videos WHERE id=?")
    .get(videoId) as Video | undefined;
  if (existing && existing.user_id !== owner.id)
    throw new ApiError(403, "VIDEO_SCOPE", "片子不属于这位同事");
  // Folder aliases retain their immutable events but may no longer reclaim publications.
  if ((existing as any)?.merged_into_video_id) return true;
  const rows = db
    .prepare(
      "SELECT client_event_id,received_at,payload_json FROM video_events WHERE user_id=? AND json_extract(payload_json,'$.video_id')=? ORDER BY occurred_at,client_event_id",
    )
    .all(owner.id, videoId) as { client_event_id: string; received_at: number; payload_json: string }[];
  const receivedAtOf = new Map(rows.map((r) => [r.client_event_id, r.received_at]));
  const events = rows
    .map((r) => JSON.parse(r.payload_json) as IngestEvent)
    .sort(
      (a, b) =>
        a.occurred_at - b.occurred_at ||
        Number((a as any).type !== "legacy_snapshot") -
          Number((b as any).type !== "legacy_snapshot") ||
        (({submitted:0,ready:1,queued:2,imported:3,exported:4,problem:5,publication_result:6} as any)[a.type] ?? 0) -
          (({submitted:0,ready:1,queued:2,imported:3,exported:4,problem:5,publication_result:6} as any)[b.type] ?? 0) ||
        a.client_event_id.localeCompare(b.client_event_id),
    );
  const submitted = events.find((e) => e.type === "submitted");
  if (!submitted || submitted.type !== "submitted") return false;
  // Legacy events may introduce publications without a server-side job. Once a
  // job owns an ID, however, that ID cannot be used for another person's video
  // or account: the projection below also updates publish_items by that ID.
  const repeatIds=new Set(hasPublishRepeats(db)?db.prepare(
    'SELECT publication_id FROM publish_items WHERE video_id=? AND repeat_id IS NOT NULL',
  ).pluck().all(videoId):[]);
  for (const e of events) {
    if (e.type !== "publication_result") continue;
    const item = db.prepare(`SELECT p.video_id,p.account_id,j.user_id
      FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
      WHERE p.publication_id=?`).get(e.data.publicationId) as
      {video_id:string;account_id:string;user_id:string}|undefined;
    if (item && (item.user_id !== owner.id || item.video_id !== videoId ||
      resolveAccountId(db,item.account_id) !== resolveAccountId(db,e.data.accountId)))
      throw new ApiError(403,"PUBLICATION_SCOPE","发布编号不属于这条片子和视频号");
  }
  let status = "making",
    reason: string | null = null,
    readyAt: number | null = null,
    importedAt: number | null = null,
    publishedAt: number | null = null;
  let draftOnly = false;
  let cover = existing?.cover_path || null;
  for (const e of events) {
    if ((e as any).type === "legacy_snapshot") {
      const snapshot = (e as any).data;
      status = snapshot.status;
      reason = snapshot.reason;
      readyAt = snapshot.readyAt;
      importedAt = snapshot.importedAt;
      publishedAt = snapshot.publishedAt;
      continue;
    }
    if (e.type === "submitted") continue;
    if (e.type === "ready") {
      draftOnly = !!e.data.draft;
      status = e.data.draft ? "in_jianying" : "ready";
      if (e.data.draft) importedAt = null;
      reason = null;
      readyAt = e.occurred_at;
      if (e.data.coverId) cover = "/api/media/" + e.data.coverId;
    }
    if (e.type === "imported") {
      status = "in_jianying";
      importedAt = e.occurred_at;
      reason = null;
    }
    if (e.type === "exported" || e.type === "queued") {
      if (e.type === "queued" && draftOnly) continue;
      if (e.type === "queued" && status === "published" && repeatIds.size) continue;
      if (e.type === "exported") draftOnly = false;
      status = "ready";
      reason = null;
      // 导出完成才重新开始“可以发”的等待；进发布单不把已等待的时间清零。
      if (e.type === "exported" || readyAt === null) readyAt = e.occurred_at;
    }
    if (e.type === "problem") {
      status = "making";
      reason = e.data.reason;
    }
    if (e.type === "publication_result") {
      if (repeatIds.has(e.data.publicationId)) continue;
      if (e.data.result === "published") status = "published";
      else if (status !== "published") status = draftOnly ? "in_jianying" : "ready";
      if (e.data.result === "published") {
        publishedAt = e.data.publishedAt ?? e.occurred_at;
        reason = null;
      }
    }
  }
  const d = Object.assign(
    {},
    submitted.data,
    ...events
      .filter((e) => (e as any).type === "metadata_updated")
      .map((e) => (e as any).data),
  );
  const canonicalProduct = d.product;
  // 1.2.21: the draft package is cleaned DRAFT_KEEP_DAYS after the cut, so keep when the last cut finished.
  // A completedAt more than five minutes after the server got the event is a wrong clock; use the received time then.
  const lastReady = events.filter((e) => e.type === "ready").at(-1);
  let completedAt: number | null = null;
  if (lastReady?.type === "ready") {
    const received = receivedAtOf.get(lastReady.client_event_id) ?? receivedAt;
    const reported = isoMillis(lastReady.data.completedAt);
    completedAt = reported !== null && reported <= received + 300000 ? reported : received;
  }
  const made = events.filter(e => e.type === "ready" && e.data.line).at(-1);
  const lastDiscard = events.filter(e => e.type === 'discarded'||e.type==='restored').at(-1);
  const discarded = lastDiscard?.type === 'discarded';
  const lastLifecycle=events.filter(e=>['discarded','restored','imported','exported','ready','publication_result'].includes(e.type)).at(-1);
  if(!discarded&&lastLifecycle?.type==='restored'&&publishedAt===null)status='ready';
  const workbenchDiscard = discarded && ['manual', 'unwanted'].includes((lastDiscard?.data as {reason?: string}).reason || '');
  const onPlatform = !!db.prepare(
    "SELECT 1 FROM publish_items WHERE video_id=? AND (result IN ('scheduled','published') OR (result='uncertain' AND ?=0)) LIMIT 1",
  ).get(videoId, Number(workbenchDiscard));
  if (discarded && publishedAt === null && !onPlatform) status = "discarded";
  if (discarded && publishedAt !== null) status = "published";
  if (db.prepare('SELECT 1 FROM folder_original_merges WHERE original_video_id=? AND undone_at IS NULL').get(videoId)) {
    const merged = db.prepare("SELECT MIN(published_at) at FROM publications WHERE video_id=? AND result='published'").get(videoId) as any;
    status='published';publishedAt=merged.at;reason=null;
  }
  db.prepare(
    `INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,cover_path,status,stuck_reason,submitted_at,ready_at,imported_at,published_at,demo,updated_at,completed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET line=excluded.line,account_id=excluded.account_id,product=excluded.product,copy=excluded.copy,duration=excluded.duration,cover_path=excluded.cover_path,status=excluded.status,stuck_reason=excluded.stuck_reason,submitted_at=excluded.submitted_at,ready_at=excluded.ready_at,imported_at=excluded.imported_at,published_at=excluded.published_at,updated_at=excluded.updated_at,completed_at=excluded.completed_at`,
  ).run(
    videoId,
    d.line,
    owner.id,
    d.accountId ? resolveAccountId(db,d.accountId) : null,
    d.product,
    d.copy,
    d.duration || null,
    cover,
    status,
    reason,
    submitted.occurred_at,
    readyAt,
    importedAt,
    publishedAt,
    owner.demo,
    receivedAt,
    completedAt,
  );
  if(status==='ready'&&hasEditingRecuts(db)&&events.some(e=>e.type==='exported'||e.type==='ready'&&!e.data.draft)){
    // A newer cut can itself be recut before its MP4 arrives.
    let successor=videoId;
    const parent=db.prepare('SELECT old_video_id FROM editing_recuts WHERE new_video_id=? AND replaced_at IS NULL');
    for(let row=parent.get(successor) as {old_video_id:string}|undefined;row;row=parent.get(successor) as typeof row){
      db.prepare('UPDATE editing_recuts SET replaced_at=? WHERE new_video_id=?').run(receivedAt,successor);
      appendWorkspaceEvent(db,owner,row.old_video_id,'discarded',{reason:'editing_replaced',newVideoId:successor},receivedAt);
      successor=row.old_video_id;
    }
  }
  if(status==='discarded'&&(lastDiscard?.data as {reason?:string})?.reason==='editing_withdrawn'&&hasEditingRecuts(db))
    db.prepare('DELETE FROM editing_recuts WHERE new_video_id=? AND replaced_at IS NULL').run(videoId);
  if (made?.type === "ready") {
    db.prepare("UPDATE videos SET line=?,parent_video_ids=?,make_info=? WHERE id=?")
      .run(made.data.line!, JSON.stringify(made.data.parentVideoIds || []), JSON.stringify(made.data.makeInfo || {}), videoId);
  }
  if (status === "discarded") db.prepare("UPDATE publish_items SET result='failed',message='这版已删，重新挑一条' WHERE video_id=? AND result='pending'").run(videoId);
  for (const e of events)
    if (e.type === "publication_result") {
      const d = {...e.data,accountId:resolveAccountId(db,e.data.accountId)};
      if(!d.externalId&&['failed','uncertain'].includes(d.result)&&db.prepare("SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?").get(d.publicationId)){
        d.result='failed';d.notStarted=true;d.message='已确认视频号上没有，可以重发';
      }
      if(d.result==='failed'){
        if(failedNeedsReview(db,d.publicationId,d.notStarted,d.message,e.occurred_at)){
          d.result='uncertain';d.message='正在去作品列表核对；未确认前不会重复发布';
        }else d.notStarted=true;
      }
      const old = db
        .prepare(
          "SELECT video_id,account_id,event_at,event_key,result FROM publications WHERE client_publication_id=?",
        )
        .get(d.publicationId) as
        | {
            video_id: string;
            account_id: string;
            event_at: number;
            event_key: string;
            result: string;
          }
        | undefined;
      if (old && (old.video_id !== videoId || old.account_id !== d.accountId))
        throw new ApiError(
          409,
          "PUBLICATION_CONFLICT",
          "发布编号已被另一条片子使用",
        );
      // A delayed failure/uncertain report must never erase a confirmed post.
      if(old?.result==='published'&&d.result!=='published')continue;
      if(d.result!=='published'&&db.prepare("SELECT 1 FROM publish_items WHERE publication_id=? AND result='scheduled'").get(d.publicationId))continue;
      if(d.externalId&&!platformIdentityAvailable(db,d.accountId,d.publicationId,d.externalId))throw new ApiError(409,'PLATFORM_WORK_CLAIMED','这个作品编号已经属于另一条发布记录，正在核对');
      if (
        old &&
        compare(
          { at: old.event_at ?? 0, key: old.event_key || "" },
          { at: e.occurred_at, key: e.client_event_id },
        ) >= 0
      )
        continue;
      const pubAt =
        d.result === "published" ? (d.publishedAt ?? e.occurred_at) : null;
      db.prepare(
        `INSERT INTO publications(id,video_id,account_id,scheduled_at,published_at,result,product_link,product_name,is_original,description,short_title,ai_label,client_publication_id,demo,created_at,event_at,event_key,external_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(client_publication_id) DO UPDATE SET scheduled_at=excluded.scheduled_at,published_at=excluded.published_at,result=excluded.result,product_link=excluded.product_link,product_name=excluded.product_name,is_original=excluded.is_original,description=excluded.description,short_title=excluded.short_title,ai_label=excluded.ai_label,event_at=excluded.event_at,event_key=excluded.event_key,external_id=COALESCE(excluded.external_id,publications.external_id)`,
      ).run(
        randomUUID(),
        videoId,
        d.accountId,
        d.scheduledAt || null,
        pubAt,
        d.result,
        d.productLink || null,
        d.productName || canonicalProduct,
        d.isOriginal ? 1 : 0,
        d.description,
        d.shortTitle || null,
        d.aiLabel || null,
        d.publicationId,
        owner.demo,
        e.occurred_at,
        e.occurred_at,
        e.client_event_id,
        d.externalId||null,
      );
      db.prepare('UPDATE publish_items SET message=?,not_started=? WHERE publication_id=?').run(d.result==='published'?'已发':d.message||'正在去作品列表核对',d.result==='failed'&&d.notStarted?1:0,d.publicationId);
    }
  // 这些也是投影：按成功发布时间取最新值，迟来的旧记录不能覆盖新习惯/挂车。
  const successful = db
    .prepare("SELECT * FROM publications WHERE video_id=?")
    .all(videoId) as any[];
  const affectedAccounts = new Set<string>();
  const hasIntros=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intro_uses'").get();
  for (const p of successful) {
    affectedAccounts.add(p.account_id);
    db.prepare(
      "UPDATE publish_items SET result=?,updated_at=?,external_id=COALESCE(?,external_id),published_at=?,message=CASE WHEN ?='published' THEN '已发' ELSE message END,not_started=CASE WHEN ?='failed' THEN not_started ELSE 0 END WHERE publication_id=?",
    ).run(p.result, p.event_at || receivedAt,p.external_id,p.published_at,p.result,p.result, p.client_publication_id);
    // Reconciliation and the immediate host receipt use the same projection.
    if(hasIntros&&p.result==='published'&&p.published_at!==null){
      const item=db.prepare('SELECT publication_id,intro_id,account_id FROM publish_items WHERE publication_id=?').get(p.client_publication_id) as Parameters<typeof recordIntroUse>[1]|undefined;
      if(item)recordIntroUse(db,item,p.published_at);
    }
    if (p.product_link && sameProduct(canonicalProduct,p.product_name||'',groupProductAliases(db,owner)))
      db.prepare(
        "INSERT INTO product_links(id,user_id,product,url,product_name,last_success_at,added_at,demo) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id,product,url) DO NOTHING",
      ).run(
        randomUUID(),
        owner.id,
        canonicalProduct,
        p.product_link,
        p.product_name,
        p.result === "published" ? p.published_at : null,
        p.created_at,
        owner.demo,
      );
    const last = db.prepare(
      "SELECT p.is_original,p.published_at,json_extract(s.source_json,'$.traffic') traffic FROM publications p LEFT JOIN source_files s ON s.video_id=p.video_id WHERE p.account_id=? AND p.result='published' ORDER BY p.published_at DESC,p.event_key DESC LIMIT 1",
    ).get(p.account_id) as any;
    const habit = last?.traffic === 1 ? db.prepare(
      "SELECT p.is_original,p.published_at FROM publications p LEFT JOIN source_files s ON s.video_id=p.video_id WHERE p.account_id=? AND p.result='published' AND COALESCE(json_extract(s.source_json,'$.traffic'),0)!=1 ORDER BY p.published_at DESC,p.event_key DESC LIMIT 1",
    ).get(p.account_id) as any : last;
    if (habit) {
      db.prepare(
        "INSERT INTO account_habits(account_id,is_original,updated_at,demo) VALUES (?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET is_original=excluded.is_original,updated_at=excluded.updated_at",
      ).run(p.account_id, habit.is_original, habit.published_at, owner.demo);
    } else {
      db.prepare("DELETE FROM account_habits WHERE account_id=?").run(p.account_id);
    }
    db.prepare("UPDATE accounts SET last_published_at=? WHERE id=?").run(last?.published_at ?? null, p.account_id);
  }
  for (const accountId of affectedAccounts) refreshCommentSelectionHabit(db, accountId);
  db.prepare(
    `UPDATE product_links SET last_success_at=(SELECT MAX(p.published_at) FROM publications p JOIN videos v ON v.id=p.video_id WHERE v.user_id=product_links.user_id AND v.product=product_links.product AND p.product_link=product_links.url AND p.result='published') WHERE user_id=? AND product=?`,
  ).run(owner.id, canonicalProduct);
  const description = db
    .prepare(
      "SELECT p.description,p.published_at FROM publications p JOIN videos v ON v.id=p.video_id LEFT JOIN source_files s ON s.video_id=v.id WHERE v.user_id=? AND v.product=? AND p.result='published' AND COALESCE(json_extract(s.source_json,'$.traffic'),0)!=1 AND length(trim(p.description))>0 ORDER BY p.published_at DESC,p.event_key DESC LIMIT 1",
    )
    .get(owner.id, canonicalProduct) as any;
  if (description)
    db.prepare(
      "INSERT INTO product_descriptions(user_id,product,description,last_success_at,demo) VALUES (?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET description=excluded.description,last_success_at=excluded.last_success_at",
    ).run(
      owner.id,
      canonicalProduct,
      description.description,
      description.published_at,
      owner.demo,
    );
  return true;
}

export function registerIngest(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  diagnostics?:DeviceDiagnosticQueue,
) {
  const tokenOnly: Guard = async (req) => {
    await auth(req);
    if (req.auth!.session.kind !== "token")
      throw new ApiError(403, "TOKEN_REQUIRED", "请用好麦登录的设备报数");
  };
  registerAccountIngest(app,db,config,now,auth,tokenOnly);
  app.post("/api/ingest/events", { preHandler: tokenOnly }, async (req) => {
    const { events } = eventBatch.parse(req.body),
      actor = req.auth!.user;
    const device = req.auth!.session.device_id!;
    let accepted = 0,
      duplicates = 0;
    const pending: string[] = [];
    let healthSample:HealthSample|undefined;
    db.transaction(() => {
      let client = db
        .prepare("SELECT id FROM clients WHERE user_id=? AND device_id=?")
        .get(actor.id, device) as { id: string } | undefined;
      if (!client) {
        client = { id: randomUUID() };
        db.prepare(
          "INSERT INTO clients(id,user_id,device_id,last_seen_at,demo) VALUES (?,?,?,?,?)",
        ).run(client.id, actor.id, device, now(), actor.demo);
      }
      const affected = new Map<string, UserRow>();
      for (const e of events) {
        future(e.occurred_at, now());
        const owner = e.user_id ? getUser(db, e.user_id) : actor;
        assertScope(actor, owner);
        if (!owner) throw new ApiError(403, "FORBIDDEN", "没找到这个账号");
        const old = db
          .prepare(
            "SELECT user_id,payload_json FROM video_events WHERE client_event_id=?",
          )
          .get(e.client_event_id) as any;
        const payload = e.type==='heartbeat'&&e.data.health?JSON.stringify({...e,data:{...e.data,health:undefined}}):JSON.stringify(e);
        if (old) {
          if (old.user_id !== owner.id || old.payload_json !== payload)
            throw new ApiError(
              409,
              "EVENT_CONFLICT",
              "同一报数编号的内容不能更改",
            );
          duplicates++;
          continue;
        }
        if (e.video_id) {
          const existing = db
            .prepare("SELECT user_id FROM videos WHERE id=?")
            .get(e.video_id) as { user_id: string } | undefined;
          if (existing && existing.user_id !== owner.id)
            throw new ApiError(403, "VIDEO_SCOPE", "片子不属于这位同事");
          const pendingOwner = db
            .prepare(
              "SELECT user_id FROM video_events WHERE json_extract(payload_json,'$.video_id')=? LIMIT 1",
            )
            .get(e.video_id) as { user_id: string } | undefined;
          if (pendingOwner && pendingOwner.user_id !== owner.id)
            throw new ApiError(403, "VIDEO_SCOPE", "片子编号已属于另一位同事");
          if(e.type==='discarded'&&existing&&db.prepare(`SELECT 1 FROM videos v WHERE v.id=? AND v.status='discarded'
            AND (SELECT json_extract(payload_json,'$.data.reason') FROM video_events WHERE video_id=v.id
              AND user_id=v.user_id AND type IN ('discarded','restored') ORDER BY occurred_at DESC,client_event_id DESC LIMIT 1)='editing_withdrawn'`).get(e.video_id)){
            duplicates++;
            continue;
          }
          if (e.type === "submitted" && e.data.accountId)
            account(db, actor, e.data.accountId, owner.id);
          if(e.type==='restored'&&!db.prepare("SELECT 1 FROM videos WHERE id=? AND user_id=? AND line IN ('remix','dedup')").get(e.video_id,owner.id))throw new ApiError(400,'MAKE_RESTORE','这条不是可以恢复的混剪或去重片子');
          if(e.type==='restored'&&db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('scheduled','published','uncertain') LIMIT 1").get(e.video_id))throw new ApiError(409,'MAKE_RESTORE_PUBLISHED','这条已发过或还待核对，没有重复添加');
          if (e.type === "ready" && e.data.line) {
            if (!e.data.makeInfo || !e.data.parentVideoIds) throw new ApiError(400,"MAKE_INFO_REQUIRED","做片记录不完整");
            if ((e.data.line === "dedup") !== (e.data.makeInfo.mode === "dedup")) throw new ApiError(400,"MAKE_LINE_MISMATCH","做片来源和方式没对上");
            for (const parentId of e.data.parentVideoIds) {
              const parent = db.prepare("SELECT user_id FROM videos WHERE id=?").get(parentId) as {user_id:string}|undefined;
              if (!parent || parent.user_id !== owner.id) throw new ApiError(403,"MAKE_PARENT_SCOPE","原片不属于当前登录人");
            }
          }
          if (e.type === "publication_result") {
            const a=account(db, actor, e.data.accountId, owner.id,'publish');
            if (e.data.publishedAt) future(e.data.publishedAt, now());
            if(permissionFlags.trustedReports&&owner.id!==actor.id&&e.data.result==='published'){
              const source=accountOwnerDevice(db,req.auth!,a);
              const item=db.prepare(`SELECT p.*,j.user_id FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id AND j.demo=p.demo
                WHERE p.publication_id=? AND p.video_id=? AND p.demo=? AND j.user_id=?`).get(e.data.publicationId,e.video_id,actor.demo,owner.id) as CaptureItem|undefined;
              if(!source||!item||resolveAccountId(db,item.account_id)!==a.id||!preparedOnDevice(db)(item,source.deviceId,e.occurred_at))
                throw new ApiError(403,'PUBLISH_CONFIRM_SOURCE','这条发布还缺原设备的核对依据');
              audit(db,actor,'publish_device_confirmed',item.publication_id,{accountId:a.id,clientId:source.id},now());
            }
          }
          if (
            e.type === "ready" &&
            e.data.coverId &&
            !db
              .prepare(
                "SELECT 1 FROM media_uploads WHERE id=? AND video_id=? AND kind='cover'",
              )
              .get(e.data.coverId, e.video_id)
          )
            throw new ApiError(400, "COVER_NOT_FOUND", "封面还没有上传");
          affected.set(e.video_id, owner);
        }
        db.prepare(
          "INSERT INTO video_events(id,client_event_id,video_id,user_id,client_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,?,?)",
        ).run(
          randomUUID(),
          e.client_event_id,
          e.video_id &&
            db.prepare("SELECT 1 FROM videos WHERE id=?").get(e.video_id)
            ? e.video_id
            : null,
          owner.id,
          client.id,
          e.type,
          e.occurred_at,
          now(),
          payload,
          owner.demo,
        );
        if (e.video_id)
          invalidateChangedPreview(db, e.video_id, e.type, e.occurred_at);
        if (e.type === "heartbeat") {
          if(e.data.health&&e.occurred_at>=Math.max(now()-14*86400000,healthSample?.at??0))healthSample={id:client.id,at:e.occurred_at,health:e.data.health};
          db.prepare(
            "UPDATE clients SET name=?,version=?,is_editor=?,log_pull=?,last_seen_at=MAX(last_seen_at,?),heartbeat_at=? WHERE id=? AND (heartbeat_at IS NULL OR heartbeat_at<=?)",
          ).run(
            e.data.deviceName || device,
            e.data.clientVersion,
            e.data.isEditor ? 1 : 0,
            e.data.logPull ?? 0,
            e.occurred_at,
            e.occurred_at,
            client.id,
            e.occurred_at,
          );
        }
        accepted++;
      }
      for (const [id, owner] of affected)
        if (!projectVideo(db, id, owner, now())) pending.push(id);
      if (actor.role === "admin" && accepted)
        audit(
          db,
          actor,
          "ingest_events",
          null,
          { accepted, deviceId: device },
          now(),
        );
    })();
    const previewRequests = (
      db
        .prepare(
          `SELECT v.id,u.id AS ownerId,u.group_id AS groupId
           FROM users u CROSS JOIN videos v INDEXED BY videos_scope ON v.user_id=u.id
           WHERE ${permissionFlags.isolateDemo?'v.demo=? AND u.demo=v.demo AND ':''}v.preview_requested_at IS NOT NULL AND v.preview_path IS NULL AND v.status IN ('ready','published')
           ORDER BY u.rowid,v.submitted_at,v.status,v.rowid`,
        )
        .all(...(permissionFlags.isolateDemo?[actor.demo]:[])) as any[]
    )
      .filter(
        (v) =>
          actor.role === "admin" ||
          v.ownerId === actor.id ||
          (actor.role === "leader" && v.groupId === actor.group_id),
      )
      .map((v) => v.id);
    if(healthSample)await diagnostics?.run({type:'health',sample:healthSample}).catch(()=>req.log.warn('设备健康快照暂时未写入'));
    return { accepted, duplicates, pendingVideos: pending, previewRequests };
  });
  const recordRead=(a:Account,actor:UserRow,r:AccountReading)=>{
    if(r.result==='ok'&&r.finderId)recordAccountFinder(db,actor,a.id,r.finderId,r.capturedAt);
    if(db.prepare('SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=?').get(a.id,r.capturedAt))return false;
    db.prepare('INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),a.id,actor.id,r.capturedAt,r.result,r.works,r.fans??null,r.source,a.demo);
    return true;
  };
  const applyStats=(a:Account,auth:AuthContext,input:AccountStats,legacy:boolean)=>{
    const actor=auth.user;
    let accepted = 0,
      duplicates = 0;
    const matches: {
      externalId: string;
      videoId: string | null;
      method: string;
    }[] = [];
    let candidates=legacy&&input.allowCapture!==false?captureCandidates(db,a.id,a.demo,input.items,input.capturedAt):[];
    if(candidates.some(({item})=>item.scheduled_at!==null&&item.result!=='published')){
      // Legacy hosts announce the total before sending batches without an index.
      // A partial list cannot confirm that a scheduled work is unique.
      const receipt=db.prepare(`SELECT r.works,c.version FROM account_reads r JOIN clients c ON c.user_id=? AND c.device_id=?
        WHERE r.account_id=? AND r.captured_at=? AND r.result='ok'`)
        .get(actor.id,auth.session.device_id,a.id,input.capturedAt) as {works:number;version:string|null}|undefined;
      // 1.2.41 was a hotfix on the 1.2.39 branch and uses the same uploader.
      const release=receipt?.version?.match(/^(\d+\.\d+\.\d+)(?:[-+]\S+)?$/)?.[1];
      if(receipt&&release&&(release==='1.2.41'||oldVersion(release,'1.2.40'))
        &&receipt.works>new Set(input.items.map(work=>work.externalId)).size)
        candidates=candidates.filter(({item})=>item.scheduled_at===null||item.result==='published');
    }
    const source=permissionFlags.trustedReports&&candidates.some(({item})=>item.user_id!==actor.id)?accountOwnerDevice(db,auth,a):null;
    const prepared=source?preparedOnDevice(db):undefined;
    const captured=permissionFlags.trustedReports?candidates.filter(({item,work})=>item.user_id===actor.id||item.result==='published'&&item.external_id===work.externalId||
      !!(source&&prepared?.(item,source.deviceId,input.capturedAt))):candidates;
    const capturedById=new Map(captured.map(match=>[match.work.externalId,match.item]));
    const carry=statsCarry(db,a.id,input.capturedAt);
    const findSnapshot=db.prepare("SELECT description,duration,published_at,plays,likes,shares,comments,extra_json,raw_flags_json,yesterday_plays,yesterday_plays_origin FROM account_stats WHERE account_id=? AND external_id=? AND captured_at=?");
    const insertSnapshot=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo,extra_json,raw_flags_json,yesterday_plays,yesterday_plays_origin) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const confirmLegacy=db.prepare("UPDATE account_stats SET yesterday_plays_origin='explicit' WHERE account_id=? AND external_id=? AND captured_at=?");
    let matchExplicit:ReturnType<typeof publicationMatcher>|undefined;
    for (const s of input.items) {
      future(s.publishedAt, now());
      const match=capturedById.get(s.externalId)??(s.publicationId?(matchExplicit??=publicationMatcher(db,a.id,a.demo))(s):undefined);
      const method = match ? "publication" : "unmatched";
      const old = findSnapshot.get(a.id, s.externalId, input.capturedAt) as any;
      if (old) {
        const {yesterday_plays_origin:origin,...previous}=old;
        const comparable={...previous,extra_json:comparableStatsExtra(old.extra_json,s)};
        if (
          JSON.stringify(Object.values(comparable)) !==
          JSON.stringify([
            s.description,
            s.duration,
            s.publishedAt,
            s.plays,
            s.likes,
            s.shares,
            s.comments,
            statsExtra(s),
            JSON.stringify(s.rawFlags||{}),
            s.yesterdayPlays??old.yesterday_plays,
          ])
        )
          throw new ApiError(
            409,
            "STATS_CONFLICT",
            "同一快照编号的数字不能更改",
          );
        if(origin==='legacy'&&s.yesterdayPlays!==undefined){
          confirmLegacy.run(a.id,s.externalId,input.capturedAt);
          carry.fillLater(s.externalId);
        }
        duplicates++;
      } else {
        const enriched=carry.values(s.externalId,s.yesterdayPlays??null,JSON.parse(statsExtra(s)));
        insertSnapshot.run(
          randomUUID(),
          a.id,
          match?.video_id || null,
          s.externalId,
          s.description,
          s.duration,
          s.publishedAt,
          s.plays,
          s.likes,
          s.shares,
          s.comments,
          input.capturedAt,
          method,
          a.demo,
          enriched.extra,
          JSON.stringify(s.rawFlags||{}),
          enriched.yesterday,
          enriched.origin,
        );
        if(enriched.origin==='explicit')carry.fillLater(s.externalId);
        accepted++;
      }
      matches.push({
        externalId: s.externalId,
        videoId: match?.video_id || null,
        method,
      });
    }
    let eventExists:Statement<[string]>|undefined,lastEvent:Statement<[string],{at:number|null}>|undefined;
    let insertEvent:Statement<(string|number)[]>|undefined;
    const owners=new Map<string,UserRow|undefined>();
    for(const {item:p,work} of captured){
      const publishedAt=p.scheduled_at!==null?Math.max(p.scheduled_at,work.publishedAt):work.publishedAt;
      if(p.result==='published'&&p.external_id===work.externalId&&((permissionFlags.trustedReports&&p.user_id!==actor.id)||p.published_at===publishedAt))continue;
      if(!owners.has(p.user_id))owners.set(p.user_id,getUser(db,p.user_id));
      const owner=owners.get(p.user_id);if(!owner)continue;
      const key=createHash('sha256').update('capture:'+p.publication_id+':'+work.externalId+':'+publishedAt).digest('hex');
      const eventId=key.slice(0,8)+'-'+key.slice(8,12)+'-4'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
      eventExists??=db.prepare('SELECT 1 FROM video_events WHERE client_event_id=?');
      if(eventExists.get(eventId))continue;
      lastEvent??=db.prepare<[string],{at:number|null}>('SELECT MAX(occurred_at) at FROM video_events WHERE video_id=?');
      const latest=lastEvent.get(p.video_id)!;
      const at=Math.max(now(),(latest.at??0)+1);
      const event={client_event_id:eventId,occurred_at:at,video_id:p.video_id,type:'publication_result',data:{publicationId:p.publication_id,accountId:p.account_id,result:'published',publishedAt,externalId:work.externalId,scheduledAt:p.scheduled_at,productLink:p.product_link,productName:p.product_name,isOriginal:!!p.is_original,description:p.description,shortTitle:p.short_title,aiLabel:p.ai_label,message:'已在作品列表核对，已发'}};
      insertEvent??=db.prepare('INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,?,?,?,?,?)');
      insertEvent.run(randomUUID(),eventId,p.video_id,owner.id,'publication_result',at,now(),JSON.stringify(event),owner.demo);
      projectVideo(db,p.video_id,owner,now());
      if(owner.id!==actor.id&&source)audit(db,actor,'publish_capture_confirmed',p.publication_id,{accountId:a.id,clientId:source.id},at);
    }
    if(input.observations?.length){
      const getFlags=db.prepare('SELECT raw_flags_json FROM account_work_flags WHERE account_id=? AND external_id=? AND captured_at=?');
      const insertFlags=db.prepare('INSERT OR IGNORE INTO account_work_flags(account_id,external_id,captured_at,raw_flags_json,demo) VALUES(?,?,?,?,?)');
      for(const item of input.observations){
        const raw=JSON.stringify(item.rawFlags),old=getFlags.get(a.id,item.externalId,input.capturedAt) as {raw_flags_json:string}|undefined;
        if(old&&old.raw_flags_json!==raw)throw new ApiError(409,'FLAGS_CONFLICT','同一作品快照的原始字段不能更改');
        insertFlags.run(a.id,item.externalId,input.capturedAt,raw,a.demo);
      }
    }
    // A legacy host has no account-reads endpoint; accepted stats imply a read.
    if(legacy&&input.items.every(s=>s.yesterdayPlays===undefined&&s.follows===undefined&&s.sharesChat===undefined&&s.sharesSns===undefined)&&!db.prepare('SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=?').get(a.id,input.capturedAt))
      db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,'ok',?,NULL,'publish',?)").run(randomUUID(),a.id,actor.id,input.capturedAt,input.items.length,a.demo);
    if (actor.role === "admin" && accepted)
      audit(db, actor, "ingest_stats", a.id, { accepted }, now());
    return {accepted,duplicates,matches};
  };
  app.post(
    "/api/ingest/account-stats",
    { preHandler: tokenOnly, bodyLimit: 6 * 1024 * 1024 },
    async (req) => {
      const actor=req.auth!.user;
      const batchInput=req.body&&typeof req.body==='object'&&Object.hasOwn(req.body,'readBatch')
        ?readStatsBatch.parse(req.body):undefined;
      const input=batchInput??statsBatch.parse(req.body);
      future(input.capturedAt,now());
      const a=account(db,actor,input.accountId,undefined,'stats');
      const result=db.transaction(()=>{
        if(!batchInput){
          requireLegacyRead(db,a.id,input.capturedAt);
          return {...applyStats(a,req.auth!,input,true),complete:true};
        }
        const batch=stageReadBatch(db,a.id,actor.id,batchInput,batchInput.readBatch,(snapshot,reading)=>{
          const observations=snapshot.items.flatMap(item=>item.rawFlags?[{externalId:item.externalId,rawFlags:item.rawFlags}]:[]);
          const output=applyStats(a,req.auth!,{...snapshot,observations},false);
          recordRead(a,actor,reading);
          return output.matches;
        });
        const ids=new Set(input.items.map(item=>item.externalId));
        return {accepted:batch.duplicate?0:input.items.length,duplicates:batch.duplicate?input.items.length:0,
          matches:batch.published?.filter(match=>ids.has(match.externalId))??[],complete:batch.complete};
      })();
      const wantsShares=videoPreviewEnabled(config,actor.phone)&&(req.query as {share?:string})?.share==='1';
      const {complete,...ack}=result;
      return {...ack,...(wantsShares&&complete?{shareRequests:wantedVideoShares(db,actor,a.id,input.capturedAt,now())}:{})};
    },
  );
  app.post('/api/ingest/account-reads',{preHandler:tokenOnly},async req=>{
    const input=accountReadBatch.parse(req.body),actor=req.auth!.user;let accepted=0,duplicates=0;
    db.transaction(()=>{for(const r of input.items){
      future(r.capturedAt,now());
      const a=account(db,actor,r.accountId,undefined,'stats');
      const id=a.id;
      if(r.batchCount!==undefined){
        if(stageReadReceipt(db,id,actor.id,r))accepted++;else duplicates++;
      }else{
        requireLegacyRead(db,id,r.capturedAt);
        if(recordRead(a,actor,r))accepted++;else duplicates++;
      }
    }})();return {accepted,duplicates};
  });
  registerStatsCovers(app,db,config,now,auth,tokenOnly,(actor,id)=>{account(db,actor,id,undefined,'stats');});
  registerVideoPreviews(app,db,config,now,auth,tokenOnly,(actor,id)=>ownedVideo(db,actor,id));
  registerVideoShares(app,db,config,now,tokenOnly);
  app.post('/api/ingest/channel-notifications',{preHandler:tokenOnly},async req=>{
    const input=notificationBatch.parse(req.body),actor=req.auth!.user;future(input.capturedAt,now());const a=account(db,actor,input.accountId);
    // Unlike group read access, collecting another person's notifications is never allowed.
    if(a.demo!==actor.demo||!isAccountUser(db,a.id,actor.id))throw new ApiError(403,'ACCOUNT_SCOPE','通知只能从自己的视频号报上来');
    const hash=createHash('sha256').update(input.raw).digest('hex');const result=db.prepare('INSERT OR IGNORE INTO channel_notifications(id,account_id,user_id,captured_at,raw_text,raw_sha256,demo) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),a.id,actor.id,input.capturedAt,input.raw,hash,a.demo);
    return {accepted:result.changes?1:0,duplicates:result.changes?0:1};
  });
  for (const kind of ["cover", "preview"] as const)
    for (const demoRoute of [false, true])
      app.post(
        (demoRoute ? "/api/workspace/mock-" : "/api/ingest/") + kind,
        {
          preHandler: demoRoute
            ? async (req) => {
                await auth(req);
                if (!req.auth!.user.demo)
                  throw new ApiError(403, "DEMO_ONLY", "请用演示账号验收");
              }
            : tokenOnly,
        },
        async (req) => {
          const videoId = (req.query as { videoId?: string }).videoId;
          if (!videoId)
            throw new ApiError(400, "VIDEO_REQUIRED", "请说明是哪条片子");
          const video = ownedVideo(db, req.auth!.user, videoId);
          if (kind === "preview" && !video.preview_requested_at) {
            if (video.preview_path)
              return { url: video.preview_path, alreadyUploaded: true };
            throw new ApiError(
              409,
              "PREVIEW_NOT_REQUESTED",
              "服务器还没有请求这条预览",
            );
          }
          const limit = kind === "cover" ? 300 * 1024 : 5 * 1024 * 1024;
          let part, buffer: Buffer;
          try {
            part = await req.file({
              limits: { fileSize: limit, files: 1, fields: 0 },
            });
            if (!part) throw new ApiError(400, "FILE_REQUIRED", "请选择文件");
            buffer = await part.toBuffer();
          } catch (e: any) {
            if (e.code === "FST_REQ_FILE_TOO_LARGE")
              throw new ApiError(413, "FILE_TOO_LARGE", "文件超过大小限制");
            throw e;
          }
          if (kind === "cover") {
            if (part.mimetype !== "image/jpeg")
              throw new ApiError(400, "JPEG_REQUIRED", "封面只能是 jpg");
            try {
              const image = sharp(buffer, {
                limitInputPixels: 720 * 4096,
                failOn: "error",
              });
              const m = await image.metadata();
              if (m.format !== "jpeg" || !m.width || m.width > 720 || !m.height)
                throw new Error();
              buffer = await image.jpeg({ quality: 85 }).toBuffer();
            } catch {
              throw new ApiError(
                400,
                "BAD_COVER",
                "请上传宽不超过720的有效 jpg 封面",
              );
            }
            if (buffer.length > limit)
              throw new ApiError(413, "FILE_TOO_LARGE", "封面超过300KB");
          } else if (part.mimetype !== "video/mp4" || !validMp4(buffer))
            throw new ApiError(
              400,
              "MP4_REQUIRED",
              "预览只能是有效的 mp4 文件",
            );
          const id = randomUUID(),
            dir = resolve(config.dataDir, "media");
          mkdirSync(dir, { recursive: true });
          const filename = id + (kind === "cover" ? ".jpg" : ".mp4");
          const file = resolve(dir, filename);
          writeFileSync(file, buffer, { flag: "wx" });
          try {
            db.transaction(() => {
              db.prepare(
                "INSERT INTO media_uploads VALUES (?,?,?,?,?,?,?)",
              ).run(
                id,
                videoId,
                kind,
                filename,
                buffer.length,
                now(),
                video.demo,
              );
              db.prepare(
                `UPDATE videos SET ${kind === "cover" ? "cover_path=?" : "preview_path=?,preview_requested_at=NULL"} WHERE id=?`,
              ).run("/api/media/" + id, videoId);
              if (req.auth!.user.role === "admin")
                audit(
                  db,
                  req.auth!.user,
                  "upload_" + kind,
                  videoId,
                  { mediaId: id, bytes: buffer.length },
                  now(),
                );
            })();
          } catch (e) {
            unlinkSync(file);
            throw e;
          }
          return { id, url: "/api/media/" + id, bytes: buffer.length };
        },
      );
  app.get("/api/media/:id", { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const media = db
      .prepare(permissionFlags.isolateDemo?"SELECT m.* FROM media_uploads m JOIN videos v ON v.id=m.video_id AND v.demo=m.demo JOIN users u ON u.id=v.user_id AND u.demo=v.demo WHERE m.id=? AND m.demo=?":"SELECT * FROM media_uploads WHERE id=?")
      .get(id,...(permissionFlags.isolateDemo?[req.auth!.user.demo]:[])) as any;
    const missing=()=>{missingCover(reply);throw new ApiError(404, "NOT_FOUND", "文件没找到");};
    if (!media || !/^[a-f0-9-]{36}\.(jpg|mp4)$/.test(media.path))return missing();
    const actor = req.auth!.user;
    const owner = db
      .prepare("SELECT user_id FROM videos WHERE id=?")
      .get(media.video_id) as any;
    const memberHot =
      actor.role === "member" &&
      actor.id !== owner?.user_id &&
      !!visibleHot(db,actor,now(),media.video_id);
    const teamCover = media.kind === "cover" && isTeamMember(actor, owner?.user_id ? getUser(db, owner.user_id) : undefined);
    const personalCover = !memberHot && !teamCover && actor.id !== owner?.user_id && media.kind === "cover" &&
      canReadPersonalVideoCover(db,actor,media.video_id,"/api/media/"+id,now());
    const talentCover=media.kind==='cover'&&isTalentBoardVideo(db,actor,now(),media.video_id,'/api/media/'+id);
    if (!memberHot && !teamCover && !personalCover && !talentCover) ownedVideo(db, actor, media.video_id);
    const file = resolve(config.dataDir, "media", media.path);
    if (!existsSync(file))return missing();
    const size = statSync(file).size;
    reply
      .type(media.kind === "cover" ? "image/jpeg" : "video/mp4")
      .header("Accept-Ranges", "bytes");
    if (req.headers.range) {
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!range || (!range[1] && !range[2]))
        return reply
          .code(416)
          .header("Content-Range", `bytes */${size}`)
          .send();
      const start = range[1]
          ? Number(range[1])
          : Math.max(0, size - Number(range[2])),
        end = range[1]
          ? range[2]
            ? Math.min(size - 1, Number(range[2]))
            : size - 1
          : size - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start > end ||
        start >= size
      )
        return reply
          .code(416)
          .header("Content-Range", `bytes */${size}`)
          .send();
      return coverCache(reply)
        .code(206)
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .header("Content-Range", `bytes ${start}-${end}/${size}`)
        .header("Content-Length", end - start + 1)
        .send(createReadStream(file, { start, end }));
    }
    return coverCache(reply).header("Content-Length", size).send(createReadStream(file));
  });
}
