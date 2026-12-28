import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../../src/server/db';
import {DAY} from '../../src/server/auth/auth';
import {reconcileBenchmarkVideos} from '../../src/server/modules/benchmark/benchmark-service';

test('爆款归因按转发阈值搜索覆盖索引，保留首个合格快照、未来边界和历史功劳',()=>{
 const db=openDatabase(':memory:'),at=Date.parse('2026-11-12T17:00:00+08:00'),user=randomUUID(),account=randomUUID();
 try{
  db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES (?,'压测','19900000001','g1','member','LOCAL_NONLOGIN',?,?)").run(user,at,at);
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'压测',?,'g1')").run(account,user);
  const videos=Array.from({length:4},()=>randomUUID());
  for(const id of videos)db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at) VALUES (?,'talk',?,'压测','published',?,?)").run(id,user,at-20*DAY,at-20*DAY);
  const add=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,shares,captured_at,match_method) VALUES (?,?,?,?,'压测',?,?,?,'publication')");
  db.transaction(()=>{for(let i=0;i<1000;i++)add.run(randomUUID(),account,videos[0],'cold-'+i,at-20*DAY,0,at-DAY);})();
  const first=at-2*DAY;add.run(randomUUID(),account,videos[0],'hit',first-DAY,9,first);add.run(randomUUID(),account,videos[0],'hit',first-DAY,11,at-DAY);
  add.run(randomUUID(),account,videos[1],'future',at-DAY,15,at+DAY);
  add.run(randomUUID(),account,videos[2],'too-late',at-20*DAY,15,at-DAY);
  add.run(randomUUID(),account,videos[3],'at-threshold',at-DAY,5,at);
  const demoVideo=randomUUID();
  db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at,demo) VALUES (?,'talk',?,'体验','published',?,?,1)").run(demoVideo,user,at-DAY,at-DAY);
  add.run(randomUUID(),account,demoVideo,'demo-video',at-DAY,99,at);
  let captureSql='';const prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>{if(sql.includes('INSERT OR IGNORE INTO benchmark_hot_entries'))captureSql=sql;return prepare(sql);}) as typeof db.prepare;
  reconcileBenchmarkVideos(db,at);
  assert.deepEqual(db.prepare('SELECT video_id,entered_at FROM benchmark_hot_entries').all(),[{video_id:videos[0],entered_at:first}]);
  const plan=db.prepare('EXPLAIN QUERY PLAN '+captureSql).all(7*DAY,at,5) as {detail:string}[];
  assert.ok(plan.some(p=>/SEARCH s USING COVERING INDEX/.test(p.detail)&&/shares>\?/.test(p.detail)),JSON.stringify(plan));
  assert.ok(plan.some(p=>p.detail.includes('SEARCH h USING COVERING INDEX')),JSON.stringify(plan));
  // A delayed earlier capture must leave existing credit untouched, while a
  // capture that becomes visible at the clock boundary still earns new credit.
  add.run(randomUUID(),account,videos[0],'older-hit',first-2*DAY,20,first-DAY);
  reconcileBenchmarkVideos(db,at+DAY);
  const entries=db.prepare('SELECT video_id,entered_at FROM benchmark_hot_entries ORDER BY entered_at');
  const expected=[{video_id:videos[0],entered_at:first},{video_id:videos[1],entered_at:at+DAY}];
  assert.deepEqual(entries.all(),expected);
  db.prepare("INSERT OR REPLACE INTO settings(key,value_json,updated_at) VALUES ('hot-ranking-v1','{\"sharesThreshold\":999}',?)").run(at);
  reconcileBenchmarkVideos(db,at+40*DAY);
  assert.deepEqual(entries.all(),expected);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
 }finally{db.close();}
});
