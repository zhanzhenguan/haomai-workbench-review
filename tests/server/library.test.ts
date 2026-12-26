import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession} from '../../src/server/auth/auth';
import {fakeVideoCos,fixtureMp4} from '../helpers/video-preview-fake-cos.js';
import {libraryProduct,librarySnapshot,taskLibrary} from '../../src/server/modules/library/library-domain';
import {applyClonePrice,noPriceCallToAction,validateCloneFacts,validateClonePrice} from '../../src/server/modules/clone/clone-facts';

let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,cos:Awaited<ReturnType<typeof fakeVideoCos>>,clock:number;
let people:Record<string,string>,accounts:Record<string,string>,headers:Record<string,Record<string,string>>,sourceId:string;
const examples:{method:string;path:string;request:unknown;status:number;response:unknown}[]=[];
// Deliver reproducible examples, with all authentication and signed query data removed.
function safe(value:any):any{if(typeof value==='string'&&/^https?:/.test(value)){const u=new URL(value);return 'https://private-media.example.invalid'+u.pathname+'?<签名已脱敏>';}if(Array.isArray(value))return value.map(safe);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!['leaseToken','key','csrf','token'].includes(k)).map(([k,v])=>[k,safe(v)]));return value;}
const call=async(method:string,path:string,payload?:object,who='leader')=>{const r=await app.inject({method:method as any,url:'/api/'+path,headers:headers[who],payload});examples.push({method,path:'/api/'+path,request:safe(payload??null),status:r.statusCode,response:safe(r.json())});return r;};
const ok=async(method:string,path:string,payload?:object,who='leader')=>{const r=await call(method,path,payload,who);assert.equal(r.statusCode,200,JSON.stringify({path,status:r.statusCode,code:r.json().code}));return r.json();};
export function fixtureWav(seconds=6){const rate=8000,n=Math.round(seconds*rate)*2,b=Buffer.alloc(44+n);b.write('RIFF');b.writeUInt32LE(36+n,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);return b;}
beforeEach(async()=>{
 clock=Date.now();db=openDatabase(':memory:');cos=await fakeVideoCos();const config=readConfig({SESSION_SECRET:'library-fixture-only-not-a-real-secret-0000',COOKIE_SECURE:'false'});config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fake',secretKey:'fake',cdnKey:'fake',playVia:'cos'};headers={};people={};accounts={};
 for(const [i,who] of ['member','leader','admin','other'].entries()){const uid=randomUUID(),group=who==='admin'?null:who==='other'?'g2':'g1';people[who]=uid;db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,'fixture',0,?,?)").run(uid,who,'1380000000'+i,group,who==='admin'?'admin':who==='leader'?'leader':'member',clock,clock);const s=createSession(db,config,uid,'token',clock,who);headers[who]={authorization:'Bearer '+s.token,'x-device-id':who};if(group){const aid=randomUUID();accounts[who]=aid;db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)').run(aid,who,uid,group);}}
 sourceId=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at) VALUES(?,'talk',?,'原片','ready',?,?)").run(sourceId,people.member,clock,clock);app=await buildApp({db,config,now:()=>clock,staticFiles:false});
});
afterEach(async()=>{await app.close();await cos.close();db.close();const root=process.env.HAOMAI_TASK_ARTIFACTS||join(tmpdir(),'library-fixture');mkdirSync(root,{recursive:true});writeFileSync(join(root,'api-examples.redacted.json'),JSON.stringify(examples,null,2));});
const jpeg=()=>sharp({create:{width:600,height:800,channels:3,background:'#789'}}).jpeg().toBuffer();
test('衣服上传与换图都写独立头像，ready 重试不重复，存储失败不发布半成品',async()=>{
 const {t,o}=await library();
 const read=async()=>((await ok('GET','library/talents')).items.find((v:any)=>v.id===t.id).outfits.find((v:any)=>v.id===o.id));
 const first=await read();assert.ok(first.avatarUrl);assert.notEqual(new URL(first.avatarUrl).pathname,new URL(first.thumbUrl).pathname);
 const avatar=cos.objects.get(new URL(first.avatarUrl).pathname)!;const meta=await sharp(avatar.data).metadata();assert.equal(meta.width,240);assert.equal(meta.height,240);assert.equal(meta.format,'jpeg');
 const bytes=await jpeg(),grant=await ok('POST',`library/outfits/${o.id}/image`,{mime:'image/jpeg',bytes:bytes.length,width:600,height:800});
 await fetch(grant.url,{method:'PUT',headers:grant.headers,body:bytes});
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>String(input).includes('-avatar-240.jpg')&&init?.method==='PUT'?new Response('',{status:503}):originalFetch(input,init);
 try{assert.equal((await call('POST',`library/outfits/${o.id}/ready`,{uploadId:grant.uploadId})).statusCode,503);}finally{globalThis.fetch=originalFetch;}
 assert.equal(new URL((await read()).avatarUrl).pathname,new URL(first.avatarUrl).pathname);
 const second=await ok('POST',`library/outfits/${o.id}/ready`,{uploadId:grant.uploadId});assert.notEqual(new URL(second.avatarUrl).pathname,new URL(first.avatarUrl).pathname);
 const count=cos.objects.size;await ok('POST',`library/outfits/${o.id}/ready`,{uploadId:grant.uploadId});assert.equal(cos.objects.size,count);
 assert.ok(cos.objects.has(new URL(first.avatarUrl).pathname),'旧头像留存');
});
async function image(pid:string,kind='front',who='leader'){
 const bytes=await jpeg(),p=await ok('POST',`library/products/${pid}/images`,{kind,mime:'image/jpeg',bytes:bytes.length,width:600,height:800},who);assert.equal((await fetch(p.url,{method:'PUT',headers:p.headers,body:bytes})).status,200);const done=await ok('POST',`library/images/${p.id}/ready`,{},who);return {...p,status:done.status};
}
async function library(){
 const p=await ok('POST','library/products',{name:'标准丸',aliases:['小丸']});for(const k of ['front','back','detail'])await image(p.id,k);
 const t=await ok('POST','library/talents',{name:'小晴'}),o=await ok('POST',`library/talents/${t.id}/outfits`,{name:'白衣'}),b=await jpeg(),upload=await ok('POST',`library/outfits/${o.id}/image`,{mime:'image/jpeg',bytes:b.length,width:600,height:800});await fetch(upload.url,{method:'PUT',headers:upload.headers,body:b});await ok('POST',`library/outfits/${o.id}/ready`,{uploadId:upload.uploadId});await ok('PATCH',`library/outfits/${o.id}`,{sort:2});await ok('PATCH',`library/talents/${t.id}`,{defaultOutfitId:o.id});
 const wav=fixtureWav(),v=await ok('POST',`library/talents/${t.id}/voice`,{mime:'audio/wav',bytes:wav.length,seconds:6});await fetch(v.url,{method:'PUT',headers:v.headers,body:wav});await ok('POST',`library/talents/${t.id}/voice/ready`,{uploadId:v.uploadId});return {p,t,o};
}
test('到手价：权限、金额边界、独立更新、清空与审计',async()=>{
 const p=await ok('POST','library/products',{name:'价格测试',aliases:['价格别名']});assert.equal(p.price,null);
 const path=`library/products/${p.id}`;
 const denied=await call('PATCH',path,{price:59},'member');assert.equal(denied.statusCode,403);assert.equal(denied.json().message,'请让组长或管理员修改库资料');
 for(const price of [0,-1,100000.01,1.001,'59'])assert.equal((await call('PATCH',path,{price})).statusCode,400);
 for(const [who,price] of [['leader',59.99],['admin',100000],['leader',.01]] as const){const next=await ok('PATCH',path,{price},who);assert.equal(next.price,price);assert.equal(next.name,p.name);assert.deepEqual(next.aliases,p.aliases);assert.equal(db.prepare('SELECT price_cents FROM library_products WHERE id=?').pluck().get(p.id),Math.round(price*100));}
 await ok('PATCH',path,{name:'新名字'});assert.equal((await ok('GET','library/products')).items[0].price,.01);
 const cleared=await ok('PATCH',path,{price:null});assert.equal(cleared.price,null);assert.equal(cleared.name,'新名字');assert.deepEqual(cleared.aliases,p.aliases);
 const audits=db.prepare("SELECT changes_json FROM audit_logs WHERE action='library_product_update' AND target_id=?").all(p.id) as any[];
 assert.ok(audits.some(a=>JSON.parse(a.changes_json).fields.includes('price')));
});

