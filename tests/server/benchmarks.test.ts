import {permissionFlags} from '../../src/server/auth/permission-flags';
import {test,beforeEach,afterEach,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import {Solar} from 'lunar-javascript';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,DAY} from '../../src/server/auth/auth';
import {AiSettingsStore} from '../../src/server/modules/ai/ai-settings';
import {copyDice,festivalDate,festivalList,reconcileBenchmarkVideos,readSetting,writeSetting} from '../../src/server/modules/benchmark/benchmark-service';
import {referencedMedia} from '../../src/server/maintenance';
import {videoName} from '../../src/shared/video-name';
import {fakeVideoCos,fixtureMp4} from '../helpers/video-preview-fake-cos.js';

let outbound=0;
test('按节气表取日与逐日历法一致，覆盖全年节气、冬至及初伏首日',()=>{
  for(const year of [2024,2026]){
    let terms=0,firstFu=0;
    for(let day=Solar.fromYmd(year,1,1);day.getYear()===year;day=day.next(1)){
      const lunar=day.getLunar(),term=lunar.getJieQi(),fu=lunar.getFu();
      if(term){assert.equal(festivalDate('term:'+term,year).toYmdHms(),day.toYmdHms());terms++;}
      if(fu?.getName()==='初伏'&&fu.getIndex()===1){
        assert.equal(festivalDate('fu:first',year).toYmdHms(),day.toYmdHms());firstFu++;
      }
    }
    assert.equal(terms,24);assert.equal(firstFu,1);
    assert.throws(()=>festivalDate('term:DONG_ZHI',year));
  }
});
let previewConfig:ReturnType<typeof readConfig>;
let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,dir:string,at:number,ids:Record<string,string>,headers:Record<string,Record<string,string>>,settings:AiSettingsStore;
beforeEach(async()=>{
  outbound=0;dir=mkdtempSync(join(tmpdir(),'benchmark-'));at=Date.parse('2026-11-01T12:00:00+08:00');db=openDatabase(':memory:');ids={};headers={};
  const config=previewConfig=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,COOKIE_SECURE:'false',SETTINGS_KEY:randomBytes(32).toString('hex'),MODEL_PROVIDER:'auto'});
  for(const [i,[name,role,group]]of [['a','member','g1'],['b','member','g2'],['lead','leader','g1'],['admin','admin',null],['away','member','g2']].entries()){
    const id=ids[name!]=randomUUID();db.prepare('INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)').run(id,name,'138000000'+String(i).padStart(2,'0'),role,group,'unused-hash',at,at);
    const s=createSession(db,config,id,'token',at,'test-'+name);db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run(at+365*DAY,id);headers[name!]={authorization:'Bearer '+s.token,'x-device-id':'test-'+name,'sec-haomai-native':'1','x-haomai-ai-bridge':'1'};
  }
  app=await buildApp({config,db,now:()=>at,staticFiles:false,relayFetch:async()=>{outbound++;throw Error('server must not call network');}});settings=new AiSettingsStore(db,config,()=>at);
});
afterEach(async()=>{assert.equal(outbound,0);await app.close();db.close();rmSync(dir,{recursive:true,force:true});});
const request=(path:string,body?:any,who='a',method?:string)=>app.inject({url:'/api'+path,method:(method||(body===undefined?'GET':'POST')) as any,headers:headers[who],...(body===undefined?{}:{payload:body})});
const copy='今天给爸妈准备一杯骨胶原，早上一杯晚上一杯，冲开淡淡的没有腥味，放在家里方便每天记得喝。';

async function enablePreviewStorage(t:TestContext){
  await app.close();const config=previewConfig;
  const cos=await fakeVideoCos();t.after(()=>cos.close());
  config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:randomUUID(),secretKey:randomUUID(),cdnKey:randomUUID()};
  // Sessions are already persisted; preview signing uses only this test's generated secret.
  app=await buildApp({config,db,now:()=>at,staticFiles:false,relayFetch:async()=>{throw Error('no network');}});
  return cos;
}

