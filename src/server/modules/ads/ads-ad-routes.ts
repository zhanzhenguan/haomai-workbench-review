import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {registerAdPlans} from './ads-ad-plan-routes.js';
import {adTables} from './ads-ad-tables.js';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError,audit,digest} from '../../auth/auth.js';
import {adAccounts,adHeartbeat,adOverviewQuery,adReaderId,adReaderName,adStatus,adVideoDays,exportKey,adFilmQuery,adSettings} from '../../../shared/ad.js';
import {adDate,adMatches,adOverview,adSourceStatus,adFilmDetail,adSettingsKey} from './ads-ad-data.js';
type Guard=(req:FastifyRequest)=>Promise<void>;

export function registerAd(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,admin:Guard){
  const readers=new WeakMap<FastifyRequest,{id:string;demo:number}>();
  const reader=(req:FastifyRequest)=>readers.get(req)!;
  const adReader:Guard=async req=>{
    const key=/^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(req.headers.authorization||'')?.[1];
    const r=key?db.prepare('SELECT id,demo FROM ad_readers WHERE key_hash=? AND revoked_at IS NULL').get(digest(config,key)) as {id:string;demo:number}|undefined:undefined;
    if(!r||permissionFlags.isolateDemo&&(r.demo===2||config.production&&r.demo!==0))throw new ApiError(401,'AD_READER_KEY','读数员钥匙失效，请联系管理员');readers.set(req,r);
  };
  registerAdPlans(app,db,now,auth,admin,adReader,reader);
  const future=(at:number)=>{if(at>now()+300000)throw new ApiError(400,'FUTURE_TIME','读数时间不能晚于服务器五分钟');};
  const log=db.prepare(`INSERT INTO ${adTables.log}(reader_id,source,kind,day,started_at,finished_at,state,code,message,rows${isolatedSql(",demo")}) VALUES(?,?,?,?,?,?,?,?,?,?${isolatedSql(",?")})`);
  app.post('/api/admin/ad/readers',{preHandler:admin},async req=>{
    const input=adReaderName.parse(req.body),id=randomUUID(),key=randomBytes(32).toString('base64url');
    db.transaction(()=>{db.prepare('INSERT INTO ad_readers(id,name,key_hash,created_at,demo) VALUES(?,?,?,?,?)').run(id,input.name,digest(config,key),now(),req.auth!.user.demo);audit(db,req.auth!.user,'ad_reader_issue',id,{name:input.name},now());})();
    return {id,key};
  });
  app.delete('/api/admin/ad/readers/:id',{preHandler:admin},async req=>{
    const {id}=adReaderId.parse(req.params);db.transaction(()=>{const changed=db.prepare('UPDATE ad_readers SET revoked_at=COALESCE(revoked_at,?) WHERE id=?'+isolatedSql(' AND demo=?')).run(now(),id,...isolatedParams(req.auth!.user.demo)).changes;if(permissionFlags.isolateDemo&&!changed)throw new ApiError(404,'NOT_FOUND','找不到这位读数员');audit(db,req.auth!.user,'ad_reader_revoke',id,{},now());})();return {ok:true};
  });
  app.get('/api/admin/ad/status',{preHandler:admin},async req=>({
    readers:db.prepare('SELECT id,name,created_at,revoked_at,heartbeat_at,version,state,state_at,token_expires_at FROM ad_readers'+isolatedSql(' WHERE demo=?')+' ORDER BY created_at,id').all(...isolatedParams(req.auth!.user.demo)),
    sources:adSourceStatus(db,undefined,req.auth!.user.demo).sources,logs:db.prepare(`SELECT * FROM ${adTables.log}${isolatedSql(" WHERE demo=?")} ORDER BY finished_at DESC,id DESC LIMIT 20`).all(...isolatedParams(req.auth!.user.demo)),
  }));
  app.post('/api/ad/reader/heartbeat',{preHandler:adReader},async req=>{
    const input=adHeartbeat.parse(req.body),at=now();
    db.prepare('UPDATE ad_readers SET heartbeat_at=?,version=?,state=?,state_at=?,token_expires_at=CASE WHEN ? THEN ? ELSE token_expires_at END WHERE id=?')
      .run(at,input.version,input.state,at,input.tokenExpiresAt===undefined?0:1,input.tokenExpiresAt??null,reader(req).id);return {ok:true};
  });
  app.post('/api/ad/reader/video-days',{preHandler:adReader,bodyLimit:2*1024*1024},async req=>{
    const input=adVideoDays.parse(req.body);future(input.readAt);
    const keys=input.rows.map(r=>exportKey(r.exportId)||'invalid:'+createHash('sha256').update(r.exportId).digest('hex'));
    const matches=adMatches(db,keys,now(),permissionFlags.isolateDemo?reader(req).demo:0),columns=['source','export_key','day','export_id','nickname','finder_username','product_id','product_name','published_at','plan_num','quota_fen','cost_fen','amount_fen','orders','net_amount_fen','net_orders','read_at'];
    const insertColumns=permissionFlags.isolateDemo?[...columns,'demo']:columns;
    const upsert=db.prepare(`INSERT INTO ${adTables.days}(`+insertColumns.join(',')+') VALUES('+insertColumns.map(()=>'?').join(',')+') ON CONFLICT('+isolatedSql('demo,')+'source,export_key,day) DO UPDATE SET '+columns.slice(3).map(c=>c+'=excluded.'+c).join(',')+` WHERE excluded.read_at>${adTables.days}.read_at`);
    const snap=db.prepare(`INSERT INTO ${adTables.snapshots}(source,export_key,day,read_at,cost_fen,amount_fen,orders${isolatedSql(",demo")}) VALUES(?,?,?,?,?,?,?${isolatedSql(",?")}) ON CONFLICT DO NOTHING`);
    let accepted=0,duplicates=0,matched=0;
    db.transaction(()=>{
      input.rows.forEach((r,i)=>{
        const key=keys[i];if(matches.has(key))matched++;
        const changed=upsert.run(input.source,key,input.day,r.exportId,r.nickname,r.finderUsername,r.productId,r.productName,r.publishedAt,r.planNum,r.quotaFen,r.costFen,r.amountFen,r.orders,r.netAmountFen,r.netOrders,input.readAt,...isolatedParams(reader(req).demo)).changes;
        if(changed)accepted++;else duplicates++;
        // A delayed report still provides a useful historical point; the day row stays newest.
        if(input.day===adDate(now()))snap.run(input.source,key,input.day,input.readAt,r.costFen,r.amountFen,r.orders,...isolatedParams(reader(req).demo));
      });
      log.run(reader(req).id,input.source,input.kind,input.day,input.readAt,input.readAt,input.complete?'ok':'abnormal',input.complete?'INGEST_COMPLETE':'INCOMPLETE',input.complete?'视频读数已收全':'视频读数未读全',input.rows.length,...isolatedParams(reader(req).demo));
    })();return {accepted,duplicates,matched,unmatched:input.rows.length-matched};
  });
  app.post('/api/ad/reader/accounts',{preHandler:adReader},async req=>{
    const input=adAccounts.parse(req.body);future(input.readAt);let accepted=0;
    const upsert=db.prepare(`INSERT INTO ${adTables.accounts}(source,finder_username,nickname,cash_fen,online,auth_at,expires_at,department,read_at${isolatedSql(",demo")}) VALUES(?,?,?,?,?,?,?,?,?${isolatedSql(",?")})
      ON CONFLICT(${isolatedSql("demo,")}source,finder_username) DO UPDATE SET nickname=excluded.nickname,cash_fen=excluded.cash_fen,online=excluded.online,auth_at=excluded.auth_at,expires_at=excluded.expires_at,department=excluded.department,read_at=excluded.read_at WHERE excluded.read_at>${adTables.accounts}.read_at`);
    db.transaction(()=>{for(const r of input.rows)accepted+=upsert.run(input.source,r.finderUsername,r.nickname,r.cashFen,r.online,r.authAt,r.expiresAt,r.department,input.readAt,...isolatedParams(reader(req).demo)).changes;
      log.run(reader(req).id,input.source,'accounts',null,input.readAt,input.readAt,'ok','INGEST_COMPLETE','投放号读数已收全',input.rows.length,...isolatedParams(reader(req).demo));
    })();return {accepted,duplicates:input.rows.length-accepted};
  });
  app.post('/api/ad/reader/status',{preHandler:adReader},async req=>{
    const input=adStatus.parse(req.body);future(input.finishedAt);
    db.transaction(()=>{log.run(reader(req).id,input.source,input.kind??null,input.day??null,input.startedAt,input.finishedAt,input.state,input.code===undefined?null:String(input.code),input.message||'',input.rows??0,...isolatedParams(reader(req).demo));
      db.prepare('UPDATE ad_readers SET state=?,state_at=? WHERE id=? AND (state_at IS NULL OR state_at<=?)').run(input.state,input.finishedAt,reader(req).id,input.finishedAt);
    })();return {ok:true};
  });
  app.get('/api/ad/overview',{preHandler:auth},async req=>{const input=adOverviewQuery.parse(req.query);return adOverview(db,req.auth!.user,now(),input.period,input.groupId);});
  app.get('/api/ad/film',{preHandler:auth},async req=>{const {key}=adFilmQuery.parse(req.query);return adFilmDetail(db,req.auth!.user,now(),key);});
  app.put('/api/admin/ad/settings',{preHandler:admin},async req=>{
    const value=adSettings.parse(req.body);if(req.auth!.user.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员可以改回本线');
    db.transaction(()=>{db.prepare('INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at').run(adSettingsKey(req.auth!.user.demo),JSON.stringify(value),now());audit(db,req.auth!.user,'ad_settings','ad_break_even_roi',value,now());})();return value;
  });
}
