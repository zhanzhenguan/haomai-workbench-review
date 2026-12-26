import {permissionFlags} from '../../src/server/auth/permission-flags';
import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,copyFileSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {openDatabase,migrations} from '../../src/server/db';
import {createSession} from '../../src/server/auth/auth';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {PRODUCER_LEASE,sweepProducerLeases} from '../../src/server/modules/producer/producer-jobs';
import {noPriceCallToAction} from '../../src/server/modules/clone/clone-facts';
import {readClonePriceReview} from '../../src/server/modules/clone/clone-price-review';
import {fakeVideoCos,fixtureMp4} from '../helpers/video-preview-fake-cos.js';
import sharp from 'sharp';
import {fixedIntroForVideo} from '../../src/server/modules/intro/intro-talent';

let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,cos:Awaited<ReturnType<typeof fakeVideoCos>>,clock:number;
let people:Record<string,string>,accounts:Record<string,string>,headers:Record<string,Record<string,string>>,sourceId:string;
let testConfig:ReturnType<typeof readConfig>;
test('checkpoint paths round-trip through local HTTP, opaque object keys and render claim',async()=>{
 const j=await create();await submit(j);await worker();const plan=await claim();
 let origin='';
 for(let attempt=0;attempt<100;attempt++){
  try{origin=await app.listen({host:'127.0.0.1',port:19000+Math.floor(Math.random()*1000)});break;}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EADDRINUSE')throw e;}
 }
 assert.ok(origin,'local test port available');
 const accepted=['hypit.runtime.json','runtime-provider/libtv/scripts/LICENSE.sherpa-onnx','runtime-provider/libtv/src/models.js.bak-20261114-claude-480p','.hypit/cache/no-extension','dir.with.dots/README','..cache/config','a'.repeat(220)];
 for(const relativePath of accepted){
  const response=await fetch(origin+'/api/producer/jobs/'+j.id+'/uploads/prepare',{method:'POST',headers:{...headers.worker,'content-type':'application/json'},body:JSON.stringify({leaseToken:plan.leaseToken,kind:'checkpoint',relativePath,mime:'application/octet-stream',bytes:1})});
  const body=await response.json();
  assert.equal(response.status,200,relativePath);
  assert.match(body.objectKey,new RegExp('^make/'+j.id+'/steps/[a-f0-9-]{36}\\.[A-Za-z0-9]{1,8}$'));
  assert.equal((await fetch(body.url,{method:'PUT',headers:body.headers,body:'x'})).status,200);
  assert.equal((await call('POST','producer/jobs/'+j.id+'/uploads/finish',{leaseToken:plan.leaseToken,uploadId:body.uploadId},'worker')).statusCode,200);
 }
 for(const relativePath of ['../x','a/./b','/abs','a//b','中文','a\\b','a/../b','a/','.', '..','C:/abs','a\n','a'.repeat(221)]){
  const r=await call('POST','producer/jobs/'+j.id+'/uploads/prepare',{leaseToken:plan.leaseToken,kind:'checkpoint',relativePath,mime:'application/octet-stream',bytes:1},'worker');
  assert.equal(r.statusCode,400,relativePath);assert.equal(r.json().code,'VALIDATION');
  assert.ok(r.json().fields.some((f:any)=>f.path==='relativePath'));
 }
 assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:plan.leaseToken,sequence:1,progress},'worker')).statusCode,200);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/wait-lines',{leaseToken:plan.leaseToken},'worker')).statusCode,200);
 assert.equal((await call('POST','make/jobs/'+j.id+'/confirm-lines',{},'leader')).statusCode,200);
 const render=await claim();assert.equal(render.phase,'render');
 assert.deepEqual(render.confirmedLines,progress.lines);
 assert.deepEqual(render.input.lines,progress.lines);
 assert.match(render.confirmedLinesVersion,/^[0-9a-f]{64}$/);
 assert.deepEqual(render.assets.filter((a:any)=>a.kind==='checkpoint').map((a:any)=>a.relativePath).sort(),accepted.sort());
 for(const asset of render.assets.filter((a:any)=>a.kind==='checkpoint'))assert.equal(await (await fetch(asset.url)).text(),'x');
});
const progress={stage:'写台词',shotCount:1,currentShot:0,shots:[{index:1,start:0,end:2,originalFrameUrl:null,frameUrl:null,previewUrl:null}],lines:[{index:1,original:'你好',text:'你好'}],coverUrl:null};
const subtitles={format:'haomai.word-subtitles@1',timebase:'seconds',text:'你好',lines:[{text:'你好',start:0,end:1,words:[{text:'你',start:0,end:.5},{text:'好',start:.5,end:1}]}]};
beforeEach(async()=>{
 clock=Date.parse('2026-11-06T15:30:00+08:00');db=openDatabase(':memory:');cos=await fakeVideoCos();
 const config=readConfig({SESSION_SECRET:'fixture-producer-session-secret-00000000',COOKIE_SECURE:'false'});config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fake-id',secretKey:'fake-cos',cdnKey:'fake-cdn'};
 testConfig=config;
 db.prepare("INSERT INTO library_products(id,name,created_at,updated_at) VALUES(?,'测试产品',?,?)").run(randomUUID(),clock,clock);
 db.prepare("INSERT INTO library_products(id,name,created_at,updated_at) VALUES(?,'新产品',?,?)").run(randomUUID(),clock,clock);
 people={};accounts={};headers={};
 for(const [i,key] of ['member','peer','leader','other','otherLeader','admin'].entries()){
  const uid=randomUUID(),group=key==='admin'?null:key.startsWith('other')?'g2':'g1',role=key==='admin'?'admin':key.toLowerCase().includes('leader')?'leader':'member';people[key]=uid;
  db.prepare('INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,\'fixture-only\',0,?,?)').run(uid,key,'1380000000'+i,group,role,clock,clock);
  const session=createSession(db,config,uid,'token',clock,key);headers[key]={authorization:'Bearer '+session.token,'x-device-id':key};
  if(group){const aid=randomUUID();accounts[key]=aid;db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)').run(aid,key,uid,group);}
 }
 sourceId=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,status,submitted_at,updated_at) VALUES(?,'talk',?,?,'测试产品','你好','ready',?,?)").run(sourceId,people.other,accounts.other,clock,clock);
 // Normal cross-group cloning starts from a company-ranked source.
 db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,shares,captured_at,match_method) VALUES(?,?,?,'public-source-fixture','公开榜单原片',?,1000,6,?,'publication')").run(randomUUID(),accounts.other,sourceId,clock-1,clock-1);
 app=await buildApp({db,config,now:()=>clock,staticFiles:false});
});
afterEach(async()=>{await app.close();await cos.close();db.close();});
const call=(method:string,url:string,payload?:object,who='member')=>app.inject({method:method as any,url:'/api/'+url,payload,headers:headers[who]});
test('security: private video IDs cannot be used to publish another group\'s source metadata',async()=>{
 const privateId=randomUUID();
 db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES(?,'talk',?,'private product','private unpublished script','ready',?,?)").run(privateId,people.other,clock,clock);
 for(const who of ['member','peer','leader']){
  const result=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:privateId},product:'测试产品',accountId:accounts[who]},who);
  assert.equal(result.statusCode,403);
  assert.equal(result.json().code,'MAKE_SOURCE_SCOPE');
  assert.equal((await call('GET','make/source-count?type=video&id='+privateId,undefined,who)).statusCode,403);
 }
 assert.equal((db.prepare('SELECT count(*) n FROM make_jobs WHERE source_id=?').get(privateId) as any).n,0);
 const own=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:privateId},product:'测试产品',accountId:accounts.other},'other');
 assert.equal(own.statusCode,200);
 // Explicit company sharing and the owner's own videos still work.
 assert.equal((await call('GET','make/source-count?type=video&id='+sourceId)).statusCode,200);
});
async function create(overrides:object={},who='member'){
 const r=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts[who],...overrides},who);assert.equal(r.statusCode,200,r.body);return r.json().jobs[0];
}
const reserve=(requestId:string,choice?:{action:'separate'|'replace';prior:string},who='member',draft:object={})=>
 call('POST','make/submissions/'+requestId+'/reserve',{draft:{requestId,source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts[who],...draft},choice},who);
async function createSeparate(requestId=randomUUID()){
 const check=(await reserve(requestId)).json();
 if(check.conflict)assert.deepEqual((await reserve(requestId,{action:'separate',prior:check.conflict.prior})).json(),{ok:true});
 return create({requestId});
}
const storedKey=(key:string)=>db.prepare('SELECT COALESCE(stored_key,object_key) FROM make_uploads WHERE object_key=?').pluck().get(key) as string;
async function upload(jobId:string,kind:string,path:string,data:Buffer|string,mime:string,worker?:any,who='member'){
 const prefix=worker?'producer':'make',token=worker?{leaseToken:worker.leaseToken}:{};
 const body=mime==='video/mp4'&&typeof data==='string'?fixtureMp4(data):mime==='image/jpeg'&&typeof data==='string'
   ?await sharp({create:{width:16,height:16,channels:3,background:'orange'}}).jpeg().toBuffer():Buffer.from(data);
 const r=await call('POST',prefix+'/jobs/'+jobId+'/uploads/prepare',{...token,kind,relativePath:path,mime,bytes:body.length},worker?'worker':who);assert.equal(r.statusCode,200,r.body);const p=r.json();
 if(!p.uploaded){const put=await fetch(p.url,{method:'PUT',headers:p.headers,body});assert.equal(put.status,200);}
 const done=await call('POST',prefix+'/jobs/'+jobId+'/uploads/finish',{...token,uploadId:p.uploadId},worker?'worker':who);assert.equal(done.statusCode,200,done.body);return p;
}
async function submit(j:any,who='member'){
 await upload(j.id,'source','source.mp4','fake mp4','video/mp4',undefined,who);
 for(let i=0;i<3;i++)await upload(j.id,'product','product-'+i+'.jpg','fake product '+i,'image/jpeg',undefined,who);
 const r=await call('POST','make/jobs/'+j.id+'/submit',{},who);assert.equal(r.statusCode,200,r.body);
}
async function worker(){const r=await call('POST','admin/producer/workers',{name:'假出片员'},'admin');assert.equal(r.statusCode,200,r.body);headers.worker={authorization:'Bearer '+r.json().key};return r.json();}
async function claim(generationProtocol?:1){const r=await call('POST','producer/claim',{requestId:randomUUID(),generationProtocol},'worker');assert.equal(r.statusCode,200,r.body);return r.json().job;}
async function finish(j:any){
 const video=await upload(j.id,'video','clean.mp4','fake clean movie','video/mp4',j),sub=await upload(j.id,'subtitles','subtitles.json',JSON.stringify(subtitles),'application/json',j),cover=await upload(j.id,'cover','cover.jpg','fake cover','image/jpeg',j);
 const r=await call('POST','producer/jobs/'+j.id+'/finish',{leaseToken:j.leaseToken,videoKey:video.objectKey,subtitlesKey:sub.objectKey,coverKey:cover.objectKey,subtitleBurned:false,estimatedPoints:123,actualPoints:null,elapsedMs:1200,quality:{machine:'fixture'},retries:{s1:0}},'worker');assert.equal(r.statusCode,200,r.body);return {video,sub,cover};
}

for(const resolution of [undefined,'480P','720P'])test('clone resolution is stored and delivered: '+(resolution||'default'),async()=>{
 const expected=resolution||'720P',j=await create(resolution?{resolution}:{});
 assert.equal(j.resolution,expected);
 const stored=JSON.parse((db.prepare('SELECT input_json FROM make_jobs WHERE id=?').get(j.id) as any).input_json);
 assert.equal(stored.resolution,expected);
 assert.equal((await call('GET','make/jobs/'+j.id)).json().resolution,expected);
 assert.equal((await call('GET','make/jobs')).json().items.find((x:any)=>x.id===j.id).resolution,expected);
 await submit(j);await worker();const task=await claim();
 assert.equal(task.resolution,expected);assert.equal(task.input.resolution,expected);
 const heartbeat=await call('POST','producer/heartbeat',{version:'resolution-test'},'worker');
 assert.equal(heartbeat.statusCode,200,heartbeat.body);assert.equal(heartbeat.json().jobs[0].input.resolution,expected);
});

