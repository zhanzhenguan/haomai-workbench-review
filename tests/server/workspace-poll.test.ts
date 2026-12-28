import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import Fastify,{type preSerializationAsyncHookHandler} from 'fastify';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../../src/server/db';
import {getUser,DAY} from '../../src/server/auth/auth';
import {readConfig} from '../../src/server/infra/config';
import {registerWorkspace} from '../../src/server/modules/workspace/workspace-workspace';
import {registerBenchmarks} from '../../src/server/modules/benchmark/benchmark-routes';
import {workspaceInputTables} from '../../src/server/migrations/workspace-poll-migration';
import {nextWorkspaceBoundary} from '../../src/server/modules/workspace/workspace-poll';
import {QUEUE_MAX_AGE} from '../../src/server/modules/review/review-backlog';
import {editingItemTab} from '../../src/shared/editing/editing-queue';
import {MainUiController} from '../../src/web/generated/MainUiController';
import {perfEnabled,setPerfEnabled} from '../../src/server/modules/perf/perf-perf';
import {reconcileBenchmarkVideos} from '../../src/server/modules/benchmark/benchmark-service';
import {createBackup,restoreBackup} from '../../src/server/maintenance';
import {pruneReviewMarks} from '../../src/server/modules/review/review-marks';

let db:ReturnType<typeof openDatabase>,app:ReturnType<typeof Fastify>,at:number,dir:string,ready:boolean;
const stamp=Date.parse('2026-11-13T12:00:00+08:00');
const put=(table:string,row:Record<string,unknown>)=>db.prepare(`INSERT INTO ${table}(${Object.keys(row)}) VALUES(${Object.keys(row).map(()=>'?')})`).run(...Object.values(row));
const poll=(tag?:string,actor='member',kind='web')=>app.inject({url:'/api/workspace',headers:{'x-actor':actor,'x-kind':kind,...(tag?{'if-none-match':tag}:{})}});
async function warm(actor='member',kind='web'){
  await poll(undefined,actor,kind);const r=await poll(undefined,actor,kind);
  assert.equal(r.statusCode,200,r.body);assert.equal((await poll(String(r.headers.etag),actor,kind)).statusCode,304);return r;
}

function queueSnapshot(id='v',state='queued',owner='member') {
  if(id!=='v') {
    put('videos',{id,line:'talk',user_id:owner,account_id:'a-'+owner,product:'产品',copy:'文案',status:'making',submitted_at:at,updated_at:at});
    put('source_files',{id:'src-'+id,video_id:id,user_id:owner,file_key:id,filename:id+'.mp4',folder_ref:'folder',origin:'folder',source_json:'{}',created_at:at});
  }
  db.prepare("UPDATE videos SET status='making',submitted_at=?,updated_at=? WHERE id=?").run(at,at,id);
  db.prepare("UPDATE source_files SET source_json=? WHERE video_id=?").run(JSON.stringify({taskId:'task-'+id,batchId:'current-batch'}),id);
  put('editing_queue_completions',{video_id:id,task_id:'task-'+id,batch_id:'current-batch',user_id:owner,making_since:at,
    kind:'draft',requested_at:at,completed_at:at,run_id:'fixture',manifest_sha256:'a'.repeat(64)});
  put('editing_queue_snapshots',{video_id:id,task_id:'task-'+id,batch_id:'current-batch',state,observed_at:at,received_at:at,making_since:at});
}

test('28 queued + 2 running agree across header, tabs, cards; awaiting import is counted once',async()=>{
  queueSnapshot();
  for(let i=1;i<30;i++)queueSnapshot('q'+i,i<28?'queued':'running');
  const dto=(await poll()).json();
  const c:any=new MainUiController();c.today=()=> '2026-11-13';c.props={theme:'light'};c.state={...c.state,items:dto.items,p:1,tab:'queued'};
  let v=c.renderVals();
  assert.equal(v.tabs.find((t:any)=>t.label==='排队').n,28);
  assert.equal(v.tabs.find((t:any)=>t.label==='正在做').n,2);
  assert.match(v.busyText,/排队 28 条.*正在做 2 条/);
  assert.match(v.figText,/排队 28 条.*正在做 2 条/);
  assert.equal(v.metas.find((m:any)=>m.label==='排队').n,28);
  assert.equal(v.cards.length,28);assert.ok(v.cards.every((card:any)=>card.tag==='排队'&&card.queueWaiting&&!card.making));
  db.prepare("UPDATE editing_queue_snapshots SET state='running' WHERE video_id='v'").run();
  let next=(await poll()).json();
  assert.equal(next.items.filter((i:any)=>editingItemTab(i)==='queued').length,27);
  assert.equal(next.items.filter((i:any)=>editingItemTab(i)==='make').length,3);
  db.prepare("UPDATE editing_queue_snapshots SET state='awaiting_import' WHERE video_id='v'").run();
  next=(await poll()).json();
  assert.equal(next.items.filter((i:any)=>editingItemTab(i)==='queued').length,27);
  assert.equal(next.items.filter((i:any)=>editingItemTab(i)==='make').length,2);
  assert.equal(next.items.filter((i:any)=>editingItemTab(i)==='jy').length,1);
  c.state={...c.state,items:next.items.filter((i:any)=>i.editingQueueState==='queued')};v=c.renderVals();
  assert.equal(v.isBusy,true);assert.match(v.busyText,/排队 27 条/);assert.doesNotMatch(v.headB,/都/);
});

