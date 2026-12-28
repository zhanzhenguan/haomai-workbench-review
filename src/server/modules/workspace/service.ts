import {createHash, randomUUID} from 'node:crypto';
import type {FastifyRequest} from 'fastify';
import {ApiError, DAY, type UserRow} from '../../auth/auth.js';
import {isAccountUser, resolveAccountId} from '../../auth/account-identity.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import type {LedgerDatabase} from '../../db.js';
import {digitalHumanEnabled, type Config} from '../../infra/config.js';
import {dedupFileProduct} from '../../../shared/workspace/product-guess.js';
import {editorialProduct} from '../../../shared/editorial-product.js';
import {eventBatch} from '../../../shared/workspace/ingest.js';
import type {PublishDraft} from '../../../shared/publish/publish-draft.js';
import {type FolderRegistrationSkip} from '../../../shared/workspace/workspace.js';
import {folderFileStem, workspaceVideoLabels} from '../../../shared/workspace/folder-label.js';
import {WORKSPACE_INTRO_BATCH_SIZE, introError, type IntroContextResult} from '../../../shared/intro.js';
import {type RelayClient} from '../ai/ai-client.js';
import {groupHotRanking, hotRanking, hotThreshold, requestHotPreviews} from '../hot/hot-ranking.js';
import {dayStart} from '../dashboard/service.js';
import {invalidateChangedPreview, projectVideo} from '../ingest/service.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import {perfEnabled} from '../perf/perf.js';
import {assertQihaoRegistration, registerQihaoMade} from '../qihao/qihao.js';
import {readReviewMarks, saveReviewMarks} from '../review/review-marks.js';
import {titledVideos} from '../video/video-names.js';
import {videoDataRewriteSource} from '../video/service.js';
import {signStableImage} from '../video/video-preview-storage.js';
import {attachWorkspaceFilterData, type WorkspaceFilterItemSource} from './workspace-filter-data.js';
import {workspaceEditingQueue} from './workspace-editing-queue.js';
import {workspaceDeliveries} from './workspace-delivery.js';
import {workspaceCatalogKeys, workspaceRevisionReader} from './workspace-revisions.js';
import {
  chatSourceSql,
  chatVisibleSql,
  createWorkspaceRepository,
  originalMetadataLockSql,
  type WorkspaceRepository,
} from './repository.js';
import {
  canConfirmAbsent,
  captureAccountRead,
  captureCheckProblem,
  confirmAbsent,
  currentStatsAccountIds,
  editableRepeat,
  legacyCaptureDevice,
  ownedRepeat,
  platformIdentityAvailable,
  publicationAutoCheck,
  publishingAccount,
  publishingAccounts,
  recordCaptureCheck,
  recoverNeverPrepared,
  repeatPublishLock,
  workspacePublishDay,
  workspaceRepeats,
} from '../publish/service.js';
import {
  introList,
  introTalentPortrait,
  rankIntroChoices,
  requireSelectableIntro,
  suggestIntro,
} from '../intro/service.js';
import {introProductCatalog} from '../intro/intro-products.js';
import {fixedIntroForVideo, introAllowed, introTalentResolver} from '../intro/intro-talent.js';

export {chatSourceSql, chatVisibleSql, originalMetadataLockSql};
export type {WorkspaceRepository};

