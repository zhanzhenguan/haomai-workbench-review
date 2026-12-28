import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {DAY,getUser,hashPassword} from '../../src/server/auth/auth';
import {videoName} from '../../src/shared/video-name';
import {getVideoData,videoDataRewriteSource,videoLabel,beijingDay,calculateVideoData} from '../../src/server/modules/video/video-service';
import {maintainVideoData,referencedMedia} from '../../src/server/maintenance';
import {primeVideoHistory,videoWorkKey} from '../../src/server/modules/video/video-data-history';
import {addDelegatedMember,videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';
import {visibleHot} from '../../src/server/modules/hot/hot-ranking';
import {currentVideoData,currentReadState,videoScanLabel} from '../../src/web/lib/video-data-roster';
import type {VideoReadProblem} from '../../src/web/hooks/video-read';
const dir=mkdtempSync(join(tmpdir(),'video-data-')),db=openDatabase(':memory:');
let app:Awaited<ReturnType<typeof buildApp>>,fixture:ReturnType<typeof videoFixture>;
const tokens:Record<string,Record<string,string>>={};
before(async()=>{fixture=videoFixture(db,await hashPassword('VideoData2026'),now);app=await buildApp({db,config:readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,COOKIE_SECURE:'false'}),now:()=>now,staticFiles:false});for(const p of fixture.people){const r=await app.inject({method:'POST',url:'/api/auth/token/login',headers:{'x-haomai-request':'web'},payload:{phone:p.phone,password:'VideoData2026',deviceId:'video-data-'+p.key}});assert.equal(r.statusCode,200,r.body);tokens[p.key]={authorization:'Bearer '+r.json().token,'x-device-id':'video-data-'+p.key,'x-haomai-request':'web'};}});
after(async()=>{await app?.close();db.close();rmSync(dir,{recursive:true,force:true});});
test('one data request lazily calculates each hot scope once for multiple foreign covers, preserving visibility',()=>{
 const local=openDatabase(':memory:');try{
   const f=videoFixture(local,'hash',now),actor=getUser(local,f.ids.lead)!;
   const ids=f.videos.other.slice(0,2),covers=ids.map(()=>'/api/media/'+randomUUID());
   ids.forEach((id,i)=>local.prepare('UPDATE videos SET cover_path=? WHERE id=?').run(covers[i],id));
   // The team lead views a teammate's account, linked to films owned outside
   // the team. Personal/delegated cover permission does not apply to these.
   ids.forEach((id,i)=>local.prepare('UPDATE account_stats SET video_id=? WHERE account_id=? AND external_id=?').run(id,f.accounts.member[0],'member-0-work-'+i));
   local.prepare('UPDATE account_stats SET shares=10000 WHERE video_id=?').run(ids[0]);
   const original=local.prepare.bind(local);let rankings=0;
   local.prepare=((sql:string)=>{if(sql.includes('u.id AS ownerId')&&sql.includes('s.shares>?'))rankings++;return original(sql);}) as typeof local.prepare;
   const data=getVideoData(local,actor,now,{scope:'team',userId:f.ids.member});
   assert.equal(rankings,2,'one group ranking plus one company ranking for the entire request');
   const repeated=getVideoData(local,actor,now,{scope:'team',userId:f.ids.member});
   assert.deepEqual(repeated,data);
   assert.equal(rankings,3,'the next request reuses the group candidates');
   const expected=ids.map(id=>!!visibleHot(local,actor,now,id));assert.deepEqual(expected,[true,false]);
   ids.forEach((id,i)=>assert.equal(!!data.films.find(r=>r.videoId===id)!.coverUrl,expected[i]));
 }finally{local.close();}
});
test('read card projects the same four values as personal video data, including no reads',async()=>{
 assert.equal((await app.inject({url:'/api/video-data/read-summary'})).statusCode,401);
 for(const actor of ['member','lead','leader','admin','missing']){
   const headers=tokens[actor];
   const original=await app.inject({url:'/api/video-data?scope=me',headers});
   const card=await app.inject({url:'/api/video-data/read-summary',headers});
   assert.equal(original.statusCode,200);
   assert.equal(card.statusCode,200);
   const {yesterdayPlays,riseCount,readAt,readCount}=original.json().summary;
   assert.deepEqual(card.json(),{yesterdayPlays,riseCount,readAt,readCount});
 }
});
test('migration 14 creates empty DB and upgrades v13 without changing old records',()=>{
 assert.equal((db.prepare('SELECT max(version) v FROM schema_migrations').get() as any).v,Math.max(...migrations.map(m=>m.version)));
 const file=join(dir,'v13.sqlite'),old=new Database(file);old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)');
 for(const m of migrations.filter(m=>m.version<=13)){if('foreignKeysOff' in m&&m.foreignKeysOff)old.pragma('foreign_keys=OFF');old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),now);}
 const uid=randomUUID(),aid=randomUUID();old.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES (?,'老同事','13700000001','member','g1','hash',?,?)").run(uid,now,now);old.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'老号',?,'g1')").run(aid,uid);old.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (? ,?,'old','旧文案',?,123,?,'unmatched')").run(randomUUID(),aid,now-DAY,now);const snapshot=old.prepare('SELECT * FROM account_stats').get();old.close();
 const upgraded=openDatabase(file);const {yesterday_plays,yesterday_plays_origin,...kept}=upgraded.prepare('SELECT * FROM account_stats').get() as any;assert.equal(yesterday_plays,null);assert.equal(yesterday_plays_origin,'legacy');assert.deepEqual(kept,snapshot);assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);upgraded.close();
});
test('all label boundaries, lower bound 100, insufficient baseline and reasons in order',()=>{
 const label=(y:number|null,usual:number|null=100,age=2,extra:any={})=>videoLabel(y,usual,now-age*DAY,now,extra,50,{plays:500,times:3});
 assert.equal(label(500).label,'up');assert.equal(label(300).label,'up');assert.equal(label(100,30).label,'up');assert.notEqual(label(99,30).label,'up');assert.equal(label(300,null).label,'mid');assert.equal(label(50).label,'mid');assert.equal(label(49).label,'low');assert.equal(label(0,100,11/24).label,'new');assert.equal(label(0,100,7).label,'low');assert.equal(label(49,100,7.001).label,null);assert.equal(label(null).label,null);
 assert.equal(label(800,null,10/24).label,'up');assert.equal(label(30,null,10/24).label,'new');
 assert.equal(label(20,100,2,{fastFlipRate:.51,avgPlayTimeSec:2}).reason,'opening');assert.equal(label(20,100,2,{fastFlipRate:.5,avgPlayTimeSec:9}).reason,'dragging');assert.equal(label(20,100,2,{fastFlipRate:.5,avgPlayTimeSec:10}).reason,null);assert.equal(label(600,100,12).why,'发了 12 天还在涨');assert.equal(label(600,100,2,{fullPlayRate:.31}).why,'看完的人 31%');
});
test('four roles and forbidden scopes / person drills; dashboard still rejects team lead',async()=>{
 for(const [actor,scope] of [['member','me'],['lead','team'],['leader','group'],['admin','all']] as const){const r=await app.inject({url:'/api/video-data?scope='+scope,headers:tokens[actor]});assert.equal(r.statusCode,200,r.body);const data=r.json();if(actor==='member')assert.deepEqual([...new Set(data.accounts.map((a:any)=>a.user_id))],[fixture.ids.member]);if(actor==='lead')assert.deepEqual(new Set(data.people.map((p:any)=>p.id)),new Set(['lead','member','missing','peer'].map(k=>fixture.ids[k])));if(actor==='leader')assert.ok(data.accounts.every((a:any)=>a.group_id==='g1'));if(actor==='admin')assert.equal(data.groups.length,4);}
 for(const [actor,url] of [['member','?scope=team'],['member','?scope=all'],['leader','?scope=all'],['lead','?scope=team&userId='+fixture.ids.outside],['leader','?scope=group&userId='+fixture.ids.other],['member','?scope=me&userId='+fixture.ids.member],['leader','?scope=group&groupId=g2']] as const)assert.equal((await app.inject({url:'/api/video-data'+url,headers:tokens[actor]})).statusCode,403,actor+url);
 assert.equal((await app.inject({url:'/api/dashboard',headers:tokens.lead})).statusCode,403);
 assert.equal((await app.inject({url:'/api/video-data?scope=all&groupId=g2',headers:tokens.admin})).json().readOnly,true);
});
test('new stats fields, batches of 200, legacy host and idempotent account reads',async()=>{
 const aid=fixture.accounts.member[0],at=now-1000,item={externalId:'new-fields',description:'无产品的记录',duration:51,publishedAt:now-2*DAY,plays:730,likes:2,shares:3,comments:1,yesterdayPlays:500,follows:2,sharesChat:2,sharesSns:1};
 const send=async(items:any[],capturedAt=at)=>app.inject({method:'POST',url:'/api/ingest/account-stats',headers:tokens.member,payload:{accountId:aid,capturedAt,items}});
 let r=await send([item]);assert.equal(r.statusCode,200,r.body);const stored=db.prepare("SELECT * FROM account_stats WHERE external_id='new-fields'").get() as any;assert.equal(stored.yesterday_plays,500);assert.deepEqual(JSON.parse(stored.extra_json),{follows:2,sharesChat:2,sharesSns:1});assert.equal((await send([item])).json().duplicates,1);
 r=await send(Array.from({length:200},(_,i)=>({...item,externalId:'batch-'+i})),at-100);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().accepted,200);
 const longBatch=Array.from({length:200},(_,i)=>({...item,externalId:'long-batch-'+i,description:'麦'.repeat(2000)}));assert.ok(Buffer.byteLength(JSON.stringify({accountId:aid,capturedAt:at-150,items:longBatch}))>1024*1024);
 r=await send(longBatch,at-150);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().accepted,200);
 const {yesterdayPlays,follows,sharesChat,sharesSns,...legacy}=item;r=await send([{...legacy,externalId:'legacy'}],at-200);assert.equal(r.statusCode,200,r.body);assert.equal((db.prepare("SELECT yesterday_plays FROM account_stats WHERE external_id='legacy'").get() as any).yesterday_plays,null);assert.equal((db.prepare('SELECT result FROM account_reads WHERE account_id=? AND captured_at=?').get(aid,at-200) as any).result,'ok');
 const report={items:[{accountId:aid,capturedAt:at,result:'ok',works:200,fans:345,source:'morning'}]};r=await app.inject({method:'POST',url:'/api/ingest/account-reads',headers:tokens.member,payload:report});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().accepted,1);assert.equal((await app.inject({method:'POST',url:'/api/ingest/account-reads',headers:tokens.member,payload:report})).json().duplicates,1);
 assert.equal((await app.inject({method:'POST',url:'/api/ingest/account-reads',headers:tokens.outside,payload:report})).statusCode,403);
});
test('growth fallback, no read today gives null; missing days and usual next-day median',()=>{
 const owner=getUser(db,fixture.ids.lead)!,aid=fixture.accounts.lead[0],day=beijingDay(now),at=day+9*3600000;
 const external='fallback';for(const [t,plays] of [[day-DAY+20*3600000,70],[at,160]])db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,duration,published_at,plays,captured_at,match_method) VALUES (?,?,?,'fallback',60,?,?,?,'unmatched')").run(randomUUID(),aid,external,day-3*DAY,plays,t);
 const data=getVideoData(db,owner,now,{scope:'me'});assert.equal(data.films.find(f=>f.externalId===external)!.yesterdayPlays,90);
 const gap='three-day-gap';for(const [t,plays] of [[day-3*DAY+20*3600000,70],[at,1600]])db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,duration,published_at,plays,shares,captured_at,match_method) VALUES (?,?,?,'gap',60,?,?,? ,?,'unmatched')").run(randomUUID(),aid,gap,day-4*DAY,plays,plays,t);
 const unknown=getVideoData(db,owner,now,{scope:'me'}).films.find(f=>f.externalId===gap)!;
 assert.equal(unknown.yesterdayPlays,null);assert.equal(unknown.sharesYesterday,null);assert.equal(unknown.label,null);
 const fallback=getVideoData(db,owner,now,{scope:'me'}).films.find(f=>f.externalId===external)!;assert.equal(fallback.yesterdayPlays,90);
 const missing=getVideoData(db,getUser(db,fixture.ids.missing)!,now,{scope:'me'});assert.equal(missing.summary.yesterdayPlays,null);assert.ok(missing.films.every(f=>f.yesterdayPlays===null));assert.equal(missing.summary.week.missingDays,1);
 const baselineAccount=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'首读口径专用',?,'g1')").run(baselineAccount,owner.id);for(let i=0;i<3;i++){const published=day-(20+i)*DAY,next=beijingDay(published)+DAY;for(const h of [8,9])db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,yesterday_plays) VALUES (?,?,?,'baseline',?,?,?,'unmatched',?)").run(randomUUID(),baselineAccount,'baseline-'+i,published,1000,next+h*3600000,[10,30,20][i]);}
 const computed=calculateVideoData(db,[owner],now);assert.equal(computed.accounts.find(a=>a.id===baselineAccount)!.usual,20);
});
test('admin settings apply immediately, validation rejects out of range and nonadmin',async()=>{
 for(const value of [{plays:49,times:3},{plays:500,times:21},{plays:500.1,times:3}])assert.equal((await app.inject({method:'PUT',url:'/api/admin/rise-settings',headers:tokens.admin,payload:value})).statusCode,400);
 assert.equal((await app.inject({method:'PUT',url:'/api/admin/rise-settings',headers:tokens.leader,payload:{plays:500,times:3}})).statusCode,403);
 const aid=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'无平时门槛测试',?,'g1')").run(aid,fixture.ids.lead);db.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,works,source) VALUES (?,?,?,'ok',1,'manual')").run(randomUUID(),aid,now-100);db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,yesterday_plays) VALUES (?,?,'threshold','门槛测试',?,700,?,'unmatched',700)").run(randomUUID(),aid,now-2*DAY,now-100);
 const before=getVideoData(db,getUser(db,fixture.ids.lead)!,now,{scope:'me'}).films.find(f=>f.externalId==='threshold')!.label;
 assert.equal(before,'up');let r=await app.inject({method:'PUT',url:'/api/admin/rise-settings',headers:tokens.admin,payload:{plays:100000,times:20}});assert.equal(r.statusCode,200,r.body);assert.notEqual(getVideoData(db,getUser(db,fixture.ids.lead)!,now,{scope:'me'}).films.find(f=>f.externalId==='threshold')!.label,'up');
 await app.inject({method:'PUT',url:'/api/admin/rise-settings',headers:tokens.admin,payload:{plays:500,times:3}});
});
test('data, dashboard (including nested members), and team agree for one person; unmatched has no rewrite',async()=>{
 const data=(await app.inject({url:'/api/video-data?scope=team',headers:tokens.lead})).json(),dash=(await app.inject({url:'/api/dashboard',headers:tokens.leader})).json(),team=(await app.inject({url:'/api/team',headers:tokens.lead})).json();
 for(const p of data.people){assert.equal(dash.members.find((m:any)=>m.id===p.id).yesterdayPlays,p.yesterdayPlays);assert.equal(dash.groups[0].members.find((m:any)=>m.id===p.id).yesterdayPlays,p.yesterdayPlays);assert.equal(team.members.find((m:any)=>m.id===p.id).yesterdayPlays,p.yesterdayPlays);}
 const unmatched=data.films.find((f:any)=>f.videoId===null);assert.equal(unmatched.canRewrite,false);assert.ok(!('copy' in unmatched));assert.equal(unmatched.noCopyMessage,'这条不是从好麦发的，没有文案');
});

