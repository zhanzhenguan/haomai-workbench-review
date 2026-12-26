import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {resolve} from 'node:path';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig,type Config} from '../../src/server/infra/config';
import {createSession,DAY,getUser} from '../../src/server/auth/auth';
import {groupHotRanking,hotRanking,hotThreshold,visibleHot} from '../../src/server/modules/hot/hot-ranking';
import {applyAccountMerge,decisionSha256,planAccountMerge,planJson,sha256} from '../../src/server/modules/account/account-merge';
import {removeAccountUser} from '../../src/server/auth/account-identity';
import {permissionFlags} from '../../src/server/auth/permission-flags';
import {testOutput} from '../helpers/test-output';
import {rankingFixture,rankingNow} from '../helpers/ranking-fixture';

let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,dataDir:string,now:number;
let f:ReturnType<typeof rankingFixture>,headers:Record<string,Record<string,string>>,config:Config;
beforeEach(async()=>{
  now=rankingNow;dataDir=mkdtempSync(resolve(testOutput,'ranking-api-'));db=openDatabase(resolve(dataDir,'synthetic.sqlite'));
  f=rankingFixture(db,now);config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dataDir});
  app=await buildApp({config,db,now:()=>now,staticFiles:false,relayFetch:async()=>{throw Error('No upstream in offline ranking tests');}});
  headers={};for(const [name,id] of Object.entries(f.users)){
    const deviceId='ranking-'+name,s=createSession(db,config,id,'token',now,deviceId);
    headers[name]={authorization:'Bearer '+s.token,'x-device-id':deviceId};
  }
});
afterEach(async()=>{await app.close();db.close();});
const get=(url:string,who='member')=>app.inject({url,headers:headers[who]});
const post=(url:string,payload:unknown,who='member',method:'POST'|'PUT'='POST')=>app.inject({method,url,payload:payload as any,headers:headers[who]});
const rank=async(scope='group',who='member')=>{const r=await get('/api/workspace/hot?scope='+scope,who);assert.equal(r.statusCode,200,r.body);return r.json();};
const requested=()=>db.prepare('SELECT id,preview_requested_at FROM videos WHERE preview_requested_at IS NOT NULL ORDER BY id').all() as {id:string;preview_requested_at:number}[];

function countGroupQueries(){
  let count=0;
  const prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>{
    if(sql.includes('FROM users au CROSS JOIN accounts')&&sql.includes('AND u.group_id=? AND au.group_id=?'))count++;
    return prepare(sql);
  }) as typeof db.prepare;
  return ()=>count;
}
const groupList=(who='member',at=now)=>groupHotRanking(db,getUser(db,f.users[who])!,at);

test('same-group candidates are shared and personal removals refill the top 30 only for their viewer',async()=>{
  const ids=Array.from({length:32},(_,i)=>f.video(100-i));
  const queries=countGroupQueries();
  assert.deepEqual(groupList().map(row=>row.id),ids.slice(0,30));
  assert.deepEqual(groupList('leader'),groupList());
  assert.equal(queries(),1);
  const url='/api/workspace/hot/'+ids[0];
  assert.equal((await app.inject({method:'DELETE',url,headers:headers.member})).statusCode,200);
  assert.deepEqual(groupList().map(row=>row.id),ids.slice(1,31));
  assert.deepEqual(groupList('leader').map(row=>row.id),ids.slice(0,30));
  assert.equal((await post(url+'/restore',{})).statusCode,200);
  assert.equal(groupList()[0].id,ids[0]);
  assert.equal(queries(),1);
  assert.equal((await app.inject({method:'DELETE',url:url+'?scope=company',headers:headers.admin})).statusCode,200);
  const before=queries();
  assert.equal(groupList()[0].id,ids[1]);
  assert.deepEqual(groupList('leader'),groupList());
  assert.equal(queries(),before+1);
  assert.equal((await post(url+'/restore?scope=company',{},'admin')).statusCode,200);
  assert.equal(groupList()[0].id,ids[0]);
  assert.equal(queries(),before+2);
});

