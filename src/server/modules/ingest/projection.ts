import {appendWorkspaceEvent} from '../workspace/workspace.js';
import {resolveAccountId} from '../../auth/account-identity.js';
import {failedNeedsReview,platformIdentityAvailable} from '../publish/publication-capture.js';
import { refreshCommentSelectionHabit } from '../../utils/comment-selection.js';
import {hasPublishRepeats} from '../publish/publish-repeats.js';
import { randomUUID } from "node:crypto";
import { isoMillis, type IngestEvent } from "../../../shared/workspace/ingest.js";
import {recordIntroUse} from '../intro/intros.js';
import { ApiError, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import {sameProduct} from '../../../shared/product-names.js';
import {groupProductAliases} from '../product/product-names.js';

// Old schema migration fixtures also replay video events through this projector.
const recutDatabases=new WeakSet<LedgerDatabase>();
function hasEditingRecuts(db:LedgerDatabase){
  if(recutDatabases.has(db))return true;
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='editing_recuts'").get())return false;
  recutDatabases.add(db);return true;
}

export type Video = {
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
export function compare(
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