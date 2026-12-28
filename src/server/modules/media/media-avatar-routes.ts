import {permissionFlags} from '../../auth/permission-flags.js';
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import sharp from "sharp";
import { ApiError, getUser } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import { avatarAt, avatarPath, safeAvatarId } from "./media-avatar-store.js";
import type { Config } from "../../infra/config.js";

const maxBytes = 256 * 1024;

export function registerAvatars(app: FastifyInstance, db:LedgerDatabase, config: Config, auth: preHandlerHookHandler) {
  app.put("/api/me/avatar", { preHandler: auth }, async (req) => {
    // The target comes exclusively from the authenticated session, never a body/path id.
    const id = req.auth!.user.id;
    if (!safeAvatarId(id)) throw new ApiError(400, "AVATAR_USER", "这个账号暂时不能换头像");
    let bytes: Buffer;
    try {
      const file = await req.file({ limits: { fileSize: maxBytes, files: 1, fields: 0, parts: 1 } });
      if (!file) throw new ApiError(400, "AVATAR_MISSING", "还没选照片");
      if (file.mimetype !== "image/jpeg") throw new ApiError(400, "AVATAR_FORMAT", "头像需要 JPEG 照片");
      bytes = await file.toBuffer();
      if (file.file.truncated || bytes.length > maxBytes) throw new ApiError(413, "AVATAR_SIZE", "头像太大了，最多 256KB");
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new ApiError(413, "AVATAR_SIZE", "头像太大了，最多 256KB");
      throw error;
    }
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9)
      throw new ApiError(400, "AVATAR_FORMAT", "照片文件不完整，请换一张");
    try {
      // Decode as well as checking the JPEG envelope, so a forged/broken file is rejected.
      const image = sharp(bytes, { limitInputPixels: 16_777_216, failOn: "warning" });
      if ((await image.metadata()).format !== "jpeg") throw Error("not JPEG");
      await image.raw().toBuffer();
    } catch { throw new ApiError(400, "AVATAR_FORMAT", "照片打不开，请换一张"); }
    const path = avatarPath(config.dataDir, id), before = avatarAt(config.dataDir, id);
    await mkdir(join(config.dataDir, "media", "avatars"), { recursive: true });
    const temp = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temp, bytes, { flag: "wx" });
      // Preserve an advancing version even for two uploads within one filesystem tick.
      const version = Math.max(Date.now(), Math.ceil(before) + 1);
      await utimes(temp, version / 1000, version / 1000);
      await rename(temp, path);
    } finally { await unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; }); }
    return { avatarAt: avatarAt(config.dataDir, id) };
  });
  app.delete("/api/me/avatar", { preHandler: auth }, async (req) => {
    const id = req.auth!.user.id;
    if (!safeAvatarId(id)) throw new ApiError(400, "AVATAR_USER", "这个账号暂时不能换头像");
    await unlink(avatarPath(config.dataDir, id)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    return { avatarAt: 0 };
  });
  app.get<{ Params: { userId: string }; Querystring: { v?: string } }>("/api/avatars/:userId", { preHandler: auth }, async (req, reply) => {
    if (permissionFlags.isolateDemo && !getUser(db, req.params.userId, req.auth!.user.demo)) throw new ApiError(404, "AVATAR_NOT_FOUND", "还没有照片");
    const id = req.params.userId, at = avatarAt(config.dataDir, id);
    if (!at) throw new ApiError(404, "AVATAR_NOT_FOUND", "还没有照片");
    let bytes: Buffer;
    try { bytes = await readFile(avatarPath(config.dataDir, id)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ApiError(404, "AVATAR_NOT_FOUND", "还没有照片"); throw error; }
    return reply.type("image/jpeg").header("Cache-Control", Number(req.query.v) === at ? "private, max-age=31536000, immutable" : "private, no-store").header("X-Content-Type-Options", "nosniff").send(bytes);
  });
}
