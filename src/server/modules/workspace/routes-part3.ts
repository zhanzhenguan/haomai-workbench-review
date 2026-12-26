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

import {Guard, activeChat, chatDto, emptyImage, hash, links, ownVideo, photos} from './domain.js';
export function registerWorkspacePart3(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  ai: RelayClient,
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void,
) {
  const previewLookup=videoPreviewLookup(db);
  const generatedPreviewJob=db.prepare(`SELECT j.result_json FROM videos v
    JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id AND s.demo=v.demo
    JOIN make_jobs j ON j.id=CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.makeJobId') END
      AND j.user_id=v.user_id AND j.demo=v.demo
    WHERE v.id=? AND j.status='completed' AND j.kind IN ('clone','write')`);
  const mergedPreviewVideo=db.prepare(`SELECT f.id FROM folder_original_merges m
    JOIN videos v ON v.id=m.original_video_id
    JOIN videos f ON f.id=m.folder_video_id AND f.user_id=v.user_id AND f.demo=v.demo
    WHERE m.original_video_id=? AND m.undone_at IS NULL`);
  const generatedPreview=(videoId:string)=>{
    if(!config.videoStorage)return;
    // Match previewLookup's direct-then-active-merge order. A hot viewer may
    // read another owner's video, but its source and job must belong to that owner.
    const merged=mergedPreviewVideo.get(videoId) as {id:string}|undefined;
    for(const id of [videoId,...(merged?[merged.id]:[])]){
      const job=generatedPreviewJob.get(id) as {result_json:string|null}|undefined;
      if(!job)continue;
      let result;
      try{result=JSON.parse(job.result_json||'{}');}catch{continue;}
      const key=[result?.burnedKey,result?.videoKey].find(key=>typeof key==='string'&&key.trim());
      if(key)return {url:signVideoPlay(config.videoStorage,key,now()),pending:false};
    }
  };
  const storedPreview=(videoId:string,user:UserRow,key?:string)=>{
    if(!config.videoStorage||!videoPreviewEnabled(config,user.phone))return;
    key=key||previewLookup(videoId,'','');
    if(key)return {url:signVideoPlay(config.videoStorage,key,now()),pending:false};
  };
  app.post("/api/workspace/preview", { preHandler: auth }, async (req) => {
    const { videoId } = z.object({ videoId: uuid }).strict().parse(req.body),
      u = req.auth!.user,
      v = ownVideo(db, u, videoId);
    const generated=generatedPreview(videoId);if(generated)return generated;
    const stored=storedPreview(videoId,u);if(stored)return stored;
    if (!v.preview_path)
      db.prepare(
        "UPDATE videos SET preview_requested_at=COALESCE(preview_requested_at,?) WHERE id=?",
      ).run(now(), videoId);
    return { url: v.preview_path, pending: !v.preview_path };
  });
  app.post("/api/workspace/hot-preview", { preHandler: auth }, async (req) => {
    const { videoId } = z.object({ videoId: uuid }).strict().parse(req.body),
      u = req.auth!.user;
    if (!visibleHot(db,u,now(),videoId))
      throw new ApiError(403, "HOT_SCOPE", "只能看本组或全公司近7天榜单里的爆款");
    const generated=generatedPreview(videoId);if(generated)return generated;
    const key=config.videoStorage&&videoPreviewEnabled(config,u.phone)?hotPreviewLookup(db,now())(videoId):undefined;
    const stored=storedPreview(videoId,u,key);if(stored)return stored;
    const video = db
      .prepare("SELECT preview_path FROM videos WHERE id=?")
      .get(videoId) as any;
    if (!video.preview_path)
      db.prepare(
        "UPDATE videos SET preview_requested_at=COALESCE(preview_requested_at,?) WHERE id=?",
      ).run(now(), videoId);
    return { url: video.preview_path, pending: !video.preview_path };
  });
  app.post("/api/workspace/aliases", { preHandler: auth }, async (req) => {
    const i = z
        .object({
          alias: z.string().trim().min(1).max(200),
          product: z.string().trim().min(1).max(200),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    if (!u.group_id)
      throw new ApiError(403, "GROUP_REQUIRED", "需要归属一个组");
    // 11-03: talent names (contained in a group account name) and dates are not product aliases. Skip quietly so old pages keep working.
    if (aliasLooksWrong(i.alias, i.product) || db.prepare("SELECT 1 FROM accounts WHERE group_id=? AND instr(name,?)>0").get(u.group_id, i.alias))
      return { ok: true, skipped: true };
    db.prepare(
      "INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES (?,?,?,?,?,?) ON CONFLICT(group_id,alias) DO UPDATE SET product=excluded.product,actor_id=excluded.actor_id,updated_at=excluded.updated_at",
    ).run(u.group_id, i.alias, i.product, u.id, now(), u.demo);
    log(u, "product_alias", i.alias, i);
    return { ok: true };
  });
  app.post(
    "/api/workspace/product-links",
    { preHandler: auth },
    async (req) => {
      const i = z
          .object({
            product: z.string().trim().min(1).max(200),
            name: z.string().trim().min(1).max(200),
            url: productLink,
          })
          .strict()
          .parse(req.body),
        u = req.auth!.user;
      db.prepare(
        "INSERT INTO product_links(id,user_id,product,url,product_name,last_success_at,added_at,demo) VALUES (?,?,?,?,?,NULL,?,?) ON CONFLICT(user_id,product,url) DO UPDATE SET product_name=excluded.product_name,added_at=excluded.added_at",
      ).run(randomUUID(), u.id, i.product, i.url, i.name, now(), u.demo);
      log(u, "paste_product_link", null, { product: i.product });
      return links(db, u);
    },
  );
  const runProductRead=async(operation:NativeAiOperation)=>{
    const {product,shotId,messages}=operation.input;
    const shots=photos(db,operation.userId,product);
    if(operation.contextHash!==hash(shots.map((s:any)=>s.id))){ai.jobs.discard(operation);throw new ApiError(409,'PRODUCT_SHOTS_CHANGED','产品截图刚变过，请重新试一次');}
    try{
      const result=await ai.forOperation(operation).chat(operation.userId,'认产品',messages,v=>productOutput.parse(v));
      const response={id:shotId,product,shots,provider:'auto',detected:result.product,facts:result.facts};
      db.transaction(()=>{
        if(operation.contextHash!==hash(photos(db,operation.userId,product).map((s:any)=>s.id)))throw new ApiError(409,'PRODUCT_SHOTS_CHANGED','产品截图刚变过，请重新试一次');
        db.prepare('INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at').run(operation.userId,product,result.product,JSON.stringify(result.facts),now());
        ai.jobs.complete(operation,response);
      })();return response;
    }catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};ai.jobs.discard(operation);return memberAiFailure(e,'这次没认出产品，请再试一次，或者找管理员');}
  };
  app.post('/api/workspace/product-shots/model-result',{preHandler:auth,bodyLimit:3*1024*1024},async req=>{
    const actor=requireAiBridge(req),result=modelResultAction.parse(req.body);
    const operation=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'product-shots',subjectId:actor.userId});
    return operation.cached!==undefined?operation.cached:runProductRead(operation);
  });
  app.post(
    "/api/workspace/product-shots",
    { preHandler: auth, bodyLimit:4*1024*1024 },
    async (req) => {
      const product = z
          .string()
          .trim()
          .min(1)
          .max(200)
          .parse((req.query as any).product),
        u = req.auth!.user;
      if(ai.settings.ready())requireAiBridge(req);
      if (photos(db, u.id, product).length >= 6)
        throw new ApiError(400, "SHOT_LIMIT", "每个产品最多6张截图");
      let part, buffer: Buffer;
      try {
        part = await req.file({
          limits: { files: 1, fields: 0, fileSize: 3 * 1024 * 1024 },
        });
        if (!part) throw new ApiError(400, "FILE_REQUIRED", "请选择截图");
        buffer = await part.toBuffer();
      } catch (e: any) {
        if (e.code === "FST_REQ_FILE_TOO_LARGE")
          throw new ApiError(413, "FILE_TOO_LARGE", "每张截图不能超过3MB");
        throw e;
      }
      if (!["image/jpeg", "image/png"].includes(part.mimetype))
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
          if (photos(db, u.id, product).length >= 6)
            throw new ApiError(400, "SHOT_LIMIT", "每个产品最多6张截图");
          db.prepare(
            "INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,?)",
          ).run(
            id,
            u.id,
            product,
            part.filename.slice(0, 200),
            filename,
            format === "jpeg" ? "image/jpeg" : "image/png",
            buffer.length,
            now(),
            u.demo,
          );
          log(u, "upload_product_shot", id, { product });
        })();
      } catch (e) {
        unlinkSync(resolve(dir, filename));
        throw e;
      }
      let detected="", facts:string[]=[];
      if(ai.settings.ready()) {
        const allImages=photos(db,u.id,product).map((p:any)=>{const shot=db.prepare("SELECT filename,mime FROM product_shots WHERE id=? AND user_id=?").get(p.id,u.id) as any;return `data:${shot.mime};base64,${readFileSync(resolve(config.dataDir,"media",shot.filename)).toString("base64")}`;});
        const messages=[{role:'user',content:withImages(PRODUCT,allImages)}],shots=photos(db,u.id,product);
        const operation=ai.jobs.begin(requireAiBridge(req),'product-shots',u.id,hash(shots.map((s:any)=>s.id)),{product,shotId:id,messages},'/workspace/product-shots/model-result');
        return runProductRead(operation);
      }
      db.prepare("INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at").run(u.id,product,detected,JSON.stringify(facts),now());
      return {
        id,
        product,
        shots: photos(db, u.id, product),
        provider: ai.settings.ready()?"auto":"mock",
        detected,facts,
      };
    },
  );
  app.get(
    "/api/product-shots/:id",
    { preHandler: auth },
    async (req, reply) => {
      const id = uuid.parse((req.params as any).id),
        u = req.auth!.user,
        p = db
          .prepare("SELECT * FROM product_shots WHERE id=? AND user_id=?")
          .get(id, u.id) as any;
      if (!p || !/^[-a-f0-9]{36}\.(jpg|png)$/.test(p.filename))
        throw new ApiError(404, "NOT_FOUND", "截图没找到");
      const file = resolve(config.dataDir, "media", p.filename);
      if (!existsSync(file)) throw new ApiError(404, "NOT_FOUND", "截图没找到");
      return reply
        .type(p.mime)
        .header("Cache-Control", "private, no-store")
        .send(createReadStream(file));
    },
  );
  app.delete(
    "/api/workspace/product-shots/:id",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user,
        id = uuid.parse((req.params as any).id);
      const p = db
        .prepare("SELECT * FROM product_shots WHERE id=? AND user_id=?")
        .get(id, u.id) as any;
      if (!p) throw new ApiError(404, "NOT_FOUND", "截图没找到");
      db.prepare("DELETE FROM product_shots WHERE id=?").run(id);
      log(u, "remove_product_shot", id);
      return { ok: true };
    },
  );
  app.post("/api/workspace/chats/open", { preHandler: auth }, async (req) => {
    const i = z
        .object({
          benchmarkId:uuid.optional(),
          videoId: uuid.optional(),
          videoData: z.boolean().optional(),
          sourceKey: z.string().max(200).optional(),
          text: z.string().trim().max(12000).optional(),
          sourceProduct: z.string().max(200).optional(),
          product: z.string().max(200).optional(),
          from: z.enum(["link","video","shots","text"]).optional(),
          platform:z.enum(["douyin","wechat"]).optional(),
          author:z.string().max(200).optional(),
          title:z.string().max(2000).optional(),
          coverUrl:z.string().max(4096).refine(s=>!s || /^https:\/\//.test(s)).optional(),
          coverId:uuid.optional(),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    if(i.benchmarkId&&i.videoId)throw new ApiError(400,'SOURCE_CONFLICT','一次只能打开一条来源');
    const benchmark=i.benchmarkId?benchmarkRow(db,i.benchmarkId,u):null;
    if(benchmark){i.text=benchmark.text;i.sourceProduct=benchmark.category;i.title=benchmark.title;i.author=benchmark.author;i.platform=benchmark.platform==='file'?undefined:benchmark.platform;}
    const hot = i.videoId
      ? (i.videoData?videoDataRewriteSource(db,u,now(),i.videoId):visibleHot(db,u,now(),i.videoId))
      : undefined;
    if (i.videoId && !hot)
      throw new ApiError(403, "HOT_SCOPE", "只能打开本组或全公司近7天榜单里的爆款");
    // A ranked video can have no copy at all; without text there is nothing to write from (and source_text must not be undefined).
    if (hot && !String(hot.text || "").trim() && !i.text)
      throw new ApiError(400, "SOURCE_TEXT_MISSING", "这条爆款没登记文案，没法照着写");
    if(i.coverId&&(hot||!db.prepare('SELECT 1 FROM hot_source_covers WHERE id=? AND user_id=?').get(i.coverId,u.id)))throw new ApiError(403,'COVER_SCOPE','只能使用自己上传的外来爆款封面');
    if (!hot && !i.text)
      throw new ApiError(
        400,
        "SOURCE_REQUIRED",
        "先贴爆款原文，截图或视频请由好麦提取文字",
      );
    const key = benchmark?'benchmark:'+benchmark.id:hot?.id || i.sourceKey || "external-" + hash(JSON.stringify([i.from||"text",i.platform||"",i.author||"",i.title||"",i.text])),
      sourceProduct = editorialProduct(hot?.product || i.sourceProduct);
    const existing = activeChat(db,u.id,key,i.product);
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
    const recent = db
        .prepare("SELECT MAX(updated_at) t FROM conversations WHERE user_id=?")
        .get(u.id) as any,
      at = Math.max(now(), (recent.t || 0) + 1);
    db.prepare(
      "INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)",
    ).run(
      id,
      u.id,
      key+'#'+id,
      hot?.id || null,
      sourceProduct,
      hot?.text || i.text,
      benchmark?.cover_id?'/api/benchmark-covers/'+benchmark.cover_id:hot?.img || (i.coverId?'/api/hot-source-covers/'+i.coverId:'') || i.coverUrl || emptyImage,
      product,
      JSON.stringify(state),
      at,
      at,
      u.demo,
    );
    if(benchmark)db.prepare('UPDATE conversations SET benchmark_id=? WHERE id=?').run(benchmark.id,id);
    log(u, "open_editorial", id);
    return chatDto(
      db,
      db.prepare("SELECT * FROM conversations WHERE id=?").get(id),
    );
  });
  app.delete("/api/workspace/chats/:id", {preHandler:auth}, async(req)=>{
    const u=req.auth!.user,id=uuid.parse((req.params as any).id);
    const row=db.prepare("SELECT state_json FROM conversations WHERE id=? AND user_id=?").get(id,u.id) as any;
    if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
    if(JSON.parse(row.state_json).hiddenAt==null){
      db.prepare("UPDATE conversations SET state_json=json_set(state_json,'$.hiddenAt',?),version=version+1 WHERE id=? AND user_id=?").run(now(),id,u.id);
      log(u,"hide_editorial",id);
    }
    return {ok:true};
  });
}
