import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,COOKIE,DAY,digest,getUser} from '../../src/server/auth/auth';
import {getDashboard} from '../../src/server/modules/dashboard/dashboard-service';
import {workspaceEditingQueue} from '../../src/server/modules/workspace/workspace-editing-queue';
import {saveQueueSnapshot,type QueueSnapshot} from '../../src/server/modules/editing/editing-dist-snapshots';
import {editingQueueBadge} from '../../src/shared/editing/editing-queue';
import {returnedReason,returnedFallback} from '../../src/shared/queue-reason';

const at=Date.parse('2026-11-14T12:00:00+08:00');
function fixture(db=openDatabase(':memory:')){
  const ids={admin:randomUUID(),member:randomUUID(),leader:randomUUID(),other:randomUUID()};
  for(const [i,[role,id]] of Object.entries(ids).entries())db.prepare(`INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,'NONLOGIN',0,?,?)`)
    .run(id,role==='member'?'林知夏':role,'1391234567'+i,role==='other'?'member':role,role==='admin'?null:role==='other'?'g2':'g1',at,at);
  function video(owner:string=ids.member,submitted=at-2*DAY){
    const videoId=randomUUID(),taskId=randomUUID(),batchId=randomUUID();
    db.prepare(`INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES(?,'autoedit',?,'茶','正常文案','making',?,?)`).run(videoId,owner,submitted,submitted);
    db.prepare(`INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at) VALUES(?,?,?,?,?,'','submit',?,?)`).run(randomUUID(),videoId,owner,videoId,'测试片.mp4',JSON.stringify({taskId,batchId}),submitted);
    return {videoId,taskId,batchId,submittedAt:submitted,updatedAt:submitted};
  }
  return {db,ids,video};
}

