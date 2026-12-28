import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase,type LedgerDatabase} from '../../src/server/db';
import {DAY,getUser,type UserRow} from '../../src/server/auth/auth';
import {planQihao,qihaoPage,qihaoPreparations,updateQihaoTalent,updateQihaoGate,excludeQihaoSource,removeQihaoAccount,registerQihaoMade,qihaoMadeNeeds,checkQihaoPublish,reconcileQihao} from '../../src/server/modules/qihao/qihao-qihao';
import {QIHAO_COVER_MAX_BYTES,qihaoBeijingDay,qihaoScheduleMode} from '../../src/shared/core/qihao';
import {appendWorkspaceEvent,registerWorkspace} from '../../src/server/modules/workspace/workspace-workspace';
import {registerQihao} from '../../src/server/modules/qihao/qihao-routes';
import {readConfig} from '../../src/server/infra/config';
import {NATIVE_AI_HEADER,NATIVE_AI_HEADER_VALUE} from '../../src/shared/native-ai';
import Fastify from 'fastify';
import sharp from 'sharp';

const now=Date.parse('2026-11-20T08:00:00+08:00'),day=qihaoBeijingDay(now);
let serial=0;
function user(db:LedgerDatabase,role:UserRow['role'],group:string|null='g1',lead?:string){
  const id=randomUUID(),phone=String(++serial).padStart(11,'1');
  db.prepare(`INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at,team_lead_id)
    VALUES(?,?,?,?,?,'',0,?,?,?)`).run(id,role,phone,group,role,now,now,lead??null);
  return getUser(db,id)!;
}
function fixture(accountCount=2){
  const db=openDatabase(':memory:'),admin=user(db,'admin',null),leader=user(db,'leader'),lead0=user(db,'member');
  db.prepare('UPDATE users SET team_lead=1 WHERE id=?').run(lead0.id);
  const lead=getUser(db,lead0.id)!,owner=user(db,'member','g1',lead.id),other=user(db,'member'),talent=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talent,'达人甲',now,now);
  function addAccount(manager=owner,fans=1000,prior=750){
    const id=randomUUID();
    db.prepare('INSERT INTO accounts(id,name,user_id,group_id,talent_id) VALUES(?,?,?,?,?)').run(id,'达人甲小号'+serial++,manager.id,manager.group_id,talent);
    read(id,now,fans);
    read(id,now-7*DAY,prior);
    return id;
  }
  function read(account:string,captured:number,fans:number,result='ok'){
    db.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,fans,source) VALUES(?,?,?,?,?,'manual')").run(randomUUID(),account,captured,result,fans);
  }
  function source(likes:number){
    const id=randomUUID(),url='https://weixin.qq.com/sph/'+id;
    db.prepare(`INSERT INTO qihao_sources(id,group_id,talent_id,demo,platform,original_url,title,caption,likes,
      object_key,added_by,created_at,updated_at,status)
      VALUES(?,'g1',?,0,'wechat',?,'片子','文案',?,?,?, ?,?,'ready')`).run(id,talent,url,likes,'qihao-sources/'+id+'.mp4',owner.id,now-1,now);
    return {id,url};
  }
  const accounts=Array.from({length:accountCount},()=>addAccount());
  const settings=db.prepare('SELECT * FROM qihao_settings WHERE group_id=?');
  const slots=(at=day)=>db.prepare('SELECT * FROM qihao_slots WHERE day=? ORDER BY period,id').all(at) as {id:string;source_id:string;account_id:string;period:number;scheduled_at:number;is_repeat:number}[];
  const page=(actor=admin,at=now)=>qihaoPage(db,actor,at,()=>null).groups.flatMap(g=>g.talents);
  function sent(account:string,sourceId:string,at:number,plays?:number,slotDay=qihaoBeijingDay(at),period=0){
    const id=randomUUID(),external=randomUUID();
    db.prepare(`INSERT INTO qihao_slots(id,group_id,talent_id,account_id,source_id,day,period,scheduled_at,status,published_at,external_id)
      VALUES(?,'g1',?,?,?,?,?,?,'published',?,?)`).run(id,talent,account,sourceId,slotDay,period,at,at,external);
    if(plays!==undefined)sample(account,external,at,plays,at+3*DAY);
    return external;
  }
  function sample(account:string,external:string,at:number,plays:number,captured:number,extra='{}'){
    db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,extra_json) VALUES(?,?,?,'假片',?,?,?,'unmatched',?)")
      .run(randomUUID(),account,external,at,plays,captured,extra);
  }
  return {db,admin,leader,lead,owner,other,talent,accounts,source,page,sent,slots,sample,addAccount,read,settings};
}
function scenario(name:string,run:(f:ReturnType<typeof fixture>)=>void,count=2){
  test(name,()=>{const f=fixture(count);try{run(f);}finally{f.db.close();}});
}
const addSources=(f:ReturnType<typeof fixture>,n=5)=>Array.from({length:n},(_,i)=>f.source(n-i));

scenario('拖片按收录顺序排在有赞片之后，画质不够只展示',f=>{
  const {id:liked}=f.source(3);
  function dropped(offset:number,reason=''){
    const {id}=f.source(0);
    f.db.prepare("UPDATE qihao_sources SET platform='file',likes=NULL,created_at=?,reason=? WHERE id=?").run(now+offset,reason,id);
    return id;
  }
  const newer=dropped(-2),older=dropped(-3),small=dropped(-5,'画质不够，不排');
  planQihao(f.db,now);
  assert.deepEqual(f.page()[0].sources.map(s=>s.id),[liked,small,older,newer]);
  assert.deepEqual(f.slots().map(s=>s.source_id),[liked,older]);
  const slots=qihaoPreparations(f.db,f.owner,now,undefined,true,key=>'https://fixture.invalid/'+key);
  assert.deepEqual(slots.map(s=>s.sourceId),[liked,older,newer]);
  assert.equal(slots[1].originalUrl,'https://fixture.invalid/qihao-sources/'+older+'.mp4');
},1);

