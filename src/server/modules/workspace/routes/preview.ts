import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { ApiError, type UserRow } from "../../../auth/auth.js";
import { videoPreviewEnabled } from "../../../infra/config.js";
import { aliasLooksWrong } from "../../../../shared/workspace/product-word.js";
import { modelResultAction, uuid } from "../../../../shared/workspace/workspace.js";
import { productLink } from "../../../../shared/publish/publication.js";
import { memberAiFailure } from "../../ai/ai-client.js";
import { PRODUCT } from "../../ai/editorial-prompts.js";
import { NativeModelRequired, requireAiBridge, type NativeAiOperation } from "../../ai/native-ai.js";
import { productOutput, withImages } from "../../ai/relay-editorial.js";
import { hotPreviewLookup, visibleHot } from "../../hot/hot-ranking.js";
import { signVideoPlay, videoPreviewLookup } from "../../video/video-preview-storage.js";
import { hash, links, ownVideo, photos } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerPreviewRoutes(ctx: WorkspaceContext) {
  const { app, db, config, now, auth, ai, log } = ctx;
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
}