test('unmatched/returned/rejected map to returned; sanitized human reasons only, failures never copy raw text',async()=>{
  const script=await import(new URL('../../scripts/editing-queue-reconcile.mjs',import.meta.url).href);
  const sanitizer=await import(new URL('../../scripts/editing-queue-reason.mjs',import.meta.url).href);
  const cases=[undefined,'','\n\t\u0000','https://example.com/a','Z:\\素材\\视频.mp4','\\\\server\\share\\a.mp4','/tmp/trace.log','www.example.cn/a',
    '视频对不上，请重交\n\u0000 Z:\\素材\\片.mp4 https://example.com/path /tmp/a.log', '请看“C:\\some folder\\a.mp4”并重交','茶'.repeat(300),'\u202e请重新交件\u200b'];
  for(const input of cases){
    const reason=returnedReason(input);assert.equal(sanitizer.returnedReason(input),reason);
    assert.ok(Array.from(reason).length<=200);assert.doesNotMatch(reason,/[\\/\p{Cc}\p{Cf}]/u);
  }
  for(const input of cases.slice(0,8))assert.equal(returnedReason(input),returnedFallback);
  const dir=mkdtempSync(join(tmpdir(),'queue-returned-')),roots=[join(dir,'a'),join(dir,'b')];
  const raw='ASR_TIMESTAMP_PRIVATE_TECHNICAL';
  try{
    mkdirSync(join(roots[1],'batches'),{recursive:true});
    const paths=['unmatched','returned','rejected','failed'].map(status=>{
      const path=join(roots[0],'batches','b','items',status,'status.json');mkdirSync(join(path,'..'),{recursive:true});
      writeFileSync(path,JSON.stringify({status,message:status==='failed'?raw:cases[9]}));return path;
    });
    const before=paths.map(p=>readFileSync(p,'utf8')),queues=await script.readEditingQueues(roots);
    for(const status of ['unmatched','returned','rejected']){
      const row=queues.tasks.get(status)[0];assert.equal(row.state,'returned');assert.equal(row.reason,returnedReason(cases[9]));
    }
    assert.equal(queues.tasks.get('failed')[0].reason,'剪辑没做成，需要重新处理');assert.ok(!JSON.stringify(queues).includes(raw));
    assert.deepEqual(paths.map(p=>readFileSync(p,'utf8')),before);
    const key=randomBytes(32).toString('base64url'),calls:any[]=[];
    // Exercise file decoding with an injected reader: synthetic credentials stay in memory.
    assert.ok(await script.readQueueKey(join(dir,'unused.key'),async()=> '\uFEFF'+key+'\r\n')===key);
    await assert.rejects(script.readQueueKey(join(dir,'unused.key'),async()=>''));
    const result=await script.reconcileWithServer('https://example.test',roots,async(url:URL,opts:any)=>{
      calls.push(url.pathname);assert.ok(opts.headers.authorization==='Bearer '+key);assert.equal(opts.redirect,'error');
      return {ok:true,json:async()=>opts.method==='POST'?{saved:0}:{items:[]}};
    },key);
    assert.deepEqual(calls,['/api/editing-queue/making','/api/editing-queue/snapshot']);assert.ok(!JSON.stringify(result).includes(key));
    await assert.rejects(script.reconcileWithServer('http://example.test',roots,()=>assert.fail(),key));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('queue key issue/revoke/hash and two-route isolation; admin and reader snapshot validations agree',async()=>{
  const f=fixture(),config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),MODEL_PROVIDER:'mock'});
  const app=await buildApp({config,db:f.db,now:()=>at});
  const session=createSession(f.db,config,f.ids.admin,'web',at),member=createSession(f.db,config,f.ids.member,'web',at);
  const headers={cookie:COOKIE+'='+session.token,'x-haomai-csrf':session.csrfToken,'x-haomai-request':'web'};
  try{
    const issued=await app.inject({method:'POST',url:'/api/admin/editing-queue/readers',headers,payload:{name:'本机队列'}});assert.equal(issued.statusCode,200);
    const {id,key}=issued.json(),bearer={authorization:'Bearer '+key};
    const stored=f.db.prepare('SELECT * FROM editing_queue_readers WHERE id=?').get(id) as any;
    assert.ok(stored.key_hash!==key&&!JSON.stringify(stored).includes(key));
    const list=await app.inject({url:'/api/admin/editing-queue/readers',headers});assert.equal(list.statusCode,200);assert.ok(!list.body.includes(key));assert.ok(!list.body.includes('key_hash'));
    for(const url of ['/api/workspace','/api/auth/me','/api/admin/editing-queue/making','/api/admin/editing-queue/readers','/api/admin/ad/status'])assert.equal((await app.inject({url,headers:bearer})).statusCode,401);
    for(const url of ['/api/admin/editing-queue/readers','/api/admin/editing-queue/snapshot','/api/ad/reader/heartbeat'])assert.equal((await app.inject({method:'POST',url,headers:bearer,payload:{}})).statusCode,401);
    assert.equal((await app.inject({method:'DELETE',url:'/api/admin/editing-queue/readers/'+id,headers:bearer})).statusCode,401);
    const memberHeaders={cookie:COOKIE+'='+member.token,'x-haomai-csrf':member.csrfToken,'x-haomai-request':'web'};
    assert.equal((await app.inject({method:'POST',url:'/api/admin/editing-queue/readers',headers:memberHeaders,payload:{name:'越权'}})).statusCode,403);
    assert.equal((await app.inject({url:'/api/editing-queue/making',headers})).statusCode,401);
    const returned=f.video(),failed=f.video(),foreign=f.video(f.ids.other),recent=f.video(f.ids.member,at-1000),cancelled=f.video();
    const making=await app.inject({url:'/api/editing-queue/making',headers:bearer});assert.equal(making.statusCode,200);
    assert.equal(making.json().items.length,4);assert.ok(making.json().items.every((v:any)=>v.groupId==='g1'));
    const company=(await app.inject({url:'/api/admin/editing-queue/making',headers})).json().items;
    assert.equal(company.length,5);assert.equal(company.find((v:any)=>v.videoId===foreign.videoId).groupId,'g2');
    assert.deepEqual(list.json().readers[0].groupIds,['g1']);
    const items=[{...returned,state:'returned',reason:'视频对不上，请重交 Z:\\素材\\片.mp4 https://example.com/private\n\u0000'},
      {...failed,state:'failed',reason:'ASR_TIMESTAMP_PRIVATE_TECHNICAL'}, {...recent,state:'returned',reason:''}, {...cancelled,state:'cancelled',reason:'原始日志不出门'}];
    const send=(rows:any[],observedAt=at,admin=false)=>app.inject({method:'POST',url:admin?'/api/admin/editing-queue/snapshot':'/api/editing-queue/snapshot',headers:admin?headers:bearer,payload:{observedAt,items:rows}});
    for(const admin of [false,true]){
      assert.equal((await send(items,at,admin)).statusCode,200);
      assert.equal((await send(items,at+1,admin)).statusCode,400);assert.equal((await send(items,at-2*3600_000-1,admin)).statusCode,400);
      assert.equal((await send([items[0],items[0]],at,admin)).statusCode,400);
      for(const patch of [{taskId:'wrong'},{batchId:'wrong'},{submittedAt:returned.submittedAt+1},{updatedAt:returned.updatedAt+1},{videoId:randomUUID()}])assert.equal((await send([{...items[0],...patch}],at,admin)).json().skipped,1);
    }
    const rows=f.db.prepare('SELECT * FROM editing_queue_snapshots').all() as any[];
    assert.ok(!JSON.stringify(rows).includes('ASR_TIMESTAMP_PRIVATE_TECHNICAL'));assert.equal(rows.find(r=>r.video_id===failed.videoId).reason,'剪辑没做成，需要重新处理');
    assert.equal(rows.find(r=>r.video_id===recent.videoId).reason,returnedFallback);
    const receipt={observedAt:at,items:[{...foreign,state:'completed',completion:{kind:'video',userId:f.ids.other,
      batchId:foreign.batchId,requestedAt:at-DAY,completedAt:at,runId:randomUUID(),manifestSha256:'b'.repeat(64)}}]};
    for(const unauthorized of [{'x-haomai-request':'web'},memberHeaders])assert.equal((await app.inject({method:'POST',url:'/api/editing-queue/snapshot',headers:unauthorized,payload:receipt})).statusCode,401);
    for(const role of ['admin','leader'] as const){
      const board=getDashboard(f.db,config,getUser(f.db,f.ids[role])!,at,'month');
      assert.equal(board.total.returned,2);assert.equal(board.stuck,1);
      assert.equal(board.total.awaitingReconcile,role==='admin'?1:0);
      const issue=board.issues.find(i=>i.action==='returned')!;assert.equal(issue.title,'林知夏 的 2 条被退回');
      assert.equal(issue.act,'看原因');assert.ok(issue.details?.includes(returnedFallback));assert.doesNotMatch(issue.sub,/[\\/\r\n]/);
      assert.ok(board.issues.some(i=>i.title.includes('真卡住')));
      assert.ok(board.issues.some(i=>i.title.includes('剪辑已取消')));
    }
    const received=await app.inject({method:'POST',url:'/api/editing-queue/snapshot',headers:bearer,payload:receipt});
    assert.deepEqual(received.json(),{saved:0,skipped:1});
    const missing={...foreign,state:'missing'};
    assert.deepEqual((await send([missing,missing])).json(),{saved:0,skipped:2});
    assert.equal(f.db.prepare('SELECT count(*) FROM editing_queue_snapshots WHERE video_id=?').pluck().get(foreign.videoId),0);
    assert.equal(f.db.prepare('SELECT count(*) FROM editing_queue_completions WHERE video_id=?').pluck().get(foreign.videoId),0);
    assert.deepEqual((await send([missing],at,true)).json(),{saved:1,skipped:0});
    const stuck=workspaceEditingQueue(f.db,f.ids.other,at).get(foreign.videoId)!;
    assert.equal(stuck.state,'stuck');assert.equal(stuck.reason,'队列里找不到这条任务，需要核对交件');
    const multi=await app.inject({method:'POST',url:'/api/admin/editing-queue/readers',headers,payload:{name:'二组和三组',groupIds:['g2','g3']}});
    assert.equal(multi.statusCode,200);
    const scoped=(await app.inject({url:'/api/editing-queue/making',headers:{authorization:'Bearer '+multi.json().key}})).json().items;
    assert.deepEqual(scoped.map((v:any)=>v.videoId),[foreign.videoId]);
    assert.ok(!(f.db.prepare('SELECT changes_json FROM audit_logs').all() as any[]).some(r=>JSON.stringify(r).includes(key)));
    assert.equal((await app.inject({method:'DELETE',url:'/api/admin/editing-queue/readers/'+id,headers})).statusCode,200);
    for(const method of ['GET','POST'] as const)assert.equal((await app.inject({method,url:'/api/editing-queue/'+(method==='GET'?'making':'snapshot'),headers:bearer,...(method==='POST'?{payload:{observedAt:at,items}}:{})})).statusCode,401);
    assert.ok(foreign.videoId);
  }finally{await app.close();f.db.close();}
});

