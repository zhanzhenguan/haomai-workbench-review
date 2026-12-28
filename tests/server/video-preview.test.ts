import {permissionFlags} from '../../src/server/auth/permission-flags';
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {buildApp} from '../../src/server/app';
import {readConfig,videoPreviewEnabled} from '../../src/server/infra/config';
import {openDatabase} from '../../src/server/db';
import {DAY,hashPassword} from '../../src/server/auth/auth';
import {beijingDay} from '../../src/server/modules/video/video-service';
import {signStableImage,signVideoCdn,signVideoPlay,VIDEO_PREVIEW_LIMIT} from '../../src/server/modules/video/video-preview-storage';
import {fakeVideoCos,fixtureMp4} from '../helpers/video-preview-fake-cos.js';
import {addDelegatedMember,videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';

const db=openDatabase(':memory:');
const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),COOKIE_SECURE:'false'});
const tokens:Record<string,Record<string,string>>={};
let fixture:ReturnType<typeof videoFixture>,cos:Awaited<ReturnType<typeof fakeVideoCos>>,app:Awaited<ReturnType<typeof buildApp>>;
let delegated:ReturnType<typeof addDelegatedMember>;
let clock=now;
const password='Fixture-Only-2026';
before(async()=>{
  const hash=await hashPassword(password);
  fixture=videoFixture(db,hash,now);
  delegated=addDelegatedMember(db,fixture,hash);
  cos=await fakeVideoCos();
  config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fixture-id',secretKey:'fixture-cos',cdnKey:'fixture-cdn'};
  app=await buildApp({db,config,now:()=>clock,staticFiles:false});
  const people=fixture.people.filter(p=>['member','lead','leader','otherLeader','admin'].includes(p.key));
  for(const {key,phone} of [...people,{key:'delegated',phone:delegated.phone}]){
    const deviceId='fixture-'+key;
    const reply=await app.inject({method:'POST',url:'/api/auth/token/login',headers:{'x-haomai-request':'web'},payload:{phone,password,deviceId}});
    assert.equal(reply.statusCode,200);
    tokens[key]={authorization:'Bearer '+reply.json().token,'x-device-id':deviceId,'x-haomai-request':'web'};
  }
});
after(async()=>{await app?.close();await cos?.close();db.close();});
const post=(path:string,payload:object,who='member')=>app.inject({method:'POST',url:'/api/'+path,headers:tokens[who],payload});
const ingest='ingest/video-preview/';
const play=(subject:object,who?:string)=>post('video-data/preview',subject,who);
const current=(externalId:string,accountId=fixture.accounts.member[0])=>{const [key,ids]=Object.entries(fixture.accounts).find(([,ids])=>ids.includes(accountId))!;const ai=ids.indexOf(accountId);return {accountId,externalId:/^work-\d+$/.test(externalId)&&!(key==='lead'&&ai===0)?key+'-'+ai+'-'+externalId:externalId};};
const prepare=(subject:object,bytes:number,who?:string)=>post(ingest+'prepare',{subject,bytes},who);

function generatedFilm(options:{kind?:'clone'|'write';owner?:string;jobOwner?:string;status?:string;jobDemo?:number;result?:unknown}={}){
  const owner=options.owner||'member',jobOwner=options.jobOwner||owner;
  const videoId=randomUUID(),jobId=randomUUID(),accountId=fixture.accounts[owner][0];
  const videoKey=`make/${jobId}/clean.mp4`,burnedKey=`make/${jobId}/burned.mp4`;
  const result=options.result===undefined?{videoKey,burnedKey}:options.result;
  db.prepare(`INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,status,submitted_at,updated_at)
    VALUES (?,'talk',?,?,'预览夹具','完整口播',72,'ready',?,?)`).run(videoId,fixture.ids[owner],accountId,now,now);
  db.prepare(`INSERT INTO make_jobs(id,user_id,group_id,demo,request_id,payload_hash,batch_id,variant,count,
    kind,mode,source_type,product,account_id,content_type,input_json,status,phase,needs_confirmation,result_json,created_at,updated_at)
    VALUES (?,?,?, ?,?,'fixture',?,0,1,?,?,'text','预览夹具',?,'talk','{}',?,'full',0,?,?,?)`)
    .run(jobId,fixture.ids[jobOwner],fixture.people.find(p=>p.key===jobOwner)!.groupId,options.jobDemo||0,jobId,jobId,
      options.kind||'clone',options.kind==='write'?null:'remake',fixture.accounts[jobOwner][0],options.status||'completed',JSON.stringify(result),now,now);
  db.prepare(`INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at)
    VALUES (?,?,?,?,'完整片.mp4','fixture','folder',?,?)`)
    .run(randomUUID(),videoId,fixture.ids[owner],videoId,JSON.stringify({makeJobId:jobId}),now);
  return {videoId,jobId,videoKey,burnedKey,accountId};
}
const requestedAt=(videoId:string)=>(db.prepare('SELECT preview_requested_at FROM videos WHERE id=?').get(videoId) as {preview_requested_at:number|null}).preview_requested_at;
function rankGeneratedFilm(film:ReturnType<typeof generatedFilm>){
  db.prepare(`INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method)
    VALUES (?,?,?,?,'完整口播',72,?,200000,100,100000,0,?,'publication')`)
    .run(randomUUID(),film.accountId,film.videoId,film.videoId,now-1000,now);
}

