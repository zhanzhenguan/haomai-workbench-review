import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, DAY } from "../../../auth/auth.js";
import { isAccountUser, resolveAccountId } from "../../../auth/account-identity.js";
import { requireNativeAiRequest } from "../../ai/native-ai.js";
import { fileReference, uuid, type FolderRegistrationSkip } from "../../../../shared/workspace/workspace.js";
import { introTalentResolver } from "../../intro/intro-talent.js";
import { assertQihaoRegistration, registerQihaoMade } from "../../qihao/qihao.js";
import { appendWorkspaceEvent, ownAccount, ownVideo, productCatalog, productChoice, recognizeProduct } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerSubmissionRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth, log, workspaceFor } = ctx;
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
}