test('对标预览：20MB限制、原链接、凭证隔离、确认上传后跨组播放、关闭和旧宿主回退',async t=>{
  const {item}=await collect();assert.equal((await request('/benchmarks/'+item.id+'/preview')).json().state,'disabled');
  const cos=await enablePreviewStorage(t);
  const route='/benchmarks/'+item.id+'/preview';
  assert.equal((await request(route)).json().state,'missing');
  assert.equal((await request(route+'/prepare',{bytes:20*1024*1024+1})).statusCode,400);
  const body=fixtureMp4(),bytes=body.length,proof={source:item.shareUrl,sha256:createHash('sha256').update(body).digest('hex')};
  const source='/admin/benchmarks/'+item.id+'/preview-source';
  if(permissionFlags.freezeUploads){
    assert.equal((await request(route+'/prepare',{bytes})).json().state,'disabled');
    assert.equal((await request(source,proof,'a','PUT')).statusCode,403);
    assert.equal((await request(source,{...proof,source:'unrelated'},'admin','PUT')).statusCode,409);
    assert.equal((await request(source,proof,'admin','PUT')).statusCode,200);
    assert.equal((await request(route+'/prepare',{bytes},'b')).statusCode,403);
  }else{
    assert.equal((await request(source,proof,'admin','PUT')).statusCode,404);
  }
  const prepared=await request(route+'/prepare',{bytes}),grant=prepared.json();assert.equal(grant.state,'upload');
  assert.equal((await request(route+'/finish',{ticket:grant.ticket},'b')).statusCode,403);
  await fetch(grant.url,{method:'PUT',headers:grant.headers,body:Buffer.alloc(bytes)});
  if(!permissionFlags.freezeUploads)cos.objects.get(new URL(grant.url).pathname)!.data=Buffer.alloc(bytes-1);
  assert.equal((await request(route+'/finish',{ticket:grant.ticket})).statusCode,409);
  await fetch(grant.url,{method:'PUT',headers:grant.headers,body});
  assert.equal((await request(route+'/finish',{ticket:grant.ticket})).json().state,'complete');
  const play=await request(route,undefined,'b');assert.equal(play.json().state,'ready');assert.equal(play.json().shareUrl,item.shareUrl);assert.ok(play.json().url.startsWith(cos.origin+'/'));assert.equal(play.headers['cache-control'],'private, no-store');
  assert.equal(new URL(play.json().url).pathname===new URL(grant.url).pathname,!permissionFlags.freezeUploads);
  if(permissionFlags.freezeUploads)await fetch(grant.url,{method:'PUT',headers:grant.headers,body:Buffer.alloc(bytes)});
  assert.deepEqual(Buffer.from(await (await fetch(play.json().url)).arrayBuffer()),body);
  assert.equal((await request(route+'/prepare',{bytes:1024})).json().state,'complete');
  await request('/benchmarks/'+item.id,undefined,'admin','DELETE');assert.equal((await request(route)).statusCode,404);
});
async function collect(extra:any={},who='a'){const r=await request('/benchmarks',{platform:'douyin',dedupKey:'douyin:12345',shareUrl:'https://www.douyin.com/video/12345',title:'准备一杯',author:'分享者',category:'骨胶原',text:copy,stats:{shares:'1.2万',likes:0},...extra},who);assert.equal(r.statusCode,200,r.body);return r.json();}

test('起号原片预览：校验后把画质跟最终入库对象一起登记，重试只记一条',async t=>{
  await enablePreviewStorage(t);
  const {item}=await collect({platform:'file',dedupKey:undefined,shareUrl:'',stats:{}});
  const route='/benchmarks/'+item.id+'/preview';
  const body=fixtureMp4(),quality={width:1080,height:1920,videoKbps:4302};
  const input={bytes:body.length,quality};
  if(permissionFlags.freezeUploads){
    assert.equal((await request(route+'/prepare',input)).json().state,'missing');
    const proof={source:item.id,sha256:createHash('sha256').update(body).digest('hex')};
    const source='/admin/benchmarks/'+item.id+'/preview-source';
    assert.equal((await request(source,proof,'a','PUT')).statusCode,403);
    assert.equal((await request(source,{...proof,source:randomUUID()},'admin','PUT')).statusCode,409);
    assert.equal((await request(source,proof,'admin','PUT')).statusCode,200);
  }
  const grant=(await request(route+'/prepare',input)).json();
  assert.equal(grant.state,'upload');
  assert.ok((await fetch(grant.url,{method:'PUT',headers:grant.headers,body})).ok);
  for(let attempt=0;attempt<2;attempt++)assert.equal((await request(route+'/finish',{ticket:grant.ticket})).json().state,'complete');
  const previews=db.prepare('SELECT object_key,width,height,video_kbps FROM qihao_preview_quality WHERE benchmark_id=?').all(item.id);
  const objectKey=db.prepare('SELECT object_key FROM benchmark_previews WHERE benchmark_id=?').pluck().get(item.id);
  assert.deepEqual(previews,[{object_key:objectKey,width:quality.width,height:quality.height,video_kbps:quality.videoKbps}]);
  const play=(await request(route)).json();
  assert.equal(new URL(play.url).pathname===new URL(grant.url).pathname,!permissionFlags.freezeUploads);
  assert.deepEqual(Buffer.from(await (await fetch(play.url)).arrayBuffer()),body);
});