test('工作台复刻、AI 写片直接签完整片，带字幕优先于旧预览，不请求宿主',async()=>{
  const storage=config.videoStorage!;
  try{
    for(const kind of ['clone','write'] as const)for(const playVia of ['cdn','cos'] as const){
      config.videoStorage={...storage,playVia};
      const film=generatedFilm({kind});
      db.prepare("UPDATE videos SET preview_path='/api/media/old-preview.mp4' WHERE id=?").run(film.videoId);
      db.prepare('INSERT INTO video_previews(video_id,object_key,bytes,uploaded_by,created_at) VALUES (?,?,?,?,?)')
        .run(film.videoId,`g12345678/202611/${randomUUID()}.mp4`,10,fixture.ids.member,now);
      const response=await post('workspace/preview',{videoId:film.videoId});
      assert.equal(response.statusCode,200);
      assert.deepEqual(response.json(),{url:signVideoPlay(config.videoStorage,film.burnedKey,clock),pending:false});
      assert.equal(requestedAt(film.videoId),null);
    }
    const clean=generatedFilm({kind:'write',result:{videoKey:'make/fixture/clean.mp4',burnedKey:''}});
    assert.deepEqual((await post('workspace/preview',{videoId:clean.videoId})).json(),{url:signVideoPlay(config.videoStorage!,'make/fixture/clean.mp4',clock),pending:false});
    assert.equal(requestedAt(clean.videoId),null);
    assert.equal((await post('workspace/preview',{videoId:clean.videoId},'lead')).statusCode,403);
  }finally{config.videoStorage=storage;}
});

test('无效出片来源沿用宿主预览：他人任务、未完成、空 key、坏资料、找不到及不同 demo',async()=>{
  const films=[generatedFilm({jobOwner:'lead'}),...['running','queued','awaiting_confirmation','failed','cancelled'].map(status=>generatedFilm({status})),
    generatedFilm({result:{videoKey:'',burnedKey:'  '}}),generatedFilm({result:null}),generatedFilm({jobDemo:1})];
  const missing=generatedFilm();
  db.prepare('UPDATE source_files SET source_json=? WHERE video_id=?').run(JSON.stringify({makeJobId:randomUUID()}),missing.videoId);
  films.push(missing);
  const malformed=generatedFilm();db.prepare("UPDATE make_jobs SET result_json='broken' WHERE id=?").run(malformed.jobId);films.push(malformed);
  const source=generatedFilm();db.prepare("UPDATE source_files SET source_json='broken' WHERE video_id=?").run(source.videoId);films.push(source);
  const foreignSource=generatedFilm();db.prepare('UPDATE source_files SET user_id=? WHERE video_id=?').run(fixture.ids.lead,foreignSource.videoId);films.push(foreignSource);
  const demoSource=generatedFilm();db.prepare('UPDATE source_files SET demo=1 WHERE video_id=?').run(demoSource.videoId);films.push(demoSource);
  const ordinary=generatedFilm();db.prepare("UPDATE source_files SET source_json='{}' WHERE video_id=?").run(ordinary.videoId);films.push(ordinary);
  for(const film of films){
    const response=await post('workspace/preview',{videoId:film.videoId});
    assert.equal(response.statusCode,200);assert.deepEqual(response.json(),{url:null,pending:true});
    assert.equal(requestedAt(film.videoId),clock);
  }
  db.prepare("UPDATE source_files SET source_json='{}' WHERE video_id=?").run(source.videoId);
  db.prepare("UPDATE videos SET preview_path='/api/media/legacy.mp4' WHERE id=?").run(ordinary.videoId);
  assert.deepEqual((await post('workspace/preview',{videoId:ordinary.videoId})).json(),{url:'/api/media/legacy.mp4',pending:false});
});