test('group reuse fences reading corrections, video and source edits, roster and account changes',()=>{
  const id=f.video(70,{captured:now-1000}),fallback=f.video(35);
  const queries=countGroupQueries();
  assert.equal(groupList()[0].id,id);
  f.stat(id,2,{captured:now});
  assert.deepEqual(groupList().map(row=>row.id),[fallback]);
  const owner=f.users.maker1;
  db.prepare("UPDATE videos SET product='新产品',copy='新文案',cover_path='/new-cover',preview_path='/new-video' WHERE id=?").run(fallback);
  assert.deepEqual(groupList().map(({product,text,img,video})=>({product,text,img,video})),
    [{product:'新产品',text:'新文案',img:'/new-cover',video:'/new-video'}]);
  db.prepare(`INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at)
    VALUES(?,?,?,'offline-source','新文件.mp4','','submit','{"traffic":true}',?)`).run(randomUUID(),fallback,owner,now);
  assert.equal(groupList()[0].traffic,true);
  db.prepare("UPDATE users SET role='leader' WHERE id=?").run(owner);
  assert.equal(groupList()[0].id,fallback);
  assert.equal(queries(),5);
  db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(owner);
  assert.deepEqual(groupList(),[]);
  assert.equal(groupList('maker2')[0].id,fallback);
  db.prepare("UPDATE users SET group_id='g1' WHERE id=?").run(owner);
  assert.equal(groupList()[0].id,fallback);
  const beforeRetire=queries();
  removeAccountUser(db,owner,f.accounts.maker1,now);
  assert.equal(groupList()[0].id,fallback,'historical ranking keeps retired accounts');
  assert.equal(queries(),beforeRetire+1);
  const name=groupList()[0].account;
  const keep=randomUUID();
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,'g1')").run(keep,name,f.users.member);
  assert.equal(groupList()[0].id,fallback);
  const beforeMerge=queries();
  const plan=planAccountMerge(db);
  assert.equal(plan.groups[0].keep.id,keep);
  assert.equal(applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now).groups,1);
  assert.equal(groupList()[0].id,fallback);
  assert.equal(queries(),beforeMerge+1);
});

test('group reuse respects midnight, the inclusive seven-day cutoff, future corrections and demo grants',()=>{
  const midnight=Date.parse('2026-10-29T00:00:00+08:00');
  const expiry=midnight+10;
  const edge=f.video(90,{published:expiry-7*DAY,captured:now-1});
  const corrected=f.video(80,{captured:now-1});
  f.stat(corrected,0,{captured:expiry+10});
  const upcoming=f.video(60,{published:expiry+20,captured:now-1});
  const queries=countGroupQueries();
  assert.deepEqual(groupList('member',midnight-1).map(row=>row.id),[edge,corrected]);
  assert.equal(groupList('leader',midnight)[0].id,edge);
  assert.equal(queries(),2);
  assert.equal(groupList('member',expiry)[0].id,edge);
  assert.equal(queries(),2);
  assert.equal(groupList('member',expiry+1)[0].id,corrected);
  assert.deepEqual(groupList('member',expiry+10),[]);
  assert.deepEqual(groupList('member',expiry+20).map(row=>row.id),[upcoming]);
  assert.deepEqual(groupList('member',midnight-1).map(row=>row.id),[edge,corrected]);
  const flags=permissionFlags as {isolateDemo:boolean};
  const previous=flags.isolateDemo;
  try {
    flags.isolateDemo=true;
    const viewer=getUser(db,f.users.member)!;
    const before=queries();
    assert.deepEqual(groupHotRanking(db,{...viewer,demo:1},midnight-1),[]);
    assert.equal(queries(),before);
    db.prepare('UPDATE videos SET demo=1 WHERE id=?').run(edge);
    assert.deepEqual(groupList('member',midnight-1).map(row=>row.id),[corrected]);
  } finally {flags.isolateDemo=previous;}
});