test('security: company benchmark attribution never returns private conversation state or full video copy',async()=>{
  const {item}=await collect();
  const chat=(await request('/workspace/chats/open',{benchmarkId:item.id})).json();
  const marker='PRIVATE-CONVERSATION-SECURITY-FIXTURE';
  db.prepare('UPDATE conversations SET benchmark_first_generated_at=?,state_json=json_set(state_json,\'$.privateNotes\',?) WHERE id=?').run(at,marker,chat.id);
  for(const who of ['b','lead','admin']){
    const result=await request('/benchmarks/'+item.id,undefined,who);
    assert.equal(result.statusCode,200);
    assert.equal(result.json().unpublished[0].name,'a','shared attribution remains available');
    assert.equal(result.json().unpublished[0].state_json,undefined);
    assert.ok(!result.body.includes(marker),'private draft state must remain private');
  }
  const video=randomUUID(),videoCopy='PRIVATE-VIDEO-COPY-SECURITY-FIXTURE';
  db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES(?,'talk',?,'骨胶原',?,'ready',?,?)").run(video,ids.a,videoCopy,at,at);
  db.prepare('INSERT INTO benchmark_videos VALUES(?,?,?,?,?)').run(video,item.id,chat.id,1,at);
  const detail=(await request('/benchmarks/'+item.id,undefined,'b')).json();
  assert.equal(detail.videos[0].id,video);
  assert.equal(detail.videos[0].copy,undefined);
  assert.equal(detail.videos[0].namingInput,undefined);
  assert.equal(JSON.parse((db.prepare('SELECT state_json FROM conversations WHERE id=?').get(chat.id) as any).state_json).privateNotes,marker);
});

test('对标成片从归因索引查，按归因顺序返回，保留转发标记和截至当前的播放量',async()=>{
  const {item}=await collect(),chat=(await request('/workspace/chats/open',{benchmarkId:item.id})).json();
  const first=randomUUID(),second=randomUUID(),account=randomUUID();
  db.prepare("INSERT INTO accounts(id,name,group_id,user_id) VALUES(?,'测试号','g1',?)").run(account,ids.a);
  const video=db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,status,submitted_at,published_at,updated_at) VALUES(?,'talk',?,?,'测试产品',?,'published',?,?,?)");
  for(const id of [first,second])video.run(id,ids.a,account,copy,at-DAY,at-DAY,at);
  db.transaction(()=>{
    for(let i=0;i<1000;i++)video.run(randomUUID(),ids.b,null,'无关成片',at-DAY,at-DAY,at);
  })();
  const link=db.prepare('INSERT INTO benchmark_videos VALUES(?,?,?,?,?)');
  for(const id of [second,first])link.run(id,item.id,chat.id,1,at);
  db.prepare('INSERT INTO benchmark_hot_entries VALUES(?,?)').run(first,at);
  const stat=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method) VALUES(?,?,?,'work','',?,?,?,'publication')");
  stat.run(randomUUID(),account,first,at-DAY,71,at);
  stat.run(randomUUID(),account,first,at-DAY,99,at+1);
  db.exec('ANALYZE');
  const prepare=db.prepare.bind(db);let plan:string[]=[];
  db.prepare=((sql:string)=>{
    if(sql.includes('SELECT v.id,v.status,v.published_at,v.product,v.copy,u.name')){
      plan=(prepare('EXPLAIN QUERY PLAN '+sql).all(at,item.id) as {detail:string}[]).map(r=>r.detail);
    }
    return prepare(sql);
  }) as typeof db.prepare;
  const detail=(await request('/benchmarks/'+item.id)).json();
  assert.deepEqual(detail.videos.map((v:any)=>[v.id,v.plays,v.hot]),[[second,0,false],[first,71,true]]);
  assert.equal(detail.hits,1);assert.equal(detail.bestPlays,71);
  assert.ok(plan.some(p=>p.includes('SEARCH b USING INDEX benchmark_videos_benchmark')),plan.join('\n'));
  assert.ok(!plan.some(p=>p==='SCAN v'),plan.join('\n'));
});

