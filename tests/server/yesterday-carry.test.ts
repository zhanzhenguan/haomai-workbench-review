import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {migrations,openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,COOKIE,DAY,getUser} from '../../src/server/auth/auth';
import {beijingDay} from '../../src/server/utils/video-data-time';
import {getVideoData,talentRanking} from '../../src/server/modules/video/video-service';
import {getManage} from '../../src/server/modules/library/library-manage';
import {latestAccountStats} from '../../src/server/modules/account/account-stats-cache';
import {adMatches,adDate} from '../../src/server/modules/ads/ads-ad-data';
import {yesterdayCarryMigration} from '../../src/server/migrations/yesterday-carry-migration';
import {earlierStatsSql,laterYesterdaySql,fillLaterYesterdaySql} from '../../src/server/modules/account/account-stats-carry';

const HOUR=3600000,day=beijingDay(Date.now())-DAY,now=day+23*HOUR;
const external='export/abcdefghijklmnopqrstuvwxyz';
const extras={follows:12,sharesChat:34,sharesSns:56,fullPlayRate:.8,avgPlayTimeSec:23,fastFlipRate:.1};
const product={id:'carry-product',title:'同日测试产品'};
async function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'yesterday-carry-')),file=join(dir,'test.sqlite'),db=openDatabase(file);
  const member=randomUUID(),admin=randomUUID(),account=randomUUID(),other=randomUUID(),talent=randomUUID();
  for(const [id,role,phone] of [[member,'member','13800000991'],[admin,'admin','13800000992']])
    db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,'g1','',0,?,?)").run(id,role,phone,role,now,now);
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talent,'昨日沿用测试达人',now,now);
  for(const id of [account,other])db.prepare("INSERT INTO accounts(id,name,user_id,group_id,talent_id) VALUES (?,?,?,'g1',?)").run(id,id,member,talent);
  const config=readConfig({DATA_DIR:dir,COOKIE_SECURE:'false',SESSION_SECRET:randomUUID()+randomUUID()});
  const app=await buildApp({db,config,now:()=>now,staticFiles:false});
  const device=randomUUID(),headers={authorization:'Bearer '+createSession(db,config,member,'token',now,device).token,'x-device-id':device};
  const web={cookie:COOKIE+'='+createSession(db,config,admin,'web',now).token};
  const item=(changes:Record<string,unknown>={})=>({externalId:external,description:'同日读数',duration:30,publishedAt:day-20*DAY,plays:100000,likes:1,shares:2,comments:3,product,...changes});
  const post=(at:number,changes:Record<string,unknown>={},aid=account)=>app.inject({method:'POST',url:'/api/ingest/account-stats',headers,payload:{accountId:aid,capturedAt:at,items:[item(changes)]}});
  const read=(at:number,aid=account)=>db.prepare("INSERT OR IGNORE INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES (?,?,?,?,'ok',1,'manual')").run(randomUUID(),aid,member,at);
  const raw=(at:number,yesterday:number|null,plays=100000,work=external,aid=account)=>{
    db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,extra_json,yesterday_plays) VALUES(?,?,?,'同日读数',30,?,?,1,2,3,?,'unmatched',?,?)")
      .run(randomUUID(),aid,work,day-20*DAY,plays,at,JSON.stringify({product}),yesterday);
    read(at,aid);
  };
  const rows=()=>db.prepare('SELECT captured_at,yesterday_plays,extra_json FROM account_stats WHERE account_id=? AND external_id=? ORDER BY captured_at').all(account,external) as {captured_at:number;yesterday_plays:number|null;extra_json:string}[];
  const snapshot=()=>({data:getVideoData(db,getUser(db,admin)!,now,{scope:'all'}),ranking:talentRanking(db,0,now),manage:getManage(db,getUser(db,admin)!,now,{period:'day'})});
  return {db,dir,file,app,member,admin,account,other,talent,web,item,post,read,raw,rows,snapshot,async close(){await app.close();db.close();rmSync(dir,{recursive:true,force:true});}};
}