// Exercise legacy data as well as today's valid ungrouped admins. Restore the schema checks before each test action.
function ungroupLegacyMember(db:ReturnType<typeof openDatabase>,id:string) {
  db.pragma('ignore_check_constraints=ON');
  try {db.prepare('UPDATE users SET group_id=NULL WHERE id=?').run(id);}
  finally {db.pragma('ignore_check_constraints=OFF');}
}

for (const [demo,groupId,otherId] of [[0,'g1','g2'],[1,'demo-g1','demo-g2']] as const) {
  test(`空组成员由 ${groupId} 对账员读写，中枢只更新实际组员`,async()=>{
    const f=fixture(),{db,ids}=f;
    if(demo) for(const id of [groupId,otherId])
      db.prepare('INSERT OR IGNORE INTO groups(id,name,created_at,demo) VALUES(?,?,?,1)').run(id,id,at);
    const assign=db.prepare('UPDATE users SET group_id=?,demo=? WHERE id=?');
    assign.run(groupId,demo,ids.member);assign.run(groupId,demo,ids.leader);assign.run(otherId,demo,ids.other);
    assign.run(null,demo,ids.admin);
    ungroupLegacyMember(db,ids.member);
    const ungrouped=f.video(ids.admin),legacy=f.video(ids.member),own=f.video(ids.leader),other=f.video(ids.other);
    const covered=new Set([ungrouped.videoId,legacy.videoId,own.videoId]);
    db.prepare('UPDATE videos SET demo=?').run(demo);
    const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),MODEL_PROVIDER:'mock'});
    const app=await buildApp({db,config,now:()=>at});
    try {
      function reader(groupIds:string[]) {
        const key=randomBytes(32).toString('base64url');
        db.prepare('INSERT INTO editing_queue_readers(id,name,key_hash,created_by,demo,created_at,group_ids) VALUES(?,?,?,?,?,?,?)')
          .run(randomUUID(),'本地夹具',digest(config,key),ids.admin,demo,at,JSON.stringify(groupIds));
        return {authorization:'Bearer '+key,'x-haomai-request':'web'};
      }
      const scoped=reader([groupId]),both=reader([otherId,groupId]),outside=reader([otherId]);
      const list=async(headers:Record<string,string>)=>{
        const response=await app.inject({url:'/api/editing-queue/making',headers});
        assert.equal(response.statusCode,200);
        return response.json() as {items:{videoId:string;groupId:string|null}[]};
      };
      const send=async(headers:Record<string,string>)=>{
        const response=await app.inject({method:'POST',url:'/api/editing-queue/snapshot',headers,
          payload:{observedAt:at-60_000,items:[ungrouped,legacy].map(v=>({...v,state:'missing'}))}});
        assert.equal(response.statusCode,200);
        return response.json();
      };
      const {scopeMaking}=await import(new URL('../../scripts/editing-queue-reconcile.mjs',import.meta.url).href);
      const groupList=await list(scoped);
      assert.deepEqual(new Set(groupList.items.map(v=>v.videoId)),covered);
      const multiList=await list(both);
      assert.deepEqual(new Set(scopeMaking(multiList,groupId).items.map((v:{videoId:string})=>v.videoId)),covered);
      assert.deepEqual(scopeMaking(multiList,otherId).items.map((v:{videoId:string})=>v.videoId),[other.videoId]);
      assert.deepEqual((await list(outside)).items.map(v=>v.videoId),[other.videoId]);
      assert.deepEqual(await send(outside),{saved:0,skipped:2});
      assert.deepEqual(await send(scoped),{saved:2,skipped:0});

      const stamp=new Date(at).toISOString();
      const unreported=f.video(ids.member);
      db.prepare('UPDATE videos SET demo=? WHERE id=?').run(demo,unreported.videoId);
      const tasks=[ungrouped,legacy,own,other,unreported].map(v=>({taskId:v.taskId,batchId:v.batchId,status:'queued' as const,updatedAt:stamp}));
      const snapshot:QueueSnapshot={snapshotAt:stamp,tasksOnly:true,roots:[{root:'z:/队列',held:0,queued:tasks.length,
        returned:0,withdrawn:0,delivered:0,overdue:[],tasks}]};
      db.transaction(()=>saveQueueSnapshot(db,{id:groupId,name:groupId,demo},'窗口',randomUUID(),snapshot,at))();
      const stored=db.prepare('SELECT state,observed_at FROM editing_queue_snapshots WHERE video_id=?');
      for(const row of [ungrouped,legacy])assert.deepEqual(stored.get(row.videoId),{state:'missing',observed_at:at-60_000});
      assert.equal(stored.get(unreported.videoId),undefined);
      assert.deepEqual(stored.get(own.videoId),{state:'queued',observed_at:at});
      assert.equal(stored.get(other.videoId),undefined);
      assert.equal(db.prepare('SELECT group_id FROM users WHERE id=?').pluck().get(ids.member),null);
    } finally {await app.close();db.close();}
  });
}