test('queue snapshot insert/update/delete invalidate warm 304 without an audit side effect',async()=>{
  const before=await warm();const revision=()=> (db.prepare('SELECT revision FROM workspace_input_revision').get() as any).revision;
  const r=revision();queueSnapshot();assert.ok(revision()>r);
  const queued=await poll(String(before.headers.etag));assert.equal(queued.statusCode,200);
  assert.equal(queued.json().items[0].editingQueueState,'queued');
  assert.equal((await poll(String(queued.headers.etag))).statusCode,304);
  for(const state of ['running','awaiting_import','returned']){
    const first=await warm(),rev=revision();db.prepare('UPDATE editing_queue_snapshots SET state=?').run(state);
    assert.ok(revision()>rev);const next=await poll(String(first.headers.etag));
    assert.equal(next.statusCode,200);assert.equal(next.json().items[0].editingQueueState,state);
  }
  const first=await warm(),rev=revision();db.prepare('DELETE FROM editing_queue_snapshots').run();
  assert.ok(revision()>rev);const next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);
  assert.equal(next.json().items[0].editingQueueState,undefined);
});

test('returned has a separate tab, full reason and count; reason-only updates invalidate 304',async()=>{
  queueSnapshot('v','returned');queueSnapshot('queued','queued');queueSnapshot('running','running');
  db.prepare("UPDATE editing_queue_snapshots SET reason='视频和文案对不上，请重交' WHERE video_id='v'").run();
  const first=await warm(),dto=first.json(),item=dto.items.find((i:any)=>i.id==='v');
  assert.equal(item.editingQueueReason,'视频和文案对不上，请重交');assert.equal(item.source,'退回');
  assert.equal(editingItemTab(item),'returned');
  const c:any=new MainUiController();c.today=()=> '2026-11-13';c.props={theme:'light'};c.state={...c.state,items:dto.items,p:1,tab:'returned'};
  const v=c.renderVals();
  for(const label of ['退回','排队','正在做'])assert.equal(v.tabs.find((t:any)=>t.label===label).n,1);
  assert.match(v.busyText,/退回 1 条/);assert.equal(v.cards.length,1);assert.equal(v.cards[0].note,item.editingQueueReason);
  c.state.sheet='returned';c.state.pvId='v';assert.equal(c.renderVals().returnedReason,item.editingQueueReason);
  db.prepare("UPDATE editing_queue_snapshots SET reason='请补齐正确文案' WHERE video_id='v'").run();
  const changed=await poll(String(first.headers.etag));assert.equal(changed.statusCode,200);
  assert.equal(changed.json().items.find((i:any)=>i.id==='v').editingQueueReason,'请补齐正确文案');
});

test('no snapshot and invalid/stale/foreign/current-run mismatches retain legacy making display',async()=>{
  db.prepare("UPDATE videos SET status='making' WHERE id='v'").run();
  const legacy=(await poll()).json().items[0];assert.equal(legacy.editingQueueState,undefined);assert.equal(editingItemTab(legacy),'make');
  queueSnapshot();queueSnapshot('foreign','queued','clone');
  assert.equal((await poll()).json().items.some((i:any)=>i.id==='foreign'),false);
  assert.equal((await poll(undefined,'clone')).json().items[0].id,'foreign');
  for(const patch of [
    {task_id:'old-task'},{batch_id:'old-batch'},{making_since:at-1},{observed_at:at-1},
    {observed_at:at-QUEUE_MAX_AGE-1},{received_at:at-QUEUE_MAX_AGE-1},{observed_at:at+1},{received_at:at+1},
    ...['unknown','cancelled'].map(state=>({state})),
  ]){
    const original={task_id:'task-v',batch_id:'current-batch',making_since:at,observed_at:at,received_at:at,state:'queued',...patch};
    db.prepare('UPDATE editing_queue_snapshots SET '+Object.keys(original).map(k=>k+'=?').join(',')+" WHERE video_id='v'").run(...Object.values(original));
    const item=(await poll()).json().items[0];assert.equal(item.editingQueueState,undefined,JSON.stringify(patch));assert.equal(item.source,'正在做');
  }
  for(const [state,reason] of [['failed','剪辑没做成，需要重新处理'],['missing','队列里找不到这条任务，需要核对交件']]){
    db.prepare("UPDATE editing_queue_snapshots SET state=? WHERE video_id='v'").run(state);
    const item=(await poll()).json().items[0];
    assert.equal(item.editingQueueState,'stuck');
    assert.equal(item.editingQueueReason,reason);
    assert.equal(editingItemTab(item),'make');
  }
});