test('到手价：并发改价和清价只接受一份旧价，返回当前值供核对',async()=>{
 const p=await ok('POST','library/products',{name:'并发价格'}),path='library/products/'+p.id;
 await ok('PATCH',path,{price:59,expectedPrice:null});
 const results=await Promise.all([call('PATCH',path,{price:79,expectedPrice:59}),call('PATCH',path,{price:null,expectedPrice:59},'admin')]);
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
 const winner=results.find(r=>r.statusCode===200)!.json().price,conflict=results.find(r=>r.statusCode===409)!.json();
 assert.equal(conflict.code,'LIBRARY_PRICE_CHANGED');assert.equal(conflict.price,winner);
 assert.equal((await ok('GET','library/products')).items[0].price,winner);
 assert.equal((await call('PATCH',path,{price:89,expectedPrice:winner},'member')).statusCode,403);
});

test('到手价：快照无价兼容和事实校验仅放行库里价格',async()=>{
 const p=await ok('POST','library/products',{name:'事实价格'});await ok('PATCH',`library/products/${p.id}`,{price:59.99});
 const row=libraryProduct(db,p.id,0,true)!,snapshot=librarySnapshot(db,row,undefined,undefined);
 assert.equal(snapshot.product?.price,59.99);
 db.prepare('UPDATE library_products SET price_cents=9900 WHERE id=?').run(p.id);
 assert.equal(taskLibrary(db,{librarySnapshot:snapshot},k=>k)?.product?.price,59.99);
 delete (snapshot.product as any).price;assert.equal(taskLibrary(db,{librarySnapshot:snapshot},k=>k)?.product?.price,null);
 validateClonePrice([{text:'到手价五十九点九九元'}],59.99);
 assert.throws(()=>validateClonePrice([{text:'只要49元'}],59.99),{code:'MAKE_QUOTE_PRICE'});
 assert.throws(()=>validateCloneFacts([{text:'净含量59.99克'}],['到手价59.99元']),/没有产品资料依据/);
 assert.equal(applyClonePrice([{text:'只要59.99元'}],null)[0].text,noPriceCallToAction);
});

