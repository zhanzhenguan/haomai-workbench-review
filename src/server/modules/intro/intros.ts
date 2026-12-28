import {signIntroObject} from './intro-object.js';
import type {FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config,VideoStorage} from '../../infra/config.js';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';
import {signCos,signStableImage,signPreviewTicket} from '../video/video-preview-storage.js';
import {introProductCatalog} from './intro-products.js';
import {abortIntroUpload} from './intro-uploads.js';
import {INTRO_ACCOUNT_HEAVY,INTRO_TODAY_HEAVY,supportsIntro,type Intro,type IntroKind,type IntroTalent} from '../../../shared/intro.js';
import {introAllowed,introTalentError,introTalentResolver} from './intro-talent.js';

const DAY=86400000,SIX_HOURS=6*3600000;
export type IntroType={kind:IntroKind;talentId:string|null};
type IntroRow=IntroType & {id:string;talentName:string|null;deleted_at:number|null;purged_at:number|null};

export function introClientVersion(db:LedgerDatabase,req:FastifyRequest){
  // A request belongs to one device: never borrow another computer's newer version.
  const device=req.auth!.session.device_id;
  return device?(db.prepare('SELECT version FROM clients WHERE user_id=? AND device_id=?').get(req.auth!.user.id,device) as {version:string}|undefined)?.version:null;
}
export const introEnabled=(db:LedgerDatabase,req:FastifyRequest)=>supportsIntro(introClientVersion(db,req));
export function introProduct(db:LedgerDatabase,user:UserRow,filename:string){
  return introProductCatalog(db,user.demo).forGroup(user.group_id)(filename,true);
}
export function findIntro(db:LedgerDatabase,id:string,demo:number){
  return db.prepare(`SELECT i.id,i.kind,i.talent_id talentId,i.deleted_at,i.purged_at,t.name talentName FROM intros i
    LEFT JOIN library_talents t ON t.id=i.talent_id AND t.demo=i.demo
    WHERE i.id=? AND i.demo=? AND i.ready_at IS NOT NULL`).get(id,demo) as IntroRow|undefined;
}
export function requireIntro(db:LedgerDatabase,id:string,demo:number){
  const row=findIntro(db,id,demo);
  if(!row)throw new ApiError(404,'INTRO_NOT_FOUND','开头没找到');return row;
}
export function requireSelectableIntro(db:LedgerDatabase,demo:number,introId:string,videoId:string,accountId:string|null){
  const intro=requireIntro(db,introId,demo);
  if(intro.kind==='general')return;
  const message=introTalentError(intro,introTalentResolver(db,demo).forVideo(videoId,accountId));
  if(message)throw new ApiError(409,'INTRO_TALENT_MISMATCH',message);
}
export function introPayload(db:LedgerDatabase,config:Config,id:string|null,at:number){
  if(!id)return null;
  const row=db.prepare('SELECT * FROM intros WHERE id=?').get(id) as any;
  if(!row)return null;
  const expires=at+SIX_HOURS;
  return {id:row.id,name:row.name,sha256:row.sha256,bytes:row.bytes,durationMs:row.duration_ms,
    url:row.deleted_at===null&&row.purged_at===null&&config.videoStorage?signIntroObject(config.videoStorage,'GET',row,at,expires):null,etag:row.object_etag??undefined,expiresAt:new Date(expires).toISOString()};
}
function introPreviewUrl(config:Config,id:string,at:number){
  const until=Math.floor(at/3600000)*3600000+2*3600000;
  const proof=signPreviewTicket(config.sessionSecret,'intro:'+id+':'+until);
  return '/api/library/intros/'+id+'/preview?until='+until+'&proof='+proof;
}
const introPortraitJoin=`LEFT JOIN library_outfits o ON o.id=COALESCE(
  (SELECT id FROM library_outfits WHERE id=t.default_outfit_id AND deleted_at IS NULL AND talent_id=t.id),
  (SELECT id FROM library_outfits WHERE talent_id=t.id AND deleted_at IS NULL ORDER BY sort,created_at,id LIMIT 1))`;
