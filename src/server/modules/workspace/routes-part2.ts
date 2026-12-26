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

import {Guard, activePendingJobs, appendWorkspaceEvent, discardBlock, hash, originalMetadataLockSql, ownAccount, ownVideo, productCatalog, productChoice, publishWorkResult, recentDiscards, recognizeProduct} from './domain.js';
export function registerWorkspacePart2(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  ai: RelayClient,
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void,
  workspaceFor: (req: FastifyRequest, at: number, enabled?: boolean) => any,
  serveCached: ReturnType<typeof workspacePoll>,
) {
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
}
