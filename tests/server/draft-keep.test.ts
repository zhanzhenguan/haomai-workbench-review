// 1.2.21: 剪好时间 completedAt from 好麦宿主, 「还剩几天导入」 inputs, and the live page build for auto refresh.
import {afterEach,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp,readWebBuild} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,DAY} from '../../src/server/auth/auth';
import {DRAFT_KEEP_DAYS,draftKeep} from '../../src/shared/publish/draft-storage';
import {entryName,webBuildFromHtml} from '../../src/shared/web-build';

const start=Date.parse('2026-11-04T10:00:00+08:00'),K=DRAFT_KEEP_DAYS;
let clock=start,db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,dir:string,config:ReturnType<typeof readConfig>;
let userId:string,headers:Record<string,string>,build='index-Old11111.js';
async function open(options:Record<string,unknown>={}){
  app=await buildApp({config,db,now:()=>clock,staticFiles:false,build:()=>build,...options});
}
beforeEach(async()=>{
  clock=start;build='index-Old11111.js';
  dir=mkdtempSync(join(tmpdir(),'draft-keep-'));
  db=openDatabase(':memory:');
  config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir});
  userId=randomUUID();
  db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?)").run(userId,'小王','13800009001','member','g1','unused-test-hash',start-30*DAY,start);
  const session=createSession(db,config,userId,'token',start,'draft-keep-device');
  headers={authorization:'Bearer '+session.token,'x-device-id':'draft-keep-device'};
  await open();
});
afterEach(async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});});

const send=(events:any[])=>app.inject({method:'POST',url:'/api/ingest/events',headers,payload:{events}});
async function submitted(at=start-3*DAY){
  const id=randomUUID();
  const r=await send([{client_event_id:randomUUID(),video_id:id,type:'submitted',occurred_at:at,data:{line:'autoedit',product:'益生菌',copy:'文案'}}]);
  assert.equal(r.statusCode,200,r.body);return id;
}
const ready=(id:string,data:Record<string,unknown>,at=clock-60000,eventId=randomUUID())=>({client_event_id:eventId,video_id:id,type:'ready',occurred_at:at,data});
const stored=(id:string)=>db.prepare('SELECT completed_at completedAt,status FROM videos WHERE id=?').get(id) as {completedAt:number|null;status:string};
const lastReadyData=(id:string)=>JSON.parse((db.prepare("SELECT payload_json p FROM video_events WHERE json_extract(payload_json,'$.video_id')=? AND type='ready' ORDER BY occurred_at DESC LIMIT 1").get(id) as {p:string}).p).data;
const workspace=(etag?:string)=>app.inject({url:'/api/workspace',headers:{...headers,...(etag?{'if-none-match':etag}:{})}});
const item=async(id:string)=>{const r=await workspace();assert.equal(r.statusCode,200,r.body);return r.json().items.find((v:any)=>v.id===id);};

test('剪好了带 completedAt：存下剪好时间，工作台带出来，倒计时按它算不按交件时间',async()=>{
  const id=await submitted(start-(K+3)*DAY);
  const cut=new Date(start-DAY).toISOString();clock=start;
  const r=await send([ready(id,{draft:true,completedAt:cut})]);assert.equal(r.statusCode,200,r.body);
  assert.deepEqual(stored(id),{completedAt:Date.parse(cut),status:'in_jianying'});
  assert.equal(lastReadyData(id).completedAt,cut);
  const v=await item(id);assert.equal(v.draft,true);assert.equal(v.completedAt,Date.parse(cut));
  // Handed in K+3 days ago (long past the keep days) but cut one day ago: K-1 whole days are left.
  assert.deepEqual(draftKeep(v.completedAt,clock),{state:'days',days:K-1,text:`还剩 ${K-1} 天导入`});
  // An offset other than Z is the same instant.
  const other=await submitted();assert.equal((await send([ready(other,{draft:true,completedAt:'2026-11-03T09:30:00+08:00'})])).statusCode,200);
  assert.equal(stored(other).completedAt,Date.parse('2026-11-03T01:30:00Z'));
});