scenario('今明两天提前排且互不撞片，普通发布清单只给今天',f=>{
  addSources(f,7);
  planQihao(f.db,now);
  planQihao(f.db,now);
  const today=qihaoPreparations(f.db,f.owner,now);
  const both=qihaoPreparations(f.db,f.owner,now,undefined,true);
  assert.deepEqual(today.map(s=>s.day),[day,day]);
  assert.deepEqual(both.map(s=>s.day),[day,day,day+DAY,day+DAY]);
  assert.equal(new Set(both.map(s=>s.sourceId)).size,4);
  assert.deepEqual(qihaoPreparations(f.db,f.other,now,undefined,true),[]);
},1);
scenario('优先级：好片、没发过的点赞、发过的点赞',f=>{
  const [good,fresh,used]=[f.source(1),f.source(20),f.source(30)];
  const historical=f.addAccount(f.other,11000);
  f.sent(historical,good.id,now-4*DAY);
  f.sent(historical,used.id,now-5*DAY);
  f.db.prepare("INSERT INTO qihao_ranks VALUES('g1',?,?,1,0)").run(good.id,historical);
  planQihao(f.db,now);
  assert.deepEqual(f.slots().map(s=>s.source_id),[good.id,fresh.id]);
  assert.deepEqual(f.page()[0].sources.map(s=>s.id),[good.id,fresh.id,used.id]);
},1);
scenario('一个号先发没发过的，旧好片也只能补在后面',f=>{
  const repeated=f.source(99),fresh=f.source(1);
  f.sent(f.accounts[0],repeated.id,now-365*DAY);
  f.db.prepare("INSERT INTO qihao_ranks VALUES('g1',?,?,1,0)").run(repeated.id,f.accounts[0]);
  planQihao(f.db,now);
  assert.deepEqual(f.slots().map(s=>[s.source_id,s.is_repeat]),[[fresh.id,0],[repeated.id,1]]);
},1);
scenario('两条都发过只重发实际发满七天的，未满一毫秒也缺片',f=>{
  const [a]=f.accounts,[ready,cooling]=addSources(f,2);
  assert.equal((f.settings.get('g1') as {repeat_days:number}).repeat_days,7);
  f.sent(a,ready.id,now-7*DAY,undefined,day-8*DAY,1);
  f.sent(a,cooling.id,now-7*DAY+1,undefined,day-9*DAY,0);
  planQihao(f.db,now);
  assert.deepEqual(f.slots().map(s=>[s.source_id,s.is_repeat]),[[ready.id,1]]);
  assert.equal(f.page()[0].accounts[0].slots[0]?.repeat,true);
  assert.equal(f.page()[0].accounts[0].slots[1],null);
  assert.equal(f.page()[0].freshDaysLeft,0);
  assert.equal(f.page()[0].repeating,true);
},1);
scenario('重发按最近一次实际发出和组内设置，跨号冷却、差片和手动排除仍生效',f=>{
  const [a]=f.accounts,b=f.addAccount(f.other,12000),[ready,recent,cross,bad,excluded]=addSources(f,5);
  f.db.prepare("UPDATE qihao_settings SET repeat_days=8 WHERE group_id='g1'").run();
  for(const [i,s] of [ready,recent,cross,bad,excluded].entries())f.sent(a,s.id,now-(20+i)*DAY);
  f.sent(a,recent.id,now-8*DAY+1);
  f.sent(b,cross.id,now-3*DAY+1);
  for(const id of [a,b])f.db.prepare("INSERT INTO qihao_ranks VALUES('g1',?,?,0,1)").run(bad.id,id);
  excludeQihaoSource(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,sourceId:excluded.id});
  assert.deepEqual(f.slots().map(s=>[s.source_id,s.is_repeat]),[[ready.id,1]]);
},1);
scenario('合并旧号的历史算本号，片库返回加片人、日期、时段、冷却和未发的号',f=>{
  const [a,b]=f.accounts,old=f.addAccount(),[ready,cooling]=addSources(f,2);
  f.sent(old,ready.id,now-7*DAY);
  f.sent(old,cooling.id,now-2*DAY,undefined,day-3*DAY,1);
  f.db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(old,a,now,'fixture');
  f.db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(now,old);
  const pending=f.page()[0].sources.find(s=>s.id===cooling.id)!;
  const accountName=f.page()[0].accounts.find(account=>account.id===a)!.name;
  assert.deepEqual(pending.addedBy,{id:f.owner.id,name:f.owner.name});
  assert.equal(pending.createdAt,now-1);
  assert.deepEqual(pending.publications,[{accountId:a,accountName,day:day-2*DAY,period:1,publishedAt:now-2*DAY,
    isRepeat:false,status:'published',scheduledAt:null,plays:null,reading:true}]);
  assert.equal(pending.restUntil,now+DAY);
  assert.deepEqual(pending.unusedAccounts.map(account=>account.id),[b]);
  updateQihaoTalent(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,selected:[a]});
  assert.deepEqual(f.slots().map(s=>[s.source_id,s.is_repeat]),[[ready.id,1]]);
});
scenario('三号三片第一轮 A1 B2 C3，歇够后 A2 B3 C1，同一天不撞、同号未重发',f=>{
  const accounts=[...f.accounts].sort(),sources=addSources(f,3).map(s=>s.id);
  const assigned=(today:number)=>accounts.map(a=>f.slots(today).find(s=>s.account_id===a));
  planQihao(f.db,now);
  const first=assigned(day);
  assert.deepEqual(first.map(s=>s?.source_id),sources);
  assert.equal(f.slots().length,3);
  for(const slot of first)f.db.prepare("UPDATE qihao_slots SET status='published',published_at=? WHERE id=?").run(now,slot!.id);
  const secondDay=day+7*DAY;
  planQihao(f.db,now+7*DAY);
  assert.deepEqual(assigned(secondDay).map(s=>[s?.source_id,s?.is_repeat]),[[sources[1],0],[sources[2],0],[sources[0],0]]);
  assert.equal(f.slots(secondDay).length,3);
},3);
scenario('可排天数从明天算，留足每天两格且不把已经重发的库存算进去',f=>{
  const repeat=f.source(99),other=f.source(98);
  f.sent(f.accounts[0],repeat.id,now-14*DAY);
  f.sent(f.accounts[0],other.id,now-13*DAY);
  addSources(f,4);
  planQihao(f.db,now);
  assert.equal(f.page()[0].freshDaysLeft,1);
  assert.equal(f.page()[0].firstShortAccount,f.page()[0].accounts[0].name);
},1);
scenario('片库发出记录共用好片读数口径，保留合并号重发和今天的两种待发状态',f=>{
  const [a,b]=f.accounts,old=f.addAccount(),film=f.source(3),untouched=f.source(1);
  const publishedAt=now-9*DAY,work=f.sent(old,film.id,publishedAt);
  f.db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(old,a,now,'fixture');
  f.db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(now,old);
  f.sample(old,work,publishedAt,400,publishedAt+3*DAY); // Prior ID's readings do not match the merged account.
  f.sample(a,work,publishedAt,900,publishedAt+2*DAY-1);
  f.sample(a,work,publishedAt,1200,publishedAt+2*DAY);
  f.sample(a,work,publishedAt,1350,publishedAt+3*DAY);
  f.sample(a,work,publishedAt,9999,publishedAt+3*DAY+1);
  f.sent(b,film.id,now-4*DAY);
  f.sent(b,film.id,now-DAY);
  const slot=randomUUID(),scheduledAt=day+19*3600000,video=randomUUID(),job=randomUUID();
  const insertSlot=f.db.prepare(`INSERT INTO qihao_slots
    (id,group_id,talent_id,account_id,source_id,day,period,scheduled_at,status,is_repeat)
    VALUES(?,'g1',?,?,?,?,?,?,'planned',?)`);
  insertSlot.run(slot,f.talent,a,film.id,day,1,scheduledAt,1);
  insertSlot.run(randomUUID(),f.talent,b,untouched.id,day,0,day+9*3600000,0);
  appendWorkspaceEvent(f.db,f.owner,video,'submitted',{line:'autoedit',product:'流量视频',copy:'假文案',duration:5},now-2);
  appendWorkspaceEvent(f.db,f.owner,video,'ready',{},now-1);
  f.db.prepare('INSERT INTO publish_jobs VALUES(?,?,?,?,?,?,0)').run(job,f.owner.id,randomUUID(),'test',0,now);
  f.db.prepare(`INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,
    short_title,ai_label,updated_at,result,scheduled_at,qihao_slot_id)
    VALUES(?,?,?,?,?,'',1,'假文案','假标题','',?,'scheduled',?,?)`)
    .run(randomUUID(),job,video,a,randomUUID(),now,scheduledAt,slot);
  const t=f.page()[0],s=t.sources.find(s=>s.id===film.id)!;
  assert.deepEqual(s.publications.map(p=>[p.accountId,p.status,p.isRepeat,p.plays,p.reading]),[
    [a,'published',false,1350,false],[b,'published',false,null,false],
    [b,'published',false,null,true],[a,'scheduled',true,null,false],
  ]);
  assert.equal(s.publications[0].publishedAt,publishedAt);
  assert.equal(s.publications[3].scheduledAt,scheduledAt);
  assert.equal(t.accounts.find(card=>card.id===a)?.slots[1]?.scheduledAt,scheduledAt);
  assert.deepEqual(s.unusedAccounts,[]);
  assert.equal(t.sources.find(s=>s.id===untouched.id)?.publications[0].status,'unpublished');
  assert.equal(t.repeating,true);
});
scenario('库存最多推 14 天，周一零点归零，只数当前可见且收好的片',f=>{
  const weekBefore=Date.parse('2026-11-15T23:59:59+08:00');
  const monday=weekBefore+1000,nextMonday=monday+7*DAY;
  addSources(f,200);
  const [early,first,pending,failed,hidden]=addSources(f,5).map(s=>s.id);
  f.db.prepare('UPDATE qihao_sources SET created_at=? WHERE id=?').run(weekBefore,early);
  f.db.prepare('UPDATE qihao_sources SET created_at=? WHERE id=?').run(monday,first);
  f.db.prepare("UPDATE qihao_sources SET status='downloading' WHERE id=?").run(pending);
  f.db.prepare("UPDATE qihao_sources SET status='failed' WHERE id=?").run(failed);
  excludeQihaoSource(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,sourceId:hidden});
  const group=qihaoPage(f.db,f.admin,now,()=>null).groups[0],t=group.talents[0];
  assert.equal(t.freshDaysLeft,14);
  assert.equal(t.firstShortAccount,null);
  assert.equal(t.newThisWeek,201);
  assert.equal(group.sourceCount,202);
  assert.equal(f.page(f.admin,nextMonday-1)[0].newThisWeek,201);
  assert.equal(f.page(f.admin,nextMonday)[0].newThisWeek,0);
},3);
scenario('第一天只够给另一号排时，显示真正先断的小号',f=>{
  for(const [i,film] of addSources(f,3).entries())f.sent(f.accounts[0],film.id,now-(5+i)*DAY);
  const t=f.page()[0];
  assert.equal(t.freshDaysLeft,0);
  assert.equal(t.firstShortAccount,t.accounts.find(a=>a.id===f.accounts[0])!.name);
  assert.equal(t.repeating,false);
});
scenario('40 个达人、120 个小号、每个 200 条片的起号接口耗时',f=>{
  const makeTalent=f.db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)');
  const setTalent=f.db.prepare('UPDATE accounts SET talent_id=? WHERE id=?');
  const copyStock=f.db.prepare(`INSERT INTO qihao_sources(id,group_id,talent_id,demo,platform,original_url,title,caption,likes,
    object_key,added_by,created_at,updated_at,status)
    SELECT ?||id,group_id,?,demo,platform,original_url,title,caption,likes,object_key,added_by,created_at,updated_at,status
    FROM qihao_sources WHERE talent_id=?`);
  addSources(f,200);
  for(let i=1;i<40;i++){
    const talent=randomUUID();makeTalent.run(talent,'达人 '+i,now,now);
    for(let j=0;j<3;j++)setTalent.run(talent,f.addAccount());
    copyStock.run(i+'-',talent,f.talent);
  }
  const times=[];
  for(let i=0;i<5;i++){
    const start=performance.now(),page=f.page();
    times.push(Math.round(performance.now()-start));
    assert.equal(page.length,40);
    assert.equal(page.reduce((n,t)=>n+t.accounts.length,0),120);
    assert.ok(page.every(t=>t.sources.length===200&&t.freshDaysLeft===14));
  }
  console.log('片库 8000 条 · 服务端毫秒 '+times.join(' / '));
},3);
scenario('歇够三天按实际发布时间，过分界才入选',f=>{
  const a=f.addAccount(f.other,12000),cool=f.source(91),ready=f.source(1);
  f.sent(a,cool.id,now-3*DAY+1);f.sent(a,ready.id,now-3*DAY,undefined,day-3*DAY,1);
  planQihao(f.db,now);
  assert.deepEqual(f.slots().map(s=>s.source_id),[ready.id]);
  assert.equal(f.page()[0].sources.find(s=>s.id===cool.id)?.restDays,1);
},1);
scenario('同一天同一片只给一个号，重复运行不重排',f=>{
  addSources(f,3);planQihao(f.db,now);
  const first=f.slots();assert.equal(first.length,3);
  assert.equal(new Set(first.map(s=>s.source_id)).size,3);
  planQihao(f.db,now+1);
  assert.deepEqual(f.slots(),first);
});
scenario('点 × 和两个账号后排的片源以后不排',f=>{
  const excluded=f.source(99),bad=f.source(88),good=f.source(1);
  for(const id of f.accounts)f.db.prepare("INSERT INTO qihao_ranks VALUES('g1',?,?,0,1)").run(bad.id,id);
  excludeQihaoSource(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,sourceId:excluded.id});
  assert.deepEqual(f.slots().map(r=>r.source_id),[good.id]);assert.equal(f.page()[0].unused,2);
});
scenario('门槛包含刚好到门槛，保留毕业卡，移出后不再出现',f=>{
  const a=f.accounts[0];addSources(f);
  f.db.prepare("INSERT INTO qihao_accounts(account_id,group_id,talent_id,enabled) VALUES(?,'g1',?,1)").run(a,f.talent);
  f.read(a,now,10000);f.db.prepare('DELETE FROM account_reads WHERE account_id=? AND fans=1000').run(a);
  planQihao(f.db,now);
  assert.equal(f.slots().length,0);assert.ok(f.page()[0].accounts[0].graduated);
  removeQihaoAccount(f.db,f.leader,now,a);
  assert.equal(f.page()[0].accounts[0].enabled,false);
},1);
scenario('违规停排复用作品优化、限制传播识别',f=>{
  addSources(f);
  f.db.prepare('INSERT INTO channel_notifications VALUES(?,?,?,?,?,?,0)').run(randomUUID(),f.accounts[0],f.owner.id,now,
    JSON.stringify({data:{list:[{title:'限制传播',timestamp:(now-DAY)/1000,msgid:'case'}]}}),randomUUID());
  planQihao(f.db,now);
  const cards=f.page()[0].accounts;
  assert.equal(cards.find(a=>a.id===f.accounts[0])?.violationDays,2);
  assert.deepEqual(cards.find(a=>a.id===f.accounts[0])?.slots,[null,null]);
  assert.equal(f.slots().length,2);
});
scenario('片源不够只留一格，缺片和违规可区别',f=>{
  f.source(1);planQihao(f.db,now);
  const [morning,night]=f.page()[0].accounts[0].slots;
  assert.ok(morning);assert.equal(night,null);assert.equal(f.page()[0].accounts[0].violationDays,0);
},1);
scenario('卡住优先排新做的，只允许做片人名下的号备同一片',f=>{
  const a=f.accounts[0],other=f.addAccount(f.other,450,450),video=randomUUID();
  f.db.prepare('UPDATE account_reads SET fans=1000 WHERE account_id=?').run(a);
  f.source(900);
  appendWorkspaceEvent(f.db,f.owner,video,'submitted',{line:'autoedit',product:'流量视频',copy:'假文案',duration:5},now-2);
  appendWorkspaceEvent(f.db,f.owner,video,'ready',{},now-1);
  registerQihaoMade(f.db,f.owner,now,video,f.talent);
  planQihao(f.db,now);
  assert.equal(f.slots().find(s=>s.source_id===video)?.account_id,a);
  assert.ok(qihaoPreparations(f.db,f.owner,now).some(s=>s.madeVideoId===video));
  assert.ok(!qihaoPreparations(f.db,f.other,now).some(s=>s.accountId===other&&s.madeVideoId===video));
  assert.equal(qihaoMadeNeeds(f.db,f.owner,now).dailyLimit,0);
},1);
scenario('满三天用第三天截止的播放，每号前后三成，两号倒数淘汰',f=>{
  const [a,b]=f.accounts,great=f.source(1),poor=f.source(99);
  for(const [index,id] of [a,b].entries()){
    for(const [i,score] of [100,55,1,23].entries()){
      const source=i===0?great:i===2?poor:f.source(i);
      const at=now-(i+5)*DAY+60000+index*DAY;
      const external=f.sent(id,source.id,at,score);
      f.sample(id,external,at,score===1?999999:1,at+4*DAY);
    }
  }
  const fresh=f.source(200);
  f.sent(a,fresh.id,now-2*DAY,999);
  planQihao(f.db,now);
  assert.equal(f.page()[0].sources.find(s=>s.id===great.id)?.good,true);
  assert.equal(f.page()[0].sources.some(s=>s.id===poor.id),false);
  assert.equal(f.page()[0].sources.find(s=>s.id===fresh.id)?.good,false);
});
scenario('粉丝取七天前有效读数，均播最高取近七天每条最新，历史两路带货',f=>{
  const [a,b]=f.accounts;
  f.read(a,now-DAY,990);f.read(a,now-8*DAY,700);f.read(a,now-7*DAY+1,5000);
  f.read(a,now-7*DAY-1,1,'failed');f.read(a,now-1,2,'not_logged_here');
  f.sample(a,'first',now-DAY,10,now-DAY);f.sample(a,'first',now-DAY,30,now);
  f.sample(a,'second',now-2*DAY,70,now);f.sample(a,'old',now-8*DAY,3000,now);
  f.sample(b,'old-cart',now-60*DAY,1,now-59*DAY,'{"product":{"id":"fixture"}}');
  const get=()=>f.page()[0].accounts.find(x=>x.id===a)!;
  assert.equal(get().weekAgo,750);assert.equal(get().growth,250);assert.equal(get().average,50);assert.equal(get().maximum,70);
  assert.equal(f.page()[0].accounts.find(x=>x.id===b)?.enabled,false);
  f.read(a,now+1,811);assert.equal(get().fans,1000);
  f.db.prepare("UPDATE account_reads SET fans=771 WHERE account_id=? AND captured_at=?").run(a,now);
  assert.equal(get().stuck,true);
});
scenario('组员 403，组长本组，小组长本小组，管理员全组',f=>{
  const separate=user(f.db,'member','g2'),b=f.addAccount(separate),sibling=f.addAccount(f.other);
  assert.throws(()=>f.page(f.owner),(e:any)=>e.status===403);
  const ids=(actor:UserRow)=>f.page(actor).flatMap(t=>t.accounts.map(a=>a.id));
  assert.ok(ids(f.admin).includes(b));assert.ok(!ids(f.leader).includes(b));assert.ok(ids(f.leader).includes(sibling));
  assert.deepEqual(new Set(ids(f.lead)),new Set(f.accounts));
  assert.throws(()=>updateQihaoTalent(f.db,f.lead,now,{groupId:'g1',talentId:f.talent,selected:[sibling]}),(e:any)=>e.status===403);
});
scenario('全组带货门槛只给组长和管理员改，小组长照旧管本小组的号和片源',f=>{
  const gate=()=>(f.settings.get('g1') as {fan_gate:number}).fan_gate,before=gate(),{id:sourceId}=f.source(9);
  const flags=()=>f.db.prepare('SELECT COUNT(*) FROM qihao_source_flags').pluck().get();
  assert.throws(()=>updateQihaoGate(f.db,f.lead,now,'g1',1),(e:any)=>e.status===403&&e.code==='QIHAO_GROUP_SCOPE');
  assert.equal(gate(),before,'小组长改不了全组门槛');
  const g2=user(f.db,'leader','g2');
  assert.throws(()=>updateQihaoGate(f.db,g2,now,'g1',1),(e:any)=>e.status===403);
  updateQihaoGate(f.db,f.leader,now,'g1',before+1);assert.equal(gate(),before+1);
  updateQihaoGate(f.db,f.admin,now,'g1',before+2);assert.equal(gate(),before+2);
  excludeQihaoSource(f.db,f.lead,now,{groupId:'g1',talentId:f.talent,sourceId});assert.equal(flags(),1,'小组长点“不用这条”照旧能用');
  updateQihaoTalent(f.db,f.lead,now,{groupId:'g1',talentId:f.talent,selected:f.accounts});
});
scenario('备片只给号主人和账号共享人，没创建发布单，过定时改立即发',f=>{
  const source=f.source(20);
  updateQihaoTalent(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,selected:f.accounts});
  const [slot]=qihaoPreparations(f.db,f.owner,now);assert.ok(slot);
  assert.equal(slot.sourceId,source.id);assert.equal(slot.scheduledAt,day+9*3600000);
  assert.equal(qihaoPreparations(f.db,f.other,now).length,0);
  f.db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(slot.accountId,f.other.id,now);
  assert.equal(qihaoPreparations(f.db,f.other,now).length,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM publish_jobs').pluck().get(),0);
  assert.equal(qihaoScheduleMode(slot.scheduledAt,now),'sched');
  assert.equal(qihaoScheduleMode(slot.scheduledAt,slot.scheduledAt-30_000),'now');
},1);
scenario('登记视频只能发给原账号，已发回写，次日没发释放',f=>{
  addSources(f,2);planQihao(f.db,now);
  const [slot,untouched]=f.slots(),video=randomUUID(),job=randomUUID();
  appendWorkspaceEvent(f.db,f.owner,video,'submitted',{line:'autoedit',product:'流量视频',copy:'假文案',duration:5},now-2);
  appendWorkspaceEvent(f.db,f.owner,video,'ready',{},now-1);
  f.db.prepare("INSERT INTO source_files(id,user_id,video_id,file_key,filename,folder_ref,origin,source_json,created_at) VALUES(?,?,?,?,?,'','folder',?,?)")
    .run(randomUUID(),f.owner.id,video,'qihao:'+slot.id,'video.mp4',JSON.stringify({traffic:true,qihao:{slotId:slot.id,sourceId:slot.source_id}}),now);
  const item={videoId:video,accountId:slot.account_id,scheduledAt:null as number|null};
  assert.equal(checkQihaoPublish(f.db,f.owner,now,item),slot.id);assert.equal(item.scheduledAt,slot.scheduled_at);
  checkQihaoPublish(f.db,f.owner,slot.scheduled_at+1,item);assert.equal(item.scheduledAt,null);
  assert.throws(()=>checkQihaoPublish(f.db,f.owner,now,{...item,accountId:randomUUID()}));
  f.db.prepare('INSERT INTO publish_jobs VALUES(?,?,?,?,?,?,0)').run(job,f.owner.id,randomUUID(),'test',0,now);
  f.db.prepare(`INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,updated_at,result,external_id,published_at,qihao_slot_id)
    VALUES(?,?,?,?,?,'',1,'假文案','假标题','',?,'published','fake-platform-id',?,?)`).run(randomUUID(),job,video,slot.account_id,randomUUID(),now,now,slot.id);
  reconcileQihao(f.db,now+DAY);
  const status=f.db.prepare('SELECT status,external_id FROM qihao_slots WHERE id=?');
  assert.deepEqual(status.get(slot.id),{status:'published',external_id:'fake-platform-id'});
  assert.deepEqual(status.get(untouched.id),{status:'missed',external_id:null});
},1);

