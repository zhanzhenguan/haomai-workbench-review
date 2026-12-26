import {afterEach,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {audit,createSession} from '../../src/server/auth/auth';
import {testOutput} from '../helpers/test-output';

// All identities and authentication are synthetic and remain in memory.
const stamp=Date.parse('2026-11-07T14:37:00+08:00'),minute=60_000;
let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>;
let directory:string,clock:number;
let members:{id:string;account:string;headers:Record<string,string>}[];

beforeEach(async()=>{
  clock=stamp;mkdirSync(testOutput,{recursive:true});
  directory=mkdtempSync(resolve(testOutput,'publish-unstarted-'));
  db=openDatabase(':memory:');
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:directory,MODEL_PROVIDER:'mock'});
  app=await buildApp({config,db,now:()=>clock,staticFiles:false});
  members=[0,1].map(index=>{
    const id=randomUUID(),account=randomUUID(),device='unstarted-fixture-'+index;
    db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,?,'g1','member','not-a-login-hash',0,1,?,?)")
      .run(id,'未开始夹具成员'+index,'1380099788'+index,stamp,stamp);
    db.prepare("INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,?,?,'g1',1)").run(account,'未开始夹具号'+index,id);
    const session=createSession(db,config,id,'token',stamp,device);
    db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),id,device,'1.2.22',stamp);
    return {id,account,headers:{authorization:'Bearer '+session.token,'x-device-id':device,'content-type':'application/json'}};
  });
});
afterEach(async()=>{
  await app?.close();db?.close();
  assert.ok(resolve(directory).startsWith(resolve(testOutput,'publish-unstarted-')));
  rmSync(directory,{recursive:true,force:true});
});
const post=(route:string,payload:Record<string,unknown>,who=0)=>app.inject({method:'POST',url:'/api/workspace'+route,headers:members[who].headers,payload});
const row=(id:string)=>db.prepare('SELECT * FROM publish_items WHERE id=?').get(id) as any;
const audits=()=>db.prepare("SELECT * FROM audit_logs WHERE action='publish_unstarted_recovered' ORDER BY target_id").all() as any[];

test('普通发布待核对时，1.2.41 和 1.2.42 的迟到失败都只回 ACK',async()=>{
  const job=await makeJob(), route='/publish-jobs/'+job.id+'/results';
  const send=(fields:object)=>post(route,{results:[{itemId:job.item.id,eventId:randomUUID(),...fields}]});
  const uncertain=await send({result:'uncertain',message:'先去视频号核对'});
  assert.equal(uncertain.statusCode,200,uncertain.body);
  for(const [version,fields] of [
    ['1.2.41',{result:'failed',message:'上次没发完，已经可以重新发了',notStarted:true}],
    ['1.2.42',{status:'failed',message:'上次没发完，已经可以重新发了',notStarted:true}],
  ] as const){
    db.prepare('UPDATE clients SET version=? WHERE user_id=?').run(version,members[0].id);
    const ack=await send(fields);
    assert.equal(ack.statusCode,200,ack.body);
    assert.equal(ack.json().items[0].result,'failed');
    assert.equal(ack.json().items[0].effective_result,'uncertain',version);
    assert.equal(row(job.item.id).not_started,0);
  }
  const retry=await post('/publish-jobs',{...job.plan,requestId:randomUUID()});
  assert.equal(retry.statusCode,409,retry.body);
  clock+=61*minute;
  const confirmed=await post('/publish-records/'+job.item.publication_id+'/confirm-absent',{confirmed:true});
  assert.equal(confirmed.statusCode,200,confirmed.body);
  const afterConfirmation=await post('/publish-jobs',{...job.plan,requestId:randomUUID()});
  assert.equal(afterConfirmation.statusCode,200,afterConfirmation.body);
});
async function workspace(who=0,extra:Record<string,string>={}){
  const response=await app.inject({url:'/api/workspace',headers:{...members[who].headers,...extra}});
  assert.equal(response.statusCode,200,response.body);return response;
}
async function makeJob(who=0,videoId?:string){
  if(!videoId){
    const uploaded=await post('/files',{origin:'folder',files:[{fileKey:randomUUID(),filename:'测试 发布捕获 让路 1436.mp4',product:'夹具产品',accountId:members[who].account,copy:'未开始发布夹具文案'}]},who);
    assert.equal(uploaded.statusCode,200,uploaded.body);videoId=uploaded.json().accepted[0];
  }
  const plan={requestId:randomUUID(),items:[{videoId,accountId:members[who].account,scheduledAt:null,productName:'夹具产品',productLink:null,isOriginal:true,description:'测试 发布捕获 让路 1436',shortTitle:'',aiLabel:'无需标注'}]};
  const response=await post('/publish-jobs',plan,who);
  assert.equal(response.statusCode,200,response.body);
  const job=response.json() as {id:string;items:any[]};return {...job,item:job.items[0],plan};
}
function event(videoId:string,type:string,receivedAt=stamp,occurredAt=receivedAt){
  db.prepare('INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,?,?,?,?,1)')
    .run(randomUUID(),randomUUID(),videoId,members[0].id,type,occurredAt,receivedAt,JSON.stringify({data:{}}));
}