test('completedAt 不合法就丢掉、不报错，用服务器收到的时间兜底；同一条重报算重复',async()=>{
  for(const bad of ['昨天','2026-11-01','2026-02-30T10:00:00Z','2026-11-01T10:00:00',1793757600000,null,{at:1},'2026-11-01T10:00:00.000Z'+'x']){
    const id=await submitted();clock+=1000;
    const event=ready(id,{draft:true,completedAt:bad});
    const r=await send([event]);assert.equal(r.statusCode,200,JSON.stringify(bad)+' '+r.body);
    assert.equal('completedAt' in lastReadyData(id),false,JSON.stringify(bad));
    assert.equal(stored(id).completedAt,clock,JSON.stringify(bad));
    const again=await send([event]);assert.equal(again.statusCode,200,again.body);assert.equal(again.json().duplicates,1);
  }
  // A cut time far after the server got the event is a wrong clock on the editing PC: kept in the record, not trusted.
  const ahead=await submitted();clock+=1000;
  assert.equal((await send([ready(ahead,{draft:true,completedAt:new Date(clock+10*60000).toISOString()})])).statusCode,200);
  assert.equal(stored(ahead).completedAt,clock);
  const slightly=await submitted();clock+=1000;const near=new Date(clock+60000).toISOString();
  assert.equal((await send([ready(slightly,{draft:true,completedAt:near})])).statusCode,200);
  assert.equal(stored(slightly).completedAt,Date.parse(near));
});

test('旧宿主不带 completedAt 照常收；最后一次剪好为准；导入后也保留剪好时间',async()=>{
  const id=await submitted();clock=start-2*DAY;
  let r=await send([ready(id,{draft:true},clock-5000)]);assert.equal(r.statusCode,200,r.body);
  assert.equal(stored(id).completedAt,start-2*DAY);
  assert.equal((await item(id)).completedAt,start-2*DAY);
  // Recut later (e.g. after 撤回再交): the newer ready event wins.
  clock=start;const recut='2026-11-04T01:00:00.000Z';
  r=await send([ready(id,{draft:true,completedAt:recut},clock-1000)]);assert.equal(r.statusCode,200,r.body);
  assert.equal(stored(id).completedAt,Date.parse(recut));
  r=await send([{client_event_id:randomUUID(),video_id:id,type:'imported',occurred_at:clock,data:{}}]);assert.equal(r.statusCode,200,r.body);
  const v=await item(id);assert.equal(v.draft,false);assert.equal(v.st,'jy');assert.equal(v.completedAt,Date.parse(recut));
  // Still making: nothing to count yet.
  const making=await submitted();assert.equal((await item(making)).completedAt,null);
  // The old schema stays strict: an unknown field on ready is still refused.
  r=await send([ready(making,{draft:true,cutAt:'2026-11-04T01:00:00.000Z'})]);assert.equal(r.statusCode,400);
});

test('迁移 17：videos 加 completed_at，从 16 升级时用最后一次剪好被收到的时间补上',()=>{
  assert.ok(migrations.some(m=>m.version===17&&m.name==='video_completed_at'));assert.ok(Math.max(...migrations.map(m=>m.version))>=17);
  assert.ok((db.prepare('SELECT MAX(version) v FROM schema_migrations').get() as any).v>=17);assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version=17').get());
  const column=db.prepare("SELECT * FROM pragma_table_info('videos') WHERE name='completed_at'").get() as any;
  assert.equal(column.type,'INTEGER');assert.equal(column.notnull,0);assert.equal(column.dflt_value,null);
  const file=join(dir,'old.sqlite'),old=new Database(file);
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');
  for(const m of migrations.filter(m=>m.version<=16)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),start);}
  const u=randomUUID(),[a,b,c]=[randomUUID(),randomUUID(),randomUUID()];
  old.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?)").run(u,'老同事','13800009002','member','g1','x',start,start);
  const video=old.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,ready_at,updated_at) VALUES (?,'autoedit',?,'益生菌','',?,?,?,?)");
  video.run(a,u,'in_jianying',start-5*DAY,start-4*DAY,start);video.run(b,u,'ready',start-5*DAY,start-1*DAY,start);video.run(c,u,'making',start-5*DAY,null,start);
  const event=old.prepare("INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json) VALUES (?,?,?,?,?,?,?,?)");
  const put=(vid:string,type:string,at:number,received:number,data:object)=>{const eid=randomUUID();event.run(randomUUID(),eid,vid,u,type,at,received,JSON.stringify({client_event_id:eid,video_id:vid,type,occurred_at:at,data}));};
  put(a,'ready',start-4*DAY-9000,start-4*DAY,{draft:true});
  put(b,'ready',start-3*DAY,start-3*DAY+500,{draft:true});put(b,'ready',start-1*DAY-9000,start-1*DAY,{});
  put(c,'submitted',start-5*DAY,start-5*DAY,{line:'autoedit',product:'益生菌',copy:''});
  old.close();
  const upgraded=openDatabase(file);
  try{
    assert.deepEqual(upgraded.prepare('SELECT id,completed_at c FROM videos ORDER BY submitted_at,rowid').all().map((r:any)=>r.c),[start-4*DAY,start-1*DAY,null]);
    assert.equal((upgraded.prepare('SELECT COUNT(*) n FROM schema_migrations').get() as any).n,migrations.length);
  }finally{upgraded.close();}
});