test('早读 69292 后发片缺昨日：真实收数接口及数据页、达人榜、管理页、公司缓存立即一致',async()=>{
  const f=await fixture();try{
    f.raw(day-DAY+9*HOUR,111,90000);
    f.read(day+9*HOUR);
    assert.equal((await f.post(day+9*HOUR,{yesterdayPlays:69292,...extras})).statusCode,200);
    assert.equal(f.snapshot().data.summary.yesterdayPlays,69292); // warm all caches
    assert.equal(latestAccountStats(f.db,now,[f.account])[0].yesterday_plays,69292);
    const response=await f.post(day+18*HOUR,{plays:120000});
    assert.equal(response.statusCode,200);assert.equal(response.json().accepted,1);
    const data=await f.app.inject({url:'/api/video-data?scope=all',headers:f.web});
    const ranking=await f.app.inject({url:'/api/video-data/talents',headers:f.web});
    const manage=await f.app.inject({url:'/api/manage',headers:f.web});
    for(const r of [data,ranking,manage])assert.equal(r.statusCode,200);
    assert.equal(data.json().summary.yesterdayPlays,69292);
    assert.equal(data.json().films[0].yesterdayPlays,69292);
    assert.equal(ranking.json().talents.find((t:any)=>t.id===f.talent).yesterdayPlays,69292);
    assert.equal(manage.json().total.plays,69292);
    const details=await f.app.inject({url:'/api/manage/accounts/'+f.account,headers:f.web});
    assert.equal(details.statusCode,200);assert.equal(details.json().films[0].periodPlays,69292);
    assert.equal(latestAccountStats(f.db,now,[f.account])[0].yesterday_plays,69292);
    assert.equal(adMatches(f.db,['abcdefghijklmnopqrstuvwxyz'],now).get('abcdefghijklmnopqrstuvwxyz')?.yesterday_plays,69292);
    assert.equal((f.db.prepare('SELECT source FROM account_reads WHERE account_id=? AND captured_at=?').get(f.account,day+18*HOUR) as any).source,'publish');
    assert.equal((await f.post(day+18*HOUR,{plays:120000})).json().duplicates,1);
    assert.equal((await f.post(day+18*HOUR,{plays:120001})).statusCode,409);
    assert.equal((await f.post(day+18*HOUR,{plays:120000,yesterdayPlays:1})).statusCode,409);
  }finally{await f.close();}
});

test('乱序到达：后面的空快照先到，带值早读补到后触发热缓存刷新，原空快照重发仍去重',async()=>{
  const f=await fixture();try{
    f.raw(day-DAY+9*HOUR,111,90000);
    assert.equal((await f.post(day+18*HOUR,{plays:120000})).statusCode,200);
    assert.equal(f.snapshot().data.summary.yesterdayPlays,30000);
    assert.equal(latestAccountStats(f.db,now,[f.account])[0].yesterday_plays,null);
    assert.equal((await f.post(day+9*HOUR,{yesterdayPlays:69292,...extras})).statusCode,200);
    assert.deepEqual(f.rows().slice(1).map(r=>r.yesterday_plays),[69292,69292]);
    const next=f.snapshot();assert.equal(next.data.summary.yesterdayPlays,69292);
    assert.equal(next.ranking.talents[0].yesterdayPlays,69292);assert.equal(next.manage.total.plays,69292);
    assert.equal(latestAccountStats(f.db,now,[f.account])[0].yesterday_plays,69292);
    assert.equal((await f.post(day+18*HOUR,{plays:120000})).json().duplicates,1);
    assert.equal(JSON.parse(f.rows().at(-1)!.extra_json).follows,undefined,'旧快照扩展字段不回补');
  }finally{await f.close();}
});

test('宿主原格式：晚到明报写入后，同进程与另一数据库连接的热缓存都采用最后明报',async()=>{
  const f=await fixture(),reader=openDatabase(f.file);
  try{
    const latest=()=>{
      const actor=getUser(reader,f.admin)!;
      return [getVideoData(reader,actor,now,{scope:'all'}).summary.yesterdayPlays,
        talentRanking(reader,0,now).talents[0].yesterdayPlays,getManage(reader,actor,now,{period:'day'}).total.plays];
    };
    f.read(day+8*HOUR);assert.equal((await f.post(day+8*HOUR,{yesterdayPlays:100})).statusCode,200);
    assert.equal((await f.post(day+10*HOUR)).statusCode,200);
    assert.deepEqual(latest(),[100,100,100]);
    assert.equal(f.snapshot().data.summary.yesterdayPlays,100);
    f.read(day+9*HOUR);assert.equal((await f.post(day+9*HOUR,{yesterdayPlays:160})).statusCode,200);
    assert.deepEqual(latest(),[160,160,160]);
    assert.equal(f.snapshot().data.summary.yesterdayPlays,160);
    assert.deepEqual(reader.prepare('SELECT yesterday_plays,yesterday_plays_origin FROM account_stats ORDER BY captured_at').all(),[
      {yesterday_plays:100,yesterday_plays_origin:'explicit'},{yesterday_plays:160,yesterday_plays_origin:'explicit'},
      {yesterday_plays:160,yesterday_plays_origin:'carried'},
    ]);
    assert.equal((await f.post(day+10*HOUR)).json().duplicates,1);
  }finally{reader.close();await f.close();}
});