async function makeBatch(count=41){
  const account=randomUUID();
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,'扫码超时第二号',?,'g1',1)").run(account,members[0].id);
  const uploaded=await post('/files',{origin:'folder',files:Array.from({length:count},(_,i)=>({fileKey:randomUUID(),filename:`扫码超时${i}.mp4`,product:'夹具产品',accountId:i<20?members[0].account:account,copy:'扫码超时批量夹具'}))});
  assert.equal(uploaded.statusCode,200,uploaded.body);
  const items=uploaded.json().accepted.map((videoId:string,i:number)=>({videoId,accountId:i<20?members[0].account:account,scheduledAt:null,productName:'夹具产品',productLink:null,isOriginal:true,description:'扫码超时'+i,shortTitle:'',aiLabel:'无需标注'}));
  const response=await post('/publish-jobs',{requestId:randomUUID(),items});assert.equal(response.statusCode,200,response.body);
  return {...response.json(),plan:items} as {id:string;items:any[];plan:any[]};
}

for(const fenced of [false,true])test('建单只拒绝定时错误行，跨月可准备：'+(fenced?'新宿主':'旧宿主'),async()=>{
  const uploaded=await post('/files',{origin:'folder',files:Array.from({length:4},(_,i)=>({
    fileKey:randomUUID(),filename:'定时边界'+i+'.mp4',product:'夹具产品',accountId:members[0].account,copy:'定时边界'
  }))});
  assert.equal(uploaded.statusCode,200,uploaded.body);
  const times=[null,stamp+minute-1,Date.parse('2026-12-01T09:00:00+08:00'),stamp+minute];
  const items=uploaded.json().accepted.map((videoId:string,i:number)=>({videoId,accountId:members[0].account,
    scheduledAt:times[i],productName:'夹具产品',productLink:null,isOriginal:true,description:'第'+i+'条'}));
  const made=await post('/publish-jobs',{requestId:randomUUID(),items});
  assert.equal(made.statusCode,200,made.body);
  const job=made.json(),[first,late,crossMonth,last]=job.items;
  assert.deepEqual(job.items.map((item:any)=>item.result),['pending','failed','pending','pending']);
  assert.match(late.message,/一分钟/);assert.equal(crossMonth.scheduled_at,times[2]);
  const path='/publish-jobs/'+job.id;
  const read=async(extra:Record<string,string>)=>(await app.inject({url:'/api/workspace'+path,headers:{...members[0].headers,...extra}})).json();
  assert.deepEqual((await read({})).items.map((item:any)=>item.id),[first.id,crossMonth.id,last.id]);
  assert.equal((await read({'x-haomai-request':'web'})).items.length,4);
  const native=await read({'x-haomai-publish-attempt':'1'});
  assert.equal(native.publishAttempt,1);assert.equal(native.items.length,4);
  const attemptId=randomUUID();
  for(const item of [first,crossMonth,last]){
    const response=fenced ? await post(path+'/attempt',{action:'prepare',attemptId,itemId:item.id})
      : await post(path+'/prepare',{itemId:item.id});
    assert.equal(response.statusCode,200,response.body);
  }
});

test('扫码超时：1.2.22两个号41条全无prepare，不带notStarted立即放开且整批可重发',async()=>{
  const job=await makeBatch();event(job.items[0].video_id,'scan_required');
  const response=await post('/publish-jobs/recover-unstarted',{publicationIds:job.items.map(i=>i.publication_id),message:'扫码等待超时'});
  assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(db.prepare('SELECT result,not_started,COUNT(*) count FROM publish_items WHERE job_id=? GROUP BY result,not_started').all(job.id),[{result:'failed',not_started:1,count:41}]);
  assert.equal(response.json().failed.length,41);assert.deepEqual(response.json().uncertain,[]);
  for(const item of job.items){assert.equal(row(item.id).result,'failed');assert.equal(row(item.id).not_started,1);assert.equal(row(item.id).message,'上次没发完，已经可以重新发了');}
  assert.equal(audits().length,41);
  const dto=(await workspace()).json();for(const item of job.items)assert.equal(dto.items.find((v:any)=>v.id===item.video_id).publishLock,null);
  const retry=await post('/publish-jobs',{requestId:randomUUID(),items:job.plan});assert.equal(retry.statusCode,200,retry.body);
});

