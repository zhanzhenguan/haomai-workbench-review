import { z } from "zod";
import { ApiError } from "../../../auth/auth.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { editableRepeat, ownedRepeat, repeatCreation, repeatPublishLock, updateRepeatMetadata } from "../../publish/publish-repeats.js";
import { activePendingJobs, originalMetadataLockSql, ownVideo } from "../domain.js";
import { workspaceQihaoSlotRef } from "../workspace-revisions.js";
import type { WorkspaceContext } from "./context.js";

export function registerRepeatRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth } = ctx;
  app.get('/api/workspace/publish-repeats/sources',{preHandler:auth},async req=>{
    const user=req.auth!.user,{name}=z.object({name:z.string().trim().max(255).default('')}).strict().parse(req.query);
    const items=db.prepare(`
      SELECT v.id,s.filename file,
        CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.folderName') END folderName,
        MAX(p.published_at) publishedAt
      FROM videos v JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id
      JOIN publications p ON p.video_id=v.id AND p.result='published' AND p.published_at<=?
      WHERE v.user_id=? AND v.status IN ('ready','published') AND v.merged_into_video_id IS NULL
        AND ${workspaceQihaoSlotRef} IS NULL AND s.file_key NOT LIKE 'repost:%'
        AND (?='' OR instr(lower(s.filename),lower(?))>0)
      GROUP BY v.id ORDER BY publishedAt DESC,v.id LIMIT 12
    `).all(now(),user.id,name,name);
    return {items};
  });
  app.post('/api/workspace/publish-repeats',{preHandler:auth},async req=>{
    const user=req.auth!.user,{rows}=repeatCreation.parse(req.body);
    const insert=db.prepare('INSERT INTO workspace_publish_repeats(id,video_id,user_id,metadata_json) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING');
    const sourceFor=db.prepare(`SELECT ${workspaceQihaoSlotRef} slot,s.product_confirmed,
      CASE WHEN json_valid(s.source_json) THEN s.source_json END source_json
      FROM videos v LEFT JOIN source_files s ON s.video_id=v.id WHERE v.id=?`);
    const skipped:{id:string;publishLock:string}[]=[];
    db.transaction(()=>{
      for(const {id,videoId,metadata,pasteFrom} of rows){
        const v=ownVideo(db,user,videoId);
        if(pasteFrom){
          const from=pasteFrom===videoId?undefined:ownedRepeat(db,user,pasteFrom);
          if(from&&from.video_id!==videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','粘表时原片已经变了');
          const lock=from?repeatPublishLock(from):v.status==='published'?'published':db.prepare(originalMetadataLockSql('?')).pluck().get(videoId);
          if(lock){skipped.push({id,publishLock:String(lock)});continue;}
        }
        const source=sourceFor.get(videoId) as {slot:string|null;product_confirmed:number|null;source_json:string|null};
        if(!['ready','published'].includes(v.status)||v.merged_into_video_id||source.slot)
          throw new ApiError(409,'STATE_CHANGED','这条片子现在不能再加发布安排');
        const info=source.source_json?JSON.parse(source.source_json):{};
        const initial={product:source.product_confirmed===0?'':v.product,
          traffic:info.traffic===true,publishDescription:typeof info.publishDescription==='string'
            ?info.publishDescription:info.traffic===true?'':v.copy.slice(0,2000),
          ...metadata};
        if(!insert.run(id,videoId,user.id,JSON.stringify(initial)).changes){
          const repeat=editableRepeat(db,user,id);
          if(repeat.video_id!==videoId)throw new ApiError(409,'PUBLISH_ROW_CONFLICT','这条发布安排对应另一条片子');
        }
      }
    }).immediate();
    return {ok:true,...(skipped.length?{skipped}:{})};
  });
  app.patch('/api/workspace/publish-repeats/:id',{preHandler:auth},async req=>
    updateRepeatMetadata(db,req.auth!.user,uuid.parse((req.params as any).id),req.body));
  app.delete('/api/workspace/publish-repeats/:id',{preHandler:auth},async req=>{
    const user=req.auth!.user,id=uuid.parse((req.params as any).id);
    const {confirmInterrupted}=z.object({confirmInterrupted:z.literal(true).optional()}).strict().parse(req.body??{});
    db.transaction(()=>{
      const row=ownedRepeat(db,user,id,true);
      if(row.removed)return;
      const lock=repeatPublishLock(row);
      if(lock){
        const interrupted=lock==='uncertain'||(lock==='pending'&&!activePendingJobs(db,user.id,now()).has(row.job_id!));
        if(!interrupted||!confirmInterrupted)throw new ApiError(409,'PUBLISH_ROW_LOCKED',
          interrupted?'这条可能已经发出去了，请先确认从发布单拿掉':'这条发布安排已锁定，无法拿掉');
      }
      db.prepare('UPDATE workspace_publish_repeats SET removed=1 WHERE id=?').run(id);
    }).immediate();
    return {ok:true};
  });
}