test('迁移 68：三万五千条老快照保持原值，事务失败回滚，重新打开只应用一次',t=>{
  const root=mkdtempSync(join(tmpdir(),'number-migration-')),file=join(root,'upgrade.sqlite');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const migrationIndex=migrations.findIndex(migration=>migration.version===68);
  assert.notEqual(migrationIndex,-1);
  const pending=migrations.splice(migrationIndex),migration=pending[0];
  let old:ReturnType<typeof openDatabase>;
  try{old=openDatabase(file);}finally{migrations.push(...pending);}
  try{
    old.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES('owner','组员','13800000993','member','g1','',?,?)").run(day,day);
    old.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES('account','旧号','owner','g1')").run();
    old.prepare(`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<35000)
      INSERT INTO account_stats(id,account_id,external_id,description,published_at,captured_at,match_method,plays,yesterday_plays)
      SELECT 'stat-'||n,'account','work-'||n,'旧作品',?,?+n,'unmatched',n,n%19 FROM series`).run(day-DAY,day);
    assert.throws(old.transaction(()=>{old.exec(migration.sql);throw Error('模拟迁移失败');}),/模拟迁移失败/);
    assert.equal(old.prepare("SELECT COUNT(*) FROM pragma_table_info('account_stats') WHERE name='yesterday_plays_origin'").pluck().get(),0);
  }finally{old.close();}
  const start=performance.now();
  for(let attempt=0;attempt<2;attempt++){
    const db=openDatabase(file);
    try{
      assert.equal(db.prepare('SELECT COUNT(*) FROM schema_migrations WHERE version=68').pluck().get(),1);
      assert.deepEqual(db.prepare('SELECT COUNT(*) n,SUM(yesterday_plays) amount FROM account_stats WHERE yesterday_plays_origin=\'legacy\'').get(),
        {n:35000,amount:Array.from({length:35000},(_,i)=>(i+1)%19).reduce((a,b)=>a+b,0)});
      assert.deepEqual(db.pragma('foreign_key_check'),[]);
    }finally{db.close();}
  }
  t.diagnostic('迁移与重开共 '+Math.round(performance.now()-start)+' 毫秒');
});

test('按采集时间先找最近更早、没有才找最近更晚；0 有效，账号和作品隔离',async()=>{
  const f=await fixture();try{
    await f.post(day+8*HOUR,{yesterdayPlays:10});
    await f.post(day+16*HOUR,{yesterdayPlays:20});
    await f.post(day+15*HOUR);
    await f.post(day+17*HOUR);
    await f.post(day+6*HOUR);
    assert.deepEqual(f.rows().map(r=>r.yesterday_plays),[10,10,10,20,20]);
    await f.post(day+18*HOUR,{yesterdayPlays:0});await f.post(day+19*HOUR);
    assert.equal(f.rows().at(-1)!.yesterday_plays,0);
    await f.post(day+19*HOUR,{externalId:'other-work'});
    await f.post(day+19*HOUR,{},f.other);
    assert.equal((f.db.prepare('SELECT yesterday_plays FROM account_stats WHERE external_id=?').get('other-work') as any).yesterday_plays,null);
    assert.equal((f.db.prepare('SELECT yesterday_plays FROM account_stats WHERE account_id=?').get(f.other) as any).yesterday_plays,null);
  }finally{await f.close();}
});

test('北京零点两侧不沿用，整日无昨日播放时保留原差值回退',async()=>{
  const f=await fixture();try{
    await f.post(day-1,{plays:90000,yesterdayPlays:69292,...extras});
    await f.post(day,{plays:120000});
    assert.equal(f.rows().at(-1)!.yesterday_plays,null);
    for(const key of Object.keys(extras))assert.equal(JSON.parse(f.rows().at(-1)!.extra_json)[key],undefined);
    assert.equal(f.snapshot().data.summary.yesterdayPlays,30000);
    // Nor may an earlier empty day take the first non-null value after midnight.
    await f.post(day-2*DAY+23*HOUR,{externalId:'later-only'});
    await f.post(day-DAY,{externalId:'later-only',yesterdayPlays:99});
    assert.equal((f.db.prepare('SELECT yesterday_plays FROM account_stats WHERE external_id=? ORDER BY captured_at LIMIT 1').get('later-only') as any).yesterday_plays,null);
  }finally{await f.close();}
});

