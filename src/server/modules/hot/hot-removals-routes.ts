import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import {ApiError,audit} from '../../auth/auth.js';
import {hotRanking,groupHotRanking} from './hot-ranking.js';

export function registerHotRemovals(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(r:FastifyRequest)=>Promise<void>){
  const scope=(req:FastifyRequest)=>{
    const kind=z.enum(['mine','company']).parse((req.query as any).scope??'mine'),u=req.auth!.user;
    if(kind==='company'&&u.role!=='admin'||kind==='mine'&&u.role!=='member')throw new ApiError(403,'HOT_REMOVE_SCOPE','组员只能整理自己的列表，公司爆款由管理员整理');
    return {kind,viewer:kind==='company'?'':u.id};
  };
  app.get('/api/workspace/hot-removed',{preHandler:auth},async req=>{
    const s=scope(req),u=req.auth!.user;
    return {items:db.prepare(`SELECT h.video_id id,v.product,v.copy,h.removed_at removedAt FROM hot_list_removals h JOIN videos v ON v.id=h.video_id WHERE h.scope=? AND h.viewer_id=? AND v.demo=? ORDER BY h.removed_at DESC`).all(s.kind,s.viewer,u.demo)};
  });
  app.delete('/api/workspace/hot/:id',{preHandler:auth},async req=>{
    const s=scope(req),u=req.auth!.user,id=z.string().uuid().parse((req.params as any).id);
    if(!db.prepare('SELECT 1 FROM videos WHERE id=? AND demo=?').get(id,u.demo))throw new ApiError(404,'NOT_FOUND','爆款列表里没有这条片子');
    if(!db.prepare('SELECT 1 FROM hot_list_removals WHERE video_id=? AND scope=? AND viewer_id=?').get(id,s.kind,s.viewer)){
      const visible=s.kind==='company'?hotRanking(db,now()):[...groupHotRanking(db,u,now()),...hotRanking(db,now(),undefined,undefined,u.id)];
      if(!visible.some(v=>v.id===id))throw new ApiError(404,'NOT_FOUND','爆款列表里没有这条片子');
      db.prepare('INSERT INTO hot_list_removals VALUES(?,?,?,?,?)').run(id,s.kind,s.viewer,u.id,now());
      audit(db,u,'hot_remove',id,{scope:s.kind},now());
    }
    return {removed:true};
  });
  app.post('/api/workspace/hot/:id/restore',{preHandler:auth},async req=>{
    const s=scope(req),id=z.string().uuid().parse((req.params as any).id);
    if(!db.prepare('SELECT 1 FROM videos WHERE id=? AND demo=?').get(id,req.auth!.user.demo))throw new ApiError(404,'NOT_FOUND','这条片子不在当前账号的列表里');
    db.prepare('DELETE FROM hot_list_removals WHERE video_id=? AND scope=? AND viewer_id=?').run(id,s.kind,s.viewer);
    audit(db,req.auth!.user,'hot_restore',id,{scope:s.kind},now());return {restored:true};
  });
}
