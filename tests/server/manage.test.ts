import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import sharp from 'sharp';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,COOKIE,getUser,DAY} from '../../src/server/auth/auth';
import {getManage,inferredTalent} from '../../src/server/modules/library/library-manage';
import {calculateVideoData} from '../../src/server/modules/video/video-service';
import {beijingDay} from '../../src/server/utils/video-data-time';
import {adDate,adOverview} from '../../src/server/modules/ads/ads-ad-data';
import {referencedMedia} from '../../src/server/maintenance';
import {overviewFixtureNow,seedOverview} from '../helpers/overview-fixture.js';
import {manageFixture} from '../helpers/manage-fixture.js';
import {planAccountMerge,applyAccountMerge,planJson,sha256,decisionSha256} from '../../src/server/modules/account/account-merge';
import {manageMoney} from '../../src/shared/core/manage';
const allAccounts=(d:ReturnType<typeof getManage>)=>d.groups.flatMap(g=>g.talents.flatMap(t=>t.accounts));
test('管理金额：百元以下两位分、百元起取整千分位、万元起一位万，边界和大额一致',()=>{
 for(const [fen,expected] of [[0,'¥0'],[1,'¥0.01'],[9999,'¥99.99'],[10000,'¥100'],[10049,'¥100'],[10050,'¥101'],[291000,'¥2,910'],[366667,'¥3,667'],[183333,'¥1,833'],[583333,'¥5,833'],[999999,'¥10,000'],[1000000,'¥1.0万'],[1200000,'¥1.2万'],[5800000,'¥5.8万'],[100000000,'¥100.0万']] as const)assert.equal(manageMoney(fen),expected);
});
test('管理金额：零元和负零显示¥0，一分钱仍保留小数',()=>{
 assert.equal(manageMoney(0),'¥0');assert.equal(manageMoney(-0),'¥0');assert.equal(manageMoney(1),'¥0.01');assert.equal(manageMoney(-1),'¥-0.01');
});
async function fixture(groups=1,now?:number){
 const db=openDatabase(':memory:'),f=manageFixture(db,groups,42,now),dir=mkdtempSync(join(tmpdir(),'manage-'));
 let fixtureClock=f.now;
 const config=readConfig({DATA_DIR:dir,COOKIE_SECURE:'false',SESSION_SECRET:randomUUID()+randomUUID()}),app=await buildApp({db,config,now:()=>fixtureClock,staticFiles:false});
 const id=(name:string,g='g1')=>f.users.get(g+':'+name)!;
 const web=(user:string)=>({cookie:COOKIE+'='+createSession(db,config,user,'web',f.now).token});
 const bearer=(user:string)=>{const device=randomUUID();db.prepare('INSERT INTO clients(id,user_id,device_id,last_seen_at,demo) VALUES(?,?,?,?,?)').run(randomUUID(),user,device,f.now,getUser(db,user)!.demo);return {authorization:'Bearer '+createSession(db,config,user,'token',f.now,device).token,'x-device-id':device};};
 const done=async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});};
 return {db,f,app,config,id,web,bearer,dir,done,setNow:(at:number)=>{fixtureClock=at;}};
}
test('管理：管理员全公司、组长本组、小组长按实际负责人、普通组员接口拒绝，demo隔离',async()=>{
 const x=await fixture(2);try{
  const {db,f,id,app,web}=x;
  const get=async(user:string)=>app.inject({url:'/api/manage',headers:web(user)});
  const admin=await get(f.admin),leader=await get(id('周予安')),lead=await get(id('顾川')),member=await get(id('苏禾'));
  assert.equal(admin.statusCode,200);assert.equal(admin.json().total.count,84);
  assert.equal(leader.json().total.count,42);assert.deepEqual(leader.json().groups.map((g:any)=>g.id),['g1']);
  assert.equal(lead.json().total.count,17);assert.ok(allAccounts(lead.json()).every(a=>['苏禾','林知夏'].includes(a.owner.name)));
  assert.equal(member.statusCode,403);
  const account=f.accounts[0];db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(id('沈一鸣'),account);
  assert.ok(allAccounts(getManage(db,getUser(db,id('顾川'))!,f.now,{period:'day'})).some(a=>a.id===account),'登记别处，发得最多的人仍归顾川');
  db.prepare('UPDATE publish_jobs SET user_id=? WHERE id IN (SELECT job_id FROM publish_items WHERE account_id=?)').run(id('许诺'),account);
  assert.equal(allAccounts(getManage(db,getUser(db,id('顾川'))!,f.now,{period:'day'})).some(a=>a.id===account),false,'缓存失效，发布负责人换组后看不到');
  db.prepare('UPDATE accounts SET demo=0 WHERE id=?').run(account);
  assert.equal(allAccounts(getManage(db,getUser(db,f.admin)!,f.now,{period:'day'})).some(a=>a.id===account),false);
 }finally{await x.done();}
});
test('管理：成交按分求和，投产与投流小票同源，播放与数据页一致，排发座位一直是北京时间今天',async()=>{
 const x=await fixture();try{
  const {db,f}=x,actor=getUser(db,f.admin)!,d=getManage(db,actor,f.now,{period:'day'}),rows=allAccounts(d),a=rows.find(a=>a.id===f.accounts[0])!;
  assert.equal(d.salesLabel,'卖了');assert.equal(a.salesFen,1100000);assert.equal(a.capacity,5);assert.equal(a.published,1);assert.equal(a.planned,1);
  assert.equal(rows.find(a=>a.id===f.accounts[1])!.planned,1);assert.equal(rows.find(a=>a.id===f.accounts[1])!.published,1);
  assert.equal(a.roi,21);assert.equal(a.costFen,20000);assert.notEqual(a.roi,a.salesFen/a.costFen);
  const ad=adOverview(db,actor,f.now,'day');assert.equal(d.total.costFen,Math.round(ad.totals.period.cost*100));assert.equal(d.total.returnFen,Math.round(ad.totals.period.amount*100));
  const users=db.prepare('SELECT * FROM users WHERE demo=1').all() as any[],natural=calculateVideoData(db,users,f.now,true);
  for(const period of ['day','week','month'] as const){const current=getManage(db,actor,f.now,{period});for(const row of allAccounts(current)){const expected=natural.accounts.find(a=>a.id===row.id)!;assert.equal(row.plays,period==='day'?expected.yesterdayPlays:expected[period].coverage.hasValues?expected[period].plays:null);assert.equal(row.planned,rows.find(a=>a.id===row.id)!.planned);assert.equal(row.published,rows.find(a=>a.id===row.id)!.published);}}
  const custom=getManage(db,actor,f.now,{period:'day',day:adDate(f.now-DAY)});assert.equal(allAccounts(custom)[0].plays,rows[0].plays);assert.equal(custom.total.planned,d.total.planned);
  const group=d.groups[0];assert.equal(group.salesFen,group.talents.reduce((s,t)=>s+(t.salesFen??0),0));assert.equal(d.total.count,42);
 }finally{await x.done();}
});
test('管理今天：北京时间、按号组达人求和、实读零值与缺数、缓存到点更新',async()=>{
 const x=await fixture(2);try{
  const {db,f,app,web}=x,actor=getUser(db,f.admin)!,today=adDate(f.now),[a,b]=f.accounts,c=f.accounts[17],d=f.accounts[42];
  const read=(at=f.now)=>getManage(db,actor,at,{period:'today'});
  const metrics=(v:{salesFen:number|null;costFen:number|null;returnFen:number|null;roi:number|null;count:number})=>
   [v.salesFen,v.costFen,v.returnFen,v.roi,v.count];
  assert.deepEqual(metrics(read().total),[null,null,null,null,84]);
  assert.ok(read().groups.every(g=>g.salesFen===null&&g.talents.every(t=>t.salesFen===null&&t.costFen===null&&t.returnFen===null)));
  const sale=db.prepare('INSERT INTO account_sales VALUES(?,?,0,?,?,0,0,0,1)');
  sale.run(a,today,f.now,24000);sale.run(b,today,f.now,0);sale.run(c,today,f.now,30000);sale.run(d,today,f.now+100,66000);
  const ad=db.prepare(`INSERT INTO ad_video_days SELECT source,export_key,?,export_id,nickname,finder_username,product_id,
    product_name,published_at,plan_num,quota_fen,?,?,orders,net_amount_fen,net_orders,? FROM ad_video_days WHERE export_id=?`);
  ad.run(today,4000,12000,f.now,f.externalIds[0]);ad.run(today,0,0,f.now,f.externalIds[3]);
  ad.run(today,6000,18000,f.now+50,f.externalIds[42*3]);
  const response=await app.inject({url:'/api/manage?period=today',headers:web(f.admin)});
  assert.equal(response.statusCode,200);
  const overview=response.json() as ReturnType<typeof getManage>;
  assert.deepEqual([overview.period,overview.first,overview.last,overview.today],['today',today,today,today]);
  const [g1,g2]=overview.groups;
  assert.deepEqual(metrics(overview.total),[54000,4000,12000,3,84]);
  assert.deepEqual(metrics(g1),[54000,4000,12000,3,42]);
  assert.deepEqual(metrics(g2),[null,null,null,null,42]);
  assert.deepEqual(g1.talents.slice(0,2).map(t=>t.id),[f.talents[1],f.talents[0]]);
  assert.deepEqual(metrics(g1.talents[1]),[24000,4000,12000,3,17]);
  assert.deepEqual(g1.talents[1].salesCoverage,{read:2,expected:17});
  const account=(id:string)=>allAccounts(overview).find(r=>r.id===id)!;
  assert.deepEqual(metrics(account(a)),[24000,4000,12000,3,1]);
  assert.deepEqual(metrics(account(b)),[0,0,0,null,1]);
  assert.deepEqual(metrics(account(c)),[30000,null,null,null,1]);
  assert.equal(account(a).plays,null);
  assert.deepEqual(metrics(read(f.now+49).total),[54000,4000,12000,3,84]);
  assert.deepEqual(metrics(read(f.now+50).total),[54000,10000,30000,3,84]);
  assert.deepEqual(metrics(read(f.now+100).groups[1]),[66000,6000,18000,3,42]);
  db.prepare('UPDATE account_sales SET amount_fen=? WHERE account_id=? AND day=?').run(25000,a,today);
  assert.equal(read(f.now+100).total.salesFen,121000);
  const next=read(beijingDay(f.now)+DAY);
  assert.equal(next.first,adDate(f.now+DAY));assert.deepEqual(metrics(next.total),[null,null,null,null,84]);
  assert.equal((await app.inject({url:'/api/manage?period=today&day='+adDate(f.now-DAY),headers:web(f.admin)})).statusCode,400);
 }finally{await x.done();}
});
test('管理登录：取数、发布和扫码记录合并，重新成功后保留上次掉线时间',async()=>{
 const x=await fixture();try{
  const {db,f}=x,actor=getUser(db,f.admin)!,[unknown,recovered,published,merged,jobAccount,itemFailure,legacyStage]=f.accounts;
  const now=f.now,old=now-1000,opened=now-200,retried=now+100;
  const get=(at=now)=>new Map(allAccounts(getManage(db,actor,at,{period:'day'})).map(a=>[a.id,a.login]));
  for(const id of [unknown,recovered,published,merged,jobAccount,itemFailure,legacyStage]){
   db.prepare('DELETE FROM account_reads WHERE account_id=?').run(id);
   if(id!==jobAccount&&id!==itemFailure)db.prepare('DELETE FROM publish_items WHERE account_id=?').run(id);
  }
  const owner=db.prepare('SELECT user_id FROM accounts WHERE id=?').pluck();
  const reading=db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source,demo) VALUES(?,?,?,?,?,'manual',1)");
  const read=(id:string,at:number,result:string)=>reading.run(randomUUID(),id,owner.get(id),at,result);
  read(unknown,now-1,'not_logged_here');read(unknown,now-2,'failed');
  read(recovered,old,'ok');read(recovered,opened,'scan_required');read(recovered,now-1,'failed');read(recovered,retried,'ok');
  db.prepare(`INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,demo,created_at)
   VALUES(?,?,?,?,'published',1,1,?)`).run(randomUUID(),f.videos[6],published,old,old);
  const event=db.prepare('INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,?,?,?,?,1)');
  const add=(type:string,video:string,at:number,data:object={},linked=true)=>{
   const id=randomUUID(),user=db.prepare('SELECT user_id FROM videos WHERE id=?').pluck().get(video);
   event.run(randomUUID(),id,linked?video:null,user,type,at,at,JSON.stringify({type,video_id:video,data}));return id;
  };
  const login=(state:string,lastOkAt:number|null,lostAt:number|null)=>({state,lastOkAt,lostAt,expiresAt:null});
  let rows=get();
  assert.deepEqual(rows.get(unknown),login('unknown',null,null));
  assert.deepEqual(rows.get(recovered),login('lost',old,opened));
  assert.deepEqual(rows.get(published),login('ok',old,null));
  assert.deepEqual(rows.get(merged),login('unknown',null,null));
  const alias=randomUUID();
  add('publication_result',f.videos[9],opened,{accountId:alias,result:'failed',message:'要扫码'});
  assert.deepEqual(get().get(merged),login('unknown',null,null));
  db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(alias,merged,now,'测试合号');
  assert.deepEqual(get().get(merged),login('lost',null,opened));
  assert.equal(get().has(alias),false);
  const stageVideo=f.videos[12];
  db.prepare('UPDATE videos SET account_id=? WHERE id=?').run(unknown,stageVideo);
  add('scan_required',stageVideo,opened);
  add('scan_required',f.videos[18],opened,{},false);
  rows=get();
  assert.equal(rows.get(jobAccount)?.state,'lost');assert.equal(rows.get(jobAccount)?.lostAt,opened);
  assert.deepEqual(rows.get(legacyStage),login('lost',null,opened),'早到的事件只有载荷里有片子编号');
  assert.equal(rows.get(unknown)?.state,'unknown','扫码记录归发布单上的号');
  const item=db.prepare("SELECT id,video_id FROM publish_items WHERE account_id=? AND result='scheduled' LIMIT 1").get(itemFailure) as {id:string;video_id:string};
  db.prepare("UPDATE publish_items SET result='failed',message='要扫码',updated_at=? WHERE id=?").run(opened,item.id);
  assert.equal(get().get(itemFailure)?.lostAt,opened);
  const failure=add('publication_result',item.video_id,opened,{accountId:itemFailure,result:'failed',message:'要扫码'});
  db.prepare('UPDATE publish_items SET result_event_key=?,updated_at=? WHERE id=?').run(failure,now-1,item.id);
  assert.equal(get().get(itemFailure)?.lostAt,opened,'同步时间不覆盖扫码失败时间');
  db.prepare("UPDATE publish_items SET result='published',published_at=?,message='已发' WHERE id=?").run(now-10,item.id);
  assert.deepEqual(get().get(itemFailure),login('ok',now-10,opened));
  assert.deepEqual(get(retried-1).get(recovered),login('lost',old,opened));
  assert.deepEqual(get(retried).get(recovered),login('ok',retried,opened));
 }finally{await x.done();}
});
test('管理：带货两种来源、停用保留历史且当前不可发、负责人回退登记人、小组长自己负责的号',async()=>{
 const x=await fixture();try{
  const {db,f,id}=x,actor=getUser(db,f.admin)!,[a,b,c,d]=f.accounts;
  db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(f.now,a);
  db.prepare("UPDATE publish_items SET product_link=NULL WHERE account_id IN (?,?)").run(b,c);
  db.prepare("UPDATE account_stats SET extra_json='{}' WHERE account_id=?").run(b);
  db.prepare('DELETE FROM publish_items WHERE account_id=?').run(d);db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(id('顾川'),d);
  const rows=allAccounts(getManage(db,actor,f.now,{period:'day'}));assert.equal(rows.find(r=>r.id===a)?.capacity,0);assert.equal(rows.find(r=>r.id===b)?.capacity,0,'有历史成交和读数，但今天不可发');assert.ok(rows.some(r=>r.id===c),'读数商品保留带货号');
  assert.equal(rows.find(r=>r.id===d)!.owner.id,id('顾川'));assert.ok(allAccounts(getManage(db,getUser(db,id('顾川'))!,f.now,{period:'day'})).some(r=>r.id===d));
  db.prepare("UPDATE publish_items SET product_link='weixinstorehs/1' WHERE account_id=?").run(b);assert.equal(allAccounts(getManage(db,actor,f.now,{period:'day'})).find(r=>r.id===b)?.capacity,5,'发布单商品也能识别');
 }finally{await x.done();}
});
test('管理：推断至少3条且80%，按完整达人名前缀，未知标题也计分母，不写回绑定',async()=>{
 const x=await fixture();try{
  const {db,f}=x,actor=getUser(db,f.admin)!,a=f.accounts[2];db.prepare('UPDATE accounts SET talent_id=NULL WHERE id=?').run(a);
  assert.ok(allAccounts(getManage(db,actor,f.now,{period:'day'})).some(r=>r.id===a));assert.equal(db.prepare('SELECT talent_id FROM accounts WHERE id=?').pluck().get(a),null);
  const talents=f.talents.slice(0,2).map((id,i)=>({id,name:['安然','周周见'][i],avatar_key:null,thumb_key:null}));
  assert.equal(inferredTalent(['安然-产品-文案','安然-产品-文案'],talents),null);
  assert.equal(inferredTalent(['安然-产品-文案','安然-产品-文案','周周见-产品-文案'],talents),null);
  assert.equal(inferredTalent(['安然-产品-文案','安然-产品-文案','安然-产品-文案','安然-产品-文案','未知标题'],talents),talents[0].id);
  assert.equal(inferredTalent(['安然老师-产品-文案','安然老师-产品-文案','安然老师-产品-文案'],talents),null);
 }finally{await x.done();}
});
test('管理：只为符合带货条件的未绑定号取标题，最新读数写后及到点立即改变名单',async()=>{
 const x=await fixture();try{
  const {db,f}=x,actor=getUser(db,f.admin)!,[visible,hidden]=f.accounts;
  const name=db.prepare('SELECT t.name FROM accounts a JOIN library_talents t ON t.id=a.talent_id WHERE a.id=?').pluck().get(visible) as string;
  db.prepare('UPDATE accounts SET talent_id=NULL WHERE id IN (?,?)').run(visible,hidden);
  db.prepare('DELETE FROM publish_items WHERE account_id IN (?,?)').run(visible,hidden);
  db.prepare('DELETE FROM account_stats WHERE account_id IN (?,?)').run(visible,hidden);
  db.prepare('DELETE FROM account_reads WHERE account_id IN (?,?)').run(visible,hidden);
  db.prepare('DELETE FROM account_sales WHERE account_id IN (?,?)').run(visible,hidden);
  const insert=db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,captured_at,match_method,demo,extra_json) VALUES (?,?,?,?,?,?,'unmatched',1,?)");
  const stat=(account:string,index:number,cart:boolean,at:number)=>insert.run(randomUUID(),account,'manage-work-'+index,`${name}-产品-文案${index}`,f.now-10000,at,cart?' {"product":{"id":"fixture"}}':'{}');
  for(const account of [visible,hidden])for(let i=0;i<3;i++)stat(account,i,account===visible&&i===0,f.now-10000);
  const prepare=db.prepare.bind(db),scopes:unknown[][]=[];
  db.prepare=((sql:string)=>{
   const stmt=prepare(sql);
   if(sql.startsWith('SELECT s.account_id,s.external_id,s.description,s.published_at,s.captured_at ')){
    const all=stmt.all.bind(stmt);stmt.all=(...args:unknown[])=>{scopes.push(args.slice(0,-4));return all(...args);};
   }
   return stmt;
  }) as typeof db.prepare;
  const read=(at=f.now)=>new Set(allAccounts(getManage(db,actor,at,{period:'day'})).map(a=>a.id));
  assert.equal(read().has(visible),true);assert.equal(read().has(hidden),false);
  assert.ok(scopes[0]?.includes(visible));assert.ok(!scopes[0]?.includes(hidden));
  stat(hidden,0,true,f.now);assert.equal(read().has(hidden),true);
  stat(visible,0,false,f.now+100);assert.equal(read().has(visible),true);
  assert.equal(read(f.now+100).has(visible),false);assert.equal(read(f.now+100).has(hidden),true);
 }finally{await x.done();}
});
test('管理：7天作品优化红签、过期自动退下、成交缺席留空且投流卖回独立',async()=>{
 const x=await fixture();try{
  const {db,f}=x,actor=getUser(db,f.admin)!,read=()=>getManage(db,actor,f.now,{period:'day'});
  const flagged=allAccounts(read()).find(a=>a.violation)!;assert.equal(flagged.name,'周周见Zhou讲故事');
  assert.equal(allAccounts(getManage(db,actor,f.now+7*DAY,{period:'day'})).some(a=>a.violation),false);
  db.prepare('DELETE FROM account_sales').run();let d=read();assert.equal(d.salesLabel,'卖了');assert.equal(d.total.salesFen,null);assert.ok((d.total.returnFen??0)>0);
  db.prepare('INSERT INTO account_sales VALUES(?,?,1,?,0,0,0,0,1)').run(f.accounts[0],adDate(f.now-DAY),f.now);d=read();assert.equal(d.salesLabel,'卖了');assert.equal(d.total.salesFen,0);
  db.prepare('UPDATE ad_video_days SET cost_fen=0').run();assert.equal(read().total.roi,null);
 }finally{await x.done();}
});
test('成交收数：Bearer同号权限、50上限、日期边界、分整数、重报计数、final不被实时数盖掉',async()=>{
 const x=await fixture();try{
  const {db,f,id,app,bearer,web}=x,headers=bearer(id('苏禾')),sample={accountId:f.accounts[0],finderId:null,day:adDate(f.now-DAY),final:true,capturedAt:f.now,amountFen:12345,orders:3,buyers:3,refundFen:0};
  db.prepare('DELETE FROM account_sales').run();
  const post=(items:any[],h:Record<string,string>=headers)=>app.inject({method:'POST',url:'/api/ingest/account-sales',headers:h,payload:{items}});
  assert.equal((await post([sample],web(id('苏禾')))).statusCode,403);
  assert.deepEqual((await post([sample])).json(),{accepted:1,duplicates:0});assert.deepEqual((await post([sample])).json(),{accepted:0,duplicates:1});
  assert.deepEqual((await post([{...sample,final:false,capturedAt:f.now+1,amountFen:1}])).json(),{accepted:0,duplicates:1});assert.equal(db.prepare('SELECT amount_fen FROM account_sales WHERE account_id=?').pluck().get(sample.accountId),12345);
  const today={...sample,day:adDate(f.now),final:false};assert.equal((await post([today])).statusCode,200);assert.deepEqual((await post([{...today,capturedAt:f.now+1,amountFen:456}])).json(),{accepted:1,duplicates:0});
  for(const changed of [{day:adDate(f.now+DAY)},{day:adDate(f.now-32*DAY)},{day:'2026-02-30'},{amountFen:1.1},{amountFen:-1},{capturedAt:f.now+300001},{accountId:f.accounts[17]}])assert.ok((await post([{...sample,...changed}])).statusCode>=400,JSON.stringify(changed));
  assert.equal((await post(Array(51).fill(sample))).statusCode,400);
  assert.equal((await post([{...sample,day:adDate(f.now-31*DAY)}])).statusCode,200);
  assert.equal((await post([{...sample,day:adDate(f.now-2*DAY)},{...sample,accountId:f.accounts[17],day:adDate(f.now-2*DAY)}])).statusCode,403);
  assert.equal(db.prepare('SELECT 1 FROM account_sales WHERE day=?').get(adDate(f.now-2*DAY)),undefined,'整批回滚');
 }finally{await x.done();}
});
test('头像收数：缩成240、只走自家媒体、拒超大/坏图/别人号/网页会话、晚到不能覆盖、备份清理保留当前图',async()=>{
 const x=await fixture();try{
  const {db,f,id,app,bearer,web}=x,headers=bearer(id('苏禾')),bytes=await sharp({create:{width:600,height:400,channels:3,background:'#b23'}}).jpeg().toBuffer();
  const sample={accountId:f.accounts[0],finderId:null,capturedAt:f.now,contentType:'image/jpeg',dataBase64:bytes.toString('base64')};
  const post=(payload:any,h:Record<string,string>=headers)=>app.inject({method:'POST',url:'/api/ingest/account-avatar',headers:h,payload});
  assert.equal((await post(sample,web(id('苏禾')))).statusCode,403);assert.equal((await post({...sample,accountId:f.accounts[17]})).statusCode,403);
  assert.equal((await post({...sample,dataBase64:Buffer.alloc(256*1024+1).toString('base64')})).statusCode,413);
  assert.equal((await post({...sample,dataBase64:'YWJjZA=='})).statusCode,400);
  assert.deepEqual((await post(sample)).json(),{accepted:1,duplicates:0});assert.deepEqual((await post({...sample,capturedAt:f.now-1})).json(),{accepted:0,duplicates:1});
  const d=getManage(db,getUser(db,f.admin)!,f.now,{period:'day'}),a=allAccounts(d).find(a=>a.id===sample.accountId)!;assert.match(a.avatarUrl!,/^\/api\/account-avatars\//);
  assert.equal(d.groups[0].talents.find(t=>t.id===a.talentId)!.avatarUrl,a.avatarUrl);
  const image=await app.inject({url:a.avatarUrl!,headers:web(id('顾川'))});assert.equal(image.statusCode,200);const meta=await sharp(image.rawPayload).metadata();assert.equal(meta.width,240);assert.equal(meta.height,240);
  assert.ok(referencedMedia(db).has(db.prepare('SELECT avatar_filename FROM accounts WHERE id=?').pluck().get(a.id) as string));
  assert.equal((await app.inject({url:a.avatarUrl!,headers:web(id('子墨'))})).statusCode,403);
 }finally{await x.done();}
});
test('管理：三级接口不越权、删片子/删号外键和缓存完整，保留45并升级到最新迁移',async()=>{
 const x=await fixture();try{
  const {db,f,id,web,app}=x,account=f.accounts[0];assert.equal(db.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=45').pluck().get(),'account_sales_and_manage');
  assert.equal((await app.inject({url:'/api/manage/accounts/'+account,headers:web(id('苏禾'))})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/api/manage/preview',headers:web(id('苏禾')),payload:{accountId:account,externalId:f.externalIds[0]}})).statusCode,403);
  assert.equal((await app.inject({url:'/api/manage/accounts/'+f.accounts[17],headers:web(id('顾川'))})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/api/manage/preview',headers:web(id('顾川')),payload:{accountId:f.accounts[17],externalId:f.externalIds[0]}})).statusCode,403);
  const films=await app.inject({url:'/api/manage/accounts/'+account,headers:web(id('顾川'))});assert.equal(films.statusCode,200);assert.equal(films.json().films.length,3);
  db.prepare('DELETE FROM videos WHERE id=?').run(f.videos[0]);getManage(db,getUser(db,f.admin)!,f.now,{period:'day'});
  db.prepare('DELETE FROM publish_items WHERE account_id=?').run(account);db.prepare('DELETE FROM accounts WHERE id=?').run(account);
  assert.equal(db.prepare('SELECT 1 FROM account_sales WHERE account_id=?').get(account),undefined);assert.deepEqual(db.pragma('foreign_key_check'),[]);
  assert.equal(allAccounts(getManage(db,getUser(db,f.admin)!,f.now,{period:'day'})).some(a=>a.id===account),false);
 }finally{await x.done();}
});

test('管理缓存：允许的短暂时钟偏差到点即生效，不依赖再次写入',async()=>{
 const x=await fixture();try{
  const {db,f,id}=x,actor=getUser(db,f.admin)!,account=f.accounts[0],at=f.now+60000;
  db.prepare('DELETE FROM account_sales').run();
  db.prepare('INSERT INTO account_sales VALUES(?,?,1,?,99,1,1,0,1)').run(account,adDate(f.now-DAY),at);
  db.prepare('INSERT INTO channel_notifications VALUES(?,?,?,?,?,?,1)').run(randomUUID(),account,id('苏禾'),at,'{"messages":[{"text":"作品优化"}]}','future');
  const early=getManage(db,actor,f.now,{period:'day'});assert.equal(early.total.salesFen,null);assert.equal(allAccounts(early).find(a=>a.id===account)!.violation,false);
  const later=getManage(db,actor,at,{period:'day'});assert.equal(later.salesLabel,'卖了');assert.equal(allAccounts(later).find(a=>a.id===account)!.salesFen,99);assert.equal(allAccounts(later).find(a=>a.id===account)!.violation,true);
 }finally{await x.done();}
});

test('号合并：成交最终数与最新头像保留，成交外键完整',async()=>{
 const x=await fixture();try{
  const {db,f,id}=x,keep=f.accounts[0],old=randomUUID(),day=adDate(f.now-DAY);
  db.prepare('INSERT INTO accounts(id,name,user_id,group_id,talent_id,demo,avatar_filename,avatar_at) SELECT ?,name,?,group_id,talent_id,demo,?,? FROM accounts WHERE id=?').run(old,id('林知夏'),'new-avatar.jpg',f.now,keep);
  db.prepare('UPDATE account_sales SET final=0,captured_at=? WHERE account_id=?').run(f.now,keep);
  db.prepare('INSERT INTO account_sales VALUES(?,?,1,?,123,1,1,0,1)').run(old,day,f.now-100);
  const plan=planAccountMerge(db);assert.equal(plan.groups[0].keep.id,keep);applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),f.now);
  assert.equal(db.prepare('SELECT amount_fen FROM account_sales WHERE account_id=? AND day=?').pluck().get(keep,day),123);
  assert.equal(db.prepare('SELECT avatar_filename FROM accounts WHERE id=?').pluck().get(keep),'new-avatar.jpg');assert.deepEqual(db.pragma('foreign_key_check'),[]);
 }finally{await x.done();}
});

test('片子金标：按adMatches对应逐片投流卖回、合并来源、随日周月/日期切换，不分摊整号成交',async()=>{
 const x=await fixture();try{
  const {db,f,app,web}=x,[first,second,third]=f.externalIds,account=f.accounts[0];
  const add=(external:string,day:string,amount:number,source:string)=>{const row=db.prepare('SELECT * FROM ad_video_days WHERE export_id=? LIMIT 1').get(external) as Record<string,any>;const next:Record<string,any>={...row,source,day,amount_fen:amount,nickname:'名称不作为匹配凭据'};const keys=Object.keys(next);db.prepare(`INSERT INTO ad_video_days(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(k=>next[k]));};
  const read=async(q='period=day')=>{const r=await app.inject({url:'/api/manage/accounts/'+account+'?'+q,headers:web(f.admin)});assert.equal(r.statusCode,200);return r.json();};
  add(second,adDate(f.now-DAY),500000,'haitun:another-reader');
  add(third,adDate(f.now-2*DAY),1000000,'haitun:old-day');
  add(first,adDate(f.now-3*DAY),1250,'haitun:chosen-date');
  db.prepare('UPDATE account_sales SET amount_fen=99000000 WHERE account_id=?').run(account);
  db.prepare('UPDATE ad_video_days SET amount_fen=99999999 WHERE export_id=?').run(f.externalIds[3]);
  const day=await read();assert.equal(day.ranking,'ad');assert.deepEqual(day.films.map((f:any)=>f.externalId),[second,first,third]);assert.equal(day.films[0].ad.amount,5100);assert.equal(day.films[0].gold,true);assert.equal(day.films.filter((f:any)=>f.gold).length,1);assert.equal(day.account.salesFen,99000000);
  for(const p of ['week','month']){const d=await read('period='+p);assert.equal(d.films[0].externalId,third);assert.equal(d.films[0].ad.amount,10100);assert.equal(d.films[0].gold,true);}
  const chosen=await read('period=month&day='+adDate(f.now-3*DAY));assert.equal(chosen.films[0].externalId,first);assert.equal(chosen.films[0].ad.amount,12.5);
 }finally{await x.done();}
});

test('片子金标：本号选期无投流才按播放，日/周/月及14天日期同数据页读数门槛、明确昨日与累计差',async()=>{
 const x=await fixture();try{
  const {db,f,app,web,id}=x,[first,second,third]=f.externalIds,account=f.accounts[0],today=beijingDay(f.now);
  db.prepare('DELETE FROM ad_video_days WHERE export_id IN (?,?,?)').run(first,second,third);
  for(const [external,n] of [[first,10],[second,20],[third,30]] as const)db.prepare('UPDATE account_stats SET yesterday_plays=? WHERE account_id=? AND external_id=?').run(n,account,external);
  db.prepare('UPDATE account_stats SET yesterday_plays=2000 WHERE account_id=? AND external_id=? AND captured_at=?').run(account,second,today-DAY+9*3600000);
  db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=? AND external_id=?').run(f.now-20*DAY,account,third);
  for(const [day,plays] of [[today-14*DAY,0],[today-13*DAY,30000]])db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method,demo) VALUES(?,?,?,?, '旧片',?,?,?,'publication',1)").run(randomUUID(),account,f.videos[2],third,f.now-20*DAY,plays,day+9*3600000);
  const read=async(q='period=day')=>{const r=await app.inject({url:'/api/manage/accounts/'+account+'?'+q,headers:web(f.admin)});assert.equal(r.statusCode,200);return r.json();};
  const day=await read();assert.equal(day.ranking,'plays');assert.deepEqual(day.films.map((f:any)=>f.periodPlays),[30,20,10]);assert.equal(day.films[0].externalId,third);assert.equal(day.films[0].gold,true);assert.ok(day.films.every((f:any)=>!f.ad));
  const users=db.prepare('SELECT * FROM users WHERE demo=1').all() as any[],natural=calculateVideoData(db,users,f.now,true,undefined,[db.prepare('SELECT * FROM accounts WHERE id=?').get(account) as any]);
  for(const p of ['week','month']){const d=await read('period='+p);assert.equal(d.films[0].externalId,p==='week'?second:third);assert.equal(d.films.reduce((s:number,f:any)=>s+(f.periodPlays??0),0),natural.accounts[0][p as 'week'].plays);}
  const chosen=await read('period=day&day='+adDate(today-14*DAY));assert.equal(chosen.films[0].externalId,third);assert.equal(chosen.films[0].periodPlays,30000);assert.equal(chosen.films[0].gold,true);
  db.prepare('DELETE FROM account_reads WHERE account_id=? AND captured_at>=?').run(account,today);const unread=await read();assert.ok(unread.films.every((f:any)=>f.periodPlays===null&&!f.gold));
  db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source,demo) VALUES(?,?,?,?,'ok',3,'morning',1)").run(randomUUID(),account,id('苏禾'),today+9*3600000);
  db.prepare('UPDATE account_stats SET yesterday_plays=NULL WHERE account_id=? AND captured_at>=?').run(account,today);const deltas=await read(),again=calculateVideoData(db,users,f.now,true,undefined,[db.prepare('SELECT * FROM accounts WHERE id=?').get(account) as any]);for(const f of deltas.films)assert.equal(f.periodPlays,again.films.find(r=>r.externalId===f.externalId)!.yesterdayPlays);
 }finally{await x.done();}
});

test('片子金标：零回款的已有投流记录不退播放，两样零不标，同值只标一个且排序稳定',async()=>{
 const x=await fixture();try{
  const {db,f,app,web}=x,[first,second,third]=f.externalIds,account=f.accounts[0];
  const read=async()=>{const r=await app.inject({url:'/api/manage/accounts/'+account,headers:web(f.admin)});assert.equal(r.statusCode,200);return r.json();};
  db.prepare('UPDATE ad_video_days SET amount_fen=0 WHERE export_id IN (?,?,?)').run(first,second,third);let d=await read();assert.equal(d.ranking,'ad');assert.ok(d.films.some((f:any)=>f.periodPlays>0));assert.ok(d.films.every((f:any)=>!f.gold));
  db.prepare('UPDATE account_stats SET yesterday_plays=0 WHERE account_id=?').run(account);d=await read();assert.ok(d.films.every((f:any)=>!f.gold));
  db.prepare('DELETE FROM ad_video_days WHERE export_id IN (?,?,?)').run(first,second,third);d=await read();assert.equal(d.ranking,'plays');assert.ok(d.films.every((f:any)=>!f.gold&&f.periodPlays===0));
  db.prepare('UPDATE account_stats SET yesterday_plays=100 WHERE account_id=? AND external_id IN (?,?)').run(account,first,second);d=await read();assert.equal(d.films[0].externalId,first);assert.equal(d.films.filter((f:any)=>f.gold).length,1);assert.deepEqual((await read()).films.map((f:any)=>f.id),d.films.map((f:any)=>f.id));
 }finally{await x.done();}
});

test('月内有成交但最近七天不再带货的在用号，指定日和本月都计入，今天可发名单照旧',()=>{
 const db=openDatabase(':memory:'),day=86400000,at=Date.UTC(2026,10,19,2),captured=at-10*day;
 try{
 const owner=randomUUID(),acc=randomUUID(),talent=randomUUID();
 db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES(?,'组长','15000000090','leader','g1','',?,?)").run(owner,at-40*day,at);
 db.prepare("INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,'复核达人',?,?)").run(talent,at-40*day,at);
 db.prepare("INSERT INTO accounts(id,name,user_id,group_id,talent_id) VALUES(?,'月初带货号',?,'g1',?)").run(acc,owner,talent);
 db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,captured_at,plays,yesterday_plays,extra_json,match_method) VALUES(?,?,'RV','复核',?,?,200,125,?,'unmatched')").run(randomUUID(),acc,captured-day,captured,'{}');
 const date=new Date(captured-day+28800000).toISOString().slice(0,10);
 db.prepare("INSERT INTO account_sales(account_id,day,final,captured_at,amount_fen,orders,buyers,refund_fen,demo) VALUES(?,?,1,?,12500,1,1,0,0)").run(acc,date,captured);
 db.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,works,source) VALUES(?,?,?,'ok',1,'morning')").run(randomUUID(),acc,captured);
 const user=getUser(db,owner)!;
 const selected=getManage(db,user,at,{day:date,period:'day'}),month=getManage(db,user,at,{period:'month'});
 assert.equal(selected.total.salesFen,12500);assert.equal(month.total.salesFen,12500);
 assert.equal(month.total.plays,125);assert.equal(month.total.capacity,0);
 assert.deepEqual(allAccounts(month).map(a=>a.id),[acc]);
 // 登记前的回执和纯流量读数都不能让这个号进名单。
 db.prepare('UPDATE accounts SET registered_at=? WHERE id=?').run(captured,acc);
 assert.equal(allAccounts(getManage(db,user,at,{period:'month'})).length,0);
 db.prepare('DELETE FROM account_sales WHERE account_id=?').run(acc);
 db.prepare('UPDATE accounts SET registered_at=NULL WHERE id=?').run(acc);
 const traffic=getManage(db,user,at,{period:'month'});
 assert.equal(allAccounts(traffic).length,0);assert.equal(traffic.people.length,0);assert.equal(traffic.total.plays,null);
 // 先到成交回执的时间，再到下一次读数的时间；两步之间没有写库。
 db.prepare("INSERT INTO account_sales VALUES(?,?,1,?,12500,1,1,0,0)").run(acc,date,at+100);
 db.prepare('DELETE FROM account_reads WHERE account_id=?').run(acc);
 db.prepare("INSERT INTO account_reads(id,account_id,captured_at,result,works,source) VALUES(?,?,?,'ok',0,'morning')").run(randomUUID(),acc,at+200);
 assert.equal(allAccounts(getManage(db,user,at,{period:'month'})).length,0);
 const received=getManage(db,user,at+100,{period:'month'});
 assert.equal(received.total.salesFen,12500);assert.equal(received.total.plays,null);
 assert.equal(getManage(db,user,at+200,{period:'month'}).total.plays,0);
 }finally{db.close();}
});

test('本月挂过车但没成交也进历史名单，月初回看七天，今天可发单算',()=>{
 const db=openDatabase(':memory:');
 try{
  const f=manageFixture(db),user=getUser(db,f.admin)!,now=Date.parse('2026-11-30T10:00:00+08:00');
  const first=Date.parse('2026-11-01T00:00:00+08:00'),lookback=first-7*DAY;
  const [posted,scheduled,tagged,tooEarly,todayOnly]=f.accounts;
  db.prepare('DELETE FROM account_sales').run();
  db.prepare('UPDATE publish_items SET product_link=NULL').run();
  db.prepare("UPDATE account_stats SET extra_json='{}'").run();
  const setCart=db.prepare("UPDATE publish_items SET product_link='weixinstorehs/1',result=?,published_at=?,updated_at=? WHERE id=(SELECT id FROM publish_items WHERE account_id=? ORDER BY id LIMIT 1)");
  setCart.run('published',first,first,posted);
  setCart.run('scheduled',null,lookback,scheduled);
  setCart.run('published',lookback-1,lookback-1,tooEarly);
  setCart.run('published',now,now,todayOnly);
  db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,captured_at,extra_json,match_method,demo) VALUES(?,?,'today','今天才发',?,?,?,'unmatched',1)").run(randomUUID(),todayOnly,now,now,'{"product":{"id":"rv"}}');
  db.prepare("UPDATE account_stats SET extra_json=? WHERE account_id=? AND captured_at=(SELECT MAX(captured_at) FROM account_stats WHERE account_id=?)").run('{"product":{"id":"rv"}}',tagged,tagged);
  const monthly=getManage(db,user,now,{period:'month'}),rows=allAccounts(monthly);
  assert.deepEqual(rows.map(a=>a.id).sort(),[posted,scheduled,tagged,todayOnly].sort());
  for(const id of [posted,scheduled,tagged]){
   const row=rows.find(a=>a.id===id)!;
   assert.equal(row.salesFen,null);assert.ok((row.plays??0)>0);assert.equal(row.capacity,0);
  }
  const current=rows.find(a=>a.id===todayOnly)!;
  assert.equal(current.capacity,5);assert.equal(current.plays,null);assert.equal(monthly.total.count,1);
  assert.deepEqual(allAccounts(getManage(db,user,now,{period:'week'})).map(a=>a.id),[todayOnly]);
  const selected=getManage(db,user,now,{period:'day',day:'2026-11-16'});
  assert.deepEqual(allAccounts(selected).map(a=>a.id).sort(),[tagged,todayOnly].sort());
  // 后来更新过发布单也按实际发布时间满七天退出今天可发。
  setCart.run('published',now-7*DAY,now,posted);
  assert.equal(getManage(db,user,now,{period:'month'}).total.capacity,10);
  assert.equal(getManage(db,user,now+1,{period:'month'}).total.capacity,5);
 }finally{db.close();}
});

test('总览读数：合计保留零、成交读取时间、订单和佣金，小组长各层都没有佣金字段',async()=>{
 const x=await fixture(2,overviewFixtureNow);
 try{
  x.setNow(seedOverview(x.db,x.f,'live'));
  const {db,f,app,web,id}=x;
  const get=(user:string)=>app.inject({url:'/api/manage?period=today',headers:web(user)});
  const response=await get(f.admin);
  assert.equal(response.statusCode,200);
  const d=response.json() as ReturnType<typeof getManage>;
  assert.equal(d.observedAt,f.now);
  assert.deepEqual(d.groups.map(g=>g.salesReadAt),[f.now,f.now]);
  assert.equal(d.total.salesReadAt,f.now);
  assert.equal(d.total.orders,35184);
  assert.equal(d.total.commissionFen,92160000);
  assert.equal(d.total.returnFen,230400000);
  assert.equal(d.total.adPaused,false);
  const lead=await get(id('顾川'));
  assert.equal(lead.statusCode,200);
  assert.equal(lead.body.includes('"commissionFen"'),false);
  const film=await app.inject({url:'/api/manage/accounts/'+f.accounts[0]+'?period=today',headers:web(id('顾川'))});
  assert.equal(film.statusCode,200);
  assert.equal(film.body.includes('"commissionFen"'),false);
  db.prepare('UPDATE account_sales SET amount_fen=0 WHERE day=? AND account_id=?').run(adDate(f.now),f.accounts[0]);
  const zero=(await get(f.admin)).json() as ReturnType<typeof getManage>;
  assert.equal(allAccounts(zero).find(a=>a.id===f.accounts[0])?.salesFen,0);
  db.prepare('UPDATE ad_product_params SET commission=0 WHERE product=?').run('益生菌');
  assert.equal((await get(f.admin)).json().groups[0].commissionFen,0);
 }finally{await x.done();}
});

test('总览接口：只给管理员与组长，别组排行、曲线、历史读取和零点第一名均隔离',async()=>{
 const x=await fixture(2,overviewFixtureNow);
 try{
  const {db,f,app,web,id}=x;
  const get=(user:string,group='')=>app.inject({url:'/api/manage/overview?period=today'+(group?'&group='+group:''),headers:web(user)});
  x.setNow(seedOverview(db,f,'live'));
  const admin=await get(f.admin),leader=await get(id('周予安')),other=await get(id('周予安'),'g2');
  assert.equal(admin.statusCode,200);assert.equal(leader.statusCode,200);assert.equal(other.statusCode,200);
  for(const name of ['苏禾','顾川'])assert.equal((await get(id(name))).statusCode,403);
  assert.ok(admin.json().products.some((p:{name:string})=>p.name==='二组测试商品'));
  assert.deepEqual(leader.json().products.map((p:{name:string})=>p.name),['益生菌']);
  assert.ok(leader.json().films.length>0&&leader.json().films.every((r:{accountId:string})=>f.accounts.slice(0,42).includes(r.accountId)));
  assert.equal(leader.json().films[0].title,'安然-益生菌-每天照顾自');
  assert.ok(admin.json().hours[16].amount>leader.json().hours[16].amount);
  assert.ok(leader.json().hours[16].amount>0);
  assert.deepEqual([other.json().films,other.json().products,other.json().hours,other.json().previous,other.json().salesLastReadAt],[[],[],[],undefined,null]);
  x.setNow(seedOverview(db,f,'paused'));
  const paused=(await get(id('周予安'))).json(),crossPaused=(await get(id('周予安'),'g2')).json();
  assert.equal(paused.adPaused,true);
  assert.match(paused.films[0].title,/-益生菌-每天照顾自$/);
  assert.equal(paused.previous.day,'2026-11-18');
  assert.ok(paused.previous.hours[16].amount>0);
  assert.equal(crossPaused.previous,undefined);
  x.setNow(seedOverview(db,f,'midnight'));
  assert.equal((await get(id('周予安'))).json().yesterdayTop.fen,2200000);
  assert.equal((await get(f.admin,'g2')).json().yesterdayTop.fen,15400000);
  assert.equal((await get(id('周予安'),'g2')).json().yesterdayTop,undefined);
 }finally{await x.done();}
});

test('总览接口：视频号从未读、选定期间没读和有数，海豚停了、重新登录和恢复',async()=>{
 const x=await fixture(1,overviewFixtureNow);
 try{
  const {db,f,app,web}=x;
  const read=async(path:string)=>(await app.inject({url:path+'?period=today',headers:web(f.admin)})).json();
  x.setNow(seedOverview(db,f,'unread'));
  const none=await read('/api/manage/overview');
  assert.equal(none.salesLastReadAt,null);assert.equal(none.adPaused,false);assert.equal(none.adNeedLogin,false);
  assert.equal((await read('/api/manage')).total.salesFen,null);
  x.setNow(seedOverview(db,f,'past_sale'));
  assert.equal((await read('/api/manage/overview')).salesLastReadAt,f.now-1000);
  assert.equal((await read('/api/manage')).total.salesFen,null);
  x.setNow(seedOverview(db,f,'paused'));
  const paused=await read('/api/manage/overview');
  assert.equal(paused.adPaused,true);assert.equal(paused.adNeedLogin,false);
  assert.equal(paused.lastRead,Date.parse('2026-11-18T16:31:00+08:00'));
  assert.equal((await read('/api/manage')).total.adPaused,true);
  x.setNow(seedOverview(db,f,'need_login'));
  const expired=await read('/api/manage/overview');
  assert.equal(expired.adPaused,false);assert.equal(expired.adNeedLogin,true);
  x.setNow(seedOverview(db,f,'live'));
  const live=await read('/api/manage/overview');
  assert.equal(live.adPaused,false);assert.equal(live.adNeedLogin,false);
  assert.equal(live.salesLastReadAt,f.now);
  assert.equal((await read('/api/manage')).total.salesFen,12018000);
  assert.equal(live.hours.filter((h:{read:boolean})=>h.read).length,17);
 }finally{await x.done();}
});

test('总览只回找最近 14 天曲线，15 天前有数据也不给旧曲线入口',async()=>{
 const x=await fixture(1,overviewFixtureNow);
 try{
  const {db,f,app,web,id}=x;
  x.setNow(seedOverview(db,f,'paused_old'));
  const read=async()=>{
   const response=await app.inject({url:'/api/manage/overview?period=today',headers:web(id('周予安'))});
   assert.equal(response.statusCode,200);
   return response.json();
  };
  const empty=await read(),oldDay=adDate(f.now-15*DAY);
  assert.equal(empty.adPaused,true);
  assert.equal(adDate(empty.lastRead),oldDay);
  assert.equal(empty.previous,undefined);
  db.prepare('UPDATE ad_video_snaps SET day=?,read_at=read_at+? WHERE day=?').run(adDate(f.now-14*DAY),DAY,oldDay);
  const recent=await read();
  assert.equal(recent.previous.day,adDate(f.now-14*DAY));
  assert.equal(recent.previous.hours.filter((h:{read:boolean})=>h.read).length,17);
 }finally{await x.done();}
});