test('未开存储时出片任务仍走宿主，完整片签名不进入列表且不破坏 304',async()=>{
  const film=generatedFilm();
  const legacy=await buildApp({db,config:{...config,videoStorage:undefined},now:()=>clock,staticFiles:false});
  try{
    const response=await legacy.inject({method:'POST',url:'/api/workspace/preview',headers:tokens.member,payload:{videoId:film.videoId}});
    assert.deepEqual(response.json(),{url:null,pending:true});assert.equal(requestedAt(film.videoId),clock);
  }finally{await legacy.close();}
  db.prepare('UPDATE videos SET preview_requested_at=NULL WHERE id=?').run(film.videoId);
  const list=await app.inject({url:'/api/workspace',headers:tokens.member});
  assert.equal(list.statusCode,200);assert.ok(list.headers.etag);
  assert.ok(!list.body.includes(film.burnedKey)&&!list.body.includes('q-signature=')&&!list.body.includes('?t='));
  const first=await post('workspace/preview',{videoId:film.videoId});
  clock+=15000;
  try{
    const refreshed=await post('workspace/preview',{videoId:film.videoId});
    assert.notEqual(first.json().url,refreshed.json().url);
    assert.equal((await app.inject({url:'/api/workspace',headers:{...tokens.member,'if-none-match':String(list.headers.etag)}})).statusCode,304);
    assert.equal(requestedAt(film.videoId),null);
  }finally{clock=now;}
});

test('合并预览只跟随生效的同用户来源，优先直接来源，撤销立即回到旧流程',async()=>{
  const folder=generatedFilm(),original=generatedFilm({result:{}}),mergeId=randomUUID();
  db.prepare('INSERT INTO folder_original_merges VALUES(?,?,?,?,?,?,?,NULL)')
    .run(mergeId,randomUUID(),folder.videoId,original.videoId,'{}','{}',now);
  db.prepare('UPDATE videos SET merged_into_video_id=? WHERE id=?').run(original.videoId,folder.videoId);
  assert.equal(new URL((await post('workspace/preview',{videoId:original.videoId})).json().url).pathname,'/'+folder.burnedKey);
  assert.equal(requestedAt(original.videoId),null);
  db.prepare('UPDATE make_jobs SET result_json=? WHERE id=?').run(JSON.stringify({videoKey:original.videoKey}),original.jobId);
  assert.equal(new URL((await post('workspace/preview',{videoId:original.videoId})).json().url).pathname,'/'+original.videoKey);
  db.prepare("UPDATE make_jobs SET result_json='{}' WHERE id=?").run(original.jobId);
  db.prepare('UPDATE folder_original_merges SET undone_at=? WHERE id=?').run(now,mergeId);
  assert.deepEqual((await post('workspace/preview',{videoId:original.videoId})).json(),{url:null,pending:true});
  const foreign=generatedFilm({owner:'lead'}),target=generatedFilm({result:{}});
  db.prepare('INSERT INTO folder_original_merges VALUES(?,?,?,?,?,?,?,NULL)')
    .run(randomUUID(),randomUUID(),foreign.videoId,target.videoId,'{}','{}',now);
  assert.deepEqual((await post('workspace/preview',{videoId:target.videoId})).json(),{url:null,pending:true});
});

test('爆款按现有榜单授权，签片主本人的完整片，榜外不放行且无效来源仍等宿主',async()=>{
  for(const kind of ['clone','write'] as const){
    const film=generatedFilm({kind,owner:'lead'});rankGeneratedFilm(film);
    const response=await post('workspace/hot-preview',{videoId:film.videoId},'otherLeader');
    assert.equal(response.statusCode,200);
    assert.deepEqual(response.json(),{url:signVideoPlay(config.videoStorage!,film.burnedKey,clock),pending:false});
    assert.equal(requestedAt(film.videoId),null);
    db.prepare('DELETE FROM account_stats WHERE video_id=?').run(film.videoId);
    assert.equal((await post('workspace/hot-preview',{videoId:film.videoId},'otherLeader')).statusCode,403);
  }
  for(const options of [{jobOwner:'member'},{status:'running'},{result:{}},{jobDemo:1}]){
    const invalid=generatedFilm({owner:'lead',...options});rankGeneratedFilm(invalid);
    assert.deepEqual((await post('workspace/hot-preview',{videoId:invalid.videoId})).json(),{url:null,pending:true});
    assert.equal(requestedAt(invalid.videoId),clock);
  }
  const disabled=generatedFilm({owner:'lead'});rankGeneratedFilm(disabled);
  const legacy=await buildApp({db,config:{...config,videoStorage:undefined},now:()=>clock,staticFiles:false});
  try{
    const response=await legacy.inject({method:'POST',url:'/api/workspace/hot-preview',headers:tokens.member,payload:{videoId:disabled.videoId}});
    assert.deepEqual(response.json(),{url:null,pending:true});assert.equal(requestedAt(disabled.videoId),clock);
  }finally{await legacy.close();}
  const merged=generatedFilm({owner:'lead'}),ranked=generatedFilm({owner:'lead',result:{}});rankGeneratedFilm(ranked);
  db.prepare('INSERT INTO folder_original_merges VALUES(?,?,?,?,?,?,?,NULL)')
    .run(randomUUID(),randomUUID(),merged.videoId,ranked.videoId,'{}','{}',now);
  assert.equal(new URL((await post('workspace/hot-preview',{videoId:ranked.videoId})).json().url).pathname,'/'+merged.burnedKey);
  assert.equal(requestedAt(ranked.videoId),null);
});

