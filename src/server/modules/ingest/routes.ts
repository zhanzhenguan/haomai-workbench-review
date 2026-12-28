import type {DeviceDiagnosticQueue} from '../ops/device-diagnostic-queue.js';
import type {HealthSample} from '../ops/device-diagnostic-store.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {coverCache,missingCover} from '../media/cover-cache.js';
import {registerAccountIngest} from '../account/account-ingest-routes.js';
import {validMp4} from '../media/verified-upload.js';
import {isTeamMember} from "../../auth/team-access.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { eventBatch, statsBatch, readStatsBatch, accountReadBatch } from "../../../shared/workspace/ingest.js";
import {requireLegacyRead,stageReadBatch,stageReadReceipt} from '../video/video-read-upload.js';
import {registerStatsCovers} from '../video/video-data-covers-routes.js';
import {registerVideoPreviews} from '../video/video-preview-routes.js';
import {wantedVideoShares} from '../video/video-share.js';
import {registerVideoShares} from '../video/video-share-routes.js';
import {canReadPersonalVideoCover} from '../video/video-data.js';
import {isTalentBoardVideo} from '../../auth/talent-board-access.js';
import { ApiError, audit, getUser, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import {videoPreviewEnabled, type Config} from "../../infra/config.js";
import { assertScope } from "../../auth/access.js";
import { visibleHot } from "../hot/hot-ranking.js";
import {createHash} from 'node:crypto';
import {notificationBatch} from '../../../shared/editing/make-observations.js';
import {isAccountUser,resolveAccountId} from '../../auth/account-identity.js';
import {preparedOnDevice,type CaptureItem} from '../publish/publication-capture.js';
import {accountOwnerDevice} from '../publish/publish-accounts.js';
import {account,future,ownedVideo} from './scope.js';
import {applyStats,recordRead} from './account-stats.js';
import {invalidateChangedPreview,projectVideo} from './projection.js';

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
  app.post("/api/ingest/events", { preHandler: tokenOnly }, async (req) => {
    const { events } = eventBatch.parse(req.body),
      actor = req.auth!.user;
    const device = req.auth!.session.device_id!;
    let accepted = 0,
      duplicates = 0;
    const pending: string[] = [];
    let healthSample:HealthSample|undefined;
    db.transaction(() => {
      let client = db
        .prepare("SELECT id FROM clients WHERE user_id=? AND device_id=?")
        .get(actor.id, device) as { id: string } | undefined;
      if (!client) {
        client = { id: randomUUID() };
        db.prepare(
          "INSERT INTO clients(id,user_id,device_id,last_seen_at,demo) VALUES (?,?,?,?,?)",
        ).run(client.id, actor.id, device, now(), actor.demo);
      }
      const affected = new Map<string, UserRow>();
      for (const e of events) {
        future(e.occurred_at, now());
        const owner = e.user_id ? getUser(db, e.user_id) : actor;
        assertScope(actor, owner);
        if (!owner) throw new ApiError(403, "FORBIDDEN", "没找到这个账号");
        const old = db
          .prepare(
            "SELECT user_id,payload_json FROM video_events WHERE client_event_id=?",
          )
          .get(e.client_event_id) as any;
        const payload = e.type==='heartbeat'&&e.data.health?JSON.stringify({...e,data:{...e.data,health:undefined}}):JSON.stringify(e);
        if (old) {
          if (old.user_id !== owner.id || old.payload_json !== payload)
            throw new ApiError(
              409,
              "EVENT_CONFLICT",
              "同一报数编号的内容不能更改",
            );
          duplicates++;
          continue;
        }
        if (e.video_id) {
          const existing = db
            .prepare("SELECT user_id FROM videos WHERE id=?")
            .get(e.video_id) as { user_id: string } | undefined;
          if (existing && existing.user_id !== owner.id)
            throw new ApiError(403, "VIDEO_SCOPE", "片子不属于这位同事");
          const pendingOwner = db
            .prepare(
              "SELECT user_id FROM video_events WHERE json_extract(payload_json,'$.video_id')=? LIMIT 1",
            )
            .get(e.video_id) as { user_id: string } | undefined;
          if (pendingOwner && pendingOwner.user_id !== owner.id)
            throw new ApiError(403, "VIDEO_SCOPE", "片子编号已属于另一位同事");
          if(e.type==='discarded'&&existing&&db.prepare(`SELECT 1 FROM videos v WHERE v.id=? AND v.status='discarded'
            AND (SELECT json_extract(payload_json,'$.data.reason') FROM video_events WHERE video_id=v.id
              AND user_id=v.user_id AND type IN ('discarded','restored') ORDER BY occurred_at DESC,client_event_id DESC LIMIT 1)='editing_withdrawn'`).get(e.video_id)){
            duplicates++;
            continue;
          }
          if (e.type === "submitted" && e.data.accountId)
            account(db, actor, e.data.accountId, owner.id);
          if(e.type==='restored'&&!db.prepare("SELECT 1 FROM videos WHERE id=? AND user_id=? AND line IN ('remix','dedup')").get(e.video_id,owner.id))throw new ApiError(400,'MAKE_RESTORE','这条不是可以恢复的混剪或去重片子');
          if(e.type==='restored'&&db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('scheduled','published','uncertain') LIMIT 1").get(e.video_id))throw new ApiError(409,'MAKE_RESTORE_PUBLISHED','这条已发过或还待核对，没有重复添加');
          if (e.type === "ready" && e.data.line) {
            if (!e.data.makeInfo || !e.data.parentVideoIds) throw new ApiError(400,"MAKE_INFO_REQUIRED","做片记录不完整");
            if ((e.data.line === "dedup") !== (e.data.makeInfo.mode === "dedup")) throw new ApiError(400,"MAKE_LINE_MISMATCH","做片来源和方式没对上");
            for (const parentId of e.data.parentVideoIds) {
              const parent = db.prepare("SELECT user_id FROM videos WHERE id=?").get(parentId) as {user_id:string}|undefined;
              if (!parent || parent.user_id !== owner.id) throw new ApiError(403,"MAKE_PARENT_SCOPE","原片不属于当前登录人");
            }
          }
          if (e.type === "publication_result") {
            const a=account(db, actor, e.data.accountId, owner.id,'publish');
            if (e.data.publishedAt) future(e.data.publishedAt, now());
            if(permissionFlags.trustedReports&&owner.id!==actor.id&&e.data.result==='published'){
              const source=accountOwnerDevice(db,req.auth!,a);
              const item=db.prepare(`SELECT p.*,j.user_id FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id AND j.demo=p.demo
                WHERE p.publication_id=? AND p.video_id=? AND p.demo=? AND j.user_id=?`).get(e.data.publicationId,e.video_id,actor.demo,owner.id) as CaptureItem|undefined;
              if(!source||!item||resolveAccountId(db,item.account_id)!==a.id||!preparedOnDevice(db)(item,source.deviceId,e.occurred_at))
                throw new ApiError(403,'PUBLISH_CONFIRM_SOURCE','这条发布还缺原设备的核对依据');
              audit(db,actor,'publish_device_confirmed',item.publication_id,{accountId:a.id,clientId:source.id},now());
            }
          }
          if (
            e.type === "ready" &&
            e.data.coverId &&
            !db
              .prepare(
                "SELECT 1 FROM media_uploads WHERE id=? AND video_id=? AND kind='cover'",
              )
              .get(e.data.coverId, e.video_id)
          )
            throw new ApiError(400, "COVER_NOT_FOUND", "封面还没有上传");
          affected.set(e.video_id, owner);
        }
        db.prepare(
          "INSERT INTO video_events(id,client_event_id,video_id,user_id,client_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,?,?)",
        ).run(
          randomUUID(),
          e.client_event_id,
          e.video_id &&
            db.prepare("SELECT 1 FROM videos WHERE id=?").get(e.video_id)
            ? e.video_id
            : null,
          owner.id,
          client.id,
          e.type,
          e.occurred_at,
          now(),
          payload,
          owner.demo,
        );
        if (e.video_id)
          invalidateChangedPreview(db, e.video_id, e.type, e.occurred_at);
        if (e.type === "heartbeat") {
          if(e.data.health&&e.occurred_at>=Math.max(now()-14*86400000,healthSample?.at??0))healthSample={id:client.id,at:e.occurred_at,health:e.data.health};
          db.prepare(
            "UPDATE clients SET name=?,version=?,is_editor=?,log_pull=?,last_seen_at=MAX(last_seen_at,?),heartbeat_at=? WHERE id=? AND (heartbeat_at IS NULL OR heartbeat_at<=?)",
          ).run(
            e.data.deviceName || device,
            e.data.clientVersion,
            e.data.isEditor ? 1 : 0,
            e.data.logPull ?? 0,
            e.occurred_at,
            e.occurred_at,
            client.id,
            e.occurred_at,
          );
        }
        accepted++;
      }
      for (const [id, owner] of affected)
        if (!projectVideo(db, id, owner, now())) pending.push(id);
      if (actor.role === "admin" && accepted)
        audit(
          db,
          actor,
          "ingest_events",
          null,
          { accepted, deviceId: device },
          now(),
        );
    })();
    const previewRequests = (
      db
        .prepare(
          `SELECT v.id,u.id AS ownerId,u.group_id AS groupId
           FROM users u CROSS JOIN videos v INDEXED BY videos_scope ON v.user_id=u.id
           WHERE ${permissionFlags.isolateDemo?'v.demo=? AND u.demo=v.demo AND ':''}v.preview_requested_at IS NOT NULL AND v.preview_path IS NULL AND v.status IN ('ready','published')
           ORDER BY u.rowid,v.submitted_at,v.status,v.rowid`,
        )
        .all(...(permissionFlags.isolateDemo?[actor.demo]:[])) as any[]
    )
      .filter(
        (v) =>
          actor.role === "admin" ||
          v.ownerId === actor.id ||
          (actor.role === "leader" && v.groupId === actor.group_id),
      )
      .map((v) => v.id);
    if(healthSample)await diagnostics?.run({type:'health',sample:healthSample}).catch(()=>req.log.warn('设备健康快照暂时未写入'));
    return { accepted, duplicates, pendingVideos: pending, previewRequests };
  });
  app.post(
    "/api/ingest/account-stats",
    { preHandler: tokenOnly, bodyLimit: 6 * 1024 * 1024 },
    async (req) => {
      const actor=req.auth!.user;
      const batchInput=req.body&&typeof req.body==='object'&&Object.hasOwn(req.body,'readBatch')
        ?readStatsBatch.parse(req.body):undefined;
      const input=batchInput??statsBatch.parse(req.body);
      future(input.capturedAt,now());
      const a=account(db,actor,input.accountId,undefined,'stats');
      const result=db.transaction(()=>{
        if(!batchInput){
          requireLegacyRead(db,a.id,input.capturedAt);
          return {...applyStats(db,now,a,req.auth!,input,true),complete:true};
        }
        const batch=stageReadBatch(db,a.id,actor.id,batchInput,batchInput.readBatch,(snapshot,reading)=>{
          const observations=snapshot.items.flatMap(item=>item.rawFlags?[{externalId:item.externalId,rawFlags:item.rawFlags}]:[]);
          const output=applyStats(db,now,a,req.auth!,{...snapshot,observations},false);
          recordRead(db,actor,a,reading);
          return output.matches;
        });
        const ids=new Set(input.items.map(item=>item.externalId));
        return {accepted:batch.duplicate?0:input.items.length,duplicates:batch.duplicate?input.items.length:0,
          matches:batch.published?.filter(match=>ids.has(match.externalId))??[],complete:batch.complete};
      })();
      const wantsShares=videoPreviewEnabled(config,actor.phone)&&(req.query as {share?:string})?.share==='1';
      const {complete,...ack}=result;
      return {...ack,...(wantsShares&&complete?{shareRequests:wantedVideoShares(db,actor,a.id,input.capturedAt,now())}:{})};
    },
  );
  app.post('/api/ingest/account-reads',{preHandler:tokenOnly},async req=>{
    const input=accountReadBatch.parse(req.body),actor=req.auth!.user;let accepted=0,duplicates=0;
    db.transaction(()=>{for(const r of input.items){
      future(r.capturedAt,now());
      const a=account(db,actor,r.accountId,undefined,'stats');
      const id=a.id;
      if(r.batchCount!==undefined){
        if(stageReadReceipt(db,id,actor.id,r))accepted++;else duplicates++;
      }else{
        requireLegacyRead(db,id,r.capturedAt);
        if(recordRead(db,actor,a,r))accepted++;else duplicates++;
      }
    }})();return {accepted,duplicates};
  });
  registerStatsCovers(app,db,config,now,auth,tokenOnly,(actor,id)=>{account(db,actor,id,undefined,'stats');});
  registerVideoPreviews(app,db,config,now,auth,tokenOnly,(actor,id)=>ownedVideo(db,actor,id));
  registerVideoShares(app,db,config,now,tokenOnly);
  app.post('/api/ingest/channel-notifications',{preHandler:tokenOnly},async req=>{
    const input=notificationBatch.parse(req.body),actor=req.auth!.user;future(input.capturedAt,now());const a=account(db,actor,input.accountId);
    // Unlike group read access, collecting another person's notifications is never allowed.
    if(a.demo!==actor.demo||!isAccountUser(db,a.id,actor.id))throw new ApiError(403,'ACCOUNT_SCOPE','通知只能从自己的视频号报上来');
    const hash=createHash('sha256').update(input.raw).digest('hex');const result=db.prepare('INSERT OR IGNORE INTO channel_notifications(id,account_id,user_id,captured_at,raw_text,raw_sha256,demo) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),a.id,actor.id,input.capturedAt,input.raw,hash,a.demo);
    return {accepted:result.changes?1:0,duplicates:result.changes?0:1};
  });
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
          const videoId = (req.query as { videoId?: string }).videoId;
          if (!videoId)
            throw new ApiError(400, "VIDEO_REQUIRED", "请说明是哪条片子");
          const video = ownedVideo(db, req.auth!.user, videoId);
          if (kind === "preview" && !video.preview_requested_at) {
            if (video.preview_path)
              return { url: video.preview_path, alreadyUploaded: true };
            throw new ApiError(
              409,
              "PREVIEW_NOT_REQUESTED",
              "服务器还没有请求这条预览",
            );
          }
          const limit = kind === "cover" ? 300 * 1024 : 5 * 1024 * 1024;
          let part, buffer: Buffer;
          try {
            part = await req.file({
              limits: { fileSize: limit, files: 1, fields: 0 },
            });
            if (!part) throw new ApiError(400, "FILE_REQUIRED", "请选择文件");
            buffer = await part.toBuffer();
          } catch (e: any) {
            if (e.code === "FST_REQ_FILE_TOO_LARGE")
              throw new ApiError(413, "FILE_TOO_LARGE", "文件超过大小限制");
            throw e;
          }
          if (kind === "cover") {
            if (part.mimetype !== "image/jpeg")
              throw new ApiError(400, "JPEG_REQUIRED", "封面只能是 jpg");
            try {
              const image = sharp(buffer, {
                limitInputPixels: 720 * 4096,
                failOn: "error",
              });
              const m = await image.metadata();
              if (m.format !== "jpeg" || !m.width || m.width > 720 || !m.height)
                throw new Error();
              buffer = await image.jpeg({ quality: 85 }).toBuffer();
            } catch {
              throw new ApiError(
                400,
                "BAD_COVER",
                "请上传宽不超过720的有效 jpg 封面",
              );
            }
            if (buffer.length > limit)
              throw new ApiError(413, "FILE_TOO_LARGE", "封面超过300KB");
          } else if (part.mimetype !== "video/mp4" || !validMp4(buffer))
            throw new ApiError(
              400,
              "MP4_REQUIRED",
              "预览只能是有效的 mp4 文件",
            );
          const id = randomUUID(),
            dir = resolve(config.dataDir, "media");
          mkdirSync(dir, { recursive: true });
          const filename = id + (kind === "cover" ? ".jpg" : ".mp4");
          const file = resolve(dir, filename);
          writeFileSync(file, buffer, { flag: "wx" });
          try {
            db.transaction(() => {
              db.prepare(
                "INSERT INTO media_uploads VALUES (?,?,?,?,?,?,?)",
              ).run(
                id,
                videoId,
                kind,
                filename,
                buffer.length,
                now(),
                video.demo,
              );
              db.prepare(
                `UPDATE videos SET ${kind === "cover" ? "cover_path=?" : "preview_path=?,preview_requested_at=NULL"} WHERE id=?`,
              ).run("/api/media/" + id, videoId);
              if (req.auth!.user.role === "admin")
                audit(
                  db,
                  req.auth!.user,
                  "upload_" + kind,
                  videoId,
                  { mediaId: id, bytes: buffer.length },
                  now(),
                );
            })();
          } catch (e) {
            unlinkSync(file);
            throw e;
          }
          return { id, url: "/api/media/" + id, bytes: buffer.length };
        },
      );
  app.get("/api/media/:id", { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const media = db
      .prepare(permissionFlags.isolateDemo?"SELECT m.* FROM media_uploads m JOIN videos v ON v.id=m.video_id AND v.demo=m.demo JOIN users u ON u.id=v.user_id AND u.demo=v.demo WHERE m.id=? AND m.demo=?":"SELECT * FROM media_uploads WHERE id=?")
      .get(id,...(permissionFlags.isolateDemo?[req.auth!.user.demo]:[])) as any;
    const missing=()=>{missingCover(reply);throw new ApiError(404, "NOT_FOUND", "文件没找到");};
    if (!media || !/^[a-f0-9-]{36}\.(jpg|mp4)$/.test(media.path))return missing();
    const actor = req.auth!.user;
    const owner = db
      .prepare("SELECT user_id FROM videos WHERE id=?")
      .get(media.video_id) as any;
    const memberHot =
      actor.role === "member" &&
      actor.id !== owner?.user_id &&
      !!visibleHot(db,actor,now(),media.video_id);
    const teamCover = media.kind === "cover" && isTeamMember(actor, owner?.user_id ? getUser(db, owner.user_id) : undefined);
    const personalCover = !memberHot && !teamCover && actor.id !== owner?.user_id && media.kind === "cover" &&
      canReadPersonalVideoCover(db,actor,media.video_id,"/api/media/"+id,now());
    const talentCover=media.kind==='cover'&&isTalentBoardVideo(db,actor,now(),media.video_id,'/api/media/'+id);
    if (!memberHot && !teamCover && !personalCover && !talentCover) ownedVideo(db, actor, media.video_id);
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