const recover=(items:any[],notStarted?:boolean)=>post('/publish-jobs/recover-unstarted',{publicationIds:items.map(i=>i.publication_id),message:'扫码等待超时',...(notStarted===undefined?{}:{notStarted})});

for(const version of ['1.2.39','1.2.31'])test(version+' 连点开始后，第二次的忙回包保留首轮所有行',async()=>{
  db.prepare('UPDATE clients SET version=? WHERE user_id=?').run(version,members[0].id);
  const job=await makeBatch(2),path='/publish-jobs/'+job.id;
  const fetchJob=async()=>(await app.inject({url:'/api/workspace'+path,headers:members[0].headers})).json();
  const first=await fetchJob(),second=await fetchJob();
  assert.equal(first.items.length,2);
  const reply=await post('/publish-jobs/recover-unstarted',{
    publicationIds:second.items.map((item:any)=>item.publication_id),message:'正在处理一单，请等这单结束',
  });
  assert.deepEqual(reply.json(),{failed:[],uncertain:[]});
  assert.deepEqual((await fetchJob()).items,first.items);
  for(const item of first.items){
    assert.equal((await post(path+'/prepare',{itemId:item.id})).statusCode,200);
    const report=await post(path+'/results',{results:[{itemId:item.id,eventId:randomUUID(),result:'published'}]});
    assert.equal(report.statusCode,200);
    assert.equal(row(item.id).result,'published');
  }
});

test('改过文件：沿用宿主不带notStarted的恢复请求，准确原因存入发布单并返回，普通失败照旧', async () => {
  const changed = await makeJob(), other = await makeJob();
  const message = '这条视频文件改过了，重新从文件夹加一次再发';
  const response = await post('/publish-jobs/recover-unstarted', {publicationIds: [changed.item.publication_id], message});
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().failed[0].message, message);
  assert.equal(row(changed.item.id).message, message);
  assert.equal(row(changed.item.id).not_started, 1);
  const job = await app.inject({url: '/api/workspace/publish-jobs/' + changed.id, headers: members[0].headers});
  assert.equal(job.statusCode, 200, job.body);
  assert.equal(job.json().items[0].message, message);
  assert.doesNotMatch(job.json().items[0].message, /可以重发|可以重新发/);
  const regular = await recover(other.items);
  assert.equal(regular.json().failed[0].message, '上次没发完，已经可以重新发了');
});

test('改过文件：准确原因不能越过已开始的保护', async () => {
  const job = await makeJob();
  assert.equal((await post('/publish-jobs/' + job.id + '/prepare', {itemId: job.item.id})).statusCode, 200);
  const response = await post('/publish-jobs/recover-unstarted', {
    publicationIds: [job.item.publication_id], message: '这条视频文件改过了，重新从文件夹加一次再发',
  });
  assert.deepEqual(response.json().failed, []);
  assert.equal(row(job.item.id).result, 'uncertain');
  assert.equal(row(job.item.id).not_started, 0);
});

function guardLock(item:any,who=0){
  db.prepare("UPDATE publish_items SET result='uncertain',not_started=0,message='正在去作品列表核对；未确认前不会重复发布',updated_at=? WHERE id=?").run(clock,item.id);
  audit(db,{id:members[who].id,name:'合成成员',demo:1},'publish_recovery_needs_review',item.publication_id,{jobId:item.job_id},clock);
}
function publication(item:any,result:string,externalId:string|null=null){
  // publications stores scheduled works as published plus scheduled_at.
  db.prepare('INSERT INTO publications(id,video_id,account_id,result,is_original,client_publication_id,external_id,scheduled_at,demo,created_at) VALUES(?,?,?,?,1,?,?,?,1,?)')
    .run(randomUUID(),item.video_id,item.account_id,result==='scheduled'?'published':result,item.publication_id,externalId,result==='scheduled'?clock+minute:null,clock);
}