test('disabled shape, independent stats; CDN TypeD known vector',async()=>{
  const legacy=await buildApp({db,config:{...config,videoStorage:undefined},now:()=>clock,staticFiles:false});
  try{
    const response=await legacy.inject({method:'POST',url:'/api/video-data/preview',headers:tokens.member,payload:current('work-0')});
    assert.deepEqual(response.json(),{state:'disabled'});
    const list=await legacy.inject({url:'/api/video-data?scope=me',headers:tokens.member});
    assert.ok(list.json().films.every((film:object)=>!('previewAvailable' in film)));
    assert.equal(readConfig({SESSION_SECRET:config.sessionSecret,VIDEO_COS_SECRET_ID:'fixture'}).videoStorage,undefined);
  }finally{await legacy.close();}
  const key='g12345678/202611/00000000-0000-4000-8000-000000000000.mp4';
  assert.equal(signVideoCdn({...config.videoStorage!,cdnOrigin:'https://video.example.com'},key,1700000000000),
    'https://video.example.com/'+key+'?t=1700003600&sign=f73f5f4e33a76d16b576595ee8e20789');
});

test('VIDEO_PLAY_VIA: default CDN, cos gives 1-hour bucket link and CSP supports both preview origins',async()=>{
  const env={SESSION_SECRET:config.sessionSecret,VIDEO_COS_SECRET_ID:'fixture-id',VIDEO_COS_SECRET_KEY:'fixture-cos',VIDEO_COS_BUCKET:'demo-video-1250000000',
    VIDEO_COS_REGION:'ap-guangzhou',VIDEO_CDN_ORIGIN:'https://video.example.com',VIDEO_CDN_SIGN_KEY:'fixture-cdn'};
  const key='g12345678/202611/00000000-0000-4000-8000-000000000000.mp4',at=1700000000000;
  const cdn=readConfig(env).videoStorage!,viaCos=readConfig({...env,VIDEO_PLAY_VIA:'cos'}).videoStorage!;
  assert.equal(cdn.playVia,'cdn');assert.equal(readConfig({...env,VIDEO_PLAY_VIA:'other'}).videoStorage!.playVia,'cdn');assert.equal(viaCos.playVia,'cos');
  assert.equal(signVideoPlay(cdn,key,at),signVideoCdn(cdn,key,at));
  assert.equal(signVideoPlay({...cdn,playVia:undefined},key,at),signVideoCdn(cdn,key,at));
  const url=new URL(signVideoPlay(viaCos,key,at));
  assert.equal(url.origin,'https://demo-video-1250000000.cos.ap-guangzhou.myqcloud.com');assert.equal(url.pathname,'/'+key);
  assert.equal(url.searchParams.get('q-sign-time'),'1699999940;1700003600');assert.equal(url.searchParams.get('q-header-list'),'host');
  assert.equal(url.searchParams.get('q-ak'),'fixture-id');assert.match(url.searchParams.get('q-signature')||'',/^[0-9a-f]{40}$/);
  const csp=async(storage:typeof cdn)=>{const a=await buildApp({db,config:{...config,videoStorage:storage},now:()=>clock,staticFiles:false});
    try{return String((await a.inject({url:'/api/health'})).headers['content-security-policy-report-only']).split(';').find(d=>d.trim().startsWith('media-src'))||'';}finally{await a.close();}};
  const mediaCos=await csp(viaCos),mediaCdn=await csp(cdn);
  assert.equal(mediaCos,mediaCdn);
  assert.match(mediaCos,/https:\/\/demo-video-1250000000\.cos\.ap-guangzhou\.myqcloud\.com https:\/\/video\.example\.com$/);
});