test('snapshot expiry crosses a time boundary and invalidates the fast 304',async()=>{
  queueSnapshot();at=stamp+QUEUE_MAX_AGE;const first=await warm();
  assert.equal(first.json().items[0].editingQueueState,'queued');
  assert.equal((await poll(String(first.headers.etag))).statusCode,304);
  at++;const next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);
  assert.equal(next.json().items[0].editingQueueState,undefined);
  assert.equal(next.json().items[0].source,'正在做');
});
beforeEach(async()=>{
  at=stamp;ready=false;dir=mkdtempSync(join(tmpdir(),'workspace-poll-'));db=openDatabase(':memory:');
  for(const [i,name] of ['member','team','leader','admin','clone'].entries()) {
    put('users',{id:name,name,phone:'1390000000'+i,role:['leader','admin'].includes(name)?name:'member',group_id:name==='clone'?'g2':'g1',team_lead:name==='team'?1:0,password_hash:'LOCAL_NONLOGIN',must_change_password:0,created_at:at,updated_at:at});
    put('accounts',{id:'a-'+name,name:'号-'+name,user_id:name,group_id:name==='clone'?'g2':'g1'});
  }
  put('videos',{id:'v',line:'talk',user_id:'member',account_id:'a-member',product:'产品',copy:'口播文案',status:'ready',submitted_at:at,updated_at:at});
  put('account_stats',{id:'s',account_id:'a-member',video_id:'v',external_id:'work',description:'口播文案',published_at:at-10000,captured_at:at-1000,plays:10,shares:10,match_method:'publication'});
  put('source_files',{id:'src',video_id:'v',user_id:'member',file_key:'file',filename:'产品.mp4',folder_ref:'folder',origin:'folder',source_json:'{}',created_at:at});
  put('publish_jobs',{id:'job',user_id:'member',request_id:'req',payload_hash:'hash',rename_after:0,created_at:at-1000});
  put('publish_items',{id:'item',job_id:'job',video_id:'v',account_id:'a-member',publication_id:'publication',product_name:'产品',is_original:1,description:'描述',short_title:'短标题',ai_label:'声明',result:'pending',updated_at:at});
  put('audit_logs',{id:'fence',actor_name:'member',action:'publish_prepared',target_id:'publication',changes_json:'{}',created_at:at});
  put('benchmarks',{id:'b',platform:'file',title:'对标',text:'口播文案',category:'产品',first_user_id:'member',first_group_id:'g1',created_at:at,updated_at:at});
  put('benchmark_assignments',{id:'ba',benchmark_id:'b',assignee_id:'member',actor_id:'leader',created_at:at});
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,MODEL_PROVIDER:'mock'});app=Fastify();
  const auth=async(req:any)=>{req.auth={user:getUser(db,String(req.headers['x-actor']||'member')),session:{kind:req.headers['x-kind']||'web',device_id:'fixture'}};};
  registerWorkspace(app,db,config,()=>at,auth);
  registerBenchmarks(app,db,config,()=>at,auth,auth,{settings:{ready:()=>ready}} as any);await app.ready();
});
afterEach(async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});});

test('无条件整包读取复用本人的最终 JSON，时钟更新，角色、登录类型和写入各自校验',async t=>{
  const reads:string[]=[],prepare=db.prepare.bind(db);
  t.mock.method(db,'prepare',(sql:string)=>{
    if(sql.includes('SELECT v.*,a.name account'))reads.push(sql);
    return prepare(sql);
  });
  const first=await warm();
  const count=reads.length;
  at+=10;
  for(const tag of [undefined,'W/"old-page"']){
    const hit=await poll(tag);
    assert.equal(hit.statusCode,200);assert.match(String(hit.headers['content-type']),/application\/json/);
    assert.equal(hit.headers.etag,first.headers.etag);assert.equal(hit.headers['cache-control'],'private, no-cache');
    assert.deepEqual(hit.json(),{...first.json(),now:at});
  }
  assert.equal(reads.length,count);
  await poll(undefined,'member','token');
  assert.ok(reads.length>count);
  const team=await poll(undefined,'team');
  assert.ok(team.json().items.every((v:any)=>v.id!=='v'));
  const previous=reads.length;
  db.prepare("UPDATE videos SET copy='新文案' WHERE id='v'").run();
  const changed=await poll();
  assert.equal(changed.json().items[0].script,'新文案');assert.notEqual(changed.headers.etag,first.headers.etag);
  assert.equal(reads.length,previous+1);
});

test('只改重剪关联时，旧客户端和发布前的条件读取都能看到最新的发布锁',async()=>{
  put('videos',{id:'recut',line:'talk',user_id:'member',product:'产品',copy:'重剪',status:'making',submitted_at:at,updated_at:at});
  const before=await warm();
  put('editing_recuts',{old_video_id:'v',new_video_id:'recut',task_id:'task'});
  const locked=await poll();
  assert.equal(locked.json().items.find((v:any)=>v.id==='v').publishLock,'recut');
  assert.notEqual(locked.headers.etag,before.headers.etag);
  db.prepare("UPDATE editing_recuts SET replaced_at=? WHERE old_video_id='v'").run(at);
  const unlocked=await poll(String(locked.headers.etag));
  assert.equal(unlocked.statusCode,200);
  assert.notEqual(unlocked.json().items.find((v:any)=>v.id==='v').publishLock,'recut');
});

test('多人重读同一登录的新版本只算一次，计算失败的下一位可以重试',async t=>{
  const before=await warm(),tag=String(before.headers.etag);
  let builds=0,failNext=false;
  const prepare=db.prepare.bind(db);
  t.mock.method(db,'prepare',(sql:string)=>{
    if(sql.includes('SELECT v.*,a.name account')){
      builds++;
      if(failNext){failNext=false;throw Error('测试读取失败');}
    }
    return prepare(sql);
  });
  db.prepare("UPDATE videos SET copy='并发新文案' WHERE id='v'").run();
  const reads=await Promise.all(Array.from({length:8},(_,i)=>poll(i%2?tag:undefined)));
  assert.equal(builds,1);
  for(const r of reads){assert.equal(r.statusCode,200);assert.equal(r.json().items[0].script,'并发新文案');}
  db.prepare("UPDATE videos SET copy='重试后的文案' WHERE id='v'").run();
  failNext=true;
  const retry=await Promise.all([poll(),poll()]);
  assert.deepEqual(retry.map(r=>r.statusCode).sort(),[200,500]);
  assert.equal(retry.find(r=>r.statusCode===200)!.json().items[0].script,'重试后的文案');
  assert.equal(builds,3);
});