test('扫码超时：第二号超时，前号已prepare三条照旧锁，另38条放开',async()=>{
  const job=await makeBatch();
  for(const item of job.items.slice(0,3)){
    assert.equal((await post('/publish-jobs/'+job.id+'/prepare',{itemId:item.id})).statusCode,200);
    const result=await post('/publish-jobs/'+job.id+'/results',{results:[{itemId:item.id,eventId:randomUUID(),result:'uncertain',message:'这条已经开始过，先到视频号看一下有没有发出'}]});
    assert.equal(result.statusCode,200,result.body);
  }
  const response=await recover(job.items);assert.equal(response.json().failed.length,38);
  await workspace();clock+=11*minute;await workspace();
  for(const [i,item] of job.items.entries()){assert.equal(row(item.id).result,i<3?'uncertain':'failed');assert.equal(row(item.id).not_started,i<3?0:1);}
});

for(const kind of ['prepare','queued','publishing','publication_result','external_id','empty_external_id','published','scheduled','publication_external_id','later_job_event','later_job_publication']){
  test('恢复守卫：'+kind+'阻止即时及历史解锁，notStarted声明也不能盖过证据',async()=>{
    const job=await makeJob(),item=job.item;
    if(kind==='prepare')assert.equal((await post('/publish-jobs/'+job.id+'/prepare',{itemId:item.id})).statusCode,200);
    else if(['queued','publishing','publication_result'].includes(kind))event(item.video_id,kind,stamp,stamp-30*minute);
    else if(kind==='external_id'||kind==='empty_external_id')db.prepare('UPDATE publish_items SET external_id=? WHERE id=?').run(kind==='external_id'?'synthetic-work':'',item.id);
    else if(kind==='later_job_event'||kind==='later_job_publication'){
      db.prepare("UPDATE publish_items SET result='failed',not_started=1 WHERE id=?").run(item.id);
      clock+=minute;const next=await makeJob(0,item.video_id);
      if(kind==='later_job_event')event(item.video_id,'queued',clock,stamp-30*minute);
      else publication(next.item,'scheduled');
      db.prepare("UPDATE publish_items SET result='pending',not_started=0 WHERE id=?").run(item.id);
    }else publication(item,kind==='publication_external_id'?'uncertain':kind,kind==='publication_external_id'?'synthetic-work':null);
    const response=await recover([item],true);assert.deepEqual(response.json().failed,[]);assert.equal(row(item.id).result,'uncertain');
    const before=row(item.id);clock+=11*minute;await workspace();assert.deepEqual(row(item.id),before);assert.equal(audits().length,0);
  });
}

test('历史恢复：1436形状本机无记录，只有恢复守卫审计和scan_required，下次检查可重发',async()=>{
  const job=await makeJob();guardLock(job.item);event(job.item.video_id,'scan_required');
  clock+=minute;
  const before=row(job.item.id),dto=(await workspace()).json(),after=row(job.item.id);
  assert.equal(before.result,'uncertain');assert.equal(after.result,'failed');assert.equal(after.not_started,1);
  assert.equal(dto.items.find((i:any)=>i.id===job.item.video_id).publishLock,null);assert.equal(dto.pendingRecords.length,0);
  assert.deepEqual(JSON.parse(audits()[0].changes_json),{jobId:job.id,message:'上次没发完，已经可以重新发了',reason:'recovery_guard_never_prepared'});
  assert.equal((await post('/publish-jobs/'+job.id+'/prepare',{itemId:job.item.id})).statusCode,409);
  const retry=await post('/publish-jobs',{...job.plan,requestId:randomUUID()});assert.equal(retry.statusCode,200,retry.body);
});

test('历史恢复：同事两个号41条已被旧守卫锁住，下次工作台检查整批放开',async()=>{
  const job=await makeBatch();for(const item of job.items)guardLock(item);clock+=minute;
  const dto=(await workspace()).json();
  assert.deepEqual(db.prepare('SELECT result,not_started,COUNT(*) count FROM publish_items WHERE job_id=? GROUP BY result,not_started').all(job.id),[{result:'failed',not_started:1,count:41}]);
  for(const item of job.items)assert.equal(dto.items.find((v:any)=>v.id===item.video_id).publishLock,null);
  assert.equal(audits().length,41);
});