test('pre-upgrade stored jobs without resolution still deliver 720P',async()=>{
 const j=await create();db.prepare("UPDATE make_jobs SET input_json=json_remove(input_json,'$.resolution') WHERE id=?").run(j.id);
 assert.equal((await call('GET','make/jobs/'+j.id)).json().resolution,'720P');
 await submit(j);await worker();const task=await claim();assert.equal(task.resolution,'720P');assert.equal(task.input.resolution,'720P');
});

test('invalid clone resolutions are rejected without creating a job',async()=>{
 for(const resolution of ['1080P','480p','720p','',null,480,{},['480P']]){
  const r=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member,resolution});
  assert.equal(r.statusCode,400,r.body);
 }
 assert.equal((db.prepare('SELECT count(*) n FROM make_jobs').get() as any).n,0);
});

for(const playVia of ['cos','default'] as const)test('producer media links honor playVia='+playVia+' in claim, light list and detail',async()=>{
 const storage=testConfig.videoStorage!,cdnOrigin='https://cdn.fixture.invalid';storage.cdnOrigin=cdnOrigin;
 if(playVia==='cos')storage.playVia='cos'; // The other case deliberately leaves the default undefined.
 const check=(value:string,key:string)=>{
  const url=new URL(value);assert.equal(url.origin,playVia==='cos'?cos.origin:cdnOrigin);assert.equal(url.pathname,'/'+storedKey(key));
  if(playVia==='cos'){
   for(const field of ['q-sign-algorithm','q-ak','q-sign-time','q-key-time','q-header-list','q-signature'])assert.ok(url.searchParams.has(field),'COS signature field: '+field);
   assert.equal(url.searchParams.get('q-sign-algorithm'),'sha1');assert.ok(!url.searchParams.has('sign'));assert.ok(!url.searchParams.has('t'));
  }else{
   assert.ok(url.searchParams.has('t'));assert.ok(url.searchParams.has('sign'));assert.ok(!url.searchParams.has('q-signature'));
  }
 };
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const claimed=await claim();
 assert.equal(claimed.id,j.id);assert.equal(claimed.assets.length,4);
 for(const asset of claimed.assets)check(asset.url,asset.objectKey);
 const jpeg=await sharp({create:{width:240,height:426,channels:3,background:'#729692'}}).jpeg().toBuffer();
 const thumb=await upload(j.id,'stage-thumb','link-check.jpg',jpeg,'image/jpeg',claimed);
 const p={...progress,stage:'拆原片',coverUrl:thumb.objectKey,shots:[{...progress.shots[0],originalFrameUrl:thumb.objectKey}],thumbnails:{original:[{index:1,key:thumb.objectKey}]}};
 const updated=await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:claimed.leaseToken,sequence:1,progress:p},'worker');assert.equal(updated.statusCode,200);
 const list=await call('GET','make/jobs?scope=mine');assert.equal(list.statusCode,200);
 const item=list.json().items.find((item:any)=>item.id===j.id);assert.equal(item.progress.card.frames.length,1);
 check(item.progress.card.frames[0].src,thumb.objectKey);check(item.progress.coverUrl,thumb.objectKey);
 const detail=await call('GET','make/jobs/'+j.id);assert.equal(detail.statusCode,200);
 check(detail.json().progress.shots[0].originalFrameUrl,thumb.objectKey);check(detail.json().progress.coverUrl,thumb.objectKey);
});

for(const price of [59,null])test('字幕验收核对真实报价和口播内容，忽略标点差异（到手价 '+price+'）',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 db.prepare("UPDATE library_products SET price_cents=? WHERE name='测试产品'").run(price===null?null:price*100);
 const j=await create();await submit(j);await worker();const c=await claim();
 const text=['每盒装有三块饼干。','我们一块儿去试试。','一块香皂能用一个月。','这块面料很软。',price===null?'59块。':'到手只要59块钱。'];
 const lines=text.map((line,index)=>({index:index+1,original:line,text:line}));
 const reported=await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence:1,progress:{...progress,lines}},'worker');assert.equal(reported.statusCode,200,reported.body);
 const captions=(segments:string[])=>{let t=0;return {format:'haomai.word-subtitles@1',timebase:'seconds',text:segments.join(''),lines:segments.map(seg=>{const words:any[]=[];for(const ch of seg){if(/[\p{L}\p{N}]/u.test(ch)||!words.length)words.push({text:ch,start:t,end:(t+=0.2)});else words[words.length-1].text+=ch;}return {text:seg,start:words[0].start,end:words[words.length-1].end,words};})};};
 const video=await upload(j.id,'video','clean.mp4','fake clean movie','video/mp4',c),cover=await upload(j.id,'cover','cover.jpg','fake cover','image/jpeg',c);
 const deliver=async(name:string,segments:string[])=>{const sub=await upload(j.id,'subtitles',name,JSON.stringify(captions(segments)),'application/json',c);return call('POST','producer/jobs/'+j.id+'/finish',{leaseToken:c.leaseToken,videoKey:video.objectKey,subtitlesKey:sub.objectKey,coverKey:cover.objectKey,subtitleBurned:false,estimatedPoints:1,actualPoints:null,elapsedMs:1,quality:{},retries:{}},'worker');};
 const wrongQuote=await deliver('wrong-quote.json',[...text.slice(0,-1),'到手只要39块。']);assert.equal(wrongQuote.statusCode,400);assert.equal(wrongQuote.json().code,'MAKE_QUOTE_PRICE');
 const changed=await deliver('changed.json',['每盒装有四块饼干。',...text.slice(1)]);assert.equal(changed.statusCode,409);assert.equal(changed.json().code,'MAKE_LINES_CHANGED');
 const commas=await deliver('commas.json',['每盒装有三块饼干，',...text.slice(1)]);assert.equal(commas.statusCode,200,commas.body);
 const detail=await call('GET','make/jobs/'+j.id,undefined,'leader');assert.equal(detail.statusCode,200,detail.body);
 assert.deepEqual(detail.json().progress.lines.map((line:{text:string})=>line.text),text);
 if(price===null)assert.match(detail.json().priceWarning,/第 5 句里的“块”可能是报价.*请组长核对/);
 else assert.equal(detail.json().priceWarning,undefined);
 assert.equal((await call('GET','make/jobs/'+j.id,undefined,'otherLeader')).json().priceWarning,undefined);
});
test('stage thumbnails enforce worker lease, actual JPEG dimensions/bytes and verified task ownership',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');const j=await create();await submit(j);await worker();const c=await claim();
 const jpeg=await sharp({create:{width:240,height:426,channels:3,background:'#729692'}}).jpeg().toBuffer();
 const base={kind:'stage-thumb',relativePath:'source-1.jpg',mime:'image/jpeg',bytes:jpeg.length};
 assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/prepare',base)).statusCode,403);
 for(const bad of [{...base,mime:'image/png'},{...base,relativePath:'x.png'},{...base,bytes:30*1024+1}])assert.equal((await call('POST','producer/jobs/'+j.id+'/uploads/prepare',{...bad,leaseToken:c.leaseToken},'worker')).statusCode,400);
 for(const [name,data] of [['invalid',Buffer.from('not JPEG')],['wrong-width',await sharp(jpeg).resize(239).jpeg().toBuffer()],['truncated',jpeg.subarray(0,Math.floor(jpeg.length/2))]] as const){
  const p=(await call('POST','producer/jobs/'+j.id+'/uploads/prepare',{...base,relativePath:name+'.jpg',bytes:data.length,leaseToken:c.leaseToken},'worker')).json();await fetch(p.url,{method:'PUT',headers:p.headers,body:data});const done=await call('POST','producer/jobs/'+j.id+'/uploads/finish',{uploadId:p.uploadId,leaseToken:c.leaseToken},'worker');assert.equal(done.statusCode,400,done.body);
 }
 const thumb=await upload(j.id,'stage-thumb','verified.jpg',jpeg,'image/jpeg',c);assert.match(thumb.objectKey,new RegExp('^make/'+j.id+'/thumbs/'));
 assert.equal(thumb.headers['cache-control'],'private, max-age=3600, immutable');assert.match(new URL(thumb.url).searchParams.get('q-header-list')!,/cache-control/);
 const full=await upload(j.id,'step','large.jpg',jpeg,'image/jpeg',c),pending=(await call('POST','producer/jobs/'+j.id+'/uploads/prepare',{...base,relativePath:'pending.jpg',leaseToken:c.leaseToken},'worker')).json();
 const update=(key:string,sequence=1)=>call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence,progress:{...progress,thumbnails:{original:[{index:1,key}]}}},'worker');
 for(const key of [full.objectKey,pending.objectKey,'make/other/thumbs/unknown.jpg'])assert.equal((await update(key)).statusCode,400);
 assert.equal((await update(thumb.objectKey)).statusCode,200);
 for(const original of [[{index:1,key:thumb.objectKey},{index:1,key:thumb.objectKey}],Array.from({length:9},(_,i)=>({index:i+1,key:thumb.objectKey}))])assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence:2,progress:{...progress,shotCount:9,thumbnails:{original}}},'worker')).statusCode,400);
 const other=await createSeparate();await submit(other);const second=await claim();assert.equal((await call('POST','producer/jobs/'+other.id+'/progress',{leaseToken:second.leaseToken,sequence:1,progress:{...progress,thumbnails:{original:[{index:1,key:thumb.objectKey}]}}},'worker')).statusCode,400);
 assert.equal((await call('POST','producer/jobs/'+other.id+'/uploads/prepare',{...base,leaseToken:c.leaseToken},'worker')).statusCode,409);
 clock+=PRODUCER_LEASE+1;assert.equal((await update(thumb.objectKey,2)).statusCode,409);
});

test('running light lists expose bounded real stage content only, keep image paths stable, and measure 1/3 job byte growth',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:3,confirmLines:false},'admin');await worker();
 const jpeg=await sharp({create:{width:240,height:426,channels:3,background:'#729692'}}).jpeg().toBuffer(),jobs:any[]=[],sizes:any[]=[];
 for(let n=0;n<3;n++){
  const j=await createSeparate();await submit(j);const c=await claim(),refs=[];for(let i=1;i<=8;i++){const t=await upload(j.id,'stage-thumb',i+'.jpg',jpeg,'image/jpeg',c);refs.push({index:i,key:t.objectKey});}
  jobs.push({j,c,refs});
 }
 const update=async(job:any,stage:string,sequence:number)=>{const p={...progress,stage,shotCount:8,currentShot:8,shots:[],lines:[{index:1,original:'原句',text:'第一句已经写好。'},{index:2,original:'原句',text:'这是最新写好的新台词，超过二十字的部分不要进轻列表。'},{index:3,original:'原句',text:'🍓'.repeat(25)}],thumbnails:{original:job.refs,rendered:[...job.refs.slice(1),job.refs[0]],coverKey:job.refs[0].key}};const r=await call('POST','producer/jobs/'+job.j.id+'/progress',{leaseToken:job.c.leaseToken,sequence,progress:p},'worker');assert.equal(r.statusCode,200,r.body);};
 let sequence=0;
 for(const stage of ['拆原片','写台词','出画面','合成']){
  for(const j of jobs)await update(j,stage,++sequence);
  const list=await call('GET','make/jobs?scope=mine'),body=list.json();
  for(const item of body.items){const card=item.progress.card;assert.ok(card);assert.ok(!('shots' in item.progress));assert.ok(!('lines' in item.progress));
   if(stage==='写台词'){assert.deepEqual(card.line,{index:3,original:'原句',text:'🍓'.repeat(20),changed:true});assert.ok(!card.lines);assert.ok(!card.frames);}
   else if(stage==='合成'){assert.equal(card.frames.length,8);assert.deepEqual(card.frames.map((f:any)=>f.index),[1,2,3,4,5,6,7,8]);assert.ok(!card.cover);}
   else {assert.equal(card.frames.length,8);assert.deepEqual(card.frames.map((f:any)=>f.index),stage==='出画面'?[2,3,4,5,6,7,8,1]:[1,2,3,4,5,6,7,8]);assert.ok(card.frames.every((f:any)=>new URL(f.src).pathname.includes('/thumbs/')));}
  }
  for(const count of [1,3]){const actual={...body,items:body.items.slice(0,count)},baseline=JSON.parse(JSON.stringify(actual));baseline.items.forEach((i:any)=>delete i.progress.card);const before=Buffer.byteLength(JSON.stringify(baseline)),after=Buffer.byteLength(JSON.stringify(actual));sizes.push({stage,runningJobs:count,beforeBytes:before,afterBytes:after,addedBytes:after-before,gzipNotUsed:true});}
  const same=await app.inject({method:'GET',url:'/api/make/jobs?scope=mine',headers:{...headers.member,'if-none-match':String(list.headers.etag)}});assert.equal(same.statusCode,304);
 }
 const first=(await call('GET','make/jobs?scope=mine')).json().items[0].progress.card.frames[0].src;clock+=1000;const next=(await call('GET','make/jobs?scope=mine')).json().items[0].progress.card.frames[0].src;assert.equal(new URL(first).pathname,new URL(next).pathname);
 for(const status of ['queued','awaiting_confirmation','completed','failed','cancelled']){db.prepare('UPDATE make_jobs SET status=?').run(status);const list=(await call('GET','make/jobs?scope=mine')).json();assert.ok(list.items.every((j:any)=>!('card' in j.progress)));}
 const out=join(process.env.HAOMAI_TASK_ARTIFACTS||tmpdir(),'producer-card');mkdirSync(out,{recursive:true});writeFileSync(join(out,'light-list-bytes.json'),JSON.stringify({sizes,method:'Same actual list payload, deleting only the new progress.card for the 51a99e8 projection; UTF-8 JSON bytes without gzip'},null,2));
});