test('新片登记兼容旧请求，原文保留空格和换行，超长拒绝',async()=>{
  const f=fixture(1),app=Fastify();
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??(err.name==='ZodError'?400:500)).send({code:err.code}));
  const auth=async(req:any)=>{req.auth={user:f.owner,session:{kind:'token',device_id:'fixture-device'}};};
  registerWorkspace(app,f.db,readConfig({DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT,SESSION_SECRET:randomUUID()+randomUUID()}),()=>now,auth);
  function register(fileKey:string,fromText?:string){
    return app.inject({method:'POST',url:'/api/workspace/files',headers:{[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE},
      payload:{origin:'folder',files:[{fileKey,filename:'fixture.mp4',qihao:{made:{talentId:f.talent,fromText}}}]}});
  }
  try{
    const fromText='  原文\r\n'+ '字'.repeat(11992)+'  ';
    assert.equal(fromText.length,12000);
    const old=await register('make:old');assert.equal(old.statusCode,200,old.body);
    const oldId=old.json().accepted[0];
    const saved=(id:string)=>JSON.parse(f.db.prepare('SELECT source_json FROM source_files WHERE video_id=?').pluck().get(id) as string);
    assert.deepEqual(saved(oldId).qihao.made,{talentId:f.talent});
    const fresh=await register('make:new',fromText);assert.equal(fresh.statusCode,200,fresh.body);
    const freshId=fresh.json().accepted[0];
    assert.deepEqual(saved(freshId).qihao.made,{talentId:f.talent,fromText});
    assert.equal(saved(freshId).traffic,true);
    assert.equal((await register('make:old',fromText)).json().duplicates[0],oldId);
    assert.equal(saved(oldId).qihao.made.fromText,fromText);
    assert.equal((await register('make:old','另一个原文')).statusCode,200);
    assert.equal(saved(oldId).qihao.made.fromText,fromText);
    assert.equal((await register('make:long',fromText+'字')).statusCode,400);
  }finally{await app.close();f.db.close();}
});