test('DRAFT_KEEP_DAYS 是 3（11-04 用户定）；还剩 N 天 / 今天内 / 过期 三种',()=>{
  assert.equal(DRAFT_KEEP_DAYS,3);
  const cut=start;
  assert.deepEqual(draftKeep(cut,cut),{state:'days',days:K,text:`还剩 ${K} 天导入`});
  assert.deepEqual(draftKeep(cut,cut+1),{state:'days',days:K-1,text:`还剩 ${K-1} 天导入`});
  assert.deepEqual(draftKeep(cut,cut+(K-1)*DAY),{state:'days',days:1,text:'还剩 1 天导入'});
  assert.deepEqual(draftKeep(cut,cut+(K-1)*DAY+1),{state:'today',text:'今天内导入'});
  assert.deepEqual(draftKeep(cut,cut+K*DAY-1),{state:'today',text:'今天内导入'});
  assert.deepEqual(draftKeep(cut,cut+K*DAY),{state:'expired',text:`剪好超过 ${K} 天，共享盘上已清掉，要的话重新交给剪辑`});
  // The keep days can be passed in, e.g. if 7 comes back.
  assert.deepEqual(draftKeep(cut,cut+5*DAY,7),{state:'days',days:2,text:'还剩 2 天导入'});
  assert.equal(draftKeep(cut,cut+7*DAY,7)?.text,'剪好超过 7 天，共享盘上已清掉，要的话重新交给剪辑');
  for(const none of [null,undefined,0,Number.NaN])assert.equal(draftKeep(none as any,cut),null);
});

test('build 号：从 index.html 主入口取，所有 API 状态都带 x-haomai-build',async()=>{
  const html='<!doctype html><html><head><title>好麦</title>  <script type="module" crossorigin src="/assets/index-CdctWZVH.js"></script>\n  <link rel="modulepreload" crossorigin href="/assets/vendor-AbCd1234.js"><link rel="stylesheet" crossorigin href="/assets/index-BnK-3Lc5.css">\n</head><body><div id="root"></div></body></html>';
  assert.equal(webBuildFromHtml(html),'index-CdctWZVH.js');
  assert.equal(webBuildFromHtml('<script type="module" src="/main.tsx"></script>'),'');
  assert.equal(entryName('http://localhost:8090/assets/index-BpxAW6i-.js?v=1'),'index-BpxAW6i-.js');
  const web=join(dir,'web');mkdirSync(web);writeFileSync(join(web,'index.html'),html);
  assert.equal(readWebBuild(web),'index-CdctWZVH.js');assert.equal(readWebBuild(join(dir,'missing')),'');
  let health=await app.inject({url:'/api/health'});assert.deepEqual(health.json(),{status:'ok',build:'index-Old11111.js'});
  const first=await workspace();assert.equal(first.statusCode,200);assert.equal(first.headers['x-haomai-build'],'index-Old11111.js');
  const tag=String(first.headers.etag);assert.ok(tag);
  const same=await workspace(tag);assert.equal(same.statusCode,304);assert.equal(same.headers['x-haomai-build'],'index-Old11111.js');assert.equal(same.headers.etag,tag);assert.equal(same.body,'');
  // A release swaps the page: the very next poll, even a 304, carries the new number.
  build='index-New22222.js';
  const after=await workspace(tag);assert.equal(after.statusCode,304);assert.equal(after.headers['x-haomai-build'],'index-New22222.js');
  health=await app.inject({url:'/api/health'});assert.equal(health.json().build,'index-New22222.js');
  assert.equal((await app.inject({url:'/api/auth/me',headers})).headers['x-haomai-build'],build);
  const probe=await app.inject({url:'/api/web-build'});
  assert.equal(probe.statusCode,204);assert.equal(probe.body,'');
  assert.equal(probe.headers['x-haomai-build'],build);assert.equal(probe.headers['cache-control'],'no-store');
  assert.equal((await app.inject({url:'/api/no-such-endpoint'})).headers['x-haomai-build'],build);
  const rejects=await app.inject({method:'POST',url:'/api/auth/logout'});
  assert.equal(rejects.statusCode,403);assert.equal(rejects.headers['x-haomai-build'],build);
  build='';assert.equal((await workspace()).headers['x-haomai-build'],undefined);
  assert.equal((await app.inject({url:'/api/web-build'})).headers['x-haomai-build'],undefined);
  await app.close();
  app=await buildApp({config,db,now:()=>clock,staticFiles:false,webRoot:web});
  assert.equal((await app.inject({url:'/api/health'})).json().build,'index-CdctWZVH.js');
  assert.equal((await workspace()).headers['x-haomai-build'],'index-CdctWZVH.js');
});