test('rolled-back and second-connection writes cannot leave stale candidates',()=>{
  const id=f.video(100);
  assert.equal(groupList()[0].shares,100);
  const update=db.prepare('UPDATE account_stats SET shares=? WHERE video_id=?');
  assert.throws(db.transaction(()=>{
    update.run(50,id);
    assert.equal(groupList()[0].shares,50);
    throw Error('rollback');
  }),/rollback/);
  assert.equal(groupList()[0].shares,100);
  const writer=openDatabase(resolve(dataDir,'synthetic.sqlite'));
  try {
    writer.prepare('UPDATE account_stats SET shares=25 WHERE video_id=?').run(id);
    assert.equal(groupList('leader')[0].shares,25);
  } finally {writer.close();}
});

test('traffic only comes from the exact source JSON boolean and leaves the mixed top 30 unchanged',async()=>{
  const ids=Array.from({length:32},(_,k)=>f.video(100-k));
  const source=db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at) VALUES(?,?,?,?,'fixture.mp4','','submit',?,?)");
  for(const [index,traffic] of [true,false,'true',1].entries())source.run(randomUUID(),ids[index],f.users.maker1,'traffic-'+index,JSON.stringify({traffic}),now);
  db.prepare("UPDATE videos SET product='流量视频' WHERE id=?").run(ids[4]);
  for(const scope of ['group','company']){
    const result=await rank(scope);assert.deepEqual(result.hot.map((h:any)=>h.id),ids.slice(0,30));
    assert.equal(result.hot[0].traffic,true);assert.ok(result.hot.slice(1).every((h:any)=>h.traffic===false));
  }
});

test('爆款拿掉仅影响自己的列表，公司拿掉需管理员且可恢复，读数和视频保持不变',async()=>{
  const id=f.video(8);await rank();const before=db.prepare('SELECT * FROM videos WHERE id=?').get(id),stats=db.prepare('SELECT * FROM account_stats WHERE video_id=?').all(id);
  const del=(who:string,scope:string)=>app.inject({method:'DELETE',url:'/api/workspace/hot/'+id+'?scope='+scope,headers:headers[who]});
  assert.equal((await del('member','company')).statusCode,403);
  assert.equal((await del('leader','mine')).statusCode,403);
  assert.equal((await del('member','mine')).statusCode,200);
  assert.equal((await del('member','mine')).statusCode,200);
  assert.equal((await rank()).hot.length,0);assert.equal((await rank('company')).hot.length,0);
  assert.equal((await rank('company','maker1')).hot.length,1);
  assert.equal((await post('/api/workspace/hot/'+id+'/restore?scope=mine',{})).statusCode,200);
  assert.equal((await rank()).hot.length,1);
  assert.equal((await del('admin','company')).statusCode,200);
  assert.equal((await rank('company','maker1')).hot.length,0);
  assert.equal((await get('/api/workspace/hot-removed?scope=company','admin')).json().items[0].id,id);
  assert.equal((await post('/api/workspace/hot/'+id+'/restore?scope=company',{},'member')).statusCode,403);
  assert.equal((await post('/api/workspace/hot/'+id+'/restore?scope=company',{},'admin')).statusCode,200);
  assert.equal((await rank()).hot.length,1);assert.deepEqual(db.prepare('SELECT * FROM videos WHERE id=?').get(id),before);
  assert.deepEqual(db.prepare('SELECT * FROM account_stats WHERE video_id=?').all(id),stats);
});

