import {before,beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {hashPassword,getUser} from '../../src/server/auth/auth';
import {appendWorkspaceEvent} from '../../src/server/modules/workspace/workspace-workspace';
const product='药知堂氨基丁酸酸枣仁片',wrong='修正水飞蓟籽油葛根片',url='weixinstorehs/29867521137576';
const stamp=Date.parse('2026-10-27T14:30:00+08:00');
let currentTime=stamp;
let hash:string,db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,headers:Record<string,string>,uid:string,account:string;
before(async()=>{hash=await hashPassword('OnlySynthetic2026');});
beforeEach(async()=>{
  currentTime=stamp;
  const output=path.resolve(process.env.HAOMAI_TASK_ARTIFACTS?path.join(process.env.HAOMAI_TASK_ARTIFACTS,'management'):'artifacts','round7');mkdirSync(output,{recursive:true});const directory=mkdtempSync(path.join(output,'server-'));db=openDatabase(':memory:');uid=randomUUID();account=randomUUID();
  db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,'13800997001','g1','member',?,0,1,?,?)").run(uid,'合成挂车测试',hash,stamp,stamp);
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,? ,?,'g1',1)").run(account,'合成号',uid);
  app=await buildApp({config:readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:directory,MODEL_PROVIDER:'mock'}),db,now:()=>currentTime,staticFiles:false});
  const r=await app.inject({method:'POST',url:'/api/auth/token/login',headers:{'x-haomai-request':'web'},payload:{phone:'13800997001',password:'OnlySynthetic2026',deviceId:'only-synthetic-guard',clientVersion:'1.2.1'}});assert.equal(r.statusCode,200,r.body);
  headers={authorization:'Bearer '+r.json().token,'x-device-id':'only-synthetic-guard','content-type':'application/json'};
});
afterEach(async()=>{await app.close();db.close();});
const post=(route:string,payload:any)=>app.inject({method:'POST',url:'/api/workspace'+route,headers,payload});
const count=(sql:string,...parameters:unknown[])=>(db.prepare(sql).get(...parameters) as {n:number}).n;
async function video(name=product){const r=await post('/files',{origin:'folder',files:[{fileKey:randomUUID(),filename:name+'.mp4',folderRef:'synthetic',product:name,accountId:account,copy:'合成挂车安全测试',duration:65.26}]});assert.equal(r.statusCode,200,r.body);return r.json().accepted[0];}
const item=(videoId:string,name=product)=>({videoId,accountId:account,scheduledAt:null,productLink:url,productName:name,isOriginal:true,description:'合成安全测试',shortTitle:'',aiLabel:'无需标注'});
test('11-04 工作台没变就回 304，变了才重发；时钟变不算变',async()=>{
  const get=(etag?:string)=>app.inject({method:'GET',url:'/api/workspace',headers:{...headers,...(etag?{'if-none-match':etag}:{})}});
  let r=await get();assert.equal(r.statusCode,200,r.body);const tag=String(r.headers.etag||'');assert.ok(tag.startsWith('W/"'),tag);assert.equal(r.headers['cache-control'],'private, no-cache');
  currentTime+=60000;r=await get(tag);assert.equal(r.statusCode,304);assert.equal(r.body,'');
  await post('/aliases',{alias:'酸枣仁片',product});r=await get(tag);assert.equal(r.statusCode,200);assert.notEqual(r.headers.etag,tag);assert.ok(r.json().catalog);
});
test('11-03 达人名和日期不记成产品叫法',async()=>{
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,?,?,'g1',1)").run(randomUUID(),'周周见生活号',uid);
  let r=await post('/aliases',{alias:'周周见',product});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().skipped,true);
  r=await post('/aliases',{alias:'10月22日',product});assert.equal(r.json().skipped,true);
  r=await post('/aliases',{alias:'益生菌',product:'10月22日'});assert.equal(r.json().skipped,true);
  r=await post('/aliases',{alias:'酸枣仁片',product});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().skipped,undefined);
  assert.equal(count("SELECT COUNT(*) n FROM product_aliases WHERE group_id='g1'"),1);
});
test('商品名和产品不同也能贴链接，链接格式仍需有效',async()=>{
  await video();let r=await post('/product-links',{product,name:wrong,url});assert.equal(r.statusCode,200,r.body);
  assert.equal(r.json().pending[0].name,wrong);
  assert.equal((await post('/product-links',{product,name:wrong,url:'不完整'})).statusCode,400);
  assert.equal(count('SELECT COUNT(*) n FROM product_links'),1);
  assert.equal((await post('/aliases',{alias:'酸枣仁片',product})).statusCode,200);
  r=await post('/product-links',{product,name:'酸枣仁片',url});assert.equal(r.statusCode,200,r.body);
  r=await post('/product-links',{product,name:'药知堂 氨基丁酸-酸枣仁片',url});assert.equal(r.statusCode,200,r.body);
});
test('商品名不同的历史常用和待用链接仍返回',async()=>{
  await video();await post('/aliases',{alias:'酸枣仁片',product});
  const put=(p:string,name:string,link:string,at:number|null)=>db.prepare('INSERT INTO product_links VALUES(?,?,?,?,?,?,?,1)').run(randomUUID(),uid,p,link,name,at,stamp);
  put(product,wrong,url,stamp);put(product,wrong,'weixinstorehs/2',null);put(wrong,wrong,'weixinstorehs/3',stamp);put(product,'酸枣仁片','weixinstorehs/4',stamp-1);
  const r=await app.inject({url:'/api/workspace',headers});assert.equal(r.statusCode,200,r.body);const links=r.json().links;
  assert.equal(links.common.find((x:any)=>x.product===product).url,url);
  assert.equal(links.pending.find((x:any)=>x.product===product).name,wrong);
  assert.equal(count('SELECT COUNT(*) n FROM product_links'),4);
});
test('商品名不同可以建单和读单，片子产品更新后仍能读取原链接',async()=>{
  const a=await video(),b=await video();
  const response=await post('/publish-jobs',{requestId:randomUUID(),items:[item(a),item(b,wrong)]});
  assert.equal(response.statusCode,200,response.body);
  const job=response.json();
  db.prepare('UPDATE videos SET product=? WHERE id=?').run('新的产品叫法',a);
  const read=await app.inject({url:'/api/workspace/publish-jobs/'+job.id,headers});
  assert.equal(read.statusCode,200,read.body);
  assert.deepEqual(read.json().items.map((row:any)=>row.product_name),[product,wrong]);
  assert.deepEqual(read.json().items.map((row:any)=>row.product_link),[url,url]);
});
test('第7轮原报数保留真实结果，但错名商品不进入常用挂车历史',async()=>{
  const id=await video();appendWorkspaceEvent(db,getUser(db,uid)!,id,'publication_result',{publicationId:randomUUID(),accountId:account,result:'published',publishedAt:stamp,productLink:url,productName:wrong,isOriginal:true,description:'合成实际结果'},stamp);
  assert.equal(count("SELECT COUNT(*) n FROM publications WHERE video_id=? AND result='published'",id),1);assert.equal(count('SELECT COUNT(*) n FROM product_links'),0);
});
test('产品选项滤掉日期、占位和文件名，历史产品及识别词保留',async()=>{
  const invalid=['10月22日','11.3','待识别-292e','待选产品（手填）','你好山野日记-贬的最狠的六样东西，你占了几个'];
  const ids=await Promise.all(invalid.map(name=>video(name)));
  await video('修正Omega-3鱼油');
  const body=(await app.inject({url:'/api/workspace',headers})).json();
  for(const name of invalid){
    assert.ok(!body.catalog.names.includes(name));
    assert.ok(body.catalog.recognitionNames.includes(name));
  }
  assert.ok(body.catalog.names.includes('修正Omega-3鱼油'));
  assert.deepEqual(ids.map(id=>body.items.find((row:any)=>row.id===id).product),invalid);
});