test('补片回报仅宿主可交，按登录人与回报编号去重，失败或跳过不生成片源',async()=>{
  const f=fixture(1),app=Fastify();
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??(err.name==='ZodError'?400:500)).send({code:err.code}));
  const auth=async(req:any)=>{
    req.auth={user:req.headers['x-fixture-actor']==='other'?f.other:f.owner,session:{kind:'token',device_id:'fixture-device'}};
  };
  registerQihao(app,f.db,()=>now,auth,()=>null,undefined);
  const send=(input:object,native=true,other=false)=>app.inject({method:'POST',url:'/api/qihao/made-report',payload:input,
    headers:{...(native?{[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE}:{}),...(other?{'x-fixture-actor':'other'}:{})}});
  const report={id:randomUUID(),talentId:f.talent,status:'failed',message:'假飞影返回失败',
    candidateId:'fixture-candidate',kind:'benchmark',stop:'今天先停'};
  try{
    assert.equal((await send(report,false)).statusCode,403);
    assert.equal((await send(report,true,true)).statusCode,403);
    assert.equal((await send({...report,status:'made',videoId:randomUUID()})).statusCode,403);
    assert.equal((await send({...report,status:'unknown'})).statusCode,400);
    assert.deepEqual((await send(report)).json(),{ok:true});
    assert.deepEqual((await send({...report,status:'made',message:'重复回报'})).json(),{ok:true});
    f.db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(f.accounts[0],f.other.id,now);
    const skipped={...report,status:'skipped',message:'这台没配数字人'};
    assert.deepEqual((await send(skipped,true,true)).json(),{ok:true});
    const saved=f.db.prepare('SELECT payload_json FROM qihao_made_reports WHERE user_id=? AND report_id=?').pluck();
    assert.deepEqual(JSON.parse(saved.get(f.owner.id,report.id) as string),report);
    assert.deepEqual(JSON.parse(saved.get(f.other.id,report.id) as string),skipped);
    assert.deepEqual(f.page()[0].sources,[]);
    assert.deepEqual(f.slots(),[]);
  }finally{await app.close();f.db.close();}
});