test('六个扩展键按各自最近更早读数补缺；自己的 0 不覆盖，不向未来借，不借其它键',async()=>{
  const f=await fixture();try{
    await f.post(day+8*HOUR,{...extras,favorites:9,isOriginal:true});
    const own={follows:0,fullPlayRate:0,avgPlayTimeSec:0};
    await f.post(day+10*HOUR,own);
    assert.deepEqual(JSON.parse(f.rows().at(-1)!.extra_json),{product,...extras,...own});
    assert.equal((await f.post(day+10*HOUR,own)).json().duplicates,1);
    assert.equal((await f.post(day+10*HOUR,{...own,follows:1})).statusCode,409);
    await f.post(day+6*HOUR);
    assert.deepEqual(JSON.parse(f.rows()[0].extra_json),{product});
    await f.post(day+11*HOUR);
    assert.deepEqual(JSON.parse(f.rows().at(-1)!.extra_json),{product,...extras,...own});
  }finally{await f.close();}
});

test('迁移 47：最近 45 天按原始邻居补值，计数幂等，周月合计和所有热缓存立即刷新',async(t)=>{
  const f=await fixture();try{
    // Two missing daily last rows report cumulative deltas 60000 and 0,
    // instead of the platform's fixed 69292 on each day.
    f.raw(day-2*DAY+18*HOUR,1,60000);
    for(const d of [day-DAY,day]){f.raw(d+9*HOUR,69292,90000);f.raw(d+18*HOUR,null,120000);}
    // Materialization matters: both early NULLs must use the later 20, even if
    // a prior UPDATE order could otherwise create an artificial earlier donor.
    f.raw(day+HOUR,null,1,'choices');f.raw(day+2*HOUR,null,2,'choices');
    f.raw(day+3*HOUR,20,3,'choices');f.raw(day+4*HOUR,null,4,'choices');f.raw(day+5*HOUR,40,5,'choices');
    f.raw(day+6*HOUR,null,6,'choices');
    f.raw(day+HOUR,0,1,'zero');f.raw(day+2*HOUR,null,2,'zero');
    f.raw(day-46*DAY+HOUR,90,1,'old');f.raw(day-46*DAY+2*HOUR,null,2,'old');
    f.raw(day-DAY-1,99,1,'boundary');f.raw(day-DAY,null,2,'boundary');
    f.raw(day+HOUR,null,1,'empty');
    f.raw(day+HOUR,null,1,'isolated');f.raw(day+HOUR,99,1,'isolated',f.other);
    const extraBefore=f.db.prepare('SELECT id,extra_json FROM account_stats ORDER BY id').all();
    const before=f.snapshot();latestAccountStats(f.db,now,[f.account]);
    const beforeFilm=before.data.films.find(r=>r.externalId===external)!;
    assert.equal(beforeFilm.yesterdayPlays,0);
    const first=f.db.prepare(yesterdayCarryMigration.sql).run();assert.equal(first.changes,7);
    assert.ok(f.db.prepare('SELECT 1 FROM video_history_dirty LIMIT 1').get());
    assert.ok(f.db.prepare('SELECT 1 FROM account_stats_dirty LIMIT 1').get());
    assert.ok(f.db.prepare('SELECT 1 FROM company_read_accounts LIMIT 1').get());
    const after=f.snapshot(),afterFilm=after.data.films.find(r=>r.externalId===external)!;
    assert.equal(afterFilm.yesterdayPlays,69292);
    const afterAccount=after.data.accounts.find(a=>a.id===f.account)!,beforeAccount=before.data.accounts.find(a=>a.id===f.account)!;
    assert.equal(afterAccount.week.plays-beforeAccount.week.plays,2*69292-60000+40);
    const monthStart=Date.UTC(new Date(now+8*HOUR).getUTCFullYear(),new Date(now+8*HOUR).getUTCMonth(),1)-8*HOUR;
    const monthGain=[[day-DAY,69292-60000],[day,69292+40]].filter(([d])=>d>=monthStart+DAY).reduce((sum,[,gain])=>sum+gain,0);
    assert.equal(afterAccount.month.plays-beforeAccount.month.plays,monthGain);
    assert.notEqual(afterFilm.yesterdayPlays,beforeFilm.yesterdayPlays);
    // The isolation fixture intentionally reuses an external ID in two accounts;
    // company ranking deduplicates that ID, while management sums accounts.
    // Its pre-existing contribution is unrelated to the repaired work/day.
    assert.equal(after.ranking.talents[0].yesterdayPlays!-before.ranking.talents[0].yesterdayPlays!,69292+40);
    assert.equal(after.manage.total.plays!-before.manage.total.plays!,69292+40);
    const custom=getManage(f.db,getUser(f.db,f.admin)!,now,{period:'day',day:adDate(day-DAY)});
    assert.equal(custom.total.plays,after.manage.total.plays);
    const values=(work:string)=>f.db.prepare('SELECT yesterday_plays FROM account_stats WHERE account_id=? AND external_id=? ORDER BY captured_at').all(f.account,work).map((r:any)=>r.yesterday_plays);
    assert.deepEqual(values('choices'),[20,20,20,20,40,40]);
    assert.deepEqual(values('zero'),[0,0]);assert.deepEqual(values('old'),[90,null]);
    assert.deepEqual(values('boundary'),[99,null]);assert.deepEqual(values('isolated'),[null]);assert.deepEqual(values('empty'),[null]);
    assert.deepEqual(f.db.prepare('SELECT id,extra_json FROM account_stats ORDER BY id').all(),extraBefore);
    const revision=(f.db.prepare('SELECT revision FROM workspace_input_revision').get() as any).revision;
    assert.equal(f.db.prepare(yesterdayCarryMigration.sql).run().changes,0);
    assert.equal((f.db.prepare('SELECT revision FROM workspace_input_revision').get() as any).revision,revision);
    assert.deepEqual(f.db.pragma('integrity_check'),[{integrity_check:'ok'}]);assert.deepEqual(f.db.pragma('foreign_key_check'),[]);
    t.diagnostic('迁移 47：第一次 7 行，第二次 0 行；索引与热缓存同步。');
  }finally{await f.close();}
});