test('composition reuses the full rendered thumbnail batch and existing stage counts at 30/80 percent',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');const j=await create();await submit(j);await worker();const c=await claim();
 const jpeg=await sharp({create:{width:240,height:426,channels:3,background:'#729692'}}).jpeg().toBuffer(),refs:any[]=[];
 for(let index=1;index<=10;index++){const p=await upload(j.id,'stage-thumb',index+'.jpg',jpeg,'image/jpeg',c);refs.push({index,key:p.objectKey});}
 const update=(stage:string,currentShot:number,sequence:number,rendered=refs)=>call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence,progress:{...progress,stage,shotCount:10,currentShot,shots:[],thumbnails:{rendered}}},'worker');
 assert.equal((await update('出画面',10,1)).statusCode,200);const generated=(await call('GET','make/jobs?scope=mine')).json().items[0];assert.deepEqual(generated.progress.card.frames.map((f:any)=>f.index),[3,4,5,6,7,8,9,10]);
 assert.equal((await update('出画面',3,2)).statusCode,400,'rendered count still cannot outrun actual generated shots');
 const before=(db.prepare('SELECT count(*) n FROM make_uploads WHERE job_id=?').get(j.id) as any).n;
 let previousTag='';for(const [sequence,currentShot] of [[2,3],[3,8]]){
  assert.equal((await update('合成',currentShot,sequence,[...refs].reverse())).statusCode,200);
  const list=await call('GET','make/jobs?scope=mine'),p=list.json().items[0].progress;assert.equal(p.currentShot,currentShot);assert.equal(p.shotCount,10);assert.deepEqual(Object.keys(p.card),['frames']);assert.equal(p.card.frames.length,10);assert.deepEqual(p.card.frames.map((f:any)=>f.index),[1,2,3,4,5,6,7,8,9,10]);assert.deepEqual(p.card.frames.map((f:any)=>new URL(f.src).pathname),refs.map(r=>'/'+storedKey(r.key)));assert.notEqual(String(list.headers.etag),previousTag);previousTag=String(list.headers.etag);
 }
 assert.equal((db.prepare('SELECT count(*) n FROM make_uploads WHERE job_id=?').get(j.id) as any).n,before,'composition did not add uploads');
 assert.equal((await update('合成',3,4,[...refs,{index:11,key:refs[0].key}])).statusCode,400);
 assert.equal((await update('没做成',8,4)).statusCode,200,'a stopped composition can retain its already-generated batch');
});

test('queue positions and ETags follow the same eligible FIFO queue as worker claims',async()=>{
 const ahead=await create({},'peer'),mine=await create(),later=await create({},'other');
 // Same timestamp deliberately exercises the id tie-breaker used by claim.
 db.prepare("UPDATE make_jobs SET assets_ready=1,blocked_reason=NULL,created_at=?").run(clock);
 const ordered=[ahead,mine,later].sort((a,b)=>a.id.localeCompare(b.id));
 const target=ordered[1],who=target.id===mine.id?'member':target.id===ahead.id?'peer':'other';
 const read=async(tag?:string)=>app.inject({method:'GET',url:'/api/make/jobs?scope=mine',headers:{...headers[who],...(tag?{'if-none-match':tag}:{})}});
 let list=await read();assert.equal(list.json().items[0].queueAhead,1);
 assert.equal((await read(String(list.headers.etag))).statusCode,304);
 const first=ordered[0];
 for(const [field,value] of [['blocked_reason','assets_pending'],['assets_ready',0]] as const){
  db.prepare('UPDATE make_jobs SET '+field+'=? WHERE id=?').run(value,first.id);
  const next=await read(String(list.headers.etag));assert.equal(next.statusCode,200);assert.equal(next.json().items[0].queueAhead,0);
  db.prepare('UPDATE make_jobs SET '+field+'=? WHERE id=?').run(field==='blocked_reason'?null:1,first.id);
 }
 const owner=(db.prepare('SELECT user_id FROM make_jobs WHERE id=?').get(first.id) as any).user_id;
 const ownerGroup=(db.prepare('SELECT group_id FROM users WHERE id=?').get(owner) as any).group_id;
 for(const [field,value] of [['status','disabled'],['group_id',ownerGroup==='g1'?'g2':'g1']] as const){
  const previous=(db.prepare('SELECT '+field+' value FROM users WHERE id=?').get(owner) as any).value;
  db.prepare('UPDATE users SET '+field+'=? WHERE id=?').run(value,owner);
  const next=await read(String(list.headers.etag));assert.equal(next.statusCode,200);assert.equal(next.json().items[0].queueAhead,0);
  db.prepare('UPDATE users SET '+field+'=? WHERE id=?').run(previous,owner);
 }
 await worker();const claimed=await claim();assert.equal(claimed.id,first.id);
 list=await read(String(list.headers.etag));assert.equal(list.statusCode,200);assert.equal(list.json().items[0].queueAhead,0);
});

test('writing light list carries only the latest original/new pair and compares before the 20-character clip',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create({kind:'write'});await submit(j);await worker();const c=await claim();let sequence=0;
 for(const [original,text,changed] of [['原片没有改字。','原片没有改字。',false],['🍓'.repeat(20)+'原句尾','🍓'.repeat(20)+'新句尾',true],['','没有原句也不编造。',false]] as const){
  const r=await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence:++sequence,progress:{...progress,lines:[{index:1,original:'第一句原片',text:'第一句新台词'},{index:2,original,text},{index:3,original:'空白尾行',text:' '}] }},'worker');assert.equal(r.statusCode,200,r.body);
  const item=(await call('GET','make/jobs?scope=mine')).json().items[0];
  assert.deepEqual(item.progress.card,{line:{index:2,original:Array.from(original).slice(0,20).join(''),text:Array.from(text).slice(0,20).join(''),changed}});
  assert.ok(!('lines' in item.progress));assert.ok(!JSON.stringify(item.progress.card).includes('第一句'));
 }
});

test('remake selects the last edited sentence in its latest three lines and otherwise falls back to the latest plain line',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const c=await claim();let sequence=0;
 const edited={index:1,original:'朋友来吃牛肉丸。',text:'朋友来吃测试产品。'},plain=(index:number)=>({index,original:'原样第'+index+'句。',text:'原样第'+index+'句。'});
 for(const [lines,index,changed] of [[[edited,plain(2)],1,true],[[edited,{index:2,original:'牛肉丸带回家。',text:'测试产品带回家。'},plain(3)],2,true],[[edited,plain(2),plain(3),plain(4)],4,false],[[plain(1),plain(2)],2,false]] as const){
  const r=await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence:++sequence,progress:{...progress,lines}},'worker');assert.equal(r.statusCode,200,r.body);
  const card=(await call('GET','make/jobs?scope=mine')).json().items[0].progress.card;assert.equal(card.line.index,index);assert.equal(card.line.changed,changed);assert.deepEqual(Object.keys(card),['line']);assert.equal(card.line.original,lines.find(l=>l.index===index)!.original);
 }
 const long={index:1,original:'一'.repeat(25)+'牛肉丸很好吃。',text:'一'.repeat(25)+'测试产品很好吃。'};
 const r=await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence:++sequence,progress:{...progress,lines:[long]}},'worker');assert.equal(r.statusCode,200,r.body);
 const line=(await call('GET','make/jobs?scope=mine')).json().items[0].progress.card.line;assert.match(line.original,/牛肉丸/);assert.match(line.text,/测试产品/);assert.ok(Array.from(line.original).length<=20&&Array.from(line.text).length<=20);
});

