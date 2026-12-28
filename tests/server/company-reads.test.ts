import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../src/server/db';
import {getUser,DAY} from '../../src/server/auth/auth';
import {talentRanking,getVideoData} from '../../src/server/modules/video/video-service';
import {videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';
import {latestAccountStats} from '../../src/server/modules/account/account-stats-cache';
import {latestStatsFrom} from '../../src/server/utils/latest-stats';

function fixture(file=':memory:'){
 const db=openDatabase(file),f=videoFixture(db,'',now),tid=randomUUID();
 db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(tid,'缓存达人',now,now);
 db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(tid,f.accounts.member[0]);
 db.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES('video-rise-v1',?,?)").run('{"plays":50,"times":1.5}',now);
 const read=(at=now)=>talentRanking(db,0,at,key=>key),detail=(actor='member',at=now)=>getVideoData(db,getUser(db,f.ids[actor])!,at,{talentId:tid});
 return {db,f,tid,read,detail};
}

test('账号和成员级联删除不会让两种缓存的脏账号表重复插入失败',()=>{
 for(const parent of ['accounts','users'] as const){
  const {db,f,read}=fixture();try{
   const aid=f.accounts.member[0];read();latestAccountStats(db,now,[aid]);
   db.prepare('UPDATE account_stats SET plays=plays+1 WHERE account_id=?').run(aid);
   db.prepare(`DELETE FROM ${parent} WHERE id=?`).run(parent==='accounts'?aid:f.ids.member);
   assert.deepEqual(latestAccountStats(db,now,[aid]),[]);
   assert.equal(JSON.stringify(read()),JSON.stringify(db.transaction(()=>read())()));
   assert.deepEqual(db.pragma('foreign_key_check'),[]);
  }finally{db.close();}
 }
});
test('所有身份共享公司榜和同达人下钻计算，鉴权裁剪不能污染下一位同事',()=>{
 const {db,f,read,detail}=fixture();try{
  let scans=0;const prepare=db.prepare.bind(db);db.prepare=((sql:string)=>{if(sql.includes('SELECT account_id,captured_at,result,works,fans,source FROM account_reads'))scans++;return prepare(sql);}) as typeof db.prepare;
  const first=JSON.stringify(read());for(const actor of ['member','lead','leader','admin','other']){assert.equal(JSON.stringify(read()),first,actor);}
  assert.equal(scans,2,'one calculation per talent/unassigned cohort, shared by all actors');
  const base=JSON.stringify(detail());for(const actor of ['lead','leader','admin','other']){detail(actor);}
  assert.equal(JSON.stringify(detail()),base);assert.equal(scans,3,'one shared drill-down calculation');
  // Session/heartbeat bookkeeping must not evict company metrics.
  db.prepare('UPDATE users SET updated_at=updated_at+1 WHERE id=?').run(f.ids.member);read();assert.equal(scans,3);
 }finally{db.close();}
});
test('达人分区重算基准：一个账号写入不重算别的达人，完整事务旁路结果逐字节一致',()=>{
 const {db,f,read}=fixture();try{
  let calculations=0;const prepare=db.prepare.bind(db);db.prepare=((sql:string)=>{if(sql.includes('SELECT account_id,captured_at,result,works,fans,source FROM account_reads'))calculations++;return prepare(sql);}) as typeof db.prepare;
  read();assert.equal(calculations,2);
  const start=performance.now();for(let i=0;i<10;i++){db.prepare('UPDATE account_stats SET plays=plays+1 WHERE account_id=?').run(f.accounts.member[0]);read();}
  assert.equal(calculations,12,'only the affected talent recalculates after each write');
  console.log(JSON.stringify({benchmark:'talent-partitions',writes:10,ms:performance.now()-start,cohortCalculations:calculations-2,fullCohortCalculations:20}));
  const value=JSON.stringify(read());assert.equal(JSON.stringify(db.transaction(()=>read())()),value);
 }finally{db.close();}
});
test('四组 40 个达人分区不会互相淘汰，改单号只重算所属达人',()=>{
 const {db,f,read}=fixture();try{
  const addTalent=db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES (?,?,?,?)');
  const addAccount=db.prepare('INSERT INTO accounts(id,name,user_id,group_id,talent_id) VALUES (?,?,?,?,?)');
  for(let i=1;i<40;i++){
   const talent=randomUUID();addTalent.run(talent,'排行测试'+i,now,now);
   addAccount.run(randomUUID(),'区'+i,f.ids.member,'g1',talent);
  }
  const prepare=db.prepare.bind(db);let scans=0;
  db.prepare=((sql:string)=>{if(sql.includes('SELECT account_id,captured_at,result,works,fans,source FROM account_reads'))scans++;return prepare(sql);}) as typeof db.prepare;
  assert.equal(read().talents.length,40);assert.equal(scans,41);
  const account=f.accounts.member[0];db.prepare('UPDATE account_stats SET plays=plays+1 WHERE account_id=?').run(account);
  const changed=JSON.stringify(read());assert.equal(scans,42);
  assert.equal(JSON.stringify(db.transaction(()=>read())()),changed);
 }finally{db.close();}
});
test('组数据只补载相关账号，其他组写入不重算，组内写入立即读到',()=>{
 const {db,f}=fixture();try{
  const actor=getUser(db,f.ids.leader)!;
  const read=()=>getVideoData(db,actor,now,{scope:'group'});
  const prepare=db.prepare.bind(db);
  const reloaded:string[]=[];
  db.prepare=((sql:string)=>{
   const stmt=prepare(sql);
   if(sql.includes('END work_flags')){
    const all=stmt.all.bind(stmt);
    stmt.all=((...args:[window:{displaySince:number},clock:number,accountId:string,asOf?:number])=>{
     reloaded.push(args[2]);return all(...args);
    }) as typeof stmt.all;
   }
   return stmt;
  }) as typeof db.prepare;
  const first=read();
  assert.ok(reloaded.length>1);
  reloaded.length=0;
  db.prepare('UPDATE account_stats SET plays=plays+11 WHERE account_id=?').run(f.accounts.other[0]);
  assert.deepEqual(read(),first);
  assert.deepEqual(reloaded,[]);
  const accountId=f.accounts.member[0];
  db.prepare('UPDATE account_stats SET plays=plays+13 WHERE account_id=?').run(accountId);
  const next=read(),before=first.films.find(row=>row.accountId===accountId)!;
  assert.equal(next.films.find(row=>row.id===before.id)?.plays,before.plays+13);
  assert.deepEqual(reloaded,[accountId]);
  assert.deepEqual(next,db.transaction(read)());
 }finally{db.close();}
});
test('最新读数索引与旧查询一致，覆盖未来读数、替换移号、删除和事务回滚',()=>{
 const {db,f}=fixture();try{
  const added=randomUUID(),before=f.accounts.member[0],after=f.accounts.other[0];
  const row=db.prepare('SELECT * FROM account_stats WHERE account_id=? ORDER BY captured_at DESC LIMIT 1').get(before) as Record<string,unknown>;
  const write=(value:Record<string,unknown>,replace=false)=>{
   const columns=Object.keys(value);
   db.prepare(`INSERT ${replace?'OR REPLACE ':''}INTO account_stats(${columns.join(',')})
     VALUES(${columns.map(()=>'?').join(',')})`).run(...Object.values(value));
  };
  const seek=db.prepare('SELECT s.id '+latestStatsFrom()+' ORDER BY s.account_id,s.external_id').pluck();
  const legacy=db.prepare(`SELECT id FROM account_stats s WHERE captured_at<=? AND NOT EXISTS(
   SELECT 1 FROM account_stats n WHERE n.account_id=s.account_id AND n.external_id=s.external_id
    AND n.captured_at>s.captured_at AND n.captured_at<=?) ORDER BY s.account_id,s.external_id`).pluck();
  const check=(at=now)=>assert.deepEqual(seek.all(at),legacy.all(at,at));
  write({...row,id:added,captured_at:now+1});
  check();check(now+1);
  assert.throws(db.transaction(()=>{
   write({...row,id:added,account_id:after,external_id:'移号',captured_at:now},true);
   check();
   throw new Error('rollback');
  }),/rollback/);
  check(now+1);
  write({...row,id:added,account_id:after,external_id:'移号',captured_at:now},true);
  check();
  db.prepare('DELETE FROM account_stats WHERE id=?').run(added);
  check();
 }finally{db.close();}
});
for(const [label,mutate] of [
 ['读数写入',(x:ReturnType<typeof fixture>)=>x.db.prepare('UPDATE account_stats SET plays=plays+31,yesterday_plays=9000 WHERE account_id=?').run(x.f.accounts.member[0])],
 ['读数删除',(x:ReturnType<typeof fixture>)=>x.db.prepare('DELETE FROM account_stats WHERE account_id=?').run(x.f.accounts.member[0])],
 ['读数日志',(x:ReturnType<typeof fixture>)=>x.db.prepare("UPDATE account_reads SET result='failed' WHERE account_id=?").run(x.f.accounts.member[0])],
 ['号绑定',(x:ReturnType<typeof fixture>)=>x.db.prepare('UPDATE accounts SET talent_id=NULL WHERE id=?').run(x.f.accounts.member[0])],
 ['达人改名',(x:ReturnType<typeof fixture>)=>x.db.prepare("UPDATE library_talents SET name='新达人名' WHERE id=?").run(x.tid)],
 ['达人删除',(x:ReturnType<typeof fixture>)=>x.db.prepare('UPDATE library_talents SET deleted_at=? WHERE id=?').run(now,x.tid)],
 ['衣服头像',(x:ReturnType<typeof fixture>)=>{const oid=randomUUID();x.db.prepare("INSERT INTO library_outfits(id,talent_id,name,thumb_key,created_at) VALUES(?,?,'新衣服','新头像',?)").run(oid,x.tid,now);x.db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(oid,x.tid);}],
 ['设置',(x:ReturnType<typeof fixture>)=>x.db.prepare("UPDATE settings SET value_json=? WHERE key='video-rise-v1'").run('{"plays":100000,"times":20}')],
 ['片子文案',(x:ReturnType<typeof fixture>)=>x.db.prepare("UPDATE videos SET product='新产品',copy='新产品文案' WHERE account_id=?").run(x.f.accounts.member[0])],
 ['账号归属',(x:ReturnType<typeof fixture>)=>x.db.prepare("UPDATE accounts SET name='新账号名' WHERE id=?").run(x.f.accounts.member[0])],
] as const)test('失效依据：'+label+'，下一次读立即更新',()=>{
 const x=fixture();try{const before=JSON.stringify(x.read());x.detail();mutate(x);assert.notEqual(JSON.stringify(x.read()),before);const cached=JSON.stringify(x.read());assert.equal(JSON.stringify(x.read()),cached);}finally{x.db.close();}
});
test('失效依据：成员小组权限、共用账号关系，下次读重新裁剪',()=>{
 const {db,f}=fixture();try{
  const read=()=>getVideoData(db,getUser(db,f.ids.lead)!,now,{scope:'team'}),before=JSON.stringify(read());
  db.prepare('UPDATE users SET team_lead_id=NULL WHERE id=?').run(f.ids.member);assert.ok(read().films.every(film=>film.ownerId!==f.ids.member));
  db.prepare('UPDATE users SET team_lead_id=? WHERE id=?').run(f.ids.lead,f.ids.member);assert.equal(JSON.stringify(read()),before);
  db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(f.accounts.other[0],f.ids.lead,now);assert.ok(read().accounts.some(a=>a.id===f.accounts.other[0]));
  db.prepare('DELETE FROM account_users WHERE account_id=?').run(f.accounts.other[0]);assert.equal(JSON.stringify(read()),before);
 }finally{db.close();}
});
test('失效依据：跨天、30天恰好边界、未来快照生效、时钟回退',()=>{
 const x=fixture();try{
  const aid=x.f.accounts.member[0],sample=x.db.prepare('SELECT * FROM account_stats WHERE account_id=? ORDER BY captured_at DESC LIMIT 1').get(aid) as Record<string,any>;
  x.db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=?').run(now-30*DAY,aid);
  const before=x.read();assert.ok(before.talents[0].total30>0);assert.equal(x.read(now+.25).talents[0].total30,0);assert.equal(JSON.stringify(x.read()),JSON.stringify(before));
  x.db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=?').run(now-2*DAY,aid);
  const future={...sample,id:randomUUID(),captured_at:now+1000,plays:999999,yesterday_plays:99999},keys=Object.keys(future);x.db.prepare(`INSERT INTO account_stats(${keys}) VALUES(${keys.map(()=>'?')})`).run(...Object.values(future));
  const old=x.read();assert.equal(x.read(now+999).talents[0].total30,old.talents[0].total30);assert.notEqual(x.read(now+1000).talents[0].total30,old.talents[0].total30);
  assert.equal(x.read(now+DAY).talents[0].readCount,0);
 }finally{x.db.close();}
});
test('失效依据：未来读数日志和精选评论到时生效',()=>{
 const x=fixture();try{
  const aid=x.f.accounts.missing[0];x.db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(x.tid,aid);
  const row=x.db.prepare('SELECT * FROM account_reads WHERE account_id=? LIMIT 1').get(aid) as Record<string,any>;
  const future={...row,id:randomUUID(),captured_at:now+1000,result:'ok'},keys=Object.keys(future);x.db.prepare(`INSERT INTO account_reads(${keys}) VALUES(${keys.map(()=>'?')})`).run(...Object.values(future));
  const old=x.read().talents[0].readCount;assert.equal(x.read(now+999).talents[0].readCount,old);assert.equal(x.read(now+1000).talents[0].readCount,old+1);
  const film=x.detail().films[0];
  x.db.prepare('INSERT INTO account_work_flags(account_id,external_id,captured_at,raw_flags_json) VALUES(?,?,?,?)').run(film.accountId,film.externalId,now+2000,'{"flag":4}');
  assert.notEqual(x.detail('member',now+1999).films.find(f=>f.id===film.id)!.commentSelectionOpen,true);
  assert.equal(x.detail('member',now+2000).films.find(f=>f.id===film.id)!.commentSelectionOpen,true);
 }finally{x.db.close();}
});
test('数据页按账号和作品定位最新精选标记，保留未上报、关闭和到时开启三种返回',()=>{
 const x=fixture();try{
  const actor=getUser(x.db,x.f.ids.member)!,input={scope:'me'} as const;
  const [first,second]=getVideoData(x.db,actor,now,input).films;
  const insert=x.db.prepare('INSERT INTO account_work_flags(account_id,external_id,captured_at,raw_flags_json) VALUES(?,?,?,?)');
  insert.run(first.accountId,first.externalId,now-1,'{"flag":2144}');
  insert.run(first.accountId,first.externalId,now+1,'{"flag":"2148"}');
  insert.run(x.f.accounts.other[0],first.externalId,now,'{"flag":2148}');
  const prepare=x.db.prepare.bind(x.db);let plan:string[]=[];
  x.db.prepare=((sql:string)=>{
   if(sql.includes('END work_flags')){
    const flagSql='SELECT raw_flags_json FROM account_work_flags WHERE account_id=? AND external_id=? AND captured_at<=? ORDER BY captured_at DESC LIMIT 1';
    plan=(prepare('EXPLAIN QUERY PLAN '+flagSql).all(first.accountId,first.externalId,now) as {detail:string}[]).map(r=>r.detail);
   }
   return prepare(sql);
  }) as typeof x.db.prepare;
  const films=getVideoData(x.db,actor,now,input).films;
  assert.equal(films.find(f=>f.id===first.id)?.commentSelectionOpen,false);
  assert.ok(!Object.hasOwn(films.find(f=>f.id===second.id)!,'commentSelectionOpen'));
  assert.equal(getVideoData(x.db,actor,now+1,input).films.find(f=>f.id===first.id)?.commentSelectionOpen,true);
  assert.ok(plan.some(p=>p.includes('account_id=? AND external_id=? AND captured_at<?')),plan.join('\n'));
 }finally{x.db.close();}
});
test('失效依据：未来发布时间到时进入窗口，衣服换图、解绑、删除分别更新',()=>{
 const x=fixture();try{
  const aid=x.f.accounts.member[0];x.db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=?').run(now+1000,aid);
  assert.equal(x.read().talents[0].total30,0);assert.ok(x.read(now+1000).talents[0].total30>0);
  const oid=randomUUID();x.db.prepare("INSERT INTO library_outfits(id,talent_id,name,avatar_key,created_at) VALUES(?,?,'衣服','头像一',?)").run(oid,x.tid,now);x.db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(oid,x.tid);
  assert.equal(x.read().talents[0].avatarUrl,'头像一');
  x.db.prepare("UPDATE library_outfits SET avatar_key='头像二' WHERE id=?").run(oid);assert.equal(x.read().talents[0].avatarUrl,'头像二');
  x.db.prepare('UPDATE library_outfits SET deleted_at=? WHERE id=?').run(now,oid);assert.equal(x.read().talents[0].avatarUrl,null);
 }finally{x.db.close();}
});
test('失效依据：其他SQLite连接的提交；事务回滚不把未提交结果留在缓存',()=>{
 const dir=mkdtempSync(join(tmpdir(),'company-cache-')),x=fixture(join(dir,'db.sqlite')),other=openDatabase(join(dir,'db.sqlite'));try{
  const before=JSON.stringify(x.read());other.prepare("UPDATE library_talents SET name='外部提交' WHERE id=?").run(x.tid);assert.equal(x.read().talents[0].name,'外部提交');
  const committed=JSON.stringify(x.read());assert.notEqual(committed,before);
  assert.throws(()=>x.db.transaction(()=>{x.db.prepare("UPDATE library_talents SET name='回滚' WHERE id=?").run(x.tid);assert.equal(x.read().talents[0].name,'回滚');throw Error('rollback');})());assert.equal(JSON.stringify(x.read()),committed);
 }finally{other.close();x.db.close();rmSync(dir,{recursive:true,force:true});}
});
test('失效依据：源文件改名元数据，缓存下钻下一次拿到新标题',()=>{
 const x=fixture();try{
  const film=x.detail().films.find(f=>f.videoId)!;
  x.db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at) VALUES(?,?,?,?,?,'fixture','folder',?,?)").run(randomUUID(),film.videoId,x.f.ids.member,randomUUID(),'原艺名-产品-文案.mp4','{"talent":"原艺名"}',now);
  assert.ok(x.detail().films.find(f=>f.id===film.id)!.title.startsWith('原艺名-'));
  x.db.prepare('UPDATE source_files SET source_json=? WHERE video_id=?').run('{"talent":"新艺名"}',film.videoId);
  assert.ok(x.detail().films.find(f=>f.id===film.id)!.title.startsWith('新艺名-'));
 }finally{x.db.close();}
});
test('失效依据：新增/更换统计封面，缓存下钻下一次拿到新URL',()=>{
 const x=fixture();try{
  const film=x.detail().films[0];x.db.prepare('UPDATE videos SET cover_path=NULL WHERE id=?').run(film.videoId);
  assert.equal(x.detail().films.find(f=>f.id===film.id)!.coverUrl,null);
  x.db.prepare('INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES(?,?,?,?,?)').run(film.accountId,film.externalId,'first.jpg',1,now);
  assert.ok(x.detail().films.find(f=>f.id===film.id)!.coverUrl!.endsWith('first.jpg'));
  x.db.prepare("UPDATE stats_covers SET filename='next.jpg' WHERE account_id=? AND external_id=?").run(film.accountId,film.externalId);
  assert.ok(x.detail().films.find(f=>f.id===film.id)!.coverUrl!.endsWith('next.jpg'));
 }finally{x.db.close();}
});
test('失效依据：产品别名，缓存下钻下一次重新解析未匹配片子的产品',()=>{
 const x=fixture();try{
  const film=x.detail().films.find(f=>!f.videoId)!;assert.equal(film.product,'叶黄素');
  x.db.prepare('INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at) VALUES(?,?,?,?,?)').run('g1','诺特兰德叶黄素','别名指定产品',x.f.ids.admin,now);
  assert.equal(x.detail().films.find(f=>f.id===film.id)!.product,'别名指定产品');
 }finally{x.db.close();}
});
test('失效依据：组名变化，缓存下钻下一次更新片子与汇总的组名',()=>{
 const x=fixture();try{
  x.detail();x.db.prepare("UPDATE groups SET name='新组名' WHERE id='g1'").run();
  const detail=x.detail();assert.equal(detail.groups.find(g=>g.id==='g1')!.name,'新组名');assert.ok(detail.films.every(f=>f.groupName==='新组名'));
 }finally{x.db.close();}
});
