import {permissionFlags} from '../../auth/permission-flags.js';
import {randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError,audit,digest} from '../../auth/auth.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
export function registerQueueReaders(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,admin:Guard) {
  type Reader={id:string;demo:number;created_by:string;groupIds:string[]};
  const readers=new WeakMap<FastifyRequest,Reader>();
  const guard:Guard=async req=>{
    const key=/^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(req.headers.authorization||'')?.[1];
    const reader=key?db.prepare('SELECT id,demo,created_by,group_ids FROM editing_queue_readers WHERE key_hash=? AND revoked_at IS NULL').get(digest(config,key)) as {id:string;demo:number;created_by:string;group_ids:string}|undefined:undefined;
    if(!reader||permissionFlags.isolateDemo&&config.production&&reader.demo)throw new ApiError(401,'QUEUE_READER_KEY','队列对账员钥匙失效，请联系管理员');
    readers.set(req,{...reader,groupIds:JSON.parse(reader.group_ids)});
  };
  app.post('/api/admin/editing-queue/readers',{preHandler:admin},async(req,reply)=>{
    const input=z.object({name:z.string().trim().min(1).max(80),
      groupIds:z.array(z.string().trim().min(1).max(200)).min(1).max(100).optional()}).strict().parse(req.body);
    const id=randomUUID(),key=randomBytes(32).toString('base64url'),actor=req.auth!.user;
    db.transaction(()=>{
      const groupDemo=permissionFlags.isolateDemo?actor.demo:0;
      const groupIds=[...new Set(input.groupIds??[groupDemo?'demo-g1':'g1'])];
      const scope=JSON.stringify(groupIds);
      const count=db.prepare('SELECT count(*) FROM groups WHERE demo=? AND id IN (SELECT value FROM json_each(?))').pluck().get(groupDemo,scope);
      if(count!==groupIds.length)throw new ApiError(400,'QUEUE_READER_SCOPE','对账范围里有找不到的组');
      db.prepare('INSERT INTO editing_queue_readers(id,name,key_hash,created_by,demo,created_at,group_ids) VALUES(?,?,?,?,?,?,?)').run(id,input.name,digest(config,key),actor.id,actor.demo,now(),scope);
      audit(db,actor,'editing_queue_reader_issue',id,{name:input.name,groupIds},now());
    })();
    reply.header('cache-control','no-store');return {id,key};
  });
  app.get('/api/admin/editing-queue/readers',{preHandler:admin},async req=>({readers:db.prepare('SELECT id,name,created_at,revoked_at,reported_at,group_ids FROM editing_queue_readers WHERE demo=? ORDER BY created_at,id').all(req.auth!.user.demo).map(({group_ids,...row}:any)=>({...row,groupIds:JSON.parse(group_ids)}))}));
  app.delete('/api/admin/editing-queue/readers/:id',{preHandler:admin},async req=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params),actor=req.auth!.user;
    db.transaction(()=>{
      const changed=db.prepare('UPDATE editing_queue_readers SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND demo=?').run(now(),id,actor.demo).changes;
      if(permissionFlags.isolateDemo&&!changed)
        throw new ApiError(404,'NOT_FOUND','找不到这位队列对账员');
      audit(db,actor,'editing_queue_reader_revoke',id,{},now());
    })();return {ok:true};
  });
  return {guard,reader:(req:FastifyRequest)=>readers.get(req)!};
}
