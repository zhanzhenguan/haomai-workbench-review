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

import {Catalog, Guard, activeChat, chatContext, chatDto, chatSource, chatVisibleSql, dedupOutput, hash, ownVideo, photos, productCatalog, productChoice, productFacts} from './domain.js';
export function registerWorkspacePart4(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  ai: RelayClient,
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void,
) {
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
  return { jobDto };
}
