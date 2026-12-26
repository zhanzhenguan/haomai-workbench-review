import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Worker} from 'node:worker_threads';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,COOKIE} from '../../src/server/auth/auth';

async function fixture(onDisk=false){
 const root=mkdtempSync(join(tmpdir(),'launcher-')),file=join(root,'fixture.sqlite'),db=openDatabase(onDisk?file:':memory:'),config=readConfig({DATA_DIR:root,COOKIE_SECURE:'false',SESSION_SECRET:randomUUID()+randomUUID()});let at=Date.parse('2026-11-15T23:59:00+08:00');
 const users=new Map<string,string>();for(const [i,[name,role,group,lead]]of [['管理员','admin',null,0],['周予安','leader','g1',0],['顾川','member','g1',1],['组员','member','g1',0],['别组长','leader','g2',0],['别小组长','member','g2',1]].entries()){
  const id=randomUUID();db.prepare('INSERT INTO users(id,name,phone,role,group_id,team_lead,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,0,?,?)').run(id,name,'1390000000'+i,role,group,lead,'',at,at);users.set(String(name),id);
 }
 const talents=new Map<string,string>();for(const name of ['青禾','安然','周周见']){const id=randomUUID();talents.set(name,id);db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(id,name,at,at);}
 const app=await buildApp({db,config,now:()=>at,staticFiles:false});
 const web=(name='管理员')=>{const s=createSession(db,config,users.get(name)!,'web',at);return {cookie:COOKIE+'='+s.token,'x-haomai-csrf':s.csrfToken,'x-haomai-request':'web'};};
 const admin=web(),call=async(method:string,path:string,payload?:any,headers:Record<string,string>=admin,ip='127.0.0.1')=>app.inject({method:method as 'POST',url:'/api/launcher'+path,payload,headers,remoteAddress:ip});
 const status=async(headers=admin)=>(await call('GET','/status',undefined,headers)).json();
 const limit=async(name:string,limitFen:number)=>(await call('PUT','/talents/'+talents.get(name)+'/limit',{limitFen}));
 const add=async(name='')=>{const added=(await call('POST','/machines',{name})).json();assert.equal(typeof added.id,'string');return added;};
 const pair=async(name:string)=>{const a=await add(name),r=await call('POST','/pair',{code:a.code,hostname:'fixture',version:'test'},{});assert.equal(r.statusCode,200);const p=r.json();return {...p,headers:{authorization:'Bearer '+p.key}};};
 const acquire=async(m:Awaited<ReturnType<typeof pair>>,names=['青禾'])=>call('POST','/lease',{action:'acquire',talents:names},m.headers);
 const plan=(talent='青禾',budgetFen=100,eventId=randomUUID())=>({eventId,talent,budgetFen,planType:'成交ROI',scheduledAt:null});
 const reserve=async(m:Awaited<ReturnType<typeof pair>>,leaseId:string,plans=[plan()])=>call('POST','/reserve',{leaseId,plans},m.headers);
 const precheck=async(m:Awaited<ReturnType<typeof pair>>,leaseId:string,budgetFen:number,talent='青禾')=>call('POST','/precheck',{leaseId,budgetFen,talent},m.headers);
 return {db,app,config,file,call,status,limit,add,pair,acquire,plan,reserve,precheck,web,talents,now:()=>at,advance:(ms:number)=>{at+=ms;},done:async()=>{await app.close();db.close();rmSync(root,{recursive:true,force:true});}};
}
async function error(response:Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['call']>>,status:number,code:string){assert.equal(response.statusCode,status);assert.equal(response.json().code,code);}