test('历史恢复：只碰本人、uncertain、not_started=0且有恢复守卫审计的记录',async()=>{
  const yes=await makeJob(),withoutAudit=await makeJob(),alreadyReleased=await makeJob(),failed=await makeJob(),other=await makeJob(1);
  for(const job of [yes,alreadyReleased,failed])guardLock(job.item);
  guardLock(other.item,1);
  db.prepare("UPDATE publish_items SET result='uncertain' WHERE id=?").run(withoutAudit.item.id);
  db.prepare('UPDATE publish_items SET not_started=1 WHERE id=?').run(alreadyReleased.item.id);
  db.prepare("UPDATE publish_items SET result='failed' WHERE id=?").run(failed.item.id);
  const untouched=[withoutAudit,alreadyReleased,failed,other].map(job=>row(job.item.id));
  clock+=minute;
  await workspace();assert.equal(row(yes.item.id).not_started,1);assert.equal(audits().length,1);
  for(const before of untouched)assert.deepEqual(row(before.id),before);
  await workspace(1);assert.equal(row(other.item.id).not_started,1);assert.equal(audits().length,2);
});

const isRecoveryCandidateQuery = (sql:string) =>
  sql.includes("j.created_at<? AND p.result='pending'") && sql.includes("p.result='uncertain' AND p.not_started=0");

test('历史恢复：同一用户60秒内不再查，下一分钟放开新出现的守卫记录',async()=>{
  const first=await makeJob();guardLock(first.item);clock+=minute;await workspace();assert.equal(row(first.item.id).not_started,1);
  const next=await makeJob();guardLock(next.item);const statements:string[]=[],prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>{statements.push(sql);return prepare(sql);}) as typeof db.prepare;
  clock+=59_999;await workspace();assert.equal(row(next.item.id).result,'uncertain');assert.equal(statements.filter(isRecoveryCandidateQuery).length,0);
  clock++;await workspace();assert.equal(row(next.item.id).not_started,1);
  assert.equal(statements.filter(isRecoveryCandidateQuery).length,1);assert.equal(audits().length,2);
});

for(const version of ['1.2.1','1.2.6',null,'unknown']){
  test('旧设备安全：另一电脑版本'+version+'活动，既不即时解锁，也不靠等待解开历史锁',async()=>{
    const job=await makeJob();
    db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),members[0].id,'other-computer',version,stamp-5*minute);
    assert.deepEqual((await recover([job.item])).json().failed,[]);assert.equal(row(job.item.id).result,'uncertain');
    clock+=30*24*60*minute;db.prepare('UPDATE sessions SET expires_at=?').run(clock+minute);
    await workspace();assert.equal(row(job.item.id).result,'uncertain');assert.equal(audits().length,0);
  });
}

test('旧设备安全：缺失设备版本的有效会话也拦截，旧版已升级仍按历史心跳版本拦截',async()=>{
  const job=await makeJob();
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:directory,MODEL_PROVIDER:'mock'});
  createSession(db,config,members[0].id,'token',stamp-60_000,'unknown-computer');
  assert.deepEqual((await recover([job.item])).json().failed,[]);
  const second=await makeJob();guardLock(second.item);
  db.prepare("INSERT INTO video_events(id,client_event_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,'heartbeat',?,?,?,1)")
    .run(randomUUID(),randomUUID(),members[0].id,stamp,stamp,JSON.stringify({data:{clientVersion:'1.2.6'}}));
  // Remove only the synthetic session, making the historical heartbeat the sole blocker.
  db.prepare("DELETE FROM sessions WHERE device_id='unknown-computer'").run();
  clock+=11*minute;await workspace();assert.equal(row(second.item.id).result,'uncertain');
});

test('旧设备安全：其他用户的旧设备、建单前很久的旧活动，不误拦当前新单',async()=>{
  const job=await makeJob();
  db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),members[1].id,'other-user','1.2.1',stamp);
  db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),members[0].id,'dormant-computer','1.2.6',stamp-6*minute);
  assert.equal((await recover([job.item])).json().failed.length,1);
});

for(const snapshot of [false,true]){
  test('设备版本快照：建单后版本已被覆盖，建单前现代心跳'+(snapshot?'存在才允许恢复':'缺失则保守锁住'),async()=>{
    const job=await makeJob(),client=db.prepare('SELECT id FROM clients WHERE user_id=?').get(members[0].id) as {id:string};
    clock+=minute;db.prepare('UPDATE clients SET last_seen_at=?,version=? WHERE id=?').run(clock,'1.2.24',client.id);
    if(snapshot)db.prepare("INSERT INTO video_events(id,client_event_id,user_id,client_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,'heartbeat',?,?,?,1)")
      .run(randomUUID(),randomUUID(),members[0].id,client.id,stamp-1,stamp-1,JSON.stringify({data:{clientVersion:'1.2.22'}}));
    const response=await recover([job.item]);assert.equal(response.json().failed.length,snapshot?1:0);
    assert.equal(row(job.item.id).result,snapshot?'failed':'uncertain');
    clock+=11*minute;await workspace();assert.equal(row(job.item.id).result,snapshot?'failed':'uncertain');
  });
}