test('index.html 不缓存（首页、直接访问、前端路由都一样），带哈希的 /assets 长缓存',async()=>{
  const web=join(dir,'web');mkdirSync(join(web,'assets'),{recursive:true});
  writeFileSync(join(web,'index.html'),'<!doctype html><script type="module" crossorigin src="/assets/index-CdctWZVH.js"></script>');
  writeFileSync(join(web,'assets','index-CdctWZVH.js'),'console.log(1)');writeFileSync(join(web,'assets','index-BnK-3Lc5.css'),'a{}');
  writeFileSync(join(web,'assets','avatar.jpg'),'jpg');
  await app.close();
  app=await buildApp({config,db,now:()=>clock,webRoot:web});
  for(const url of ['/','/index.html','/workspace','/workspace/data?x=1']){
    const r=await app.inject({url});assert.equal(r.statusCode,200,url);assert.match(String(r.headers['content-type']),/text\/html/,url);
    assert.equal(r.headers['cache-control'],'no-store',url); // 11-20 d5d8bc2 起首页每次带一次性 CSP nonce，改成 no-store（比 no-cache 更严）
  }
  for(const url of ['/assets/index-CdctWZVH.js','/assets/index-BnK-3Lc5.css']){
    const r=await app.inject({url});assert.equal(r.statusCode,200,url);assert.equal(r.headers['cache-control'],'public, max-age=31536000, immutable',url);
  }
  // Files without a content hash in the name are not pinned.
  assert.doesNotMatch(String((await app.inject({url:'/assets/avatar.jpg'})).headers['cache-control']),/immutable/);
  // 11-09: a page file from an older release is a plain 404, never the page HTML (and never cached).
  const gone=await app.inject({url:'/assets/Hot-OldOld12.js'});
  assert.equal(gone.statusCode,404);assert.doesNotMatch(String(gone.headers['content-type']),/html/);assert.equal(gone.headers['cache-control'],'no-store');
  assert.equal((await app.inject({url:'/api/health'})).json().build,'index-CdctWZVH.js');
});

const handIn=(keys:{key:string;hash?:string}[])=>app.inject({method:'POST',url:'/api/workspace/files',headers,payload:{origin:'submit',files:keys.map(({key,hash})=>({fileKey:key,filename:key+'.mp4',folderRef:'',product:'益生菌',copy:'文案',...(hash?{contentSha256:hash}:{})}))}});
async function cutDraft(key:string,cutAgo:number,hash?:string){
  const r=await handIn([{key,hash}]);assert.equal(r.statusCode,200,r.body);const id=r.json().accepted[0];assert.ok(id);
  const e=await send([ready(id,{draft:true,completedAt:new Date(clock-cutAgo).toISOString()},clock+1000)]);assert.equal(e.statusCode,200,e.body);
  return id as string;
}
const sourceOf=(id:string)=>db.prepare('SELECT file_key fileKey,source_json json FROM source_files WHERE video_id=?').get(id) as {fileKey:string;json:string};