test('到手价：发起后改价，提交、领取、心跳和仿写沿用发起时快照',async()=>{
 const {p,t,o}=await library();await ok('PATCH',`library/products/${p.id}`,{price:59.99});
 const base={requestId:randomUUID(),source:{type:'video',id:sourceId},productId:p.id,talentId:t.id,outfitId:o.id,mode:'rewrite',lines:[{sourceLine:1,original:'今天有活动',text:'到手价59.99元'}]};
 const j=(await ok('POST','make/jobs',base,'member')).jobs[0];assert.equal(j.productPrice,59.99);
 assert.equal((await call('POST','make/jobs',{...base,requestId:randomUUID(),lines:[{sourceLine:1,original:'今天有活动',text:'到手价49元'}]},'member')).json().code,'MAKE_QUOTE_PRICE');
 await ok('PATCH',`library/products/${p.id}`,{price:99});
 const src=await ok('POST',`make/jobs/${j.id}/uploads/prepare`,{kind:'source',relativePath:'source.mp4',mime:'video/mp4',bytes:3},'member');await fetch(src.url,{method:'PUT',headers:src.headers,body:Buffer.from('mp4')});await ok('POST',`make/jobs/${j.id}/uploads/finish`,{uploadId:src.uploadId},'member');await ok('POST',`make/jobs/${j.id}/submit`,{},'member');
 const input=JSON.parse((db.prepare('SELECT input_json FROM make_jobs WHERE id=?').get(j.id) as any).input_json);assert.equal(input.librarySnapshot.product.price,59.99);
 const worker=await ok('POST','admin/producer/workers',{name:'价格假出片员'},'admin');headers.worker={authorization:'Bearer '+worker.key};
 const claimed=(await ok('POST','producer/claim',{requestId:randomUUID()},'worker')).job;assert.equal(claimed.library.product.price,59.99);
 await ok('PATCH',`library/products/${p.id}`,{price:null});clock+=60000;assert.equal((await ok('POST','producer/heartbeat',{version:'fixture'},'worker')).jobs[0].library.product.price,59.99);
 const remake={...base,requestId:randomUUID(),mode:'remake',lines:[]};
 await ok('POST',`make/submissions/${remake.requestId}/reserve`,{draft:remake,choice:{prior:base.requestId,action:'separate'}},'member');
 const empty=(await ok('POST','make/jobs',remake,'member')).jobs[0];assert.equal(JSON.parse((db.prepare('SELECT input_json FROM make_jobs WHERE id=?').get(empty.id) as any).input_json).librarySnapshot.product.price,null);
});

test('到手价：产品停用前已建的任务仍可提交和重试，停用后拒绝新建',async()=>{
 const {p,t,o}=await library();await ok('PATCH','library/products/'+p.id,{price:59});
 const base={requestId:randomUUID(),source:{type:'video',id:sourceId},productId:p.id,talentId:t.id,outfitId:o.id,mode:'rewrite',lines:[{sourceLine:1,original:'今天有活动',text:'到手价59元'}]};
 const j=(await ok('POST','make/jobs',base,'member')).jobs[0];
 await ok('DELETE','library/products/'+p.id,undefined,'admin');
 const src=await ok('POST',`make/jobs/${j.id}/uploads/prepare`,{kind:'source',relativePath:'source.mp4',mime:'video/mp4',bytes:3},'member');
 await fetch(src.url,{method:'PUT',headers:src.headers,body:Buffer.from('mp4')});await ok('POST',`make/jobs/${j.id}/uploads/finish`,{uploadId:src.uploadId},'member');
 assert.equal((await ok('POST',`make/jobs/${j.id}/submit`,{},'member')).productPrice,59);
 db.prepare("UPDATE make_jobs SET status='failed' WHERE id=?").run(j.id);
 const retried=(await ok('POST',`make/jobs/${j.id}/retry`,{requestId:randomUUID()},'member')).jobs[0];
 assert.equal(retried.productPrice,59);assert.equal(retried.productId,p.id);
 assert.equal((await call('POST','make/jobs',{...base,requestId:randomUUID()},'member')).json().code,'LIBRARY_PRODUCT_MISSING');
 const chosen=await ok('POST','library/products',{name:'换的新产品'});
 await ok('PATCH','library/products/'+chosen.id,{price:39});
 db.prepare("UPDATE make_jobs SET status='completed' WHERE id=?").run(j.id);
 const reused=(await ok('POST',`make/jobs/${j.id}/reuse`,{...base,source:{type:'job',id:j.id},requestId:randomUUID(),productId:chosen.id,mode:'remake',lines:[]},'other')).jobs[0];
 assert.equal(reused.productId,chosen.id);assert.equal(reused.productPrice,39);
});