test('default threshold 5 excludes 5, includes 6 consistently in all four rankings',async()=>{
  const five=f.video(5),six=f.video(6),foreign=f.video(6,{maker:'maker2'});
  assert.equal(hotThreshold(db),5);
  const group=await rank(),company=await rank('company');
  const admin=(await get('/api/dashboard','admin')).json(),leader=(await get('/api/dashboard','leader')).json();
  assert.deepEqual(group.hot.map((v:any)=>v.id),[six]);assert.deepEqual(leader.hot.map((v:any)=>v.id),[six]);
  assert.deepEqual(company.hot,admin.hot);assert.equal(company.hot.length,2);
  assert.ok(!requested().some(v=>v.id===five));assert.ok(requested().some(v=>v.id===foreign));
  assert.equal(admin.hotThreshold,5);assert.equal(leader.hotThreshold,5);
});
test('threshold 0 includes 1 immediately, excludes 0; persists in a new SQLite connection',async()=>{
  const zero=f.video(0),one=f.video(1);
  assert.equal((await rank()).hot.length,0);
  assert.equal((await post('/api/admin/hot-settings',{sharesThreshold:0},'admin','PUT')).statusCode,200);
  assert.deepEqual((await rank()).hot.map((v:any)=>v.id),[one]);assert.ok(!requested().some(v=>v.id===zero));
  assert.equal((await get('/api/dashboard','leader')).json().hotThreshold,0);
  const stored=JSON.parse((db.prepare("SELECT value_json FROM settings WHERE key='hot-ranking-v1'").get() as any).value_json);
  assert.deepEqual(stored,{sharesThreshold:0});assert.equal(hotThreshold(db),0);
  const reopened=openDatabase(resolve(dataDir,'synthetic.sqlite'));try{assert.equal(hotThreshold(reopened),0);}finally{reopened.close();}
});
test('only admin can read/change settings; integer bounds and strict payload do not touch AI settings',async()=>{
  const ai='{"synthetic":"preserve"}';db.prepare('INSERT INTO settings VALUES(?,?,?)').run('ai-settings-v1',ai,now);
  for(const who of ['member','leader']){
    assert.equal((await get('/api/admin/hot-settings',who)).statusCode,403);
    assert.equal((await post('/api/admin/hot-settings',{sharesThreshold:0},who,'PUT')).statusCode,403);
  }
  assert.equal((await app.inject({url:'/api/admin/hot-settings'})).statusCode,401);
  for(const value of [-1,100001,1.5,'5',null])assert.equal((await post('/api/admin/hot-settings',{sharesThreshold:value},'admin','PUT')).statusCode,400);
  assert.equal((await post('/api/admin/hot-settings',{sharesThreshold:5,dailyLimit:1},'admin','PUT')).statusCode,400);
  assert.equal((await post('/api/admin/hot-settings',{sharesThreshold:100000},'admin','PUT')).statusCode,200);
  assert.equal((await get('/api/admin/hot-settings','admin')).json().sharesThreshold,100000);
  assert.equal((db.prepare("SELECT value_json FROM settings WHERE key='ai-settings-v1'").get() as any).value_json,ai);
});
test('opening company requests every top 30 once, retains original timestamp and skips ready previews',async()=>{
  const ids=Array.from({length:33},(_,k)=>f.video(200-k,{maker:'maker'+(k%4+1)}));
  const ready=ids[4];f.media(ready,'preview',dataDir,Buffer.from('synthetic-mp4-api-range-only'));
  assert.equal(requested().length,0);
  const first=await rank('company');assert.equal(first.hot.length,30);assert.equal(requested().length,29);
  assert.ok(requested().every(v=>ids.slice(0,30).includes(v.id)));assert.ok(!requested().some(v=>v.id===ready));
  const previous=requested();now+=2000;await rank('company');await get('/api/dashboard','admin');
  assert.deepEqual(requested(),previous);assert.equal((await get('/api/workspace/hot?scope=invalid')).statusCode,400);
});
test('member group and leader dashboard also request all displayed entries above old six limit',async()=>{
  Array.from({length:31},(_,k)=>f.video(100-k));
  await rank();assert.equal(requested().length,30);
  db.exec('UPDATE videos SET preview_requested_at=NULL');
  const leader=await get('/api/dashboard','leader');assert.equal(leader.statusCode,200,leader.body);assert.equal(requested().length,30);
});
test('member can stream cross-group ranked cover/video and open its text; off-rank stays 403',async()=>{
  const ranked=f.video(99,{maker:'maker2'}),outside=f.video(5,{maker:'maker2'});
  const cover=f.media(ranked,'cover',dataDir,Buffer.from('synthetic-jpeg-api-only'));
  const preview=f.media(ranked,'preview',dataDir,Buffer.from('synthetic-mp4-api-range-only'));
  const hidden=f.media(outside,'preview',dataDir,Buffer.from('must-stay-private'));
  assert.equal((await get(cover)).statusCode,200);assert.equal((await get(preview)).statusCode,200);
  const range=await app.inject({url:preview,headers:{...headers.member,range:'bytes=0-8'}});assert.equal(range.statusCode,206);assert.equal(range.rawPayload.length,9);
  const chat=await post('/api/workspace/chats/open',{videoId:ranked});assert.equal(chat.statusCode,200,chat.body);assert.match(chat.json().source,/离线合成/);
  assert.equal((await get(hidden)).statusCode,403);assert.equal((await post('/api/workspace/chats/open',{videoId:outside})).statusCode,403);
  assert.equal((await post('/api/workspace/hot-preview',{videoId:outside})).statusCode,403);
  assert.equal((await app.inject({url:preview})).statusCode,401);
  assert.equal((await get(hidden,'maker2')).statusCode,200,'owner access remains intact');
});
test('a ranked video without copy answers a clear 400 instead of crashing; one with copy still opens',async()=>{
  const blank=f.video(98,{maker:'maker2'}),normal=f.video(97,{maker:'maker2'});db.prepare("UPDATE videos SET copy='' WHERE id=?").run(blank);
  const chat=await post('/api/workspace/chats/open',{videoId:blank});
  assert.equal(chat.statusCode,400,chat.body);assert.equal(chat.json().code,'SOURCE_TEXT_MISSING');assert.match(chat.json().message,/没登记文案/);
  assert.equal((db.prepare('SELECT count(*) n FROM conversations').get() as any).n,0);
  assert.equal((await post('/api/workspace/chats/open',{videoId:normal})).statusCode,200);
});
test('ranked access is the union of own group and company top 30; off-rank foreign is denied even above threshold',async()=>{
  const own=f.video(6),foreign=f.video(7,{maker:'maker2'});
  const ownMedia=f.media(own,'preview',dataDir,Buffer.from('own-group'));
  const foreignMedia=f.media(foreign,'preview',dataDir,Buffer.from('off-company'));
  Array.from({length:30},(_,k)=>f.video(100+k,{maker:'maker3'}));
  assert.ok(!(await rank('company')).hot.some((v:any)=>v.id===own||v.id===foreign));
  assert.equal((await get(ownMedia)).statusCode,200);assert.equal((await get(foreignMedia)).statusCode,403);
  assert.equal((await post('/api/workspace/chats/open',{videoId:own})).statusCode,200);
  assert.equal((await post('/api/workspace/chats/open',{videoId:foreign})).statusCode,403);
});
test('raising threshold revokes cross-group media/text permission without recreating session',async()=>{
  const id=f.video(8,{maker:'maker2'}),url=f.media(id,'preview',dataDir,Buffer.from('ranking-revoked'));
  assert.equal((await get(url)).statusCode,200);
  assert.equal((await post('/api/admin/hot-settings',{sharesThreshold:8},'admin','PUT')).statusCode,200);
  assert.equal((await get(url)).statusCode,403);assert.equal((await post('/api/workspace/chats/open',{videoId:id})).statusCode,403);
});
test('latest snapshot, seven-day interval, deterministic ties, all four groups and demo exclusion are shared',async()=>{
  const keep=f.video(6,{captured:now-1000});f.stat(keep,7,{captured:now});
  const stale=f.video(500,{captured:now-1000});f.stat(stale,5,{captured:now});
  f.video(500,{published:now-7*DAY-1});f.video(500,{published:now+1});f.video(500,{captured:now+1});f.video(500,{demo:1});
  const demoOwner=f.video(999,{maker:'maker4'});db.prepare('UPDATE users SET demo=1 WHERE id=?').run(f.users.maker4);
  const other2=f.video(7,{maker:'maker2',plays:2000}),other3=f.video(7,{maker:'maker3'});
  const ranked=hotRanking(db,now);assert.deepEqual(ranked.map(v=>v.id),[other2,...[keep,other3].sort()]);
  assert.ok(!ranked.some(v=>v.id===stale||v.id===demoOwner));
  assert.equal(requested().length,0);visibleHot(db,getUser(db,f.users.member)!,now,other2);assert.equal(requested().length,0,'permission reads do not request unrelated previews');
  db.prepare('UPDATE users SET demo=0 WHERE id=?').run(f.users.maker4);assert.equal(hotRanking(db,now)[0].groupId,'g4');
});

