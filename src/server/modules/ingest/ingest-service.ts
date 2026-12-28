import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {permissionFlags} from '../../auth/permission-flags.js';
import {isAccountUser,recordAccountFinder,resolveAccountId} from '../../auth/account-identity.js';
import {ApiError,audit,getUser,type AuthContext,type UserRow} from '../../auth/auth.js';
import {assertScope} from '../../auth/access.js';
import {isTeamMember} from '../../auth/team-access.js';
import {isTalentBoardVideo} from '../../auth/talent-board-access.js';
import type {LedgerDatabase} from '../../db.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import {isoMillis} from '../../../shared/workspace/ingest.js';
import {sameProduct} from '../../../shared/product-names.js';
import {refreshCommentSelectionHabit} from '../../utils/comment-selection.js';
import type {DeviceDiagnosticQueue} from '../ops/ops-device-diagnostic-queue.js';
import type {HealthSample} from '../ops/ops-device-diagnostic-store.js';
import {validMp4} from '../media/media-verified-upload.js';

import {requireLegacyRead,stageReadBatch,stageReadReceipt} from '../video/video-service.js';
import {wantedVideoShares} from '../video/video-service.js';
import {canReadPersonalVideoCover} from '../video/video-service.js';
import {visibleHot} from '../hot/hot-ranking.js';
import {accountOwnerDevice,captureCandidates,failedNeedsReview,hasPublishRepeats,platformIdentityAvailable,preparedOnDevice,publicationMatcher,publishingAccount,requireStatsAccount,type CaptureItem,type StatsAccount as Account} from '../publish/publish-service.js';
import {appendWorkspaceEvent} from '../workspace/workspace-workspace.js';
import {recordIntroUse} from '../intro/intro-service.js';
import {groupProductAliases} from '../product/product-names.js';
import {statsCarry,comparableStatsExtra} from '../account/account-stats-carry.js';
import {oldVersion} from '../dashboard/dashboard-service.js';
import {createIngestRepository,type IngestRepository,type MediaRow,type Video} from './ingest-repository.js';
import {
  accountReadBatch,eventBatch,mediaUploadLimit,notificationBatch,readStatsBatch,statsBatch,
  type AccountReading,type AccountStats,type IngestEvent,type MediaKind,
} from './ingest-schema.js';

export type {MediaRow,Video};

const repositories=new WeakMap<LedgerDatabase,IngestRepository>();
function repository(db:LedgerDatabase){
  let repo=repositories.get(db);
  if(!repo){repo=createIngestRepository(db);repositories.set(db,repo);}
  return repo;
}

/* ---------- 归属校验 ---------- */