test('工作台标注待核对行，收掉保护pending和scheduled，uncertain可放回或核对成已发',async()=>{
  const [pending,uncertain,scheduled,ready]=await Promise.all([video(),video(),video(),video()]);
  const response=await post('/publish-jobs',{requestId:randomUUID(),items:[
    item(pending),item(uncertain),{...item(scheduled),scheduledAt:stamp+3600000},
  ]});
  assert.equal(response.statusCode,200,response.body);
  const job=response.json();
  const uncertainItem=job.items.find((row:any)=>row.video_id===uncertain);
  const scheduledItem=job.items.find((row:any)=>row.video_id===scheduled);
  const results=await post('/publish-jobs/'+job.id+'/results',{results:[
    {itemId:uncertainItem.id,eventId:randomUUID(),result:'uncertain'},
    {itemId:scheduledItem.id,eventId:randomUUID(),result:'scheduled'},
  ]});
  assert.equal(results.statusCode,200,results.body);
  const workspace=async()=>(await app.inject({url:'/api/workspace',headers})).json();
  const initial=(await workspace()).items;
  assert.equal(initial.find((row:any)=>row.id===pending).publishLock,'pending');
  // 11-28 7ceecb5 起，结果不明的行写清楚原因，不再写“先去视频号核对”。
  assert.equal(initial.find((row:any)=>row.id===uncertain).publishLockReason,'好麦没收到明确的发表结果，视频号可能已经发出');
  assert.match(initial.find((row:any)=>row.id===scheduled).discardBlock,/已经定时/);
  const discarded=await post('/discarded',{videoIds:[pending,uncertain,scheduled,ready],reason:'manual'});
  assert.equal(discarded.statusCode,200,discarded.body);
  const removed=discarded.json();
  assert.deepEqual(removed.discarded.map((row:any)=>row.videoId),[uncertain,ready]);
  assert.deepEqual(removed.blocked.map((row:any)=>row.videoId),[pending,scheduled]);
  assert.match(removed.blocked[0].reason,/正在发/);
  assert.match(removed.blocked[1].reason,/已经定时/);
  assert.ok(!(await workspace()).items.some((row:any)=>row.id===uncertain||row.id===ready));
  const recent=async()=>(await app.inject({url:'/api/workspace/discarded',headers})).json().items;
  assert.equal((await recent()).length,2);
  assert.deepEqual((await post('/discarded/restore',{items:[{videoId:ready,eventId:randomUUID()}]})).json(),{restored:[]});
  assert.deepEqual((await post('/discarded/restore',{items:[removed.discarded[1]]})).json(),{restored:[ready]});
  assert.equal((await workspace()).items.find((row:any)=>row.id===ready).st,'pub');
  const reconciled=await post('/publish-records/reconcile',{items:[
    {publicationId:uncertainItem.publication_id,externalId:'synthetic-discard-reconcile',publishedAt:stamp},
  ]});
  assert.equal(reconciled.statusCode,200,reconciled.body);
  assert.equal((await workspace()).items.find((row:any)=>row.id===uncertain).st,'done');
  assert.deepEqual(await recent(),[]);
});
test('发布单停超过30分钟才允许收掉，整单记录或片子事件的进度都能保活',async()=>{
  const [stalled, alsoStalled, running, eventSibling, updated, updatedSibling, scheduled] =
    await Promise.all(Array.from({length:7},()=>video()));
  const job = async (ids:string[]) => {
    const response = await post('/publish-jobs',{requestId:randomUUID(),items:ids.map(id=>({
      ...item(id), scheduledAt:id===scheduled ? stamp+2*3600000 : null,
    }))});
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  };
  const idleJob = await job([stalled, alsoStalled, scheduled]);
  const eventJob = await job([running, eventSibling]);
  const updateJob = await job([updated, updatedSibling]);
  // 真实宿主先报备再开始；只更新条目时间不能证明这一条已开始。
  for (const activeJob of [eventJob,updateJob]) {
    for (const row of activeJob.items) {
      assert.equal((await post('/publish-jobs/'+activeJob.id+'/prepare',{itemId:row.id})).statusCode,200);
    }
  }
  const scheduledItem = idleJob.items.find((row:any)=>row.video_id===scheduled);
  assert.equal((await post('/publish-jobs/'+idleJob.id+'/results',{results:[
    {itemId:scheduledItem.id,eventId:randomUUID(),result:'scheduled'},
  ]})).statusCode,200);
  const user=getUser(db,uid)!;
  const fenced = idleJob.items.filter((row:any)=>[stalled,alsoStalled].includes(row.video_id));
  for (const row of fenced) {
    assert.equal((await post('/publish-jobs/'+idleJob.id+'/prepare',{itemId:row.id})).statusCode,200);
    appendWorkspaceEvent(db,user,row.video_id,'queued',{},stamp+1);
  }
  currentTime=stamp+45*60_000;
  appendWorkspaceEvent(db,user,eventSibling,'publishing',{},currentTime-5*60_000);
  db.prepare('UPDATE publish_items SET updated_at=? WHERE job_id=? AND video_id=?')
    .run(currentTime-5*60_000,updateJob.id,updatedSibling);
  const recovery=await post('/publish-jobs/recover-unstarted',{publicationIds:fenced.map((row:any)=>row.publication_id),message:'合成核对'});
  assert.deepEqual(recovery.json().failed,[]);
  const workspace=async()=>(await app.inject({url:'/api/workspace',headers})).json();
  const initial=await workspace();
  const byId=(id:string)=>initial.items.find((row:any)=>row.id===id);
  assert.equal(byId(stalled).publishLock,'uncertain');
  assert.equal(byId(stalled).publishStalled,false);
  assert.equal(byId(stalled).publishLockReason,'好麦没收到明确的发表结果，视频号可能已经发出');
  assert.equal(byId(stalled).discardBlock,'');
  for (const id of [running,updated]) {
    assert.equal(byId(id).publishStalled,false);
    assert.equal(byId(id).publishLockReason,'好麦正在发这条');
    assert.equal(byId(id).discardBlock,'好麦正在发这条');
  }
  assert.ok(initial.pendingRecords.some((row:any)=>row.videoId===running && row.result==='pending'));
  assert.equal((await app.inject({method:'PATCH',url:'/api/workspace/videos/'+stalled,headers,payload:{product:'合成新产品'}})).statusCode,409);
  const removed=await post('/discarded',{videoIds:[stalled,alsoStalled,running,updated,scheduled],reason:'manual'});
  assert.equal(removed.statusCode,200,removed.body);
  assert.deepEqual(removed.json().discarded.map((row:any)=>row.videoId),[stalled,alsoStalled]);
  assert.deepEqual(removed.json().blocked.map((row:any)=>row.videoId),[running,updated,scheduled]);
  assert.match(removed.json().blocked.at(-1).reason,/已经定时/);
  assert.equal(count("SELECT COUNT(*) n FROM publish_items WHERE job_id=? AND result='failed'",idleJob.id),0);
  assert.equal(count("SELECT COUNT(*) n FROM publish_items WHERE job_id=? AND result='uncertain' AND not_started=0",idleJob.id),2);
  const undo=await post('/discarded/restore',{items:removed.json().discarded});
  assert.deepEqual(undo.json().restored,[stalled,alsoStalled]);
  assert.equal((await workspace()).items.find((row:any)=>row.id===stalled).publishLock,'uncertain');
  assert.equal(eventJob.items.length,2);
});
test('同一停批可以分次收掉，撤销、改产品被拒及重新就绪不会让余下片子重新锁住',async()=>{
  const [first, second, remaining]=await Promise.all([video(),video(),video()]);
  const created=await post('/publish-jobs',{requestId:randomUUID(),items:[first,second,remaining].map(id=>item(id))});
  assert.equal(created.statusCode,200,created.body);
  const user=getUser(db,uid)!;
  for(const id of [first,second,remaining]) appendWorkspaceEvent(db,user,id,'queued',{},stamp+1);
  currentTime=stamp+45*60_000;
  const discard=async (id:string)=>{
    const response=await post('/discarded',{videoIds:[id],reason:'manual'});
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json().blocked,[]);
    assert.deepEqual(response.json().discarded.map((row:any)=>row.videoId),[id]);
    return response.json().discarded;
  };

  await discard(first);
  const removed=await discard(second);
  const undo=await post('/discarded/restore',{items:removed});
  assert.equal(undo.statusCode,200,undo.body);
  assert.deepEqual(undo.json().restored,[second]);
  const edit=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+second,headers,payload:{product:'合成更名'}});
  // 11-28 7ceecb5 起：收掉时这条从 pending 记成 failed，又没有“没开始”的证据（有 queued），
  // 按“可能已发”锁住原片资料，改产品被拒，防止改完再排一次造成重复发布。
  assert.equal(edit.statusCode,409,edit.body);
  assert.equal(edit.json().publishLock,'uncertain');
  appendWorkspaceEvent(db,user,second,'ready',{},currentTime);
  const workspace=await app.inject({url:'/api/workspace',headers});
  const row=workspace.json().items.find((item:any)=>item.id===remaining);
  assert.equal(row.publishLock,'pending');
  assert.equal(row.publishStalled,true);
  assert.equal(row.discardBlock,'');
  await discard(remaining);
});
function peer(name:string,phone:string,group='g1',channel='周周见测试号'){
  const owner=randomUUID(),id=randomUUID();db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,?,?,'member',?,0,1,?,?)").run(owner,name,phone,group,hash,stamp,stamp);
  db.prepare('INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,?,?,?,1)').run(id,channel,owner,group);return {owner,id};
}
test('第7轮账号默认仍是自己的；额外可发布名单按组给owner，不含外组和敏感字段',async()=>{
  const same=peer('周周见','13800997002'),duplicate=peer('同组另一位','13800997003','g1','合成号'),outside=peer('外组','13800997004','g2');
  const r=await app.inject({url:'/api/workspace',headers});assert.equal(r.statusCode,200,r.body);const body=r.json();assert.deepEqual(body.accounts.map((a:any)=>a.id),[account]);assert.equal(body.publishAccounts.length,3);
  assert.equal(body.publishAccounts.find((a:any)=>a.id===same.id).ownerId,same.owner);assert.equal(body.publishAccounts.find((a:any)=>a.id===duplicate.id).ownerName,'同组另一位');assert.equal(body.publishAccounts.some((a:any)=>a.id===outside.id),false);
  for(const a of body.publishAccounts)assert.deepEqual(Object.keys(a).sort(),[
    'id','isOriginal','commentSelection','name','ownerId','ownerName','lastPublishedAt','workCount','registrationOrder','mergedIds',
  ].sort());
});
test('发布账号排序字段使用已发时间、去重后的作品数和登记顺序', async () => {
  const older = peer('同组先登记', '13800997002', 'g1', '合成号');
  const newer = peer('同组后登记', '13800997003', 'g1', '合成号');
  db.prepare('UPDATE accounts SET last_published_at=? WHERE id=?').run(stamp - 1000, older.id);
  const stats = db.prepare(`INSERT INTO account_stats(id,account_id,external_id,description,published_at,captured_at,match_method,demo)
    VALUES(?,?,?,'',?,?,'unmatched',?)`);
  stats.run(randomUUID(), older.id, 'work-1', stamp - 1000, stamp, 1);
  stats.run(randomUUID(), older.id, 'work-1', stamp - 1000, stamp + 1, 1);
  stats.run(randomUUID(), older.id, 'work-2', stamp - 2000, stamp, 1);
  stats.run(randomUUID(), older.id, 'other-mode', stamp - 3000, stamp, 0);

  const response = await app.inject({url:'/api/workspace', headers});
  assert.equal(response.statusCode, 200, response.body);
  const accounts = response.json().publishAccounts;
  const a = accounts.find((entry: {id: string}) => entry.id === older.id);
  const b = accounts.find((entry: {id: string}) => entry.id === newer.id);
  assert.equal(a.lastPublishedAt, stamp - 1000);
  assert.equal(a.workCount, 2);
  assert.equal(b.lastPublishedAt, null);
  assert.equal(b.workCount, 0);
  assert.ok(a.registrationOrder < b.registrationOrder);
});
test('第7轮本组帮发可改已选号的行；号主不变，发布记录记操作者',async()=>{
  const other=peer('周周见','13800997002'),id=await video();let r=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+id,headers,payload:{accountId:other.id}});assert.equal(r.statusCode,200,r.body);
  r=await post('/publish-jobs',{requestId:randomUUID(),items:[{...item(id),accountId:other.id,productLink:null}]});assert.equal(r.statusCode,200,r.body);const job=r.json();
  r=await post('/publish-jobs/'+job.id+'/results',{results:[{itemId:job.items[0].id,eventId:randomUUID(),result:'published',publishedAt:stamp}]});assert.equal(r.statusCode,200,r.body);
  assert.equal((db.prepare('SELECT user_id FROM accounts WHERE id=?').get(other.id) as any).user_id,other.owner);assert.equal((db.prepare('SELECT user_id FROM videos WHERE id=?').get(id) as any).user_id,uid);assert.equal((db.prepare('SELECT user_id FROM publish_jobs WHERE id=?').get(job.id) as any).user_id,uid);assert.equal((db.prepare('SELECT v.user_id FROM publications p JOIN videos v ON v.id=p.video_id WHERE p.video_id=?').get(id) as any).user_id,uid);
});
test('精选评论支持新旧发布单，按账号保存最近成功提交的行选择',async()=>{
  const dto=async()=> (await app.inject({url:'/api/workspace',headers})).json();
  assert.equal((await dto()).publishAccounts.find((a:any)=>a.id===account).commentSelection,0);
  const submit=async(selection?:boolean,scheduledAt:number|null=null)=>{
    const videoId=await video();
    const body={requestId:randomUUID(),items:[{...item(videoId),productLink:null,scheduledAt,
      ...(selection===undefined?{}:{commentSelection:selection})}]};
    const response=await post('/publish-jobs',body);
    assert.equal(response.statusCode,200,response.body);
    return {job:response.json(),body};
  };
  const older=await submit(true,stamp+60_000);
  assert.equal(older.job.items[0].comment_selection,1);
  const results=(job:any,result:string)=>post('/publish-jobs/'+job.id+'/results',{
    results:[{itemId:job.items[0].id,eventId:randomUUID(),result,...(result==='published'?{publishedAt:stamp}:{})}],
  });
  assert.equal((await results(older.job,'scheduled')).statusCode,200);
  assert.equal((await dto()).publishAccounts.find((a:any)=>a.id===account).commentSelection,1);

  const legacy=await submit();
  assert.equal(legacy.job.items[0].comment_selection,0);
  const replay=await post('/publish-jobs',legacy.body);
  assert.equal(replay.statusCode,200,replay.body);
  assert.equal(replay.json().id,legacy.job.id);
  assert.equal((await results(legacy.job,'published')).statusCode,200);
  assert.equal((await dto()).publishAccounts.find((a:any)=>a.id===account).commentSelection,0);
  assert.equal((await results(older.job,'published')).statusCode,200);
  assert.equal((await dto()).publishAccounts.find((a:any)=>a.id===account).commentSelection,0);
});