// Regression from review security-review.mts, repair 2 items 1 and 5.
test('cross-group full download is forbidden while local visibility and reuse stay available',async()=>{
 const j=await create();db.prepare("UPDATE make_jobs SET status='completed',result_json=? WHERE id=?").run(JSON.stringify({videoKey:'make/clean.mp4',subtitlesKey:'make/subtitles.json',coverKey:'make/cover.jpg'}),j.id);
 for(const who of ['other','otherLeader']){
  const r=await call('GET','make/jobs/'+j.id+'/download',undefined,who);assert.equal(r.statusCode,403,r.body);assert.equal(r.json().video,undefined);
  assert.equal((await call('GET','make/jobs/'+j.id,undefined,who)).statusCode,200);
 }
 for(const who of ['member','peer','leader','admin'])assert.equal((await call('GET','make/jobs/'+j.id+'/download',undefined,who)).statusCode,200);
 const reuse=await call('POST','make/jobs/'+j.id+'/reuse',{requestId:randomUUID(),source:{type:'job',id:j.id},product:'测试产品',accountId:accounts.other},'other');assert.equal(reuse.statusCode,200,reuse.body);
});
test('managed retry preserves owner group and account and records operator without opening create permissions',async()=>{
 const j=await create();db.prepare("UPDATE make_jobs SET status='failed' WHERE id=?").run(j.id);
 for(const who of ['leader','admin']){
  const requestId=randomUUID(),r=await call('POST','make/jobs/'+j.id+'/retry',{requestId},who);assert.equal(r.statusCode,200,r.body);
  const next=r.json().jobs[0];assert.notEqual(next.id,j.id);assert.equal(next.status,'queued');assert.equal(next.parentJobId,j.id);assert.equal(next.userId,people.member);assert.equal(next.groupId,'g1');assert.equal(next.accountId,accounts.member);
  const row=db.prepare('SELECT input_json FROM make_jobs WHERE id=?').get(next.id) as any;assert.equal(JSON.parse(row.input_json).retryOperatorId,people[who]);
  const again=await call('POST','make/jobs/'+j.id+'/retry',{requestId},who);assert.equal(again.json().jobs[0].id,next.id);
 }
 for(const who of ['peer','otherLeader']){
  const denied=await call('POST','make/jobs/'+j.id+'/retry',{requestId:randomUUID()},who);assert.equal(denied.statusCode,403);assert.equal(denied.json().code,'MAKE_READ_ONLY');
 }
 assert.equal((await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member},'leader')).statusCode,403);
});
test('组长、管理员替人换一版仍记在原发起人名下、用原来的号；同组组员只能看',async()=>{
 const j=await create();db.prepare("UPDATE make_jobs SET status='completed' WHERE id=?").run(j.id);
 for(const who of ['leader','admin']){
  const r=await call('POST','make/jobs/'+j.id+'/revise',{requestId:randomUUID(),feedback:'开头慢一点'},who);assert.equal(r.statusCode,200,r.body);
  const next=r.json().jobs[0];assert.equal(next.parentJobId,j.id);assert.equal(next.userId,people.member);assert.equal(next.groupId,'g1');assert.equal(next.accountId,accounts.member);
  const row=db.prepare('SELECT input_json FROM make_jobs WHERE id=?').get(next.id) as any;assert.equal(JSON.parse(row.input_json).retryOperatorId,people[who]);
  assert.equal(JSON.parse(row.input_json).instruction,'开头慢一点');
 }
 const peer=await call('POST','make/jobs/'+j.id+'/revise',{requestId:randomUUID(),feedback:'开头慢一点'},'peer');
 assert.equal(peer.statusCode,403);assert.equal(peer.json().code,'MAKE_READ_ONLY');assert.match(peer.json().message,/同组/);
 assert.equal((await call('POST','make/jobs/'+j.id+'/revise',{requestId:randomUUID(),feedback:'开头慢一点'},'otherLeader')).statusCode,403);
});
test('final clone creation uses stored product facts and rejects forged client facts and unordered lines',async()=>{
 const base={requestId:randomUUID(),source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member,mode:'rewrite',facts:['净含量9克'],lines:[{sourceLine:1,original:'原句',text:'净含量九克。'}]};
 for(const text of ['净含量9克。','净含量９克。','净含量九克。'])assert.equal((await call('POST','make/jobs',{...base,requestId:randomUUID(),lines:[{...base.lines[0],text}]})).statusCode,400);
 db.prepare("INSERT INTO product_facts VALUES(?,'测试产品','测试产品',?,?)").run(people.member,JSON.stringify(['净含量9克']),clock);
 assert.equal((await call('POST','make/jobs',base)).statusCode,200);
 assert.equal((await call('POST','make/jobs',{...base,requestId:randomUUID(),lines:[{sourceLine:2,original:'原句',text:'好吃'},{sourceLine:1,original:'原句',text:'好吃'}]})).statusCode,400);
});
test('1.2.39 的交单格式用库价兜底，89 元原稿不能进 59 元任务，清价后改成催单',async()=>{
 const price=(cents:number|null)=>db.prepare("UPDATE library_products SET price_cents=? WHERE name='测试产品'").run(cents);
 const body={requestId:randomUUID(),source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member,mode:'rewrite',
  lines:[{sourceLine:1,original:'今天到手89元',text:'今天到手89元'},{sourceLine:2,original:'净含量89克',text:'净含量89克'}]};
 price(5900);
 const refused=await call('POST','make/jobs',body);assert.equal(refused.statusCode,400);assert.equal(refused.json().code,'MAKE_QUOTE_PRICE');
 const accepted=await call('POST','make/jobs',{...body,lines:[{...body.lines[0],text:'今天到手五十九元'},body.lines[1]]});
 assert.equal(accepted.statusCode,200,accepted.body);assert.equal(accepted.json().jobs[0].productPrice,59);
 assert.equal((await call('POST','make/jobs/'+accepted.json().jobs[0].id+'/cancel',{})).statusCode,200);
 price(null);
 const empty=await call('POST','make/jobs',{...body,requestId:randomUUID()});assert.equal(empty.statusCode,200,empty.body);
 const job=empty.json().jobs[0];assert.equal(job.productPrice,null);
 assert.equal(job.confirmedLines[0].text,noPriceCallToAction);assert.equal(job.confirmedLines[1].text,'净含量89克');
 assert.equal(job.progress.lines[0].text,noPriceCallToAction);
});
test('预览绑定的价格贯穿审稿到旧宿主建单，改价、清价、改回旧价和过期均拦截',async()=>{
 const productId=db.prepare("SELECT id FROM library_products WHERE name='测试产品'").pluck().get() as string;
 const endpoint='library/products/'+productId+'/clone-price-review';
 const setPrice=(value:number|null)=>db.prepare('UPDATE library_products SET price_cents=? WHERE id=?').run(value,productId);
 const begin=async(expectedPrice:number|null)=>{
  const response=await call('POST',endpoint,{expectedPrice});assert.equal(response.statusCode,200,response.body);
  assert.equal(response.json().price,expectedPrice);return response.json().requestId;
 };
 const body={source:{type:'video',id:sourceId},productId,accountId:accounts.member,mode:'rewrite',
  lines:[{sourceLine:1,original:'原片89元',text:'今天59元'}]};
 setPrice(5900);
 const stalePreview=await call('POST',endpoint,{expectedPrice:89});assert.equal(stalePreview.statusCode,409);
 const requestId=await begin(59);
 setPrice(7900);
 assert.equal(readClonePriceReview(db,people.member,requestId,clock)!.price_cents,5900);
 for(const value of [7900,null,5900]){
  setPrice(value);
  const stale=await call('POST','make/jobs',{...body,requestId});
  assert.equal(stale.statusCode,409);assert.equal(stale.json().code,'MAKE_PRICE_CHANGED');
 }
 const fresh=await begin(59),job=await create({...body,requestId:fresh});
 setPrice(7999);
 assert.equal((await create({...body,requestId:fresh})).id,job.id,'成功建单的重传返回原任务');
 const expired=await begin(79.99);clock+=24*3600000;
 const old=await call('POST','make/jobs',{...body,requestId:expired});
 assert.equal(old.statusCode,409);assert.equal(old.json().code,'MAKE_PRICE_REVIEW_EXPIRED');
});
test('复刻断线改稿用新核价编号，并拦截旧请求和后来改价',async()=>{
 const productId=db.prepare("SELECT id FROM library_products WHERE name='测试产品'").pluck().get() as string;
 const setPrice=(value:number)=>db.prepare('UPDATE library_products SET price_cents=? WHERE id=?').run(value,productId);
 const review=async(expectedPrice:number)=>{
  const response=await call('POST','library/products/'+productId+'/clone-price-review',{expectedPrice});
  assert.equal(response.statusCode,200,response.body);return response.json().requestId as string;
 };
 const replace=(id:string,reviewedReplacementId:string)=>call('POST','make/submissions/'+id+'/replace',{reviewedReplacementId});
 const body={source:{type:'video',id:sourceId},productId,accountId:accounts.member,mode:'remake'};
 setPrice(5900);
 const old=await review(59),next=await review(59);
 await create({...body,requestId:old});
 assert.equal((await replace(old,next)).json().replacementId,next);
 assert.equal((await call('POST','make/jobs',{...body,requestId:old})).json().code,'MAKE_SUBMISSION_REPLACED');
 setPrice(7900);
 assert.equal((await call('POST','make/jobs',{...body,requestId:next})).json().code,'MAKE_PRICE_CHANGED');
 const fresh=await review(79);
 assert.equal((await replace(next,fresh)).json().replacementId,fresh);
 const job=await create({...body,requestId:fresh});
 assert.equal(job.productPrice,79);
 assert.equal((await create({...body,requestId:fresh})).id,job.id);
});
test('出片员报任务冻结价，清价时退回带金额的稿，重试沿用原任务价格',async()=>{
 const setPrice=(value:number|null)=>db.prepare("UPDATE library_products SET price_cents=? WHERE name='测试产品'").run(value);
 setPrice(5900);const job=await create();await submit(job);await worker();
 const task=await claim();assert.equal(task.library.product.price,59);
 const script=(id:string,leaseToken:string,text:string,sequence=1)=>call('POST','producer/jobs/'+id+'/progress',{
  leaseToken,sequence,progress:{...progress,lines:[{index:1,original:'原片报89元',text}]},
 },'worker');
 setPrice(8900);
 assert.equal((await script(job.id,task.leaseToken,'今天到手89元')).json().code,'MAKE_QUOTE_PRICE');
 assert.equal((await script(job.id,task.leaseToken,'今天到手59元')).statusCode,200);
 await call('POST','producer/jobs/'+job.id+'/fail',{leaseToken:task.leaseToken,code:'other'},'worker');
 const retry=await call('POST','make/jobs/'+job.id+'/retry',{requestId:randomUUID()});
 assert.equal(retry.statusCode,200,retry.body);assert.equal(retry.json().jobs[0].productPrice,59);
 const again=await claim();assert.equal(again.library.product.price,59);
 assert.equal((await script(again.id,again.leaseToken,'今天到手89元')).json().code,'MAKE_QUOTE_PRICE');
 await call('POST','producer/jobs/'+again.id+'/fail',{leaseToken:again.leaseToken,code:'other'},'worker');
 setPrice(null);const cleared=await create();await submit(cleared);const next=await claim();
 assert.equal((await script(cleared.id,next.leaseToken,'今天到手89元')).json().code,'MAKE_QUOTE_PRICE');
 assert.equal((await script(cleared.id,next.leaseToken,noPriceCallToAction)).statusCode,200);
});
test('expired signed media invalidates list and detail ETags even without a business update',async()=>{
 const j=await create();db.prepare('UPDATE make_jobs SET progress_json=? WHERE id=?').run(JSON.stringify({...progress,coverUrl:'make/test/cover.jpg'}),j.id);
 for(const url of ['make/jobs?scope=mine','make/jobs/'+j.id]){
  const first=await call('GET',url),tag=first.headers.etag;clock+=2*3600000;
  const next=await app.inject({method:'GET',url:'/api/'+url,headers:{...headers.member,'if-none-match':tag}});assert.equal(next.statusCode,200);assert.notEqual(next.headers.etag,tag);assert.ok(Number(next.headers['x-haomai-media-expires-at'])>clock);
 }
});
test('default stays remake across groups and prior completed copies; explicit rewrite and write mode, request idempotency',async()=>{
 const first=await create();db.prepare("UPDATE make_jobs SET status='completed' WHERE id=?").run(first.id);
 const second=await create({},'other');assert.equal(second.mode,'remake');assert.equal(second.groupId,'g2');
 const count=await call('GET','make/source-count?type=video&id='+sourceId);assert.deepEqual(count.json(),{count:1,defaultMode:'remake'});
 assert.equal((await create({mode:'rewrite',lines:[{sourceLine:1,original:'你好',text:'你好呀'}]})).mode,'rewrite');
 assert.equal((await create({kind:'write',source:{type:'none'},traffic:true,product:'',contentType:'traffic'})).mode,null);
 const requestId=randomUUID(),a=await createSeparate(requestId),b=await create({requestId});assert.equal(a.id,b.id);
 const conflict=await call('POST','make/jobs',{requestId,source:{type:'video',id:sourceId},product:'换产品',accountId:accounts.member});assert.equal(conflict.statusCode,409);
});
test('group comes only from actor, cross-group read-only, account guard and no costs to members',async()=>{
 const j=await create();assert.equal((await call('GET','make/jobs?groupId=g1',undefined,'other')).json().items[0].id,j.id);
 assert.equal((await call('POST','make/jobs/'+j.id+'/cancel',{},'other')).statusCode,403);
 assert.equal((await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'p',accountId:accounts.other})).statusCode,403);
 assert.equal((await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'p',accountId:accounts.member,groupId:'g2'})).statusCode,400);
 db.prepare('UPDATE make_jobs SET estimated_points=777 WHERE id=?').run(j.id);
 assert.ok(!('estimatedPoints' in (await call('GET','make/jobs/'+j.id)).json()));assert.equal((await call('GET','make/jobs/'+j.id,undefined,'admin')).json().estimatedPoints,777);
});
test('limited worker key, heartbeat/revocation and 30-minute admin dashboard notice',async()=>{
 const w=await worker();assert.equal((await call('GET','admin/users',undefined,'worker')).statusCode,401);
 assert.equal((await call('GET','make/jobs',undefined,'worker')).statusCode,401);
 assert.equal((await call('POST','producer/heartbeat',{version:'fixture-1'},'worker')).statusCode,200);
 clock+=PRODUCER_LEASE+1;
 assert.ok((await call('GET','admin/producer/status',undefined,'admin')).json().needsAttention.some((x:any)=>x.key==='producer-offline:'+w.id));
 assert.ok((await call('GET','dashboard?period=day',undefined,'admin')).json().issues.some((x:any)=>x.key==='producer-offline:'+w.id));
 await call('DELETE','admin/producer/workers/'+w.id,undefined,'admin');assert.equal((await call('POST','producer/claim',{requestId:randomUUID()},'worker')).statusCode,401);
});
test('confirmed rewrite requires mapped lines, bypasses leader confirmation, preserves script and exposes kit/prompt read-only',async()=>{
 const missing=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},mode:'rewrite',product:'测试产品',accountId:accounts.member});assert.equal(missing.statusCode,400);
 const lines=[{sourceLine:2,original:'你好',text:'你好呀'}],j=await create({mode:'rewrite',lines});assert.equal(j.phase,'full');assert.deepEqual(j.confirmedLines,lines);assert.equal(j.scriptConfirmedBy,people.member);
 await submit(j);await worker();const c=await claim();assert.equal(c.phase,'full');assert.deepEqual(c.input.lines,lines);
 const p={...progress,stage:'出画面',currentShot:1,lines:[{index:1,...lines[0]}],shots:[{...progress.shots[0],kit:'speaker-v1 / locked',prompt:'Filled Kit prompt'}]};
 const post=(p:object,n:number)=>call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence:n,progress:p},'worker');
 assert.equal((await post({...p,lines:[{index:1,sourceLine:2,original:'你好',text:'被重写'}]},1)).statusCode,409);
 assert.equal((await post({...p,shots:[{...p.shots[0],prompt:''}]},1)).statusCode,400);
 assert.equal((await post(p,1)).statusCode,200);const peer=(await call('GET','make/jobs/'+j.id,undefined,'other')).json();assert.equal(peer.progress.shots[0].kit,'speaker-v1 / locked');assert.equal(peer.progress.shots[0].prompt,'Filled Kit prompt');
 assert.equal((await call('POST','make/jobs/'+j.id+'/confirm-lines',{},'leader')).statusCode,409);
});
for(const stage of ['写台词','出画面'])for(const reportsFailure of [false,true])test(`${stage} failure retains server-owned stage after ${reportsFailure?'progress then ':''}fail and reread`,async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const c=await claim();
 const p={...progress,stage,shotCount:2,currentShot:stage==='出画面'?1:0,shots:[{...progress.shots[0],kit:'speaker-v1 / locked',prompt:'Full test prompt'}]};
 const post=(value:object,sequence:number)=>call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence,progress:value},'worker');
 const active=await post(p,1);assert.equal(active.statusCode,200,active.body);
 const before=(await call('GET','make/jobs/'+j.id)).json();assert.ok(!('failedStage' in before.progress));
 // Workers cannot invent this internal field, even while reporting a failure.
 assert.equal((await post({...p,stage:'没做成',failedStage:'合成'},2)).statusCode,400);
 if(reportsFailure){
  for(const sequence of [2,3]){
   const reported=await post({...p,stage:'没做成',shotCount:1,currentShot:0},sequence);assert.equal(reported.statusCode,200,reported.body);
   const reread=(await call('GET','make/jobs/'+j.id)).json();assert.equal(reread.progress.stage,'没做成');assert.equal(reread.progress.failedStage,stage);
   assert.equal(reread.progress.shotCount,2);assert.equal(reread.progress.currentShot,p.currentShot);
  }
 }
 const failed=await call('POST','producer/jobs/'+j.id+'/fail',{leaseToken:c.leaseToken,code:'generation_failed'},'worker');assert.equal(failed.statusCode,200,failed.body);
 const stored=JSON.parse((db.prepare('SELECT progress_json FROM make_jobs WHERE id=?').get(j.id) as any).progress_json);
 assert.equal(stored.stage,'没做成');assert.equal(stored.failedStage,stage);assert.equal(stored.shotCount,2);assert.equal(stored.currentShot,p.currentShot);
 for(let i=0;i<2;i++){
  const detail=(await call('GET','make/jobs/'+j.id)).json(),list=(await call('GET','make/jobs?scope=mine')).json().items.find((item:any)=>item.id===j.id);
  assert.equal(detail.status,'failed');assert.equal(detail.progress.failedStage,stage);assert.equal(detail.progress.shots[0].prompt,p.shots[0].prompt);
  assert.equal(list.progress.failedStage,stage);assert.equal(list.progress.shotCount,2);assert.equal(list.progress.currentShot,p.currentShot);assert.ok(!('shots' in list.progress));
 }
});