test('a second read replaces lifetime totals in personal, leader and team video data',async()=>{
 const accountId=fixture.accounts.member[0],externalId='two-reads-lifetime-totals';
 const views=[['member','me'],['leader','group'],['lead','team']] as const;
 const snapshot=async(actor:typeof views[number][0],scope:typeof views[number][1])=>{
  const r=await app.inject({url:'/api/video-data?scope='+scope,headers:tokens[actor]});
  assert.equal(r.statusCode,200,r.body);
  return r.json();
 };
 const original=await Promise.all(views.map(async ([actor,scope])=>(await snapshot(actor,scope)).summary.total30));
 const yesterdayPlays=214;
 for(const [offset,plays,shares] of [[2000,31500,40],[1000,63403,80]]){
  const capturedAt=now-offset;
  const item={externalId,description:'同一条作品的两次读数',publishedAt:now-2*DAY,duration:30,plays,shares,yesterdayPlays,likes:0,comments:0};
  const r=await app.inject({method:'POST',url:'/api/ingest/account-stats',headers:tokens.member,payload:{accountId,capturedAt,items:[item]}});
  assert.equal(r.statusCode,200,r.body);
  for(const [i,[actor,scope]] of views.entries()){
   const data=await snapshot(actor,scope);
   // Overview carries summaries/hits; the existing person link retrieves every
   // film and must reflect the new lifetime read on the very next request.
   const detail=scope==='me'?data:(await app.inject({url:'/api/video-data?scope='+scope+'&userId='+fixture.ids.member,headers:tokens[actor]})).json();
   const rows=detail.films.filter((f:any)=>f.accountId===accountId&&f.externalId===externalId);
   assert.deepEqual(rows.map((f:any)=>[f.plays,f.shares,f.yesterdayPlays]),[[plays,shares,yesterdayPlays]],scope);
   assert.equal(data.summary.total30,original[i]+plays,scope);
  }
 }
 assert.equal((db.prepare('SELECT count(*) n FROM account_stats WHERE account_id=? AND external_id=?').get(accountId,externalId) as {n:number}).n,2);
});