test('review marks batch writes are personal and only invalidate that member’s workspace',async()=>{
  const write=(ids:string[],marked:boolean,actor='member',userId=actor)=>app.inject({
    method:'POST',url:'/api/workspace/review-marks',headers:{'x-actor':actor},
    payload:{userId,changes:ids.map(id=>({id,marked}))},
  });
  for(const [id,user] of [['v2','member'],['foreign','team']])
    put('videos',{id,line:'talk',user_id:user,product:'产品',copy:'文案',status:'ready',submitted_at:at,updated_at:at});
  const first=await warm(),other=await warm('team');
  const marked=await write(['v','v2','v','missing','foreign'],true);
  assert.equal(marked.statusCode,200,marked.body);
  assert.deepEqual(marked.json().ids,['v','v2']);
  const next=await poll(String(first.headers.etag));
  assert.equal(next.statusCode,200);
  assert.deepEqual(next.json().reviewMarks,marked.json());
  assert.deepEqual(next.json().reviewQueue,{
    readyIds:[],reviewed:[{id:'v',markedAt:at,submittedAt:at},{id:'v2',markedAt:at,submittedAt:at}],
    readyCount:0,reviewedCount:2,
  });
  assert.equal((await poll(String(next.headers.etag))).statusCode,304);
  assert.equal((await poll(String(other.headers.etag),'team')).statusCode,304);
  assert.deepEqual((await poll(undefined,'team')).json().reviewMarks.ids,[]);
  assert.deepEqual((await write(['v','v2'],true)).json(),marked.json());
  assert.deepEqual((await write(['v','v2'],false,'team')).json().ids,[]);
  assert.equal((await write(['v'],false,'team','member')).statusCode,403);
  assert.deepEqual((await poll()).json().reviewMarks.ids,['v','v2']);
  assert.deepEqual((await write(['v','v2'],false)).json().ids,[]);
  const unmarked=(await poll()).json();
  assert.deepEqual(unmarked.reviewMarks.ids,[]);
  assert.deepEqual(unmarked.reviewQueue,{readyIds:['v','v2'],reviewed:[],readyCount:2,reviewedCount:0});
});

test('review marks survive scheduling and are removed on publication, discard, deletion and retained for old ready videos',async()=>{
  const write=(videoIds:string[])=>app.inject({
    method:'POST',url:'/api/workspace/review-marks',
    payload:{userId:'member',changes:videoIds.map(id=>({id,marked:true}))},
  });
  for(const id of ['discard','delete','expire','direct'])
    put('videos',{id,line:'talk',user_id:'member',product:'产品',copy:'文案',status:'ready',submitted_at:at,updated_at:at});
  assert.equal((await write(['v','discard','delete','expire','direct'])).statusCode,200);
  db.prepare("UPDATE videos SET status='published',published_at=? WHERE id='direct'").run(at);
  assert.ok(!(await poll()).json().reviewMarks.ids.includes('direct'));
  db.prepare("UPDATE publish_items SET result='scheduled',scheduled_at=? WHERE id='item'").run(at+DAY);
  db.prepare("UPDATE videos SET status='published',published_at=? WHERE id='v'").run(at);
  const scheduled=await warm();
  assert.match(scheduled.json().items.find((v:any)=>v.id==='v').when,/^定时/);
  assert.ok(scheduled.json().reviewMarks.ids.includes('v'));
  db.prepare("UPDATE publish_items SET result='published' WHERE id='item'").run();
  const published=await poll(String(scheduled.headers.etag));
  assert.equal(published.statusCode,200);
  assert.equal(published.json().items.find((v:any)=>v.id==='v').st,'done');
  assert.ok(!published.json().reviewMarks.ids.includes('v'));
  db.prepare("UPDATE videos SET status='discarded' WHERE id='discard'").run();
  db.prepare("UPDATE videos SET status='ready' WHERE id='discard'").run();
  db.prepare("DELETE FROM videos WHERE id='delete'").run();
  assert.deepEqual((await write(['v','delete'])).json().ids,['expire']);
  at+=45*DAY;
  assert.equal(pruneReviewMarks(db),0);
  assert.deepEqual((await poll()).json().reviewMarks.ids,['expire']);
});

