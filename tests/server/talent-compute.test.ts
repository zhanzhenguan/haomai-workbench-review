import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../../src/server/db';
import {getUser} from '../../src/server/auth/auth';
import {calculateVideoData,talentRanking} from '../../src/server/modules/video/video-service';
import {videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';
import {primeVideoHistory,videoWorkKey} from '../../src/server/modules/video/video-data-history';
import {beijingDay} from '../../src/server/utils/video-data-time';
import {DAY} from '../../src/server/auth/auth';
import {isTalentBoardFilm,talentBoardFilmLookup} from '../../src/server/auth/talent-board-access';

test('达人相同账号集合复用计算，人员/账号/总计的可变字段仍独立',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),users=Object.values(f.ids).map(id=>getUser(db,id)!);
  const accounts=db.prepare('SELECT * FROM accounts ORDER BY id').all() as any[];
  const data=calculateVideoData(db,users,now,true,undefined,accounts,true);
  const {dailyPlays,...summary}=data.summary;
  assert.ok(data.people.length>2);
  for(const p of data.people)for(const [key,value]of Object.entries(summary))assert.deepEqual((p as any)[key],value,key);
  const first=data.people[0],second=data.people[1];
  assert.notEqual(first.week,second.week);assert.notEqual(first.month,data.summary.month);
  assert.notEqual(first.missingAccountIds,second.missingAccountIds);
  const expected=JSON.stringify(second);first.week.plays=-99;first.missingAccountIds.push('mutated');
  assert.equal(JSON.stringify(second),expected);assert.deepEqual(data.summary.week,second.week);
 }finally{db.close();}
});

test('日历史按账号补载：未加载账号的脏记录不能变成不完整缓存，删除/回滚照旧',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),[a,b]=f.accounts.member,day=beijingDay(now);
  const first=primeVideoHistory(db,now,[a]);assert.ok(first.has(a));assert.ok(!first.has(b));
  db.prepare('UPDATE account_stats SET plays=plays+13 WHERE account_id=?').run(b);
  primeVideoHistory(db,now,[a]);assert.ok(!first.has(b));
  const loaded=primeVideoHistory(db,now,[b]),rows=db.prepare('SELECT external_id,captured_at,plays,shares,yesterday_plays,published_at FROM account_stats WHERE account_id=? AND captured_at<=? ORDER BY captured_at').all(b,now) as any[];
  for(const r of rows){const last=rows.filter(s=>s.external_id===r.external_id&&beijingDay(s.captured_at)===beijingDay(r.captured_at)).at(-1)!;
   assert.deepEqual(loaded.get(b)!.get(videoWorkKey(b,r.external_id))!.get(beijingDay(r.captured_at)),[last.captured_at,last.plays,last.shares,last.yesterday_plays,last.published_at,last.captured_at]);}
  const expected=loaded.get(b)!.get(videoWorkKey(b,rows[0].external_id))!.get(day)![1],rollback={};
  assert.throws(()=>db.transaction(()=>{db.prepare('UPDATE account_stats SET plays=999999 WHERE account_id=?').run(b);assert.equal(primeVideoHistory(db,now,[b]).get(b)!.get(videoWorkKey(b,rows[0].external_id))!.get(day)![1],999999);throw rollback;})(),e=>e===rollback);
  assert.equal(primeVideoHistory(db,now,[b]).get(b)!.get(videoWorkKey(b,rows[0].external_id))!.get(day)![1],expected);
  db.prepare('DELETE FROM account_stats WHERE account_id=?').run(b);assert.ok(!primeVideoHistory(db,now,[b]).has(b));
 }finally{db.close();}
});