test('ranking publication counts follow Beijing day/week/month, missing reminders count each owner account',()=>{
 const owner=getUser(db,fixture.ids.leader)!,data=getVideoData(db,owner,now,{scope:'group'});
 const missing=data.todos.find(t=>t.kind==='missing')!;assert.match(missing.sub,/同事5 的 2 个号/);assert.ok(missing.sub.endsWith(' · 这几个号的数还是昨天的'));
 const p=data.people.find(p=>p.id===fixture.ids.member)!;
 const own=data.films.filter(f=>f.ownerId===p.id),today=beijingDay(now);
 assert.equal(p.worksByPeriod.day,own.filter(f=>f.publishedAt>=today-DAY&&f.publishedAt<today).length);
 assert.equal(p.worksByPeriod.week,own.filter(f=>f.publishedAt>=today-7*DAY&&f.publishedAt<today).length);
 assert.ok(p.worksByPeriod.week>p.worksByPeriod.day);
 const month=new Date(now+8*3600000);const monthStart=Date.UTC(month.getUTCFullYear(),month.getUTCMonth(),1)-8*3600000;assert.equal(p.worksByPeriod.month,own.filter(f=>f.publishedAt>=monthStart&&f.publishedAt<=now).length);
 const missingPerson=data.people.find(p=>p.id===fixture.ids.missing)!;assert.equal(missingPerson.readAt,null);assert.ok(missingPerson.lastReadAt!<today);
});
test('cover upload is immutable, rejects large / wide, and uses read-only account scope',async()=>{
 const aid=fixture.accounts.lead[0],jpeg=await sharp({create:{width:120,height:180,channels:3,background:'#abc'}}).jpeg().toBuffer();
 const upload=async(externalId:string,buffer=jpeg)=>{const boundary='testboundary';return app.inject({method:'POST',url:'/api/ingest/stats-cover?accountId='+aid+'&externalId='+externalId,headers:{...tokens.lead,'content-type':'multipart/form-data; boundary='+boundary},payload:Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="cover.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),buffer,Buffer.from('\r\n--'+boundary+'--\r\n')])});};
 const r=await upload('work-2');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().accepted,true);assert.equal((await upload('work-2')).json().alreadyUploaded,true);
 const row=db.prepare('SELECT filename FROM stats_covers WHERE account_id=?').get(aid) as any;assert.ok(referencedMedia(db).has(row.filename));assert.deepEqual(readFileSync(join(dir,'media',row.filename)),jpeg);
 assert.equal((await upload('huge',Buffer.alloc(21000,1))).statusCode,413);assert.equal((await upload('wide',await sharp(jpeg).resize(161).jpeg().toBuffer())).statusCode,400);
 assert.equal((await app.inject({url:r.json().url,headers:tokens.leader})).statusCode,200);assert.equal((await app.inject({url:r.json().url,headers:tokens.outside})).statusCode,403);assert.equal((await app.inject({url:r.json().url,headers:tokens.otherLeader})).statusCode,403);
});
test('12-day data sources reuse real copy; own rewrite and group assignment stay scoped',async()=>{
 const source=fixture.videos.lead[1],body={videoId:source,videoData:true};
 let r=await app.inject({method:'POST',url:'/api/workspace/chats/open',headers:tokens.lead,payload:body});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().source,(db.prepare('SELECT copy FROM videos WHERE id=?').get(source) as any).copy);
 assert.equal((await app.inject({method:'POST',url:'/api/workspace/chats/open',headers:tokens.member,payload:body})).statusCode,403);
 r=await app.inject({method:'POST',url:'/api/dashboard/assignments',headers:tokens.leader,payload:{...body,assigneeId:fixture.ids.member}});assert.equal(r.statusCode,200,r.body);
 r=await app.inject({method:'POST',url:'/api/workspace/chats/open',headers:tokens.member,payload:body});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().source,(db.prepare('SELECT copy FROM videos WHERE id=?').get(source) as any).copy);
 for(const actor of ['lead','otherLeader','admin'])assert.equal((await app.inject({method:'POST',url:'/api/dashboard/assignments',headers:tokens[actor],payload:{...body,assigneeId:fixture.ids.member}})).statusCode,403);
 assert.equal((await app.inject({method:'POST',url:'/api/dashboard/assignments',headers:tokens.leader,payload:{...body,assigneeId:fixture.ids.other}})).statusCode,403);
});
test('retention thins only older than 30 days per Beijing date, removes expired reads / cover file',()=>{
 const aid=fixture.accounts.lead[0],day=beijingDay(now)-40*DAY;
 for(const d of [day,beijingDay(now)-DAY])for(const hour of [8,12,20])db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,'thin','old',?,1,?,'unmatched')").run(randomUUID(),aid,day-DAY,d+hour*3600000);
 db.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,source) VALUES (?, ?,?,'failed','manual')").run(randomUUID(),aid,now-91*DAY);
 const cover=db.prepare('SELECT filename FROM stats_covers WHERE account_id=?').get(aid) as any;db.prepare('UPDATE stats_covers SET created_at=? WHERE account_id=?').run(now-91*DAY,aid);
 const result=maintainVideoData(db,dir,now);assert.equal(result.stats,2);assert.equal(result.reads,1);assert.equal(result.covers,1);assert.equal(existsSync(join(dir,'media',cover.filename)),false);assert.equal((db.prepare("SELECT COUNT(*) n FROM account_stats WHERE external_id='thin' AND captured_at<?").get(now-30*DAY) as any).n,1);assert.equal((db.prepare("SELECT COUNT(*) n FROM account_stats WHERE external_id='thin' AND captured_at>=?").get(now-30*DAY) as any).n,3);assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('30/60 day retention preserves visible week, month, total30 and usual, keeping next-day anchor and latest archive',()=>{
 const isolated=openDatabase(':memory:'),uid=randomUUID(),aid=randomUUID(),today=beijingDay(now);
 isolated.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES (?,'归档核验','13911112222','member','g1','hash',?,?)").run(uid,now,now);
 isolated.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'归档号',?,'g1')").run(aid,uid);
 const ins=isolated.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,yesterday_plays) VALUES (?,?,?,'归档文案',?,?,?,'unmatched',?)");
 for(let i=0;i<3;i++){const published=today-(110+i)*DAY;for(const day of [1,2,10,20,29])for(const h of [8,20])ins.run(randomUUID(),aid,'old-'+i,published,day*100,published+day*DAY+h*3600000,[100,200,300][i]);}
 for(const d of [-40,-35,-6,-5,-4,-3,-2,-1,0]){for(const h of [8,9])ins.run(randomUUID(),aid,d<-30?'middle':'new',today-(d<-30?50:6)*DAY,1000+d*10,today+d*DAY+h*3600000,10);isolated.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,source) VALUES (?,?,?,'ok','morning')").run(randomUUID(),aid,today+d*DAY+9*3600000);}
 const owner=getUser(isolated,uid)!,before=calculateVideoData(isolated,[owner],now),snapshot=(d:ReturnType<typeof calculateVideoData>)=>({week:d.summary.week,month:d.summary.month,total30:d.summary.total30,usual:d.accounts[0].usual,labels:d.films.map(f=>[f.externalId,f.label,f.yesterdayPlays])});
 assert.equal(before.accounts[0].usual,150);const result=maintainVideoData(isolated,dir,now);assert.ok(result.stats>0);
 assert.deepEqual(snapshot(calculateVideoData(isolated,[owner],now)),snapshot(before));
 for(let i=0;i<3;i++){const rows=isolated.prepare('SELECT captured_at,published_at FROM account_stats WHERE account_id=? AND external_id=? ORDER BY captured_at').all(aid,'old-'+i) as any[];assert.equal(rows.length,2);assert.equal(beijingDay(rows[0].captured_at),beijingDay(rows[0].published_at)+DAY);assert.equal(beijingDay(rows[1].captured_at),beijingDay(rows[1].published_at)+29*DAY);}
 assert.equal((isolated.prepare('SELECT COUNT(*) n FROM account_stats WHERE account_id=? AND captured_at>=?').get(aid,today-6*DAY) as any).n,14);
 assert.deepEqual(isolated.pragma('foreign_key_check'),[]);isolated.close();
});