function heartbeat(clientId:string|null,version:string|null,at:number){
  db.prepare("INSERT INTO video_events(id,client_event_id,user_id,client_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,'heartbeat',?,?,?,1)")
    .run(randomUUID(),randomUUID(),members[0].id,clientId,at,at,JSON.stringify({data:{clientVersion:version}}));
}

for(const [age,release] of [[5.5*minute,true],[24*60*minute,true],[24*60*minute+1,false]] as const){
  test('返修1：建单前心跳距今'+age+'毫秒，24小时内最近新版快照'+(release?'放开':'过期则锁'),async()=>{
    const job=await makeJob(),client=db.prepare('SELECT id FROM clients WHERE user_id=?').get(members[0].id) as {id:string};
    db.prepare('UPDATE clients SET last_seen_at=? WHERE id=?').run(stamp+minute,client.id);
    heartbeat(client.id,'1.2.22',stamp-age);clock=stamp+2*minute;
    assert.equal((await recover([job.item])).json().failed.length,release?1:0);
    guardLock(job.item);clock+=minute;await workspace();assert.equal(row(job.item.id).result,release?'failed':'uncertain');
  });
}

for(const latest of ['1.2.22','1.2.6',null]){
  test('返修1：只取建单前最近心跳，不以更早快照替代，最近版本='+latest,async()=>{
    const job=await makeJob(),client=db.prepare('SELECT id FROM clients WHERE user_id=?').get(members[0].id) as {id:string};
    db.prepare('UPDATE clients SET last_seen_at=? WHERE id=?').run(stamp+minute,client.id);
    heartbeat(client.id,latest==='1.2.22'?'1.2.6':'1.2.22',stamp-23*60*minute);
    heartbeat(client.id,latest,stamp-5.5*minute);clock=stamp+2*minute;
    assert.equal((await recover([job.item])).json().failed.length,latest==='1.2.22'?1:0);
  });
}

for(const source of ['client','session','heartbeat']){
  for(const [delay,release] of [[10*minute,false],[60*minute,false],[60*minute+1,true],[120*minute,true]] as const){
    test('返修1：'+source+'旧或不明设备首次活动在建单后'+delay+'毫秒，'+(release?'窗口外放开':'窗口内锁'),async()=>{
      const job=await makeJob(),at=stamp+delay;
      if(source==='client')db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),members[0].id,'late-old-device','1.2.6',at);
      else if(source==='session'){
        const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:directory,MODEL_PROVIDER:'mock'});
        createSession(db,config,members[0].id,'token',at,'late-unknown-device');
      }else heartbeat(null,'1.2.6',at);
      clock=at+minute;
      assert.equal((await recover([job.item])).json().failed.length,release?1:0);
      guardLock(job.item);clock+=minute;await workspace();assert.equal(row(job.item.id).result,release?'failed':'uncertain');
    });
  }
}

test('返修1：窗口内旧心跳不能被升级后的clients.version覆盖',async()=>{
  const job=await makeJob(),client=db.prepare('SELECT id FROM clients WHERE user_id=?').get(members[0].id) as {id:string};
  heartbeat(client.id,'1.2.22',stamp-5.5*minute);heartbeat(client.id,'1.2.6',stamp+10*minute);
  heartbeat(client.id,'1.2.24',stamp+11*minute);
  db.prepare('UPDATE clients SET version=?,last_seen_at=? WHERE id=?').run('1.2.24',stamp+11*minute,client.id);
  clock=stamp+12*minute;assert.deepEqual((await recover([job.item])).json().failed,[]);
  clock+=minute;await workspace();assert.equal(row(job.item.id).result,'uncertain');
});

test('返修1：窗内旧会话不继承两小时后才覆盖的旧版本，按建单前新版快照放开',async()=>{
  const job=await makeJob(),client=db.prepare('SELECT id,device_id FROM clients WHERE user_id=?').get(members[0].id) as {id:string;device_id:string};
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:directory,MODEL_PROVIDER:'mock'});
  createSession(db,config,members[0].id,'token',stamp,client.device_id);
  heartbeat(client.id,'1.2.22',stamp-5.5*minute);heartbeat(client.id,'1.2.6',stamp+120*minute);
  db.prepare('UPDATE clients SET version=?,last_seen_at=? WHERE id=?').run('1.2.6',stamp+120*minute,client.id);
  clock=stamp+121*minute;assert.equal((await recover([job.item])).json().failed.length,1);
  guardLock(job.item);clock+=minute;await workspace();assert.equal(row(job.item.id).result,'failed');
});