test('日历史从每天最后一次读数取值，遇未来快照回查原记录，直接按账号和日期查日表',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),a=f.accounts.member[0],row=db.prepare('SELECT * FROM account_stats WHERE account_id=? LIMIT 1').get(a) as any;
  const insert=(capture:number,id:string)=>{const value={...row,id,external_id:'edge',captured_at:capture,plays:Math.round(capture%1000),shares:7,yesterday_plays:null},keys=Object.keys(value);db.prepare(`INSERT INTO account_stats(${keys}) VALUES(${keys.map(()=>'?')})`).run(...Object.values(value));};
  const day=beijingDay(now);for(const t of [day-1,day+.5,day+1,now+.5])insert(t,randomUUID());
  let plan:string[]=[];const prepare=db.prepare.bind(db);db.prepare=((sql:string)=>{if(sql.includes('FROM account_stat_days d LEFT JOIN account_stats')){const stmt=prepare(sql),all=stmt.all.bind(stmt);stmt.all=((...args:any[])=>{plan=(prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as any[]).map(r=>r.detail);return all(...args);}) as any;return stmt;}return prepare(sql);}) as typeof db.prepare;
  const actual=primeVideoHistory(db,now,[a]).get(a)!.get(videoWorkKey(a,'edge'))!;
  assert.deepEqual(actual.get(day),[day+1,Math.round((day+1)%1000),7,null,row.published_at,day+1]);
  assert.equal(actual.get(day-DAY)![0],day-1);
  assert.ok(plan.some(p=>p.includes('SEARCH d USING PRIMARY KEY (account_id=? AND day>? AND day<?)')),plan.join('\n'));
  assert.ok(!plan.some(p=>p.includes('TEMP B-TREE')),plan.join('\n'));
  assert.equal(primeVideoHistory(db,now+.5,[a]).get(a)!.get(videoWorkKey(a,'edge'))!.get(day)![0],now+.5);
  db.prepare('DELETE FROM account_stats WHERE account_id=? AND external_id=? AND captured_at=?').run(a,'edge',now+.5);
  assert.equal(primeVideoHistory(db,now+.5,[a]).get(a)!.get(videoWorkKey(a,'edge'))!.get(day)![0],day+1);
  const head=db.prepare("SELECT * FROM account_stats WHERE account_id=? AND external_id='edge' AND captured_at=?").get(a,day+1) as typeof row;
  const moved={...head,account_id:f.accounts.member[1],captured_at:day-2,plays:123,yesterday_plays:0};
  const columns=Object.keys(moved);
  db.prepare(`INSERT OR REPLACE INTO account_stats(${columns}) VALUES(${columns.map(()=>'?')})`).run(...Object.values(moved));
  const history=primeVideoHistory(db,now+.5,[a,moved.account_id]);
  assert.equal(history.get(a)!.get(videoWorkKey(a,'edge'))!.get(day)![0],day+.5);
   assert.deepEqual(history.get(moved.account_id)!.get(videoWorkKey(moved.account_id,'edge'))!.get(day-DAY),[day-2,123,7,0,row.published_at,day-2]);
 }finally{db.close();}
});

test('达人榜只计算所需行，与完整数据计算逐字节相同；展示信息只批量加载获胜作品',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),tid=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(tid,'批量展示',now,now);
  db.prepare('UPDATE accounts SET talent_id=?').run(tid);
  const users=Object.values(f.ids).map(id=>getUser(db,id)!),accounts=db.prepare('SELECT * FROM accounts ORDER BY id').all() as any[];
  const complete=calculateVideoData(db,users,now,true,undefined,accounts,true).talents;
  const light=calculateVideoData(db,users,now,true,undefined,accounts,true,true).talents;
  assert.equal(JSON.stringify(light),JSON.stringify(complete));
  let metadataQueries=0;const prepare=db.prepare.bind(db);db.prepare=((sql:string)=>{if(sql.includes('WITH chosen(account_id,external_id,captured_at)'))metadataQueries++;return prepare(sql);}) as typeof db.prepare;
  assert.equal(talentRanking(db,0,now).talents[0].best!.film,complete![0].best!.film);assert.equal(metadataQueries,1);
  // An unlinked winning film still resolves the product from its owner's group.
  db.prepare('UPDATE account_stats SET video_id=NULL WHERE account_id=?').run(f.accounts.lead[0]);
  assert.equal(JSON.stringify(calculateVideoData(db,users,now,true,undefined,accounts,true,true).talents),JSON.stringify(calculateVideoData(db,users,now,true,undefined,accounts,true).talents));
  const best=calculateVideoData(db,users,now,true,undefined,accounts,true).talents![0].best!;
  db.prepare('UPDATE videos SET cover_path=NULL WHERE id IN (SELECT video_id FROM account_stats WHERE account_id=? AND external_id=?)').run(best.accountId,best.externalId);
  db.prepare('INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES (?,?,?,1,?)').run(best.accountId,best.externalId,'',now);
  assert.equal(JSON.stringify(calculateVideoData(db,users,now,true,undefined,accounts,true,true).talents),JSON.stringify(calculateVideoData(db,users,now,true,undefined,accounts,true).talents));
 }finally{db.close();}
});