test('derived daily index follows inserts, updates, deletes and account moves immediately',()=>{
 const local=openDatabase(':memory:');try{
 const seed=videoFixture(local,'hash',now),aid=seed.accounts.member[0],other=seed.accounts.lead[0],id=randomUUID(),at=now-100,day=beijingDay(at),key=videoWorkKey(aid,'index-write');
 primeVideoHistory(local,now);
 local.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,yesterday_plays) VALUES (?,?,?,'index',?,10,?,'unmatched',5)").run(id,aid,'index-write',now-DAY,at);
 const read=(account=aid,k=key)=>primeVideoHistory(local,now).get(account)?.get(k)?.get(day);
 assert.deepEqual(read(),[at,10,0,5,now-DAY,at]);
 local.prepare('UPDATE account_stats SET plays=20,yesterday_plays=8 WHERE id=?').run(id);assert.equal(read()?.[1],20);assert.equal(read()?.[3],8);
 local.prepare('UPDATE account_stats SET account_id=? WHERE id=?').run(other,id);assert.equal(read(),undefined);assert.equal(read(other,videoWorkKey(other,'index-write'))?.[1],20);
 local.prepare('DELETE FROM account_stats WHERE id=?').run(id);assert.equal(read(other,videoWorkKey(other,'index-write')),undefined);
 }finally{local.close();}
});

test('derived daily index never publishes an uncommitted or rolled-back view',()=>{
 const local=openDatabase(':memory:');try{
 const seed=videoFixture(local,'hash',now),aid=seed.accounts.member[0],id=randomUUID(),key=videoWorkKey(aid,'index-transaction'),day=beijingDay(now);
 primeVideoHistory(local,now);
 assert.throws(()=>local.transaction(()=>{
 local.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,?,'index',?,10,?,'unmatched')").run(id,aid,'index-transaction',now-DAY,now-100);
 assert.equal(primeVideoHistory(local,now).get(aid)?.get(key)?.get(day)?.[1],10);
 throw new Error('rollback');
 })(),/rollback/);
 assert.equal(primeVideoHistory(local,now).get(aid)?.get(key),undefined);
 local.transaction(()=>local.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,?,'index',?,30,?,'unmatched')").run(id,aid,'index-transaction',now-DAY,now-100))();
 assert.equal(primeVideoHistory(local,now).get(aid)?.get(key)?.get(day)?.[1],30);
 }finally{local.close();}
});

test('derived daily index respects future captures, backward clocks and Beijing date changes',()=>{
 const local=openDatabase(':memory:');try{
 const seed=videoFixture(local,'hash',now),aid=seed.accounts.member[0],id=randomUUID(),key=videoWorkKey(aid,'index-future'),future=now+3600000,day=beijingDay(now);
 local.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,?,'future',?,40,?,'unmatched')").run(id,aid,'index-future',now-DAY,future);
 assert.equal(primeVideoHistory(local,now).get(aid)?.get(key),undefined);
 assert.equal(primeVideoHistory(local,future).get(aid)?.get(key)?.get(day)?.[1],40);
 assert.equal(primeVideoHistory(local,now).get(aid)?.get(key),undefined);
 assert.equal(primeVideoHistory(local,day+DAY).get(aid)?.get(key)?.get(day)?.[1],40);
 }finally{local.close();}
});