test('migration14 then15, seeds52, preserves checksums and upgrades populated13 without rebuilding tables',()=>{
  assert.equal((db.prepare('SELECT COUNT(*) n FROM festivals').get() as any).n,52);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version=14').get());
  const file=join(dir,'old.sqlite'),old=new Database(file);old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');
  for(const m of migrations.filter(m=>m.version<=13)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),at);}
  const sql=(old.prepare("SELECT sql FROM sqlite_master WHERE name='assignments'").get() as any).sql;old.close();const upgraded=openDatabase(file);assert.equal((upgraded.prepare("SELECT sql FROM sqlite_master WHERE name='assignments'").get() as any).sql,sql);assert.equal((upgraded.prepare('SELECT COUNT(*) n FROM schema_migrations').get() as any).n,migrations.length);for(const name of ['account_reads','stats_covers','benchmarks','festivals'])assert.ok(upgraded.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);assert.deepEqual((upgraded.prepare('SELECT version FROM schema_migrations ORDER BY rowid').all() as any[]).map(m=>m.version).filter(v=>v>13),migrations.filter(m=>m.version>13).map(m=>m.version));upgraded.close();
});
test('three dedup layers, collector idempotency, nullable counts and company/group/mine filters',async()=>{
  const first=await collect();assert.equal(first.item.initialStats.shares.value,12000);assert.equal(first.item.initialStats.likes.value,0);assert.equal(first.item.initialStats.comments,undefined);
  assert.equal((await collect({},'b')).duplicate,true);assert.equal((await collect({},'b')).item.collectorCount,2);
  const cross=await collect({dedupKey:'douyin:98765',shareUrl:'https://v.douyin.com/other/',text:copy.replaceAll('，','。')});assert.equal(cross.duplicate,true);
  assert.equal((await request('/benchmarks?scope=mine',undefined,'b')).json().total,1);assert.equal((await request('/benchmarks?scope=group',undefined,'away')).json().total,1);
  const check=await request('/benchmarks/check',{keys:['douyin:12345']});assert.equal(check.json().items.length,1);
  assert.equal((await request('/benchmarks',{platform:'file',text:'别的文案',category:'骨胶原',stats:{likes:2}})).statusCode,400);
});
test('member leaves shared entry, other member cannot edit; leader deletes globally; old conversation survives',async()=>{
  const {item}=await collect();const chat=(await request('/workspace/chats/open',{benchmarkId:item.id,text:'客户端伪造的原文'})).json();assert.equal(chat.source,copy);assert.equal(chat.benchmarkId,item.id);
  assert.equal((await request('/benchmarks/'+item.id,{text:'改别人的'},'b','PATCH')).statusCode,403);
  await collect({},'b');const leave=await request('/benchmarks/'+item.id,undefined,'a','DELETE');assert.equal(leave.json().deleted,false);assert.equal((await request('/benchmarks/'+item.id,undefined,'a')).statusCode,200);
  assert.equal((await request('/benchmarks/'+item.id,undefined,'lead','DELETE')).json().deleted,true);
  const action=await request('/workspace/chats/'+chat.id+'/action',{expectedVersion:chat.version,action:'generate',mode:'rewrite'});assert.equal(action.statusCode,200,action.body);assert.equal(action.json().state.cards.length,3);
  assert.equal((await request('/workspace/chats/open',{benchmarkId:item.id})).statusCode,404);
});
test('leader assignment only own active members, generated drafts remove assignment; attribution and revision recheck',async()=>{
  const {item}=await collect();assert.equal((await request('/benchmarks/'+item.id+'/assign',{assigneeId:ids.b},'lead')).statusCode,403);
  assert.equal((await request('/benchmarks/'+item.id+'/assign',{assigneeId:ids.a},'admin')).statusCode,403);
  assert.equal((await request('/benchmarks/'+item.id+'/assign',{assigneeId:ids.a},'lead')).statusCode,200);
  assert.equal((await request('/workspace')).json().benchmark.assigned.length,1);
  const chat=(await request('/workspace/chats/open',{benchmarkId:item.id})).json(),generated=await request('/workspace/chats/'+chat.id+'/action',{expectedVersion:chat.version,action:'generate',mode:'rewrite'});assert.equal(generated.statusCode,200,generated.body);
  assert.equal((await request('/workspace')).json().benchmark.assigned.length,0);
  const text=generated.json().state.cards[0].versions[0],id=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES(?,'talk',?,'骨胶原',?,'ready',?,?)").run(id,ids.a,text,at,at);
  reconcileBenchmarkVideos(db,at);assert.equal((db.prepare('SELECT benchmark_id FROM benchmark_videos WHERE video_id=?').get(id) as any).benchmark_id,item.id);
  db.prepare("UPDATE videos SET copy='完全不相关的短句' WHERE id=?").run(id);reconcileBenchmarkVideos(db,at);assert.equal(db.prepare('SELECT 1 FROM benchmark_videos WHERE video_id=?').get(id),undefined);
  assert.equal((await request('/benchmarks/ranking')).json().items[0].imitations,1);
});
test('festival dates, editable reminder/product ownership, custom lifecycle and builtins protected',async()=>{
  const rows=festivalList(db,at),expected:Record<string,string>={'立冬':'2026-11-07','冬至':'2026-12-22','感恩节':'2026-11-26','腊八':'2027-01-15','除夕':'2027-02-05','春节':'2027-02-06','元宵':'2027-02-20'};
  for(const [name,date]of Object.entries(expected))assert.equal(rows.find(r=>r.name.startsWith(name))?.date,date,name);
  const f=rows.find(r=>r.name==='立冬')!;assert.equal((await request('/admin/festivals/'+f.id,{lead:10,products:['鱼油']},'a','PATCH')).statusCode,403);
  assert.equal((await request('/admin/festivals/'+f.id,{lead:10,products:['鱼油']},'admin','PATCH')).statusCode,200);assert.equal(festivalList(db,at).find(r=>r.id===f.id)?.source,'admin');
  await request('/admin/festivals/'+f.id,{remind:false},'admin','PATCH');let unchanged=festivalList(db,at).find(r=>r.id===f.id)!;assert.equal(unchanged.lead,10);assert.deepEqual(unchanged.products,['鱼油']);assert.equal(unchanged.remind,false);
  await request('/admin/festivals/'+f.id,{products:['骨胶原']},'admin','PATCH');unchanged=festivalList(db,at).find(r=>r.id===f.id)!;assert.equal(unchanged.lead,10);assert.equal(unchanged.remind,false);assert.deepEqual(unchanged.products,['骨胶原']);
  assert.equal((await request('/admin/festivals/'+f.id,undefined,'admin','DELETE')).statusCode,400);
  const c=await request('/admin/festivals',{name:'小聚日',kind:'节日',rule:'nth:11-2-0',theme:'和家人聚聚',products:['鱼油']},'admin');assert.equal(c.statusCode,200,c.body);assert.equal((await request('/admin/festivals/'+c.json().id,undefined,'admin','DELETE')).statusCode,200);
  assert.equal(copyDice('早上，来一杯！','早上 来一杯'),1);
});

