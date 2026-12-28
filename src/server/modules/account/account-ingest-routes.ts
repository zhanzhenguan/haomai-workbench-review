import {permissionFlags} from '../../auth/permission-flags.js';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {accountSalesBatch,accountAvatarInput} from '../../../shared/core/account-ingest.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError,DAY,audit} from '../../auth/auth.js';
import {requireSalesSource,requireStatsAccount} from '../publish/publish-service.js';
import {resolveAccountId,recordAccountFinder} from '../../auth/account-identity.js';
import {adDate} from '../ads/ads-ad-data.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {assertManageAccount} from '../library/library-manage.js';
type Guard=(req:FastifyRequest)=>Promise<void>;
const future=(at:number,now:number)=>{if(at>now+300000)throw new ApiError(400,'FUTURE_TIME','报数时间不能超过服务器五分钟');};
export function registerAccountIngest(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,tokenOnly:Guard){
 app.post('/api/ingest/account-sales',{preHandler:tokenOnly},async req=>{
  const input=accountSalesBatch.parse(req.body),actor=req.auth!.user,at=now();let accepted=0,duplicates=0;
  db.transaction(()=>{for(const item of input.items){
   future(item.capturedAt,at);
   const date=Date.parse(item.day+'T00:00:00+08:00');
   if(!Number.isFinite(date)||adDate(date)!==item.day||date>beijingDay(at)||date<beijingDay(at)-31*DAY)
    throw new ApiError(400,'SALES_DAY','成交日期要在今天到 31 天前之间');
   const {account:a,source}=permissionFlags.trustedReports
    ?requireSalesSource(db,req.auth!,item.accountId)
    :{account:requireStatsAccount(db,actor,resolveAccountId(db,item.accountId)),source:null};
   const id=a.id;
   if(item.finderId)recordAccountFinder(db,actor,id,item.finderId,item.capturedAt);
   const result=db.prepare(`INSERT INTO account_sales(account_id,day,final,captured_at,amount_fen,orders,buyers,refund_fen,demo)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET final=excluded.final,captured_at=excluded.captured_at,
    amount_fen=excluded.amount_fen,orders=excluded.orders,buyers=excluded.buyers,refund_fen=excluded.refund_fen
    WHERE (excluded.final>account_sales.final OR excluded.final=account_sales.final AND excluded.captured_at>account_sales.captured_at)`)
    .run(id,item.day,Number(item.final),item.capturedAt,item.amountFen,item.orders,item.buyers,item.refundFen,a.demo);
   if(result.changes){
    accepted++;
    if(source)audit(db,actor,'account_sales_ingested',id,{source:'account_owner_device',clientId:source.id,day:item.day,final:item.final,capturedAt:item.capturedAt},at);
   }else duplicates++;
  }})();return {accepted,duplicates};
 });
 app.post('/api/ingest/account-avatar',{preHandler:tokenOnly,bodyLimit:370000},async req=>{
  const input=accountAvatarInput.parse(req.body),id=resolveAccountId(db,input.accountId),actor=req.auth!.user;
  requireStatsAccount(db,actor,id);future(input.capturedAt,now());
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.dataBase64))throw new ApiError(400,'AVATAR_FORMAT','头像编码不完整');
  const bytes=Buffer.from(input.dataBase64,'base64');
  if(bytes.length>256*1024)throw new ApiError(413,'AVATAR_SIZE','头像最多 256KB');
  let small:Buffer;
  try{
   const image=sharp(bytes,{limitInputPixels:16_777_216,failOn:'warning'}),meta=await image.metadata();
   if('image/'+meta.format!==input.contentType||meta.pages&&meta.pages>1)throw Error();
   small=await image.rotate().resize(240,240,{fit:'cover'}).jpeg({quality:82}).toBuffer();
  }catch{throw new ApiError(400,'AVATAR_FORMAT','头像图片打不开');}
  // Recheck after async decoding. Versioned filenames prevent an older upload
  // from replacing a newer image; old immutable files remain for media cleanup.
  const old=db.prepare('SELECT avatar_at FROM accounts WHERE id=?').get(id) as {avatar_at:number|null}|undefined;
  if(!old)throw new ApiError(403,'ACCOUNT_SCOPE','这个号已不存在');
  if(old.avatar_at!==null&&old.avatar_at>=input.capturedAt)return {accepted:0,duplicates:1};
  const filename=randomUUID()+'.jpg',dir=join(config.dataDir,'media');await mkdir(dir,{recursive:true});
  await writeFile(join(dir,filename),small,{flag:'wx'});
  const changed=db.transaction(()=>{
   requireStatsAccount(db,actor,id);
   if(input.finderId)recordAccountFinder(db,actor,id,input.finderId,input.capturedAt);
   return db.prepare('UPDATE accounts SET avatar_filename=?,avatar_at=? WHERE id=? AND (avatar_at IS NULL OR avatar_at<?)')
    .run(filename,input.capturedAt,id,input.capturedAt).changes;
  })();return {accepted:changed,duplicates:changed?0:1};
 });
 app.get('/api/account-avatars/:accountId',{preHandler:auth},async(req,reply)=>{
  const id=resolveAccountId(db,(req.params as {accountId:string}).accountId),actor=req.auth!.user;
  // Both a manager of the responsible person and existing stats readers may
  // fetch the image. Management visibility never grants upload permission.
  try{assertManageAccount(db,actor,now(),id);}catch(e){if(!(e instanceof ApiError)||e.status!==403)throw e;requireStatsAccount(db,actor,id);}
  const row=db.prepare('SELECT avatar_filename,avatar_at FROM accounts WHERE id=? AND demo=?').get(id,actor.demo) as {avatar_filename:string|null;avatar_at:number|null}|undefined;
  if(!row?.avatar_filename||!/^[a-f0-9-]{36}\.jpg$/.test(row.avatar_filename))throw new ApiError(404,'NOT_FOUND','还没有号头像');
  if((req.query as {v?:string}).v&&Number((req.query as {v:string}).v)!==row.avatar_at)throw new ApiError(404,'NOT_FOUND','头像已换新');
  try{return reply.type('image/jpeg').header('Cache-Control','private, no-cache').header('X-Content-Type-Options','nosniff').send(await readFile(join(config.dataDir,'media',row.avatar_filename)));}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')throw new ApiError(404,'NOT_FOUND','还没有号头像');throw e;}
 });
}
