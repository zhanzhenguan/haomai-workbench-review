import {z} from 'zod';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {ApiError, audit, getUser} from '../../auth/auth.js';
import {assertScope} from '../../auth/access.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {registerQueueReaders} from './review-queue-readers-routes.js';
import {editingSnapshotInput,makingQueueItems,saveEditingQueueItems,ungroupedReaderGroup,QUEUE_MAX_AGE} from '../editing/editing-queue-snapshot.js';
import {registerTalentStyles} from './review-talent-style-routes.js';
import {registerEditingDist} from '../editing/editing-dist-routes.js';
import {registerWorkflowReviews} from './review-workflow-review-routes.js';
import {backlogContext} from './review-backlog.js';

export function registerBacklog(app: FastifyInstance, db: LedgerDatabase, now: ()=>number,
  auth: (req: FastifyRequest)=>Promise<void>, admin: (req: FastifyRequest)=>Promise<void>, config?:Config) {
  app.get('/api/admin/editing-queue/making',{preHandler:admin},async req=>({observedAt:now(),items:makingQueueItems(db,req.auth!.user.demo)}));
  const saveSnapshot=(req:FastifyRequest,demo:number,actor:NonNullable<ReturnType<typeof getUser>>,readerId?:string,groupIds?:string[])=>{
    const input=editingSnapshotInput.parse(req.body);
    const at=now();
    if(input.observedAt>at || input.observedAt<at-QUEUE_MAX_AGE)throw new ApiError(400,'STALE_QUEUE','对账已超过两小时，请重新读取队列');
    return db.transaction(()=>{
      const inventory=makingQueueItems(db,demo,groupIds);
      const {saved,skipped}=saveEditingQueueItems(db,inventory,input,at,groupIds!==undefined);
      if(readerId)db.prepare('UPDATE editing_queue_readers SET reported_at=? WHERE id=?').run(at,readerId);
      audit(db,actor,'editing_queue_snapshot',readerId??null,{observedAt:input.observedAt,saved,skipped},at);
      return {saved,skipped};
    }).immediate();
  };
  app.post('/api/admin/editing-queue/snapshot',{preHandler:admin},async req=>saveSnapshot(req,req.auth!.user.demo,req.auth!.user));
  if(config){
    const {guard,reader}=registerQueueReaders(app,db,config,now,admin);
    registerTalentStyles(app,db,config,now,auth,guard,reader);
    registerEditingDist(app,db,config,now,auth,guard,reader);
    registerWorkflowReviews(app,db,config,now,auth,guard,reader);
    app.get('/api/editing-queue/making',{preHandler:guard},async(req,reply)=>{
      const r=reader(req);
      const fallbackGroup=ungroupedReaderGroup(db,r.demo);
      const items=makingQueueItems(db,r.demo,r.groupIds,fallbackGroup);
      // The reader's --group filter uses the group responsible for scanning this task.
      for(const item of items)item.groupId??=fallbackGroup;
      reply.header('cache-control','no-store');return {observedAt:now(),items};
    });
    app.post('/api/editing-queue/snapshot',{preHandler:guard},async req=>{
      const r=reader(req);return saveSnapshot(req,r.demo,getUser(db,r.created_by)!,r.id,r.groupIds);
    });
  }
  app.post('/api/videos/:id/restore-publishing',{preHandler:auth},async req=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params),actor=req.auth!.user;
    return db.transaction(()=>{
      const video=db.prepare('SELECT * FROM videos WHERE id=? AND merged_into_video_id IS NULL').get(id) as any;
      if(!video || video.demo!==actor.demo)throw new ApiError(404,'VIDEO_NOT_FOUND','找不到这条片子');
      assertScope(actor,getUser(db,video.user_id));
      if(!backlogContext(db,now(),[id],[]).expired(video))throw new ApiError(409,'VIDEO_NOT_EXPIRED','这条片子没有过期');
      db.prepare('INSERT INTO video_publish_restores(video_id,restored_at,actor_id) VALUES(?,?,?) ON CONFLICT(video_id) DO UPDATE SET restored_at=excluded.restored_at,actor_id=excluded.actor_id').run(id,now(),actor.id);
      audit(db,actor,'restore_publishing',id,{restoredAt:now()},now());
      return {ok:true};
    })();
  });
}