test('first collector keeps imitation/hit/plays credit after another collector leaves and a video ages out of the live hot list',async()=>{
  const {item}=await collect();await collect({},'b');
  const chat=(await request('/workspace/chats/open',{benchmarkId:item.id})).json();
  const made=(await request('/workspace/chats/'+chat.id+'/action',{expectedVersion:chat.version,action:'generate',mode:'rewrite'})).json();
  const account=randomUUID(),video=randomUUID();
  db.prepare('INSERT INTO accounts(id,name,group_id,user_id) VALUES(?,?,?,?)').run(account,'合成号','g1',ids.a);
  db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,status,published_at,submitted_at,updated_at) VALUES(?,'talk',?,?,'骨胶原',?,'published',?,?,?)").run(video,ids.a,account,made.state.cards[0].versions[0],at,at,at);
  db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo) VALUES(?,?,?,?,?,'','submit',1,'{}',?,0)").run(randomUUID(),video,ids.a,'naming:'+video,'安然-骨胶原-原名.avi',at);
  db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,shares,captured_at,match_method) VALUES(?,?,?,'test','合成描述',?,2000,6,?,'publication')").run(randomUUID(),account,video,at,at);
  reconcileBenchmarkVideos(db,at);let rank=(await request('/benchmarks/ranking?period=all')).json().items;
  assert.deepEqual(rank.map((r:any)=>[r.id,r.imitations,r.published,r.hits,r.plays]),[[ids.a,1,1,1,2000]]);
  const expectedName=videoName({product:'骨胶原',filename:'安然-骨胶原-原名.avi',copy:made.state.cards[0].versions[0]});
  const detail=(await request('/benchmarks/'+item.id)).json();assert.equal(detail.title,'准备一杯');assert.equal(detail.videos[0].displayName,expectedName);
  const hot=(await request('/workspace/hot')).json().hot.find((v:any)=>v.id===video);assert.equal(hot.displayName,expectedName);assert.equal(hot.benchmarkId,item.id);assert.equal(hot.product,'骨胶原');
  await request('/benchmarks/'+item.id,undefined,'b','DELETE');at+=9*DAY;
  db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,shares,captured_at,match_method) VALUES(?,?,?,'test','后来的快照',?,9000,0,?,'publication')").run(randomUUID(),account,video,at-9*DAY,at);
  reconcileBenchmarkVideos(db,at);rank=(await request('/benchmarks/ranking?period=all')).json().items;
  assert.equal(rank[0].hits,1);assert.equal(rank[0].plays,9000);assert.equal((await request('/benchmarks/'+item.id)).json().videos[0].hot,true);
  assert.equal((await request('/workspace/hot')).json().hot.some((v:any)=>v.id===video),false);
});