test('迁移 47 实际启动执行一次，日志记录行数，再开库不重复执行且其它连接缓存失效',async()=>{
  const f=await fixture();try{
    f.raw(day+9*HOUR,69292);f.raw(day+18*HOUR,null);
    f.snapshot();latestAccountStats(f.db,now,[f.account]);
    f.db.prepare('DELETE FROM schema_migrations WHERE version=47').run();
    const messages:string[]=[],info=console.info;
    try{
      console.info=(message:unknown)=>messages.push(String(message));
      const migrated=openDatabase(f.file);
      assert.equal((migrated.prepare('SELECT checksum FROM schema_migrations WHERE version=47').get() as any).checksum,createHash('sha256').update(yesterdayCarryMigration.sql).digest('hex'));
      migrated.close();const again=openDatabase(f.file);again.close();
    }finally{console.info=info;}
    assert.equal(messages.length,1);assert.match(messages[0],/迁移 47 .*补齐 1 行/);
    assert.equal(f.snapshot().data.summary.yesterdayPlays,69292);
    assert.equal(f.snapshot().ranking.talents[0].yesterdayPlays,69292);
    assert.equal(f.snapshot().manage.total.plays,69292);
    assert.equal(latestAccountStats(f.db,now,[f.account])[0].yesterday_plays,69292);
  }finally{await f.close();}
});

test('同日查找及迁移查询计划走现有作品时间索引，不全表扫描捐值读数',async(t)=>{
  const f=await fixture();try{
    const cases:[string,string,unknown[]][]=[
      ['earlier',earlierStatsSql,[f.account,external,day,now]],
      ['later',laterYesterdaySql,[f.account,external,day,now]],
      ['fillLater',fillLaterYesterdaySql,[{start:day,end:day+DAY,accountId:f.account,externalId:external}]],
      ['migration47',yesterdayCarryMigration.sql,[]],
    ];
    for(const [name,sql,args] of cases){
      const plan=f.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as {detail:string}[];
      const details=plan.map(p=>p.detail).join('\n');t.diagnostic(name+'\n'+details);
      assert.match(details,/SEARCH (?:account_stats|source|target) USING (?:COVERING )?INDEX (?:stats_latest(?:_numbers)?|sqlite_autoindex_account_stats_2|stats_captured) /);
      assert.doesNotMatch(details,/SCAN (?:account_stats|source|target)(?:\s|$)/);
    }
  }finally{await f.close();}
});
