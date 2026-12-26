import {adTables} from '../ads/ad-tables.js';
import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {resolveAccountId} from '../../auth/account-identity.js';
import {isTalentBoardFilm} from '../../auth/talent-board-access.js';
import {exportKey} from '../../../shared/ad.js';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {assertManageAccount,assertManageViewer,managePeriod,managePeriodFields} from '../library/manage.js';
import {z} from 'zod';
import {ApiError,DAY,getUser,type UserRow} from '../../auth/auth.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {requireStatsAccount} from '../publish/publish-accounts.js';
import {assertVideoAccountRead,beijingDay} from './video-data.js';
import {newVideoPreviewKey,signCos,signPreviewTicket,signVideoPlay,validPreviewTicket,videoPreviewKey,videoPreviewLookup,VIDEO_PREVIEW_LIMIT} from './video-preview-storage.js';
import {putVerified,stagingKey,uploadedBytes,validMp4} from '../media/verified-upload.js';
import {mediaBackfillCandidates,mediaBackfillCapabilities,missingMediaMessage} from './video-media-backfill.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
const accountId=z.string().uuid(),externalId=z.string().min(1).max(200),videoId=z.string().uuid();
const work=z.object({accountId,externalId}).strict();
const subject=z.union([z.object({videoId}).strict(),work]);
const length=z.number().int().positive().max(VIDEO_PREVIEW_LIMIT);
const ticket=z.object({actor:z.string(),subject,key:z.string().regex(videoPreviewKey),bytes:length,expires:z.number().int()});
type Subject=z.infer<typeof subject>;
const disabled={state:'disabled'} as const;

