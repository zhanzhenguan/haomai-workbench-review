import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, audit, type UserRow } from "../../../auth/auth.js";
import { accountUserSql, resolveAccountId } from "../../../auth/account-identity.js";
import { publishingPlan, uuid } from "../../../../shared/workspace/workspace.js";
import { dedupFileProduct } from "../../../../shared/workspace/product-guess.js";
import { sameProduct } from "../../../../shared/product-names.js";
import { publishScheduleProblem } from "../../../../shared/publish-schedule.js";
import { INTRO_ERRORS } from "../../../../shared/intro.js";
import { requireNativeAiRequest } from "../../ai/native-ai.js";
import { findIntro, introClientVersion, introEnabled, recordIntroUse } from "../../intro/intros.js";
import { introTalentError, introTalentResolver } from "../../intro/intro-talent.js";
import { refreshCommentSelectionHabit } from "../../../utils/comment-selection.js";
import { publishingAccount } from "../../publish/publish-accounts.js";
import { failedNeedsReview, platformIdentityAvailable } from "../../publish/publication-capture.js";
import { editableRepeat, ownedRepeat } from "../../publish/publish-repeats.js";
import { beginPublishAttempt, failPublishIntro, failPublishPreflight, failUnstarted, hasQihaoPublishSession, hasRemotePrepare, introUnavailable, missingPublishIntroObject, preparePublish, recheckPublishIntro, recoverPublishAttempt } from "../../publish/publish-start.js";
import { checkQihaoPublish } from "../../qihao/qihao.js";
import { appendWorkspaceEvent, dedupOutput, hash, ownVideo, productCatalog, productChoice, type Catalog } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerPublishJobRoutes(ctx: WorkspaceContext) {
  const { app, db, config, now, auth, jobDto, log } = ctx;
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