import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,COOKIE,DAY,getUser} from '../../src/server/auth/auth';
import {backlogContext,QUEUE_MAX_AGE} from '../../src/server/modules/review/review-backlog';
import {getDashboard} from '../../src/server/modules/dashboard/dashboard-service';
import {problemReason,returnedFallback} from '../../src/shared/queue-reason';
import {editingItemTab} from '../../src/shared/editing/editing-queue';

const now=Date.parse('2026-11-14T12:00:00+08:00'),submitted=now-2*DAY;
async function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'problem-reason-')),db=openDatabase(':memory:');
  const ids={member:randomUUID(),team:randomUUID(),leader:randomUUID(),admin:randomUUID(),other:randomUUID()};
  for(const [i,[name,id]] of Object.entries(ids).entries())db.prepare(`INSERT INTO users(id,name,phone,role,group_id,team_lead,password_hash,must_change_password,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'NONLOGIN',0,?,?)`).run(id,name,'1398765432'+i,['leader','admin'].includes(name)?name:'member',name==='admin'?null:name==='other'?'g2':'g1',Number(name==='team'),submitted,submitted);
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,MODEL_PROVIDER:'mock'});
  const app=await buildApp({config,db,now:()=>now,staticFiles:false});
  const web=new Map(Object.values(ids).map(id=>[id,createSession(db,config,id,'web',now)]));
  const native=createSession(db,config,ids.member,'token',now,'problem-fixture');
  const headers={authorization:'Bearer '+native.token,'x-device-id':'problem-fixture'};
  const event=(id:string,type:string,data:any={},at=now-1000)=>({client_event_id:randomUUID(),video_id:id,type,data,occurred_at:at});
  const ingest=(events:any[])=>app.inject({method:'POST',url:'/api/ingest/events',headers,payload:{events}});
  const put=(id:string,type:string,data:any={},at=now-1000,owner=ids.member)=>{
    const e=event(id,type,data,at);db.prepare('INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json) VALUES(?,?,?,?,?,?,?,?)')
      .run(randomUUID(),e.client_event_id,id,owner,type,at,now,JSON.stringify(e));return e;
  };
  function video(owner=ids.member){
    const id=randomUUID();db.prepare("INSERT INTO videos(id,user_id,line,product,copy,status,submitted_at,updated_at) VALUES(?,?,'autoedit','合成产品','文案','making',?,?)").run(id,owner,submitted,submitted);
    db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at) VALUES(?,?,?,?,?,'','submit',?,?)")
      .run(randomUUID(),id,owner,id,'合成片.mp4',JSON.stringify({taskId:'task-'+id,batchId:'batch'}),submitted);
    put(id,'submitted',{line:'autoedit',product:'合成产品',copy:'文案'},submitted,owner);return id;
  }
  const poll=(owner=ids.member,tag?:string)=>app.inject({url:'/api/workspace',headers:{cookie:COOKIE+'='+web.get(owner)!.token,...(tag?{'if-none-match':tag}:{})}});
  const classify=(id:string)=>backlogContext(db,now,[id]).classify(db.prepare('SELECT * FROM videos WHERE id=?').get(id));
  const snapshot=(id:string,state='queued',observed=now)=>db.prepare(`INSERT INTO editing_queue_snapshots VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(video_id) DO UPDATE SET state=excluded.state,observed_at=excluded.observed_at,received_at=excluded.received_at`)
    .run(id,'task-'+id,'batch',state,'快照原因',observed,observed,submitted);
  return {db,app,ids,config,video,put,ingest,event,poll,classify,snapshot,close:async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});}};
}