test('103 只清旧对账范围外的 missing，已有对账员只读爆发组',()=>{
  const db=new Database(':memory:');
  try {
    for(const m of migrations.filter(m=>m.version<103)) {
      db.exec(m.sql);
      m.applyData?.(db);
    }
    const f=fixture(db);
    const seed=(owner:string,state:string)=>{
      const v=f.video(owner);
      db.prepare('INSERT INTO editing_queue_snapshots VALUES(?,?,?,?,?,?,?,?)').run(v.videoId,v.taskId,v.batchId,state,'',at,at,v.submittedAt);
      return v.videoId;
    };
    const local=seed(f.ids.member,'missing'),outside=seed(f.ids.other,'missing'),failure=seed(f.ids.other,'failed');
    ungroupLegacyMember(db,f.ids.leader);
    const ungrouped=seed(f.ids.admin,'missing'),legacy=seed(f.ids.leader,'missing'),demoOwner=randomUUID();
    db.prepare("INSERT OR IGNORE INTO groups(id,name,created_at,demo) VALUES('demo-g1','演示爆发组',?,1)").run(at);
    db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at,demo) VALUES(?,'演示管理员','13912345678','admin',NULL,'NONLOGIN',?,?,1)").run(demoOwner,at,at);
    const demoUngrouped=seed(demoOwner,'missing');
    db.prepare('UPDATE videos SET demo=1 WHERE id=?').run(demoUngrouped);
    db.prepare("INSERT INTO editing_queue_readers(id,name,key_hash,created_by,demo,created_at) VALUES('old','旧对账员','unused',?,0,?)").run(f.ids.admin,at);
    db.exec(migrations.find(m=>m.version===103)!.sql);
    assert.deepEqual(new Set(db.prepare('SELECT video_id FROM editing_queue_snapshots').pluck().all()),new Set([local,failure,ungrouped,legacy,demoUngrouped]));
    assert.ok(db.prepare('SELECT id FROM videos WHERE id=?').get(outside));
    assert.deepEqual(JSON.parse(db.prepare('SELECT group_ids FROM editing_queue_readers').pluck().get() as string),['g1']);
  } finally { db.close(); }
});