test('five identities: exact bytes, legacy ETag, and fast 304 skips DTO and benchmark queries',async()=>{
  for(const actor of ['member','team','leader','admin','clone']) {
    const first=await warm(actor),same=await poll(undefined,actor);assert.equal(same.body,first.body);
    const {now:_,...stable}=first.json();assert.equal(first.headers.etag,'W/"'+createHash('sha1').update(JSON.stringify(stable)).digest('base64url')+'"');
    const prepare=db.prepare.bind(db),seen:string[]=[];db.prepare=((sql:string)=>{seen.push(sql);return prepare(sql);}) as any;
    at+=15000;const cached=await poll(String(first.headers.etag),actor);db.prepare=prepare;
    assert.equal(cached.statusCode,304);assert.equal(cached.body,'');
    assert.ok(!seen.some(sql=>/account_stats|conversations|festivals|benchmark_assignments/.test(sql)),seen.join('\n'));
  }
});
test('unrelated work, deliveries or reads leave a workspace poll on the fast path',async()=>{
  db.prepare('DELETE FROM benchmark_assignments').run();
  put('account_stats',{id:'other-stat',account_id:'a-team',external_id:'work',description:'同组其他作品',
    published_at:at-1000,captured_at:at-1000,plays:5,match_method:'unmatched'});
  const first=await warm(),tag=String(first.headers.etag);
  put('videos',{id:'other-video',line:'talk',user_id:'team',product:'产品',status:'ready',submitted_at:at,updated_at:at});
  put('video_events',{id:'other-ready',client_event_id:'other-ready',video_id:'other-video',user_id:'team',type:'ready',
    occurred_at:at,received_at:at,payload_json:'{}'});
  put('account_stats',{id:'other-stat-new',account_id:'a-team',external_id:'work',description:'同组其他作品',
    published_at:at-1000,captured_at:at,plays:10,match_method:'unmatched'});
  put('account_reads',{id:'other-read',account_id:'a-clone',user_id:'clone',captured_at:at,result:'ok',source:'manual'});
  const prepare=db.prepare.bind(db),seen:string[]=[];
  db.prepare=((sql:string)=>{seen.push(sql);return prepare(sql);}) as any;
  try{
    assert.equal((await poll(tag)).statusCode,304);
    assert.ok(!seen.some(sql=>/SELECT v\.\*|SELECT DISTINCT v\.product/.test(sql)),seen.join('\n'));
  }finally{db.prepare=prepare;}
  assert.equal((await poll()).body,first.body);
});
test('scoped poll sees own delivery, schedule and stats and the shared account work count',async()=>{
  db.prepare('DELETE FROM benchmark_assignments').run();
  const first=await warm();
  put('video_events',{id:'my-ready',client_event_id:'my-ready',video_id:'v',user_id:'member',type:'ready',
    occurred_at:at,received_at:at,payload_json:JSON.stringify({video_id:'v'})});
  db.prepare("UPDATE publish_items SET result='scheduled',scheduled_at=? WHERE id='item'").run(at+1000);
  db.prepare("UPDATE account_stats SET plays=77 WHERE id='s'").run();
  const changed=await poll(String(first.headers.etag));
  assert.equal(changed.statusCode,200);
  assert.equal(changed.json().items[0].delivery,'video');
  assert.equal(changed.json().items[0].st,'done');
  assert.equal(changed.json().items[0].plays,'77');
  put('account_stats',{id:'new-work',account_id:'a-team',external_id:'new-work',description:'',
    published_at:at,captured_at:at,plays:1,match_method:'unmatched'});
  const next=await poll(String(changed.headers.etag));
  assert.equal(next.statusCode,200);
  assert.equal(next.json().publishAccounts.find((account:any)=>account.id==='a-team').workCount,1);
});
const mutations:[string,()=>void,(body:any)=>unknown][]=[
  ['video fields',()=>db.prepare("UPDATE videos SET copy='新文案' WHERE id='v'").run(),b=>b.items[0].script],
  ['source naming',()=>db.prepare("UPDATE source_files SET filename='新的.mp4' WHERE id='src'").run(),b=>b.items[0].file],
  ['shared account roster',()=>put('account_users',{account_id:'a-clone',user_id:'member',added_at:at}),b=>b.accounts],
  ['account name',()=>db.prepare("UPDATE accounts SET name='新号' WHERE id='a-member'").run(),b=>b.accounts],
  ['owner name',()=>db.prepare("UPDATE users SET name='新名字' WHERE id='member'").run(),b=>b.publishAccounts],
  ['account habits',()=>put('account_habits',{account_id:'a-member',is_original:0,comment_selection:1,updated_at:at}),b=>b.accounts],
  ['account merges',()=>put('account_merges',{old_id:'old-account',new_id:'a-member',merged_at:at}),b=>b.publishAccounts],
  ['account retirement',()=>db.prepare("UPDATE accounts SET retired_at=? WHERE id='a-member'").run(at),b=>b.publishAccounts],
  ['group folder',()=>db.prepare("UPDATE groups SET library_root='Z:/new' WHERE id='g1'").run(),b=>b.config],
  ['stats update without updated_at',()=>db.prepare("UPDATE account_stats SET plays=99 WHERE id='s'").run(),b=>b.items[0].plays],
  ['stats insert',()=>put('account_stats',{id:'s2',account_id:'a-member',video_id:'v',external_id:'work',description:'口播',published_at:at-10000,captured_at:at,plays:66,shares:10,match_method:'publication'}),b=>b.items[0].plays],
  ['stats delete',()=>db.prepare("DELETE FROM account_stats WHERE id='s'").run(),b=>b.items[0].plays],
  ['account read',()=>put('account_reads',{id:'read',account_id:'a-member',user_id:'member',captured_at:at,result:'scan_required',source:'manual'}),b=>b.accounts],
  ['publish item',()=>db.prepare("UPDATE publish_items SET description='新的发布文案' WHERE id='item'").run(),b=>b.pendingRecords],
  ['publication',()=>put('publications',{id:'p',video_id:'v',account_id:'a-member',published_at:at,result:'published',is_original:1,created_at:at}),b=>b.publishDay],
  ['group aliases',()=>put('product_aliases',{group_id:'g1',alias:'别名',product:'产品',updated_at:at}),b=>b.catalog],
  ['product shots',()=>put('product_shots',{id:'shot',user_id:'member',product:'新产品',name:'图',filename:'fixture.jpg',mime:'image/jpeg',bytes:10,created_at:at}),b=>b.catalog],
  ['company library from other group',()=>put('library_products',{id:'lp',name:'公司新产品',created_by:'clone',created_at:at,updated_at:at}),b=>b.catalog],
  ['product link',()=>put('product_links',{id:'link',user_id:'member',product:'产品',url:'https://example.invalid/item',product_name:'产品',added_at:at}),b=>b.links],
  ['product description',()=>put('product_descriptions',{user_id:'member',product:'产品',description:'新描述',last_success_at:at}),b=>b.descriptions],
  ['conversation',()=>put('conversations',{id:'chat',user_id:'member',source_key:'text',source_product:'产品',source_text:'原文',source_img:'',product:'产品',state_json:JSON.stringify({msgs:[],cards:[{versions:['原文']}]}),created_at:at,updated_at:at}),b=>b.chats],
  ['assignment',()=>put('assignments',{id:'assignment',video_id:'v',assignee_id:'member',created_at:at}),b=>b.assignments],
  ['benchmark assignment',()=>db.prepare("UPDATE benchmark_assignments SET note='新派单备注' WHERE id='ba'").run(),b=>b.benchmark.assigned],
  ['benchmark',()=>db.prepare("UPDATE benchmarks SET title='新对标' WHERE id='b'").run(),b=>b.benchmark.assigned],
  ['collector from other group',()=>put('benchmark_collectors',{benchmark_id:'b',user_id:'clone',group_id:'g2',created_at:at}),b=>b.benchmark.assigned],
  ['festival',()=>db.prepare("UPDATE festivals SET name=name||'新'").run(),b=>b.benchmark.festivals],
  ['hot setting',()=>put('settings',{key:'hot-ranking-v1',value_json:'{"sharesThreshold":20}',updated_at:at}),b=>b.hot],
  ['perf setting',()=>setPerfEnabled(db,false,at),b=>b.config],
  ['hot removal',()=>put('hot_list_removals',{video_id:'v',scope:'mine',viewer_id:'member',removed_by:'member',removed_at:at}),b=>b.hot],
];
for(const [name,change,select] of mutations)test(name+' refreshes next poll',async()=>{
  const first=await warm();change();const next=await poll(String(first.headers.etag));
  assert.equal(next.statusCode,200,next.body);assert.notDeepEqual(select(next.json()),select(first.json()));
  assert.equal((await poll(String(next.headers.etag))).statusCode,304);
});
async function cross(time:number,select:(b:any)=>unknown){
  at=time-1;const first=await warm();at=time;const next=await poll(String(first.headers.etag));
  assert.equal(next.statusCode,200,next.body);assert.notDeepEqual(select(next.json()),select(first.json()));
}
test('future capture activates at captured_at',async()=>{
  db.prepare("UPDATE account_stats SET captured_at=?,plays=22 WHERE id='s'").run(stamp+60000);await cross(stamp+60000,b=>b.items[0].plays);
});
test('future read activates at captured_at',async()=>{
  put('account_reads',{id:'r',account_id:'a-member',captured_at:stamp+60000,result:'ok',source:'manual'});await cross(stamp+60000,b=>b.accounts);
});
test('future publication enters counters',async()=>{
  put('publications',{id:'p',video_id:'v',account_id:'a-member',published_at:stamp+60000,result:'published',is_original:1,created_at:stamp});await cross(stamp+60000,b=>b.todayPublished);
});
test('scheduled item reaches auto-check and nextAt at due time',async()=>{
  db.prepare("UPDATE publish_items SET result='scheduled',scheduled_at=? WHERE id='item'").run(stamp+60000);await cross(stamp+60000,b=>[b.pendingRecords,b.publishDay]);
});
test('activity becomes stalled strictly after 30 minutes, including event extension',async()=>{
  put('video_events',{id:'e',client_event_id:'e',video_id:'v',user_id:'member',type:'publishing',occurred_at:stamp+10000,received_at:stamp+10000,payload_json:'{}'});await cross(stamp+10000+1800001,b=>b.items[0].publishStalled);
});
test('manual confirmation becomes available strictly after one hour',async()=>{
  db.prepare("UPDATE publish_items SET result='uncertain' WHERE id='item'").run();await cross(stamp-1000+3600001,b=>b.pendingRecords[0].canConfirmAbsent);
});
test('auto-check expires strictly after seven days',async()=>{await cross(stamp-1000+7*DAY+1,b=>b.pendingRecords[0].autoCheckReason);});
test('hot window expires strictly after seven days',async()=>{await cross(stamp-10000+7*DAY+1,b=>b.hot);});
test('benchmark assignment expires exactly at fourteen days',async()=>{await cross(stamp+14*DAY,b=>b.benchmark.assigned);});
test('Beijing midnight updates counters, series, festivals',async()=>{
  put('publications',{id:'p',video_id:'v',account_id:'a-member',published_at:stamp,result:'published',is_original:1,created_at:stamp});await cross(Date.parse('2026-11-14T00:00:00+08:00'),b=>[b.todayPublished,b.stats.series,b.benchmark.festivals]);
});
test('native background lease expires exactly at until',async()=>{
  ready=true;put('settings',{key:'benchmark-background-lease-v1',value_json:JSON.stringify({until:stamp+1000}),updated_at:stamp});
  at=stamp+999;const first=await warm('member','token');assert.equal(first.json().benchmarkBackground,null);
  at++;const next=await poll(String(first.headers.etag),'member','token');assert.equal(next.statusCode,200);assert.equal(next.json().benchmarkBackground.kind,'categories');
});
test('90-day product and 30-day reconciliation boundaries are fenced',()=>{
  const offset=60000;db.prepare("UPDATE videos SET submitted_at=?,updated_at=? WHERE id='v'").run(stamp-90*DAY+offset,stamp-30*DAY+offset);assert.equal(nextWorkspaceBoundary(db,stamp+offset),stamp+offset);
});
test('clock rollback recomputes',async()=>{const first=await warm();at-=DAY;assert.equal((await poll(String(first.headers.etag))).statusCode,200);});
test('unprepared recovery still runs before fast fingerprint',async()=>{
  db.prepare("DELETE FROM audit_logs WHERE id='fence'").run();const first=await warm();at+=11*60000;
  const next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.equal(next.json().items[0].publishLock,null);
});
test('every input has three database triggers; transaction rollback keeps revision',()=>{
  const names=new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as {name:string}[]).map(r=>r.name));
  for(const table of workspaceInputTables)for(const op of ['insert','update','delete'])assert.ok(names.has('workspace_revision_'+table+'_'+op));
  const rev=()=> (db.prepare('SELECT revision FROM workspace_input_revision').get() as any).revision,before=rev();
  assert.throws(()=>db.transaction(()=>{db.prepare("UPDATE users SET name='rollback' WHERE id='member'").run();throw Error('rollback');})());assert.equal(rev(),before);
});
test('product facts and library aliases refresh without a timestamp increment',async()=>{
  put('library_products',{id:'lp',name:'产品',created_at:at,updated_at:at});
  put('conversations',{id:'chat',user_id:'member',source_key:'text',source_product:'产品',source_text:'原文',source_img:'',product:'产品',state_json:JSON.stringify({msgs:[],cards:[{versions:['原文']}]}),created_at:at,updated_at:at});
  let first=await warm();put('product_facts',{user_id:'member',product:'产品',detected:'产品',facts_json:'["新事实"]',updated_at:at});
  let next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.deepEqual(next.json().chats[0].facts,['新事实']);
  first=await warm();put('library_product_aliases',{product_id:'lp',alias:'库别名'});
  next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.ok(next.json().catalog.aliases.some((a:any)=>a.alias==='库别名'));
});
test('permission/group change and capture-check audit refresh next poll',async()=>{
  let first=await warm();put('audit_logs',{id:'check',actor_name:'member',action:'publish_capture_checked',target_id:'publication',changes_json:JSON.stringify({itemUpdatedAt:at}),created_at:at});
  let next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.match(next.json().pendingRecords[0].autoCheckReason,/已核对/);
  first=await warm();db.prepare("UPDATE users SET group_id='g2' WHERE id='member'").run();
  next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.notDeepEqual(next.json().publishAccounts,first.json().publishAccounts);
});
test('another SQLite connection cannot bypass revision fences',async()=>{
  const file=join(dir,'external.sqlite');await db.backup(file);const other=openDatabase(file);
  await app.close();db.close();db=openDatabase(file);app=Fastify();
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,MODEL_PROVIDER:'mock'});
  const auth=async(req:any)=>{req.auth={user:getUser(db,'member'),session:{kind:'web'}};};
  registerWorkspace(app,db,config,()=>at,auth);registerBenchmarks(app,db,config,()=>at,auth,auth,{settings:{ready:()=>false}} as any);
  const first=await warm();other.prepare("UPDATE videos SET copy='来自另一连接' WHERE id='v'").run();other.close();
  const next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.equal(next.json().items[0].script,'来自另一连接');
});
test('inclusive endpoints and fractional clocks cannot leave a one-ms stale gap',async()=>{
  db.prepare("UPDATE publish_items SET result='uncertain' WHERE id='item'").run();
  at=stamp-1000+3600000;const first=await warm();assert.equal(first.json().pendingRecords[0].canConfirmAbsent,false);
  at+=0.25;const next=await poll(String(first.headers.etag));assert.equal(next.statusCode,200);assert.equal(next.json().pendingRecords[0].canConfirmAbsent,true);
});
test('publication boundary lookup seeks the timestamp index instead of scanning history',()=>{
  for(const sql of ['SELECT MIN(published_at) t FROM account_stats WHERE published_at>?','SELECT MIN(published_at)+? t FROM account_stats WHERE published_at>=?']) {
    const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(...(sql.includes('+?')?[7*DAY,at-7*DAY]:[at])) as {detail:string}[];
    assert.ok(plan.some(p=>/SEARCH account_stats USING COVERING INDEX stats_published_boundary/.test(p.detail)),JSON.stringify(plan));
  }
});
const readsProjectionScripts = (sql: string) => sql.includes('FROM conversations WHERE benchmark_id IS NOT NULL AND created_at>=?');
test('unchanged projection inputs skip repeat reconciliation; writes and time boundaries recheck',()=>{
  reconcileBenchmarkVideos(db,at);
  const prepare=db.prepare.bind(db),seen:string[]=[];db.prepare=((sql:string)=>{seen.push(sql);return prepare(sql);}) as any;
  reconcileBenchmarkVideos(db,at+15000);assert.ok(!seen.some(readsProjectionScripts));
  db.prepare("UPDATE videos SET copy='changed' WHERE id='v'").run();seen.length=0;
  reconcileBenchmarkVideos(db,at+15000);assert.ok(seen.some(readsProjectionScripts));
  seen.length=0;reconcileBenchmarkVideos(db,at+DAY);assert.ok(seen.some(readsProjectionScripts));
  db.prepare=prepare;
});
test('rolled-back projection work cannot poison a later transaction with the same revision',()=>{
  assert.throws(()=>db.transaction(()=>{
    db.prepare("UPDATE videos SET copy='uncommitted' WHERE id='v'").run();
    reconcileBenchmarkVideos(db,at);throw Error('rollback');
  })());
  db.prepare("UPDATE users SET name='different committed write' WHERE id='clone'").run();
  const prepare=db.prepare.bind(db),seen:string[]=[];db.prepare=((sql:string)=>{seen.push(sql);return prepare(sql);}) as any;
  reconcileBenchmarkVideos(db,at);assert.ok(seen.some(readsProjectionScripts));db.prepare=prepare;
});