export function registerVideoPreviews(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,tokenOnly:Guard,
  ownedVideo:(actor:UserRow,id:string)=>{user_id:string;demo:number}){
  const storage=config.videoStorage;
  const lookup=videoPreviewLookup(db);
  const lastStat=db.prepare('SELECT video_id,published_at FROM account_stats WHERE account_id=? AND external_id=? AND demo=? AND captured_at<=? ORDER BY captured_at DESC LIMIT 1');
  const share=db.prepare('SELECT share_url FROM video_share_links WHERE account_id=? AND external_id=?');
  const stats=(actor:UserRow,input:z.infer<typeof work>,at:number)=>{
    input={...input,accountId:resolveAccountId(db,input.accountId)};
    const row=lastStat.get(input.accountId,input.externalId,actor.demo,at) as {video_id:string|null;published_at:number}|undefined;
    return row&&row.published_at>=at-30*DAY&&row.published_at<=at?row:undefined;
  };
  const publication=db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('published','scheduled') LIMIT 1");
  const authorize=(actor:UserRow,input:Subject,at:number)=>{
    if('videoId' in input){
      const video=ownedVideo(actor,input.videoId);
      if(video.demo!==actor.demo)throw new ApiError(403,'FORBIDDEN','不能上传这条片子的预览');
      if(!publication.get(input.videoId))return {state:'pending'} as const;
      const group=getUser(db,video.user_id)?.group_id;
      if(!group)throw new ApiError(403,'FORBIDDEN','这条片子没有所属组');
      return {group,existing:!!lookup(input.videoId,'','')};
    }
    input.accountId=resolveAccountId(db,input.accountId);
    const account=requireStatsAccount(db,actor,input.accountId);
    const stat=stats(actor,input,at);
    if(!stat||account.demo!==actor.demo)throw new ApiError(404,'NOT_FOUND','读数没有这条片子');
    return {group:account.group_id,existing:!!lookup(stat.video_id,input.accountId,input.externalId)};
  };

  app.get('/api/ingest/video-preview/enabled',{preHandler:tokenOnly},async req=>videoPreviewEnabled(config,req.auth!.user.phone)?{state:'enabled',capabilities:mediaBackfillCapabilities}:disabled);
  app.post('/api/ingest/video-preview/targets',{preHandler:tokenOnly},async req=>{
    if(!storage||!videoPreviewEnabled(config,req.auth!.user.phone))return disabled;
    const input=z.object({accountId}).strict().parse(req.body),actor=req.auth!.user;
    input.accountId=resolveAccountId(db,input.accountId);
    requireStatsAccount(db,actor,input.accountId);
    return {externalIds:mediaBackfillCandidates(db,actor,input.accountId,now()).filter(f=>f.rank<4&&
      (!lookup(f.videoId,f.accountId,f.externalId)||!share.get(f.accountId,f.externalId))).slice(0,10).map(f=>f.externalId)};
  });
  app.post('/api/ingest/video-preview/wanted',{preHandler:tokenOnly,bodyLimit:512*1024},async req=>{
    if(!storage||!videoPreviewEnabled(config,req.auth!.user.phone))return disabled;
    const input=z.object({capabilities:z.object({mediaBackfill:z.literal(1)}).strict().optional(),reads:z.array(z.object({accountId,capturedAt:z.number().int(),externalIds:z.array(externalId).max(100)}).strict()).max(100)}).strict().parse(req.body);
    const actor=req.auth!.user,at=now();
    const receipt=db.prepare("SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=? AND user_id=? AND demo=? AND result='ok' AND source IN ('morning','manual')");
    const candidates:{accountId:string;externalId:string;rank:number;requestAt:number|null}[]=[],aliases=new Map<string,string>();
    for(const read of input.reads){
      const requestedId=read.accountId;read.accountId=resolveAccountId(db,read.accountId);aliases.set(read.accountId,requestedId);
      const account=requireStatsAccount(db,actor,read.accountId);
      if(account.demo!==actor.demo||!receipt.get(read.accountId,read.capturedAt,actor.id,actor.demo))continue;
      const accepted=new Set(read.externalIds);
      for(const film of mediaBackfillCandidates(db,actor,read.accountId,at)){
        if(!accepted.has(film.externalId)||lookup(film.videoId,film.accountId,film.externalId))continue;
        if(film.rank<4)candidates.push({accountId:film.accountId,externalId:film.externalId,rank:film.rank,requestAt:film.requested});
      }
    }
    candidates.sort((a,b)=>a.rank-b.rank||(a.requestAt??Infinity)-(b.requestAt??Infinity));
    const counts=new Map<string,number>();
    const selected=new Set<string>();
    const wanted=candidates.flatMap(({accountId,externalId})=>{
      const count=counts.get(accountId)??0,key=accountId+':'+externalId;
      if(count>=(input.capabilities?10:3)||selected.size>=(input.capabilities?40:10)||selected.has(key))return [];
      selected.add(key);counts.set(accountId,count+1);
      return [{accountId,externalId}];
    });
    return {state:'enabled',wanted:wanted.map(w=>({...w,accountId:aliases.get(w.accountId)||w.accountId}))};
  });

  // Values are a closed vocabulary: never upload vendor URLs, credentials or exception text.
  app.post('/api/ingest/video-preview/status',{preHandler:tokenOnly},async req=>{
    if(!storage||!videoPreviewEnabled(config,req.auth!.user.phone))return disabled;
    const input=z.object({subject,kind:z.enum(['preview','share']),state:z.enum(['queued','source_missing','failed']),capturedAt:z.number().int().optional()}).strict().parse(req.body);
    const actor=req.auth!.user,at=now();
    const grant=authorize(actor,input.subject,at);
    if('state' in grant)return grant;
    const targets='accountId' in input.subject?[input.subject]:db.prepare('SELECT DISTINCT account_id accountId,external_id externalId FROM account_stats WHERE video_id=?').all(input.subject.videoId) as z.infer<typeof work>[];
    for(const target of targets){
      const row=stats(actor,target,at);
      if(input.kind==='preview'&&lookup(row?.video_id??null,target.accountId,target.externalId)||input.kind==='share'&&share.get(target.accountId,target.externalId))continue;
      // A delayed report must not overwrite a newer attempt.
      db.prepare(`INSERT INTO video_media_attempts VALUES(?,?,?,?,?) ON CONFLICT(account_id,external_id,kind)
        DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at WHERE excluded.updated_at>=video_media_attempts.updated_at`)
        .run(target.accountId,target.externalId,input.kind,input.state,Math.min(at,input.capturedAt??at));
    }
    return {accepted:true};
  });

  app.post('/api/ingest/video-preview/prepare',{preHandler:tokenOnly},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!storage||!videoPreviewEnabled(config,req.auth!.user.phone))return disabled;
    const input=z.object({subject,bytes:length}).strict().parse(req.body);
    const actor=req.auth!.user,at=now(),grant=authorize(actor,input.subject,at);
    if('state' in grant)return grant;
    if(grant.existing)return {state:'complete'};
    const key=newVideoPreviewKey(grant.group,at);
    const body=Buffer.from(JSON.stringify({...input,actor:actor.id,key,expires:at+600000})).toString('base64url');
    return {state:'upload',key,...signCos(storage,'PUT',permissionFlags.freezeUploads?stagingKey(key):key,at,input.bytes),ticket:body+'.'+signPreviewTicket(config.sessionSecret,body)};
  });

  app.post('/api/ingest/video-preview/finish',{preHandler:tokenOnly},async req=>{
    if(!storage||!videoPreviewEnabled(config,req.auth!.user.phone))return disabled;
    const input=z.object({ticket:z.string().min(1).max(2048)}).strict().parse(req.body);
    const [body,signature,...rest]=input.ticket.split('.');
    if(!body||!signature||rest.length||!validPreviewTicket(config.sessionSecret,body,signature))throw new ApiError(400,'PREVIEW_TICKET','上传凭证无效');
    const decoded=ticket.parse(JSON.parse(Buffer.from(body,'base64url').toString('utf8')));
    const actor=req.auth!.user,at=now();
    if(decoded.actor!==actor.id)throw new ApiError(403,'FORBIDDEN','这不是你的上传凭证');
    const grant=authorize(actor,decoded.subject,at);
    if('state' in grant)return grant;
    if(grant.existing)return {state:'complete'};
    if(decoded.expires<=at)throw new ApiError(409,'PREVIEW_TICKET_EXPIRED','请重新取上传凭证');
    let finalKey=decoded.key;
    if(permissionFlags.freezeUploads){
      const data=await uploadedBytes(storage,stagingKey(decoded.key),decoded.bytes,'video/mp4',at);
      if(!validMp4(data))throw new ApiError(409,'PREVIEW_OBJECT','上传的片子不是完整的 MP4');
      finalKey=newVideoPreviewKey(grant.group,now());
      await putVerified(storage,finalKey,data,data.length,'video/mp4',now());
    }else{
      const {url}=signCos(storage,'HEAD',decoded.key,at);
      const object=await fetch(url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(10000)}).catch(()=>null);
      if(!object||!object.ok||object.headers.get('content-type')!=='video/mp4'||
        Number(object.headers.get('content-length'))!==decoded.bytes)
        throw new ApiError(409,'PREVIEW_OBJECT','上传的片子大小或类型不符合要求');
    }
    const target=decoded.subject;
    const current=authorize(actor,target,now());
    if('state' in current)return current;
    if(!current.existing)db.prepare('INSERT INTO video_previews(video_id,account_id,external_id,object_key,bytes,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run('videoId' in target?target.videoId:null,'accountId' in target?target.accountId:null,'externalId' in target?target.externalId:null,finalKey,decoded.bytes,actor.id,now());
    if('accountId' in target)db.prepare("DELETE FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind='preview'").run(target.accountId,target.externalId);
    else db.prepare(`DELETE FROM video_media_attempts WHERE kind='preview' AND EXISTS(SELECT 1 FROM account_stats s
      WHERE s.account_id=video_media_attempts.account_id AND s.external_id=video_media_attempts.external_id AND s.video_id=?)`).run(target.videoId);
    return {state:'complete'};
  });

  const preview=async(req:FastifyRequest,reply:FastifyReply,management=false)=>{
    reply.header('Cache-Control','private, no-store');
    if(management)assertManageViewer(req.auth!.user);
    const managementInput=management?work.extend(managePeriodFields).parse(req.body):undefined;
    if(managementInput)assertManageAccount(db,req.auth!.user,now(),resolveAccountId(db,managementInput.accountId),managePeriod(managementInput));
    if(!storage||!videoPreviewEnabled(config,req.auth!.user.phone))return disabled;
    const input=(managementInput?{accountId:managementInput.accountId,externalId:managementInput.externalId}:undefined)||work.parse(req.body),actor=req.auth!.user,at=now();input.accountId=resolveAccountId(db,input.accountId);
    if(!management&&!isTalentBoardFilm(db,actor,at,input.accountId,input.externalId))assertVideoAccountRead(db,actor,input.accountId);
    let row=stats(actor,input,at);
    // Paid films can keep spending after leaving the natural-data 30-day list.
    // This exception grants playback only; upload/reader rules above stay bounded.
    if(!row&&(actor.role==='admin'||actor.role==='leader')){
      const key=exportKey(input.externalId),account=db.prepare('SELECT u.group_id FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=?'+isolatedSql(' AND a.demo=? AND u.demo=a.demo')).get(input.accountId,...isolatedParams(actor.demo)) as {group_id:string}|undefined;
      if(key&&account&&(actor.role==='admin'||account.group_id===actor.group_id)&&db.prepare(`SELECT 1 FROM ${adTables.days} WHERE export_key=?${isolatedSql(" AND demo=?")} LIMIT 1`).get(key,...isolatedParams(actor.demo))){
        const old=lastStat.get(input.accountId,input.externalId,actor.demo,at) as {video_id:string|null;published_at:number}|undefined;
        if(old&&old.published_at<=at)row=old;
      }
    }
    if(!row)throw new ApiError(404,'NOT_FOUND','数据页没有这条片子');
    const key=lookup(row.video_id,input.accountId,input.externalId);
    const link=share.get(input.accountId,input.externalId) as {share_url:string}|undefined;
    if(!key||!link)db.prepare('INSERT INTO video_preview_requests(account_id,external_id,day,requested_by,requested_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(input.accountId,input.externalId,beijingDay(at),actor.id,at);
    const shared=link?{shareUrl:link.share_url}:{};
    return {...(key?{state:'ready',url:signVideoPlay(storage,key,at)}:{state:'missing',message:missingMediaMessage(db,input.accountId,input.externalId,'preview')}),...shared,
      ...(!link?{shareMessage:missingMediaMessage(db,input.accountId,input.externalId,'share')}:{})};
  };
  app.post('/api/video-data/preview',{preHandler:auth},async(req,reply)=>preview(req,reply));
  app.post('/api/manage/preview',{preHandler:auth},async(req,reply)=>preview(req,reply,true));
}