test('derived daily index notices another SQLite connection without persistent schema changes',()=>{
 const file=join(dir,'index-external.sqlite'),local=openDatabase(file);let writer:Database.Database|undefined;
 try{const seed=videoFixture(local,'hash',now),aid=seed.accounts.member[0],key=videoWorkKey(aid,'index-external'),before=local.prepare('SELECT name,sql FROM sqlite_master ORDER BY name').all();
 primeVideoHistory(local,now);writer=new Database(file);
 writer.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,?,'external',?,50,?,'unmatched')").run(randomUUID(),aid,'index-external',now-DAY,now-100);
 assert.equal(primeVideoHistory(local,now).get(aid)?.get(key)?.get(beijingDay(now))?.[1],50);
 assert.deepEqual(local.prepare('SELECT name,sql FROM sqlite_master ORDER BY name').all(),before);
 }finally{writer?.close();local.close();}
});


test('derived day refresh selects the last capture and restores the earlier one after deletion or date move',()=>{
 const local=openDatabase(':memory:');try{
 const seed=videoFixture(local,'hash',now),aid=seed.accounts.member[0],older=randomUUID(),last=randomUUID(),key=videoWorkKey(aid,'index-last'),day=beijingDay(now);
 const put=local.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,?,'index',?,?,?,'unmatched')");
 primeVideoHistory(local,now);put.run(older,aid,'index-last',now-2*DAY,10,now-200);put.run(last,aid,'index-last',now-2*DAY,20,now-100);
 const days=()=>primeVideoHistory(local,now).get(aid)?.get(key);
 assert.equal(days()?.get(day)?.[1],20);
 local.prepare('UPDATE account_stats SET plays=30 WHERE id=?').run(older);assert.equal(days()?.get(day)?.[1],20);
 local.prepare('DELETE FROM account_stats WHERE id=?').run(last);assert.equal(days()?.get(day)?.[1],30);
 local.prepare('UPDATE account_stats SET captured_at=? WHERE id=?').run(now-DAY,older);assert.equal(days()?.get(day),undefined);assert.equal(days()?.get(day-DAY)?.[1],30);
 }finally{local.close();}
});


test('rebase uses shared names for linked works and dispatched sources, leaving outside captions and product cards intact',()=>{
 const data=getVideoData(db,getUser(db,fixture.ids.leader)!,now,{scope:'group'});
 const linked=data.films.find(f=>f.videoId&&f.ownerId===fixture.ids.member)!,outside=data.films.find(f=>!f.videoId)!;
 const expected=videoName({product:linked.product,copy:linked.copy||''});assert.equal(linked.title,expected);
 assert.equal(outside.title,outside.description.split(/[。！!?？\\n]/)[0]);
 const source=videoDataRewriteSource(db,getUser(db,fixture.ids.member)!,now,linked.videoId!)!;assert.equal(source.displayName,expected);
 assert.ok(data.todos.filter(t=>t.kind==='rise').every(t=>!t.title.includes(expected)));
});


test('latest capture seek excludes future-only work and per-read naming/metadata reuse sees edits immediately',()=>{
 const actor=getUser(db,fixture.ids.member)!,before=getVideoData(db,actor,now,{scope:'me'}),linked=before.films.find(f=>f.videoId)!;
 const latest=db.prepare('SELECT * FROM account_stats WHERE account_id=? AND external_id=? ORDER BY captured_at DESC LIMIT 1').get(linked.accountId,linked.externalId) as any;
 const insert=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,likes,shares,comments,captured_at,match_method,extra_json,yesterday_plays) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
 insert.run(randomUUID(),linked.accountId,linked.videoId,linked.externalId,'future',linked.publishedAt,999999,0,0,0,now+1000,'publication','{}',5);
 insert.run(randomUUID(),linked.accountId,null,'future-only','future only',now-DAY,999999,0,0,0,now+1000,'unmatched','{}',5);
 const current=getVideoData(db,actor,now,{scope:'me'});assert.equal(current.films.find(f=>f.id===linked.id)!.plays,linked.plays);assert.ok(!current.films.some(f=>f.externalId==='future-only'));
 db.prepare('UPDATE videos SET copy=? WHERE id=?').run('新文案现在立即更新，接着做。',linked.videoId);
 db.prepare('UPDATE account_stats SET extra_json=? WHERE id=?').run(JSON.stringify({fullPlayRate:.9,custom:'new'}),latest.id);
 const changed=getVideoData(db,actor,now,{scope:'me'}).films.find(f=>f.id===linked.id)!;
 assert.equal(changed.title,videoName({product:linked.product,copy:'新文案现在立即更新，接着做。'}));assert.equal(changed.extra.custom,'new');assert.equal(changed.extra.fullPlayRate,.9);
 const later=getVideoData(db,actor,now+1000,{scope:'me'});assert.equal(later.films.find(f=>f.id===linked.id)!.plays,999999);assert.ok(later.films.some(f=>f.externalId==='future-only'));
});

test('workspace 的报数名单与两个报数入口共用授权：本人、已有替发单、同组未授权、外组',async()=>{
 const actor=fixture.ids.member,delegated=fixture.accounts.lead[0],own=fixture.accounts.member[0],
   sameGroup=fixture.accounts.peer[0],outside=fixture.accounts.other[0],job=randomUUID();
 const get=async()=>{const reply=await app.inject({url:'/api/workspace',headers:tokens.member});assert.equal(reply.statusCode,200,reply.body);return reply.json();};
 const before=await get();
 assert.ok(before.publishAccounts.some((a:any)=>a.id===delegated));
 assert.ok(!before.statsAccountIds.includes(delegated));
 db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,?,0,?)").run(job,actor,job,'fixture',now);
 db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at) VALUES (?,?,?,?,?,'',0,'夹具','','','published',?)")
   .run(randomUUID(),job,fixture.videos.member[0],delegated,randomUUID(),now);
 try{
   const {statsAccountIds,videoDataAccountIds}=await get();
   assert.deepEqual(new Set(statsAccountIds),new Set(fixture.accounts.member));
   assert.deepEqual(new Set(videoDataAccountIds),new Set(fixture.accounts.member),'历史代发许可不会扩大我的号');
   for(const accountId of [own,delegated,sameGroup,outside,randomUUID()]){
     const allowed=statsAccountIds.includes(accountId),expected=allowed?200:403,capturedAt=now-5000;
     const read={items:[{accountId,capturedAt,result:'ok',works:1,fans:123,source:'morning'}]};
     const stats={accountId,capturedAt,items:[{externalId:'fixture-permission-parity',description:'夹具',duration:6,publishedAt:now-DAY,plays:5,likes:1,shares:1,comments:0}]};
     for(const [name,payload] of [['account-reads',read],['account-stats',stats]] as const){
       const r=await app.inject({method:'POST',url:'/api/ingest/'+name,headers:tokens.member,payload});assert.equal(r.statusCode,expected,r.body);
     }
     if(allowed)assert.deepEqual(db.prepare('SELECT source,fans,works FROM account_reads WHERE account_id=? AND captured_at=?').get(accountId,capturedAt),{source:'morning',fans:123,works:1});
      else{
        assert.equal(db.prepare('SELECT count(*) FROM account_reads WHERE account_id=? AND captured_at=?').pluck().get(accountId,capturedAt),0);
        assert.equal(db.prepare('SELECT count(*) FROM account_stats WHERE account_id=? AND captured_at=?').pluck().get(accountId,capturedAt),0);
      }
   }
 }finally{db.prepare('DELETE FROM publish_jobs WHERE id=?').run(job);}
});