const repositories = new WeakMap<LedgerDatabase, WorkspaceRepository>();
export function workspaceRepository(db: LedgerDatabase): WorkspaceRepository {
  let repository = repositories.get(db);
  if (!repository) {
    repository = createWorkspaceRepository(db);
    repositories.set(db, repository);
  }
  return repository;
}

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
  const video = workspaceRepository(db).videoById(id, user.id);
  if (!video) throw new ApiError(403, "VIDEO_SCOPE", "这条片子不属于你");
  return video;
}
export function ownAccount(db: LedgerDatabase, user: UserRow, id: string) {
  const account = workspaceRepository(db).accountById(resolveAccountId(db, id), user.id);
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
  const repository = workspaceRepository(db);
  const old = repository.clientEvent(eventId);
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
  const latest = repository.lastEventAt(videoId);
  if (latest?.t !== null && latest?.t !== undefined)
    at = Math.max(at, latest.t + 1);
  repository.insertEvent([
    randomUUID(),
    eventId,
    repository.videoExists(videoId) ? videoId : null,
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
  ]);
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
  const repository = workspaceRepository(db);
  const names = repository.catalogNames(user.group_id, user.demo).map((x) => x.name).filter(Boolean);
  const aliases = repository.catalogAliases(user.group_id, user.demo);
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
  return workspaceRepository(db)
    .photos(userId, product)
    .map((p: any) => ({ ...p, url: "/api/product-shots/" + p.id }));
}
export function productFacts(db:LedgerDatabase,userId:string,product:string) {
  return workspaceRepository(db).productFacts(userId, product);
}
export function chatSource(row:any):string { return JSON.parse(row.state_json).sourceKey || row.source_key; }
export function activeChat(db:LedgerDatabase,userId:string,key:string,product?:string,exceptId="") {
  return workspaceRepository(db).chatBySource(userId, key, product, exceptId);
}
export function chatContext(db:LedgerDatabase,userId:string,key:string) {
  return hash(workspaceRepository(db).chatContextRows(userId, key));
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
  const rows = workspaceRepository(db).productLinks(user.id);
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

export function activePendingJobs(db: LedgerDatabase, userId: string, at: number) {
  const cutoff = at - 30 * 60_000;
  const jobs = workspaceRepository(db).pendingJobs(userId, cutoff);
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
  const rows = workspaceRepository(db).recentDiscards(user.id, at - 7 * DAY);
  return rows.map(row => ({...row, name: folderFileStem(row.filename || '') || row.product}));
}

export function getWorkspace(
  db: LedgerDatabase,
  config: Config,
  user: UserRow,
  now: number,
) {
  return readWorkspace(db, config, workspaceRepository(db), user, now);
}

/** 工作台能力层：业务编排与领域计算，路由只做鉴权、入参校验与响应。 */
export function createWorkspaceService(deps: {
  db: LedgerDatabase;
  config: Config;
  now: () => number;
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void;
  ai: RelayClient;
  jobDto: (id: string, userId: string, deviceId?: string | null, checkAccounts?: boolean) => any;
  workspaceFor: (req: FastifyRequest, at: number, enabled?: boolean) => any;
}) {
  const {db, config, now, log, ai, jobDto, workspaceFor} = deps;
  const repository = workspaceRepository(db);
  return {
    reviewMarks(user: UserRow, body: unknown) {
      return saveReviewMarks(db, user, body, now());
    },
    getWorkspace: (user: UserRow, at = now()) => readWorkspace(db, config, repository, user, at),
    publishDay(user: UserRow) {
      const at = now();
      const {planned,published}=workspacePublishDay(db,user.id,dayStart(at),at,null);
      return {now:at,planned,published};
    },
    hotScope(user: UserRow, scope: 'group'|'company') {
      const at = now(), hot=permissionFlags.isolateDemo&&user.demo?[]:scope==='company'?hotRanking(db,at,undefined,undefined,user.id):groupHotRanking(db,user,at);
      requestHotPreviews(db,hot,at,user,config);
      return {hot,sharesThreshold:hotThreshold(db),scope};
    },
    mockEvents(user: UserRow, body: unknown) {
      const input = eventBatch.parse(body);
      db.transaction(() => {
        for (const e of input.events) {
          if (e.type === "heartbeat" || !e.video_id)
            throw new ApiError(400, "MOCK_VIDEO_REQUIRED", "演示需要指定片子");
          if (e.user_id && e.user_id !== user.id)
            throw new ApiError(403, "VIDEO_SCOPE", "演示只能改自己的片子");
          ownVideo(db, user, e.video_id);
          if (e.type === "publication_result" || e.type === "submitted")
            throw new ApiError(400, "USE_WORKSPACE", "提交和发布请走发布单");
          appendWorkspaceEvent(db, user, e.video_id, e.type, e.data, now(), e.client_event_id);
        }
      })();
      return { ok: true };
    },

    /* ---------- 发布重发安排 ---------- */
    repeatSources(user: UserRow, name: string) {
      return {items: repository.repeatSources(now(), user.id, name)};
    },
    createRepeats(user: UserRow, rows: readonly any[]) {
      const skipped:{id:string;publishLock:string}[]=[];
      db.transaction(()=>{
        for(const {id,videoId,metadata,pasteFrom} of rows){
          const v=ownVideo(db,user,videoId);
          if(pasteFrom){
            const from=pasteFrom===videoId?undefined:ownedRepeat(db,user,pasteFrom);
            if(from&&from.video_id!==videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','粘表时原片已经变了');
            const lock=from?repeatPublishLock(from):v.status==='published'?'published':repository.metadataLock(videoId);
            if(lock){skipped.push({id,publishLock:String(lock)});continue;}
          }
          const source=repository.repeatSource(videoId);
          if(!['ready','published'].includes(v.status)||v.merged_into_video_id||source.slot)
            throw new ApiError(409,'STATE_CHANGED','这条片子现在不能再加发布安排');
          const info=source.source_json?JSON.parse(source.source_json):{};
          const initial={product:source.product_confirmed===0?'':v.product,
            traffic:info.traffic===true,publishDescription:typeof info.publishDescription==='string'
              ?info.publishDescription:info.traffic===true?'':v.copy.slice(0,2000),
            ...metadata};
          if(!repository.insertRepeat(id,videoId,user.id,JSON.stringify(initial)).changes){
            const repeat=editableRepeat(db,user,id);
            if(repeat.video_id!==videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','这条发布安排对应另一条片子');
          }
        }
      }).immediate();
      return {ok:true,...(skipped.length?{skipped}:{})};
    },
    removeRepeat(user: UserRow, id: string, confirmInterrupted?: true) {
      db.transaction(()=>{
        const row=ownedRepeat(db,user,id,true);
        if(row.removed)return;
        const lock=repeatPublishLock(row);
        if(lock){
          const interrupted=lock==='uncertain'||(lock==='pending'&&!activePendingJobs(db,user.id,now()).has(row.job_id!));
          if(!interrupted||!confirmInterrupted)throw new ApiError(409,'PUBLISH_ROW_LOCKED',
            interrupted?'这条可能已经发出去了，请先确认从发布单拿掉':'这条发布安排已锁定，无法拿掉');
        }
        repository.removeRepeat(id);
      }).immediate();
      return {ok:true};
    },

    /* ---------- 发布草稿 ---------- */
    patchDrafts(user: UserRow, input: {
      paste?: true;
      rows: readonly {videoId:string;repeat?:true;changes:any}[];
    }) {
      const skipped:{id:string;publishLock:string;draft:PublishDraft}[]=[];
      db.transaction(()=>{
        for(const {videoId,repeat,changes} of input.rows){
          const row=repeat?ownedRepeat(db,user,videoId,true):undefined;
          if(row?.removed)continue;
          if(input.paste&&changes){
            const lock=row?repeatPublishLock(row):repository.metadataLock(videoId);
            if(lock){
              if(!row)ownVideo(db,user,videoId);
              const draft=JSON.parse(row?.draft_json??(repository.readDraft(videoId,user.id) as string|undefined)??'{}');
              skipped.push({id:videoId,publishLock:String(lock),draft});continue;
            }
          }
          if(row&&repeatPublishLock(row))continue;
          if(!changes){if(row)repository.writeRepeatDraft('{}',row.id);else repository.clearDraft(videoId,user.id);continue;}
          const video=ownVideo(db,user,row?.video_id??videoId);
          // Late saves cannot recreate a draft after a successful publication.
          if(!row&&(video.status!=='ready'||video.merged_into_video_id||repository.scheduledOrPublished(videoId)))continue;
          if(changes.intro?.id)requireSelectableIntro(db,user.demo,changes.intro.id,video.id,
            (row&&JSON.parse(row.metadata_json).accountId)??video.account_id);
          const draft=JSON.parse(row?.draft_json??(repository.readDraft(videoId,user.id) as string|undefined)??'{}') as Record<string,unknown>;
          for(const [field,value] of Object.entries(changes)){
            if(value===null)delete draft[field];
            else draft[field]=value;
          }
          if(row)repository.writeRepeatDraft(JSON.stringify(draft),row.id);
          else if(Object.keys(draft).length)repository.writeDraft(videoId,user.id,JSON.stringify(draft));
          else repository.clearDraft(videoId,user.id);
        }
      }).immediate();
      return {ok:true,...(skipped.length?{skipped}:{})};
    },

    /* ---------- 弃用与恢复 ---------- */
    listDiscarded(user: UserRow) {
      return {items: recentDiscards(db, user, now())};
    },
    discardVideos(user: UserRow, input: {videoIds: readonly string[]; reason: 'manual'|'unwanted'}) {
      return db.transaction(() => {
        const at = now();
        const activeJobs = activePendingJobs(db, user.id, at);
        const discarded: {videoId: string; eventId: string}[] = [];
        const blocked: {videoId: string; reason: string}[] = [];
        for (const videoId of new Set(input.videoIds)) {
          const video = ownVideo(db, user, videoId);
          const results = repository.publishResultsForVideo(videoId);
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
    },
    restoreDiscarded(user: UserRow, input: {items: readonly {videoId:string;eventId:string}[]}) {
      return db.transaction(() => {
        const recent = new Map(recentDiscards(db, user, now()).filter(item=>item.reason!=='editing_replaced').map(item => [item.videoId, item.eventId]));
        const restored: string[] = [];
        for (const {videoId, eventId} of input.items) {
          ownVideo(db, user, videoId);
          if (recent.get(videoId) !== eventId) continue;
          appendWorkspaceEvent(db, user, videoId, 'restored', {}, now());
          recent.delete(videoId);
          restored.push(videoId);
        }
        return {restored};
      })();
    },

    /* ---------- 片子资料 ---------- */
    renameVideos(user: UserRow, input: {items: readonly {videoId:string;taskId:string;talent?:string}[]}) {
      const talents=introTalentResolver(db,user.demo);
      db.transaction(() => {
        for (const item of input.items) {
          ownVideo(db, user, item.videoId);
          const row = repository.sourceJson(item.videoId, user.id);
          if (!row) continue;
          const saved = JSON.parse(row.source_json || '{}');
          if(item.talent&&item.talent!==saved.talent)delete saved.talentId;
          repository.updateSourceJson(
            JSON.stringify({...saved, taskId: item.taskId, ...(item.talent ? {talent: item.talent} : {})}),
            item.videoId, user.id,
          );
          talents.remember(item.videoId);
        }
      })();
      return {ok: true};
    },
    patchVideo(user: UserRow, id: string, readBody: () => {
      traffic?: boolean; product?: string; accountId?: string|null;
      copy?: string; publishDescription?: string;
    }) {
      const video=ownVideo(db, user, id);
      const {traffic, publishDescription, ...change} = readBody();
      if (change.accountId) {change.accountId=resolveAccountId(db,change.accountId);publishingAccount(db, user, change.accountId);}
      if(traffic===false&&repository.qihaoSlotFlag(id))
        throw new ApiError(409,'QIHAO_TRAFFIC','起号片不挂车');
      const clearProduct = change.product === "";
      if (clearProduct && !repository.sourceFileExists(id))
        throw new ApiError(400, "PRODUCT_REQUIRED", "这条要选一个产品");
      db.transaction(() => {
        const lock=repository.metadataLock(id);
        if(lock)throw new ApiError(409,'STATE_CHANGED','这条已经交给发布流程，先核对结果再改',{publishLock:lock});
        if (traffic !== undefined) {
          const patch = JSON.stringify({traffic, cartRequiresChoice: !traffic});
          const update = repository.patchSourceTraffic(patch, id, user.id);
          if (!update.changes && traffic) {
            // Legacy event-only videos already use their video ID as the workspace file key.
            repository.insertLegacySource([randomUUID(), id, user.id, id, patch, now(), user.demo]);
          }
        }
        if (publishDescription !== undefined) {
          const update = repository.patchPublishDescription(publishDescription, id, user.id);
          if (!update.changes) throw new ApiError(409, "STATE_CHANGED", "这条的原片资料变了，请刷新后再试");
        }
        if (Object.keys(change).length)
          appendWorkspaceEvent(db, user, id, "metadata_updated", clearProduct ? {...change, product: "待选产品"} : change, now());
        if (change.product)
          repository.confirmProduct(Number(video.line==='dedup'), change.product, id);
        if (clearProduct)
          repository.clearProduct(id);
        log(user, "workspace_metadata", id, {...change, traffic, ...(publishDescription !== undefined ? {publishDescriptionUpdated: true} : {})});
      })();
      return { ok: true };
    },
    markImported(user: UserRow, input: {videoIds: readonly string[]; operationId: string}) {
      db.transaction(() => {
        for (const id of input.videoIds) {
          const v = ownVideo(db, user, id);
          if (v.imported_at != null) continue;
          if (v.status !== "ready" && v.status !== "in_jianying")
            throw new ApiError(409, "STATE_CHANGED", "片子状态变了，请刷新");
          const key = createHash("sha256")
            .update(input.operationId + id)
            .digest("hex")
            .slice(0, 32);
          appendWorkspaceEvent(
            db, user, id, "imported", {}, now(),
            key.slice(0, 8) + "-" + key.slice(8, 12) + "-4" + key.slice(13, 16) + "-a" + key.slice(17, 20) + "-" + key.slice(20),
          );
        }
        log(user, "workspace_imported", null, input);
      })();
      return { ok: true };
    },
    reportVideo(user: UserRow, input: {videoId:string; reason:string; detail:string}) {
      if (!config.enableVideoReport)
        throw new ApiError(403, "DISABLED", "这个入口已关闭");
      const v = ownVideo(db, user, input.videoId);
      if (v.status !== "ready")
        throw new ApiError(409, "STATE_CHANGED", "只有可以发的片子能交回重做");
      if (repository.activePublishItem(input.videoId))
        throw new ApiError(409, "STATE_CHANGED", "这条已经交给发布流程，请先核对结果");
      db.transaction(() => {
        appendWorkspaceEvent(
          db, user, input.videoId, "problem",
          { reason: input.reason + (input.detail ? "：" + input.detail : "") },
          now(),
        );
        log(user, "workspace_report", input.videoId, { reason: input.reason });
      })();
      return { ok: true };
    },

    /* ---------- 开头（intros） ---------- */
    async introContext(user: UserRow, input: {
      mode?: 'summary'|'picker';
      items: readonly {videoId:string;repeat?:true;accountId?:string|null;overrideId?:string}[];
    }) {
      const at=now(),cache=new Map<string,ReturnType<typeof introList>>();
      const productCatalog=introProductCatalog(db,user.demo),resolveProduct=productCatalog.forGroup(user.group_id);
      const ranked=new Map<string,{choices:ReturnType<typeof rankIntroChoices>;suggestion:ReturnType<typeof suggestIntro>}>();
      const fixedForVideo=fixedIntroForVideo(db,user.demo),portraits=new Map<string,ReturnType<typeof introTalentPortrait>>(),talents=introTalentResolver(db,user.demo);
      const groups=repository.introGroups(user.demo);
      const contextFor=(item:typeof input.items[number]):IntroContextResult=>{
        try {
          const repeat=item.repeat?editableRepeat(db,user,item.videoId):undefined;
          const v=ownVideo(db,user,repeat?.video_id??item.videoId);
          if(v.status!=='ready'&&!repeat)throw new ApiError(409,'STATE_CHANGED','这条片子的状态变了，请刷新后再试');
          const accountRef=repeat?item.accountId:item.accountId??v.account_id;
          let accountId=accountRef?resolveAccountId(db,accountRef):'';
          if(accountId){
            try{publishingAccount(db,user,accountId);}
            catch(error){
              // Older callers can still read general choices without using an inaccessible implicit account.
              if(input.mode||item.accountId||!(error instanceof ApiError)||error.status!==403)throw error;
              accountId='';
            }
          }
          const account=accountId?repository.accountGroup(accountId,user.demo):undefined;
          const groupId=account?.group_id||user.group_id||'',talentId=talents.forVideo(v.id,accountId||null);
          if(!cache.has(accountId))cache.set(accountId,introList(db,config,user.demo,at,accountId,true,undefined,productCatalog));
          const entries=cache.get(accountId)!,selection=repository.videoIntro(v.id);
          const product=resolveProduct(v.product,true);
          const key=JSON.stringify([accountId,talentId,product]);
          if(!ranked.has(key))ranked.set(key,{choices:rankIntroChoices(entries,talentId,product),suggestion:suggestIntro(entries,groupId,product,talentId)});
          const {choices,suggestion}=ranked.get(key)!;
          if(talentId&&!portraits.has(talentId))portraits.set(talentId,introTalentPortrait(db,config,user.demo,talentId,at));
          const fixedIntro=fixedForVideo(v.id);
          const failure=repository.introFailure(v.id,repeat?.id??null,accountId) as {code:string;introId:string|null;name:string|null;publicationId:string;message:string}|undefined;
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
    },
    saveIntroSelection(user: UserRow, items: readonly {videoId:string;introId:string|null;accountId?:string|null}[]) {
      db.transaction(()=>{for(const item of items){const v=ownVideo(db,user,item.videoId);if(v.status!=='ready')throw new ApiError(409,'STATE_CHANGED','只能给可以发的片子选开头');
        if(item.accountId)publishingAccount(db,user,item.accountId);
        if(item.introId)requireSelectableIntro(db,user.demo,item.introId,v.id,item.accountId??v.account_id);
        repository.saveVideoIntro(v.id,item.introId,user.id,now());
      }}).immediate();
      return {ok:true};
    },
    patchRecordIntro(user: UserRow, publicationId: string, introId: string|null) {
      db.transaction(()=>{
        const p=repository.publicationItem(publicationId,user.id);
        if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');
        if(p.result!=='failed'||!p.not_started||!introError(p.intro_error_code))throw new ApiError(409,'INTRO_RETRY_STATE','这条还不能重发');
        if(introId)requireSelectableIntro(db,user.demo,introId,p.video_id,p.account_id);
        repository.setItemIntro(introId,p.id);
        if(!p.repeat_id)repository.saveVideoIntro(p.video_id,introId,user.id,now());
      }).immediate();
      return {ok:true};
    },

    /* ---------- 发布记录 ---------- */
    captureChecks(user: UserRow, input: {checks: readonly {
      publicationId:string;complete:true;windowFrom:number;windowTo:number;checkedAt:number;
    }[]}) {
      // 11-10: one check that did not cover its row used to refuse the whole batch, and with it every other row's check
      // and the reconcile after it. Keep the ones that cover their row; name the rest in the log (ids and times only).
      const at=now(),skipped:{publicationId:string;reason:string}[]=[];let recorded=0;
      const reviewItem=(publicationId:string,userId:string)=>{
        const p=repository.publicationItem(publicationId,userId);
        if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');return p;
      };
      db.transaction(()=>{for(const check of input.checks){
        let p:any;try{p=reviewItem(check.publicationId,user.id);}catch(e){if(!(e instanceof ApiError))throw e;skipped.push({publicationId:check.publicationId,reason:'not this user’s'});continue;}
        const problem=captureCheckProblem(db,p,check,at);if(problem){skipped.push({publicationId:check.publicationId,reason:problem});continue;}
        recordCaptureCheck(db,user,p,check,at);recorded++;
      }})();
      if(skipped.length)console.warn(JSON.stringify({msg:'publish capture checks skipped',userId:user.id,recorded,skipped}));
      return {ok:true,recorded,skipped:skipped.length};
    },
    confirmAbsent(user: UserRow, publicationId: string, legacyHost: boolean, deviceId: string|null) {
      db.transaction(()=>{
        const legacy=legacyHost===true&&(!!user.demo||legacyCaptureDevice(db,user.id,deviceId));
        const p=repository.publicationItem(publicationId,user.id);
        if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');
        confirmAbsent(db,user,p,now(),legacy);
      })();return {ok:true};
    },
    reconcile(user: UserRow, items: readonly {publicationId:string;externalId:string;publishedAt:number}[]) {
      db.transaction(() => {
        for (const r of items) {
          const p = repository.publicationItemByJob(user.id, r.publicationId);
          if (!p)
            throw new ApiError(403, "PUBLICATION_SCOPE", "发布记录不属于你");
          if (r.publishedAt > now() + 300000)
            throw new ApiError(400, "FUTURE_TIME", "实际发布时间不能在未来");
          if(!platformIdentityAvailable(db,p.account_id,p.publication_id,r.externalId))throw new ApiError(409,'PLATFORM_WORK_CLAIMED','这个作品编号已经属于另一条发布记录，正在核对');
          const hex = createHash("sha256")
            .update(p.publication_id + ":" + r.externalId + ":" + r.publishedAt)
            .digest("hex");
          const key =
            hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-4" + hex.slice(13, 16) + "-a" + hex.slice(17, 20) + "-" + hex.slice(20, 32);
          appendWorkspaceEvent(
            db, user, p.video_id, "publication_result",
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

    /* ---------- 剪辑提交 ---------- */
    submissionHashes(user: UserRow, files: readonly {fileKey:string;hash:string}[]) {
      db.transaction(()=>{for(const file of files){
        const row=repository.submissionSource(user.id,file.fileKey);
        if(row){const source=JSON.parse(row.source_json);repository.updateSourceJson(JSON.stringify({...source,contentSha256:file.hash}),row.video_id,user.id);}
      }})();return {ok:true};
    },
    submissionDuplicates(user: UserRow, hashes: readonly string[]) {
      return {duplicates:repository.submissionDuplicates(hashes.map(()=>'?').join(','),user.id,user.group_id,now()-2*DAY,[...hashes])};
    },
    registerFiles(user: UserRow, input: {
      origin: 'submit'|'folder'|'clone'|'ai-write';
      files: any[];
      requirements: string;
      recut?: {videoId:string;sourceTaskId:string;taskId:string};
      trafficRepost?: boolean;
      folderExportMatch?: boolean;
    }, requireNative: () => void, workspaceOf: () => unknown) {
      const recut=input.recut;
      if(recut&&(input.origin!=='submit'||input.files.length!==1||input.files[0].fileKey!=='recut:'+recut.taskId))
        throw new ApiError(400,'EDIT_RECUT_SOURCE','重剪任务和原片没有对上');
      if(input.files.some(f=>f.qihao)){
        requireNative();
        if(input.origin!=='folder'&&input.files.some(f=>f.qihao&&'slotId' in f.qihao))
          throw new ApiError(400,'QIHAO_ORIGIN','备好的起号片请登记到可以发');
      }
      const trafficRepost = input.origin === 'folder' && input.trafficRepost === true;
      const folderExportMatch = input.origin === 'folder' && input.folderExportMatch === true;
      const generatedOrigin = input.origin === 'clone' || input.origin === 'ai-write' ? input.origin : undefined;
      if(generatedOrigin) {
        for(const file of input.files){
          const job = file.makeJobId ? repository.makeJob(file.makeJobId,user.id,user.demo) : undefined;
          if(!job || job.status!=='completed' || job.kind!==(generatedOrigin==='clone'?'clone':'write'))throw new ApiError(409,'MAKE_REGISTRATION','请带已做好的本人出片任务号');
          if(!file.subtitles)throw new ApiError(400,'MAKE_SUBTITLES_REQUIRED','请同时登记无字幕成片和逐字字幕文件');
          const result=JSON.parse(job.result_json||'{}');
          if(result.burnedKey&&!file.clean)throw new ApiError(400,'MAKE_CLEAN_REQUIRED','请同时登记无字幕主片伴随文件');
          file.subtitleBurned=!!result.burnedKey;
          const data=JSON.parse(job.input_json);
          // Making takes hours. If the account was retired or moved meanwhile, keep the finished video and drop only the account.
          file.accountId=job.account_id&&isAccountUser(db,job.account_id,user.id)?job.account_id:null;file.product=job.product;file.traffic=!!data.traffic;
        }
        input.origin='folder';
      } else if(input.files.some(f=>f.makeJobId||f.subtitles||f.clean||f.subtitleBurned))throw new ApiError(400,'MAKE_ORIGIN_REQUIRED','出片任务请使用复刻或 AI 写来源');
      const accepted: string[] = [], duplicates: string[] = [], restored: string[] = [], reposted: string[] = [], recognized: string[] = [];
      const skipped: FolderRegistrationSkip[] = [];
      const registeredTalents=introTalentResolver(db,user.demo);
      db.transaction(() => {
        if(recut){
          const original=ownVideo(db,user,recut.videoId);
          if(original.status==='published'||original.published_at||repository.publishedAnywhere(original.id))
            throw new ApiError(409,'EDIT_PUBLISHED','已经发出去了，不能重剪');
          const link=repository.recutLink(original.id);
          if(link&&link.task_id!==recut.taskId)throw new ApiError(409,'EDIT_RECUT_ACTIVE','这条已经安排重剪，请看新版任务');
          if(!link){
            const source=repository.submittedSource(original.id);
            const saved=source&&JSON.parse(source.source_json);
            if(!saved||original.merged_into_video_id||!['making','in_jianying','ready'].includes(original.status)||
              saved.taskId&&saved.taskId!==recut.sourceTaskId||saved.contentSha256&&saved.contentSha256!==input.files[0].contentSha256)
              throw new ApiError(409,'EDIT_STATE_CHANGED','原剪辑任务变了，请刷新再看');
            if(repository.scheduledItem(original.id)||repository.unsettledItem(original.id))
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
              const slot=assertQihaoRegistration(db,user,now(),qihao);
              if(f.fileKey!=='qihao:'+qihao.slotId)throw new ApiError(400,'QIHAO_FILE','起号文件和排片对不上');
              f.accountId=slot.accountId;
              f.copy=slot.description;
              Object.assign(qihao,{coverUrl:slot.coverUrl});
            }else if(input.origin!=='folder'){
              throw new ApiError(400,'QIHAO_ORIGIN','新做的起号片请登记到可以发');
            }
          }
          if(generatedOrigin&&f.makeJobId){
            const existing=repository.makeRegistration(f.makeJobId);
            if(existing){duplicates.push(existing.video_id);continue;}
          }
          if(folderExportMatch&&f.videoId){
            const original=ownVideo(db,user,f.videoId);
            const source=repository.submittedFileKey(f.videoId,user.id);
            if(!source||source.file_key!==f.fileKey)throw new ApiError(409,'FOLDER_EXPORT_BINDING','原剪辑片关联已变化，请重新添加文件夹');
            if(original.status!=='ready')skipped.push({videoId:f.videoId,status:original.status});
            else if(repository.scheduledItem(f.videoId))skipped.push({videoId:f.videoId,status:'scheduled'});
            else if(repository.unsettledItem(f.videoId))duplicates.push(f.videoId);
            else{
              // The host reports exported through the existing event path. Never invent an export on the server.
              const exported=repository.exportedEvent(f.videoId,user.id);
              if(!exported)throw new ApiError(409,'FOLDER_EXPORT_SYNC_WAIT','原剪辑片还在同步，稍后再点添加');
              repository.bindFolderRef([f.folderRef,JSON.stringify({folderRef:f.folderRef,folderName:f.folderName,folderAddedAt:now()}),f.videoId,user.id]);
              if(!recognized.includes(f.videoId)){recognized.push(f.videoId);accepted.push(f.videoId);}
            }
            continue;
          }
          if (f.accountId) ownAccount(db, user, f.accountId);
          const old = repository.findSourceByKey(user.id, f.fileKey);
          if(generatedOrigin&&f.makeJobId&&old){
            repository.registerMakeJob(f.makeJobId,old.video_id);
            duplicates.push(old.video_id);continue;
          }
          if (input.origin === "folder" && old?.status === "discarded") {
            const event = repository.lastDiscardEvent(old.video_id, user.id);
            if (event?.type === "discarded" && (event.reason === "manual" || event.reason === "unwanted")) {
              const at = now();
              repository.restoreSourceFile([f.filename, f.folderRef, JSON.stringify({
                filename: f.filename, folderRef: f.folderRef, folderName: f.folderName, folderAddedAt: at,
              }), old.video_id, user.id]);
              appendWorkspaceEvent(db, user, old.video_id, "restored", {}, at);
              restored.push(old.video_id);
              continue;
            }
          }
          const repost = trafficRepost && old && JSON.parse(old.source_json).traffic === true
            && (old.status === 'published' || (old.status === 'ready' && !!repository.scheduledItem(old.video_id)))
            && !repository.unsettledItem(old.video_id);
          if (repost) {
            // Release only the local binding key; the original lifecycle and publication history stay intact.
            repository.rebindFileKey('repost:'+old.video_id,old.video_id);
            f.traffic = true;
          } else if(old?.status==='discarded'&&input.origin==='submit'){
            if(repository.removedRecut(old.video_id))
              throw new ApiError(409,'EDIT_REPLACED','这条已被新版替换，请在新版卡片操作');
            // A new edit gets a new video lifecycle. Keep the canceled video's history intact.
            repository.rebindFileKey('withdrawn:'+old.video_id,old.video_id);
          } else if (old) {
            if (input.origin === "folder") {
              if (old.line === "remix" || old.line === "dedup")
                repository.updateFolderSource([f.filename, f.folderRef, JSON.stringify({folderRef:f.folderRef,folderName:f.folderName,folderAddedAt:now()}), user.id, f.fileKey]);
              if (old.status !== "ready") skipped.push({videoId: old.video_id, status: old.status});
              else if (repository.scheduledItem(old.video_id)) skipped.push({videoId: old.video_id, status: "scheduled"});
            }
            if(recut&&!repository.recutPair(recut.videoId,old.video_id,recut.taskId))
              throw new ApiError(409,'EDIT_STATE_CHANGED','重剪登记和旧任务没有对上');
            if(qihao&&'made' in qihao){
              const previous=JSON.parse(old.source_json).qihao?.made;
              if(previous?.talentId===qihao.made.talentId){
                registerQihaoMade(db,user,now(),old.video_id,qihao.made.talentId);
                if(previous.fromText===undefined&&qihao.made.fromText!==undefined)
                  repository.setQihaoFromText(qihao.made.fromText,old.video_id);
              }
            }
            duplicates.push(old.video_id);
            continue;
          }
          if (f.fileKey.startsWith('make:') && !f.traffic && f.product && !productChoice(f.product)) {
            const catalog = productCatalog(db, user);
            const names = catalog.names.filter(productChoice);
            f.product = recognizeProduct(f.product, {
              names, aliases: catalog.aliases.filter(alias => names.includes(alias.product)),
            });
          }
          const id = randomUUID();
          appendWorkspaceEvent(
            db, user, id, "submitted",
            {
              line: "autoedit",
              accountId: f.accountId?resolveAccountId(db,f.accountId):null,
              product: f.traffic ? "流量视频" : f.product || "待选产品",
              copy: f.copy,
              duration: f.duration || 1,
            },
            now(),
          );
          repository.insertSource([
            randomUUID(), id, user.id, f.fileKey, f.filename, f.folderRef, input.origin,
            !f.traffic && f.product ? 1 : 0,
            JSON.stringify({ ...f, requirements: input.requirements, ...(recut?{taskId:recut.taskId}:{}), ...(repost?{traffic:true,cartRequiresChoice:false}:{}), ...(generatedOrigin?{generatedOrigin,subtitleBurned:!!f.subtitleBurned}: {}) }),
            now(), user.demo,
          ]);
          if(recut)repository.insertRecut(recut.videoId,id,recut.taskId);
          else if(old?.status==='discarded'&&input.origin==='submit')
            repository.moveRecut(id,old.video_id);
          if(generatedOrigin&&f.makeJobId)repository.registerMakeJob(f.makeJobId,id);
          registeredTalents.remember(id);
          if (input.origin === "folder")
            appendWorkspaceEvent(db, user, id, "ready", {}, now() + 1);
          if(qihao&&'made' in qihao)registerQihaoMade(db,user,now(),id,qihao.made.talentId);
          accepted.push(id);
          if (repost) reposted.push(id);
        }
        log(user, "workspace_files", null, {
          count: accepted.length,
          restored: restored.length,
          origin: input.origin,
        });
      }).immediate();
      return {
        accepted,
        duplicates,
        ...(input.origin === "folder" ? {restored, skipped, reposted,...(folderExportMatch?{recognized}:{})} : {}),
        workspace: workspaceOf(),
      };
    },
  };
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;

function readWorkspace(
  db: LedgerDatabase,
  config: Config,
  repository: WorkspaceRepository,
  user: UserRow,
  now: number,
) {
  recoverNeverPrepared(db,user,now);
  const accounts = repository.accounts(user.id);
  const accountReads=new Map(accounts.map(account=>[account.id,captureAccountRead(db,account.id,now)]));
  for(const account of accounts)account.accountRead=accountReads.get(account.id);
  const today = dayStart(now), accountIds=accounts.map(a=>a.id);
  const readAccountIds=currentStatsAccountIds(db,user);
  const repeats = workspaceRepeats(db,user,today);
  const repeatedWorks = new Set(repository.repeatedWorks(user.id)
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
  const scheduled = repository.scheduledItems(user.id);
  const scheduleByVideo = new Map<string, (typeof scheduled)[number]>();
  for (const item of scheduled) {
    if (!item.repeat_id&&!scheduleByVideo.has(item.video_id)) scheduleByVideo.set(item.video_id, item);
  }
  const jobRecords = repository.publishRecords(user.id);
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
  const raw = repository.videoRows(user.id, today, JSON.stringify([...new Set(repeats.map(row=>row.video_id))]));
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
    const account=done||lock?row.account:accountId?repository.accountName(resolveAccountId(db,accountId)):'';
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
  const chats = repository.conversations(user.id);
  const hot = groupHot(db, config, user, now);
  const descriptions = Object.fromEntries(
    repository.productDescriptions(user.id).map((d) => [d.product, d.description]),
  );
  // 兼容旧版本发布记录：还没有产品描述投影的，直接取最后成功的一条。
  for (const p of repository.legacyDescriptions(user.id))
    if (!descriptions[p.product] && p.description)
      descriptions[p.product] = p.description;
  const todayPublished = repository.countPublished(user.id, today, today + DAY, now);
  const series = Array.from({ length: 7 }, (_, k) => {
    const start = today - (6 - k) * DAY,
      ss = stats.filter(
        (s) => s.published_at >= start && s.published_at < start + DAY,
      );
    return {
      plays: ss.reduce((t, s) => t + s.plays, 0),
      likes: ss.reduce((t, s) => t + s.likes, 0),
      shares: ss.reduce((t, s) => t + s.shares, 0),
      pub: repository.countPublished(user.id, start, start + DAY, now),
    };
  });
  const knownFiles = repository.knownFiles(user.id)
    .map((row: any) => ({...row, traffic: row.traffic === 1}));
  const publishAccounts=publishingAccounts(db,user);
  const libraryRoot = user.group_id
    ? repository.groupLibraryRoot(user.group_id)?.library_root.trim() ?? ""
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
    assignments: repository.assignments(user.id)
      .map((a:any)=>({...a,source:videoDataRewriteSource(db,user,now,a.videoId)??null})),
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