test('历史恢复：审计失败整批回滚，下一次加载可以重试',async()=>{
  const jobs=[await makeJob(),await makeJob()];for(const job of jobs)guardLock(job.item);
  clock+=minute;
  db.exec("CREATE TRIGGER reject_guard_recovery BEFORE INSERT ON audit_logs WHEN NEW.action='publish_unstarted_recovered' AND (SELECT COUNT(*) FROM audit_logs WHERE action='publish_unstarted_recovered')=1 BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
  assert.equal((await app.inject({url:'/api/workspace',headers:members[0].headers})).statusCode,500);
  for(const job of jobs)assert.equal(row(job.item.id).result,'uncertain');assert.equal(audits().length,0);
  db.exec('DROP TRIGGER reject_guard_recovery');await workspace();for(const job of jobs)assert.equal(row(job.item.id).not_started,1);assert.equal(audits().length,2);
});

test('未开始：9分钟不放，11分钟加载工作台放开、留审计、旧prepare拒绝且可以重发',async()=>{
  const job=await makeJob();clock=stamp+9*minute;
  const before=await workspace();assert.equal(row(job.item.id).result,'pending');assert.equal(audits().length,0);
  assert.equal(before.json().items.find((item:any)=>item.id===job.item.video_id).publishLock,'pending');
  clock=stamp+11*minute;
  const after=await workspace(0,{'if-none-match':String(before.headers.etag)}),released=row(job.item.id);
  assert.equal(released.result,'failed');assert.equal(released.not_started,1);assert.equal(released.updated_at,clock);
  assert.equal(released.message,'上次没发完，已经可以重新发了');
  assert.equal(after.json().pendingRecords.some((item:any)=>item.publicationId===job.item.publication_id),false);
  assert.equal(after.json().items.find((item:any)=>item.id===job.item.video_id).publishLock,null);
  assert.equal(audits().length,1);
  assert.equal(audits()[0].target_id,job.item.publication_id);assert.equal(audits()[0].actor_id,members[0].id);assert.equal(audits()[0].created_at,clock);
  assert.deepEqual(JSON.parse(audits()[0].changes_json),{jobId:job.id,message:released.message,reason:'server_never_prepared'});
  const refused=await post('/publish-jobs/'+job.id+'/prepare',{itemId:job.item.id});
  assert.equal(refused.statusCode,409);assert.equal(refused.json().code,'PUBLISH_NOT_PENDING');
  await workspace();clock+=minute;await workspace();assert.deepEqual(row(job.item.id),released);assert.equal(audits().length,1);
  const retry=await post('/publish-jobs',{...job.plan,requestId:randomUUID()});
  assert.equal(retry.statusCode,200,retry.body);assert.notEqual(retry.json().id,job.id);
});

test('未开始：恰好10分钟仍pending，下一分钟再检查才放开',async()=>{
  const job=await makeJob();clock=stamp+10*minute;await workspace();assert.equal(row(job.item.id).result,'pending');
  clock+=minute;await workspace();assert.equal(row(job.item.id).not_started,1);
});

test('未开始：报备是永久拦截，超过10分钟也不放开',async()=>{
  const job=await makeJob();
  const prepared=await post('/publish-jobs/'+job.id+'/prepare',{itemId:job.item.id});assert.equal(prepared.statusCode,200,prepared.body);
  clock=stamp+11*minute;await workspace();assert.equal(row(job.item.id).result,'pending');assert.equal(audits().length,0);
});

for(const type of ['queued','publishing','publication_result']){
  test('未开始：'+type+'按收到时间拦截，包括发生时间早于建单的迟到事件',async()=>{
    const job=await makeJob();event(job.item.video_id,type,stamp,stamp-30*minute);
    clock=stamp+11*minute;await workspace();assert.equal(row(job.item.id).result,'pending');assert.equal(audits().length,0);
  });
}

test('未开始：external_id非NULL不放开，空字符串也不放开',async()=>{
  const jobs=[await makeJob(),await makeJob()];
  for(const [index,job] of jobs.entries())db.prepare('UPDATE publish_items SET external_id=? WHERE id=?').run(index?'':'synthetic-work',job.item.id);
  clock=stamp+11*minute;await workspace();for(const job of jobs)assert.equal(row(job.item.id).result,'pending');assert.equal(audits().length,0);
});

test('未开始：同一视频旧发布单的事件和报备不锁住新单',async()=>{
  const old=await makeJob();
  for(const type of ['queued','publishing','publication_result'])event(old.item.video_id,type,stamp,stamp+60*minute);
  const prepared=await post('/publish-jobs/'+old.id+'/prepare',{itemId:old.item.id});assert.equal(prepared.statusCode,200);
  db.prepare("UPDATE publish_items SET result='failed',not_started=1 WHERE id=?").run(old.item.id);
  clock=stamp+minute;const next=await makeJob(0,old.item.video_id);
  clock+=11*minute;await workspace();assert.equal(row(next.item.id).not_started,1);assert.equal(audits().length,1);
  assert.equal(audits()[0].target_id,next.item.publication_id);
});

test('未开始：同视频的无关事件不拦截；同组别人的条目等本人加载才恢复',async()=>{
  const mine=await makeJob(),other=await makeJob(1);event(mine.item.video_id,'metadata_updated');
  clock=stamp+11*minute;await workspace();assert.equal(row(mine.item.id).result,'failed');assert.equal(row(other.item.id).result,'pending');
  assert.equal(audits().length,1);await workspace(1);assert.equal(row(other.item.id).result,'failed');assert.equal(audits().length,2);
});

test('未开始：failed、uncertain、published、scheduled保持原样',async()=>{
  const jobs=[];
  for(const result of ['failed','uncertain','published','scheduled']){
    const job=await makeJob();db.prepare('UPDATE publish_items SET result=?,scheduled_at=? WHERE id=?').run(result,stamp+24*60*minute,job.item.id);
    jobs.push({id:job.item.id,before:row(job.item.id)});
  }
  clock=stamp+11*minute;await workspace();for(const job of jobs)assert.deepEqual(row(job.id),job.before);assert.equal(audits().length,0);
});

test('未开始：每人每分钟最多查询一次，实际恢复SQL均走现有索引',async()=>{
  const job=await makeJob();clock=stamp+11*minute;
  const statements:string[]=[],prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>{statements.push(sql);return prepare(sql);}) as typeof db.prepare;
  await workspace();
  const candidate=statements.find(isRecoveryCandidateQuery);
  assert.ok(candidate);assert.equal(row(job.item.id).not_started,1);
  const plan=prepare('EXPLAIN QUERY PLAN '+candidate).all(members[0].id,clock-10*minute) as any[];
  assert.ok(plan.some(row=>/SEARCH j USING INDEX.*\(user_id=\?\)/.test(row.detail)),JSON.stringify(plan));
  assert.ok(plan.some(row=>/SEARCH p USING INDEX.*\(job_id=\?\)/.test(row.detail)),JSON.stringify(plan));
  for(const [fragment,args,index] of [
    ["target_id=? AND action='publish_prepared'",[job.item.publication_id],'publication_review_audit'],
    ["video_id=? AND received_at>=?",[job.item.video_id,stamp],'events_video_time'],
  ] as const){
    const sql=statements.find(sql=>sql.includes(fragment));assert.ok(sql);
    const details=prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as any[];
    assert.ok(details.some(row=>row.detail.includes(index)),JSON.stringify(details));assert.ok(details.every(row=>!/^SCAN /.test(row.detail)),JSON.stringify(details));
  }
  statements.length=0;
  for(let count=0;count<3;count++){clock+=15_000;await workspace();}
  assert.equal(statements.filter(isRecoveryCandidateQuery).length,0);
  clock+=15_000;await workspace();assert.equal(statements.filter(isRecoveryCandidateQuery).length,1);
});

test('未开始：批量恢复和审计同事务，写审计失败整批回滚且能重试',async()=>{
  const jobs=[await makeJob(),await makeJob()];clock=stamp+11*minute;
  db.exec("CREATE TRIGGER reject_unstarted_audit BEFORE INSERT ON audit_logs WHEN NEW.action='publish_unstarted_recovered' AND (SELECT COUNT(*) FROM audit_logs WHERE action='publish_unstarted_recovered')=1 BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
  const failed=await app.inject({url:'/api/workspace',headers:members[0].headers});assert.equal(failed.statusCode,500);
  for(const job of jobs)assert.equal(row(job.item.id).result,'pending');assert.equal(audits().length,0);
  db.exec('DROP TRIGGER reject_unstarted_audit');await workspace();
  for(const job of jobs)assert.equal(row(job.item.id).not_started,1);assert.equal(audits().length,2);
});