const previewKey=()=> 'g12345678/202611/'+randomUUID()+'.mp4';
const putWorkPreview=(account:string,external:string,key=previewKey())=>{
  db.prepare('INSERT INTO video_previews(video_id,account_id,external_id,object_key,bytes,uploaded_by,created_at) VALUES(NULL,?,?,?,?,?,?)').run(account,external,key,100,f.users.maker1,now);return key;
};
const enableStoredPreviews=async()=>{
  await app.close();
  // Offline signing only: no storage credentials and no network requests.
  config.videoStorage={cosOrigin:'https://bucket.invalid',cdnOrigin:'https://cdn.invalid',secretId:'',secretKey:'',cdnKey:''};
  app=await buildApp({config,db,now:()=>now,staticFiles:false});
};

test('hot preview finds work-key storage on any current ranked work and avoids redundant legacy requests',async()=>{
  const id=f.video(20,{external:'first-work'});f.stat(id,12,{maker:'maker2',external:'second-work'});
  const key=putWorkPreview(f.accounts.maker2,'second-work');await enableStoredPreviews();
  const group=await rank();assert.equal(group.hot[0].previewAvailable,true);assert.equal(requested().length,0);
  await get('/api/dashboard','leader');await get('/api/dashboard','admin');assert.equal(requested().length,0);
  const reply=await post('/api/workspace/hot-preview',{videoId:id});assert.equal(reply.statusCode,200);assert.equal(reply.json().pending,false);assert.equal(new URL(reply.json().url).pathname,'/'+key);assert.equal(requested().length,0);
  // A videoId object still has priority over all linked work-key objects.
  const direct=previewKey();db.prepare('INSERT INTO video_previews(video_id,object_key,bytes,uploaded_by,created_at) VALUES(?,?,?,?,?)').run(id,direct,100,f.users.maker1,now);
  assert.equal(new URL((await post('/api/workspace/hot-preview',{videoId:id})).json().url).pathname,'/'+direct);
});