test('valid progress after failure replaces failure history and counts',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const c=await claim();
 const post=(value:object,sequence:number)=>call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:c.leaseToken,sequence,progress:value},'worker');
 for(const [sequence,p] of [[1,progress],[2,{...progress,stage:'没做成'}],[3,{...progress,stage:'出画面',shotCount:3,currentShot:2,shots:[{...progress.shots[0],kit:'speaker-v1 / locked',prompt:'Full recovered prompt'}]}]] as const){
  const r=await post(p,sequence);assert.equal(r.statusCode,200,r.body);
 }
 const recovered=(await call('GET','make/jobs/'+j.id)).json().progress;
 assert.equal(recovered.stage,'出画面');assert.equal(recovered.shotCount,3);assert.equal(recovered.currentShot,2);assert.ok(!('failedStage' in recovered));
 const r=await call('POST','producer/jobs/'+j.id+'/fail',{leaseToken:c.leaseToken,code:'generation_failed'},'worker');assert.equal(r.statusCode,200,r.body);
 const failed=(await call('GET','make/jobs/'+j.id)).json().progress;
 assert.equal(failed.failedStage,'出画面');assert.equal(failed.shotCount,3);assert.equal(failed.currentShot,2);
});

test('two phases: creator cannot confirm, same-group leader confirms, persisted checkpoint reclaims for render',async()=>{
 const j=await create();await submit(j);await worker();const plan=await claim();assert.equal(plan.phase,'plan');
 assert.equal((await call('POST','make/jobs/'+j.id+'/cancel',{})).statusCode,409);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:plan.leaseToken,sequence:1,progress:{...progress,stage:'出画面'}},'worker')).statusCode,409);
 await upload(j.id,'checkpoint','project.json','{}','application/json',plan);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:plan.leaseToken,sequence:1,progress},'worker')).statusCode,200);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/wait-lines',{leaseToken:plan.leaseToken},'worker')).statusCode,200);
 assert.equal((await call('POST','make/jobs/'+j.id+'/confirm-lines',{})).statusCode,403);
 assert.equal((await call('POST','make/jobs/'+j.id+'/confirm-lines',{},'otherLeader')).statusCode,403);
 assert.equal((await call('POST','make/jobs/'+j.id+'/confirm-lines',{},'leader')).statusCode,200);
 const render=await claim();assert.equal(render.phase,'render');assert.ok(render.assets.some((x:any)=>x.kind==='checkpoint'));
 assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:render.leaseToken,sequence:1,progress:{...progress,lines:[{index:1,original:'你好',text:'擅自改稿'}]}},'worker')).statusCode,409);await finish(render);
 const dl=(await call('GET','make/jobs/'+j.id+'/download')).json();assert.equal(dl.video.subtitleBurned,false);assert.equal(dl.subtitles.format,'haomai.word-subtitles@1');
 assert.equal(await (await fetch(dl.subtitles.url)).text(),JSON.stringify(subtitles));assert.equal((await fetch(dl.video.url)).status,200);
});
test('only failed tasks retry; completed revisions require feedback; other group reuse makes a new task',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');const j=await create();await submit(j);await worker();const c=await claim();await finish(c);
 assert.equal((await call('POST','make/jobs/'+j.id+'/retry',{requestId:randomUUID()})).statusCode,409);
 assert.equal((await call('POST','make/jobs/'+j.id+'/revise',{requestId:randomUUID()})).statusCode,400);
 const revised=await call('POST','make/jobs/'+j.id+'/revise',{requestId:randomUUID(),feedback:'开头慢一点'});assert.equal(revised.statusCode,200,revised.body);assert.equal(revised.json().jobs[0].parentJobId,j.id);
 await call('POST','make/jobs/'+revised.json().jobs[0].id+'/cancel',{});
 const reuse=await call('POST','make/jobs/'+j.id+'/reuse',{requestId:randomUUID(),source:{type:'job',id:j.id},product:'新产品',accountId:accounts.other},'other');assert.equal(reuse.statusCode,200,reuse.body);const copy=reuse.json().jobs[0];assert.equal(copy.groupId,'g2');assert.equal(copy.mode,'remake');assert.equal(copy.reusedFromJobId,j.id);assert.notEqual(copy.id,j.id);
 for(let i=0;i<3;i++)await upload(copy.id,'product','new-product-'+i+'.jpg','new product '+i,'image/jpeg',undefined,'other');
 assert.equal((await call('POST','make/jobs/'+copy.id+'/submit',{},'other')).statusCode,200);
 const reusedTask=await claim();assert.ok(reusedTask.assets.some((x:any)=>x.kind==='source'));assert.ok(!reusedTask.assets.some((x:any)=>x.kind==='video'));assert.ok(reusedTask.sourceJob);
 const monthly=(await call('GET','admin/producer/monthly',undefined,'admin')).json();assert.equal(monthly.byGroup.find((x:any)=>x.id==='g1').reusedByOtherGroups,1);
});
test('a completed claim request is acknowledged without assigning a second task',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');await submit(await create());await submit(await createSeparate());await worker();const requestId=randomUUID();
 const j=(await call('POST','producer/claim',{requestId},'worker')).json().job;await finish(j);
 assert.equal((await call('POST','producer/claim',{requestId},'worker')).json().job,null);
});
test('global concurrency two, idempotent claim, lease progress fencing and two returns then no response failure',async()=>{
 for(let i=0;i<3;i++)await submit(await createSeparate());await worker();const rid=randomUUID(),a=(await call('POST','producer/claim',{requestId:rid},'worker')).json().job,b=await claim();
 assert.ok(a&&b);assert.equal((await call('POST','producer/claim',{requestId:rid},'worker')).json().job.id,a.id);assert.equal(await claim(),null);
 clock+=PRODUCER_LEASE+1;sweepProducerLeases(db,clock);const next=await claim();assert.ok(next);assert.equal((await call('POST','producer/jobs/'+a.id+'/progress',{leaseToken:a.leaseToken,sequence:1,progress},'worker')).statusCode,409);
 // Isolate one task for its second return and third expiry.
 db.prepare("UPDATE make_jobs SET status='cancelled' WHERE id<>?").run(next.id);
 clock+=PRODUCER_LEASE+1;sweepProducerLeases(db,clock);assert.equal((db.prepare('SELECT reclaim_count FROM make_jobs WHERE id=?').get(next.id) as any).reclaim_count,2);
 const last=await claim();assert.equal(last.id,next.id);clock+=PRODUCER_LEASE+1;sweepProducerLeases(db,clock);
 const failed=(await call('GET','make/jobs/'+last.id)).json();assert.equal(failed.status,'failed');assert.equal(failed.failureReason,'出片一直没回音');
 assert.equal((await call('POST','make/jobs/'+last.id+'/retry',{requestId:randomUUID()})).statusCode,200);
});
test('COS PUT 10-minute signature, upload validation, path isolation and incomplete assets',async()=>{
 const j=await create();assert.equal((await call('POST','make/jobs/'+j.id+'/submit',{})).statusCode,409);
 const p=await call('POST','make/jobs/'+j.id+'/uploads/prepare',{kind:'source',relativePath:'source.mp4',mime:'video/mp4',bytes:4});assert.equal(p.statusCode,200,p.body);const data=p.json(),interval=new URL(data.url).searchParams.get('q-sign-time')!.split(';').map(Number);assert.equal(interval[1]-interval[0],600);assert.ok(data.objectKey.startsWith('make/'+j.id+'/'));
 await fetch(data.url,{method:'PUT',headers:data.headers,body:Buffer.from('1234')});cos.objects.get(new URL(data.url).pathname)!.type='image/jpeg';assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/finish',{uploadId:data.uploadId})).statusCode,400);
 const badImage=(await call('POST','make/jobs/'+j.id+'/uploads/prepare',{kind:'product',relativePath:'bad.jpg',mime:'image/jpeg',bytes:4})).json();
 await fetch(badImage.url,{method:'PUT',headers:badImage.headers,body:Buffer.from('1234')});
 assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/finish',{uploadId:badImage.uploadId})).statusCode,permissionFlags.freezeUploads?400:200);
 const source=await upload(j.id,'source','verified.mp4','original','video/mp4');
 const objectPath='/'+storedKey(source.objectKey),original=cos.objects.get(objectPath)!.data;
 if(permissionFlags.freezeUploads)await fetch(source.url,{method:'PUT',headers:source.headers,body:fixtureMp4('modified')});
 assert.deepEqual(cos.objects.get(objectPath)!.data,original);
 assert.equal(new URL(source.url).pathname.startsWith('/temporary/'),permissionFlags.freezeUploads);
 assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/prepare',{kind:'source',relativePath:'../bad.mp4',mime:'video/mp4',bytes:2})).statusCode,400);
 assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/finish',{uploadId:data.uploadId},'other')).statusCode,403);
});
test('two-part registration requires subtitle companion, preserves traffic and ordinary folder clients',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');const j=await create({kind:'write',source:{type:'none'},traffic:true,product:'',contentType:'traffic'});
 await call('POST','make/jobs/'+j.id+'/submit',{});await worker();const c=await claim();await finish(c);
 const file={fileKey:'digital:clean-fixture',filename:'流量片.mp4',makeJobId:j.id,traffic:true,subtitles:{fileKey:'captions:fixture',filename:'subtitles.json',contentSha256:'a'.repeat(64),format:'haomai.word-subtitles@1'}};
 const missing=await call('POST','workspace/files',{origin:'ai-write',files:[{...file,subtitles:undefined}]});assert.equal(missing.statusCode,400);
 const r=await call('POST','workspace/files',{origin:'ai-write',files:[file]});assert.equal(r.statusCode,200,r.body);const item=r.json().workspace.items.find((x:any)=>x.id===r.json().accepted[0]);assert.equal(item.traffic,true);assert.equal(item.subtitleBurned,false);assert.equal(item.makeJobId,j.id);assert.equal(item.subtitles.fileKey,'captions:fixture');
 assert.equal((await call('POST','workspace/files',{origin:'folder',files:[{fileKey:'ordinary',filename:'ordinary.mp4'}]})).statusCode,200);
});
test('migration 23 runs on a copied synthetic version-22 database without changing history',()=>{
 const folder=mkdtempSync(join(tmpdir(),'producer-migration-')),oldPath=join(folder,'v22.sqlite'),copy=join(folder,'copy.sqlite');
 try{
  const old=new Database(oldPath);old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');
  for(const m of migrations.filter(m=>m.version<23)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,0)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'));}
  old.prepare("INSERT INTO settings VALUES('fixture-history','{\"kept\":true}',123)").run();old.close();copyFileSync(oldPath,copy);
  const upgraded=openDatabase(copy);assert.equal((upgraded.prepare('SELECT max(version) v FROM schema_migrations').get() as any).v,Math.max(...migrations.map(m=>m.version)));assert.equal((upgraded.prepare("SELECT value_json FROM settings WHERE key='fixture-history'").get() as any).value_json,'{"kept":true}');assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);upgraded.close();
 }finally{rmSync(folder,{recursive:true,force:true});}
});


