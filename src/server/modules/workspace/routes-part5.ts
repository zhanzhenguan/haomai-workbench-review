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

import {Guard, appendWorkspaceEvent} from './domain.js';
export function registerWorkspacePart5(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  ai: RelayClient,
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void,
  jobDto: (id: string, userId: string, deviceId?: string | null, checkAccounts?: boolean) => {
    id: string; publishAttempt: number; qihaoAuto?: number; introCheck: number;
    renameAfter: boolean; items: any[];
  },
) {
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