test('work-key lookup respects account identity, latest binding, ranking authorization and demo scope',async()=>{
  const id=f.video(20,{external:'shared-work'}),other=f.video(10,{maker:'maker2',external:'shared-work'}),hidden=f.video(1,{external:'hidden-work'});
  const otherKey=putWorkPreview(f.accounts.maker2,'shared-work');putWorkPreview(f.accounts.maker1,'hidden-work');
  const rebound=f.video(2);f.stat(id,500,{external:'stale-work',captured:now-1000});f.stat(rebound,5,{external:'stale-work',captured:now});putWorkPreview(f.accounts.maker1,'stale-work');
  f.stat(id,500,{external:'demo-work',demo:1});putWorkPreview(f.accounts.maker1,'demo-work');
  await enableStoredPreviews();
  const reply=await post('/api/workspace/hot-preview',{videoId:id});assert.equal(reply.statusCode,200);assert.equal(reply.json().pending,true,'another account, a stale link and demo stats cannot supply this video');
  const allowed=await post('/api/workspace/hot-preview',{videoId:other});assert.equal(allowed.statusCode,200);assert.equal(new URL(allowed.json().url).pathname,'/'+otherKey,'company-ranked foreign source remains readable');
  assert.equal((await post('/api/workspace/hot-preview',{videoId:hidden})).statusCode,403);
  await post('/api/admin/hot-settings',{sharesThreshold:1000},'admin','PUT');assert.equal((await post('/api/workspace/hot-preview',{videoId:other})).statusCode,403,'stored objects do not bypass a revoked ranking grant');
});

test('storage enablement and user gates preserve the legacy request fallback',async()=>{
  const id=f.video(20,{external:'available-work'});putWorkPreview(f.accounts.maker1,'available-work');
  assert.equal((await post('/api/workspace/hot-preview',{videoId:id})).json().pending,true);
  await enableStoredPreviews();config.videoPreviewOnlyUsers=['no-fixture-user'];
  db.prepare('UPDATE videos SET preview_requested_at=NULL').run();const list=await rank();assert.equal(list.hot[0].previewAvailable,undefined);assert.equal(requested().length,1);assert.equal((await post('/api/workspace/hot-preview',{videoId:id})).json().pending,true);
});