test('到手价：已有账号但未指定达人时也生成产品价格快照',async()=>{
 const {p}=await library();
 await ok('PATCH','library/products/'+p.id,{price:59});
 const job=(await ok('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},productId:p.id,accountId:accounts.member},'member')).jobs[0];
 assert.equal(job.productPrice,59);
 const input=JSON.parse(db.prepare('SELECT input_json FROM make_jobs WHERE id=?').pluck().get(job.id) as string);
 assert.equal(taskLibrary(db,input,k=>k)?.product?.price,59);
 assert.equal(input.librarySnapshot.talent,null);
});

test('迁移 59→60：旧产品价为空，名字别名保留，金额约束和重复打开安全',()=>{
 const directory=mkdtempSync(join(tmpdir(),'price-upgrade-')),file=join(directory,'db.sqlite'),old=new Database(file);old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');
 for(const m of migrations.filter(m=>m.version<60)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),clock);}
 const pid=randomUUID();old.prepare('INSERT INTO library_products(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(pid,'旧产品',clock,clock);old.prepare('INSERT INTO library_product_aliases VALUES(?,?)').run(pid,'旧别名');old.close();
 for(let n=0;n<2;n++){const upgraded=openDatabase(file);try{const p=upgraded.prepare('SELECT * FROM library_products WHERE id=?').get(pid) as any;assert.equal(p.name,'旧产品');assert.equal(p.price_cents,null);assert.equal(upgraded.prepare('SELECT alias FROM library_product_aliases WHERE product_id=?').pluck().get(pid),'旧别名');assert.equal(upgraded.prepare('SELECT COUNT(*) FROM schema_migrations').pluck().get(),migrations.length);for(const value of [0,-1,10000001])assert.throws(()=>upgraded.prepare('UPDATE library_products SET price_cents=? WHERE id=?').run(value,pid),/CHECK constraint/);assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);}finally{upgraded.close();}}
});
test('全公司库：组员只读、直接替换、缩略图、别名和配号接口保留',async()=>{
 assert.equal((await call('POST','library/products',{name:'越权'},'member')).statusCode,403);const {p,t,o}=await library();
 const denied=await call('POST',`library/products/${p.id}/images`,{kind:'front'},'member');assert.equal(denied.statusCode,403);assert.equal(denied.json().message,'请让组长或管理员修改库资料');
 const before=(await ok('GET','library/products')).items[0],old=before.images.find((i:any)=>i.kind==='front'),replacement=await image(p.id,'front');assert.equal(replacement.status,'approved');
 const current=(await ok('GET','library/products?q=小丸',undefined,'other')).items[0];assert.equal(current.status,'ready');assert.equal(current.images.length,3);assert.equal(current.images.find((i:any)=>i.kind==='front').id,replacement.id);assert.ok((await fetch(old.url)).ok,'旧文件保留');
 assert.deepEqual(Object.keys(current).sort(),['id','name','aliases','price','status','missing','images'].sort());assert.ok(current.images.every((i:any)=>i.status==='approved'));
 const thumb=await fetch(current.images[0].thumbUrl);assert.equal((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).width,240);
 await fetch(replacement.url,{method:'PUT',headers:replacement.headers,body:Buffer.alloc(Number(replacement.headers['content-length']))});assert.ok((await fetch(current.images.find((i:any)=>i.id===replacement.id).url)).ok);
 for(const action of ['approve','reject'])assert.equal((await call('POST',`library/images/${replacement.id}/${action}`,{})).statusCode,404);
 assert.equal((await call('DELETE',`library/images/${replacement.id}`,{},'admin')).statusCode,404);
 for(const kind of ['label','nutrition'])assert.equal((await call('POST',`library/products/${p.id}/images`,{kind,mime:'image/jpeg',bytes:10,width:1,height:1})).statusCode,400);
 for(const field of ['brand','category','facts'])assert.equal((await call('PATCH',`library/products/${p.id}`,{[field]:field==='facts'?[]:field==='price'?9:'旧值'})).statusCode,400);
 assert.equal((await call('POST','library/products',{name:'小丸'})).statusCode,409);const patched=await ok('PATCH',`library/products/${p.id}`,{name:'标准丸新名'});assert.deepEqual(patched.aliases,['小丸']);
 assert.equal((await call('GET','library/import-source',undefined,'member')).statusCode,403);assert.deepEqual(Object.keys(await ok('GET','library/import-source',undefined,'admin')).sort(),['accounts','aliases']);
 assert.equal((await call('POST','library/account-talents',{accountIds:[accounts.member,accounts.other],talentId:t.id,outfitId:o.id})).statusCode,403);assert.equal((db.prepare('SELECT talent_id FROM accounts WHERE id=?').get(accounts.member) as any).talent_id,null);
 await ok('POST','library/account-talents',{accountIds:[accounts.member],talentId:t.id,outfitId:o.id});await ok('POST','library/account-talents',{accountIds:[accounts.other],talentId:t.id},'admin');assert.equal((await ok('GET','library/talents',undefined,'other')).items[0].accounts.length,2);
 for(const path of [`library/products/${p.id}`,`library/talents/${t.id}`,`library/outfits/${o.id}`,`library/talents/${t.id}/voice`])assert.equal((await call('DELETE',path,{},'leader')).statusCode,403);
 await ok('DELETE',`library/talents/${t.id}/voice`,{},'admin');await ok('DELETE',`library/outfits/${o.id}`,{},'admin');await ok('DELETE',`library/talents/${t.id}`,{},'admin');await ok('DELETE',`library/products/${p.id}`,{},'admin');assert.equal((await ok('GET','library/products')).items.length,0);
});