test('查重和登记不按草稿年龄收走旧卡，宿主撤回后才接受新任务',async()=>{
  const [h1,h2,h3]=['a','b','c'].map(c=>c.repeat(64));
  const gone=await cutDraft('gone',(K+1)*DAY,h1);   // beyond the normal keep period, with no proof of cleanup
  const live=await cutDraft('live',DAY,h2);          // still importable
  const used=await cutDraft('used',(K+1)*DAY,h3);    // imported before the cleanup: lives on this computer
  assert.equal((await send([{client_event_id:randomUUID(),video_id:used,type:'imported',occurred_at:clock+2000,data:{}}])).statusCode,200);
  assert.equal(draftKeep((await item(gone)).completedAt,clock)?.state,'expired');
  // Content and file-key checks keep the same card until the host reports withdrawal.
  const dup=await app.inject({method:'POST',url:'/api/workspace/submission-duplicates',headers,payload:{hashes:[h1,h2,h3]}});
  assert.equal(dup.statusCode,200,dup.body);
  assert.deepEqual(new Set(dup.json().duplicates.map((d:any)=>d.hash)),new Set([h1,h2,h3]));
  const bare=await cutDraft('bare',(K+1)*DAY),plain=await cutDraft('plain',DAY);
  const backfill=await app.inject({method:'POST',url:'/api/workspace/submission-hashes',headers,payload:{files:[{fileKey:'bare',hash:'d'.repeat(64)},{fileKey:'plain',hash:'e'.repeat(64)}]}});
  assert.equal(backfill.statusCode,200,backfill.body);
  assert.equal(JSON.parse(sourceOf(bare).json).contentSha256,'d'.repeat(64));
  assert.equal(JSON.parse(sourceOf(plain).json).contentSha256,'e'.repeat(64));
  const duplicate=await handIn([{key:'gone',hash:h1}]);
  assert.deepEqual(duplicate.json().duplicates,[gone]);
  assert.equal(stored(gone).status,'in_jianying');
  // The old host uses the existing discard event after checking the shared package.
  clock+=60000;
  const discard={client_event_id:randomUUID(),video_id:gone,type:'discarded',occurred_at:clock,data:{}};
  assert.equal((await send([discard])).statusCode,200);
  const again=await handIn([{key:'gone',hash:h1},{key:'live',hash:h2},{key:'used',hash:h3}]);
  assert.equal(again.statusCode,200,again.body);
  assert.equal(again.json().accepted.length,1);const fresh=again.json().accepted[0];assert.notEqual(fresh,gone);
  assert.deepEqual([...again.json().duplicates].sort(),[live,used].sort());
  // The cleaned one is put away like a withdrawal: history kept, off the workbench, not under 最近收掉的.
  assert.equal(stored(gone).status,'discarded');
  assert.equal(sourceOf(gone).fileKey,'withdrawn:'+gone);assert.equal(sourceOf(fresh).fileKey,'gone');
  const items=again.json().workspace.items;
  assert.equal(items.some((v:any)=>v.id===gone),false);assert.equal(items.find((v:any)=>v.id===fresh).st,'make');
  assert.equal(items.find((v:any)=>v.id===live).st,'jy');assert.equal(items.find((v:any)=>v.id===used).st,'jy');
  const recent=await app.inject({url:'/api/workspace/discarded',headers});assert.equal(recent.statusCode,200);
  assert.equal(recent.json().items.some((d:any)=>d.videoId===gone),false);
  // The new one is in progress now, so a third hand-in is a duplicate again.
  const third=await handIn([{key:'gone',hash:h1}]);assert.deepEqual(third.json().accepted,[]);assert.deepEqual(third.json().duplicates,[fresh]);
  // A retry preserves both histories.
  const late=await send([discard]);
  assert.equal(late.json().duplicates,1);
  assert.equal(late.statusCode,200,late.body);assert.equal(stored(gone).status,'discarded');assert.equal(stored(fresh).status,'making');
  // A draft with no known cut time never counts as cleaned.
  const unknown=await cutDraft('unknown',DAY);db.prepare('UPDATE videos SET completed_at=NULL,ready_at=NULL WHERE id=?').run(unknown);
  assert.deepEqual((await handIn([{key:'unknown'}])).json().duplicates,[unknown]);
});