test('library photos keep one address for the hour so browsers can cache them; play links stay fresh',()=>{
  const env={SESSION_SECRET:config.sessionSecret,VIDEO_COS_SECRET_ID:'fixture-id',VIDEO_COS_SECRET_KEY:'fixture-cos',VIDEO_COS_BUCKET:'demo-video-1250000000',
    VIDEO_COS_REGION:'ap-guangzhou',VIDEO_CDN_ORIGIN:'https://video.example.com',VIDEO_CDN_SIGN_KEY:'fixture-cdn'};
  const key='library/products/00000000-0000-4000-8000-000000000000/front-240.jpg',hour=Date.UTC(2026,10,9,2);
  for(const storage of [readConfig(env).videoStorage!,readConfig({...env,VIDEO_PLAY_VIA:'cos'}).videoStorage!]){
    const expiry=(link:string)=>{const u=new URL(link);return 1000*Number(u.searchParams.get('t')??u.searchParams.get('q-sign-time')!.split(';')[1]);};
    const start=(link:string)=>{const u=new URL(link);return u.searchParams.has('t')?-Infinity:1000*Number(u.searchParams.get('q-sign-time')!.split(';')[0]);};
    // Video and voice players recover from a failed load by asking for a new link: those stay per-second.
    assert.notEqual(signVideoPlay(storage,'g12345678/202611/x.mp4',hour+1000),signVideoPlay(storage,'g12345678/202611/x.mp4',hour+2000));
    const first=signStableImage(storage,key,hour+1000);
    // Same object, same hour: one address (a list fetched twice no longer re-downloads every photo).
    for(const at of [hour,hour+1000,hour+59*60000,hour+3599999])assert.equal(signStableImage(storage,key,at),first,storage.playVia+' '+at);
    assert.notEqual(signStableImage(storage,key,hour+3600000),first,'the next hour gets a fresh signature');
    // Never handed out already expired or about to expire, and usable right away.
    for(const at of [hour,hour+1800000,hour+3599999]){
      const link=signStableImage(storage,key,at);
      assert.ok(expiry(link)>=at+3600000,storage.playVia+' expires at least an hour after it was handed out');
      assert.ok(expiry(link)<=at+2*3600000,storage.playVia+' and at most two hours after');
      assert.ok(start(link)<=at-60000,storage.playVia+' valid from before it was handed out');
    }
  }
});

test('permission, daily demand, staging PUT and verified playback, idempotent finish and A before B',async()=>{
  const subject=current('work-0'),body=fixtureMp4();
  for(const who of ['member','lead','leader','admin']){
    const missing=await play(subject,who);
    assert.equal(missing.statusCode,200);
    assert.equal(missing.json().state,'missing');assert.match(missing.json().message,/预览已排队/);
    assert.match(missing.headers['cache-control'] as string,/no-store/);
  }
  assert.equal((await play(subject,'otherLeader')).statusCode,403);
  assert.equal((await play(current('work-0',delegated.accountId),'delegated')).statusCode,403);
  assert.equal((await play(current('unknown'))).statusCode,404);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM video_preview_requests WHERE account_id=?').get(subject.accountId) as {n:number}).n,1);
  clock=now+DAY;
  assert.equal((await play(subject)).json().state,'missing');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM video_preview_requests WHERE account_id=?').get(subject.accountId) as {n:number}).n,2);
  clock=now;
  assert.equal((await prepare(subject,body.length,'otherLeader')).statusCode,403);
  assert.equal((await prepare(subject,VIDEO_PREVIEW_LIMIT+1)).statusCode,400);
  const grant=(await prepare(subject,body.length)).json();
  assert.equal(grant.state,'upload');
  assert.equal(new URL(grant.url).searchParams.get('q-header-list'),'content-length;content-type;host');
  assert.equal((await post(ingest+'finish',{ticket:grant.ticket+'x'})).statusCode,400);
  assert.equal((await post(ingest+'finish',{ticket:grant.ticket},'lead')).statusCode,403);
  assert.equal((await post(ingest+'finish',{ticket:grant.ticket})).statusCode,409);
  assert.equal((await fetch(grant.url,{method:'PUT',headers:{'content-type':'image/jpeg'},body})).status,200);
  assert.equal((await post(ingest+'finish',{ticket:grant.ticket})).statusCode,409);
  await fetch(grant.url,{method:'PUT',headers:{'content-type':'video/mp4'},body:Buffer.alloc(body.length+1)});
  assert.equal((await post(ingest+'finish',{ticket:grant.ticket})).statusCode,409);
  await fetch(grant.url,{method:'PUT',headers:grant.headers,body});
  for(let i=0;i<2;i++)assert.deepEqual((await post(ingest+'finish',{ticket:grant.ticket})).json(),{state:'complete'});
  const frozen=(await play(subject)).json().url;
  assert.equal(new URL(frozen).pathname===new URL(grant.url).pathname,!permissionFlags.freezeUploads);
  if(permissionFlags.freezeUploads)await fetch(grant.url,{method:'PUT',headers:grant.headers,body:fixtureMp4('changed frames')});
  assert.deepEqual(Buffer.from(await (await fetch(frozen)).arrayBuffer()),body);

  const videoId=fixture.videos.member[0],job=randomUUID();
  assert.equal((await prepare({videoId},body.length)).json().state,'pending');
  db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,?,0,?)").run(job,fixture.ids.member,job,'fixture',now);
  db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at) VALUES (?,?,?,?,?,'',0,'','','','scheduled',?)")
    .run(randomUUID(),job,videoId,subject.accountId,randomUUID(),now);
  const host=(await prepare({videoId},body.length)).json();
  assert.equal(host.state,'upload');
  await fetch(host.url,{method:'PUT',headers:host.headers,body});
  assert.deepEqual((await post(ingest+'finish',{ticket:host.ticket})).json(),{state:'complete'});
  const direct=(await play(subject)).json().url;
  assert.equal(new URL(direct).pathname===new URL(host.url).pathname,!permissionFlags.freezeUploads);
  assert.deepEqual(Buffer.from(await (await fetch(direct)).arrayBuffer()),body);
  assert.equal((await play(subject,'otherLeader')).statusCode,403);
});

