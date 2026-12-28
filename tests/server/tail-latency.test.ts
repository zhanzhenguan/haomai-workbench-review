import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../../src/server/db';
import {videoName,videoPart,shortVideoId,videoListNames} from '../../src/shared/video-name';
import {namedVideos,videoNamingInput} from '../../src/server/modules/video/video-names';
import {latestAccountStats,accountWorkCounts} from '../../src/server/modules/account/account-stats-cache';
import {latestStatsFrom} from '../../src/server/utils/latest-stats';
import {videoFixture,videoFixtureNow} from '../helpers/video-data-fixture.js';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dashboardMetrics,dashboardNamedVideos} from '../../src/server/modules/dashboard/dashboard-metrics';
import {companyRead} from '../../src/server/modules/hot/hot-company-read-cache';
import Fastify from 'fastify';
import {installCooperativeReads} from '../../src/server/utils/cooperative-reads';
import {Readable} from 'node:stream';

// 11-29 起空名不算重名、不加短号（以前会变成“-88edb8cf”这种标题），参照算法同步这一条。
function referenceNames(items:any[]){
 const names=items.map(videoName),counts=new Map<string,number>();
 for(const name of names)if(name)counts.set(name,(counts.get(name)||0)+1);
 const labels=names.map((name,i)=>name&&(counts.get(name)||0)>1?name+'-'+(videoPart(items[i].filename)||shortVideoId(items[i].taskId||items[i].id)):name);
 return labels.map((label,i)=>label&&labels.filter(other=>other===label).length>1?label+'-'+shortVideoId(items[i].taskId||items[i].id):label);
}
test('批量命名逐字节等同旧算法：双层重名、篇号、相同短ID、空产品、Unicode；大列表基准',()=>{
 const items=Array.from({length:2400},(_,i)=>({id:(i%11).toString().padStart(8,'0')+'-'+i,product:i%19?'产品😀全角Ａ':'',filename:i%7?'小花-产品-篇'+i%4+'.mp4':'',copy:'ＡＢ，😀甲乙丙丁！'+i%3,...(i%13?{}:{taskId:'same-task.'+i%2})}));
 const start=performance.now(),expected=referenceNames(items),oldMs=performance.now()-start;
 const begin=performance.now(),actual=videoListNames(items),newMs=performance.now()-begin;
 assert.equal(JSON.stringify(actual),JSON.stringify(expected));
 assert.ok(actual.includes('')&&actual.every(label=>!label.startsWith('-')),'空名保持空，不出现“-短号”');
 const huge=Array.from({length:20000},(_,i)=>({...items[i%items.length],id:'large-'+i}));
 const largeStart=performance.now();assert.equal(videoListNames(huge).length,huge.length);
 console.log(JSON.stringify({benchmark:'video-list-names',n:items.length,oldMs,newMs,largeN:huge.length,largeMs:performance.now()-largeStart}));
});
test('重读请求之间让出事件循环，轻请求能先回复；鉴权在排队之后，失败不会卡住后续请求',async()=>{
 const app=Fastify(),events:string[]=[];let allowed=true;
 installCooperativeReads(app);
 app.get('/api/video-data',{preHandler:async(req,reply)=>{events.push('auth-'+(req.query as any).i);if(!allowed)reply.code(403).send({denied:true});}},async req=>{
  const i=(req.query as any).i;events.push('read-'+i);setImmediate(()=>events.push('io-'+i));return {i};
 });
 app.get('/light',async()=>{events.push('light');return {ok:true};});
 await app.ready();
 try{
  const start=performance.now(),responses=await Promise.all([app.inject('/api/video-data?i=1'),app.inject('/api/video-data?i=2'),app.inject('/light')]);
  assert.equal(responses[0].body,'{"i":"1"}');assert.equal(responses[1].body,'{"i":"2"}');
  assert.ok(events.indexOf('light')<events.indexOf('read-1'),JSON.stringify(events));
  assert.ok(events.indexOf('io-1')<events.indexOf('read-2'),JSON.stringify(events));
  events.length=0;
  const first=app.inject('/api/video-data?i=3'),second=app.inject('/api/video-data?i=4');
  first.then(()=>{allowed=false;});const values=await Promise.all([first,second]);
  assert.equal(values[0].statusCode,200);assert.equal(values[1].statusCode,403);
  allowed=true;assert.equal((await app.inject('/api/video-data?i=5')).statusCode,200);
  console.log(JSON.stringify({benchmark:'cooperative-reads',ms:performance.now()-start,events}));
 }finally{await app.close();}
});
test('排队的重读被客户端取消后，后续请求仍能完成',async()=>{
 const app=Fastify();installCooperativeReads(app);
 let entered!:()=>void,finish!:()=>void;const started=new Promise<void>(r=>{entered=r;}),hold=new Promise<void>(r=>{finish=r;});
 app.get('/api/workspace',async req=>{if((req.query as any).hold){entered();await hold;}return {ok:true};});await app.ready();
 try{
  const first=app.inject('/api/workspace?hold=1');first.then(()=>{});await started;
  const controller=new AbortController(),cancelled=app.inject({url:'/api/workspace',signal:controller.signal});
  const outcome=cancelled.then(()=>false,()=>true);await new Promise<void>(r=>setImmediate(r));controller.abort();
  assert.equal(await outcome,true);finish();assert.equal((await first).statusCode,200);assert.equal((await app.inject('/api/workspace')).statusCode,200);
 }finally{finish();await app.close();}
});
test('一个已算完的响应仍在发送时，后续重读能继续，不等慢客户端收完',async()=>{
 const app=Fastify();installCooperativeReads(app);
 let entered!:()=>void,finish!:()=>void;const started=new Promise<void>(r=>{entered=r;}),hold=new Promise<void>(r=>{finish=r;});
 app.get('/api/workspace',async req=>{
  if(!(req.query as any).slow)return {ok:true};
  return Readable.from((async function*(){entered();yield '{"ok":';await hold;yield 'true}';})());
 });await app.ready();
 let timer:NodeJS.Timeout|undefined;
 const first=app.inject('/api/workspace?slow=1');first.then(()=>{});
 try{
  await started;
  const second=app.inject('/api/workspace');
  const response=await Promise.race([second,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('read waited for a slow response body')),1000);})]);
  assert.equal(response.body,'{"ok":true}');
 }finally{if(timer)clearTimeout(timer);finish();await first;await app.close();}
});
test('看板数值读取不搬运长文案，只对展示列表补文案；命名正文与完整行相同',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'LOCAL_NONLOGIN'),ids=new Set(Object.values(f.ids)),at=videoFixtureNow;
  db.prepare("UPDATE videos SET copy=copy||?,stuck_reason='保留原来的卡住原因'").run('长文案'.repeat(5000));
  const full=db.prepare('SELECT * FROM videos WHERE merged_into_video_id IS NULL ORDER BY rowid').all() as any[];
  const start=performance.now(),data=dashboardMetrics(db,at,ids),ms=performance.now()-start;
  const bytes=JSON.stringify(data.videos).length,oldBytes=JSON.stringify(full).length;
  assert.ok(bytes<oldBytes/10,'numeric cohorts must not transfer film-sized text');
  assert.ok(data.videos.every(v=>v.stuck_reason==='保留原来的卡住原因'));
  const selected=data.videos.slice(0,4),oldRows=selected.map(v=>full.find(r=>r.id===v.id));
  const fields=(rows:any[])=>rows.map(({id,title,displayName,namingInput,taskId})=>({id,title,displayName,namingInput,taskId}));
  assert.equal(JSON.stringify(fields(dashboardNamedVideos(db,selected))),JSON.stringify(fields(namedVideos(db,oldRows))));
  console.log(JSON.stringify({benchmark:'dashboard-projection',rows:full.length,oldBytes,bytes,ms}));
 }finally{db.close();}
});
test('公司缓存的发布时间边界只做两次覆盖索引范围搜索，等号和小数窗口仍与旧表达式相同',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'LOCAL_NONLOGIN'),at=videoFixtureNow,plans:string[]=[],prepare=db.prepare.bind(db);
  db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=?').run(at-30*86400000,f.accounts.member[0]);
  db.prepare=((sql:string)=>{const stmt=prepare(sql);if(sql.includes('FROM account_stats WHERE published_at')){const get=stmt.get.bind(stmt);stmt.get=((...args:any[])=>{plans.push(...(prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as any[]).map(r=>r.detail));return get(...args);}) as any;}return stmt;}) as any;
  let calls=0;assert.equal(companyRead(db,'boundary',at,()=>++calls),1);assert.equal(companyRead(db,'boundary',at,()=>++calls),1);assert.equal(companyRead(db,'boundary',at+.25,()=>++calls),2);
  assert.ok(plans.length>=4);assert.ok(plans.every(p=>p.includes('SEARCH account_stats USING COVERING INDEX stats_published_boundary')&&p.includes('published_at>?')),plans.join('\n'));
 }finally{db.close();}
});
test('账号数值输入按账号补载：新旧SQL逐字节相同，重复读取不扫描，改一个账号只重查一个',()=>{
 const db=openDatabase(':memory:');
 try{
  const f=videoFixture(db,'LOCAL_NONLOGIN'),at=videoFixtureNow,ids=Object.values(f.accounts).flat(),prepare=db.prepare.bind(db);
  const oracle=(now:number)=>prepare('SELECT s.id,s.account_id,s.external_id,s.video_id,s.published_at,s.captured_at,s.plays,s.yesterday_plays,s.shares,s.likes '+latestStatsFrom(ids.length)+' ORDER BY s.account_id,s.external_id').all(...ids,now);
  const read=()=>latestAccountStats(db,at,ids);
  let scans=0;db.prepare=((sql:string)=>{
   const stmt=prepare(sql);
   if(sql.includes('FROM account_stat_read_heads h LEFT JOIN account_stats')){
    const all=stmt.all.bind(stmt);
    stmt.all=(...args:any[])=>{scans++;return all(...args);};
   }
   return stmt;
  }) as typeof db.prepare;
  assert.equal(JSON.stringify(read()),JSON.stringify(oracle(at)));assert.equal(scans,ids.length);
  const start=performance.now();for(let i=0;i<20;i++)read();assert.equal(scans,ids.length);
  console.log(JSON.stringify({benchmark:'numeric-account-inputs',accounts:ids.length,repeat:20,repeatMs:performance.now()-start,repeatedSnapshotQueries:scans-ids.length}));
  const counts=()=>ids.map(id=>accountWorkCounts(db)(id,0));const expected=()=>ids.map(id=>(prepare('SELECT COUNT(DISTINCT external_id) n FROM account_stats WHERE account_id=? AND demo=0').get(id) as any).n);
  assert.deepEqual(counts(),expected());
  db.prepare('UPDATE account_stats SET plays=plays+1 WHERE account_id=?').run(ids[0]);
  assert.equal(JSON.stringify(read()),JSON.stringify(oracle(at)));assert.equal(scans,ids.length+1);
  assert.throws(db.transaction(()=>{db.prepare('DELETE FROM account_stats WHERE account_id=?').run(ids[1]);assert.equal(JSON.stringify(read()),JSON.stringify(oracle(at)));assert.deepEqual(counts(),expected());throw Error('rollback');}),/rollback/);
  assert.equal(JSON.stringify(read()),JSON.stringify(oracle(at)));assert.deepEqual(counts(),expected());
  db.prepare('DELETE FROM account_stats WHERE account_id=?').run(ids[1]);assert.equal(JSON.stringify(read()),JSON.stringify(oracle(at)));assert.deepEqual(counts(),expected());
 }finally{db.close();}
});
test('数值缓存未来边界、不同账号脏写、时钟倒退、替换移号、外部连接与事务回滚全部与原查询一致',()=>{
 const file=join(process.env.HAOMAI_TASK_ARTIFACTS||tmpdir(),'tail-inputs-'+randomUUID()+'.sqlite'),db=openDatabase(file);
 let other:ReturnType<typeof openDatabase>|undefined;
 try{
  const f=videoFixture(db,'LOCAL_NONLOGIN'),at=videoFixtureNow,ids=Object.values(f.accounts).flat();
  const oracle=(now:number)=>db.prepare('SELECT s.id,s.account_id,s.external_id,s.video_id,s.published_at,s.captured_at,s.plays,s.yesterday_plays,s.shares,s.likes '+latestStatsFrom(ids.length)+' ORDER BY s.account_id,s.external_id').all(...ids,now);
  const check=(now:number)=>assert.equal(JSON.stringify(latestAccountStats(db,now,ids)),JSON.stringify(oracle(now)));
  const sample=db.prepare('SELECT * FROM account_stats WHERE account_id=? LIMIT 1').get(ids[0]) as Record<string,any>;
  const insert=(row:Record<string,any>,replace=false)=>db.prepare(`INSERT ${replace?'OR REPLACE ':''}INTO account_stats(${Object.keys(row)}) VALUES(${Object.keys(row).map(()=>'?')})`).run(...Object.values(row));
  insert({...sample,id:randomUUID(),captured_at:at+1,plays:123456});check(at);
  db.prepare('UPDATE account_stats SET likes=likes+1 WHERE account_id=?').run(ids[1]);check(at+1);check(at+.5);check(at-1);
  insert({...sample,id:sample.id,account_id:ids[1],external_id:'替换😀',captured_at:at-5},true);check(at);
  const counts=()=>ids.map(id=>accountWorkCounts(db)(id,0));const expected=()=>ids.map(id=>(db.prepare('SELECT COUNT(DISTINCT external_id) n FROM account_stats WHERE account_id=? AND demo=0').get(id) as any).n);
  assert.deepEqual(counts(),expected());other=openDatabase(file);other.prepare('UPDATE account_stats SET plays=plays+10').run();check(at);assert.deepEqual(counts(),expected());
  other.prepare('DELETE FROM account_stats WHERE account_id=?').run(ids[0]);check(at);assert.deepEqual(counts(),expected());
 }finally{other?.close();db.close();for(const suffix of ['','-wal','-shm'])rmSync(file+suffix,{force:true});}
});
test('服务端命名复用中间值但保持完整对象、属性顺序和独立输入',()=>{
 const db=openDatabase(':memory:');
 try{
  const input=Array.from({length:100},(_,i)=>({id:'v'+i,product:i%3?'产品':'',copy:'同一句文案😀',filename:i%2?'小花-产品-篇1.mp4':'',source_json:JSON.stringify({talent:'小花',taskId:'task.'+i%5}),product_confirmed:i%7?1:0}));
  const oldRows=input.map(v=>{const saved=JSON.parse(v.source_json),namingInput=videoNamingInput(v);return {...v,namingInput,taskId:saved.taskId||undefined,title:videoName(namingInput)||v.product||''};});
  const names=referenceNames(oldRows.map(v=>({...v.namingInput,id:v.id,taskId:v.taskId}))),expected=oldRows.map((v,i)=>({...v,displayName:names[i]||v.title}));
  const actual=namedVideos(db,input);assert.equal(JSON.stringify(actual),JSON.stringify(expected));
  actual[0].namingInput.product='改动';assert.notEqual(actual[1].namingInput.product,'改动');
 }finally{db.close();}
});