test('company pagination returns60 without repeats, manual category remains filterable, demo detail cannot cross scope',async()=>{
  const {item}=await collect();const original=db.prepare('SELECT * FROM benchmarks WHERE id=?').get(item.id) as any;
  const columns=Object.keys(original),insert=db.prepare(`INSERT INTO benchmarks(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`);
  for(let i=0;i<65;i++){const row={...original,id:randomUUID(),dedup_key:'douyin:page'+i,share_url:'https://www.douyin.com/video/'+i,category:'手填品类',created_at:at-i-1};insert.run(...columns.map(k=>(row as any)[k]));}
  const first=(await request('/benchmarks?days=0')).json(),next=(await request('/benchmarks?days=0&cursor='+first.nextCursor)).json();assert.equal(first.items.length,60);assert.equal(next.items.length,6);assert.equal(new Set([...first.items,...next.items].map(b=>b.id)).size,66);assert.equal(next.nextCursor,null);
  assert.equal((await request('/benchmarks?category='+encodeURIComponent('手填品类'))).json().total,65);
  const hidden={...original,id:randomUUID(),dedup_key:'douyin:demo',demo:1};insert.run(...columns.map(k=>(hidden as any)[k]));assert.equal((await request('/benchmarks/'+hidden.id)).statusCode,404);
});
test('native collection guard, covers whitelist and public authenticated visibility',async()=>{
  const noNative={...headers.a};delete noNative['sec-haomai-native'];delete noNative['x-haomai-ai-bridge'];const r=await app.inject({url:'/api/benchmarks',method:'POST',headers:noNative,payload:{platform:'file',text:copy,category:'骨胶原'}});assert.equal(r.statusCode,403);
  const id=randomUUID();db.prepare('INSERT INTO benchmark_covers VALUES(?,?,?,?,?)').run(id,ids.a,id+'.jpg',1,at);mkdirSync(join(dir,'media'));writeFileSync(join(dir,'media',id+'.jpg'),'x');assert.equal(referencedMedia(db).has(id+'.jpg'),true);
  assert.equal((await request('/benchmark-covers/'+id,undefined,'b')).statusCode,404);await collect({coverId:id});assert.equal((await request('/benchmark-covers/'+id,undefined,'b')).statusCode,200);
});
test('refresh per entry skips once, runs every3days within30days, skips publishing and retains failed snapshot',async()=>{
  const once=await collect({platform:'wechat',dedupKey:'wechat:once',shareUrl:'https://weixin.qq.com/sph/once',shortUri:'once',text:'完全不同的无统计视频文案',stats:{}});assert.equal(once.item.refreshStatus,'once');
  const {item}=await collect({platform:'wechat',dedupKey:'wechat:1',shareUrl:'https://weixin.qq.com/sph/example',shortUri:'example'});assert.equal(item.refreshStatus,'auto');
  assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items.length,0);
  at+=4*DAY;assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:true})).json().items.length,0);
  assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items.length,1);
  const failed=await request('/workspace/benchmark-refresh/result',{id:item.id,failed:true});assert.equal(failed.statusCode,200,failed.body);const detail=(await request('/benchmarks/'+item.id)).json();assert.equal(detail.currentStats.shares.value,12000);assert.equal(detail.refreshStatus,'missed');
  assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items.length,0);
  at+=31*DAY;assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items.length,0);
});