test('wanted uses the same labels, demand first, and excludes publish receipts',async()=>{
  const accountId=fixture.accounts.lead[0],capturedAt=beijingDay(now)+9*3600000;
  const wanted=()=>post(ingest+'wanted',{reads:[{accountId,capturedAt,externalIds:['work-0','work-1','work-2','work-3','work-4']}]},'lead');
  assert.equal((await play(current('work-3',accountId),'lead')).json().state,'missing');
  const accepted=(await wanted()).json().wanted;
  assert.equal(accepted[0].externalId,'work-3');
  assert.ok(accepted.some((work:Record<string,string>)=>work.externalId==='work-0'));
  assert.ok(accepted.length<=3);
  db.prepare("UPDATE account_reads SET source='publish' WHERE account_id=? AND captured_at=?").run(accountId,capturedAt);
  assert.deepEqual((await wanted()).json().wanted,[]);
});

test('主动补齐：低于起量线的昨日前三、好麦发布片、多批读数、能力限额、成功去重和失败原因',async()=>{
  const accountId=fixture.accounts.member[4],capturedAt=now-2;
  const items=Array.from({length:16},(_,i)=>({externalId:'backfill-'+i,publishedAt:now-(i+1)*DAY,
    description:'补齐夹具',duration:10,plays:1000-i,likes:0,shares:0,comments:0,yesterdayPlays:i<3?490-i:1}));
  await post('ingest/account-reads',{items:[{accountId,capturedAt,result:'ok',source:'manual',works:items.length}]});
  await post('ingest/account-stats',{accountId,capturedAt,items:items.slice(0,8)});
  const receipt=await post('ingest/account-stats?share=1',{accountId,capturedAt,items:items.slice(8)});
  assert.deepEqual(receipt.json().shareRequests.slice(0,3),['backfill-0','backfill-1','backfill-2']);
  const videoId=fixture.videos.member.at(-1)!,job=randomUUID();
  db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES(?,?,?,?,0,?)").run(job,fixture.ids.member,job,'fixture',now);
  db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at,external_id) VALUES(?,?,?,?,?,'',0,'','','','published',?,'backfill-15')")
    .run(randomUUID(),job,videoId,accountId,randomUUID(),now);
  const body={reads:[{accountId,capturedAt,externalIds:items.map(i=>i.externalId)}]};
  const wanted=(await post(ingest+'wanted',{...body,capabilities:{mediaBackfill:1}})).json().wanted;
  assert.deepEqual(wanted.map((w:any)=>w.externalId),['backfill-0','backfill-1','backfill-2','backfill-15']);
  const targets=(await post(ingest+'targets',{accountId})).json().externalIds;
  assert.deepEqual(targets.slice(0,3),['backfill-0','backfill-1','backfill-2']);assert.ok(targets.includes('backfill-15'));
  assert.equal((await post(ingest+'targets',{accountId},'otherLeader')).statusCode,403);
  clock=now+DAY;
  try{assert.ok((await post(ingest+'targets',{accountId})).json().externalIds.includes('backfill-0'),'跨日尚未读数时仍按上次已知带量片找老片');}
  finally{clock=now;}
  assert.equal((await post(ingest+'wanted',body)).json().wanted.length,3,'旧宿主额度不变');
  const subject={accountId,externalId:'backfill-0'};
  assert.equal((await post(ingest+'status',{subject,kind:'preview',state:'source_missing',capturedAt})).statusCode,200);
  assert.match((await play(subject)).json().message,/没有提供可下载/);
  assert.equal((await post(ingest+'status',{subject,kind:'preview',state:'failed'},'otherLeader')).statusCode,403);
  assert.equal((await post(ingest+'status',{subject,kind:'preview',state:'https://example.invalid'})).statusCode,400);
  assert.equal((await post(ingest+'status',{subject,kind:'share',state:'failed'})).statusCode,200);
  assert.match((await play(subject)).json().shareMessage,/没取成功/);
  const grant=(await prepare(subject,fixtureMp4().length)).json();
  await fetch(grant.url,{method:'PUT',headers:grant.headers,body:fixtureMp4()});
  await post(ingest+'finish',{ticket:grant.ticket});
  assert.equal((await play(subject)).json().state,'ready');
  assert.equal(db.prepare("SELECT 1 FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind='preview'").get(accountId,subject.externalId),undefined);
  assert.ok(!(await post(ingest+'wanted',{...body,capabilities:{mediaBackfill:1}})).json().wanted.some((w:any)=>w.externalId===subject.externalId));
});