test('entry defaults expose only own/shared accounts and lists omit heavy progress with stable ETags',async()=>{
 db.prepare('INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,captured_at,match_method) VALUES(?,?,?,?,?,7.5,?,1000,100,20,?,?)').run(randomUUID(),accounts.other,sourceId,'source-metadata','原片',clock,clock,'publication');
 const enabled=await call('GET','make/enabled');assert.equal(enabled.statusCode,200,enabled.body);assert.ok(enabled.json().accounts.every((a:any)=>a.userId===people.member));assert.ok(enabled.json().groups.length>=2);
 const j=await create();db.prepare('UPDATE make_jobs SET progress_json=?,progress_version=3 WHERE id=?').run(JSON.stringify({...progress,shots:[{...progress.shots[0],kit:'speaker-v1 / strict-locked',prompt:'large detail'}]}),j.id);
 const list=await call('GET','make/jobs?scope=mine');assert.equal(list.statusCode,200,list.body);const item=list.json().items[0];assert.equal(item.sourceTitle,'你好');assert.equal(item.accountName,'member');assert.equal(item.progress.stage,'写台词');assert.ok(!('shots' in item.progress));assert.ok(!('lines' in item.progress));assert.ok(!('estimatedPoints' in item));
 const detail=await call('GET','make/jobs/'+j.id);assert.equal(detail.json().progress.shots[0].prompt,'large detail');assert.equal(item.sourceDuration,7.5);assert.equal(detail.json().sourceDuration,7.5);
 clock+=5000;for(const [url,etag] of [['make/jobs?scope=mine',list.headers.etag],['make/jobs/'+j.id,detail.headers.etag]]){const same=await app.inject({method:'GET',url:'/api/'+url,headers:{...headers.member,'if-none-match':String(etag)}});assert.equal(same.statusCode,304,same.body);assert.equal(same.body,'');}
 db.prepare('UPDATE make_jobs SET progress_version=4 WHERE id=?').run(j.id);assert.notEqual((await call('GET','make/jobs/'+j.id)).headers.etag,detail.headers.etag);
});

test('burned is worker-only, validates MIME/limit/key and registration preserves both companions',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');const j=await create();await submit(j);await worker();const c=await claim();
 const base={kind:'burned',relativePath:'burned.mp4',mime:'video/mp4',bytes:2};assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/prepare',base)).statusCode,403);
 for(const bad of [{...base,mime:'image/jpeg'},{...base,bytes:1024**3+1}])assert.equal((await call('POST','producer/jobs/'+j.id+'/uploads/prepare',{...bad,leaseToken:c.leaseToken},'worker')).statusCode,400);
 const video=await upload(c.id,'video','clean.mp4','clean','video/mp4',c),sub=await upload(c.id,'subtitles','subtitles.json',JSON.stringify(subtitles),'application/json',c),cover=await upload(c.id,'cover','cover.jpg','cover','image/jpeg',c),burned=await upload(c.id,'burned','burned.mp4','burned','video/mp4',c);
 const body={leaseToken:c.leaseToken,videoKey:video.objectKey,subtitlesKey:sub.objectKey,coverKey:cover.objectKey,subtitleBurned:false,burnedKey:burned.objectKey,burnInfo:{hiddenLines:[],needsReview:[],wordList:'已有'},estimatedPoints:1,actualPoints:null,elapsedMs:1000,fixedIntro:{included:true,styleVersion:4},quality:{},retries:{}};
 assert.equal((await call('POST','producer/jobs/'+c.id+'/finish',{...body,burnedKey:'make/other/burned.mp4'},'worker')).statusCode,400);
 assert.equal((await call('POST','producer/jobs/'+c.id+'/finish',body,'worker')).statusCode,200);
 const dl=(await call('GET','make/jobs/'+c.id+'/download')).json();assert.equal(dl.burned.filename,'burned.mp4');assert.equal(dl.burned.subtitleBurned,true);assert.equal(dl.video.subtitleBurned,false);
 const file={fileKey:'digital:burned-fixture',filename:'测试片.mp4',makeJobId:c.id,clean:{fileKey:'digital:clean-fixture',filename:'clean.mp4',contentSha256:'a'.repeat(64)},subtitles:{fileKey:'captions:fixture',filename:'subtitles.json',contentSha256:'b'.repeat(64),format:'haomai.word-subtitles@1'}};
 assert.equal((await call('POST','workspace/files',{origin:'clone',files:[{...file,clean:undefined}]})).statusCode,400);
 const result=await call('POST','workspace/files',{origin:'clone',files:[file]});assert.equal(result.statusCode,200,result.body);const item=result.json().workspace.items.find((x:any)=>x.makeJobId===c.id);assert.equal(item.subtitleBurned,true);assert.equal(item.clean.fileKey,'digital:clean-fixture');assert.equal(item.subtitles.fileKey,'captions:fixture');
 assert.equal(fixedIntroForVideo(db,0)(item.id),true);
});

// 体检 11-09：台词确认在写台词途中被关掉，交台词时直接回队列出画面，不能再卡在等确认。
test('audit: confirmLines switched off during plan releases wait-lines straight to render',async()=>{
 const j=await create();await submit(j);await worker();const plan=await claim();assert.equal(plan.phase,'plan');
 assert.equal((await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin')).statusCode,200);
 await upload(j.id,'checkpoint','project.json','{}','application/json',plan);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:plan.leaseToken,sequence:1,progress},'worker')).statusCode,200);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/wait-lines',{leaseToken:plan.leaseToken},'worker')).statusCode,200);
 const after=(await call('GET','make/jobs/'+j.id)).json();assert.equal(after.status,'queued','开关已关，不该再等组长');assert.equal(after.phase,'render');
 const render=await claim();assert.equal(render?.id,j.id);assert.equal(render.phase,'render');assert.ok(render.assets.some((x:any)=>x.kind==='checkpoint'));await finish(render);
 assert.equal((await call('GET','make/jobs/'+j.id)).json().status,'completed');
});

test('出片期间号被停用：成片照样登记进工作台，只是不再绑这个号',async()=>{
 const j=await create();
 db.prepare("UPDATE make_jobs SET status='completed',result_json=? WHERE id=?").run(JSON.stringify({videoKey:'make/x/clean.mp4',subtitlesKey:'make/x/subtitles.json',coverKey:'make/x/cover.jpg'}),j.id);
 db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(clock,accounts.member);
 const file={fileKey:'digital:retired-fixture',filename:'测试片.mp4',makeJobId:j.id,subtitles:{fileKey:'captions:retired',filename:'subtitles.json',contentSha256:'b'.repeat(64),format:'haomai.word-subtitles@1'}};
 const r=await call('POST','workspace/files',{origin:'clone',files:[file]});assert.equal(r.statusCode,200,r.body);
 const item=r.json().workspace.items.find((x:any)=>x.makeJobId===j.id);assert.ok(item,'成片进了工作台');
 const source=JSON.parse(db.prepare('SELECT source_json FROM source_files WHERE file_key=?').pluck().get('digital:retired-fixture') as string);
 assert.equal(source.accountId??null,null,'停用的号不再绑');
});
test('audit: confirmLines still on keeps wait-lines waiting for a leader',async()=>{
 const j=await create();await submit(j);await worker();const plan=await claim();
 await upload(j.id,'checkpoint','project.json','{}','application/json',plan);
 await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:plan.leaseToken,sequence:1,progress},'worker');
 assert.equal((await call('POST','producer/jobs/'+j.id+'/wait-lines',{leaseToken:plan.leaseToken},'worker')).statusCode,200);
 assert.equal((await call('GET','make/jobs/'+j.id)).json().status,'awaiting_confirmation');assert.equal(await claim(),null);
});

// 体检 11-09：拿来用的任务没做成或要换一版，新任务仍要带别组原片和参考工程。
for(const action of ['retry','revise'] as const)test('audit: '+action+' of a reused job keeps the reference source and checkpoints',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const c=await claim();await upload(j.id,'checkpoint','project.json','{}','application/json',c);await finish(c);
 const reuse=await call('POST','make/jobs/'+j.id+'/reuse',{requestId:randomUUID(),source:{type:'job',id:j.id},product:'新产品',accountId:accounts.other},'other');assert.equal(reuse.statusCode,200,reuse.body);const copy=reuse.json().jobs[0];
 for(let i=0;i<3;i++)await upload(copy.id,'product','new-product-'+i+'.jpg','new product '+i,'image/jpeg',undefined,'other');
 assert.equal((await call('POST','make/jobs/'+copy.id+'/submit',{},'other')).statusCode,200);
 const first=await claim(1);assert.equal(first.id,copy.id);const sourceKey=first.assets.find((x:any)=>x.kind==='source').objectKey;assert.ok(first.sourceJob);
 if(action==='retry')assert.equal((await call('POST','producer/jobs/'+copy.id+'/fail',{leaseToken:first.leaseToken,code:'generation_failed'},'worker')).statusCode,200);
 else await finish(first);
 const next=await call('POST','make/jobs/'+copy.id+'/'+action,{requestId:randomUUID(),...(action==='revise'?{feedback:'开头慢一点'}:{})},'other');assert.equal(next.statusCode,200,next.body);
 const again=await claim();assert.equal(again?.id,next.json().jobs[0].id);
 assert.ok(again.assets.some((x:any)=>x.kind==='source'&&x.objectKey===sourceKey),'新任务要带拿来用的原片');
 assert.ok(again.assets.some((x:any)=>x.kind==='checkpoint'&&x.relativePath==='reference/project.json'),'新任务要带参考工程');
 assert.equal(again.assets.filter((x:any)=>x.kind==='product').length,3);assert.equal(again.sourceJob?.id,j.id);
 const monthly=(await call('GET','admin/producer/monthly',undefined,'admin')).json();assert.equal(monthly.byGroup.find((x:any)=>x.id==='g1').reusedByOtherGroups,1,'再做一次不算又拿来用一次');
});