test('卡片按撤回资格显示排队或已交，只有真实异常显示待核对和原因',()=>{
  for(const state of [undefined,'awaiting_reconcile','cancelled','unknown']) {
    assert.deepEqual(editingQueueBadge({editingQueueState:state},true),{label:'排队中'});
    assert.deepEqual(editingQueueBadge({editingQueueState:state}),{label:'已交剪辑'});
  }
  assert.deepEqual(editingQueueBadge({editingQueueState:'stuck',editingQueueReason:'交件需核对'},true),{label:'待核对',title:'交件需核对'});
  assert.deepEqual(editingQueueBadge({editingQueueState:'running'},true),{label:'剪辑中'});
});

test('脚本按组先筛清单，旧清单没有组号时停止',async()=>{
  const {scopeMaking}=await import(new URL('../../scripts/editing-queue-reconcile.mjs',import.meta.url).href);
  const making={items:[{videoId:'a',groupId:'g1'},{videoId:'b',groupId:'g4'}]};
  assert.deepEqual(scopeMaking(making,'g1').items,[making.items[0]]);
  assert.equal(scopeMaking(making),making);
  assert.throws(()=>scopeMaking({items:[{videoId:'c'}]},'g1'),/groupId/);
});

test('da02cb6 schema copy upgrades through 43/44 without row/checksum loss, preserves FK/indexes/revision triggers',()=>{
  const dir=mkdtempSync(join(tmpdir(),'queue-upgrade-')),path=join(dir,'da02cb6-copy.sqlite');
  let old=new Database(path);old.pragma('foreign_keys=ON');
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)');
  for(const m of migrations.filter(m=>m.version<=42)){
    if('foreignKeysOff' in m&&m.foreignKeysOff)old.pragma('foreign_keys=OFF');old.exec(m.sql);old.pragma('foreign_keys=ON');
    old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),at);
  }
  const f=fixture(old),video=f.video();
  for(const [i,state] of ['queued','running','awaiting_import','failed','cancelled','missing','unknown'].entries()){
    const v=i?f.video():video;old.prepare('INSERT INTO editing_queue_snapshots VALUES(?,?,?,?,?,?,?,?)').run(v.videoId,v.taskId,v.batchId,state,'原样保留',at-i,at,v.submittedAt);
  }
  const tables=(old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map(r=>r.name).filter(n=>n!=='workspace_input_revision');
  const before=new Map(tables.map(t=>[t,old.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));old.close();
  const db=openDatabase(path);
  try{
    for(const [table,rows] of before)assert.deepEqual(db.prepare('SELECT * FROM '+table+(table==='schema_migrations'?' WHERE version<=42':'')+' ORDER BY rowid').all(),rows,table);
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    const revision=()=>db.prepare('SELECT revision FROM workspace_input_revision').pluck().get() as number,r=revision();
    db.prepare("UPDATE editing_queue_snapshots SET state='returned' WHERE video_id=?").run(video.videoId);assert.ok(revision()>r);
    assert.equal((db.prepare("SELECT name FROM sqlite_master WHERE tbl_name='editing_queue_snapshots' AND name LIKE 'workspace_revision_%' AND type='trigger'").all()).length,3);
    assert.equal((db.prepare("SELECT name FROM sqlite_master WHERE tbl_name='editing_queue_snapshots' AND name LIKE 'editing_queue_%boundary'").all()).length,2);
    db.prepare('DELETE FROM videos WHERE id=?').run(video.videoId);assert.equal(db.prepare('SELECT COUNT(*) FROM editing_queue_snapshots WHERE video_id=?').pluck().get(video.videoId),0);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