test('投放接口：10个接口成功形状、组长管理、只存摘要，状态按锁显示在投，90秒在线边界',async()=>{
 const x=await fixture();try{const a=await x.add();assert.equal(a.name,'投放电脑 1');assert.match(a.code,/^\d{6}$/);assert.equal(a.codeExpiresAt,x.now()+600000);
  const before=await x.status();assert.equal(before.machines[0].pendingCode,a.code);assert.equal(before.machines[0].online,false);
  const p=(await x.call('POST','/pair',{code:a.code,hostname:'synthetic',version:'1'},{} as any)).json();assert.equal(p.machineId,a.id);const headers={authorization:'Bearer '+p.key} as any;
  const stored=x.db.prepare('SELECT key_hash,code_hash FROM launcher_machines WHERE id=?').get(a.id) as any;assert.notEqual(stored.key_hash,p.key);assert.equal(stored.code_hash,null);
  await x.limit('青禾',500);const h=(await x.call('POST','/heartbeat',{version:'2',state:'running',runningTalents:['青禾','安然老师'],message:null},headers)).json();assert.equal(h.serverTime,x.now());assert.deepEqual(h.talents,[{name:'青禾',builtFen:0,limitFen:500}]);
  let s=await x.status();assert.deepEqual(s.unknownNames,['安然老师']);assert.deepEqual(s.machines[0].runningTalents,[]);assert.equal(s.machines[0].pendingCode,null);
  const borrowed=(await x.call('POST','/lease',{action:'acquire',talents:['青禾']},headers)).json();assert.equal(borrowed.expiresAt,x.now()+120000);
  s=await x.status();assert.deepEqual(s.machines[0].runningTalents,['青禾']);
  const plan=x.plan(),r=(await x.call('POST','/reserve',{leaseId:borrowed.leaseId,plans:[plan]},headers)).json();assert.deepEqual(r,{allowed:true,day:'2026-11-15',talents:[{name:'青禾',builtFen:100,limitFen:500}]});
  assert.deepEqual((await x.call('POST','/result',{results:[{eventId:plan.eventId,result:'confirmed'}]},headers)).json(),{ok:true});
  assert.equal((await x.call('POST','/lease',{action:'renew',leaseId:borrowed.leaseId},headers)).json().expiresAt,x.now()+120000);
  assert.deepEqual((await x.call('POST','/lease',{action:'release',leaseId:borrowed.leaseId},headers)).json(),{released:true});
  const paused=(await x.call('PUT','/control',{paused:true},x.web('周予安'))).json();assert.deepEqual(paused,{paused:true,pausedBy:'周予安',pausedAt:x.now()});
  x.advance(89999);assert.equal((await x.status()).machines[0].online,true);x.advance(1);assert.equal((await x.status()).machines[0].online,false);
  const revoked=await x.call('DELETE','/machines/'+a.id);assert.deepEqual(revoked.json(),{revokedAt:x.now()});assert.equal((await x.status()).machines.length,0);
 }finally{await x.done();}
});
test('配对：错误、过期、已用、已作废、每IP一分钟10次，状态重启仍能给原码',async()=>{
 const x=await fixture();try{const a=await x.add('A');const raw=x.db.prepare('SELECT * FROM launcher_machines WHERE id=?').get(a.id) as any;assert.ok(raw.code_hash);assert.equal(Object.values(raw).includes(a.code),false);
  for(let i=0;i<10;i++)await error(await x.call('POST','/pair',{code:'wrong',hostname:'x',version:'1'},{} as any,'10.0.0.1'),400,'CODE_INVALID');
  await error(await x.call('POST','/pair',{code:a.code,hostname:'x',version:'1'},{} as any,'10.0.0.1'),400,'CODE_INVALID');
  const valid=()=>x.call('POST','/pair',{code:a.code,hostname:'x',version:'1'},{} as any,'10.0.0.2');assert.equal((await valid()).statusCode,200);await error(await valid(),400,'CODE_INVALID');
  const b=await x.add('B');x.advance(600000);await error(await x.call('POST','/pair',{code:b.code,hostname:'x',version:'1'},{} as any),400,'CODE_INVALID');assert.equal((await x.status()).machines.find((m:any)=>m.id===b.id).pendingCode,null);
  const c=await x.add('C');await x.call('DELETE','/machines/'+c.id);await error(await x.call('POST','/pair',{code:c.code,hostname:'x',version:'1'},{} as any),400,'CODE_INVALID');
  const d=await x.add('D');const other=await buildApp({db:x.db,config:x.config,now:x.now,staticFiles:false});try{const s=await other.inject({url:'/api/launcher/status',headers:x.web()});assert.equal(s.json().machines.find((m:any)=>m.id===d.id).pendingCode,d.code);}finally{await other.close();}
  x.advance(60000);const fifth=await x.add('E');assert.equal((await x.call('POST','/pair',{code:fifth.code,hostname:'x',version:'1'},{} as any,'10.0.0.1')).statusCode,200);
 }finally{await x.done();}
});
test('权限：普通组员全部403，小组长看本组且无配对码、所有写403，跨组403，网页登录和投放员钥匙不能混用',async()=>{
 const x=await fixture();try{const a=await x.add(),writes:[string,string,unknown?][]=[['PUT','/control',{paused:true}],['PUT','/talents/'+x.talents.get('青禾')+'/limit',{limitFen:1}],['POST','/machines',{name:'x'}],['DELETE','/machines/'+a.id]];
  for(const who of ['组员','别组长','别小组长']){await error(await x.call('GET','/status',undefined,x.web(who)),403,'FORBIDDEN');for(const [method,path,payload]of writes)await error(await x.call(method,path,payload,x.web(who)),403,'FORBIDDEN');}
  const s=(await x.call('GET','/status',undefined,x.web('顾川'))).json();assert.equal(s.machines.length,1);assert.equal(s.machines[0].pendingCode,null);assert.equal(s.talents.length,3);for(const [method,path,payload]of writes)await error(await x.call(method,path,payload,x.web('顾川')),403,'FORBIDDEN');
  const m=await x.pair('A');for(const path of ['/heartbeat','/lease','/reserve','/result'])for(const headers of [{},x.web()])await error(await x.call('POST',path,{},headers as any),401,'LAUNCHER_REVOKED');
  await error(await x.call('POST','/precheck',{},{}),403,'REQUEST_HEADER_REQUIRED');
  for(const headers of [x.web(),{authorization:'Bearer invalid'}])await error(await x.call('POST','/precheck',{},headers),401,'LAUNCHER_REVOKED');
  await error(await x.call('GET','/status',undefined,m.headers),401,'UNAUTHENTICATED');await error(await x.call('DELETE','/machines/missing'),403,'FORBIDDEN');
  const session=createSession(x.db,x.config,(x.db.prepare("SELECT id FROM users WHERE role='admin'").pluck().get() as string),'token',x.now(),'synthetic');await error(await x.call('POST','/heartbeat',{}, {authorization:'Bearer '+session.token} as any),401,'LAUNCHER_REVOKED');
  const noCsrf=x.web();delete (noCsrf as any)['x-haomai-csrf'];await error(await x.call('PUT','/control',{paused:true},noCsrf),403,'CSRF');
 }finally{await x.done();}
});
test('锁：两台并发只一台借到，批量全借或全拒，120秒失效、续借丢锁、归还幂等、名字完全对应',async()=>{
 const x=await fixture();try{const a=await x.pair('A'),b=await x.pair('B'),rs=await Promise.all([x.acquire(a),x.acquire(b)]);assert.deepEqual(rs.map(r=>r.statusCode).sort(),[200,409]);const loser=rs[0].statusCode===409?a:b,winner=loser===a?b:a,lease=rs.find(r=>r.statusCode===200)!.json();
  await error(rs.find(r=>r.statusCode===409)!,409,'TALENT_BUSY');assert.deepEqual(rs.find(r=>r.statusCode===409)!.json().busy,[{name:'青禾',machineName:winner.name}]);
  await error(await x.acquire(loser,['安然','青禾']),409,'TALENT_BUSY');assert.equal(x.db.prepare('SELECT COUNT(*) FROM launcher_leases').pluck().get(),1);
  await error(await x.acquire(loser,['青禾老师']),422,'TALENT_UNKNOWN');await error(await x.acquire(loser,[' 青禾']),422,'TALENT_UNKNOWN');
  await error(await x.call('POST','/lease',{action:'renew',leaseId:lease.leaseId},loser.headers),409,'LEASE_LOST');
  x.advance(120000);await error(await x.call('POST','/lease',{action:'renew',leaseId:lease.leaseId},winner.headers),409,'LEASE_LOST');assert.equal((await x.acquire(loser)).statusCode,200);
  for(let i=0;i<2;i++)assert.deepEqual((await x.call('POST','/lease',{action:'release',leaseId:lease.leaseId},winner.headers)).json(),{released:true});
 }finally{await x.done();}
});
test('组锁：同时借不同达人只放一台，归还或到期后另一台可借',async()=>{
 const x=await fixture();try{
  const a=await x.pair('A'),b=await x.pair('B');
  const [first,second]=await Promise.all([x.acquire(a),x.acquire(b,['安然'])]);
  assert.deepEqual([first.statusCode,second.statusCode].sort(),[200,409]);
  const [winner,loser,lease,denied,held,wanted]=first.statusCode===200
   ? [a,b,first,second,'青禾','安然'] : [b,a,second,first,'安然','青禾'];
  await error(denied,409,'LOGIN_BUSY');
  assert.deepEqual(denied.json().busy,[{name:held,machineName:winner.name}]);
  assert.equal((await x.acquire(winner,['周周见'])).statusCode,200,'本机的锁不互挡');
  await x.call('POST','/lease',{action:'release',leaseId:lease.json().leaseId},winner.headers);
  const remaining=await x.acquire(loser,[wanted]);
  await error(remaining,409,'LOGIN_BUSY');
  assert.deepEqual(remaining.json().busy,[{name:'周周见',machineName:winner.name}]);
  x.advance(119999);await error(await x.acquire(loser,[wanted]),409,'LOGIN_BUSY');
  x.advance(1);assert.equal((await x.acquire(loser,[wanted])).statusCode,200);
  const released=(await x.acquire(loser,[wanted])).json();
  await x.call('POST','/lease',{action:'release',leaseId:released.leaseId},loser.headers);
  assert.equal((await x.acquire(winner,[held])).statusCode,200);
 }finally{await x.done();}
});
test('组锁：不同组互不挡，停用的电脑即使还留着锁也不挡',async()=>{
 const x=await fixture();try{
  const a=await x.pair('A'),b=await x.pair('B'),other=await x.pair('别组');
  x.db.prepare('UPDATE launcher_machines SET group_id=? WHERE id=?').run('g2',other.machineId);
  assert.equal((await x.acquire(a)).statusCode,200);
  assert.equal((await x.acquire(other,['安然'])).statusCode,200);
  await error(await x.acquire(b,['周周见']),409,'LOGIN_BUSY');
  x.db.prepare('UPDATE launcher_machines SET revoked_at=? WHERE id=?').run(x.now(),a.machineId);
  assert.equal(x.db.prepare('SELECT COUNT(*) FROM launcher_leases WHERE machine_id=?').pluck().get(a.machineId),1);
  assert.equal((await x.acquire(b,['周周见'])).statusCode,200);
 }finally{await x.done();}
});
test('预检：先全停、再验锁、再查上限，够与不够都不占额度',async()=>{
 const x=await fixture();try{
  const a=await x.pair('A'),{leaseId}=(await x.acquire(a)).json(),wrong=randomUUID();
  const plans=()=>x.db.prepare('SELECT event_id,state,result_at FROM launcher_plans ORDER BY event_id').all();
  await x.call('PUT','/control',{paused:true});
  await error(await x.precheck(a,wrong,100),423,'LAUNCHER_PAUSED');
  await x.call('PUT','/control',{paused:false});
  await error(await x.precheck(a,wrong,100),409,'LEASE_LOST');
  await error(await x.precheck(a,leaseId,100),422,'NO_LIMIT');
  assert.deepEqual(plans(),[]);
  await x.limit('青禾',300);
  const discarded=x.plan('青禾',100);
  assert.equal((await x.reserve(a,leaseId,[x.plan(),discarded])).statusCode,200);
  await x.call('POST','/result',{results:[{eventId:discarded.eventId,result:'not_submitted'}]},a.headers);
  const before=plans();
  const allowed=await x.precheck(a,leaseId,200);
  assert.equal(allowed.statusCode,200);
  assert.deepEqual(allowed.json(),{allowed:true,day:'2026-11-15',builtFen:100,limitFen:300});
  const denied=await x.precheck(a,leaseId,201);
  await error(denied,409,'DAILY_LIMIT');
  const {name,builtFen,limitFen}=denied.json();assert.deepEqual({name,builtFen,limitFen},{name:'青禾',builtFen:100,limitFen:300});
  assert.deepEqual(plans(),before);
  x.advance(900000);
  const renewed=(await x.acquire(a)).json();
  const nextDay=await x.precheck(a,renewed.leaseId,300);
  assert.deepEqual(nextDay.json(),{allowed:true,day:'2026-11-16',builtFen:0,limitFen:300});
  assert.deepEqual(plans(),before,'预检也不能把旧预占改成 unknown');
 }finally{await x.done();}
});
test('预占：并发不超上限，一分边界、批量原子、重复eventId回原收据，换电脑同达人额度合计',async()=>{
 const x=await fixture();try{const a=await x.pair('A'),b=await x.pair('B');await x.limit('青禾',100);const l=(await x.acquire(a)).json();const plans=[x.plan('青禾',60),x.plan('青禾',60)],rs=await Promise.all(plans.map(p=>x.reserve(a,l.leaseId,[p])));assert.deepEqual(rs.map(r=>r.statusCode).sort(),[200,409]);await error(rs.find(r=>r.statusCode===409)!,409,'DAILY_LIMIT');assert.equal((await x.status()).totals.builtFen,60);
  const accepted=plans[rs.findIndex(r=>r.statusCode===200)],receipt=rs.find(r=>r.statusCode===200)!.json();assert.deepEqual((await x.reserve(a,l.leaseId,[accepted])).json(),receipt);
  await x.call('POST','/lease',{action:'release',leaseId:l.leaseId},a.headers);const lb=(await x.acquire(b)).json();assert.equal((await x.reserve(b,lb.leaseId,[x.plan('青禾',40)])).statusCode,200);await error(await x.reserve(b,lb.leaseId,[x.plan('青禾',1)]),409,'DAILY_LIMIT');assert.equal((await x.status()).totals.builtFen,100);
  await error(await x.reserve(b,lb.leaseId,[accepted]),409,'LEASE_LOST');await x.limit('安然',100);const both=(await x.acquire(b,['青禾','安然'])).json();await error(await x.reserve(b,both.leaseId,[x.plan('安然',10),x.plan('青禾',1)]),409,'DAILY_LIMIT');assert.equal(x.db.prepare('SELECT COUNT(*) FROM launcher_plans').pluck().get(),2);
 }finally{await x.done();}
});
test('预占：没设上限、丢锁、未知达人、全停错误码；全停不挡结果，not_submitted退预占，首次结果不可改',async()=>{
 const x=await fixture();try{const a=await x.pair('A'),l=(await x.acquire(a)).json();await error(await x.reserve(a,l.leaseId),422,'NO_LIMIT');await x.limit('青禾',100);await error(await x.reserve(a,randomUUID()),409,'LEASE_LOST');await error(await x.reserve(a,l.leaseId,[x.plan('名字不对')]),422,'TALENT_UNKNOWN');
  const p=x.plan();assert.equal((await x.reserve(a,l.leaseId,[p])).statusCode,200);await x.call('PUT','/control',{paused:true});await error(await x.reserve(a,l.leaseId),423,'LAUNCHER_PAUSED');await error(await x.acquire(a,['安然']),423,'LAUNCHER_PAUSED');
  const report=(state:string)=>x.call('POST','/result',{results:[{eventId:p.eventId,result:state}]},a.headers);assert.equal((await report('not_submitted')).statusCode,200);assert.equal((await x.status()).totals.builtFen,0);await report('confirmed');assert.equal((await x.status()).totals.builtFen,0);assert.equal((await x.call('POST','/heartbeat',{version:'1',state:'paused',runningTalents:['青禾']},a.headers)).json().paused,true);
  await x.call('PUT','/control',{paused:false});assert.equal((await x.reserve(a,l.leaseId)).statusCode,200);
 }finally{await x.done();}
});
test('时间：15分钟预占转不明并计账，迟回结果不退；北京零点归零，旧eventId跨日仍回原收据',async()=>{
 const x=await fixture();try{const a=await x.pair('A');await x.limit('青禾',500);const l=(await x.acquire(a)).json(),p=x.plan(),first=(await x.reserve(a,l.leaseId,[p])).json();
  x.advance(59999);assert.equal((await x.status()).totals.builtFen,100);x.advance(1);assert.equal((await x.status()).totals.builtFen,0);const secondLease=(await x.acquire(a)).json();const second=x.plan('青禾',200);assert.equal((await x.reserve(a,secondLease.leaseId,[second])).json().day,'2026-11-16');assert.deepEqual((await x.reserve(a,l.leaseId,[p])).json(),first);
  x.advance(899999);let s=await x.status();assert.equal(s.talents.find((t:any)=>t.name==='青禾').unknownCount,0);x.advance(1);s=await x.status();assert.equal(s.totals.builtFen,200);assert.equal(s.talents.find((t:any)=>t.name==='青禾').unknownCount,1);
  await x.call('POST','/result',{results:[{eventId:second.eventId,result:'not_submitted'}]},a.headers);assert.equal((await x.status()).totals.builtFen,200);
  assert.deepEqual(x.db.prepare('SELECT state FROM launcher_plans ORDER BY created_at').all(),[{state:'unknown'},{state:'unknown'}]);
 }finally{await x.done();}
});
test('吊销：同事务删除所有锁，四类工作请求连坏body全部401，其他电脑马上可借',async()=>{
 const x=await fixture();try{const a=await x.pair('A'),b=await x.pair('B');await x.acquire(a,['青禾','安然']);await x.call('DELETE','/machines/'+a.machineId);assert.equal(x.db.prepare('SELECT COUNT(*) FROM launcher_leases').pluck().get(),0);for(const path of ['/heartbeat','/lease','/reserve','/result'])await error(await x.call('POST',path,{},a.headers),401,'LAUNCHER_REVOKED');assert.equal((await x.acquire(b,['青禾','安然'])).statusCode,200);
 }finally{await x.done();}
});
test('参数：非整数分、负数、批内重复、非法状态、无登录均拒绝，不写半批',async()=>{
 const x=await fixture();try{const a=await x.pair('A');for(const amount of [-1,1.1,Number.MAX_SAFE_INTEGER+1])await error(await x.limit('青禾',amount),400,'VALIDATION');await error(await x.call('PUT','/talents/missing/limit',{limitFen:10}),422,'TALENT_UNKNOWN');await error(await x.call('GET','/status',undefined,{} as any),401,'UNAUTHENTICATED');
  await x.limit('青禾',100);const l=(await x.acquire(a)).json(),p=x.plan();await error(await x.reserve(a,l.leaseId,[p,p]),400,'VALIDATION');await error(await x.reserve(a,l.leaseId,[x.plan('青禾',1.1)]),400,'VALIDATION');await error(await x.call('POST','/heartbeat',{version:'1',state:'bad',runningTalents:[]},a.headers),400,'VALIDATION');await error(await x.call('POST','/lease',{action:'bad'},a.headers),400,'VALIDATION');await error(await x.call('POST','/result',{results:[{eventId:p.eventId,result:'bad'}]},a.headers),400,'VALIDATION');await error(await x.call('POST','/machines',{name:1}),400,'VALIDATION');await error(await x.call('PUT','/control',{paused:1}),400,'VALIDATION');assert.equal(x.db.prepare('SELECT COUNT(*) FROM launcher_plans').pluck().get(),0);
 }finally{await x.done();}
});
test('真实并发：四个应用/SQLite连接同时预占只放两笔，剩余20分可用且再一分被拒',async()=>{
 const x=await fixture(true);const workers:Worker[]=[];try{const a=await x.pair('A');await x.limit('青禾',100);const lease=(await x.acquire(a)).json();
  const ready:Promise<void>[]=[],results:Promise<{status:number;code?:string}>[]=[];
  for(let i=0;i<4;i++){const worker=new Worker(new URL('../helpers/launcher-concurrent-worker.mjs',import.meta.url),{workerData:{file:x.file,config:x.config,at:x.now(),authorization:a.headers.authorization,leaseId:lease.leaseId}});workers.push(worker);ready.push(new Promise((resolve,reject)=>{worker.once('message',()=>resolve());worker.once('error',reject);}));results.push(new Promise((resolve,reject)=>{worker.on('message',m=>{if(!m.ready)resolve(m);});worker.once('error',reject);}));}
  await Promise.all(ready);for(const worker of workers)worker.postMessage('start');const rs=await Promise.all(results);assert.deepEqual(rs.map(r=>r.status).sort(),[200,200,409,409]);assert.ok(rs.filter(r=>r.status===409).every(r=>r.code==='DAILY_LIMIT'));assert.equal((await x.status()).totals.builtFen,80);assert.equal((await x.reserve(a,lease.leaseId,[x.plan('青禾',20)])).statusCode,200);await error(await x.reserve(a,lease.leaseId,[x.plan('青禾',1)]),409,'DAILY_LIMIT');
 }finally{for(const worker of workers)await worker.terminate();await x.done();}
});
