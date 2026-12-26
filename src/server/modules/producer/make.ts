import {resolveAccountId} from '../../auth/account-identity.js';
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { LedgerDatabase } from "../../db.js";
import { makePrefs } from "../../../shared/editing/make.js";
import { ApiError } from "../../auth/auth.js";
import {createHash} from 'node:crypto';
import {remixRequest} from '../../../shared/publish/remix.js';
import type {RelayClient} from '../ai/ai-client.js';
import {RelayEditorialProvider} from '../ai/relay-editorial.js';
import {requireAiBridge,runNativeAiAction} from '../ai/native-ai.js';
import {planRemix} from '../../remix/plan.js';
import {buildSpliceCatalog} from '../../remix/spliceCatalog.js';
import {makeRetention} from '../../../shared/editing/make-policy.js';
import {z} from 'zod';
import {audit} from '../../auth/auth.js';

export function registerMake(app: FastifyInstance, db: LedgerDatabase, now: () => number,
  auth: (request: FastifyRequest) => Promise<void>, ai: RelayClient) {
  const pending = new Map<string, Promise<unknown>>();
  const retention=()=>{const row=db.prepare("SELECT value_json FROM settings WHERE key='make-retention'").get() as {value_json:string}|undefined;return makeRetention.parse(row?JSON.parse(row.value_json):{});};
  const admin=async(request:FastifyRequest)=>{await auth(request);if(request.auth!.user.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员能看');};
  app.get('/api/workspace/make-policy',{preHandler:auth},async request=>{
    const {deleting}=z.object({deleting:z.string().uuid().optional()}).parse(request.query);
    const {user,session}=request.auth!;
    const prepared=db.prepare(`SELECT a.changes_json FROM publish_items p JOIN audit_logs a
      ON a.target_id=p.publication_id AND a.action='publish_prepared'
      WHERE p.video_id=? AND p.result='pending' LIMIT 1`);
    const videos="SELECT id,published_at,status FROM videos WHERE user_id=? AND line IN ('remix','dedup')";
    const rows=(deleting?db.prepare(videos+' AND id=?').all(user.id,deleting):db.prepare(videos).all(user.id)) as any[];
    const records=rows.map(row=>{
      const proof=prepared.get(row.id) as {changes_json:string}|undefined;
      if(deleting&&proof){
        const sameDevice=JSON.parse(proof.changes_json).deviceId===session.device_id;
        throw new ApiError(409,'MAKE_PUBLISHING',sameDevice?'这条正在发布，发完再删':'这条另一台电脑正在发，发完再删');
      }
      return {videoId:row.id,publishedAt:row.published_at,discarded:row.status==='discarded',
        protected:!!proof||!!db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('scheduled','uncertain') LIMIT 1").get(row.id),
        inPublishList:!!db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result='pending' LIMIT 1").get(row.id)};
    });
    return {retention:retention(),records};
  });
  app.get('/api/admin/make-settings',{preHandler:admin},async()=>retention());
  app.put('/api/admin/make-settings',{preHandler:admin},async request=>{const value=makeRetention.parse(request.body);const old=retention();db.transaction(()=>{db.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES('make-retention',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(JSON.stringify(value),now());audit(db,request.auth!.user,'make_settings',null,{before:old,after:value},now());})();return value;});
  app.get('/api/admin/channel-notifications',{preHandler:admin},async request=>{
    const input=z.object({accountId:z.string().uuid().optional(),cursor:z.string().max(500).optional()}).strict().parse(request.query);const requestedAccountId=input.accountId;if(input.accountId)input.accountId=resolveAccountId(db,input.accountId);let cursor:{at:number;id:string}|undefined;
    if(input.cursor)try{cursor=z.object({at:z.number().int().nonnegative(),id:z.string().uuid()}).strict().parse(JSON.parse(Buffer.from(input.cursor,'base64url').toString('utf8')));}catch{throw new ApiError(400,'CURSOR','这个位置失效了，重新读取');}
    const rows=db.prepare(`SELECT n.*,a.name account,u.name person FROM channel_notifications n JOIN accounts a ON a.id=n.account_id JOIN users u ON u.id=n.user_id WHERE (? IS NULL OR n.account_id=?) AND (? IS NULL OR n.captured_at<? OR (n.captured_at=? AND n.id<?)) ORDER BY n.captured_at DESC,n.id DESC LIMIT 51`).all(input.accountId||null,input.accountId||null,cursor?.at??null,cursor?.at??null,cursor?.at??null,cursor?.id??null) as any[];
    const items=rows.slice(0,50).map(row=>({id:row.id,accountId:requestedAccountId||row.account_id,account:row.account,person:row.person,capturedAt:row.captured_at,raw:row.raw_text})),last=items.at(-1);
    return {items,nextCursor:rows.length>50&&last?Buffer.from(JSON.stringify({at:last.capturedAt,id:last.id})).toString('base64url'):null,accounts:db.prepare('SELECT id,name FROM accounts ORDER BY name,id').all()};
  });
  // One click can contain segmentation, repair, plan and audit round trips.
  app.post('/api/workspace/remix/plan', {preHandler:auth, config:{rateLimit:{max:90,timeWindow:'1 minute'}}}, async (request,reply) => {
    const actor=requireAiBridge(request), body=z.object({action:z.literal('modelResult'),jobId:z.uuid(),raw:z.unknown().optional(),error:z.object({code:z.string().max(80)}).strict().optional()}).passthrough().safeParse(request.body);
    const result=body.success?body.data:undefined;
    const {action:_action,jobId:_jobId,raw:_raw,error:_error,...original}=request.body as Record<string,unknown>;
    const input = remixRequest.parse(result?original:request.body), userId = actor.userId;
    const payloadHash = createHash('sha256').update(JSON.stringify(input)).digest('hex'), key = userId+'\0'+input.requestId;
    const existing = db.prepare('SELECT * FROM remix_plan_requests WHERE user_id=? AND request_id=?').get(userId,input.requestId) as any;
    if (existing) {
      if(existing.payload_hash!==payloadHash)throw new ApiError(409,'MAKE_PLAN_CONFLICT','同一个排句编号不能换内容，重新点一次');
      if(existing.status==='done'){
        if(result)ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'remix-plan',subjectId:input.requestId});
        return JSON.parse(existing.result_json);
      }
      if(existing.status==='failed')throw new ApiError(503,existing.error_code||'MAKE_PLAN_INTERRUPTED',existing.error_message||'这次没排出来，再点一次');
      if(pending.has(key))return pending.get(key);
      if(!result)throw new ApiError(409,'MAKE_PLAN_INTERRUPTED','这次排句还没完成，请重新点一次');
    }
    if(!existing&&result)throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到，请重新点一次');
    if(!ai.settings.ready())throw new ApiError(503,'MAKE_NOT_ENABLED','混剪排句还没开通，找管理员');
    try{buildSpliceCatalog(input.a,'a');buildSpliceCatalog(input.b,'b');}catch{throw new ApiError(400,'MAKE_TRANSCRIPT','这两条听写没对上，重新放一条试试');}
    if(!existing)db.prepare("INSERT INTO remix_plan_requests(user_id,request_id,payload_hash,status,created_at) VALUES(?,?,?,'pending',?)").run(userId,input.requestId,payloadHash,now());
    const controller = new AbortController(), timeout = setTimeout(()=>controller.abort(),10*60*1000);
    const closed = ()=>{if(!reply.raw.writableEnded)controller.abort();};reply.raw.once('close',closed);
    const work = (async()=>{
      try {
        const value=await runNativeAiAction(ai.jobs,actor,{kind:'remix-plan',subjectId:input.requestId,contextHash:payloadHash,input,resultPath:'/workspace/remix/plan',result},operation=>
          planRemix(new RelayEditorialProvider(ai.forOperation(operation),userId,{source:'',facts:[]}),input,controller.signal));
        if(!('needModel' in value))db.prepare("UPDATE remix_plan_requests SET status='done',result_json=?,completed_at=? WHERE user_id=? AND request_id=?").run(JSON.stringify(value),now(),userId,input.requestId);
        return value;
      } catch(error) {
        const message = error instanceof ApiError?error.message:error instanceof Error && /意群不足|缺少可安全替换/.test(error.message) ? '两条能换的地方太少，拼不出来，换一条 B 试试' : '这次没排出来，再点一次';
        const code=error instanceof ApiError?error.code:'MAKE_PLAN';
        db.prepare("UPDATE remix_plan_requests SET status='failed',error_code=?,error_message=?,completed_at=? WHERE user_id=? AND request_id=?").run(code,message,now(),userId,input.requestId);
        throw error instanceof ApiError?error:new ApiError(503,code,message);
      } finally {clearTimeout(timeout);reply.raw.removeListener('close',closed);pending.delete(key);}
    })();pending.set(key,work);return work;
  });
  const readPrefs = (userId: string) => {
    const row = db.prepare("SELECT prefs_json FROM make_preferences WHERE user_id=?").get(userId) as {prefs_json: string} | undefined;
    return makePrefs.parse(row ? JSON.parse(row.prefs_json) : {});
  };
  app.get("/api/workspace/make-prefs", {preHandler: auth}, async request => readPrefs(request.auth!.user.id));
  app.put("/api/workspace/make-prefs", {preHandler: auth}, async request => {
    const userId = request.auth!.user.id;
    const value = makePrefs.parse(request.body);
    if (!Object.hasOwn(request.body as object, "dedupPack")) value.dedupPack = readPrefs(userId).dedupPack;
    db.prepare("INSERT INTO make_preferences(user_id,prefs_json,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET prefs_json=excluded.prefs_json,updated_at=excluded.updated_at")
      .run(userId, JSON.stringify(value), now());
    return value;
  });
}
