import { z } from "zod";
import { ApiError } from "../../../auth/auth.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { publishDraftPatch, type PublishDraft } from "../../../../shared/publish/publish-draft.js";
import { requireSelectableIntro } from "../../intro/intros.js";
import { ownedRepeat, repeatPublishLock } from "../../publish/publish-repeats.js";
import { originalMetadataLockSql, ownVideo } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerDraftRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth } = ctx;
  app.patch('/api/workspace/publish-drafts',{preHandler:auth},async req=>{
    const user=req.auth!.user;
    const {rows,paste}=z.object({paste:z.literal(true).optional(),rows:z.array(z.object({
      videoId:uuid,repeat:z.literal(true).optional(),changes:publishDraftPatch.nullable(),
    }).strict()).min(1).max(200)}).strict().parse(req.body);
    const clear=db.prepare('DELETE FROM workspace_publish_drafts WHERE video_id=? AND user_id=?');
    const read=db.prepare('SELECT draft_json FROM workspace_publish_drafts WHERE video_id=? AND user_id=?').pluck();
    const write=db.prepare(`INSERT INTO workspace_publish_drafts(video_id,user_id,draft_json) VALUES(?,?,?)
      ON CONFLICT(video_id) DO UPDATE SET draft_json=excluded.draft_json
      WHERE user_id=excluded.user_id AND draft_json<>excluded.draft_json`);
    const scheduled=db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND repeat_id IS NULL AND result IN ('scheduled','published') LIMIT 1");
    const pasteLock=db.prepare(originalMetadataLockSql('?')).pluck();
    const skipped:{id:string;publishLock:string;draft:PublishDraft}[]=[];
    const writeRepeat=db.prepare('UPDATE workspace_publish_repeats SET draft_json=? WHERE id=?');
    db.transaction(()=>{
      for(const {videoId,repeat,changes} of rows){
        const row=repeat?ownedRepeat(db,user,videoId,true):undefined;
        if(row?.removed)continue;
        if(paste&&changes){
          const lock=row?repeatPublishLock(row):pasteLock.get(videoId);
          if(lock){
            if(!row)ownVideo(db,user,videoId);
            const draft=JSON.parse(row?.draft_json??(read.get(videoId,user.id) as string|undefined)??'{}');
            skipped.push({id:videoId,publishLock:String(lock),draft});continue;
          }
        }
        if(row&&repeatPublishLock(row))continue;
        if(!changes){if(row)writeRepeat.run('{}',row.id);else clear.run(videoId,user.id);continue;}
        const video=ownVideo(db,user,row?.video_id??videoId);
        // Late saves cannot recreate a draft after a successful publication.
        if(!row&&(video.status!=='ready'||video.merged_into_video_id||scheduled.get(videoId)))continue;
        if(changes.intro?.id)requireSelectableIntro(db,user.demo,changes.intro.id,video.id,
          (row&&JSON.parse(row.metadata_json).accountId)??video.account_id);
        const draft=JSON.parse(row?.draft_json??(read.get(videoId,user.id) as string|undefined)??'{}') as Record<string,unknown>;
        for(const [field,value] of Object.entries(changes)){
          if(value===null)delete draft[field];
          else draft[field]=value;
        }
        if(row)writeRepeat.run(JSON.stringify(draft),row.id);
        else if(Object.keys(draft).length)write.run(videoId,user.id,JSON.stringify(draft));
        else clear.run(videoId,user.id);
      }
    }).immediate();
    return {ok:true,...(skipped.length?{skipped}:{})};
  });
}