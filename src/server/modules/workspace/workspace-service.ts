import {createHash, randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {FastifyRequest} from 'fastify';
import sharp from 'sharp';
import {ApiError, DAY, audit, getUser, type UserRow} from '../../auth/auth.js';
import {isAccountUser, resolveAccountId} from '../../auth/account-identity.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import type {LedgerDatabase} from '../../db.js';
import {digitalHumanEnabled, videoPreviewEnabled, type Config} from '../../infra/config.js';
import {dedupFileProduct} from '../../../shared/workspace/product-guess.js';
import {aliasLooksWrong} from '../../../shared/workspace/product-word.js';
import {editorialProduct, submitProduct} from '../../../shared/editorial-product.js';
import {eventBatch} from '../../../shared/workspace/ingest.js';
import type {PublishDraft} from '../../../shared/publish/publish-draft.js';
import {type FolderRegistrationSkip, chatAction, modelResultAction, publishingPlan} from '../../../shared/workspace/workspace.js';
import {sameProduct} from '../../../shared/product-names.js';
import {publishScheduleProblem} from '../../../shared/publish-schedule.js';
import {folderFileStem, workspaceVideoLabels} from '../../../shared/workspace/folder-label.js';
import {INTRO_ERRORS, WORKSPACE_INTRO_BATCH_SIZE, introError, supportsIntro, type IntroContextResult} from '../../../shared/intro.js';
import {memberAiFailure, type RelayClient} from '../ai/ai-client.js';
import {beijingDay} from '../ai/ai-settings.js';
import {checkDraft, MockEditorialProvider, type Draft} from '../ai/ai-editorial.js';
import {PRODUCT} from '../ai/ai-editorial-prompts.js';
import {NativeModelRequired, type AiActor, type NativeAiOperation} from '../ai/ai-native-ai.js';
import {productOutput, RelayEditorialProvider, withImages} from '../ai/ai-relay-editorial.js';
import {benchmarkRow} from '../benchmark/benchmark-service.js';
import {readClonePriceReview} from '../clone/clone-price-review.js';
import {rewriteCloneLines, sourceLines as cloneSourceLines} from '../clone/clone-lines.js';
import {groupHotRanking, hotPreviewLookup, hotRanking, hotThreshold, requestHotPreviews, visibleHot} from '../hot/hot-ranking.js';
import {libraryProduct} from '../library/library-domain.js';
import {dayStart} from '../dashboard/dashboard-service.js';
import {invalidateChangedPreview, projectVideo} from '../ingest/ingest-service.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import {perfEnabled} from '../perf/perf-service.js';
import {assertQihaoRegistration, checkQihaoPublish, registerQihaoMade} from '../qihao/qihao-domain.js';
import {readReviewMarks, saveReviewMarks} from '../review/review-marks.js';
import {titledVideos} from '../video/video-names.js';
import {videoDataRewriteSource} from '../video/video-service.js';
import {signStableImage, signVideoPlay, videoPreviewLookup} from '../video/video-preview-storage.js';
import {refreshCommentSelectionHabit} from '../../utils/comment-selection.js';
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
} from './workspace-repository.js';
import {
  beginPublishAttempt,
  canConfirmAbsent,
  captureAccountRead,
  captureCheckProblem,
  confirmAbsent,
  currentStatsAccountIds,
  editableRepeat,
  failPublishIntro,
  failPublishPreflight,
  failUnstarted,
  failedNeedsReview,
  hasQihaoPublishSession,
  hasRemotePrepare,
  introDeviceSupports,
  introUnavailable,
  legacyCaptureDevice,
  missingPublishIntroObject,
  ownedRepeat,
  platformIdentityAvailable,
  preparePublish,
  publicationAutoCheck,
  publishIntroMismatch,
  publishingAccount,
  publishingAccounts,
  recheckPublishIntro,
  recordCaptureCheck,
  recoverNeverPrepared,
  recoverPublishAttempt,
  repeatPublishLock,
  workspacePublishDay,
  workspaceRepeats,
} from '../publish/publish-service.js';
import {
  findIntro,
  introList,
  introPayload,
  introTalentPortrait,
  rankIntroChoices,
  recordIntroUse,
  requireSelectableIntro,
  suggestIntro,
} from '../intro/intro-service.js';
import {introProductCatalog} from '../intro/intro-products.js';
import {fixedIntroForVideo, introAllowed, introTalentError, introTalentResolver} from '../intro/intro-talent.js';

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

export type WorkspaceJobDto = {
  id: string; publishAttempt: number; qihaoAuto?: number; introCheck: number;
  renameAfter: boolean; items: any[];
};