test('legacy reason recognition is conservative, explicit failure wins, and returns use the existing sanitizer',()=>{
  for(const reason of ['视频和文案对不上','请换成对应文案','请重交','请拆成两条','请把两篇拆成两条视频分别提交','请补齐完整口播后重交'])assert.equal(problemReason(undefined,reason).state,'returned');
  for(const reason of ['ASR_TIMESTAMP_PRIVATE_TECHNICAL','剪辑交付暂时无法校验，稍后重试','文件校验失败','重新处理','https://example.test/请重交','Z:\\请重交\\private.mp4'])assert.deepEqual(problemReason(undefined,reason),{state:'failed',reason:'剪辑没做成，需要重新处理'});
  assert.equal(problemReason('failed','视频对不上，请重交').state,'failed');
  assert.equal(problemReason('returned','Z:\\素材\\片.mp4 https://example.com/private\n\u0000').reason,returnedFallback);
  const reason=problemReason('returned','请换成对应文案\n\u0000 Z:\\素材\\片.mp4 https://example.com/private '+ '字'.repeat(300)).reason;
  assert.doesNotMatch(reason,/[\\/\p{Cc}\p{Cf}]/u);assert.equal(Array.from(reason).length,200);
});

test('ingest preserves returns without snapshots; failures await queue evidence; boards and workspace agree',async()=>{
  const f=await fixture();try{
    const returned=f.video(),failed=f.video(),legacy=f.video(),unknown=f.video();
    const events=[f.event(returned,'problem',{kind:'returned',reason:'视频对不上，请重交\n Z:\\素材\\片.mp4 https://example.com/private'}),
      f.event(failed,'problem',{kind:'failed',reason:'视频对不上，请重交 ASR_PRIVATE'}),
      f.event(legacy,'problem',{reason:'请把两篇拆成两条视频分别提交'}),f.event(unknown,'problem',{reason:'ASR_PRIVATE'})];
    const response=await f.ingest(events);assert.equal(response.statusCode,200,response.body);
    assert.equal(f.classify(returned).state,'returned');assert.equal(f.classify(legacy).state,'returned');
    for(const id of [failed,unknown])assert.deepEqual(f.classify(id),{state:'awaiting_reconcile',reason:'还没有对账数据，等队列对账，不用你处理'});
    const workspace=await f.poll();assert.equal(workspace.statusCode,200);
    assert.equal(workspace.json().items.filter((i:any)=>editingItemTab(i)==='returned').length,2);
    assert.ok(!workspace.body.includes('ASR_PRIVATE'));assert.ok(!workspace.body.includes('example.com/private'));
    for(const role of ['admin','leader'] as const){
      const board=getDashboard(f.db,f.config,getUser(f.db,f.ids[role])!,now,'month');
      assert.equal(board.total.returned,2);assert.equal(board.stuck,0);assert.equal(board.total.awaitingReconcile,2);
      assert.ok(board.issues.some(i=>i.action==='returned'&&i.title.includes('2 条被退回')));
      assert.ok(!board.issues.some(i=>i.title.includes('真卡住')));
      assert.ok(!JSON.stringify(board).includes('ASR_PRIVATE'));
    }
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM editing_queue_readers').pluck().get(),0);
  }finally{await f.close();}
});

test('fresh snapshots win; stale, unknown and previous-run snapshots fall back to the latest problem',async()=>{
  const f=await fixture();try{
    const id=f.video();f.put(id,'problem',{kind:'returned',reason:'请重交'});
    for(const state of ['queued','running','awaiting_import','returned','failed','cancelled','missing']){
      f.snapshot(id,state);assert.equal(f.classify(id).state,['failed','missing'].includes(state)?'stuck':state==='awaiting_import'?'returned':state);
    }
    f.snapshot(id,'unknown');assert.equal(f.classify(id).state,'returned');
    f.snapshot(id,'queued',now-QUEUE_MAX_AGE-1);assert.equal(f.classify(id).state,'returned');
    f.snapshot(id);f.db.prepare("UPDATE editing_queue_snapshots SET task_id='old'").run();assert.equal(f.classify(id).state,'returned');
    f.db.prepare("UPDATE videos SET status='ready' WHERE id=?").run(id);assert.equal(f.classify(id).state,'awaiting_reconcile');
  }finally{await f.close();}
});

