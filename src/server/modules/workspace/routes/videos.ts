import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../../../auth/auth.js";
import { resolveAccountId } from "../../../auth/account-identity.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { introTalentResolver } from "../../intro/intro-talent.js";
import { publishingAccount } from "../../publish/publish-accounts.js";
import { appendWorkspaceEvent, originalMetadataLockSql, ownVideo } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerVideoRoutes(ctx: WorkspaceContext) {
  const { app, db, config, now, auth, log } = ctx;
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