/** 工作台能力层：业务编排与领域计算，路由只做鉴权、入参校验与响应。 */
export function createWorkspaceService(deps: {
  db: LedgerDatabase;
  config: Config;
  now: () => number;
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void;
  ai: RelayClient;
  workspaceFor: (req: FastifyRequest, at: number, enabled?: boolean) => any;
}) {
  const {db, config, now, log, ai, workspaceFor} = deps;
  const repository = workspaceRepository(db);
  function jobDto(id: string, userId: string, deviceId: string|null = null, checkAccounts = true): WorkspaceJobDto {
    const j = repository.jobById(id, userId);
    if (!j) throw new ApiError(404, "NOT_FOUND", "发布单没找到");
    const items=repository.jobItems(id);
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
  function resolvePublishIntro(item:{videoId:string;accountId:string;introId?:string|null},user:UserRow,talentFor:(videoId:string,accountId:string)=>string|null){
    const introId=item.introId===undefined
      ? repository.videoIntro(item.videoId)?.intro_id??null
      : item.introId;
    const intro=introId?findIntro(db,introId,user.demo):undefined;
    const missing=!!introId&&introUnavailable(intro);
    const mismatch=intro?.kind==='talent'?introTalentError(intro,talentFor(item.videoId,item.accountId)):null;
    return {introId:intro?.id??null,mismatch,missing};
  }
  const previewLookup=videoPreviewLookup(db);
  const generatedPreview=(videoId:string)=>{
    if(!config.videoStorage)return;
    // Match previewLookup's direct-then-active-merge order. A hot viewer may
    // read another owner's video, but its source and job must belong to that owner.
    const merged=repository.mergedPreviewVideo(videoId);
    for(const id of [videoId,...(merged?[merged.id]:[])]){
      const job=repository.generatedPreviewJob(id);
      if(!job)continue;
      let result;
      try{result=JSON.parse(job.result_json||'{}');}catch{continue;}
      const key=[result?.burnedKey,result?.videoKey].find(key=>typeof key==='string'&&key.trim());
      if(key)return {url:signVideoPlay(config.videoStorage!,key,now()),pending:false};
    }
  };
  const storedPreview=(videoId:string,user:UserRow,key?:string)=>{
    if(!config.videoStorage||!videoPreviewEnabled(config,user.phone))return;
    key=key||previewLookup(videoId,'','');
    if(key)return {url:signVideoPlay(config.videoStorage!,key,now()),pending:false};
  };
  const runProductRead=async(operation:NativeAiOperation)=>{
    const {product,shotId,messages}=operation.input;
    const shots=photos(db,operation.userId,product);
    if(operation.contextHash!==hash(shots.map((s:any)=>s.id))){ai.jobs.discard(operation);throw new ApiError(409,'PRODUCT_SHOTS_CHANGED','产品截图刚变过，请重新试一次');}
    try{
      const result=await ai.forOperation(operation).chat(operation.userId,'认产品',messages,v=>productOutput.parse(v));
      const response={id:shotId,product,shots,provider:'auto',detected:result.product,facts:result.facts};
      db.transaction(()=>{
        if(operation.contextHash!==hash(photos(db,operation.userId,product).map((s:any)=>s.id)))throw new ApiError(409,'PRODUCT_SHOTS_CHANGED','产品截图刚变过，请重新试一次');
        repository.saveProductFacts(operation.userId,product,result.product,JSON.stringify(result.facts),now());
        ai.jobs.complete(operation,response);
      })();return response;
    }catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};ai.jobs.discard(operation);return memberAiFailure(e,'这次没认出产品，请再试一次，或者找管理员');}
  };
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

    /* ---------- 仿写对话 ---------- */
    chatOpen(user: UserRow, i: {
      benchmarkId?: string; videoId?: string; videoData?: boolean; sourceKey?: string; text?: string;
      sourceProduct?: string; product?: string; from?: 'link'|'video'|'shots'|'text';
      platform?: 'douyin'|'wechat'; author?: string; title?: string; coverUrl?: string; coverId?: string;
    }) {
      if(i.benchmarkId&&i.videoId)throw new ApiError(400,'SOURCE_CONFLICT','一次只能打开一条来源');
      const benchmark=i.benchmarkId?benchmarkRow(db,i.benchmarkId,user):null;
      if(benchmark){i.text=benchmark.text;i.sourceProduct=benchmark.category;i.title=benchmark.title;i.author=benchmark.author;i.platform=benchmark.platform==='file'?undefined:benchmark.platform;}
      const hot = i.videoId
        ? (i.videoData?videoDataRewriteSource(db,user,now(),i.videoId):visibleHot(db,user,now(),i.videoId))
        : undefined;
      if (i.videoId && !hot)
        throw new ApiError(403, "HOT_SCOPE", "只能打开本组或全公司近7天榜单里的爆款");
      // A ranked video can have no copy at all; without text there is nothing to write from (and source_text must not be undefined).
      if (hot && !String(hot.text || "").trim() && !i.text)
        throw new ApiError(400, "SOURCE_TEXT_MISSING", "这条爆款没登记文案，没法照着写");
      if(i.coverId&&(hot||!repository.hotCoverOwned(i.coverId,user.id)))throw new ApiError(403,'COVER_SCOPE','只能使用自己上传的外来爆款封面');
      if (!hot && !i.text)
        throw new ApiError(
          400,
          "SOURCE_REQUIRED",
          "先贴爆款原文，截图或视频请由好麦提取文字",
        );
      const key = benchmark?'benchmark:'+benchmark.id:hot?.id || i.sourceKey || "external-" + hash(JSON.stringify([i.from||"text",i.platform||"",i.author||"",i.title||"",i.text])),
        sourceProduct = editorialProduct(hot?.product || i.sourceProduct);
      const existing = activeChat(db,user.id,key,i.product);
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
      const recent = repository.lastConversationAt(user.id),
        at = Math.max(now(), (recent.t || 0) + 1);
      repository.insertConversation([
        id,
        user.id,
        key+'#'+id,
        hot?.id || null,
        sourceProduct,
        hot?.text || i.text,
        benchmark?.cover_id?'/api/benchmark-covers/'+benchmark.cover_id:hot?.img || (i.coverId?'/api/hot-source-covers/'+i.coverId:'') || i.coverUrl || emptyImage,
        product,
        JSON.stringify(state),
        at,
        at,
        user.demo,
      ]);
      if(benchmark)repository.setConversationBenchmark(benchmark.id,id);
      log(user, "open_editorial", id);
      return chatDto(db, repository.conversationById(id));
    },
    chatDelete(user: UserRow, id: string) {
      const row=repository.conversationByUser(id,user.id);
      if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
      if(JSON.parse(row.state_json).hiddenAt==null){
        repository.hideConversation(now(),id,user.id);
        log(user,"hide_editorial",id);
      }
      return {ok:true};
    },
    // 模型回执解析与普通入参解析都晚于归属校验，故以 thunk 传入，保持原有检查顺序。
    async chatAction(user: UserRow, id: string, request: {
      isModelResult: boolean;
      modelResult: () => ReturnType<typeof modelResultAction.parse>;
      action: () => ReturnType<typeof chatAction.parse>;
    }, bridge: () => AiActor) {
      let row = repository.conversationByUser(id,user.id);
      if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
      const hidden=JSON.parse(row.state_json).hiddenAt!=null;
      const sourceKey=chatSource(row),originId=row.id,originVersion=row.version;
      let flow:NativeAiOperation|undefined;
      let input;
      if(request.isModelResult){
        const result=request.modelResult(),actor=bridge();
        flow=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'chat-action',subjectId:id});
        if(flow.kind!=='chat-action'||flow.subjectId!==id)throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到');
        if(hidden){if(flow.cached===undefined)ai.jobs.discard(flow);throw new ApiError(404,'NOT_FOUND','对话没找到');}
        if(flow.cached!==undefined)return flow.cached;
        input=chatAction.parse(flow.input);
      }else {if(hidden)throw new ApiError(404,'NOT_FOUND','对话没找到');input=request.action();}
      if (row.version !== input.expectedVersion){
        if(flow)ai.jobs.discard(flow);
        throw new ApiError(409, "CHAT_CHANGED", "这篇刚在别处改过，请重新打开");
      }
      const contextHash=chatContext(db,user.id,sourceKey);
      if(flow&&flow.contextHash!==contextHash){ai.jobs.discard(flow);throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');}
      if(!flow&&ai.settings.ready()&&['generate','revise','clone-lines'].includes(input.action))flow=ai.jobs.begin(bridge(),'chat-action',id,contextHash,input,'/workspace/chats/'+id+'/action');
      const actionAi=flow?ai.forOperation(flow):ai;
      if(input.action==='clone-lines'){
        if(!flow)throw new ApiError(503,'AI_NOT_READY','模型还没准备好，请找管理员');
        try{
          const product=input.product??(input.cloneRequestId?'':row.product);let facts=JSON.parse(productFacts(db,user.id,product)?.facts_json||'[]'),detected:string|undefined;
          if(input.productImages?.length&&!facts.length){const recognized=await actionAi.chat(user.id,'认产品',[{role:'user',content:withImages(PRODUCT+'\n目标产品：'+product,input.productImages)}],v=>productOutput.parse(v));facts=recognized.facts;detected=recognized.product;}
          const review=input.cloneRequestId?readClonePriceReview(db,user.id,input.cloneRequestId,now()):undefined;
          const cents=review?review.price_cents:libraryProduct(db,product,user.demo)?.price_cents;
          const result=await rewriteCloneLines(actionAi,user.id,{...input,facts,price:cents==null?null:cents/100,sourceLines:cloneSourceLines.parse(input.sourceLines)});
          // Native results replay the complete operation. Persisting earlier skips
          // recognition on replay and changes the request occupying its first slot.
          if(detected!==undefined)repository.saveProductFacts(user.id,product,detected,JSON.stringify(facts),now());
          return ai.jobs.complete(flow,{...result,facts});
        }
        catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};ai.jobs.discard(flow);throw e;}
      }
      let state = JSON.parse(row.state_json);
      if(input.supplement!==undefined){state.supplement=input.supplement;if(input.action==="talent")state.msgs.push({role:"me",text:input.supplement},{role:"ai",text:"补充的信息记住了，准备好后点左边出稿。"});}
      const known=productFacts(db,user.id,input.action==="product"?row.product:input.product||row.product);
      if(known){state.facts=JSON.parse(known.facts_json);state.detected=known.detected;}
      const images=()=>photos(db,user.id,input.product||row.product).map((p:any)=>{
        const shot=repository.shotFile(p.id,user.id);
        return /^[-a-f0-9]{36}\.(?:jpg|png)$/.test(shot.filename)?`data:${shot.mime};base64,${readFileSync(resolve(config.dataDir,"media",shot.filename)).toString("base64")}`:"";
      }).filter(Boolean);
      const makeProvider=()=>ai.settings.ready()?new RelayEditorialProvider(actionAi,user.id,{source:row.source_text,facts:(input.mode||state.mode)==='rewrite'?[]:state.facts||[],rewriteProduct:row.source_video_id?editorialProduct(row.source_product):editorialProduct(state.sourceProductOverride),supplement:input.supplement||state.supplement,images:input.action==="generate"&&!state.realGeneratedOnce?images():[],msgs:state.msgs,cards:state.cards,talent:state.talent}):new MockEditorialProvider();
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
        if (mode === "imitate" && !photos(db, user.id, product).length)
          throw new ApiError(
            400,
            "SHOTS_REQUIRED",
            "先把要仿写的产品截图拖进左边",
          );
        if (product !== row.product) {
          const found = activeChat(db,user.id,sourceKey,product);
          if (found) {
            row = found;
            state = JSON.parse(row.state_json);
          } else {
            const nextId = randomUUID();
            newConversation=[
              nextId,
              user.id,
              sourceKey+'#'+nextId,
              row.source_video_id,
              row.source_product,
              row.source_text,
              row.source_img,
              product,
              JSON.stringify({...state,sourceKey,product,cards:[],generatedOnce:false,realGeneratedOnce:false}),
              now(),
              now(),
              user.demo,
            ];
            row = { ...row, id: nextId, source_key:sourceKey+'#'+nextId, product, version: 0 };
            state={...state,sourceKey,product,cards:[],generatedOnce:false,realGeneratedOnce:false};
          }
        }
        const recognized=productFacts(db,user.id,product);
        if(recognized?.detected){state.facts=JSON.parse(recognized.facts_json);state.detected=recognized.detected;}
        if(mode==="imitate"&&ai.settings.ready()&&!recognized?.detected&&!state.realGeneratedOnce){
          const result=await actionAi.chat(user.id,"认产品",[{role:'user',content:withImages(PRODUCT,images())}],v=>productOutput.parse(v));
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
          const conflict=activeChat(db,user.id,sourceKey,product,row.id);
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
      } else if (input.action === "product") {
        if(!submitProduct(input.product))throw new ApiError(400,"PRODUCT_REQUIRED","先填产品全名");
        const sourceRole=input.productRole==='source'||input.productRole===undefined&&state.mode==='rewrite'&&!row.source_video_id;
        if(sourceRole&&row.source_video_id)throw new ApiError(403,'SOURCE_READ_ONLY','本组爆款使用已知的产品名');
        const other=activeChat(db,user.id,sourceKey,input.product,row.id);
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
      const recent = repository.lastConversationAt(user.id);
      let nativeResponse:unknown;
      const saved = db.transaction(()=>{
        if(!repository.visibleConversationVersion(originId,user.id,originVersion))throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');
        if(flow&&flow.contextHash!==chatContext(db,user.id,sourceKey))throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');
        if(newConversation){repository.insertConversation(newConversation);if(row.benchmark_id)repository.setConversationBenchmark(row.benchmark_id,row.id);}
        if(repository.conversationKeyConflict(user.id,row.source_key,row.product,row.id)){
          row.source_key=sourceKey+'#'+row.id;state.sourceKey=sourceKey;
        }
        if(recognizedToSave)repository.saveProductFacts(user.id,recognizedToSave.product,recognizedToSave.detected,JSON.stringify(recognizedToSave.facts),now());
        const result = repository.updateConversation([
          JSON.stringify(state),
          row.source_key,
          row.source_text,
          row.product,
          row.source_product,
          Math.max(now(), (recent.t || 0) + 1),
          row.id,
          user.id,
          row.version,
        ]);
        if(!result.changes)throw new ApiError(409,"CHAT_CHANGED","这篇刚在别处改过，请重新打开");
        if(row.benchmark_id&&state.cards?.length){repository.markFirstGenerated(now(),row.id);repository.removeBenchmarkAssignment(now(),row.benchmark_id,user.id);}
        if(renamedFrom && known){
          repository.renameProductFacts(row.product,now(),user.id,renamedFrom);
          repository.saveProductFacts(user.id,row.product,row.product,known.facts_json,now());
        }
        if(flow)nativeResponse=ai.jobs.complete(flow,{...chatDto(db,repository.conversationById(row.id)),provider:ai.settings.ready()?'auto':'mock',failed});
        return result;
      })();
      if (!saved.changes)
        throw new ApiError(409, "CHAT_CHANGED", "这篇刚在别处改过，请重新打开");
      log(user, "edit_editorial", row.id, { action: input.action });
      if(nativeResponse!==undefined)return nativeResponse;
      return {
        ...chatDto(db, repository.conversationById(row.id)),
        provider: ai.settings.ready()?"auto":"mock", failed,
      };
    },

    /* ---------- 发布单 ---------- */
    jobDto,
    recoverUnstarted(user: UserRow, input: {publicationIds: string[]; message: string; notStarted?: boolean}) {
      return failUnstarted(db, user, input.publicationIds, input.message, now(), input.notStarted);
    },
    async preparePublishJob(user: UserRow, jobId: string, itemId: string, deviceId: string) {
      const missing=await missingPublishIntroObject(db,config.videoStorage,user,jobId,itemId,deviceId,now());
      return preparePublish(db,user,jobId,itemId,deviceId,now(),undefined,missing);
    },
    async recheckPublishIntroJob(user: UserRow, jobId: string, itemId: string, introId: string, deviceId: string) {
      const missing=await missingPublishIntroObject(db,config.videoStorage,user,jobId,itemId,deviceId,now(),introId);
      return recheckPublishIntro(db,user,jobId,itemId,introId,deviceId,now(),missing);
    },
    async publishAttempt(user: UserRow, jobId: string, input:
      | {action:'begin';attemptId:string}
      | {action:'prepare';attemptId:string;itemId:string}
      | {action:'recover';attemptId:string;publicationIds:string[];message:string},
      deviceId: string, sessionId: string) {
      const at=now();
      const attempt={attemptId:input.attemptId,deviceId};
      if(input.action==='begin')return beginPublishAttempt(db,user,jobId,attempt,at);
      if(input.action==='prepare'){
        const missing=await missingPublishIntroObject(db,config.videoStorage,user,jobId,input.itemId,deviceId,at);
        return preparePublish(db,user,jobId,input.itemId,deviceId,now(),input.attemptId,missing,sessionId);
      }
      return recoverPublishAttempt(db,user,jobId,attempt,input.publicationIds,input.message,at);
    },
    createPublishJobs(user: UserRow, plan: ReturnType<typeof publishingPlan.parse>, request: {
      session: {id:string;kind:string;deviceId?:string|null};
      requireBridge: () => void;
      withIntros: () => boolean;
    }) {
      const digest = hash(plan);
      const qihaoSessionId=plan.qihaoPreparation===1&&request.session.kind==='token'&&request.session.deviceId?request.session.id:undefined;
      if(plan.qihaoAuto){
        request.requireBridge();
        if(!qihaoSessionId||plan.items.length!==1)throw new ApiError(403,'QIHAO_AUTO','好麦一次只能自动发一条起号片');
      }
      const requestedAccounts=plan.items.map(i=>({videoId:i.videoId,accountId:i.accountId,canonical:resolveAccountId(db,i.accountId)}));
      const echo=(job:WorkspaceJobDto)=>({...job,items:job.items.map((i:any)=>({...i,account_id:requestedAccounts.find(a=>a.videoId===i.video_id&&a.canonical===i.account_id)?.accountId||i.account_id}))});
      const existing = repository.jobByRequest(user.id, plan.requestId);
      if (existing) {
        for (const item of plan.items) {
          ownVideo(db, user, item.videoId);
          item.accountId=resolveAccountId(db,item.accountId);publishingAccount(db, user, item.accountId);
        }
        if (existing.payload_hash !== digest)
          throw new ApiError(409, "PLAN_CONFLICT", "同一个发布编号不能改内容");
        return echo(jobDto(existing.id, user.id, request.session.deviceId));
      }
      const id = randomUUID(),withIntros=request.withIntros(),createdAt=now();
      db.transaction(() => {
        const pairs = new Set();
        const slots=new Map<string,string>();
        let dedupCatalog:Catalog|undefined,dedupAccounts:string[]|undefined;
        for (const i of plan.items) {
          const v = ownVideo(db, user, i.videoId);
          if(v.line==='dedup'||v.line==='autoedit'){
            const file=repository.dedupSourceFile(v.id,user.id,v.line);
            if(file&&dedupOutput(v.line,file.file_key,file.filename)){
              const source=JSON.parse(file.source_json||'{}');
              const repeat=i.repeatId?JSON.parse(ownedRepeat(db,user,i.repeatId).metadata_json):undefined;
              if(!(repeat?.traffic??source.traffic)){
                if(!dedupCatalog){const group=productCatalog(db,user);dedupCatalog={names:group.names.filter(productChoice),aliases:group.aliases};}
                dedupAccounts??=repository.ownedAccountNames(user.id) as string[];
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
          publishingAccount(db, user, i.accountId);
          if(i.repeatId){
            const repeat=editableRepeat(db,user,i.repeatId);
            if(repeat.video_id!==i.videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','这条发布安排对应另一条片子');
            if(pairs.has(i.repeatId))throw new ApiError(400,'DUPLICATE_FILE','同一行发布安排只能提交一次');
            pairs.add(i.repeatId);
          }
          if (pairs.has(i.videoId + ":" + i.accountId))
            throw new ApiError(400, "DUPLICATE_FILE", "同一个文件和号只能放一次");
          pairs.add(i.videoId + ":" + i.accountId);
          if (v.status !== "ready" && !(i.repeatId && v.status==='published'))
            throw new ApiError(409, "STATE_CHANGED", "只能发可以发的片子");
          if(repository.recutActive(v.id))
            throw new ApiError(409,'EDIT_RECUT_ACTIVE','这条正在重剪，请等新版收件');
          const slotId=checkQihaoPublish(db,user,createdAt,i,plan.qihaoAuto===1);
          if(plan.qihaoAuto&&!slotId)throw new ApiError(403,'QIHAO_AUTO','只有起号片可以自动发');
          if(slotId&&!qihaoSessionId)
            throw new ApiError(409,'QIHAO_HOST_OLD','请用支持起号排片的好麦发布这条片子');
          if(slotId)slots.set(i.videoId,slotId);
          if(repository.scheduledDuplicate(i.videoId,i.accountId,Number.isSafeInteger(i.scheduledAt)?i.scheduledAt:null,Number(!!i.repeatId)))
            throw new ApiError(409,"ALREADY_QUEUED","同一个片子已经在这个号排了同一时间");
          if(i.repeatId)continue;
          const publication=repository.publicationConflict(i.videoId, i.accountId);
          const queued=repository.queuedConflict(i.videoId, i.accountId);
          if(publication||queued)
            throw new ApiError(
              409,
              "ALREADY_QUEUED",
              [publication?.result,queued?.result].some(result=>['published','scheduled'].includes(result))?'这条已经在这个号上发过了（或定好时了）':'这条已经开始过，先到视频号看一下有没有发出',
            );
        }
        repository.insertJob([
          id,
          user.id,
          plan.requestId,
          digest,
          plan.renameAfter ? 1 : 0,
          createdAt,
          user.demo,
        ]);
        let talentResolver:ReturnType<typeof introTalentResolver>|undefined;
        const talentFor=(videoId:string,accountId:string)=>{
          talentResolver??=introTalentResolver(db,user.demo);
          return talentResolver.forVideo(videoId,accountId);
        };
        for (const i of plan.items) {
          const qihaoSlot=slots.get(i.videoId)??null;
          const repeat=i.repeatId?editableRepeat(db,user,i.repeatId):undefined;
          const repeatTraffic=repeat?JSON.parse(repeat.metadata_json).traffic:undefined;
          const traffic = !!qihaoSlot||(repeatTraffic??!!repository.trafficSource(i.videoId)),itemId=randomUUID();
          const {introId,mismatch,missing}=withIntros&&!qihaoSlot?resolvePublishIntro(i,user,talentFor):{introId:null,mismatch:null,missing:false};
          repository.insertItem([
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
            user.demo,
            i.commentSelection ? 1 : 0,
            introId,
            qihaoSlot,
            plan.qihaoAuto??0,
            i.repeatId??null,
          ]);
          if(missing)failPublishIntro(db,itemId,INTRO_ERRORS.intro_missing,createdAt,'intro_missing');
          else if(mismatch)failPublishIntro(db,itemId,mismatch,createdAt);
          else {
            const schedule=publishScheduleProblem(i.scheduledAt,createdAt);
            if(schedule)failPublishPreflight(db,itemId,schedule.message,createdAt);
          }
        }
        // The attempt header predates Qihao. Keep the bridge opt-in on the creating login.
        if(slots.size) audit(db,user,"qihao_publish_session",id,{sessionId:qihaoSessionId},createdAt);
        log(user, "prepare_publish", id, { count: plan.items.length });
      }).immediate();
      return echo(jobDto(id, user.id, request.session.deviceId));
    },
    publishJob(user: UserRow, jobId: string, client: {
      deviceId: string|null; sessionId: string; native: boolean; legacy: boolean;
      introVersion: () => string|null;
    }) {
      const job=jobDto(jobId,user.id,client.deviceId);
      if(client.native&&job.items.some(item=>item.result==='pending'&&item.qihao_slot_id)&&
          (client.legacy||!hasQihaoPublishSession(db,job.id,client.sessionId))){
        job.items=job.items.filter(item=>!item.qihao_slot_id);
        if(!job.items.some(item=>item.result==='pending'))
          throw new ApiError(409,'QIHAO_HOST_OLD','请用支持起号排片的好麦发布这条片子');
      }
      if(client.native&&
          job.items.some(item=>item.result==='pending'&&item.intro_id)&&!hasRemotePrepare(client.introVersion()??null)&&!supportsIntro(client.introVersion()))
        throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
      // Old native publishers throw if they see a server-rejected row in a live
      // batch. The web sheet still receives the whole job and each failed reason.
      if(client.legacy&&job.items.some(item=>item.result==='pending'))
        return {...job,items:job.items.filter(item=>item.result!=='failed'||item.not_started!==1)};
      return job;
    },
    // 结果体解析在发布单存在性校验之后，故以 thunk 传入。
    publishResults(user: UserRow, jobId: string, read: () => {results: any[]}, deviceId: string|null|undefined) {
      jobDto(jobId, user.id, null, false);
      const input = read();
      const submittedResults=new Map(input.results.map(result=>[result.itemId,{...result}]));
      db.transaction(() => {
        for (const r of input.results) {
          const p = repository.itemById(r.itemId, jobId);
          if (!p) throw new ApiError(403, "ITEM_SCOPE", "这行不属于这个发布单");
          if(p.intro_error_code==='intro_talent_mismatch'&&p.not_started===1&&!r.externalId&&['failed','uncertain'].includes(r.result))continue;
          if(r.introId!==undefined&&r.introId!==p.intro_id)throw new ApiError(409,'INTRO_RESULT_MISMATCH','开头和发布任务不一致');
          if(r.code){if(r.result!=='failed'||!p.intro_id)throw new ApiError(400,'INTRO_RESULT_INVALID','开头失败结果不对');r.notStarted=true;r.message=r.message||INTRO_ERRORS[r.code as keyof typeof INTRO_ERRORS];}
          if(r.externalId&&!platformIdentityAvailable(db,p.account_id,p.publication_id,r.externalId))throw new ApiError(409,'PLATFORM_WORK_CLAIMED','这个作品编号已经属于另一条发布记录，正在核对');
          if(p.result==='failed'&&p.not_started===1&&!r.externalId&&['failed','uncertain'].includes(r.result)&&repository.absentConfirmed(p.publication_id)){
            audit(db,user,'publish_stale_result_ack',p.publication_id,{eventId:r.eventId,result:r.result,afterAbsenceConfirmation:true},now());continue;
          }
          // A stale outbox entry must be acknowledged without undoing a later
          // confirmed publication. Old hosts require the submitted result in ACK.
          if((p.result==='published'&&r.result!=='published')||(p.result==='scheduled'&&!['scheduled','published'].includes(r.result))){
            if(r.result==='scheduled')audit(db,user,'publish_stale_result_ack',p.publication_id,{eventId:r.eventId,result:r.result},now());
            else appendWorkspaceEvent(db,user,p.video_id,'publication_result',{publicationId:p.publication_id,accountId:p.account_id,result:r.result,isOriginal:!!p.is_original,description:p.description,message:r.message},now(),r.eventId);
            continue;
          }
          // A failed outbox report cannot release a row already awaiting review.
          if(p.result==='uncertain'&&r.result==='failed'){
            audit(db,user,'publish_stale_result_ack',p.publication_id,{eventId:r.eventId,result:r.result},now());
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
            const event = repository.eventPayload(r.eventId);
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
              user,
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
          repository.updateItemResult([r.result, r.eventId, r.result==='published'?'已发':r.message, now(),r.externalId||null,r.result==='published'?publishedAt:null,r.result==='failed'&&r.notStarted?1:0, p.id]);
          if(r.code)repository.setItemIntroError(r.code,p.id);
          if(p.intro_id&&r.result==='published'&&!repository.publicationPublished(p.publication_id))
            recordIntroUse(db,p,publishedAt);
          if (r.result === "scheduled") refreshCommentSelectionHabit(db, p.account_id);
        }
        log(user, "publish_results", jobId, { count: input.results.length });
      })();
      const current=jobDto(jobId,user.id,deviceId,false);
      return {...current,items:current.items.map(item=>{
        const submitted=submittedResults.get(item.id);return submitted?{...item,effective_result:item.result,result:submitted.result,result_event_key:submitted.eventId}:item;
      })};
    },

    /* ---------- 预览、别名、挂车、截图 ---------- */
    videoPreview(user: UserRow, videoId: string) {
      const v = ownVideo(db, user, videoId);
      const generated=generatedPreview(videoId);if(generated)return generated;
      const stored=storedPreview(videoId,user);if(stored)return stored;
      if (!v.preview_path)
        repository.requestPreview(now(), videoId);
      return { url: v.preview_path, pending: !v.preview_path };
    },
    hotPreview(user: UserRow, videoId: string) {
      if (!visibleHot(db,user,now(),videoId))
        throw new ApiError(403, "HOT_SCOPE", "只能看本组或全公司近7天榜单里的爆款");
      const generated=generatedPreview(videoId);if(generated)return generated;
      const key=config.videoStorage&&videoPreviewEnabled(config,user.phone)?hotPreviewLookup(db,now())(videoId):undefined;
      const stored=storedPreview(videoId,user,key);if(stored)return stored;
      const video = repository.previewPath(videoId);
      if (!video.preview_path)
        repository.requestPreview(now(), videoId);
      return { url: video.preview_path, pending: !video.preview_path };
    },
    saveAlias(user: UserRow, i: {alias:string;product:string}) {
      if (!user.group_id)
        throw new ApiError(403, "GROUP_REQUIRED", "需要归属一个组");
      // 11-03: talent names (contained in a group account name) and dates are not product aliases. Skip quietly so old pages keep working.
      if (aliasLooksWrong(i.alias, i.product) || repository.accountNameMentions(user.group_id, i.alias))
        return { ok: true, skipped: true };
      repository.saveAlias([user.group_id, i.alias, i.product, user.id, now(), user.demo]);
      log(user, "product_alias", i.alias, i);
      return { ok: true };
    },
    saveProductLink(user: UserRow, i: {product:string;name:string;url:string}) {
      repository.saveProductLink([randomUUID(), user.id, i.product, i.url, i.name, now(), user.demo]);
      log(user, "paste_product_link", null, { product: i.product });
      return links(db, user);
    },
    async productShotModelResult(actor: AiActor, result: ReturnType<typeof modelResultAction.parse>) {
      const operation=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'product-shots',subjectId:actor.userId});
      return operation.cached!==undefined?operation.cached:runProductRead(operation);
    },
    // 大小/跨平台校验（AI 桥、张数上限）先于 multipart 读取，故文件读取以 thunk 传入。
    async uploadProductShot(user: UserRow, product: string, readFile: () => Promise<{
      filename: string; mimetype: string; buffer: Buffer;
    }>, bridge: () => AiActor) {
      if(ai.settings.ready())bridge();
      if (photos(db, user.id, product).length >= 6)
        throw new ApiError(400, "SHOT_LIMIT", "每个产品最多6张截图");
      const {filename:originalFilename,mimetype,buffer}=await readFile();
      if (!["image/jpeg", "image/png"].includes(mimetype))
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
          if (photos(db, user.id, product).length >= 6)
            throw new ApiError(400, "SHOT_LIMIT", "每个产品最多6张截图");
          repository.insertShot([
            id,
            user.id,
            product,
            originalFilename.slice(0, 200),
            filename,
            format === "jpeg" ? "image/jpeg" : "image/png",
            buffer.length,
            now(),
            user.demo,
          ]);
          log(user, "upload_product_shot", id, { product });
        })();
      } catch (e) {
        unlinkSync(resolve(dir, filename));
        throw e;
      }
      let detected="", facts:string[]=[];
      if(ai.settings.ready()) {
        const allImages=photos(db,user.id,product).map((p:any)=>{const shot=repository.shotFile(p.id,user.id);return `data:${shot.mime};base64,${readFileSync(resolve(config.dataDir,"media",shot.filename)).toString("base64")}`;});
        const messages=[{role:'user',content:withImages(PRODUCT,allImages)}],shots=photos(db,user.id,product);
        const operation=ai.jobs.begin(bridge(),'product-shots',user.id,hash(shots.map((s:any)=>s.id)),{product,shotId:id,messages},'/workspace/product-shots/model-result');
        return runProductRead(operation);
      }
      repository.saveProductFacts(user.id,product,detected,JSON.stringify(facts),now());
      return {
        id,
        product,
        shots: photos(db, user.id, product),
        provider: ai.settings.ready()?"auto":"mock",
        detected,facts,
      };
    },
    productShotFile(user: UserRow, id: string) {
      const p = repository.shotById(id, user.id);
      if (!p || !/^[-a-f0-9]{36}\.(jpg|png)$/.test(p.filename))
        throw new ApiError(404, "NOT_FOUND", "截图没找到");
      const file = resolve(config.dataDir, "media", p.filename);
      if (!existsSync(file)) throw new ApiError(404, "NOT_FOUND", "截图没找到");
      return { mime: p.mime, file };
    },
    deleteProductShot(user: UserRow, id: string) {
      const p = repository.shotById(id, user.id);
      if (!p) throw new ApiError(404, "NOT_FOUND", "截图没找到");
      repository.deleteShot(id);
      log(user, "remove_product_shot", id);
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