const raw=(value:unknown)=>({choices:[{message:{content:JSON.stringify(value)}}]});
const ready=()=>{settings.update({key:'synthetic-benchmark-model-key',dailyLimit:1});const r=settings.read();settings.tested('model',r.revision,true,5);};
const product=(name:string)=>db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES(?,'talk',?,?,'','ready',?,?)").run(randomUUID(),ids.a,name,at,at);
async function finish(need:any,value:unknown,who='a'){
  assert.ok(need?.jobId);const claim=await request('/device/ai-jobs/'+need.jobId+'/claim',{requestHash:need.requestHash},who);assert.equal(claim.statusCode,200,claim.body);
  return request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(value)},who);
}
test('native three AI flows: prompts, validated roundtrip, first valid company answer, admin preservation and quota exemption; no server outbound',async()=>{
  ready();product('修正骨胶原维D');product('诺特骨胶原');
  await request('/admin/festivals/lidong',{products:['鱼油']},'admin','PATCH');
  let pending=await request('/workspace/benchmark-background',{}),need=pending.json().needModel;assert.match(need.request.messages[0].content,/品类名 2 到 6 个字/);assert.match(need.request.messages[0].content,/修正骨胶原维D/);
  assert.equal((await request('/workspace/benchmark-background',{},'b')).json().done,true);
  const result=await finish(need,{categories:[{name:'骨胶原',products:['修正骨胶原维D','诺特骨胶原']}]});assert.equal(result.statusCode,200,result.body);assert.equal(result.json().done,true);
  const repeat=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw({categories:[{name:'骨胶原',products:['修正骨胶原维D','诺特骨胶原']}]})});assert.equal(repeat.statusCode,200,repeat.body);
  assert.equal(readSetting(db,'product-categories-v1').categories[0].name,'骨胶原');
  pending=await request('/workspace/benchmark-identify',{title:'分享',text:copy});need=pending.json().needModel;assert.match(need.request.messages[0].content,/只能从【品类表】里挑一个/);
  const identified=await finish(need,{category:'益生菌',sure:true,product:'某牌益生菌'});assert.equal(identified.statusCode,200,identified.body);assert.equal(identified.json().sure,false);assert.equal(identified.json().category,'');
  assert.equal((await request('/workspace/benchmark-identify',{title:'x',text:copy})).statusCode,429);
  pending=await request('/workspace/benchmark-background',{});need=pending.json().needModel;assert.match(need.request.messages[0].content,/保健食品不能往治病上靠/);
  const targets=festivalList(db,at).filter(f=>f.source!=='admin');assert.equal(targets.length,51);
  const matched=await finish(need,{matches:targets.map(f=>({id:f.id,products:f.id==='dongzhi'?['骨胶原','不存在的品类','骨胶原']:[]}))});assert.equal(matched.statusCode,200,matched.body);assert.equal((await request('/workspace/benchmark-background',{})).json().done,true);
  assert.deepEqual(JSON.parse((db.prepare("SELECT products_json FROM festivals WHERE id='lidong'").get() as any).products_json),['鱼油']);
  assert.deepEqual(JSON.parse((db.prepare("SELECT products_json FROM festivals WHERE id='dongzhi'").get() as any).products_json),['骨胶原']);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE user_id=? AND action IN ('后台品类','后台节日')").get(ids.a) as any).n,2);
});
async function failModel(need:any,who='a'){
  assert.ok(need?.jobId);const claim=await request('/device/ai-jobs/'+need.jobId+'/claim',{requestHash:need.requestHash},who);assert.equal(claim.statusCode,200,claim.body);
  return request(need.resultPath,{action:'modelResult',jobId:need.jobId,error:{code:'AI_TIMEOUT'}},who);
}
test('a failed background task waits 10 min, then 1 h, instead of being taken again on every poll; new content starts at once',async()=>{
  // 11-16 21:07–22:17: the model call failed every time and the same 好麦 took the task again 30 s later, 139 times.
  ready();product('修正骨胶原');
  const poll=async(who='a')=>(await request('/workspace/benchmark-background',{},who)).json();
  let failed=await failModel((await poll()).needModel);assert.equal(failed.statusCode,502,failed.body);
  assert.equal((await poll('b')).done,true);
  at+=9*60000;assert.equal((await poll()).done,true);
  at+=2*60000;failed=await failModel((await poll()).needModel);assert.equal(failed.statusCode,502,failed.body);
  at+=11*60000;assert.equal((await poll()).done,true);assert.equal(readSetting(db,'benchmark-background-failed-v1').count,2);
  product('诺特益生菌');const fresh=(await poll()).needModel;assert.ok(fresh?.jobId);
  const good=await finish(fresh,{categories:[{name:'骨胶原',products:['修正骨胶原']},{name:'益生菌',products:['诺特益生菌']}]});assert.equal(good.statusCode,200,good.body);
  assert.deepEqual(readSetting(db,'benchmark-background-failed-v1'),{});
  assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE action='后台品类'").get() as any).n,3);
});

async function warmBackgroundBackoff(who='a') {
  ready();
  product('修正骨胶原');
  const pending=await request('/workspace/benchmark-background',{});
  const failed=await failModel(pending.json().needModel);
  assert.equal(failed.statusCode,502,failed.body);
  const first=await request('/workspace',undefined,who);
  assert.equal(first.statusCode,200,first.body);
  assert.equal(first.json().benchmarkBackground,null);
  const until=readSetting(db,'benchmark-background-failed-v1').until as number;
  const poll=()=>app.inject({url:'/api/workspace',headers:{...headers[who],'if-none-match':String(first.headers.etag)}});
  return {first,poll,until};
}

test('workbench ETag stays warm before background backoff ends and carries the task at the deadline',async()=>{
  const {first,poll,until}=await warmBackgroundBackoff();
  at=until-1;
  assert.equal((await poll()).statusCode,304);
  at=until;
  const next=await poll();
  assert.equal(next.statusCode,200,next.body);
  assert.notEqual(next.headers.etag,first.headers.etag);
  assert.equal(next.json().benchmarkBackground.kind,'categories');
});