test('数据页当前名单：自己的加共享；挪走立即退出名单，历史代发与读数不补回',async()=>{
  const actor=fixture.ids.member,shared=fixture.accounts.lead[1],moved=fixture.accounts.member[0],legacyReads=db.prepare('SELECT COUNT(*) n FROM account_reads WHERE account_id=?').get(moved);
  const get=async()=>{const r=await app.inject({url:'/api/workspace',headers:tokens.member});assert.equal(r.statusCode,200);return r.json();};
  try{
    db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(shared,actor,now);
    assert.deepEqual(new Set((await get()).videoDataAccountIds),new Set([...fixture.accounts.member,shared]));
    db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(fixture.ids.peer,moved);
    const roster=(await get()).videoDataAccountIds;
    assert.deepEqual(new Set(roster),new Set([...fixture.accounts.member.filter(id=>id!==moved),shared]));
    const legacy=getVideoData(db,getUser(db,actor)!,now,{scope:'me'}),current=currentVideoData(legacy,roster);
    assert.deepEqual(new Set(legacy.accounts.map(a=>a.id)),new Set(roster));
    assert.equal(legacy.films.some(f=>f.accountId===moved),false);
    assert.equal(getVideoData(db,getUser(db,fixture.ids.peer)!,now,{scope:'me'}).films.some(f=>f.accountId===moved),true);
    const card=await app.inject({url:'/api/video-data/read-summary',headers:tokens.member});
    assert.equal(card.json().riseCount,legacy.summary.riseCount);
    for(const key of ['member','leader','admin']){
      const response=await app.inject({method:'POST',url:'/api/ingest/account-reads',headers:tokens[key],payload:{items:[{accountId:moved,capturedAt:now,result:'failed',source:'manual'}]}});
      assert.equal(response.statusCode,403);
    }
    assert.deepEqual(new Set(current.accounts.map(a=>a.id)),new Set(roster));
    assert.equal(current.summary.accountCount,roster.length);assert.equal(current.summary.readCount,current.accounts.filter(a=>!a.missingAccountIds.length).length);
    assert.equal(currentVideoData(legacy),legacy,'老好麦缺少字段时保持原显示');
    assert.deepEqual(db.prepare('SELECT COUNT(*) n FROM account_reads WHERE account_id=?').get(moved),legacyReads,'历史读数不删除');
  }finally{db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(actor,moved);db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(shared,actor);}
});

test('扫码按钮文案包含单号名或同微信前两号与总数',()=>{
  const problem:VideoReadProblem={accountId:randomUUID(),accountName:'姐妹们的日常生活',result:'scan_required',message:''};
  assert.equal(videoScanLabel(problem),'扫码登 姐妹们的日常生活');
  const expired:VideoReadProblem={...problem,scan:{reason:'expired',accounts:'姐妹们的日常生活、样例1602 等 3 个号'}};
  assert.equal(videoScanLabel(expired),'扫码登 姐妹们的日常生活、样例1602 等 3 个号');
  const stale={...problem,accountId:randomUUID(),accountName:'已经移交'};
  const state=currentReadState({version:1,status:'scan_required',done:2,total:2,accountIds:[problem.accountId,stale.accountId],problems:[expired,stale]},[{id:problem.accountId}])!;
  assert.deepEqual(state.problems.map(videoScanLabel),['扫码登 姐妹们的日常生活']);
  assert.equal(state.total,1);
});