/** 报数入口共用的归属校验：视频号、片子与报数时间。 */
export function account(
  db: LedgerDatabase,
  actor: UserRow,
  accountId: string,
  ownerId?: string,
  mode:'owned'|'publish'|'stats'='owned',
) {
  accountId=resolveAccountId(db,accountId);
  if(mode==='stats')return requireStatsAccount(db,actor,accountId);
  const row = repository(db).account(accountId) as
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
export function ownedVideo(db: LedgerDatabase, actor: UserRow, videoId: string) {
  const row = repository(db).video(videoId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "还没收到这条片子的提交记录");
  if (permissionFlags.isolateDemo && row.demo !== actor.demo) throw new ApiError(404, "NOT_FOUND", "还没收到这条片子的提交记录");
  assertScope(actor, getUser(db, row.user_id));
  return row;
}
export function future(value: number, now: number) {
  if (value > now + 300000)
    throw new ApiError(400, "FUTURE_TIME", "报数时间不能超过服务器五分钟");
}
export function statsExtra(s: Record<string, unknown>) {
  return JSON.stringify(Object.fromEntries(["favorites","fullPlayRate","avgPlayTimeSec","fastFlipRate","isOriginal","product","follows","sharesChat","sharesSns"].filter(k=>s[k]!==undefined).map(k=>[k,s[k]])));
}

/* ---------- 视频号读数 ---------- */

/** 视频号读数与作品快照的写入：重复按同一编号幂等，冲突原样抛错。 */
export function recordRead(db: LedgerDatabase, actor: UserRow, a: Account, r: AccountReading) {
  if(r.result==='ok'&&r.finderId)recordAccountFinder(db,actor,a.id,r.finderId,r.capturedAt);
  const repo=repository(db);
  if(repo.findRead(a.id,r.capturedAt))return false;
  repo.insertRead([randomUUID(),a.id,actor.id,r.capturedAt,r.result,r.works,r.fans??null,r.source,a.demo]);
  return true;
}
export function applyStats(db: LedgerDatabase, now: () => number, a: Account, auth: AuthContext, input: AccountStats, legacy: boolean) {
    const repo=repository(db);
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
      const receipt=repo.clientReceipt(actor.id,auth.session.device_id,a.id,input.capturedAt);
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
    let matchExplicit:ReturnType<typeof publicationMatcher>|undefined;
    for (const s of input.items) {
      future(s.publishedAt, now());
      const match=capturedById.get(s.externalId)??(s.publicationId?(matchExplicit??=publicationMatcher(db,a.id,a.demo))(s):undefined);
      const method = match ? "publication" : "unmatched";
      const old = repo.findSnapshot(a.id, s.externalId, input.capturedAt);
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
          repo.confirmLegacyPlays(a.id,s.externalId,input.capturedAt);
          carry.fillLater(s.externalId);
        }
        duplicates++;
      } else {
        const enriched=carry.values(s.externalId,s.yesterdayPlays??null,JSON.parse(statsExtra(s)));
        repo.insertSnapshot([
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
        ]);
        if(enriched.origin==='explicit')carry.fillLater(s.externalId);
        accepted++;
      }
      matches.push({
        externalId: s.externalId,
        videoId: match?.video_id || null,
        method,
      });
    }
    const owners=new Map<string,UserRow|undefined>();
    for(const {item:p,work} of captured){
      const publishedAt=p.scheduled_at!==null?Math.max(p.scheduled_at,work.publishedAt):work.publishedAt;
      if(p.result==='published'&&p.external_id===work.externalId&&((permissionFlags.trustedReports&&p.user_id!==actor.id)||p.published_at===publishedAt))continue;
      if(!owners.has(p.user_id))owners.set(p.user_id,getUser(db,p.user_id));
      const owner=owners.get(p.user_id);if(!owner)continue;
      const key=createHash('sha256').update('capture:'+p.publication_id+':'+work.externalId+':'+publishedAt).digest('hex');
      const eventId=key.slice(0,8)+'-'+key.slice(8,12)+'-4'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
      if(repo.eventExists(eventId))continue;
      const latest=repo.lastEventOfVideo(p.video_id);
      const at=Math.max(now(),(latest.at??0)+1);
      const event={client_event_id:eventId,occurred_at:at,video_id:p.video_id,type:'publication_result',data:{publicationId:p.publication_id,accountId:p.account_id,result:'published',publishedAt,externalId:work.externalId,scheduledAt:p.scheduled_at,productLink:p.product_link,productName:p.product_name,isOriginal:!!p.is_original,description:p.description,shortTitle:p.short_title,aiLabel:p.ai_label,message:'已在作品列表核对，已发'}};
      repo.insertCaptureEvent([randomUUID(),eventId,p.video_id,owner.id,'publication_result',at,now(),JSON.stringify(event),owner.demo]);
      projectVideo(db,p.video_id,owner,now());
      if(owner.id!==actor.id&&source)audit(db,actor,'publish_capture_confirmed',p.publication_id,{accountId:a.id,clientId:source.id},at);
    }
    if(input.observations?.length){
      for(const item of input.observations){
        const raw=JSON.stringify(item.rawFlags),old=repo.findWorkFlags(a.id,item.externalId,input.capturedAt);
        if(old&&old.raw_flags_json!==raw)throw new ApiError(409,'FLAGS_CONFLICT','同一作品快照的原始字段不能更改');
        repo.insertWorkFlags(a.id,item.externalId,input.capturedAt,raw,a.demo);
      }
    }
    // A legacy host has no account-reads endpoint; accepted stats imply a read.
    if(legacy&&input.items.every(s=>s.yesterdayPlays===undefined&&s.follows===undefined&&s.sharesChat===undefined&&s.sharesSns===undefined)&&!repo.findRead(a.id,input.capturedAt))
      repo.insertLegacyRead(randomUUID(),a.id,actor.id,input.capturedAt,input.items.length,a.demo);
    if (actor.role === "admin" && accepted)
      audit(db, actor, "ingest_stats", a.id, { accepted }, now());
    return {accepted,duplicates,matches};
}

/* ---------- 片子投影 ---------- */