test('new submission and making_since fence old returns, including delayed delivery of old problems',async()=>{
  const f=await fixture();try{
    const id=f.video();f.put(id,'problem',{kind:'returned',reason:'请重交'},submitted+1);assert.equal(f.classify(id).state,'returned');
    const event=f.event(id,'submitted',{line:'autoedit',product:'合成产品',copy:'新文案'},submitted+2);
    assert.equal((await f.ingest([event])).statusCode,200);assert.equal(f.classify(id).state,'awaiting_reconcile');
    assert.equal((await f.poll()).json().items[0].editingQueueState,undefined);
    f.put(id,'problem',{kind:'returned',reason:'请换成对应文案'},submitted+1);assert.equal(f.classify(id).state,'awaiting_reconcile');
    f.put(id,'problem',{kind:'returned',reason:'请重交'},submitted+3);assert.equal(f.classify(id).state,'returned');
    const v=f.db.prepare('SELECT * FROM videos WHERE id=?').get(id) as any;
    assert.equal(backlogContext(f.db,now,[id]).classify({...v,making_since:submitted+3}).state,'awaiting_reconcile');
    f.put(id,'problem',{kind:'failed',reason:'技术失败'},submitted+4);assert.equal(f.classify(id).state,'awaiting_reconcile');
  }finally{await f.close();}
});

test('problem arrival/reason update invalidates revision and 304; five identities keep their own workspace',async()=>{
  const f=await fixture();try{
    const rows=new Map(Object.values(f.ids).map(owner=>[owner,f.video(owner)]));
    for(const owner of Object.values(f.ids)){
      const first=await f.poll(owner);assert.equal(first.statusCode,200);
      assert.equal((await f.poll(owner,String(first.headers.etag))).statusCode,304);
    }
    const first=await f.poll(),revision=()=>f.db.prepare('SELECT revision FROM workspace_input_revision').pluck().get() as number,before=revision();
    assert.equal((await f.ingest([f.event(rows.get(f.ids.member)!,'problem',{kind:'returned',reason:'请重交'})])).statusCode,200);
    assert.ok(revision()>before);const changed=await f.poll(f.ids.member,String(first.headers.etag));assert.equal(changed.statusCode,200);
    assert.equal(changed.json().items[0].editingQueueReason,'请重交');
    assert.equal((await f.poll(f.ids.member,String(changed.headers.etag))).statusCode,304);
    assert.equal((await f.ingest([f.event(rows.get(f.ids.member)!,'problem',{kind:'returned',reason:'请换成对应文案'},now-500)])).statusCode,200);
    const reasonChanged=await f.poll(f.ids.member,String(changed.headers.etag));assert.equal(reasonChanged.statusCode,200);
    assert.equal(reasonChanged.json().items[0].editingQueueReason,'请换成对应文案');
    for(const owner of Object.values(f.ids)){
      const response=await f.poll(owner),items=response.json().items;
      assert.deepEqual(items.map((i:any)=>i.id),[rows.get(owner)]);
      assert.equal(items.filter((i:any)=>editingItemTab(i)==='returned').length,Number(owner===f.ids.member));
    }
    const otherId=rows.get(f.ids.other)!;f.put(otherId,'problem',{kind:'returned',reason:'别组专有退回'},now-500,f.ids.other);
    const leader=getDashboard(f.db,f.config,getUser(f.db,f.ids.leader)!,now,'month');assert.ok(!JSON.stringify(leader).includes('别组专有退回'));
    // Even malformed old data may not attach someone else's event to this user's card.
    f.put(rows.get(f.ids.team)!,'problem',{kind:'returned',reason:'外人事件'},now-1,f.ids.other);
    assert.equal(f.classify(rows.get(f.ids.team)!).state,'awaiting_reconcile');
  }finally{await f.close();}
});