test('an owner may cancel a job the producer stopped, but never one being worked on (rc.5, 11-09)',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:2,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const c=await claim();
 // Being worked on: started and holding a lease.
 assert.equal((await call('POST','make/jobs/'+j.id+'/cancel',{})).statusCode,409);
 // The producer stops it: queued again with a reason, no worker, started_at kept.
 assert.equal((await call('POST','producer/jobs/'+j.id+'/blocked',{leaseToken:c.leaseToken,reason:'规矩文件读不到'},'worker')).statusCode,200);
 const stopped=(await call('GET','make/jobs/'+j.id)).json();assert.equal(stopped.status,'queued');assert.ok(stopped.startedAt);assert.equal(stopped.blockedReason,'规矩文件读不到');
 assert.equal((await call('POST','make/jobs/'+j.id+'/cancel',{},'other')).statusCode,403,'another group still cannot');
 const r=await call('POST','make/jobs/'+j.id+'/cancel',{});assert.equal(r.statusCode,200,r.body);
 assert.equal((await call('GET','make/jobs/'+j.id)).json().status,'cancelled');
 // Resumed and claimed again before the owner acts: not cancellable.
 const k=await create();await submit(k);const ck=await claim();
 await call('POST','producer/jobs/'+k.id+'/blocked',{leaseToken:ck.leaseToken,reason:'暂停'},'worker');
 assert.equal((await call('POST','admin/producer/jobs/'+k.id+'/unblock',{},'admin')).statusCode,200);await claim(1);
 assert.equal((await call('POST','make/jobs/'+k.id+'/cancel',{})).statusCode,409);
});

// 11-10 live log: the leader's attention list answered 500 ("Reply was already sent") whenever nothing had changed. The
// 304 went out, then the handler resolved with nothing and Fastify sent again. Over a real connection, not inject.
test('an unchanged job list or job answers a clean 304 over a real connection',async()=>{
 const j=await create();
 const origin=await app.listen({port:0,host:'127.0.0.1'});
 for(const [path,who] of [['make/jobs?scope=group&groupId=g1&limit=100&attention=1','leader'],['make/jobs?scope=mine','member'],['make/jobs/'+j.id,'member']]){
  const first=await fetch(origin+'/api/'+path,{headers:headers[who]});assert.equal(first.status,200,await first.text());
  const tag=String(first.headers.get('etag'));
  for(let i=0;i<3;i++){const same=await fetch(origin+'/api/'+path,{headers:{...headers[who],'if-none-match':tag}});assert.equal(same.status,304,path+' '+await same.text());}
 }
});

test('a worker heartbeat renews only its own live lease without changing displayed progress',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create();await submit(j);
 await worker();const holder=headers.worker,first=await claim();
 await worker();const peer=headers.worker;
 const detail=()=>call('GET','make/jobs/'+j.id).then(r=>r.json());
 const before=await detail();
 clock+=PRODUCER_LEASE-1;
 const other=await call('POST','producer/heartbeat',{version:'old-worker'},'worker');
 assert.deepEqual(other.json().jobs,[]);
 const unchanged=await call('GET','make/jobs/'+j.id);
 headers.worker=holder;
 const heartbeat=await call('POST','producer/heartbeat',{version:'old-worker'},'worker');
 assert.equal(heartbeat.json().jobs[0].leaseExpiresAt,clock+PRODUCER_LEASE);
 assert.equal(heartbeat.json().jobs[0].leaseToken,first.leaseToken);
 const cached=await app.inject({method:'GET',url:'/api/make/jobs/'+j.id,headers:{...headers.member,'if-none-match':unchanged.headers.etag as string}});
 assert.equal(cached.statusCode,304);
 clock+=2;
 headers.worker=peer;assert.equal(await claim(),null);
 const after=await detail();
 assert.equal(after.updatedAt,before.updatedAt);
 assert.equal(after.progressVersion,before.progressVersion);
 assert.deepEqual(after.progress,before.progress);
 headers.worker=holder;
 assert.equal((await call('POST','producer/jobs/'+j.id+'/progress',{leaseToken:first.leaseToken,sequence:1,progress},'worker')).statusCode,200);
});

test('a paid-capable receipt survives lease expiry and prevents a second grant under any claim',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();
 const c=await claim(1),segment='shot1';
 const part=(value:string)=>createHash('sha256').update(value).digest('hex').slice(0,16);
 const receipt={jobId:j.id,segment,attempt:1,nodeName:'hm_'+part(j.id)+'_'+part(segment)+'_a1',signature:'a'.repeat(64),reservedPoints:32};
 const reserve=(t:any,body={})=>call('POST','producer/jobs/'+t.id+'/generation-receipt',{leaseToken:t.leaseToken,...receipt,...body},'worker');
 assert.equal((await reserve(c,{jobId:randomUUID()})).statusCode,409);
 assert.equal((await reserve(c)).json().granted,true);
 assert.equal((await reserve(c)).json().granted,false);
 assert.equal((await reserve(c,{nodeKey:'offline-node-1'})).json().granted,true);
 assert.equal((await reserve(c,{nodeKey:'offline-node-1'})).json().granted,false);
 clock+=PRODUCER_LEASE+1;
 assert.equal(await claim(1),null);
 const check=(await call('GET','make/jobs/'+j.id)).json();
 assert.equal(check.status,'queued');assert.equal(check.generationRecovery,true);assert.match(check.blockedReason,/核对原节点/);
 const oldBeat=await call('POST','producer/heartbeat',{version:'old-worker'},'worker');
 assert.equal(oldBeat.json().jobs.length,0,'expired lease cannot revive on heartbeat');
 await worker();
 assert.equal((await call('POST','admin/producer/jobs/'+j.id+'/unblock',{},'admin')).statusCode,200);
 assert.equal(await claim(),null,'old workers can still claim ordinary jobs but cannot take over this one');
 const next=await claim(1);
 assert.equal(next.id,j.id);
 assert.equal(next.generationRecovery,true);
 assert.deepEqual(next.generationReceipts,[{...receipt,nodeKey:'offline-node-1'}]);
 assert.equal((await reserve(c)).statusCode,409);
 assert.equal((await reserve(next,{nodeKey:'offline-node-1'})).statusCode,409);
 assert.equal((await call('POST','producer/jobs/'+j.id+'/fail',{leaseToken:next.leaseToken,code:'generation_failed'},'worker')).statusCode,200);
 for(let n=0;n<2;n++){
  const retry=await call('POST','make/jobs/'+j.id+'/retry',{requestId:randomUUID()});
  assert.equal(retry.json().jobs[0].id,j.id);
  assert.equal(retry.json().jobs[0].generationRecovery,true);
 }
 assert.equal((db.prepare('SELECT count(*) n FROM make_jobs').get() as any).n,1);
});

test('legacy paid-capable worker can finish normally and retry its ambiguous failure only on the original job',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const completed=await create();await submit(completed);await worker();await finish(await claim());
 const j=await create();await submit(j);const c=await claim();
 await call('POST','producer/jobs/'+j.id+'/fail',{leaseToken:c.leaseToken,code:'other'},'worker');
 const retry=await call('POST','make/jobs/'+j.id+'/retry',{requestId:randomUUID()});
 assert.equal(retry.json().jobs[0].id,j.id);
 assert.equal(retry.json().jobs[0].generationRecovery,true);
});

test('同一原片给两个库达人下单都不弹选择，ac19070 能领到各自的任务',async()=>{
 const jobs=[];
 for(const name of ['甲','乙']){
  const talentId=randomUUID(),outfitId=randomUUID(),requestId=randomUUID(),draft={accountId:null,talentId,outfitId};
  db.prepare("INSERT INTO library_talents(id,name,voice_key,created_at,updated_at) VALUES(?,?,'voice.wav',?,?)").run(talentId,name,clock,clock);
  db.prepare("INSERT INTO library_outfits(id,talent_id,name,image_key,created_at) VALUES(?,?,'常服','fixture.jpg',?)").run(outfitId,talentId,clock);
  assert.deepEqual((await reserve(requestId,undefined,'member',draft)).json(),{ok:true});
  const job=await create({requestId,...draft});await submit(job);jobs.push(job);
 }
 await worker();
 const hello=(await call('POST','producer/heartbeat',{version:'haomai-producer-scheduler/1.0.0'},'worker')).json();
 assert.equal(hello.generationProtocol,1);
 const seen=new Set<string>();
 for(const _ of jobs){
  const task=await claim(hello.generationProtocol);
  assert.equal(task.generationProtocol,1);assert.deepEqual(task.generationReceipts,[]);assert.equal(task.deliveryProtocol,1);
  assert.equal(task.input.talentId,jobs.find(j=>j.id===task.id)?.talentId);seen.add(task.id);
 }
 assert.deepEqual(seen,new Set(jobs.map(j=>j.id)));assert.equal(await claim(1),null);
 assert.equal(db.prepare('SELECT count(*) FROM make_submission_replacements').pluck().get(),0);
});

test('旧页面按视频号区分达人，已绑定角色的视频号仍按号找旧单',async()=>{
 const sharedTalent=randomUUID(),requestId=randomUUID();
 db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(sharedTalent,'同名',clock,clock);
 db.prepare('UPDATE accounts SET talent_id=? WHERE id IN (?,?)').run(sharedTalent,accounts.member,accounts.peer);
 db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(accounts.peer,people.member,clock);
 await reserve(requestId);const first=await create({requestId});
 // A page without a reserve call must pass even though the first performer has a receipt.
 const second=await create({accountId:accounts.peer,talent:'同名'});
 assert.notEqual(first.id,second.id);
 const duplicate=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'新产品',accountId:accounts.peer});
 assert.equal(duplicate.statusCode,409);assert.equal(duplicate.json().message,'这条已经在另一台电脑改过稿了。如果是要另做一份，请刷新网页再交');
 const conflict=(await reserve(randomUUID(),undefined,'member',{accountId:accounts.peer,product:'新产品'})).json().conflict;
 assert.equal(conflict.canReplace,true);assert.notEqual(conflict.prior,requestId);
 assert.deepEqual((await reserve(randomUUID(),undefined,'member',{talentId:sharedTalent,accountId:null})).json(),{ok:true});
});

test('没有预登记的旧网页给另一个库达人建单，原达人的回执和任务都不挡它',async()=>{
 const [first,other]=[randomUUID(),randomUUID()];
 for(const talentId of [first,other])
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talentId,talentId,clock,clock);
 const requestId=randomUUID(),draft={talentId:first,accountId:null};
 assert.deepEqual((await reserve(requestId,undefined,'member',draft)).json(),{ok:true});
 const a=await create({requestId,...draft}),b=await create({accountId:null,talentId:other});
 const same=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},product:'新产品',accountId:null,talentId:other});
 assert.equal(same.statusCode,409);assert.match(same.json().message,/请刷新网页再交/);
 for(const job of [a,b])assert.equal((await call('GET','make/jobs/'+job.id)).json().status,'queued');
});

test('旧稿只有达人名时分别查找，同一名字换产品仍要选择',async()=>{
 const prior=randomUUID(),draft={accountId:null,talent:'阿甲'};
 await reserve(prior,undefined,'member',draft);
 const late=await call('POST','make/jobs',{...draft,requestId:randomUUID(),source:{type:'video',id:sourceId},product:'新产品'});
 assert.equal(late.json().code,'MAKE_SOURCE_DRAFT');
 assert.deepEqual((await reserve(randomUUID(),undefined,'member',{...draft,talent:'阿乙'})).json(),{ok:true});
 assert.deepEqual((await reserve(randomUUID(),undefined,'member',{...draft,product:'新产品'})).json(),{conflict:{prior,canReplace:true,submittedAt:clock}});
});

test('升级前只记原片的回执，凭原编号和正文认领，不占另一位达人的稿',async()=>{
 const prior=randomUUID(),other=randomUUID(),talentId=randomUUID(),draft={talentId,accountId:null};
 db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talentId,'乙',clock,clock);
 await reserve(prior);
 db.prepare("UPDATE audit_logs SET target_id=? WHERE action='make_source_draft'").run('video:'+sourceId);
 await reserve(other,undefined,'member',draft);await create({requestId:other,...draft});
 const wrong=await call('POST','make/jobs',{requestId:prior,source:{type:'video',id:sourceId},product:'新产品',accountId:accounts.member});
 assert.equal(wrong.statusCode,409);
 const old=await create({requestId:prior});assert.equal(old.status,'queued');
 assert.deepEqual((await reserve(randomUUID())).json(),{conflict:{prior,canReplace:true,submittedAt:clock}});
});