test('background backoff expiry leaves the leader’s warm workspace on the cheap 304 path',async t=>{
  const {poll,until}=await warmBackgroundBackoff('lead');
  const prepare=t.mock.method(db,'prepare');
  at=until-1;
  assert.equal((await poll()).statusCode,304);
  at=until;
  assert.equal((await poll()).statusCode,304);
  assert.ok(!prepare.mock.calls.some(call=>String(call.arguments[0]).includes('SELECT v.*,a.name account')));
});
test('invalid AI mapping requests repair; expired company lease permits another client and stale answer cannot overwrite',async()=>{
  ready();product('修正骨胶原');const pending=(await request('/workspace/benchmark-background',{})).json().needModel;
  const repaired=await finish(pending,{categories:[{name:'鱼油',products:['不存在的产品']}]});assert.equal(repaired.statusCode,200,repaired.body);const repair=repaired.json().needModel;assert.ok(repair?.jobId);assert.equal(readSetting(db,'product-categories-v1'),null);
  at+=6*60000;product('诺特益生菌');const next=(await request('/workspace/benchmark-background',{},'b')).json().needModel;assert.ok(next?.jobId);
  const stale=await finish(repair,{categories:[{name:'骨胶原',products:['修正骨胶原']}]});assert.equal(stale.statusCode,409,stale.body);assert.equal(readSetting(db,'product-categories-v1'),null);
  const good=await finish(next,{categories:[{name:'骨胶原',products:['修正骨胶原']}]},'b');assert.equal(good.statusCode,200,good.body);assert.equal(readSetting(db,'product-categories-v1').categories.length,2);assert.deepEqual(readSetting(db,'product-categories-v1').categories[1],{name:'益生菌',products:['诺特益生菌']});
});
test('refresh daily ten and five second result spacing; capabilities do not enable a count-free entry',async()=>{
  const first=await collect({platform:'wechat',dedupKey:'wechat:one',shareUrl:'https://weixin.qq.com/sph/one',shortUri:'one'});
  const base=db.prepare('SELECT * FROM benchmarks WHERE id=?').get(first.item.id) as any;
  for(let n=0;n<11;n++)db.prepare('INSERT INTO benchmarks('+Object.keys(base).join(',')+') VALUES('+Object.keys(base).map(()=>'?').join(',')+')').run(...Object.values({...base,id:randomUUID(),dedup_key:'wechat:extra'+n,share_url:'https://weixin.qq.com/sph/extra'+n,short_uri:'extra'+n}));
  at+=4*DAY;const batch=(await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items;assert.equal(batch.length,10);assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items.length,0);
  assert.equal((await request('/workspace/benchmark-refresh/result',{id:batch[0].id,stats:{likes:'2.1万'}})).statusCode,200);
  assert.equal((await request('/workspace/benchmark-refresh/result',{id:batch[1].id,stats:{shares:2}})).statusCode,429);
  at+=5001;assert.equal((await request('/workspace/benchmark-refresh/result',{id:batch[1].id,stats:{shares:2}})).statusCode,200);
  at+=DAY;assert.equal((await request('/workspace/benchmark-refresh/claim',{publishing:false})).json().items.length,10);
});
test('cover is actually decoded/reencoded JPEG under480px150KB; shared visibility and deleted conversation retention',async()=>{
  const bytes=await sharp({create:{width:1600,height:2400,channels:3,background:'#654321'}}).png().toBuffer(),boundary='cover-boundary';
  const payload=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="test.png"\r\nContent-Type: image/png\r\n\r\n'),bytes,Buffer.from('\r\n--'+boundary+'--\r\n')]);
  const upload=await app.inject({url:'/api/workspace/benchmark-cover',method:'POST',headers:{...headers.a,'content-type':'multipart/form-data; boundary='+boundary},payload});assert.equal(upload.statusCode,200,upload.body);
  const {coverId,coverUrl}=upload.json(),created=await collect({coverId}),chat=(await request('/workspace/chats/open',{benchmarkId:created.item.id},'b')).json();assert.ok(chat.id);
  let image=await request(coverUrl.slice(4),undefined,'b');assert.equal(image.statusCode,200);const meta=await sharp(image.rawPayload).metadata();assert.equal(meta.format,'jpeg');assert.ok(meta.width!<=480);assert.ok(image.rawPayload.length<=150*1024);
  await request('/benchmarks/'+created.item.id,undefined,'lead','DELETE');image=await request(coverUrl.slice(4),undefined,'b');assert.equal(image.statusCode,200);assert.equal((await request(coverUrl.slice(4),undefined,'away')).statusCode,404);
});