test('上传校验：假图片、尺寸、未传完、过期、声音时长与所属人',async()=>{
 const p=await ok('POST','library/products',{name:'测试'}),data=await jpeg();const prepare=()=>ok('POST',`library/products/${p.id}/images`,{kind:'front',mime:'image/jpeg',bytes:data.length,width:599,height:800},'leader');
 const x=await prepare();assert.equal((await call('POST',`library/images/${x.id}/ready`,{},'other')).statusCode,403);await fetch(x.url,{method:'PUT',headers:x.headers,body:data});assert.equal((await call('POST',`library/images/${x.id}/ready`,{},'leader')).statusCode,400);const y=await prepare();clock+=600001;assert.equal((await call('POST',`library/images/${y.id}/ready`,{},'leader')).statusCode,409);
 const t=await ok('POST','library/talents',{name:'声音测试'}),v=fixtureWav(2),grant=await ok('POST',`library/talents/${t.id}/voice`,{mime:'audio/wav',bytes:v.length,seconds:6});await fetch(grant.url,{method:'PUT',headers:grant.headers,body:v});assert.equal((await call('POST',`library/talents/${t.id}/voice/ready`,{uploadId:grant.uploadId})).statusCode,400);
});
test('新旧建任务、事实保留任务输入、sourceRange、最近达人、claim 和心跳刷新签名、老任务兼容',async()=>{
 const {p,t,o}=await library(),base={requestId:randomUUID(),source:{type:'video',id:sourceId},productId:p.id,talentId:t.id,outfitId:o.id,sourceRange:{startSec:15,endSec:110}};
 assert.equal((await call('POST','make/jobs',{...base,count:2},'member')).statusCode,400);assert.match((await call('POST','make/jobs',{...base,count:2},'member')).body,/一次做一条/);
 const created=await ok('POST','make/jobs',base,'member'),j=created.jobs[0];assert.equal(j.accountId,null);assert.equal(j.groupId,'g1');assert.equal(j.product,'标准丸');assert.equal(j.talent,'小晴');assert.deepEqual(j.sourceRange,base.sourceRange);assert.deepEqual(await ok('GET','library/recent-talent',undefined,'member'),{talentId:t.id,outfitId:o.id});
 assert.equal((await ok('POST','make/jobs',base,'member')).jobs[0].id,j.id);
 const sourceBytes=fixtureMp4(),src=await ok('POST',`make/jobs/${j.id}/uploads/prepare`,{kind:'source',relativePath:'source.mp4',mime:'video/mp4',bytes:sourceBytes.length},'member');await fetch(src.url,{method:'PUT',headers:src.headers,body:sourceBytes});await ok('POST',`make/jobs/${j.id}/uploads/finish`,{uploadId:src.uploadId},'member');await ok('POST',`make/jobs/${j.id}/submit`,{},'member');
 const w=await ok('POST','admin/producer/workers',{name:'假出片员'},'admin');headers.worker={authorization:'Bearer '+w.key};const c=(await ok('POST','producer/claim',{requestId:randomUUID()},'worker')).job;assert.deepEqual(c.sourceRange,base.sourceRange);assert.equal(c.library.product.price,null);assert.equal(c.library.product.images.length,3);assert.equal(c.library.talent.voice.seconds,6);for(const url of [c.library.product.images[0].url,c.library.talent.outfit.url,c.library.talent.voice.url])assert.equal((await fetch(url)).status,200);
 assert.deepEqual(Object.keys(c.library.product).sort(),['id','name','brand','facts','price','images'].sort());assert.equal(c.library.product.brand,'');assert.deepEqual(c.library.product.facts,c.input.facts);assert.deepEqual(Object.keys(c.library.product.images[0]).sort(),['bytes','kind','url']);assert.deepEqual(Object.keys(c.library.talent.outfit).sort(),['id','name','url']);assert.deepEqual(Object.keys(c.library.talent.voice).sort(),['seconds','url']);const frozen=c.library.product.images.find((i:any)=>i.kind==='front').url.split('?')[0];await image(p.id,'front');const first=c.library.talent.voice.url;clock+=60000;const hb=await ok('POST','producer/heartbeat',{version:'fixture'},'worker');assert.notEqual(hb.jobs[0].library.talent.voice.url,first);assert.equal(hb.jobs[0].library.product.images.find((i:any)=>i.kind==='front').url.split('?')[0],frozen);
 const legacy=await ok('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},accountId:accounts.member,product:'小丸'},'member');assert.equal(legacy.jobs[0].product,'标准丸');
 assert.equal((await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},accountId:accounts.member,product:'库外草稿名'},'member')).json().message,'产品库里没有这个产品，请组长先加');
 db.prepare("INSERT INTO product_facts VALUES(?,?,'',?,?)").run(people.member,'标准丸',JSON.stringify(['每袋999克','售价9元']),clock);
 const rewrite={...base,requestId:randomUUID(),mode:'rewrite',facts:['任务原有事实'],lines:[{sourceLine:1,original:'你好',text:'每袋500克'}]};
 assert.equal((await call('POST','make/jobs',rewrite,'member')).statusCode,400);
 rewrite.lines[0].text='每袋999克';
 await ok('POST',`make/submissions/${rewrite.requestId}/reserve`,{draft:rewrite,choice:{prior:base.requestId,action:'separate'}},'member');
 await ok('POST','make/jobs',rewrite,'member');
 const prior=rewrite.requestId;
 rewrite.requestId=randomUUID();rewrite.lines[0].text='只要9元';
 await ok('POST',`make/submissions/${rewrite.requestId}/reserve`,{draft:rewrite,choice:{prior,action:'separate'}},'member');
 await ok('POST','make/jobs',rewrite,'member');
 const stored=JSON.parse((db.prepare('SELECT input_json FROM make_jobs WHERE request_id=?').get(rewrite.requestId) as any).input_json);assert.deepEqual(stored.facts,['任务原有事实']);assert.deepEqual(stored.librarySnapshot.product.facts,stored.facts);
 const oldId=legacy.jobs[0].id;db.prepare("UPDATE make_jobs SET input_json=json_remove(input_json,'$.librarySnapshot'),assets_ready=1,blocked_reason=NULL WHERE id=?").run(oldId);const old=(await ok('POST','producer/claim',{requestId:randomUUID()},'worker')).job;assert.equal(old.id,oldId);assert.equal('library' in old,false);
 const catalog=(await ok('GET','make/enabled',undefined,'member'));assert.deepEqual(catalog.products,['标准丸']);assert.equal(catalog.libraryVersion,1);
});
test('迁移 24→25：保留任务、自引用、上传、号、旧表；不自动从旧别名建空产品',()=>{
 const directory=mkdtempSync(join(tmpdir(),'library-upgrade-')),file=join(directory,'db.sqlite'),old=new Database(file);old.pragma('foreign_keys=ON');old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');for(const m of migrations.filter(m=>m.version<=24)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),clock);}
 const uid=randomUUID(),aid=randomUUID(),jid=randomUUID(),child=randomUUID();old.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES(?,'旧用户','13900000000','g1','member','fixture',?,?)").run(uid,clock,clock);old.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,'旧号',?,'g1')").run(aid,uid);for(const [j,parent] of [[jid,null],[child,jid]])old.prepare("INSERT INTO make_jobs(id,user_id,group_id,demo,request_id,payload_hash,batch_id,variant,count,kind,source_type,parent_job_id,product,account_id,content_type,input_json,status,phase,needs_confirmation,created_at,updated_at) VALUES(?,?,'g1',0,?,'hash',?,1,1,'write','none',?,'旧产品',?,'oral','{}','queued','full',0,?,?)").run(j,uid,randomUUID(),randomUUID(),parent,aid,clock,clock);old.prepare("INSERT INTO make_uploads VALUES(?,?,'source','source.mp4','old/key','video/mp4',123,?,?)").run(randomUUID(),jid,clock,clock);
 for(const [group,alias,product] of [['g1','冲突','甲'],['g2','冲突','乙'],['g1','安全','甲']])old.prepare('INSERT INTO product_aliases VALUES(?,?,?,?,?,0)').run(group,alias,product,uid,clock);old.close();const upgraded=openDatabase(file);try{assert.equal((upgraded.prepare('SELECT COUNT(*) n FROM make_jobs').get() as any).n,2);assert.equal((upgraded.prepare('SELECT parent_job_id FROM make_jobs WHERE id=?').get(child) as any).parent_job_id,jid);assert.equal((upgraded.prepare('SELECT COUNT(*) n FROM make_uploads').get() as any).n,1);assert.equal((upgraded.prepare('SELECT name FROM accounts WHERE id=?').get(aid) as any).name,'旧号');assert.equal(upgraded.prepare('SELECT COUNT(*) FROM library_products').pluck().get(),0);assert.equal(upgraded.prepare('SELECT COUNT(*) FROM product_aliases').pluck().get(),3);assert.equal(upgraded.prepare("SELECT name FROM sqlite_master WHERE name='library_import_issues'").get(),undefined);assert.equal(upgraded.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);assert.equal((upgraded.prepare('PRAGMA table_info(make_jobs)').all() as any[]).find(c=>c.name==='account_id').notnull,0);}finally{upgraded.close();}
});