test('第7轮外组不能选，账号归组变化后旧待发布单也不能继续',async()=>{
  const same=peer('同组','13800997002'),outside=peer('外组','13800997003','g2'),id=await video();
  let r=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+id,headers,payload:{accountId:outside.id}});assert.equal(r.statusCode,403,r.body);
  r=await post('/publish-jobs',{requestId:randomUUID(),items:[{...item(id),accountId:outside.id}]});assert.equal(r.statusCode,403,r.body);assert.equal(count('SELECT COUNT(*) n FROM publish_jobs'),0);
  r=await post('/publish-jobs',{requestId:randomUUID(),items:[{...item(id),accountId:same.id,productLink:null}]});assert.equal(r.statusCode,200,r.body);const job=r.json();db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(same.owner);
  r=await app.inject({url:'/api/workspace/publish-jobs/'+job.id,headers});assert.equal(r.statusCode,403,r.body);
});
test('11-04 撤销同名一起填：空产品恢复成没填产品，空白产品仍拒绝',async()=>{
  const r=await post('/files',{origin:'folder',files:[{fileKey:randomUUID(),filename:'11.3-周周见-益生菌(AI)2.mp4',folderRef:'synthetic',product:'',accountId:account,copy:'合成撤销测试',duration:2}]});assert.equal(r.statusCode,200,r.body);
  const id=r.json().accepted[0],patch=(payload:any)=>app.inject({method:'PATCH',url:'/api/workspace/videos/'+id,headers,payload});
  const read=async()=>(await app.inject({url:'/api/workspace',headers})).json().items.find((item:any)=>item.id===id);
  assert.equal((await read()).product,'');
  assert.equal((await patch({product:product,copy:'合成撤销测试'})).statusCode,200);
  assert.equal((await read()).product,product);
  let response=await patch({product:''});assert.equal(response.statusCode,200,response.body);
  const row=await read();assert.equal(row.product,'');assert.equal(row.displayName,'11.3-周周见-益生菌(AI)2');
  assert.equal((await patch({product:'   '})).statusCode,400);
  const submitted=await video();response=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+submitted,headers,payload:{product:''}});assert.equal(response.statusCode,200,response.body);
  db.prepare('DELETE FROM source_files WHERE video_id=?').run(submitted);
  response=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+submitted,headers,payload:{product:''}});assert.equal(response.statusCode,400,response.body);
});
test('第7轮撤销可恢复到未选号，空值不会改号的归属',async()=>{
  const other=peer('同组','13800997002'),id=await video();
  for(const accountId of [other.id,null]){const r=await app.inject({method:'PATCH',url:'/api/workspace/videos/'+id,headers,payload:{accountId}});assert.equal(r.statusCode,200,r.body);}
  assert.equal((db.prepare('SELECT account_id FROM videos WHERE id=?').get(id) as any).account_id,null);assert.equal((db.prepare('SELECT user_id FROM accounts WHERE id=?').get(other.id) as any).user_id,other.owner);
});
// 11-28 ec45143 起，读数只收号的现主人和共用人的；帮发号建了发布单也不收读数。
test('帮发号建了发布单也不能回报读数；原生结果允许本组号，跨组仍拒绝',async()=>{
  const other=peer('同组','13800997002'),outside=peer('外组','13800997003','g2'),id=await video();
  const report=(accountId:string)=>app.inject({method:'POST',url:'/api/ingest/account-stats',headers,payload:{accountId,capturedAt:stamp,items:[{externalId:'synthetic-r7',description:'合成安全测试',duration:65.26,publishedAt:stamp,plays:1,likes:0,shares:0,comments:0}]}});
  assert.equal((await report(other.id)).statusCode,403);assert.equal((await report(outside.id)).statusCode,403);
  const job=await post('/publish-jobs',{requestId:randomUUID(),items:[{...item(id),accountId:other.id,productLink:null}]});assert.equal(job.statusCode,200,job.body);assert.equal((await report(other.id)).statusCode,403);
  assert.equal(count('SELECT COUNT(*) n FROM account_stats WHERE account_id=?',other.id),0);
  const native=(accountId:string)=>app.inject({method:'POST',url:'/api/ingest/events',headers,payload:{events:[{client_event_id:randomUUID(),occurred_at:stamp,video_id:id,type:'publication_result',data:{publicationId:randomUUID(),accountId,result:'failed',productLink:null,isOriginal:true}}]}});
  let r=await native(other.id);assert.equal(r.statusCode,200,r.body);r=await native(outside.id);assert.equal(r.statusCode,403,r.body);
});