test('a writer committing after reconciliation cannot be labelled already reconciled',async()=>{
  const file=join(dir,'projection-race.sqlite');await db.backup(file);
  await app.close();db.close();db=openDatabase(file);const other=openDatabase(file);
  put('conversations',{id:'race-chat',user_id:'member',benchmark_id:'b',source_key:'race',source_product:'产品',source_text:'新片脚本',source_img:'',product:'产品',state_json:JSON.stringify({msgs:[],cards:[{versions:['另一进程刚交的新片文案']}]}),created_at:at,updated_at:at});
  const transaction=db.transaction.bind(db);let committed=false;
  const afterCommit=(run:()=>unknown)=>()=>{
    const value=run();
    if(!committed){committed=true;other.prepare("UPDATE videos SET copy='另一进程刚交的新片文案' WHERE id='v'").run();}
    return value;
  };
  db.transaction=((fn:any)=>{
    const tx=transaction(fn);
    return Object.assign(afterCommit(tx),{immediate:afterCommit(tx.immediate)});
  }) as any;
  try{reconcileBenchmarkVideos(db,at);}finally{db.transaction=transaction;other.close();}
  assert.equal(committed,true);
  reconcileBenchmarkVideos(db,at);
  assert.equal((db.prepare("SELECT benchmark_id FROM benchmark_videos WHERE video_id='v'").get() as any)?.benchmark_id,'b');
});