test('只记原片的旧回执迟到时，不能挤掉同达人后来已登记的稿',async()=>{
 const old=randomUUID(),next=randomUUID();
 await reserve(old);db.prepare("UPDATE audit_logs SET target_id=? WHERE action='make_source_draft'").run('video:'+sourceId);
 assert.deepEqual((await reserve(next)).json(),{ok:true});
 const late=await call('POST','make/jobs',{requestId:old,source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member});
 assert.equal(late.statusCode,409);assert.equal((await reserve(old)).statusCode,409);
 assert.equal((await create({requestId:next})).status,'queued');
});

test('旧宿主两份本机编号直接到站时，后到的原稿不能被领',async()=>{
 await worker();
 const revised=await create({instruction:'换机后改好的稿'});await submit(revised);
 const original=await call('POST','make/jobs',{requestId:randomUUID(),source:{type:'video',id:sourceId},
  product:'测试产品',accountId:accounts.member,instruction:'断线前的稿'});
 assert.equal(original.statusCode,409);assert.match(original.json().message,/另一台电脑改过稿/);
 assert.equal((await claim()).id,revised.id);assert.equal(await claim(),null);
});

test('换机改稿先交，旧宿主恢复后只能领新版；明确另做才有第二单',async()=>{
 const old=randomUUID(),revised=randomUUID(),extra=randomUUID();
 const secondDevice=createSession(db,testConfig,people.member,'token',clock,'offline-device');
 headers.offline={authorization:'Bearer '+secondDevice.token,'x-device-id':'offline-device'};
 const delayed=()=>call('POST','make/jobs',{requestId:old,source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member,instruction:'断线前的稿'},'offline');
 assert.deepEqual((await reserve(revised,undefined,'member',{instruction:'换机改好的稿'})).json(),{ok:true});
 const wrongBody=await call('POST','make/jobs',{requestId:revised,source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member,instruction:'旧稿冒用新版编号'},'offline');
 assert.equal(wrongBody.json().code,'MAKE_SOURCE_DRAFT');
 const accepted=await create({requestId:revised,instruction:'换机改好的稿'});
 await submit(accepted);await worker();
 assert.match((await delayed()).json().message,/另一台电脑改过稿/);
 const hello=await call('POST','producer/heartbeat',{version:'haomai-producer-scheduler/1.0.0'},'worker');
 assert.equal(hello.json().generationProtocol,1);
 const task=await claim(hello.json().generationProtocol);
 assert.equal(task.id,accepted.id);assert.equal(task.generationProtocol,1);assert.deepEqual(task.generationReceipts,[]);assert.equal(await claim(1),null);
 assert.deepEqual((await reserve(extra)).json(),{conflict:{prior:revised,canReplace:false,submittedAt:clock}});
 assert.deepEqual((await reserve(extra,{action:'replace',prior:revised})).json(),{conflict:{prior:revised,canReplace:false,submittedAt:clock}});
 assert.deepEqual((await reserve(extra,{action:'separate',prior:revised})).json(),{ok:true});
 const copy=await create({requestId:extra});await submit(copy);
 assert.equal((await claim(1)).id,copy.id);
 assert.deepEqual((await reserve(randomUUID(),undefined,'peer')).json(),{ok:true});
 db.prepare("UPDATE make_jobs SET status='completed' WHERE id IN (?,?)").run(copy.id,accepted.id);
 assert.equal((await delayed()).statusCode,409,'旧机的首次补交即使晚于结案也不许再开单');
 assert.deepEqual((await reserve(randomUUID())).json(),{ok:true},'结案后主动新开不需要再确认');
});

test('旧草稿补交与两台电脑改稿争用同一原片，只有先确认的一版有效',async()=>{
 const original=randomUUID(),b=randomUUID(),c=randomUUID();
 assert.deepEqual((await reserve(original)).json(),{ok:true});
 const old=await create({requestId:original});
 assert.deepEqual((await reserve(b,undefined,'member',{product:'新产品'})).json(),{conflict:{prior:original,canReplace:true,submittedAt:clock}});
 const choice={action:'replace' as const,prior:original};
 const candidates=await Promise.all([reserve(b,choice,'member',{product:'新产品'}),reserve(c,choice,'member',{product:'新产品'})]);
 assert.deepEqual(candidates.map(r=>r.statusCode).sort(),[200,409]);
 const winner=candidates[0].statusCode===200?b:c;
 assert.equal((await call('GET','make/jobs/'+old.id)).json().status,'cancelled');
 assert.match((await call('POST','make/jobs/'+old.id+'/submit',{})).json().message,/另一台电脑改过稿/);
 assert.equal((await call('GET','make/submissions/'+original)).json().replacementId,winner);
 const task=await create({requestId:winner,product:'新产品'});await submit(task);await worker();
 assert.equal((await claim(1)).id,task.id);assert.equal(await claim(1),null);
});

test('断网前只登记过草稿，旧机还没建单也能跨机换稿',async()=>{
 const original=randomUUID(),revised=randomUUID();
 await reserve(original);
 assert.deepEqual((await reserve(revised)).json(),{conflict:{prior:original,canReplace:true,submittedAt:clock}});
 assert.deepEqual((await reserve(revised,{action:'replace',prior:original})).json(),{ok:true});
 const delayed=await call('POST','make/jobs',{requestId:original,source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member});
 assert.equal(delayed.json().code,'MAKE_SUBMISSION_REPLACED');
 const accepted=await create({requestId:revised});await submit(accepted);await worker();
 assert.equal((await claim(1)).id,accepted.id);assert.equal(await claim(1),null);
});

test('replacing a disconnected submission prevents delayed legacy replays before and after create',async()=>{
 await worker();
 for(const beforeCreate of [true,false]){
  const requestId=randomUUID(),body={requestId,source:{type:'video',id:sourceId},product:'测试产品',accountId:accounts.member};
  const lookup=()=>call('GET','make/submissions/'+requestId).then(r=>r.json());
  const old=beforeCreate?undefined:await create(body);
  assert.equal((await lookup()).jobs.length,beforeCreate?0:1);
  assert.deepEqual((await call('GET','make/submissions/'+requestId,undefined,'peer')).json(),{jobs:[]});
  const change=()=>call('POST','make/submissions/'+requestId+'/replace',{});
  const [one,two]=await Promise.all([change(),change()]);
  assert.equal(one.statusCode,200,one.body);assert.equal(two.statusCode,200,two.body);
  const replacementId=one.json().replacementId;
  assert.equal(two.json().replacementId,replacementId);
  assert.equal((await lookup()).replacementId,replacementId);
  assert.equal((await call('POST','make/jobs',body)).json().code,'MAKE_SUBMISSION_REPLACED');
  if(old)assert.equal((await call('GET','make/jobs/'+old.id)).json().status,'cancelled');
  const next=await create({...body,requestId:replacementId,instruction:'改好的稿'});
  await submit(next);
  const held=await claim();
  assert.equal(held.id,next.id);
  const already=await call('POST','make/submissions/'+replacementId+'/replace',{});
  assert.equal(already.json().jobs[0].id,held.id);
  assert.equal(already.json().jobs[0].status,'running');
  assert.equal(already.json().replacementId,undefined);
  await call('POST','producer/jobs/'+held.id+'/fail',{leaseToken:held.leaseToken,code:'other'},'worker');
 }
});

test('an old host can acknowledge the original upload after the first submit reply was lost',async()=>{
 const j=await create();await submit(j);await worker();await claim();
 const bytes=fixtureMp4('fake mp4').length;
 const r=await call('POST','make/jobs/'+j.id+'/uploads/prepare',{kind:'source',relativePath:'source.mp4',mime:'video/mp4',bytes});
 assert.equal(r.statusCode,200,r.body);assert.equal(r.json().uploaded,true);assert.equal(r.json().url,undefined);
 assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/finish',{uploadId:r.json().uploadId})).statusCode,200);
 const repeat=await call('POST','make/jobs/'+j.id+'/submit',{});
 assert.equal(repeat.statusCode,200,repeat.body);assert.equal(repeat.json().status,'running');
 assert.equal((await call('POST','make/jobs/'+j.id+'/uploads/prepare',{kind:'source',relativePath:'different.mp4',mime:'video/mp4',bytes})).statusCode,403);
});

test('completed jobs are registered once per task, including when another device sends a different file key',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();await finish(await claim());
 const status=async()=> (await call('GET','make/jobs/'+j.id)).json().delivery.registered;
 assert.equal(await status(),false);
 const file={fileKey:'digital:first-build',filename:'clip.mp4',folderRef:'',duration:1,copy:'你好',makeJobId:j.id,subtitles:{fileKey:'captions:fixture',filename:'subtitles.json',contentSha256:'a'.repeat(64),format:'haomai.word-subtitles@1'}};
 const results=await Promise.all([file,{...file,fileKey:'digital:other-build'}].map(f=>call('POST','workspace/files',{origin:'clone',files:[f]})));
 assert.ok(results.every(r=>r.statusCode===200),results.map(r=>r.body).join(' '));
 assert.equal(results.flatMap(r=>r.json().accepted).length,1);
 assert.equal(results.flatMap(r=>r.json().duplicates).length,1);
 assert.equal(await status(),true);
});

test('completing a versioned delivery requires the same build and captions inside the final video',async()=>{
 await call('PUT','admin/producer/settings',{concurrency:1,confirmLines:false},'admin');
 const j=await create();await submit(j);await worker();const lease=await claim();
 const sha=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
 const movieHeader=Buffer.alloc(28);
 movieHeader.writeUInt32BE(movieHeader.length);movieHeader.write('mvhd',4);
 movieHeader.writeUInt32BE(1000,20);movieHeader.writeUInt32BE(1000,24);
 const clean=fixtureMp4('clean',movieHeader);
 const late={...subtitles,lines:[{...subtitles.lines[0],start:299,end:300,words:[{text:'你',start:299,end:299.5},{text:'好',start:299.5,end:300}]}]};
 const put=async(captions:object,burned:string,durationSeconds=1)=>{
  const text=JSON.stringify(captions),burnedVideo=fixtureMp4(burned);
  const hashes={video:sha(clean),subtitles:sha(text),burned:sha(burnedVideo)};
  const build=sha([hashes.video,hashes.subtitles,hashes.burned,durationSeconds].join(':'));
  const [video,subs,burn]=await Promise.all([
   upload(j.id,'video','delivery/'+build+'/'+hashes.video+'.mp4',clean,'video/mp4',lease),
   upload(j.id,'subtitles','delivery/'+build+'/'+hashes.subtitles+'.json',text,'application/json',lease),
   upload(j.id,'burned','delivery/'+build+'/'+hashes.burned+'.mp4',burnedVideo,'video/mp4',lease),
  ]);
  return {video,subs,burn,build,hashes,durationSeconds};
 };
 const cover=await upload(j.id,'cover','cover.jpg','cover','image/jpeg',lease);
 const wrongTime=await put(late,'stale'),first=await put(subtitles,'older'),fixed=await put(subtitles,'newer');
 const deliver=(build:typeof fixed,burnedKey=build.burn.objectKey)=>call('POST','producer/jobs/'+j.id+'/finish',{
  leaseToken:lease.leaseToken,videoKey:build.video.objectKey,subtitlesKey:build.subs.objectKey,burnedKey,coverKey:cover.objectKey,
  subtitleBurned:false,elapsedMs:1,estimatedPoints:1,actualPoints:null,retries:{},
  quality:{deliveryBuild:{hashes:build.hashes,durationSeconds:build.durationSeconds}},
 },'worker');
 const wrongDuration=await deliver(await put(late,'stale',301));
 assert.equal(wrongDuration.statusCode,400,wrongDuration.body);
 assert.match(wrongDuration.json().message,/片长/);
 const outside=await deliver(wrongTime);assert.equal(outside.statusCode,400,outside.body);assert.match(outside.json().message,/第 1 行/);
 const mixed=await deliver(fixed,first.burn.objectKey);assert.equal(mixed.statusCode,400,mixed.body);
 const ok=await deliver(fixed);assert.equal(ok.statusCode,200,ok.body);
 const dl=(await call('GET','make/jobs/'+j.id+'/download')).json();
 assert.deepEqual(Buffer.from(await (await fetch(dl.burned.url)).arrayBuffer()),fixtureMp4('newer'));
});