test('作品首日播放批量回查，未来快照/空作品号/Unicode键的达人结果仍和完整算法相同',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),a=f.accounts.member[0],row=db.prepare('SELECT * FROM account_stats WHERE account_id=? LIMIT 1').get(a) as any;
  for(const [external,capture]of [['',now],['只在未来',now+DAY],['😀空\0键',now-1]] as const){const value={...row,id:randomUUID(),external_id:external,captured_at:capture},keys=Object.keys(value);db.prepare(`INSERT INTO account_stats(${keys}) VALUES(${keys.map(()=>'?')})`).run(...Object.values(value));}
  const users=Object.values(f.ids).map(id=>getUser(db,id)!),accounts=db.prepare('SELECT * FROM accounts ORDER BY id').all() as any[];
  let batches=0,perWork=0;const plans:string[]=[];const prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>{if(sql.includes('WITH candidates(account_id,external_id,day)'))batches++;if(sql.startsWith('SELECT yesterday_plays FROM account_stats WHERE account_id=?'))perWork++;
   const stmt=prepare(sql);if(sql.includes('FROM account_stat_read_heads h LEFT JOIN account_stats')){const all=stmt.all.bind(stmt);stmt.all=((...args:any[])=>{plans.push(...(prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as any[]).map(r=>r.detail));return all(...args);}) as any;}return stmt;
  }) as typeof db.prepare;
  const light=calculateVideoData(db,users,now,true,undefined,accounts,true,true);
  assert.ok(batches>0&&batches<accounts.length);assert.equal(perWork,0);
  assert.ok(plans.some(p=>p.includes('SEARCH h USING PRIMARY KEY (account_id=?)')),plans.join('\n'));
  assert.ok(plans.some(p=>p.includes('SEARCH s USING INTEGER PRIMARY KEY (rowid=?)')),plans.join('\n'));
  assert.ok(!plans.some(p=>p.includes('TEMP B-TREE')),plans.join('\n'));
  assert.equal(JSON.stringify(light.talents),JSON.stringify(calculateVideoData(db,users,now,true,undefined,accounts,true).talents));
 }finally{db.close();}
});

test('达人逐片授权的批量结果等同旧函数；演示/过期/合并号/删除/变更立即生效',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),tid=randomUUID(),aid=f.accounts.member[0],alias=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(tid,'批量授权',now,now);
  db.prepare('UPDATE accounts SET talent_id=?').run(tid);
  db.prepare('INSERT INTO account_merges(old_id,new_id,merged_at) VALUES (?,?,?)').run(alias,aid,now);
  const works=(db.prepare('SELECT DISTINCT account_id accountId,external_id externalId FROM account_stats').all() as {accountId:string;externalId:string}[]);
  works.push(...works.filter(w=>w.accountId===aid).map(w=>({...w,accountId:alias})),{accountId:randomUUID(),externalId:'不存在'});
  const check=()=>{for(const demo of [0,1]){const lookup=talentBoardFilmLookup(db,{demo},now,works);for(const w of works)assert.equal(lookup(w.accountId,w.externalId),isTalentBoardFilm(db,{demo},now,w.accountId,w.externalId));}};
  check();db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=?').run(now-31*DAY,aid);check();
  db.prepare('UPDATE accounts SET demo=1 WHERE id=?').run(aid);check();
  db.prepare('UPDATE library_talents SET deleted_at=? WHERE id=?').run(now,tid);check();
 }finally{db.close();}
});

test('没有作品的号：成功读取是已知零，没有读数仍是未知',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),owner=getUser(db,f.ids.member)!,id=randomUUID();
  db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,?,?,?)').run(id,'空号',owner.id,owner.group_id);
  const account=db.prepare('SELECT * FROM accounts WHERE id=?').get(id) as any;
  const read=()=>calculateVideoData(db,[owner],now,true,undefined,[account]);
  assert.equal(read().summary.yesterdayPlays,null);
  db.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,works,source) VALUES (?,?,?,'ok',0,'morning')").run(randomUUID(),id,now);
  assert.equal(read().summary.yesterdayPlays,0);assert.equal(read().summary.previousPlays,null);
 }finally{db.close();}
});