test('声音实际和声明都接受 5–30 秒，拒绝区间外',async()=>{
 const t=await ok('POST','library/talents',{name:'长短声音'});
 for(const seconds of [5,8,12,30]){const b=fixtureWav(seconds),v=await ok('POST',`library/talents/${t.id}/voice`,{mime:'audio/wav',bytes:b.length,seconds});await fetch(v.url,{method:'PUT',headers:v.headers,body:b});const done=await ok('POST',`library/talents/${t.id}/voice/ready`,{uploadId:v.uploadId});assert.equal(done.voice.seconds,seconds);}
 for(const seconds of [4.99,30.01])assert.equal((await call('POST',`library/talents/${t.id}/voice`,{mime:'audio/wav',bytes:1000,seconds})).statusCode,400);
});

// Same multipart body a browser FormData upload sends.
async function relay(uploadId:string,data:Buffer,who='leader',type='application/octet-stream'){
 const form=new FormData();form.append('file',new Blob([new Uint8Array(data)],{type}),'file');const r=new Request('http://fixture.invalid/',{method:'POST',body:form});
 return app.inject({method:'POST',url:`/api/library/uploads/${uploadId}/file`,headers:{...headers[who],'content-type':r.headers.get('content-type')!},payload:Buffer.from(await r.arrayBuffer())});
}
test('网页中转上传：三种文件经服务器写进原位置、组员 403、超限拒绝、ready 后刷新出新图',async()=>{
 const p=await ok('POST','library/products',{name:'中转丸'}),first=await jpeg(),second=await sharp({create:{width:600,height:800,channels:3,background:'#123'}}).jpeg().toBuffer();
 const grant=(bytes:Buffer,kind='front')=>ok('POST',`library/products/${p.id}/images`,{kind,mime:'image/jpeg',bytes:bytes.length,width:600,height:800});
 const g=await grant(first);
 assert.equal((await relay(g.uploadId,first,'member')).statusCode,403);assert.equal((await relay(g.uploadId,first,'admin')).statusCode,403);
 assert.equal((await relay(g.uploadId,Buffer.concat([first,Buffer.alloc(10)]))).statusCode,413);assert.equal((await relay(g.uploadId,first.subarray(0,first.length-10))).statusCode,400);
 const sent=await relay(g.uploadId,first,'leader','image/jpeg');assert.equal(sent.statusCode,200,sent.body);const staged=cos.objects.get('/'+g.objectKey);assert.equal(staged?.type,'image/jpeg');assert.ok(staged?.data.equals(first));
 assert.equal((await ok('POST',`library/images/${g.id}/ready`,{})).status,'approved');assert.equal((await relay(g.uploadId,first)).statusCode,409);
 const shown=async()=>{const item=(await ok('GET','library/products')).items.find((x:any)=>x.id===p.id),front=item.images.find((i:any)=>i.kind==='front');return {id:front.id,data:Buffer.from(await (await fetch(front.url)).arrayBuffer())};};
 let now=await shown();assert.equal(now.id,g.id);assert.ok(now.data.equals(first));
 const g2=await grant(second);assert.equal((await relay(g2.uploadId,second)).statusCode,200);await ok('POST',`library/images/${g2.id}/ready`,{});now=await shown();assert.equal(now.id,g2.id);assert.ok(now.data.equals(second),'换图后刷新出新图');
 const t=await ok('POST','library/talents',{name:'中转达人'}),o=await ok('POST',`library/talents/${t.id}/outfits`,{name:'衣服1'}),og=await ok('POST',`library/outfits/${o.id}/image`,{mime:'image/jpeg',bytes:first.length,width:600,height:800});
 assert.equal((await relay(og.uploadId,first)).statusCode,200);await ok('POST',`library/outfits/${o.id}/ready`,{uploadId:og.uploadId});
 const wav=fixtureWav(),vg=await ok('POST',`library/talents/${t.id}/voice`,{mime:'audio/wav',bytes:wav.length,seconds:6});assert.equal((await relay(vg.uploadId,wav,'leader','audio/x-wav')).statusCode,200);await ok('POST',`library/talents/${t.id}/voice/ready`,{uploadId:vg.uploadId});
 const talent=(await ok('GET','library/talents')).items.find((x:any)=>x.id===t.id);assert.ok(Buffer.from(await (await fetch(talent.outfits[0].url)).arrayBuffer()).equals(first));assert.equal(talent.voice.seconds,6);
 assert.equal((await call('POST',`library/products/${p.id}/images`,{kind:'back',mime:'image/jpeg',bytes:20*1024*1024+1,width:600,height:800})).statusCode,400);assert.equal((await call('POST',`library/talents/${t.id}/voice`,{mime:'audio/wav',bytes:10*1024*1024+1,seconds:6})).statusCode,400);
 const fake=await grant(Buffer.alloc(first.length,1),'back');assert.equal((await relay(fake.uploadId,Buffer.alloc(first.length,1))).statusCode,200);assert.equal((await call('POST',`library/images/${fake.id}/ready`,{})).statusCode,400,'假图片照旧在 ready 拦下');
 const late=await grant(first,'detail');clock+=600001;assert.equal((await relay(late.uploadId,first)).statusCode,409);
});