test('a direct SQL perf setting change reaches an already warm workspace',async()=>{
  const first=await warm();assert.equal(first.json().config.perfEnabled,true);
  put('settings',{key:'perf_enabled',value_json:'false',updated_at:at});
  const next=await poll(String(first.headers.etag));
  assert.equal(next.statusCode,200,next.body);
  assert.equal(next.json().config.perfEnabled,false);
});

test('perf setting changes from another connection and transaction rollback stay visible',async()=>{
  const file=join(dir,'perf-setting.sqlite');await db.backup(file);
  const reader=openDatabase(file),writer=openDatabase(file);
  try{
    assert.equal(perfEnabled(reader),true);
    setPerfEnabled(writer,false,at);assert.equal(perfEnabled(reader),false);
    assert.throws(()=>reader.transaction(()=>{setPerfEnabled(reader,true,at);assert.equal(perfEnabled(reader),true);throw Error('rollback');})());
    assert.equal(perfEnabled(reader),false);
    writer.prepare("DELETE FROM settings WHERE key='perf_enabled'").run();assert.equal(perfEnabled(reader),true);
  }finally{reader.close();writer.close();}
});

async function restartWorkspace(schemaField?:string){
  await app.close();
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,MODEL_PROVIDER:'mock'});app=Fastify();
  const auth=async(req:any)=>{req.auth={user:getUser(db,String(req.headers['x-actor']||'member')),session:{kind:req.headers['x-kind']||'web',device_id:'fixture'}};};
  registerWorkspace(app,db,config,()=>at,auth);
  registerBenchmarks(app,db,config,()=>at,auth,auth,{settings:{ready:()=>ready}} as any);
  if(schemaField)app.addHook('preSerialization',(async(req,_reply,payload)=>{
    if(req.url==='/api/workspace')Object.assign(payload as object,{[schemaField]:1});return payload;
  }) satisfies preSerializationAsyncHookHandler);
  await app.ready();
}