test('发布入口用假设备登记、创建和回写，起号不挂车，没点提交前没有发布单',async()=>{
  const f=fixture(1),app=Fastify();
  let clock=now;
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??(err.name==='ZodError'?400:500)).send({code:err.code,message:err.message}));
  const auth=async(req:any)=>{
    const old=req.headers['x-fixture-host']==='1.2.40';
    req.auth={user:req.headers['x-fixture-actor']==='other'?f.other:f.owner,
      session:{id:old?'legacy-login':'qihao-login',kind:'token',device_id:old?'legacy-device':'fixture-device'}};
  };
  registerWorkspace(app,f.db,readConfig({DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT,SESSION_SECRET:randomUUID()+randomUUID()}),()=>clock,auth);
  registerQihao(app,f.db,()=>clock,auth,()=>null,{cosOrigin:'https://fixture.invalid',cdnOrigin:'https://fixture.invalid',
    secretId:randomUUID(),secretKey:randomUUID(),cdnKey:randomUUID()});
  const headers={[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE};
  const request=(url:string,payload?:any,other=false)=>app.inject({
    method:payload===undefined?'GET':'POST',url,payload,headers:{...headers,...(other?{'x-fixture-actor':'other'}:{})},
  });
  try{
    const sources=addSources(f,4);
    const source=sources[3];
    f.db.prepare("UPDATE qihao_sources SET platform='file',likes=NULL,original_url='' WHERE id=?").run(source.id);
    const objectKey='qihao-sources/'+source.id+'.mp4';
    planQihao(f.db,now);
    assert.equal((await request('/api/qihao')).statusCode,403);
    const [morning,evening]=(await request('/api/qihao/preparations')).json().items;
    assert.equal(morning.originalUrl,undefined);
    const detailPath='/api/qihao/preparations/';
    for(const slot of [morning,evening]){
      const {originalUrl,previewUrl,shareUrl,...detail}=(await request(detailPath+slot.id)).json();
      assert.equal(originalUrl,previewUrl);
      assert.equal(shareUrl,'');
      assert.equal(new URL(originalUrl).pathname,'/qihao-sources/'+slot.sourceId+'.mp4');
      assert.deepEqual(detail,slot);
    }
    assert.equal((await request(detailPath+morning.id,undefined,true)).statusCode,404);
    assert.deepEqual((await request('/api/qihao/preparations',undefined,true)).json(),{items:[]});
    const register=async(slot:any,visible=true)=>{
      const result=await request('/api/workspace/files',{origin:'folder',files:[{
        fileKey:'qihao:'+slot.id,filename:'fixture.mp4',traffic:true,qihao:{slotId:slot.id,sourceId:slot.sourceId},
      }]});
      assert.equal(result.statusCode,200,result.body.slice(0,400));
      const videoId=result.json().accepted[0]??result.json().duplicates[0];
      const row=result.json().workspace.items.find((r:any)=>r.id===videoId);
      if(visible){assert.equal(row.traffic,true);assert.equal(row.accountId,slot.accountId);}
      else assert.equal(row,undefined);
      return videoId;
    };
    const morningVideo=await register(morning),eveningVideo=await register(evening);
    const prepared=(await request('/api/qihao/preparations?days=2')).json().items;
    const tomorrow=prepared.find((s:any)=>s.day===day+DAY&&s.sourceId===source.id);
    assert.ok(tomorrow);
    assert.equal(tomorrow.originalUrl,undefined);
    const {originalUrl,previewUrl,shareUrl,...detail}=(await request(detailPath+tomorrow.id)).json();
    assert.equal(originalUrl,previewUrl);
    assert.equal(shareUrl,'');
    assert.deepEqual(detail,tomorrow);
    assert.equal(new URL(originalUrl).pathname,'/'+objectKey);
    const tomorrowVideo=await register(tomorrow,false);
    assert.throws(()=>checkQihaoPublish(f.db,f.owner,clock,{videoId:tomorrowVideo,accountId:tomorrow.accountId,scheduledAt:null}),/原来排到的号/);
    assert.equal(await register(morning),morningVideo);
    const cartChange=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+morningVideo,payload:{traffic:false},headers});
    assert.equal(cartChange.statusCode,409);
    assert.equal(cartChange.json().code,'QIHAO_TRAFFIC');
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM publish_jobs').pluck().get(),0);
    clock=day+11*3600000;
    const body={requestId:randomUUID(),items:[morning,evening].map((slot,k)=>({
      accountId:slot.accountId,videoId:k===0?morningVideo:eveningVideo,scheduledAt:slot.scheduledAt,
      productLink:'weixinstorehs/1',productName:'假商品',description:slot.description,shortTitle:slot.title,isOriginal:true,
      introId:randomUUID(),
    }))};
    const jobsPath='/api/workspace/publish-jobs';
    const blocked=await request(jobsPath,body);
    assert.equal(blocked.statusCode,409);
    assert.equal(blocked.json().code,'QIHAO_HOST_OLD');
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM publish_jobs').pluck().get(),0);
    const regular=await request('/api/workspace/files',{origin:'folder',files:[{fileKey:'regular:fixture',filename:'regular.mp4',traffic:true}]});
    assert.equal(regular.statusCode,200,regular.body.slice(0,400));
    const [regularId]=regular.json().accepted;
    body.items.push({...body.items[0],videoId:regularId,scheduledAt:null});
    const plan={...body,qihaoPreparation:1};
    const result=await request(jobsPath,plan);
    assert.equal(result.statusCode,200,result.body.slice(0,400));
    const job=result.json();
    assert.deepEqual(job.items.slice(0,2).map((i:any)=>[i.scheduled_at,i.product_link,i.result]),[[null,null,'pending'],[evening.scheduledAt,null,'pending']]);
    assert.ok(job.items.every((i:any)=>i.intro_id==null));
    assert.equal((await request(jobsPath,plan)).json().id,job.id);
    const jobPath=jobsPath+'/'+job.id;
    assert.deepEqual((await request(jobPath)).json().items.map((item:any)=>item.video_id),[regularId]);
    const modern=await app.inject({url:jobPath,headers:{...headers,'x-haomai-publish-attempt':'1'}});
    assert.equal(modern.json().items.length,3);
    const oldHeaders={...headers,'x-haomai-publish-attempt':'1','x-fixture-host':'1.2.40'};
    const oldAttemptRead=await app.inject({url:jobPath,headers:oldHeaders});
    assert.equal(oldAttemptRead.statusCode,200);
    assert.deepEqual(oldAttemptRead.json().items.map((item:any)=>item.video_id),[regularId]);
    const oldPrepare=await request(jobPath+'/prepare',{itemId:job.items[0].id});
    assert.equal(oldPrepare.statusCode,409);
    assert.equal(oldPrepare.json().code,'QIHAO_HOST_OLD');
    const attemptId=randomUUID();
    const attempt=(itemId:string)=>({action:'prepare',attemptId,itemId});
    const oldAttempt=await app.inject({method:'POST',url:jobPath+'/attempt',headers:oldHeaders,payload:attempt(job.items[0].id)});
    assert.equal(oldAttempt.statusCode,409);
    assert.equal(oldAttempt.json().code,'QIHAO_HOST_OLD');
    assert.equal((await request(jobPath+'/attempt',attempt(job.items[0].id))).statusCode,200);
    assert.equal((await request(jobPath+'/attempt',attempt(job.items[2].id))).statusCode,200);
    assert.deepEqual((await request('/api/qihao/preparations')).json(),{items:[]});
    const published=await request('/api/workspace/publish-jobs/'+job.id+'/results',{results:[{
      itemId:job.items[0].id,eventId:randomUUID(),result:'published',publishedAt:clock,externalId:'qihao-fixture-external',
    }]});
    assert.equal(published.statusCode,200,published.body.slice(0,400));
    const slot=f.db.prepare('SELECT status,external_id,published_at FROM qihao_slots WHERE id=?').get(morning.id);
    assert.deepEqual(slot,{status:'published',external_id:'qihao-fixture-external',published_at:clock});
  }finally{await app.close();f.db.close();}
});

