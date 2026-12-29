import {isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {makeOutfitAvatar} from '../media/media-outfit-avatar.js';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {signCos,signStableImage,signVideoPlay} from '../video/video-preview-storage.js';
import {coverCache} from '../media/media-cover-cache.js';
import {styleLayer,ensureStyleNames,bumpStyleVersion,cancelStyleSamples} from '../review/review-talent-style-domain.js';
import {imageKinds,libraryManager,libraryAdmin,libraryTalent,libraryOutfit,requireLibraryProduct,type LibraryRow as Row} from './library-domain.js';
import {startClonePriceReview} from '../clone/clone-price-review.js';
import {planQihao} from '../qihao/qihao-domain.js';
import {copyProductCatalog} from '../product/product-names.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
const id=z.string().uuid(),name=z.string().trim().min(1).max(200);
const productInput=z.object({name,aliases:z.array(name).max(100).default([])}).strict();
const productPrice=z.number().positive().max(100000).multipleOf(0.01).nullable();
const productPatch=z.object({name:name.optional(),aliases:z.array(name).max(100).optional(),price:productPrice.optional(),expectedPrice:productPrice.optional()}).strict()
 .refine(p=>p.expectedPrice===undefined||p.price!==undefined,'核对旧价时请同时提交新价');
const imageInput=z.object({mime:z.enum(['image/jpeg','image/png','image/webp']),bytes:z.number().int().positive().max(20*1024*1024),width:z.number().int().positive().max(12000),height:z.number().int().positive().max(12000)}).strict();
const voiceInput=z.object({mime:z.enum(['audio/wav','audio/x-wav']),bytes:z.number().int().positive().max(10*1024*1024),seconds:z.number().min(5).max(30)}).strict();
const outfitInput=z.object({name,sort:z.number().int().min(0).max(10000).default(0)}).strict();
const invalid=()=>new ApiError(400,'LIBRARY_UPLOAD_INVALID','文件没传完整，或真实格式、大小、尺寸、时长不对');
// Largest library file (20 MiB image) plus multipart framing; the edge proxy must allow at least this much.
export const RELAY_BODY_LIMIT=21*1024*1024;
// The photo 仿写 reads is the 240px thumbnail; anything far bigger is not that photo.
export const MODEL_IMAGE_LIMIT=2*1024*1024;

// Bound reads even when the object store returns a misleading Content-Length.
async function readBounded(response:Response,limit:number){
 const reader=response.body?.getReader();if(!reader)throw invalid();const parts:Buffer[]=[];let total=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;total+=value.length;if(total>limit)throw invalid();parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(parts);
}
export function wavSeconds(data:Buffer){
 if(data.length<44||data.toString('ascii',0,4)!=='RIFF'||data.toString('ascii',8,12)!=='WAVE'||data.readUInt32LE(4)+8!==data.length)throw invalid();
 let byteRate=0,blockAlign=0,dataBytes=0,format=false,offset=12;
 while(offset+8<=data.length){const kind=data.toString('ascii',offset,offset+4),size=data.readUInt32LE(offset+4),start=offset+8;if(start+size>data.length)throw invalid();
  if(kind==='fmt '){if(size<16||format)throw invalid();const codec=data.readUInt16LE(start),channels=data.readUInt16LE(start+2),rate=data.readUInt32LE(start+4),bits=data.readUInt16LE(start+14);byteRate=data.readUInt32LE(start+8);blockAlign=data.readUInt16LE(start+12);
   if(![1,3].includes(codec)||channels<1||channels>2||rate<8000||rate>192000||![8,16,24,32].includes(bits)||blockAlign!==channels*bits/8||byteRate!==rate*blockAlign)throw invalid();format=true;}
  if(kind==='data')dataBytes+=size;offset=start+size+(size%2);
 }
 if(!format||!dataBytes||dataBytes%blockAlign||offset!==data.length)throw invalid();return dataBytes/byteRate;
}

export function registerLibrary(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard){
 const user=(req:FastifyRequest)=>req.auth!.user;
 const path=(req:FastifyRequest)=>id.parse((req.params as Row).id);
 const storage=()=>{if(!config.videoStorage)throw new ApiError(503,'LIBRARY_STORAGE_DISABLED','库文件存储还没开，请联系管理员');return config.videoStorage;};
 const link=(key:string|null)=>key?signVideoPlay(storage(),key,now()):null;
 // Photos keep one address for the hour so the browser can reuse them (see signStableImage).
 const photo=(key:string|null)=>key?signStableImage(storage(),key,now()):null;
 const product=(req:FastifyRequest)=>requireLibraryProduct(db,path(req),user(req).demo);
 const talent=(req:FastifyRequest)=>libraryTalent(db,path(req),user(req).demo);
 const outfit=(req:FastifyRequest)=>{const o=db.prepare('SELECT * FROM library_outfits WHERE id=? AND deleted_at IS NULL').get(path(req)) as Row|undefined;if(!o)throw new ApiError(404,'LIBRARY_OUTFIT_MISSING','找不到这套衣服');libraryTalent(db,o.talent_id,user(req).demo);return o;};
 const image=(req:FastifyRequest)=>{const i=db.prepare('SELECT * FROM library_product_images WHERE id=?').get(path(req)) as Row|undefined;if(!i)throw new ApiError(404,'LIBRARY_IMAGE_MISSING','找不到这张图');requireLibraryProduct(db,i.product_id,user(req).demo);return i;};
 const productDto=(p:Row,u:UserRow)=>{
  const images=db.prepare('SELECT * FROM library_product_images WHERE product_id=? AND uploaded_at IS NOT NULL ORDER BY kind').all(p.id) as Row[];
  const missing=imageKinds.filter(k=>!images.some(i=>i.kind===k));
  return {id:p.id,name:p.name,price:p.price_cents==null?null:p.price_cents/100,aliases:(db.prepare('SELECT alias FROM library_product_aliases WHERE product_id=? ORDER BY alias').all(p.id) as Row[]).map(a=>a.alias),status:missing.length?'missing':'ready',missing,
   images:images.map(i=>({id:i.id,kind:i.kind,thumbUrl:photo(i.thumb_key),url:photo(i.object_key),status:'approved',bytes:i.bytes,width:i.width,height:i.height}))};
 };
 const outfitDto=(o:Row)=>({id:o.id,name:o.name,sort:o.sort,thumbUrl:photo(o.thumb_key),avatarUrl:photo(o.avatar_key),url:photo(o.image_key)});
 const talentDto=(t:Row)=>({id:t.id,name:t.name,voice:t.voice_key?{url:link(t.voice_key),seconds:t.voice_seconds}:null,defaultOutfitId:t.default_outfit_id,
  outfits:(db.prepare('SELECT * FROM library_outfits WHERE talent_id=? AND deleted_at IS NULL ORDER BY sort,created_at,id').all(t.id) as Row[]).map(outfitDto),
  accounts:db.prepare('SELECT id,name,group_id groupId,outfit_id outfitId FROM accounts WHERE retired_at IS NULL AND talent_id=? AND demo=? ORDER BY name,id').all(t.id,t.demo)});
 // Deactivated rows stay for history but must not keep holding a name. The name columns are still UNIQUE,
 // so the inactive row is renamed (and a deactivated product's alias dropped) before the name is reused.
 const inactive="name||' · 已停用 '||id";
 const freeProductName=(value:string)=>{
  db.prepare(`UPDATE library_products SET name=${inactive} WHERE name=? AND deleted_at IS NOT NULL`).run(value);
  db.prepare('DELETE FROM library_product_aliases WHERE alias=? AND product_id IN (SELECT id FROM library_products WHERE deleted_at IS NOT NULL)').run(value);
 };
 const talentName=(value:string,talentId:string|null)=>{
  db.prepare(`UPDATE library_talents SET name=${inactive} WHERE name=? AND deleted_at IS NOT NULL`).run(value);
  if(db.prepare('SELECT 1 FROM library_talents WHERE name=? AND id IS NOT ?').get(value,talentId))throw new ApiError(409,'LIBRARY_NAME_CONFLICT','角色库里已经有这个名字的达人');
 };
 const outfitName=(talentId:string,value:string,outfitId:string|null)=>{
  db.prepare(`UPDATE library_outfits SET name=${inactive} WHERE talent_id=? AND name=? AND deleted_at IS NOT NULL`).run(talentId,value);
  if(db.prepare('SELECT 1 FROM library_outfits WHERE talent_id=? AND name=? AND id IS NOT ?').get(talentId,value,outfitId))throw new ApiError(409,'LIBRARY_NAME_CONFLICT','这个达人已经有同名的衣服');
 };
 const aliases=(productId:string,standard:string,list:string[])=>{
  const values=[...new Set(list)].filter(a=>a!==standard);
  for(const value of [standard,...values]){
   freeProductName(value);
   if(db.prepare('SELECT 1 FROM library_products WHERE name=? AND id<>?').get(value,productId)||db.prepare('SELECT 1 FROM library_product_aliases WHERE alias=? AND product_id<>?').get(value,productId))throw new ApiError(409,'LIBRARY_NAME_CONFLICT','产品标准名或别名已经属于另一个产品');
  }
  db.prepare('DELETE FROM library_product_aliases WHERE product_id=?').run(productId);
  for(const value of values)db.prepare('INSERT INTO library_product_aliases VALUES(?,?)').run(productId,value);
 };
 const prepare=(u:UserRow,type:string,target:string,input:Row)=>{
  storage();const uploadId=randomUUID(),key='library/uploads/'+uploadId,at=now();
  db.prepare('INSERT INTO library_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)').run(uploadId,type,target,key,input.mime,input.bytes,input.width??null,input.height??null,input.seconds??null,u.id,at,at+600000);
  return {uploadId,id:target,objectKey:key,...signCos(storage(),'PUT',key,at,input.bytes,input.mime),expiresAt:at+600000};
 };
 const uploadRow=(req:FastifyRequest,type:string,target:string,uploadId:string)=>{
  const row=db.prepare('SELECT * FROM library_uploads WHERE id=? AND target_type=? AND target_id=?').get(uploadId,type,target) as Row|undefined;
  if(!row)throw new ApiError(404,'LIBRARY_UPLOAD_MISSING','找不到这次上传');if(row.uploaded_by!==user(req).id)throw new ApiError(403,'LIBRARY_UPLOAD_OWNER','请由上传者确认文件');
  return row;
 };
 const verify=async(row:Row)=>{
  if(row.expires_at<=now())throw new ApiError(409,'LIBRARY_UPLOAD_EXPIRED','上传已过期，请重新上传');
  const response=await fetch(signCos(storage(),'GET',row.object_key,now()).url,{redirect:'error',signal:AbortSignal.timeout(20000)}).catch(()=>null);
  if(!response?.ok||response.headers.get('content-type')?.split(';')[0]!==row.mime||Number(response.headers.get('content-length'))!==row.bytes){await response?.body?.cancel();throw invalid();}
  const data=await readBounded(response,row.bytes);if(data.length!==row.bytes)throw invalid();return data;
 };
 const put=async(key:string,data:Buffer,mime:string,timeoutMs=20000)=>{
  const signed=signCos(storage(),'PUT',key,now(),data.length,mime,'private, max-age=3600, immutable');
  const response=await fetch(signed.url,{method:'PUT',headers:signed.headers,body:new Uint8Array(data),redirect:'error',signal:AbortSignal.timeout(timeoutMs)}).catch(()=>null);
  if(!response?.ok)throw new ApiError(503,'LIBRARY_STORE_FAILED','库文件暂时存不上，请重试');
 };
 const finish=async(row:Row)=>{
  const data=await verify(row),base='library/'+row.target_type+'/'+row.target_id+'/'+row.id;
  if(row.target_type==='voice'){
   const seconds=wavSeconds(data);if(seconds<5||seconds>30||Math.abs(seconds-row.seconds)>.05)throw invalid();const key=base+'.wav';await put(key,data,'audio/wav');return {key,thumb:null,seconds};
  }
  let thumb:Buffer;try{
   const meta=await sharp(data,{limitInputPixels:40_000_000,failOn:'warning'}).metadata();
   if(meta.width!==row.width||meta.height!==row.height||meta.format!==({'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'} as Row)[row.mime]||(meta.pages??1)>1)throw invalid();
   thumb=await sharp(data,{limitInputPixels:40_000_000,failOn:'warning'}).rotate().resize({width:240}).jpeg({quality:80}).toBuffer();
  }catch{throw invalid();}
  const key=base+({'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'} as Row)[row.mime],thumbKey=base+'-240.jpg';
  const avatar=row.target_type==='outfit'?base+'-avatar-240.jpg':null;
  const portrait=avatar?await makeOutfitAvatar(data):null;
  await put(key,data,row.mime);await put(thumbKey,thumb,'image/jpeg');
  if(avatar&&portrait)await put(avatar,portrait.jpeg,'image/jpeg');
  return {key,thumb:thumbKey,avatar};
 };

 app.get('/api/library/product-names',{preHandler:auth},async req=>({items:copyProductCatalog(db,user(req).demo)}));
 app.get('/api/library/products',{preHandler:auth},async req=>{
  const q=z.object({q:z.string().trim().max(200).default('')}).strict().parse(req.query),u=user(req),query=q.q.replace(/[!%_]/g,'!$&');
  const rows=db.prepare("SELECT * FROM library_products p WHERE demo=? AND deleted_at IS NULL AND (name LIKE ? ESCAPE '!' OR EXISTS(SELECT 1 FROM library_product_aliases a WHERE a.product_id=p.id AND a.alias LIKE ? ESCAPE '!')) ORDER BY name,id").all(u.demo,'%'+query+'%','%'+query+'%') as Row[];
  return {items:rows.map(p=>productDto(p,u))};
 });
 app.post('/api/library/products/:id/clone-price-review',{preHandler:auth},async req=>{
  const {expectedPrice}=z.object({expectedPrice:productPrice}).strict().parse(req.body);
  return db.transaction(()=>{
   const p=product(req),price=p.price_cents==null?null:p.price_cents/100;
   if(expectedPrice!==price)throw new ApiError(409,'LIBRARY_PRICE_CHANGED','到手价刚被更新，请核对后再开始',{price});
   return startClonePriceReview(db,user(req).id,p.id,p.price_cents??null,now());
  }).immediate();
 });
 // 11-10: 仿写 draws the product photos into a canvas to recognise the product. The bucket sends no CORS
 // headers, so the page cannot read its signed links; it reads the small photo through here instead.
 app.get('/api/library/products/:id/images/:kind/model',{preHandler:auth},async(req,reply)=>{
  const p=product(req),kind=z.enum(imageKinds).parse((req.params as Row).kind);
  const i=db.prepare('SELECT * FROM library_product_images WHERE product_id=? AND kind=? AND uploaded_at IS NOT NULL').get(p.id,kind) as Row|undefined;
  if(!i)throw new ApiError(404,'LIBRARY_IMAGE_MISSING','找不到这张图');
  const unreadable=()=>new ApiError(502,'LIBRARY_IMAGE_UNREADABLE','产品图暂时读不到，请稍后再试');
  const response=await fetch(signCos(storage(),'GET',i.thumb_key,now()).url,{redirect:'error',signal:AbortSignal.timeout(15000)}).catch(()=>null);
  const type=response?.headers.get('content-type')?.split(';')[0].trim().toLowerCase()||'';
  if(!response?.ok||!['image/jpeg','image/png','image/webp'].includes(type)||Number(response.headers.get('content-length')||0)>MODEL_IMAGE_LIMIT){await response?.body?.cancel().catch(()=>{});throw unreadable();}
  const data=await readBounded(response,MODEL_IMAGE_LIMIT).catch(()=>{throw unreadable();});
  return coverCache(reply,'private, max-age=3600').type(type).send(data);
 });
 app.post('/api/library/products',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);const input=productInput.parse(req.body),pid=randomUUID(),at=now();
  db.transaction(()=>{aliases(pid,input.name,[]);db.prepare('INSERT INTO library_products(id,name,created_by,created_at,updated_at,demo) VALUES(?,?,?,?,?,?)').run(pid,input.name,u.id,at,at,u.demo);aliases(pid,input.name,input.aliases);audit(db,u,'library_product_create',pid,{name:input.name},at);})();
  return productDto(requireLibraryProduct(db,pid,u.demo),u);
 });
 app.patch('/api/library/products/:id',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);const {expectedPrice,...patch}=productPatch.parse(req.body);
  return db.transaction(()=>{
   const p=product(req),currentPrice=p.price_cents==null?null:p.price_cents/100;
   if(expectedPrice!==undefined&&expectedPrice!==currentPrice)throw new ApiError(409,'LIBRARY_PRICE_CHANGED','到手价刚被更新，请核对后再改',{price:currentPrice});
   if(patch.name!==undefined||patch.aliases!==undefined){
    const nextName=patch.name??p.name,nextAliases=patch.aliases??(db.prepare('SELECT alias FROM library_product_aliases WHERE product_id=?').all(p.id) as Row[]).map(a=>a.alias);
    aliases(p.id,nextName,nextAliases);db.prepare('UPDATE library_products SET name=?,updated_at=? WHERE id=?').run(nextName,now(),p.id);
   }
   if(patch.price!==undefined)db.prepare('UPDATE library_products SET price_cents=?,updated_at=? WHERE id=?').run(patch.price===null?null:Math.round(patch.price*100),now(),p.id);
   audit(db,u,'library_product_update',p.id,{fields:Object.keys(patch)},now());
   return productDto(product(req),u);
  }).immediate();
 });
 app.delete('/api/library/products/:id',{preHandler:auth},async req=>{const u=user(req);libraryAdmin(u);const p=product(req);db.transaction(()=>{db.prepare('UPDATE library_products SET deleted_at=?,updated_at=? WHERE id=?').run(now(),now(),p.id);audit(db,u,'library_product_delete',p.id,{},now());})();return {ok:true};});
 app.post('/api/library/products/:id/images',{preHandler:auth},async req=>{
  libraryManager(user(req));const p=product(req),input=imageInput.extend({kind:z.enum(imageKinds)}).parse(req.body),iid=randomUUID();
  return db.transaction(()=>{const grant=prepare(user(req),'product_image',iid,input);db.prepare("INSERT INTO library_product_images VALUES(?,?,?,?,?,?,?,?,?,?,NULL)").run(iid,p.id,input.kind,grant.objectKey,'',input.bytes,input.width,input.height,user(req).id,now());return grant;})();
 });
 // Web uploads come through here: the bucket sits in another cloud account and gives our site no CORS.
 // The file lands on the same staging key a presigned PUT would use, so every ready route stays unchanged.
 app.post('/api/library/uploads/:id/file',{preHandler:auth,bodyLimit:RELAY_BODY_LIMIT},async req=>{
  const u=user(req);libraryManager(u);const row=db.prepare('SELECT * FROM library_uploads WHERE id=?').get(path(req)) as Row|undefined;
  if(!row)throw new ApiError(404,'LIBRARY_UPLOAD_MISSING','找不到这次上传');if(row.uploaded_by!==u.id)throw new ApiError(403,'LIBRARY_UPLOAD_OWNER','请由上传者确认文件');
  if(row.completed_at)throw new ApiError(409,'LIBRARY_UPLOAD_DONE','这次上传已经用过，请重新选文件');if(row.expires_at<=now())throw new ApiError(409,'LIBRARY_UPLOAD_EXPIRED','上传已过期，请重新上传');
  const tooLarge=()=>new ApiError(413,'LIBRARY_UPLOAD_TOO_LARGE','文件比选的时候大，请重新选');
  const part=await req.file({limits:{files:1,fields:0,parts:1,fileSize:row.bytes}});if(!part)throw invalid();
  let data:Buffer;try{data=await part.toBuffer();}catch{throw tooLarge();}if(part.file.truncated)throw tooLarge();if(data.length!==row.bytes)throw invalid();
  await put(row.object_key,data,row.mime,55000);return {ok:true};
 });
 app.post('/api/library/images/:id/ready',{preHandler:auth},async req=>{
  libraryManager(user(req));const i=image(req),body=z.object({uploadId:id.optional()}).strict().parse(req.body??{}),row=body.uploadId?uploadRow(req,'product_image',i.id,body.uploadId):db.prepare("SELECT * FROM library_uploads WHERE target_type='product_image' AND target_id=?").get(i.id) as Row;
  if(!row)throw new ApiError(404,'LIBRARY_UPLOAD_MISSING','找不到这次上传');uploadRow(req,'product_image',i.id,row.id);if(row.completed_at)return {id:i.id,status:'approved'};
  const result=await finish(row);
  return db.transaction(()=>{const current=image(req),latest=uploadRow(req,'product_image',i.id,row.id);if(latest.completed_at)return {id:current.id,status:'approved'};
   // Drop only the old database reference; immutable storage objects remain for task snapshots.
   db.prepare('DELETE FROM library_product_images WHERE product_id=? AND kind=? AND uploaded_at IS NOT NULL AND id<>?').run(i.product_id,i.kind,i.id);
   db.prepare('UPDATE library_product_images SET object_key=?,thumb_key=?,uploaded_at=? WHERE id=?').run(result.key,result.thumb,now(),i.id);
   db.prepare('UPDATE library_uploads SET completed_at=? WHERE id=?').run(now(),row.id);audit(db,user(req),'library_image_ready',i.id,{productId:i.product_id},now());return {id:i.id,status:'approved'};})();
 });
 app.get('/api/library/talents',{preHandler:auth},async req=>({items:(db.prepare('SELECT * FROM library_talents WHERE demo=? AND deleted_at IS NULL ORDER BY name,id').all(user(req).demo) as Row[]).map(talentDto)}));
 app.post('/api/library/talents',{preHandler:auth},async req=>{const u=user(req);libraryManager(u);const input=z.object({name}).strict().parse(req.body),tid=randomUUID();db.transaction(()=>{talentName(input.name,null);db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at,demo) VALUES(?,?,?,?,?)').run(tid,input.name,now(),now(),u.demo);audit(db,u,'library_talent_create',tid,{},now());})();return talentDto(libraryTalent(db,tid,u.demo));});
 app.patch('/api/library/talents/:id',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);const t=talent(req),input=z.object({name:name.optional(),defaultOutfitId:id.nullable().optional()}).strict().parse(req.body);if(input.defaultOutfitId)libraryOutfit(db,input.defaultOutfitId,t.id);
  db.transaction(()=>{if(input.name!==undefined){talentName(input.name,t.id);const style=styleLayer(db,u.demo,'talent',t.id);if(style?.active_json){ensureStyleNames(db,u.demo,{...t,name:input.name},JSON.parse(style.active_json));if(input.name!==t.name)bumpStyleVersion(db,u.demo,now());}}db.prepare('UPDATE library_talents SET name=?,default_outfit_id=?,updated_at=? WHERE id=?').run(input.name??t.name,input.defaultOutfitId===undefined?t.default_outfit_id:input.defaultOutfitId,now(),t.id);audit(db,u,'library_talent_update',t.id,{fields:Object.keys(input),...(input.name!==undefined&&input.name!==t.name?{formerName:t.name}:{})},now());})();return talentDto(talent(req));
 });
 app.delete('/api/library/talents/:id',{preHandler:auth},async req=>{const u=user(req);libraryAdmin(u);const t=talent(req);db.transaction(()=>{if(styleLayer(db,u.demo,'talent',t.id)?.active_json)bumpStyleVersion(db,u.demo,now());cancelStyleSamples(db,u.demo,t.id,null,now());db.prepare('UPDATE library_talents SET deleted_at=?,updated_at=? WHERE id=?').run(now(),now(),t.id);db.prepare('UPDATE accounts SET talent_id=NULL,outfit_id=NULL WHERE talent_id=?'+isolatedSql(' AND demo=?')).run(t.id,...isolatedParams(u.demo));audit(db,u,'library_talent_delete',t.id,{},now());})();return {ok:true};});
 app.post('/api/library/talents/:id/outfits',{preHandler:auth},async req=>{const u=user(req);libraryManager(u);const t=talent(req),input=outfitInput.parse(req.body),oid=randomUUID();db.transaction(()=>{outfitName(t.id,input.name,null);db.prepare('INSERT INTO library_outfits(id,talent_id,name,sort,created_at) VALUES(?,?,?,?,?)').run(oid,t.id,input.name,input.sort,now());audit(db,u,'library_outfit_create',oid,{talentId:t.id},now());})();return outfitDto(libraryOutfit(db,oid,t.id));});
 app.patch('/api/library/outfits/:id',{preHandler:auth},async req=>{const u=user(req);libraryManager(u);const o=outfit(req),input=z.object({name:name.optional(),sort:z.number().int().min(0).max(10000).optional()}).strict().parse(req.body);db.transaction(()=>{if(input.name!==undefined)outfitName(o.talent_id,input.name,o.id);db.prepare('UPDATE library_outfits SET name=?,sort=? WHERE id=?').run(input.name??o.name,input.sort??o.sort,o.id);audit(db,u,'library_outfit_update',o.id,{},now());})();return outfitDto(outfit(req));});
 app.delete('/api/library/outfits/:id',{preHandler:auth},async req=>{const u=user(req);libraryAdmin(u);const o=outfit(req);db.transaction(()=>{db.prepare('UPDATE library_outfits SET deleted_at=? WHERE id=?').run(now(),o.id);db.prepare('UPDATE library_talents SET default_outfit_id=NULL,updated_at=? WHERE default_outfit_id=?').run(now(),o.id);db.prepare('UPDATE accounts SET outfit_id=NULL WHERE outfit_id=?').run(o.id);audit(db,u,'library_outfit_delete',o.id,{},now());})();return {ok:true};});
 app.post('/api/library/outfits/:id/image',{preHandler:auth},async req=>{libraryManager(user(req));const o=outfit(req);return prepare(user(req),'outfit',o.id,imageInput.parse(req.body));});
 app.post('/api/library/outfits/:id/ready',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);const o=outfit(req),input=z.object({uploadId:id}).strict().parse(req.body),row=uploadRow(req,'outfit',o.id,input.uploadId);if(row.completed_at)return outfitDto(o);const result=await finish(row);
  db.transaction(()=>{outfit(req);db.prepare('UPDATE library_outfits SET image_key=?,thumb_key=?,avatar_key=? WHERE id=?').run(result.key,result.thumb,result.avatar,o.id);db.prepare('UPDATE library_uploads SET completed_at=? WHERE id=?').run(now(),row.id);audit(db,u,'library_outfit_image',o.id,{},now());})();return outfitDto(outfit(req));
 });
 app.post('/api/library/talents/:id/voice',{preHandler:auth},async req=>{libraryManager(user(req));const t=talent(req);return prepare(user(req),'voice',t.id,voiceInput.parse(req.body));});
 app.post('/api/library/talents/:id/voice/ready',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);const t=talent(req),input=z.object({uploadId:id}).strict().parse(req.body),row=uploadRow(req,'voice',t.id,input.uploadId);if(row.completed_at)return talentDto(t);const result=await finish(row);
  db.transaction(()=>{talent(req);db.prepare('UPDATE library_talents SET voice_key=?,voice_seconds=?,updated_at=? WHERE id=?').run(result.key,result.seconds,now(),t.id);db.prepare('UPDATE library_uploads SET completed_at=? WHERE id=?').run(now(),row.id);audit(db,u,'library_talent_voice',t.id,{},now());})();return talentDto(talent(req));
 });
 app.delete('/api/library/talents/:id/voice',{preHandler:auth},async req=>{const u=user(req);libraryAdmin(u);const t=talent(req);db.transaction(()=>{db.prepare('UPDATE library_talents SET voice_key=NULL,voice_seconds=NULL,updated_at=? WHERE id=?').run(now(),t.id);audit(db,u,'library_voice_delete',t.id,{},now());})();return {ok:true};});
 app.get('/api/library/account-talents',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);
  return {items:db.prepare(`SELECT a.id,a.name,a.user_id ownerId,u.name ownerName,a.group_id groupId,g.name groupName,
    CASE WHEN t.id IS NOT NULL THEN a.talent_id ELSE NULL END talentId,a.outfit_id outfitId,
    (SELECT MAX(s.captured_at) FROM account_stats s WHERE s.account_id=a.id) lastStatsAt
    FROM accounts a JOIN users u ON u.id=a.user_id LEFT JOIN groups g ON g.id=a.group_id
    LEFT JOIN library_talents t ON t.id=a.talent_id AND t.deleted_at IS NULL AND t.demo=a.demo
    WHERE a.retired_at IS NULL AND a.demo=? ${u.role==='admin'?'':'AND a.group_id=?'}
    ORDER BY g.name,u.name,a.name,a.id`).all(u.demo,...(u.role==='admin'?[]:[u.group_id]))};
 });
 app.post('/api/library/account-talents',{preHandler:auth},async req=>{
  const u=user(req);libraryManager(u);const input=z.object({accountIds:z.array(id).min(1).max(200),talentId:id.nullable(),outfitId:id.nullable().optional()}).strict().parse(req.body);
  if(input.talentId)libraryTalent(db,input.talentId,u.demo);if(input.outfitId){if(!input.talentId)throw new ApiError(400,'LIBRARY_OUTFIT_MISMATCH','先选达人再选衣服');libraryOutfit(db,input.outfitId,input.talentId);}
  const ids=[...new Set(input.accountIds)];db.transaction(()=>{
   const qihaoGroups=new Set<string>();
   const setup=db.prepare('SELECT 1 FROM qihao_talents WHERE group_id=? AND talent_id IN (?,?)');
   for(const aid of ids){
    const a=db.prepare('SELECT * FROM accounts WHERE retired_at IS NULL AND id=? AND demo=?').get(aid,u.demo) as Row|undefined;
    if(!a||u.role!=='admin'&&a.group_id!==u.group_id)throw new ApiError(403,'LIBRARY_ACCOUNT_SCOPE','组长只能配本组的号');
    if(a.talent_id!==input.talentId&&a.group_id&&setup.get(a.group_id,a.talent_id,input.talentId))qihaoGroups.add(a.group_id);
   }
   for(const aid of ids)db.prepare('UPDATE accounts SET talent_id=?,outfit_id=? WHERE id=?').run(input.talentId,input.outfitId??null,aid);
   if(qihaoGroups.size)planQihao(db,now(),qihaoGroups);
   audit(db,u,'library_account_talents',input.talentId,{accountIds:ids,outfitId:input.outfitId??null},now());})();return {ok:true,accountIds:ids,talentId:input.talentId,outfitId:input.outfitId??null};
 });
 app.get('/api/library/recent-talent',{preHandler:auth},async req=>{
  const u=user(req),j=db.prepare("SELECT j.talent_id,j.outfit_id FROM make_jobs j JOIN library_talents t ON t.id=j.talent_id AND t.deleted_at IS NULL AND t.demo=j.demo WHERE j.user_id=? AND j.demo=? AND j.kind='clone' ORDER BY j.created_at DESC,j.rowid DESC LIMIT 1").get(u.id,u.demo) as Row|undefined;
  const o=j?.outfit_id?db.prepare('SELECT id FROM library_outfits WHERE id=? AND deleted_at IS NULL').get(j.outfit_id):null;return {talentId:j?.talent_id??null,outfitId:o?j!.outfit_id:null};
 });
 // Importer reads legacy aliases as an administrator; no legacy private facts are auto-merged.
 app.get('/api/library/import-source',{preHandler:auth},async req=>{libraryAdmin(user(req));return {aliases:db.prepare('SELECT p.group_id groupId,p.alias,p.product FROM product_aliases p WHERE p.demo=? ORDER BY p.alias,p.group_id').all(user(req).demo),accounts:db.prepare('SELECT id,name,group_id groupId,talent_id talentId,outfit_id outfitId FROM accounts WHERE retired_at IS NULL AND demo=? ORDER BY name,id').all(user(req).demo)};});
}