test('分享回执优先已打开的看片层和起量作品，限十条，只在同权限的看片响应给链接',async()=>{
  const accountId=fixture.accounts.member[1],capturedAt=now-30;
  const requested=current('demanded',accountId),stored=current('stored',accountId);
  const short='https://weixin.qq.com/sph/'+'Fixture_only';
  const read=(at:number,source:string)=>post('ingest/account-reads',{items:[{accountId,capturedAt:at,result:'ok',source,works:16}]});
  const work=(externalId:string,age:number,yesterdayPlays=2)=>({externalId,publishedAt:now-age*DAY,
    description:'模拟作品',duration:10,plays:5000,likes:0,shares:0,comments:0,yesterdayPlays});
  const items=[work('rising',20,4000),work('demanded',10),work('stored',.5),work('old',31),
    ...Array.from({length:12},(_,index)=>work('new-'+index,1+index/10))];
  const stats=(at:number,share=true)=>post('ingest/account-stats'+(share?'?share=1':''),{accountId,capturedAt:at,items});
  assert.equal((await read(capturedAt,'manual')).statusCode,200);
  assert.ok(!('shareRequests' in (await stats(capturedAt,false)).json()));
  const saved={...stored,capturedAt,shareUrl:short};
  for(const url of [short+'\n',short+'?extra=1','https://example.invalid/sph/x','https://weixin.qq.com/sph/'+ 'x'.repeat(65)])
    assert.equal((await post('ingest/video-share',{...saved,shareUrl:url})).statusCode,400);
  assert.equal((await post('ingest/video-share',saved,'otherLeader')).statusCode,403);
  assert.equal((await post('ingest/video-share',{...saved,externalId:'unknown'})).statusCode,409);
  assert.equal((await post('ingest/video-share',saved)).statusCode,200);
  assert.equal((await post('ingest/video-share',{...saved,shareUrl:short+'2'})).statusCode,200);
  db.prepare('INSERT INTO video_previews(account_id,external_id,object_key,bytes,uploaded_by,created_at) VALUES (?,?,?,?,?,?)')
    .run(accountId,requested.externalId,'g12345678/202611/00000000-0000-4000-8000-000000000001.mp4',10,fixture.ids.member,now);
  assert.equal((await play(requested)).json().state,'ready');
  const ranked=(await stats(capturedAt)).json().shareRequests;
  assert.deepEqual(ranked,['demanded','rising',...Array.from({length:8},(_,i)=>'new-'+i)]);
  assert.equal((await post('ingest/video-share',{...saved,externalId:requested.externalId})).statusCode,200);
  const ready=(await play(requested,'leader')).json(),missing=(await play(stored)).json();
  assert.equal(ready.state,'ready');assert.ok(ready.shareUrl===short);
  assert.equal(missing.state,'missing');assert.ok(missing.shareUrl===short);
  const denied=await play(requested,'otherLeader');
  assert.equal(denied.statusCode,403);assert.ok(!('shareUrl' in denied.json()));
  const list=await app.inject({url:'/api/video-data?scope=me',headers:tokens.member});
  assert.equal(list.json().films.find((film:any)=>film.externalId===requested.externalId).shareUrl,short);
  assert.equal((await read(now-20,'publish')).statusCode,200);
  assert.deepEqual((await stats(now-20)).json().shareRequests,[]);
  assert.equal((await post('ingest/video-share',{...saved,externalId:'new-0',capturedAt:now-20})).statusCode,409);
});