test('起号片库分达人收混合批次、按作品编号去重，保留平台文案和画质',async t=>{
  const f=fixture(1),app=Fastify();
  t.after(async()=>{await app.close();f.db.close();});
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??400).send({code:err.code}));
  const auth=async(req:any)=>{req.auth={user:req.headers['x-fixture-owner']?f.owner:f.leader,session:{kind:'token',device_id:'fixture-device'}};};
  registerQihao(app,f.db,()=>now,auth,()=>null,{cosOrigin:'https://fixture.invalid',cdnOrigin:'https://fixture.invalid',
    secretId:randomUUID(),secretKey:randomUUID(),cdnKey:randomUUID()},undefined,true);
  t.mock.method(globalThis,'fetch',async(input:string,options:RequestInit)=>{
    assert.equal(options.method,'HEAD');const cover=new URL(input).pathname.endsWith('.jpg');
    return new Response(null,{headers:{'content-length':cover?'100':'2000','content-type':cover?'image/jpeg':'video/mp4'}});
  });
  const items=[{platform:'douyin',url:'https://v.douyin.com/first/'},{platform:'wechat',url:'https://weixin.qq.com/sph/second'},
    {platform:'file',title:'原片'},{platform:'douyin',url:'https://v.douyin.com/duplicate/'}];
  const headers={[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE};
  const post=(url:string,payload:object,owner=false)=>app.inject({method:'POST',url,payload,headers:{...headers,...(owner?{'x-fixture-owner':'1'}:{})}});
  const base='/api/qihao/sources',body={groupId:'g1',talentId:f.talent,items};
  assert.equal((await post(base,body,true)).statusCode,403);
  const started=await post(base,body);
  assert.equal(started.statusCode,200);
  const accepted=started.json().items as {id:string}[];
  assert.equal(f.page()[0].sources.filter(s=>s.status==='downloading').length,4);
  for(const [index,entry] of accepted.entries()){
    const route=base+'/'+entry.id;
    const proof={dedupKey:['douyin:10','wechat:20','file-sha','douyin:10'][index],title:'原片 '+index,
      caption:'平台文案',likes:[8,100,0,8][index],width:index===2?540:720,
      height:1280,videoKbps:1800,duration:15,videoBytes:2000,coverBytes:100};
    if(index===0)assert.equal((await post(route+'/prepare',{...proof,coverBytes:QIHAO_COVER_MAX_BYTES+1})).statusCode,400);
    const response=await post(route+'/prepare',proof);
    assert.equal(response.statusCode,200);
    if(index===3){assert.deepEqual(response.json(),{duplicate:true});continue;}
    assert.equal(new URL(response.json().video.url).pathname,'/qihao-sources/'+entry.id+'.mp4');
    assert.equal(new URL(response.json().cover.url).pathname,'/qihao-sources/'+entry.id+'-360.jpg');
    assert.equal((await post(route+'/finish',{})).statusCode,200);
  }
  const cards=f.page()[0].sources;
  assert.deepEqual(cards.map(s=>s.id),[accepted[1].id,accepted[0].id,accepted[2].id]);
  assert.equal(cards[2].reason,'画质不够，不排');
  assert.deepEqual([cards[2].width,cards[2].height,cards[2].videoKbps],[540,1280,1800]);
  assert.ok(!f.slots().some(s=>s.source_id===accepted[2].id));
  assert.ok(qihaoPreparations(f.db,f.owner,now).every(slot=>slot.description==='平台文案'));
  const needs=await app.inject({url:'/api/qihao/made-needs',
    headers:{...headers,'x-fixture-owner':'1'}});
  assert.equal(needs.json().dailyLimit,0);
  const page=await app.inject({url:'/api/qihao',headers});
  const source=page.json().groups[0].talents[0].sources.find((s:{id:string})=>s.id===accepted[0].id);
  assert.deepEqual(source.addedBy,{id:f.leader.id,name:f.leader.name});
  assert.ok(Array.isArray(source.publications));
});