// Old schema migration fixtures also replay video events through this projector.
const recutDatabases=new WeakSet<LedgerDatabase>();
function hasEditingRecuts(db:LedgerDatabase){
  if(recutDatabases.has(db))return true;
  if(!repository(db).hasEditingRecuts())return false;
  recutDatabases.add(db);return true;
}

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
  const repo=repository(db);
  const latest = repo.latestCutEvent(videoId);
  if (latest.t === null || at >= latest.t) repo.clearPreview(videoId);
}
export function projectVideo(
  db: LedgerDatabase,
  videoId: string,
  owner: UserRow,
  receivedAt: number,
) {
  const repo=repository(db);
  const existing = repo.video(videoId);
  if (existing && existing.user_id !== owner.id)
    throw new ApiError(403, "VIDEO_SCOPE", "片子不属于这位同事");
  // Folder aliases retain their immutable events but may no longer reclaim publications.
  if ((existing as any)?.merged_into_video_id) return true;
  const rows = repo.videoEvents(owner.id, videoId);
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
  const repeatIds=new Set(hasPublishRepeats(db)?repo.repeatIdsOfVideo(videoId):[]);
  for (const e of events) {
    if (e.type !== "publication_result") continue;
    const item = repo.publicationOwner(e.data.publicationId);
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
  const onPlatform = !!repo.onPlatform(videoId, Number(workbenchDiscard));
  if (discarded && publishedAt === null && !onPlatform) status = "discarded";
  if (discarded && publishedAt !== null) status = "published";
  if (repo.folderMerge(videoId)) {
    const merged = repo.mergedPublishedAt(videoId);
    status='published';publishedAt=merged.at;reason=null;
  }
  repo.upsertVideo([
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
  ]);
  if(status==='ready'&&hasEditingRecuts(db)&&events.some(e=>e.type==='exported'||e.type==='ready'&&!e.data.draft)){
    // A newer cut can itself be recut before its MP4 arrives.
    let successor=videoId;
    for(let row=repo.replacedRecutParent(successor);row;row=repo.replacedRecutParent(successor) as typeof row){
      repo.replaceRecut(receivedAt,successor);
      appendWorkspaceEvent(db,owner,row.old_video_id,'discarded',{reason:'editing_replaced',newVideoId:successor},receivedAt);
      successor=row.old_video_id;
    }
  }
  if(status==='discarded'&&(lastDiscard?.data as {reason?:string})?.reason==='editing_withdrawn'&&hasEditingRecuts(db))
    repo.dropRecut(videoId);
  if (made?.type === "ready") {
    repo.setMadeInfo(made.data.line!, JSON.stringify(made.data.parentVideoIds || []), JSON.stringify(made.data.makeInfo || {}), videoId);
  }
  if (status === "discarded") repo.failPendingPublishItems(videoId);
  for (const e of events)
    if (e.type === "publication_result") {
      const d = {...e.data,accountId:resolveAccountId(db,e.data.accountId)};
      if(!d.externalId&&['failed','uncertain'].includes(d.result)&&repo.absentConfirmed(d.publicationId)){
        d.result='failed';d.notStarted=true;d.message='已确认视频号上没有，可以重发';
      }
      if(d.result==='failed'){
        if(failedNeedsReview(db,d.publicationId,d.notStarted,d.message,e.occurred_at)){
          d.result='uncertain';d.message='正在去作品列表核对；未确认前不会重复发布';
        }else d.notStarted=true;
      }
      const old = repo.publicationRow(d.publicationId) as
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
      if(d.result!=='published'&&repo.scheduledPublishItem(d.publicationId))continue;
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
      repo.upsertPublication([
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
      ]);
      repo.setPublishItemMessage(d.result==='published'?'已发':d.message||'正在去作品列表核对',d.result==='failed'&&d.notStarted?1:0,d.publicationId);
    }
  // 这些也是投影：按成功发布时间取最新值，迟来的旧记录不能覆盖新习惯/挂车。
  const successful = repo.publicationsOfVideo(videoId);
  const affectedAccounts = new Set<string>();
  const hasIntros=repo.hasIntroUses();
  for (const p of successful) {
    affectedAccounts.add(p.account_id);
    repo.projectPublishItem([p.result, p.event_at || receivedAt,p.external_id,p.published_at,p.result,p.result, p.client_publication_id]);
    // Reconciliation and the immediate host receipt use the same projection.
    if(hasIntros&&p.result==='published'&&p.published_at!==null){
      const item=repo.introUseItem(p.client_publication_id) as Parameters<typeof recordIntroUse>[1]|undefined;
      if(item)recordIntroUse(db,item,p.published_at);
    }
    if (p.product_link && sameProduct(canonicalProduct,p.product_name||'',groupProductAliases(db,owner)))
      repo.rememberProductLink([
        randomUUID(),
        owner.id,
        canonicalProduct,
        p.product_link,
        p.product_name,
        p.result === "published" ? p.published_at : null,
        p.created_at,
        owner.demo,
      ]);
    const last = repo.lastPublishedWork(p.account_id);
    const habit = last?.traffic === 1 ? repo.lastWorkWithoutTraffic(p.account_id) : last;
    if (habit) {
      repo.upsertAccountHabit(p.account_id, habit.is_original, habit.published_at, owner.demo);
    } else {
      repo.dropAccountHabit(p.account_id);
    }
    repo.setAccountLastPublished(last?.published_at ?? null, p.account_id);
  }
  for (const accountId of affectedAccounts) refreshCommentSelectionHabit(db, accountId);
  repo.refreshProductLinkSuccess(owner.id, canonicalProduct);
  const description = repo.lastDescription(owner.id, canonicalProduct);
  if (description)
    repo.rememberProductDescription([
      owner.id,
      canonicalProduct,
      description.description,
      description.published_at,
      owner.demo,
    ]);
  return true;
}

/* ---------- 路由用例 ---------- */

export async function ingestEvents(
  db: LedgerDatabase,
  ctx: AuthContext,
  body: unknown,
  now: () => number,
  diagnostics?: DeviceDiagnosticQueue,
  warn: (message: string) => void = () => {},
) {
  const repo=repository(db),{events}=eventBatch.parse(body),actor=ctx.user;
  const device=ctx.session.device_id!;
  let accepted = 0,
    duplicates = 0;
  const pending: string[] = [];
  let healthSample:HealthSample|undefined;
  db.transaction(() => {
    let client=repo.clientOfDevice(actor.id,device) as {id:string}|undefined;
    if (!client) {
      client = { id: randomUUID() };
      repo.insertClient(client.id, actor.id, device, now(), actor.demo);
    }
    const affected = new Map<string, UserRow>();
    for (const e of events) {
      future(e.occurred_at, now());
      const owner = e.user_id ? getUser(db, e.user_id) : actor;
      assertScope(actor, owner);
      if (!owner) throw new ApiError(403, "FORBIDDEN", "没找到这个账号");
      const old = repo.receivedEvent(e.client_event_id);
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
        const existing = repo.videoOwner(e.video_id);
        if (existing && existing.user_id !== owner.id)
          throw new ApiError(403, "VIDEO_SCOPE", "片子不属于这位同事");
        const pendingOwner = repo.pendingVideoOwner(e.video_id);
        if (pendingOwner && pendingOwner.user_id !== owner.id)
          throw new ApiError(403, "VIDEO_SCOPE", "片子编号已属于另一位同事");
        if(e.type==='discarded'&&existing&&repo.withdrawnDiscard(e.video_id)){
          duplicates++;
          continue;
        }
        if (e.type === "submitted" && e.data.accountId)
          account(db, actor, e.data.accountId, owner.id);
        if(e.type==='restored'&&!repo.restorableVideo(e.video_id,owner.id))throw new ApiError(400,'MAKE_RESTORE','这条不是可以恢复的混剪或去重片子');
        if(e.type==='restored'&&repo.publishedVideo(e.video_id))throw new ApiError(409,'MAKE_RESTORE_PUBLISHED','这条已发过或还待核对，没有重复添加');
        if (e.type === "ready" && e.data.line) {
          if (!e.data.makeInfo || !e.data.parentVideoIds) throw new ApiError(400,"MAKE_INFO_REQUIRED","做片记录不完整");
          if ((e.data.line === "dedup") !== (e.data.makeInfo.mode === "dedup")) throw new ApiError(400,"MAKE_LINE_MISMATCH","做片来源和方式没对上");
          for (const parentId of e.data.parentVideoIds) {
            const parent = repo.videoOwner(parentId);
            if (!parent || parent.user_id !== owner.id) throw new ApiError(403,"MAKE_PARENT_SCOPE","原片不属于当前登录人");
          }
        }
        if (e.type === "publication_result") {
          const a=account(db, actor, e.data.accountId, owner.id,'publish');
          if (e.data.publishedAt) future(e.data.publishedAt, now());
          if(permissionFlags.trustedReports&&owner.id!==actor.id&&e.data.result==='published'){
            const source=accountOwnerDevice(db,ctx,a);
            const item=repo.captureOfPublication(e.data.publicationId,e.video_id,actor.demo,owner.id) as CaptureItem|undefined;
            if(!source||!item||resolveAccountId(db,item.account_id)!==a.id||!preparedOnDevice(db)(item,source.deviceId,e.occurred_at))
              throw new ApiError(403,'PUBLISH_CONFIRM_SOURCE','这条发布还缺原设备的核对依据');
            audit(db,actor,'publish_device_confirmed',item.publication_id,{accountId:a.id,clientId:source.id},now());
          }
        }
        if (e.type === "ready" && e.data.coverId && !repo.uploadedCover(e.data.coverId, e.video_id))
          throw new ApiError(400, "COVER_NOT_FOUND", "封面还没有上传");
        affected.set(e.video_id, owner);
      }
      repo.insertEvent([
        randomUUID(),
        e.client_event_id,
        e.video_id && repo.videoExists(e.video_id) ? e.video_id : null,
        owner.id,
        client.id,
        e.type,
        e.occurred_at,
        now(),
        payload,
        owner.demo,
      ]);
      if (e.video_id)
        invalidateChangedPreview(db, e.video_id, e.type, e.occurred_at);
      if (e.type === "heartbeat") {
        if(e.data.health&&e.occurred_at>=Math.max(now()-14*86400000,healthSample?.at??0))healthSample={id:client.id,at:e.occurred_at,health:e.data.health};
        repo.touchClient([
          e.data.deviceName || device,
          e.data.clientVersion,
          e.data.isEditor ? 1 : 0,
          e.data.logPull ?? 0,
          e.occurred_at,
          e.occurred_at,
          client.id,
          e.occurred_at,
        ]);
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
  const previewRequests = repo.previewRequests(actor.demo)
    .filter(
      (v: any) =>
        actor.role === "admin" ||
        v.ownerId === actor.id ||
        (actor.role === "leader" && v.groupId === actor.group_id),
    )
    .map((v) => v.id);
  if(healthSample)await diagnostics?.run({type:'health',sample:healthSample}).catch(()=>warn('设备健康快照暂时未写入'));
  return { accepted, duplicates, pendingVideos: pending, previewRequests };
}

export function ingestAccountStats(
  db: LedgerDatabase,
  config: Config,
  ctx: AuthContext,
  body: unknown,
  query: unknown,
  now: () => number,
) {
  const actor=ctx.user;
  const batchInput=body&&typeof body==='object'&&Object.hasOwn(body,'readBatch')
    ?readStatsBatch.parse(body):undefined;
  const input=batchInput??statsBatch.parse(body);
  future(input.capturedAt,now());
  const a=account(db,actor,input.accountId,undefined,'stats');
  const result=db.transaction(()=>{
    if(!batchInput){
      requireLegacyRead(db,a.id,input.capturedAt);
      return {...applyStats(db,now,a,ctx,input,true),complete:true};
    }
    const batch=stageReadBatch(db,a.id,actor.id,batchInput,batchInput.readBatch,(snapshot,reading)=>{
      const observations=snapshot.items.flatMap(item=>item.rawFlags?[{externalId:item.externalId,rawFlags:item.rawFlags}]:[]);
      const output=applyStats(db,now,a,ctx,{...snapshot,observations},false);
      recordRead(db,actor,a,reading);
      return output.matches;
    });
    const ids=new Set(input.items.map(item=>item.externalId));
    return {accepted:batch.duplicate?0:input.items.length,duplicates:batch.duplicate?input.items.length:0,
      matches:batch.published?.filter(match=>ids.has(match.externalId))??[],complete:batch.complete};
  })();
  const wantsShares=videoPreviewEnabled(config,actor.phone)&&(query as {share?:string})?.share==='1';
  const {complete,...ack}=result;
  return {...ack,...(wantsShares&&complete?{shareRequests:wantedVideoShares(db,actor,a.id,input.capturedAt,now())}:{})};
}

export function ingestAccountReads(
  db: LedgerDatabase,
  ctx: AuthContext,
  body: unknown,
  now: () => number,
) {
  const input=accountReadBatch.parse(body),actor=ctx.user;let accepted=0,duplicates=0;
  db.transaction(()=>{for(const r of input.items){
    future(r.capturedAt,now());
    const a=account(db,actor,r.accountId,undefined,'stats');
    const id=a.id;
    if(r.batchCount!==undefined){
      if(stageReadReceipt(db,id,actor.id,r))accepted++;else duplicates++;
    }else{
      requireLegacyRead(db,id,r.capturedAt);
      if(recordRead(db,actor,a,r))accepted++;else duplicates++;
    }
  }})();return {accepted,duplicates};
}

export function ingestChannelNotifications(
  db: LedgerDatabase,
  ctx: AuthContext,
  body: unknown,
  now: () => number,
) {
  const input=notificationBatch.parse(body),actor=ctx.user;future(input.capturedAt,now());const a=account(db,actor,input.accountId);
  // Unlike group read access, collecting another person's notifications is never allowed.
  if(a.demo!==actor.demo||!isAccountUser(db,a.id,actor.id))throw new ApiError(403,'ACCOUNT_SCOPE','通知只能从自己的视频号报上来');
  const hash=createHash('sha256').update(input.raw).digest('hex');
  const result=repository(db).insertNotification([randomUUID(),a.id,actor.id,input.capturedAt,input.raw,hash,a.demo]);
  return {accepted:result.changes?1:0,duplicates:result.changes?0:1};
}

export function ingestMediaTarget(
  db: LedgerDatabase,
  actor: UserRow,
  kind: MediaKind,
  videoId: string | undefined,
) {
  if (!videoId) throw new ApiError(400, "VIDEO_REQUIRED", "请说明是哪条片子");
  const video = ownedVideo(db, actor, videoId);
  if (kind === "preview" && !video.preview_requested_at) {
    if (video.preview_path) return { video, done: { url: video.preview_path, alreadyUploaded: true } };
    throw new ApiError(
      409,
      "PREVIEW_NOT_REQUESTED",
      "服务器还没有请求这条预览",
    );
  }
  return { video, done: undefined };
}

export async function ingestMediaUpload(
  db: LedgerDatabase,
  config: Config,
  actor: UserRow,
  now: () => number,
  kind: MediaKind,
  video: Video,
  mimetype: string,
  original: Buffer,
) {
  const repo=repository(db),limit=mediaUploadLimit(kind);
  let buffer=original;
  if (kind === "cover") {
    if (mimetype !== "image/jpeg")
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
  } else if (mimetype !== "video/mp4" || !validMp4(buffer))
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
      repo.insertMedia([id, video.id, kind, filename, buffer.length, now(), video.demo]);
      if (kind === "cover") repo.updateCoverPath("/api/media/" + id, video.id);
      else repo.setPreviewPath("/api/media/" + id, video.id);
      if (actor.role === "admin")
        audit(
          db,
          actor,
          "upload_" + kind,
          video.id,
          { mediaId: id, bytes: buffer.length },
          now(),
        );
    })();
  } catch (e) {
    unlinkSync(file);
    throw e;
  }
  return { id, url: "/api/media/" + id, bytes: buffer.length };
}

/** 媒体读回的权限判定；返回 undefined 表示这条媒体不存在或不合法。 */
export function mediaForRead(
  db: LedgerDatabase,
  actor: UserRow,
  id: string,
  now: () => number,
  url: string,
) {
  const repo=repository(db);
  const media = repo.media(id, actor.demo);
  if (!media || !/^[a-f0-9-]{36}\.(jpg|mp4)$/.test(media.path)) return undefined;
  const owner = repo.videoOwner(media.video_id);
  const memberHot =
    actor.role === "member" &&
    actor.id !== owner?.user_id &&
    !!visibleHot(db,actor,now(),media.video_id);
  const teamCover = media.kind === "cover" && isTeamMember(actor, owner?.user_id ? getUser(db, owner.user_id) : undefined);
  const personalCover = !memberHot && !teamCover && actor.id !== owner?.user_id && media.kind === "cover" &&
    canReadPersonalVideoCover(db,actor,media.video_id,url,now());
  const talentCover=media.kind==='cover'&&isTalentBoardVideo(db,actor,now(),media.video_id,url);
  if (!memberHot && !teamCover && !personalCover && !talentCover) ownedVideo(db, actor, media.video_id);
  return media;
}