export function introTalentPortrait(db:LedgerDatabase,config:Config,demo:number,id:string,at:number):IntroTalent|null {
  const row=db.prepare(`SELECT t.id,t.name,COALESCE(o.avatar_key,o.thumb_key) image
    FROM library_talents t ${introPortraitJoin} WHERE t.id=? AND t.demo=? AND t.deleted_at IS NULL`).get(id,demo) as {id:string;name:string;image:string|null}|undefined;
  return row?{id:row.id,name:row.name,avatarUrl:row.image&&config.videoStorage?signStableImage(config.videoStorage,row.image,at):null}:null;
}
export function introList(db:LedgerDatabase,config:Config,demo:number,at:number,accountId='',includeArchived=false,filter?:{kind:IntroKind;talentId?:string},catalog=introProductCatalog(db,demo)):Intro[]{
  const start=Math.floor((at+8*3600000)/DAY)*DAY-8*3600000;
  const rows=db.prepare(`SELECT i.*,u.name uploaded_name,d.name deleted_name,t.name talent_name,COALESCE(o.avatar_key,o.thumb_key) talent_image,
    COALESCE(c.total,0) total,COALESCE(c.today,0) today,COALESCE(c.account,0) account
    FROM intros i JOIN users u ON u.id=i.uploaded_by LEFT JOIN users d ON d.id=i.deleted_by
    LEFT JOIN library_talents t ON t.id=i.talent_id AND t.demo=i.demo
    ${introPortraitJoin}
    LEFT JOIN (SELECT intro_id,COUNT(*) total,SUM(published_at>=? AND published_at<?) today,SUM(account_id=?) account FROM intro_uses GROUP BY intro_id) c ON c.intro_id=i.id
    WHERE i.demo=? AND i.ready_at IS NOT NULL AND (? OR (i.purged_at IS NULL AND (i.deleted_at IS NULL OR i.deleted_at>?)))
      AND (? IS NULL OR i.kind=?) AND (? IS NULL OR i.talent_id=?)
    ORDER BY i.created_at DESC,i.id`).all(start,start+DAY,accountId,demo,includeArchived?1:0,at-7*DAY,
      filter?.kind??null,filter?.kind??null,filter?.talentId??null,filter?.talentId??null) as any[];
  return rows.map(r=>{
    const product=catalog.forGroup(r.group_id)(r.product);
    return {id:r.id,name:r.name,product:product||r.product,legacyProduct:!!r.product&&!product,productGuessed:!!r.product_guessed,groupId:r.group_id,uploadedBy:r.uploaded_by,uploadedName:r.uploaded_name,createdAt:r.created_at,
    kind:r.kind,talentId:r.talent_id,talentName:r.talent_name,talentGuessed:!!r.talent_guessed,talentAvatarUrl:r.talent_image&&config.videoStorage?signStableImage(config.videoStorage,r.talent_image,at):null,
    bytes:r.bytes,sha256:r.sha256,durationMs:r.duration_ms,width:r.width,height:r.height,
    url:r.deleted_at===null&&r.purged_at===null&&config.videoStorage?introPreviewUrl(config,r.id,at):null,
    coverUrl:config.videoStorage&&!r.purged_at?signStableImage(config.videoStorage,r.cover_key,at):null,
    totalUses:r.total,todayUses:r.today,accountUses:r.account,heavy:r.account>=INTRO_ACCOUNT_HEAVY||r.today>=INTRO_TODAY_HEAVY,deletedAt:r.deleted_at,deletedName:r.deleted_name};
  });
}
export function rankIntroChoices(items:Intro[],talentId:string|null,product:string){
  const rank=(i:Intro)=>{
    const sameProduct=!!product&&!i.legacyProduct&&i.product===product;
    if(i.kind==='talent')return sameProduct?0:1;
    return sameProduct?2:!i.product?3:4;
  };
  return items.filter(i=>!i.deletedAt&&introAllowed(i,talentId)).sort((a,b)=>
    rank(a)-rank(b)||a.accountUses-b.accountUses||a.todayUses-b.todayUses||b.createdAt-a.createdAt||a.id.localeCompare(b.id));
}
export function suggestIntro(items:Intro[],groupId:string,product:string,talentId:string|null=null){
  return rankIntroChoices(items,talentId,product).find(i=>!i.legacyProduct&&(i.product===product||!i.product)&&(i.kind==='talent'||i.groupId===groupId))??null;
}
export function recordIntroUse(db:LedgerDatabase,p:{publication_id:string;intro_id:string|null;account_id:string},at:number){
  if(p.intro_id)db.prepare(`INSERT INTO intro_uses VALUES(?,?,?,?)
    ON CONFLICT(publication_id) DO UPDATE SET published_at=excluded.published_at
    WHERE published_at<>excluded.published_at`).run(p.publication_id,p.intro_id,p.account_id,at);
}
export async function cleanupIntros(db:LedgerDatabase,storage:VideoStorage|undefined,at:number){
  if(!storage)return {removed:0};let removed=0;
  const rows=db.prepare('SELECT * FROM intros WHERE (purged_at IS NULL OR purged_at=-1) AND ((deleted_at IS NOT NULL AND deleted_at<=?) OR (ready_at IS NULL AND created_at<=?))').all(at-7*DAY,at-DAY) as any[];
  for(const row of rows){
    // Claim before remote I/O so restore cannot race a nightly deletion.
    if(!db.prepare('UPDATE intros SET purged_at=? WHERE id=? AND (purged_at IS NULL OR purged_at=-1) AND ((deleted_at IS NOT NULL AND deleted_at<=?) OR (ready_at IS NULL AND created_at<=?))').run(-1,row.id,at-7*DAY,at-DAY).changes)continue;
    try{if(!row.ready_at)await abortIntroUpload(db,storage,row,at);
      for(const key of [row.object_key,row.cover_key]){const r=await fetch(signCos(storage,'DELETE',key,at).url,{method:'DELETE',signal:AbortSignal.timeout(30000)});if(!r.ok&&r.status!==404)throw new Error('开头清理失败');}
      db.prepare('UPDATE intros SET purged_at=? WHERE id=?').run(at,row.id);removed++;
    }catch(e){db.prepare('UPDATE intros SET purged_at=NULL WHERE id=? AND purged_at=-1').run(row.id);throw e;}
  }return {removed};
}