test('旧起号封面首次压小并存回，授权前不取图，并发和后续读取不用重复转换',async t=>{
  const f=fixture(1),app=Fastify(),{id}=f.source(1);
  t.after(async()=>{await app.close();f.db.close();});
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??500).send({code:err.code}));
  const auth=async(req:any)=>{req.auth={user:req.headers['x-fixture-owner']?f.owner:f.leader};};
  registerQihao(app,f.db,()=>now,auth,()=>null,{cosOrigin:'https://fixture.invalid',cdnOrigin:'https://fixture.invalid',
    secretId:randomUUID(),secretKey:randomUUID(),cdnKey:randomUUID()});
  const dimensions={width:720,height:1280,channels:3 as const},pixels=Buffer.alloc(dimensions.width*dimensions.height*3);
  for(let y=0;y<dimensions.height;y++)for(let x=0;x<dimensions.width;x++){
    const i=(y*dimensions.width+x)*3;
    pixels[i]=(x*3+y)&255;pixels[i+1]=(y*7+(x>>2)*31)&255;pixels[i+2]=(x*2-y*5)&255;
  }
  const original=await sharp(pixels,{raw:dimensions}).jpeg({quality:70}).toBuffer();
  assert.ok(original.length>QIHAO_COVER_MAX_BYTES&&original.length<=300*1024);
  const legacy='qihao-sources/'+id+'.jpg',thumb='qihao-sources/'+id+'-360.jpg';
  const setCover=f.db.prepare('UPDATE qihao_sources SET cover_key=?,cover_bytes=? WHERE id=?');
  setCover.run(legacy,original.length,id);
  const objects=new Map([[legacy,original]]),reads:string[]=[];
  let writes=0;
  t.mock.method(globalThis,'fetch',async(input:string,request:RequestInit)=>{
    const key=new URL(input).pathname.slice(1);
    if(request.method==='PUT'){
      assert.equal(key,thumb);
      const headers=new Headers(request.headers),body=Buffer.from(request.body as Uint8Array);
      assert.equal(headers.get('x-cos-forbid-overwrite'),'true');
      assert.equal(headers.get('content-length'),String(body.length));
      assert.ok(!objects.has(key));
      writes++;
      objects.set(key,body);
      return new Response(null,{status:200});
    }
    reads.push(key);
    const body=objects.get(key);
    if(!body)return new Response(null,{status:404});
    return new Response(new Uint8Array(body),{headers:{'content-type':'image/jpeg','content-length':String(body.length)}});
  });
  const path='/api/qihao/sources/'+id+'/cover';
  assert.equal((await app.inject({url:path,headers:{'x-fixture-owner':'1'}})).statusCode,403);
  assert.deepEqual(reads,[]);
  const [first,parallel]=await Promise.all([app.inject(path),app.inject(path)]);
  for(const response of [first,parallel]){
    assert.equal(response.statusCode,200);
    assert.equal(response.headers['content-type'],'image/jpeg');
    assert.equal(response.headers['cache-control'],'private, max-age=300');
    assert.match(String(response.headers.vary),/Cookie/);
    assert.deepEqual(response.rawPayload,objects.get(thumb));
  }
  const cover=first.rawPayload,{width,height,format}=await sharp(cover).metadata();
  assert.deepEqual([width,height,format],[360,640,'jpeg']);
  assert.ok(cover.length<=QIHAO_COVER_MAX_BYTES);
  assert.equal(writes,1);
  assert.deepEqual(reads,[thumb,legacy]);
  assert.deepEqual(f.db.prepare('SELECT cover_key,cover_bytes FROM qihao_sources WHERE id=?').get(id),{cover_key:thumb,cover_bytes:cover.length});
  assert.deepEqual((await app.inject(path)).rawPayload,cover);
  setCover.run(legacy,original.length,id); // The stored thumbnail survives an interruption before updating SQLite.
  assert.deepEqual((await app.inject(path)).rawPayload,cover);
  assert.deepEqual(reads,[thumb,legacy,thumb,thumb]);
  assert.equal(writes,1);
  assert.deepEqual(objects.get(legacy),original);
  t.diagnostic('旧图 720×1280，'+original.length+' 字节 → 小图 '+width+'×'+height+'，'+cover.length+' 字节');
});