test('代发和历史读数不能领号，共用授权控制个人作品、封面和仿写',async()=>{
 const delegated=addDelegatedMember(db,fixture,await hashPassword('VideoData2026'));
 const login=await app.inject({method:'POST',url:'/api/auth/token/login',headers:{'x-haomai-request':'web'},payload:{phone:delegated.phone,password:'VideoData2026',deviceId:'delegated-fixture'}});
 assert.equal(login.statusCode,200,login.body);
 const headers={authorization:'Bearer '+login.json().token,'x-device-id':'delegated-fixture','x-haomai-request':'web'};
 const personal=async()=>{const r=await app.inject({url:'/api/video-data?scope=me',headers});assert.equal(r.statusCode,200,r.body);return r.json();};
 const rewrite=(videoId:string)=>app.inject({method:'POST',url:'/api/workspace/chats/open',headers,payload:{videoId,videoData:true}});
 const actor=getUser(db,delegated.id)!,aid=delegated.accountId,unassigned=fixture.accounts.outside[1],external=fixture.accounts.other[0],linked=fixture.videos.outside[1];
 const others=()=>[['leader','group'],['admin','all'],['lead','team']].map(([key,scope])=>getVideoData(db,getUser(db,fixture.ids[key])!,now,{scope:scope as 'group'|'all'|'team'}));
 const baseline=others();
 assert.equal((db.prepare('SELECT COUNT(*) n FROM accounts WHERE user_id=?').get(actor.id) as {n:number}).n,0);
 let data=await personal();
 assert.deepEqual(data.accounts,[]);assert.deepEqual(data.films,[]);
 assert.equal((await rewrite(linked)).statusCode,403);
 db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(aid,actor.id,now);
 data=await personal();
 assert.deepEqual(data.accounts.map((a:any)=>a.id),[aid]);
 assert.deepEqual(data.people.map((p:any)=>p.id),[actor.id]);
 assert.equal(data.people[0].accountCount,1);
 assert.equal(data.people[0].yesterdayPlays,data.summary.yesterdayPlays);
 assert.ok(data.summary.yesterdayPlays>0);
 assert.deepEqual(data.films.find((f:any)=>f.videoId===linked).history.map((d:any)=>d.plays).slice(-2),[213,640]);
 assert.ok(data.films.find((f:any)=>f.videoId===linked).canRewrite);
 assert.equal(data.todos[0].action,'rewrite');
 assert.deepEqual(others().map(d=>d.summary.accountCount),baseline.map(d=>d.summary.accountCount));
 assert.equal((await app.inject({url:'/api/video-data?scope=me&userId='+fixture.ids.outside,headers})).statusCode,403);
 assert.equal((await rewrite(linked)).statusCode,200);
 assert.equal((await rewrite(fixture.videos.outside.at(-1)!)).statusCode,403);
 assert.equal((await rewrite(fixture.videos.other[0])).statusCode,403);
 for(const account of [unassigned,external])assert.equal((await app.inject({url:'/api/stats-covers/'+account+'?externalId=work-2',headers})).statusCode,403);
 const jpeg=await sharp({create:{width:80,height:120,channels:3,background:'#abc'}}).jpeg().toBuffer();
 const media=randomUUID(),filename=media+'.jpg',cover='/api/media/'+media,preview=randomUUID();
 mkdirSync(join(dir,'media'),{recursive:true});
 writeFileSync(join(dir,'media',filename),jpeg);
 db.prepare("INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES (?,?,'cover',?,?,?)").run(media,linked,filename,jpeg.length,now);
 db.prepare("INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES (?,?,'preview',?,4,?)").run(preview,linked,preview+'.mp4',now);
 db.prepare("UPDATE videos SET cover_path=? WHERE id=?").run(cover,linked);
 assert.equal((await app.inject({url:cover,headers})).statusCode,200);
 assert.equal((await app.inject({url:'/api/media/'+preview,headers})).statusCode,403);
 const small=randomUUID()+'.jpg';
 writeFileSync(join(dir,'media',small),jpeg);
 db.prepare("INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES (?,'work-2',?,?,?)").run(aid,small,jpeg.length,now);
 assert.equal((await app.inject({url:'/api/stats-covers/'+aid+'?externalId=work-2',headers})).statusCode,200);
 const read=db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES (?,?,?,?,'ok',1,'manual')");
 for(const account of [aid,external])read.run(randomUUID(),account,actor.id,now-100);
 db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(aid,actor.id);
 db.prepare('DELETE FROM publish_jobs WHERE id=?').run(delegated.job);
 data=await personal();
 assert.deepEqual(data.accounts,[]);assert.deepEqual(data.films,[]);
 assert.equal((await rewrite(linked)).statusCode,403);
 const ingest=await app.inject({method:'POST',url:'/api/ingest/account-reads',headers,payload:{items:[{accountId:aid,capturedAt:now-50,result:'ok',works:1,source:'manual'}]}});
 assert.equal(ingest.statusCode,403);
 const lead=getUser(db,fixture.ids.lead)!;
 read.run(randomUUID(),aid,lead.id,now-90);
 assert.ok(!getVideoData(db,lead,now,{scope:'me'}).accounts.some(a=>a.id===aid));
 assert.ok(!getVideoData(db,lead,now,{scope:'team'}).accounts.some(a=>a.id===aid));
 db.prepare('DELETE FROM accounts WHERE id=?').run(aid);
 assert.deepEqual((await personal()).accounts,[]);
 read.run(randomUUID(),unassigned,actor.id,now-80);
 assert.deepEqual((await personal()).accounts,[]);
 db.prepare('DELETE FROM users WHERE id=?').run(fixture.ids.outside);
 assert.deepEqual((await personal()).accounts,[]);
 assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
test('动效第三轮：七天播放汇总含 30 天以前发布的片子',()=>{
  const local=openDatabase(':memory:');
  try{
    const seed=videoFixture(local,'hash',now);
    const owner=getUser(local,seed.ids.member)!,aid=seed.accounts.member[0],today=beijingDay(now);
    const calc=()=>getVideoData(local,owner,now,{scope:'me'});
    const old=calc().summary.dailyPlays;
    const snapshot=local.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,yesterday_plays) VALUES (?,?,?,'旧片',?,?,?,'unmatched',?)");
    const read=local.prepare("INSERT OR IGNORE INTO account_reads(id,account_id,captured_at,result,works,source) VALUES (?,?,?,'ok',1,'manual')");
    for(let i=0;i<7;i++){
      const at=today-(6-i)*DAY+3600000;
      read.run(randomUUID(),aid,at);
      snapshot.run(randomUUID(),aid,'older-than-30',today-40*DAY,2000+i*10,at,100+i);
    }
    const data=calc();
    assert.deepEqual(data.summary.dailyPlays,old.map((n,i)=>(n??0)+100+i));
    assert.equal(data.films.some(f=>f.externalId==='older-than-30'),false);
  }finally{local.close();}
});

// 11-10: a leader asked which 达人 runs volume; members see it too. An account's 达人 is its 角色库 binding.
test('达人跑量 sums the accounts bound to each 达人 company-wide; unbound or deleted ones count apart; every role reads the same list',async()=>{
 const local=openDatabase(':memory:');try{
  const f=videoFixture(local,'hash',now),{talentRanking}=await import('../../src/server/modules/video/video-service');
  const talent=(name:string,thumb:string|null)=>{const t=randomUUID(),o=randomUUID();local.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(t,name,now,now);
   local.prepare('INSERT INTO library_outfits(id,talent_id,name,thumb_key,created_at) VALUES(?,?,?,?,?)').run(o,t,'常服',thumb,now);local.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(o,t);return t;};
  const jin=talent('安然','talents/jin.jpg'),mi=talent('山野日记',null),gone=talent('走了的人',null);
  const bind=(t:string,...ids:string[])=>{for(const id of ids)local.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(t,id);};
  const otherGroup=Object.keys(f.accounts).find(k=>f.people.find((p:any)=>p.key===k)?.groupId==='g2')!;
  bind(jin,f.accounts.lead[0],f.accounts.member[0],f.accounts[otherGroup][0]);bind(mi,f.accounts.member[1]);bind(gone,f.accounts.member[2]);
  local.prepare('UPDATE library_talents SET deleted_at=? WHERE id=?').run(now,gone);
  const r=talentRanking(local,0,now,key=>key?'signed:'+key:null);
  const all=calculateVideoData(local,local.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id').all() as any,now,true);
  const plays=(ids:string[])=>ids.reduce((n,id)=>n+(all.accounts.find(a=>a.id===id)!.yesterdayPlays??0),0);
  const j=r.talents.find(t=>t.name==='安然')!,m=r.talents.find(t=>t.name==='山野日记')!;
  assert.equal(r.talents.length,2,'the deleted 达人 is not listed');
  assert.equal(j.accountCount,3,'accounts in two groups sum into one 达人');assert.equal(j.avatarUrl,'signed:talents/jin.jpg');assert.equal(m.avatarUrl,null);
  assert.equal(j.yesterdayPlays,plays([f.accounts.lead[0],f.accounts.member[0],f.accounts[otherGroup][0]]));
  assert.equal(m.yesterdayPlays,plays([f.accounts.member[1]]));
  assert.ok(j.works>0&&j.riseCount>=1&&j.worksByPeriod.month>=j.worksByPeriod.day&&typeof j.week.plays==='number');
  assert.equal(r.unassignedAccounts,all.accounts.length-4,'unbound accounts and the one bound to the deleted 达人');
 }finally{local.close();}
 const lists=await Promise.all(['member','leader','admin'].map(async who=>{const res=await app.inject({url:'/api/video-data/talents',headers:tokens[who]});assert.equal(res.statusCode,200,res.body);return res.json();}));
 assert.deepEqual(lists[1],lists[0]);assert.deepEqual(lists[2],lists[0]);assert.deepEqual(lists[0].talents,[]);assert.ok(lists[0].unassignedAccounts>0);
 assert.equal((await app.inject({url:'/api/video-data/talents'})).statusCode,401);
});

// 11-10: 达人 → 号 → 片子. A 达人 opens his accounts company-wide and their films, for every role.
test('a 达人 view lists his accounts in every group and their films; rewrite board films across groups; the list names the best account and film',async()=>{
 const t=randomUUID(),o=randomUUID();db.prepare("INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,'安然',?,?)").run(t,now,now);
 db.prepare("INSERT INTO library_outfits(id,talent_id,name,created_at) VALUES(?,?,'常服',?)").run(o,t,now);db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(o,t);
 const otherKey=Object.keys(fixture.accounts).find(k=>fixture.people.find((p:any)=>p.key===k)?.groupId==='g2')!;
 const mine=fixture.accounts.member[0],peer=fixture.accounts.lead[0],far=fixture.accounts[otherKey][0];
 for(const id of [mine,peer,far])db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(t,id);
 try{
  const read=async(who:string)=>{const r=await app.inject({url:'/api/video-data?talent='+t+'&period=day',headers:tokens[who]});assert.equal(r.statusCode,200,r.body);return r.json();};
  const m=await read('member');
  assert.equal(m.talent.name,'安然');assert.equal(m.isMine,false);assert.equal(m.isCompany,false);
  assert.deepEqual(m.accounts.map((a:any)=>a.id).sort(),[mine,peer,far].sort(),'his accounts in both groups');
  assert.ok(m.films.length>0&&m.films.every((f:any)=>[mine,peer,far].includes(f.accountId)),'only films on his accounts');
  assert.ok(m.films.some((f:any)=>f.accountId===far),'films from the other group too');
  // A member's own accounts are what their 我的号 page shows (an earlier test may share another account with them).
  const own=new Set((await app.inject({url:'/api/video-data?scope=me',headers:tokens.member})).json().accounts.map((a:any)=>a.id));
  assert.ok(m.films.filter((f:any)=>!own.has(f.accountId)&&f.videoId&&f.copy).every((f:any)=>f.canRewrite),'board films with a source copy can be rewritten across groups');
  assert.ok(m.films.some((f:any)=>!own.has(f.accountId)),'and some films here are on other people’s accounts');
  const l=await read('leader');assert.ok(l.films.filter((f:any)=>f.accountId===far&&f.videoId&&f.copy).every((f:any)=>f.canRewrite),'board grants also apply to leaders');
  assert.ok(l.films.some((f:any)=>f.accountId!==far&&f.canRewrite),'but can in the own group');
  assert.equal(m.summary.accountCount,3);assert.equal(m.todos.length,1);
  assert.equal((await app.inject({url:'/api/video-data?talent='+randomUUID(),headers:tokens.member})).statusCode,404);
  const {talentRanking}=await import('../../src/server/modules/video/video-service');
  const row=talentRanking(db,0,now).talents.find(x=>x.id===t)!;
  const top=[...m.accounts].sort((a:any,b:any)=>(b.yesterdayPlays??0)-(a.yesterdayPlays??0))[0];
  assert.equal(row.best?.account,m.films.find((f:any)=>f.id===row.best?.filmId)?.account);assert.ok(row.best?.film&&row.best.filmPlays! > 0);
 }finally{db.prepare('UPDATE accounts SET talent_id=NULL WHERE talent_id=?').run(t);db.prepare('UPDATE library_talents SET deleted_at=? WHERE id=?').run(now,t);}
});

test('31 条作品分批收齐才更新页面，重传幂等，拒收保留上一份完整数据',async()=>{
 const userId=fixture.ids.missing,accountId=randomUUID(),capturedAt=now-10000;
 db.prepare("INSERT INTO accounts(id,name,user_id,group_id) SELECT ?,'批次夹具号',id,group_id FROM users WHERE id=?")
   .run(accountId,userId);
 const item={externalId:'staged-0',description:'夹具作品',duration:12,publishedAt:now-3*DAY,
   plays:20,yesterdayPlays:8,likes:0,shares:0,comments:0};
 const send=(path:string,payload:unknown,actor='missing')=>app.inject({method:'POST',url:'/api/ingest/'+path,headers:tokens[actor],payload:payload as object});
 const snapshot=async()=>{
   const r=await app.inject({url:'/api/video-data?scope=me',headers:tokens.missing});
   assert.equal(r.statusCode,200);
   return {account:r.json().accounts.find((a:any)=>a.id===accountId),films:r.json().films.filter((f:any)=>f.accountId===accountId)};
 };
 const receipt={accountId,capturedAt,result:'ok',works:31,source:'morning',fans:123,batchCount:2};
 const batch=(readBatch:number,items:object[])=>({accountId,capturedAt,readBatch,items});
 const head=Array.from({length:30},(_,i)=>({...item,externalId:'staged-'+i,plays:90,yesterdayPlays:70}));
 const tail=[{...item,externalId:'staged-30'}];
 const oldAt=now-DAY;
 assert.equal((await send('account-stats',{accountId,capturedAt:oldAt,items:[item]})).statusCode,200);
 assert.equal((await send('account-reads',{items:[{...receipt,capturedAt:oldAt,works:1,batchCount:undefined}]})).statusCode,200);
 const old=await snapshot();
 assert.equal(old.account.readCount,0);
 assert.equal(old.films.length,1);
 assert.equal((await send('account-reads',{items:[receipt]})).json().accepted,1);
 assert.equal((await send('account-stats',batch(1,tail))).json().accepted,1);
 assert.equal((await send('account-stats',batch(1,tail))).json().duplicates,1);
 assert.equal((await send('account-stats',{accountId,capturedAt,items:head})).statusCode,409);
 const partial=await snapshot();
 assert.equal(partial.account.readCount,0);
 assert.equal(partial.account.lastReadAt,oldAt);
 assert.deepEqual(partial.account.upload,{capturedAt,state:'pending'});
 assert.deepEqual(partial.films,old.films);
 const failedAt=capturedAt+500;
 assert.equal((await send('account-reads',{items:[{accountId,capturedAt:failedAt,result:'failed',works:0,source:'manual'}]})).statusCode,200);
 assert.deepEqual((await snapshot()).account.upload,{capturedAt,state:'pending'});
 assert.equal((await send('account-stats',batch(0,[...head.slice(0,-1),tail[0]]))).statusCode,409);
 assert.deepEqual((await snapshot()).films,old.films);
 assert.equal((await send('account-stats',batch(0,head))).json().accepted,30);
 assert.equal((await send('account-stats',batch(0,head))).json().duplicates,30);
 assert.equal((await send('account-reads',{items:[receipt]})).json().duplicates,1);
 const complete=await snapshot();
 assert.equal(complete.account.readCount,1);
 assert.equal(complete.account.latestRead.captured_at,failedAt);
 assert.equal(complete.account.lastReadAt,capturedAt);
 assert.equal(complete.account.fans,123);
 assert.equal(complete.account.upload,null);
 assert.equal(complete.films.length,31);
 const next={...receipt,capturedAt:capturedAt+1000};
 assert.equal((await send('account-reads',{items:[next]})).json().accepted,1);
 assert.equal((await send('account-stats',{...batch(0,head),capturedAt:next.capturedAt})).statusCode,200);
 const otherActor=await send('account-reads',{items:[{...next,uploadFailed:true}]},'member');
 assert.equal(otherActor.statusCode,403,otherActor.body);
 assert.equal((await snapshot()).account.upload.state,'pending');
 assert.equal((await send('account-reads',{items:[{...next,uploadFailed:true}]})).json().accepted,1);
 const failed=await snapshot();
 assert.deepEqual(failed.account.upload,{capturedAt:next.capturedAt,state:'failed'});
 assert.equal(failed.account.lastReadAt,capturedAt);
 assert.deepEqual(failed.films,complete.films);
 assert.equal((await send('account-reads',{items:[{...receipt,uploadFailed:true}]})).json().accepted,0);
 const moved={...receipt,capturedAt:capturedAt+2000};
 assert.equal((await send('account-reads',{items:[moved]})).json().accepted,1);
 db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(fixture.ids.member,accountId);
 assert.equal((await send('account-stats',{...batch(0,head),capturedAt:moved.capturedAt})).statusCode,403);
 assert.equal((await send('account-reads',{items:[{...moved,uploadFailed:true}]})).statusCode,403);
 assert.equal(db.prepare('SELECT COUNT(*) FROM video_read_upload_batches WHERE account_id=? AND captured_at=?').pluck().get(accountId,moved.capturedAt),0);
 assert.equal(db.prepare('SELECT state FROM video_read_uploads WHERE account_id=? AND captured_at=?').pluck().get(accountId,moved.capturedAt),'pending');
 const newOwner=getVideoData(db,getUser(db,fixture.ids.member)!,now,{scope:'me'}).accounts.find(a=>a.id===accountId)!;
 assert.equal(newOwner.upload,null);
});