test('legacy ETag after restart is 304 only for identical final bytes; a response schema change is 200',async()=>{
  const first=await warm(),tag=String(first.headers.etag);
  await restartWorkspace();assert.equal((await poll(tag)).statusCode,304);
  await restartWorkspace('reviewSchema');
  const next=await poll(tag);assert.equal(next.statusCode,200);assert.equal(next.json().reviewSchema,1);
  assert.notEqual(next.headers.etag,tag);assert.equal((await poll(String(next.headers.etag))).statusCode,304);
  assert.equal((await poll('W/"legacy-before-benchmark-fields"')).statusCode,200);
});

test('offline backup restore with a lower revision recomputes instead of reusing a warm ETag',async()=>{
  const original=await warm(),backup=await createBackup(db,dir,at);
  const revision=()=> (db.prepare('SELECT revision FROM workspace_input_revision').get() as any).revision;
  const savedRevision=revision();db.prepare("UPDATE videos SET copy='恢复前的新文案' WHERE id='v'").run();
  const changed=await warm();assert.ok(revision()>savedRevision);
  await app.close();db.close();restoreBackup(backup.directory,dir);db=openDatabase(join(dir,'ledger.sqlite'));
  assert.equal(revision(),savedRevision);await restartWorkspace();
  const restored=await poll(String(changed.headers.etag));assert.equal(restored.statusCode,200);
  assert.equal(restored.body,original.body);assert.equal((await poll(String(original.headers.etag))).statusCode,304);
});

for(const date of ['2026-11-16T00:00:00+08:00','2026-12-01T00:00:00+08:00','2027-01-01T00:00:00+08:00'])
  test('Beijing calendar boundary '+date+' refreshes the workspace',async()=>{
    await cross(Date.parse(date),b=>[b.stats.series,b.benchmark.festivals]);
  });


test('another owner snapshot changes only their DTO, with the member ETag remaining valid',async()=>{
  queueSnapshot('foreign','queued','clone');const own=await warm(),other=await warm('clone');
  db.prepare("UPDATE editing_queue_snapshots SET state='running' WHERE video_id='foreign'").run();
  assert.equal((await poll(String(own.headers.etag))).statusCode,304);
  const next=await poll(String(other.headers.etag),'clone');assert.equal(next.statusCode,200);
  assert.equal(next.json().items[0].editingQueueState,'running');
});

test('用相同作品快照键换成低转发读数，组内其他人会立刻看到爆款移出',async()=>{
  const first=await warm('team');
  assert.ok(first.json().hot.some((item:any)=>item.id==='v'));
  db.prepare(`INSERT OR REPLACE INTO account_stats(id,account_id,video_id,external_id,description,published_at,captured_at,plays,shares,match_method)
    SELECT 's2',account_id,video_id,external_id,description,published_at,captured_at,plays,0,match_method FROM account_stats WHERE id='s'`).run();
  const next=await poll(String(first.headers.etag),'team');
  assert.equal(next.statusCode,200);
  assert.ok(!next.json().hot.some((item:any)=>item.id==='v'));
});