test('起号自动发过滤未勾、明天、不确定结果，扫码不计数，失败两次停',async t=>{
  const f=fixture(1),app=Fastify();
  t.after(async()=>{await app.close();f.db.close();});
  const auth=async(req:any)=>{req.auth={user:f.owner,session:{id:'test-session',kind:'token',device_id:'fixture-device'}};};
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??400).send({code:err.code}));
  registerQihao(app,f.db,()=>now,auth,()=>null,undefined);
  registerWorkspace(app,f.db,readConfig({DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT,SESSION_SECRET:randomUUID()+randomUUID()}),()=>now,auth);
  const headers={[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE};
  const request=(url:string,payload?:object)=>app.inject({url,method:payload?'POST':'GET',payload,headers});
  addSources(f,5);
  planQihao(f.db,now);
  const slots=qihaoPreparations(f.db,f.owner,now,undefined,true);
  const videos:string[]=[];
  for(const slot of slots){
    const response=await request('/api/workspace/files',{origin:'folder',files:[{
      fileKey:'qihao:'+slot.id,filename:'fake.mp4',traffic:true,qihao:{slotId:slot.id,sourceId:slot.sourceId},
    }]});
    assert.equal(response.statusCode,200);
    videos.push(response.json().accepted[0]);
  }
  const ready=async()=>((await request('/api/qihao/auto-ready')).json().items as {id:string}[]).map(s=>s.id);
  assert.deepEqual(await ready(),[]);
  updateQihaoTalent(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,selected:f.accounts,autoPublish:f.accounts});
  assert.deepEqual(await ready(),slots.slice(0,2).map(s=>s.id));
  const create=(index:number)=>request('/api/workspace/publish-jobs',{qihaoAuto:1,qihaoPreparation:1,requestId:randomUUID(),items:[{
    accountId:f.accounts[0],videoId:videos[index],scheduledAt:null,description:'文案',productLink:null,productName:'',isOriginal:true,
  }]});
  assert.equal((await create(2)).statusCode,409);
  const set=async(index:number,result:string,message:string)=>{
    const response=await create(index);assert.equal(response.statusCode,200,response.body);
    const {id}=response.json().items[0];
    f.db.prepare('UPDATE publish_items SET result=?,message=?,not_started=? WHERE id=?').run(result,message,Number(result==='failed'),id);
  };
  await set(0,'failed','要扫码');
  assert.equal(f.page()[0].accounts[0].slots[0]?.publishState,'login');
  const notice='/api/qihao/auto-login-notice',accountId=f.accounts[0];
  assert.deepEqual((await request(notice,{accountId})).json(),{notify:true});
  assert.deepEqual((await request(notice,{accountId})).json(),{notify:false});
  assert.deepEqual(await ready(),slots.slice(0,2).map(s=>s.id));
  await set(0,'failed','假失败一次');
  await set(1,'uncertain','需核对');
  assert.deepEqual(await ready(),[slots[0].id]);
  await set(0,'failed','假失败两次');
  assert.deepEqual(await ready(),[]);
  assert.equal(f.page()[0].accounts[0].slots[0]?.reason,'假失败两次');
});

test('待核对的起号格收到迟到没开始仍不能自动再建单，原单可以接回已发结果',async t=>{
  const f=fixture(1),app=Fastify();
  t.after(async()=>{await app.close();f.db.close();});
  const auth=async(req:any)=>{req.auth={user:f.owner,session:{id:'test-session',kind:'token',device_id:'fixture-device'}};};
  app.setErrorHandler((err:any,_req,reply)=>reply.code(err.status??400).send({code:err.code}));
  registerQihao(app,f.db,()=>now,auth,()=>null,undefined);
  registerWorkspace(app,f.db,readConfig({DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT,SESSION_SECRET:randomUUID()+randomUUID()}),()=>now,auth);
  const request=(url:string,payload?:object)=>app.inject({url,method:payload?'POST':'GET',payload,headers:{[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE}});
  addSources(f,5);
  planQihao(f.db,now);
  updateQihaoTalent(f.db,f.leader,now,{groupId:'g1',talentId:f.talent,selected:f.accounts,autoPublish:f.accounts});
  const slot=qihaoPreparations(f.db,f.owner,now,undefined,true)[0];
  const registration=await request('/api/workspace/files',{origin:'folder',files:[{
    fileKey:'qihao:'+slot.id,filename:'fake.mp4',traffic:true,qihao:{slotId:slot.id,sourceId:slot.sourceId},
  }]});
  assert.equal(registration.statusCode,200,registration.body);
  const create=()=>request('/api/workspace/publish-jobs',{qihaoAuto:1,qihaoPreparation:1,requestId:randomUUID(),items:[{
    accountId:f.accounts[0],videoId:registration.json().accepted[0],scheduledAt:null,description:'文案',productLink:null,productName:'',isOriginal:true,
  }]});
  const job=await create();
  assert.equal(job.statusCode,200,job.body);
  const {id,items:[item]}=job.json();
  const send=(data:object,eventId=randomUUID())=>request('/api/workspace/publish-jobs/'+id+'/results',{results:[{itemId:item.id,eventId,...data}]});
  const ready=async()=>((await request('/api/qihao/auto-ready')).json().items as {id:string}[]).some(s=>s.id===slot.id);
  const set=await send({result:'uncertain',message:'扫码窗口出现了发表请求，请先去视频号核对'});
  assert.equal(set.statusCode,200,set.body);
  assert.equal(await ready(),false);
  const lateEvent=randomUUID();
  const late=await send({result:'failed',notStarted:true,message:'上次没发完，已经可以重新发了'},lateEvent);
  assert.equal(late.statusCode,200,late.body);
  assert.equal(late.json().items[0].result,'failed','旧宿主需要收到原回报才能移走积压项');
  assert.equal(late.json().items[0].result_event_key,lateEvent);
  const persisted=f.db.prepare('SELECT result,not_started FROM publish_items WHERE id=?').get(item.id);
  assert.deepEqual({effective:late.json().items[0].effective_result,persisted,ready:await ready(),retry:(await create()).statusCode},
    {effective:'uncertain',persisted:{result:'uncertain',not_started:0},ready:false,retry:409});
  const recovered=await send({result:'published',externalId:'fixture-work',publishedAt:now});
  assert.equal(recovered.statusCode,200,recovered.body);
  assert.equal(recovered.json().items[0].effective_result,'published');
  assert.equal(await ready(),false);
});

test('组长移出起号后，组员带旧 ETag 能收到撤掉备片的新工作台',async t=>{
  const f=fixture(1),app=Fastify();
  t.after(async()=>{await app.close();f.db.close();});
  const auth=async(req:any)=>{req.auth={user:f.owner,session:{kind:'token',device_id:'fixture-device'}};};
  registerWorkspace(app,f.db,readConfig({DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT,SESSION_SECRET:randomUUID()+randomUUID()}),()=>now,auth);
  addSources(f,5);
  planQihao(f.db,now);
  const [slot]=qihaoPreparations(f.db,f.owner,now);
  const registration=await app.inject({url:'/api/workspace/files',method:'POST',headers:{[NATIVE_AI_HEADER]:NATIVE_AI_HEADER_VALUE},payload:{origin:'folder',files:[{
    fileKey:'qihao:'+slot.id,filename:'fake.mp4',traffic:true,qihao:{slotId:slot.id,sourceId:slot.sourceId},
  }]}});
  assert.equal(registration.statusCode,200,registration.body);
  const [videoId]=registration.json().accepted;
  const poll=(tag?:string)=>app.inject({url:'/api/workspace',headers:tag?{'if-none-match':tag}:{}});
  const warm=await poll();
  assert.deepEqual(warm.json().items.map((i:any)=>i.id),[videoId]);
  assert.equal((await poll(String(warm.headers.etag))).statusCode,304);
  const original=f.db.prepare('SELECT * FROM qihao_slots WHERE id=?').get(slot.id) as Record<string,unknown>;
  removeQihaoAccount(f.db,f.leader,now,f.accounts[0]);
  const after=await poll(String(warm.headers.etag));
  assert.equal(after.statusCode,200);
  assert.deepEqual(after.json().items,[]);
  assert.equal((await poll(String(after.headers.etag))).statusCode,304);
  // Restore the slot under its existing ID to exercise the already registered file.
  const columns=Object.keys(original);
  f.db.prepare('INSERT INTO qihao_slots('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')').run(...Object.values(original));
  const added=await poll(String(after.headers.etag));
  assert.equal(added.statusCode,200);
  assert.deepEqual(added.json().items.map((i:any)=>i.id),[videoId]);
  f.db.prepare("UPDATE qihao_slots SET status='missed' WHERE id=?").run(slot.id);
  const missed=await poll(String(added.headers.etag));
  assert.equal(missed.statusCode,200);
  assert.deepEqual(missed.json().items,[]);
});