test('测试名单按登录人开全套，名单外所有看片入口关闭且不索取分享，空名单保持开放',async()=>{
  const member=fixture.people.find(p=>p.key==='member')!,lead=fixture.people.find(p=>p.key==='lead')!;
  for(const value of [undefined,'','  ,  ']){
    const empty={...readConfig({SESSION_SECRET:config.sessionSecret,VIDEO_PREVIEW_ONLY_USERS:value}),videoStorage:config.videoStorage};
    assert.equal(videoPreviewEnabled(empty,member.phone),true);
    assert.equal(videoPreviewEnabled(empty,lead.phone),true);
  }
  const restrictedConfig={...config,...readConfig({SESSION_SECRET:config.sessionSecret,COOKIE_SECURE:'false',
    VIDEO_PREVIEW_ONLY_USERS:`  ${member.phone} , ${member.phone}, , `}),videoStorage:config.videoStorage};
  assert.deepEqual(restrictedConfig.videoPreviewOnlyUsers,[member.phone]);
  assert.equal(videoPreviewEnabled({...restrictedConfig,videoStorage:undefined},member.phone),false);
  const restricted=await buildApp({db,config:restrictedConfig,now:()=>clock,staticFiles:false});
  const send=(url:string,payload?:object,who='member')=>restricted.inject({method:payload?'POST':'GET',url:'/api/'+url,headers:tokens[who],payload});
  try{
    const subject={accountId:fixture.accounts.member[0],externalId:'allowlist-fixture'},capturedAt=now-5;
    assert.equal((await send(ingest+'enabled')).json().state,'enabled');
    for(const who of ['lead','admin']){
      assert.deepEqual((await send(ingest+'enabled',undefined,who)).json(),{state:'disabled'});
      for(const [url,payload] of [
        [ingest+'wanted',{reads:[]}],[ingest+'prepare',{subject,bytes:10}],
        [ingest+'finish',{ticket:'unusable'}],['ingest/video-share',{...subject,capturedAt,shareUrl:'https://weixin.qq.com/sph/Fixture_only'}],
        ['video-data/preview',subject],
      ] as const)assert.deepEqual((await send(url,payload,who)).json(),{state:'disabled'});
      const list=(await send('video-data?scope='+ (who==='admin'?'all':'me'),undefined,who)).json();
      assert.ok(list.films.length>0&&list.films.every((film:object)=>!('previewAvailable' in film)&&!('shareUrl' in film)));
    }
    const excludedId=fixture.accounts.lead[1];
    await send('ingest/account-reads',{items:[{accountId:excludedId,capturedAt,result:'ok',source:'manual',works:1}]},'lead');
    const item={externalId:subject.externalId,publishedAt:now-DAY,description:'测试名单夹具',duration:10,plays:20,likes:0,shares:0,comments:0};
    const excludedStats=await send('ingest/account-stats?share=1',{accountId:excludedId,capturedAt,items:[item]},'lead');
    assert.equal(excludedStats.statusCode,200);assert.ok(!('shareRequests' in excludedStats.json()));
    await send('ingest/account-reads',{items:[{accountId:subject.accountId,capturedAt,result:'ok',source:'manual',works:1}]});
    const includedStats=await send('ingest/account-stats?share=1',{accountId:subject.accountId,capturedAt,items:[item]});
    assert.deepEqual(includedStats.json().shareRequests,[subject.externalId]);
    assert.equal((await send(ingest+'wanted',{reads:[{accountId:subject.accountId,capturedAt,externalIds:[subject.externalId]}]})).json().state,'enabled');
    assert.equal((await send('ingest/video-share',{...subject,capturedAt,shareUrl:'https://weixin.qq.com/sph/Fixture_only'})).json().accepted,true);
    const grant=(await send(ingest+'prepare',{subject,bytes:fixtureMp4().length})).json();
    assert.equal(grant.state,'upload');
    await fetch(grant.url,{method:'PUT',headers:grant.headers,body:fixtureMp4()});
    assert.equal((await send(ingest+'finish',{ticket:grant.ticket})).json().state,'complete');
    const ready=(await send('video-data/preview',subject)).json();
    assert.equal(ready.state,'ready');assert.ok(ready.url&&ready.shareUrl);
    const list=(await send('video-data?scope=me')).json();
    assert.ok(list.films.some((film:any)=>film.externalId===subject.externalId&&film.previewAvailable));
  }finally{await restricted.close();}
});