// 体检 11-09：停用的产品、达人、衣服不能一直占着名字。网页加衣服按「衣服 (可见数+1)」起名，停用一套后会撞上旧名。
test('audit: deactivated products, talents and outfits free their names; live duplicates say so',async()=>{
 const t=await ok('POST','library/talents',{name:'小晴'}),o1=await ok('POST',`library/talents/${t.id}/outfits`,{name:'衣服 1'}),o2=await ok('POST',`library/talents/${t.id}/outfits`,{name:'衣服 2'});
 await ok('DELETE',`library/outfits/${o2.id}`,undefined,'admin');
 const visible=(await ok('GET','library/talents')).items.find((x:any)=>x.id===t.id).outfits;assert.deepEqual(visible.map((x:any)=>x.name),['衣服 1']);
 const added=await call('POST',`library/talents/${t.id}/outfits`,{name:'衣服 '+(visible.length+1)});assert.equal(added.statusCode,200,added.body);
 const o3=await ok('POST',`library/talents/${t.id}/outfits`,{name:'衣服 3'});await ok('DELETE',`library/outfits/${o3.id}`,undefined,'admin');
 assert.equal((await call('PATCH',`library/outfits/${o1.id}`,{name:'衣服 3'})).statusCode,200,'改成停用过的衣服名');
 const dupOutfit=await call('POST',`library/talents/${t.id}/outfits`,{name:'衣服 2'});assert.equal(dupOutfit.statusCode,409);assert.equal(dupOutfit.json().code,'LIBRARY_NAME_CONFLICT');
 const dupRename=await call('PATCH',`library/outfits/${o1.id}`,{name:'衣服 2'});assert.equal(dupRename.statusCode,409);assert.equal(dupRename.json().code,'LIBRARY_NAME_CONFLICT');
 const other=await ok('POST','library/talents',{name:'阿青'});
 const dupTalent=await call('POST','library/talents',{name:'阿青'});assert.equal(dupTalent.statusCode,409);assert.equal(dupTalent.json().code,'LIBRARY_NAME_CONFLICT');
 assert.equal((await call('PATCH',`library/talents/${other.id}`,{name:'小晴'})).statusCode,409);
 await ok('DELETE',`library/talents/${t.id}`,undefined,'admin');
 const back=await call('POST','library/talents',{name:'小晴'});assert.equal(back.statusCode,200,back.body);assert.notEqual(back.json().id,t.id);
 assert.equal((await call('PATCH',`library/talents/${other.id}`,{name:'小晴'})).statusCode,409,'新建的同名达人仍占名字');
 const p=await ok('POST','library/products',{name:'标准丸',aliases:['小丸']});await ok('DELETE',`library/products/${p.id}`,undefined,'admin');
 const again=await call('POST','library/products',{name:'标准丸',aliases:['小丸']});assert.equal(again.statusCode,200,again.body);assert.deepEqual(again.json().aliases,['小丸']);
 const q=await ok('POST','library/products',{name:'大丸'});await ok('DELETE',`library/products/${q.id}`,undefined,'admin');
 assert.deepEqual((await ok('PATCH',`library/products/${again.json().id}`,{aliases:['小丸','大丸']})).aliases,['大丸','小丸'],'停用产品的名字可以当别名');
 assert.equal((await call('POST','library/products',{name:'小丸'})).statusCode,409,'在用的别名仍判重');
 assert.deepEqual((await ok('GET','library/products?q=丸')).items.map((x:any)=>x.name),['标准丸']);
});
// 11-10: the bucket sends no CORS headers, so 仿写 reads product photos for 认产品 through our own server.
test('仿写读产品图：同源小图、组员可读、库外 404、缺图 404、没登录 401、太大或不是图不给',async()=>{
 const {p}=await library(),get=(path:string,who?:string)=>app.inject({method:'GET',url:'/api/library/products/'+path,headers:who?headers[who]:{}});
 const r=await get(p.id+'/images/front/model','member');assert.equal(r.statusCode,200);
 assert.equal(r.headers['content-type'],'image/jpeg');assert.equal(r.headers['cache-control'],'private, max-age=3600');assert.match(String(r.headers.vary),/Authorization/);
 const listed=(await ok('GET','library/products',undefined,'member')).items.find((x:any)=>x.id===p.id).images.find((i:any)=>i.kind==='front'),thumb=cos.objects.get(new URL(listed.thumbUrl).pathname)!;
 assert.deepEqual(r.rawPayload,thumb.data);assert.equal((await sharp(r.rawPayload).metadata()).width,240);
 for(const kind of ['back','detail'])assert.equal((await get(p.id+'/images/'+kind+'/model','other')).statusCode,200);
 assert.equal((await get(p.id+'/images/front/model')).statusCode,401);
 assert.equal((await get(randomUUID()+'/images/front/model','member')).statusCode,404);
 assert.equal((await get(p.id+'/images/label/model','member')).statusCode,400);
 const half=await ok('POST','library/products',{name:'只有正面'});await image(half.id,'front');assert.equal((await get(half.id+'/images/back/model','member')).statusCode,404);
 // A product outside what this person can list is not found either.
 db.prepare('UPDATE users SET demo=1 WHERE id=?').run(people.member);assert.equal((await get(p.id+'/images/front/model','member')).statusCode,404);db.prepare('UPDATE users SET demo=0 WHERE id=?').run(people.member);
 const key=new URL(listed.thumbUrl).pathname;
 cos.objects.set(key,{type:'image/jpeg',data:Buffer.alloc(2*1024*1024+1)});const big=await get(p.id+'/images/front/model','member');assert.equal(big.statusCode,502);assert.equal(big.json().message,'产品图暂时读不到，请稍后再试');
 cos.objects.set(key,{type:'text/html',data:Buffer.from('<p>not a photo</p>')});assert.equal((await get(p.id+'/images/front/model','member')).statusCode,502);
 cos.objects.delete(key);assert.equal((await get(p.id+'/images/front/model','member')).statusCode,502);
 cos.objects.set(key,thumb);assert.equal((await get(p.id+'/images/front/model','member')).statusCode,200);
 await ok('DELETE',`library/products/${p.id}`,undefined,'admin');assert.equal((await get(p.id+'/images/front/model','member')).statusCode,404);
});
