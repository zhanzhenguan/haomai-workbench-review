import type {DeviceDiagnosticQueue} from '../ops/ops-device-diagnostic-queue.js';
import {coverCache,missingCover} from '../media/media-cover-cache.js';
import {registerAccountIngest} from '../account/account-ingest-routes.js';
import type { FastifyInstance, FastifyRequest } from "fastify";
import { createReadStream, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {registerStatsCovers} from '../video/video-data-covers-routes.js';
import {registerVideoPreviews} from '../video/video-preview-routes.js';
import {registerVideoShares} from '../video/video-share-routes.js';
import { ApiError } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import type {Config} from "../../infra/config.js";
import {
  account,
  ingestAccountReads,
  ingestAccountStats,
  ingestChannelNotifications,
  ingestEvents,
  ingestMediaTarget,
  ingestMediaUpload,
  mediaForRead,
  ownedVideo,
} from './ingest-service.js';
import {mediaUploadLimit} from './ingest-schema.js';

type Guard = (req: FastifyRequest) => Promise<void>;

export function registerIngest(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  diagnostics?:DeviceDiagnosticQueue,
) {
  const tokenOnly: Guard = async (req) => {
    await auth(req);
    if (req.auth!.session.kind !== "token")
      throw new ApiError(403, "TOKEN_REQUIRED", "请用好麦登录的设备报数");
  };
  registerAccountIngest(app,db,config,now,auth,tokenOnly);
  app.post("/api/ingest/events", { preHandler: tokenOnly }, async (req) =>
    ingestEvents(db, req.auth!, req.body, now, diagnostics, (message) => req.log.warn(message)),
  );
  app.post(
    "/api/ingest/account-stats",
    { preHandler: tokenOnly, bodyLimit: 6 * 1024 * 1024 },
    async (req) => ingestAccountStats(db, config, req.auth!, req.body, req.query, now),
  );
  app.post('/api/ingest/account-reads',{preHandler:tokenOnly},async req=>ingestAccountReads(db,req.auth!,req.body,now));
  registerStatsCovers(app,db,config,now,auth,tokenOnly,(actor,id)=>{account(db,actor,id,undefined,'stats');});
  registerVideoPreviews(app,db,config,now,auth,tokenOnly,(actor,id)=>ownedVideo(db,actor,id));
  registerVideoShares(app,db,config,now,tokenOnly);
  app.post('/api/ingest/channel-notifications',{preHandler:tokenOnly},async req=>ingestChannelNotifications(db,req.auth!,req.body,now));
  for (const kind of ["cover", "preview"] as const)
    for (const demoRoute of [false, true])
      app.post(
        (demoRoute ? "/api/workspace/mock-" : "/api/ingest/") + kind,
        {
          preHandler: demoRoute
            ? async (req) => {
                await auth(req);
                if (!req.auth!.user.demo)
                  throw new ApiError(403, "DEMO_ONLY", "请用演示账号验收");
              }
            : tokenOnly,
        },
        async (req) => {
          const target = ingestMediaTarget(db, req.auth!.user, kind, (req.query as { videoId?: string }).videoId);
          if (target.done) return target.done;
          let part, buffer: Buffer;
          try {
            part = await req.file({
              limits: { fileSize: mediaUploadLimit(kind), files: 1, fields: 0 },
            });
            if (!part) throw new ApiError(400, "FILE_REQUIRED", "请选择文件");
            buffer = await part.toBuffer();
          } catch (e: any) {
            if (e.code === "FST_REQ_FILE_TOO_LARGE")
              throw new ApiError(413, "FILE_TOO_LARGE", "文件超过大小限制");
            throw e;
          }
          return ingestMediaUpload(db, config, req.auth!.user, now, kind, target.video, part.mimetype, buffer);
        },
      );
  app.get("/api/media/:id", { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const missing=()=>{missingCover(reply);throw new ApiError(404, "NOT_FOUND", "文件没找到");};
    const media = mediaForRead(db, req.auth!.user, id, now, "/api/media/" + id);
    if (!media) return missing();
    const file = resolve(config.dataDir, "media", media.path);
    if (!existsSync(file))return missing();
    const size = statSync(file).size;
    reply
      .type(media.kind === "cover" ? "image/jpeg" : "video/mp4")
      .header("Accept-Ranges", "bytes");
    if (req.headers.range) {
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!range || (!range[1] && !range[2]))
        return reply
          .code(416)
          .header("Content-Range", `bytes */${size}`)
          .send();
      const start = range[1]
          ? Number(range[1])
          : Math.max(0, size - Number(range[2])),
        end = range[1]
          ? range[2]
            ? Math.min(size - 1, Number(range[2]))
            : size - 1
          : size - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start > end ||
        start >= size
      )
        return reply
          .code(416)
          .header("Content-Range", `bytes */${size}`)
          .send();
      return coverCache(reply)
        .code(206)
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .header("Content-Range", `bytes ${start}-${end}/${size}`)
        .header("Content-Length", end - start + 1)
        .send(createReadStream(file, { start, end }));
    }
    return coverCache(reply).header("Content-Length", size).send(createReadStream(file));
  });
}