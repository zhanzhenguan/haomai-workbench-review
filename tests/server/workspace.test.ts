import {testOutput} from '../helpers/test-output';
import { before, beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import Database from "better-sqlite3";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { openDatabase, migrations } from "../../src/server/db";
import { buildApp } from "../../src/server/app";
import { readConfig } from "../../src/server/infra/config";
import { hashPassword, getUser } from "../../src/server/auth/auth";
import { appendWorkspaceEvent } from "../../src/server/modules/workspace/workspace-workspace";
import { checkDraft } from "../../src/server/modules/ai/ai-editorial";
import {setPerfEnabled} from '../../src/server/modules/perf/perf-perf';
import {workspacePreviewMigration} from '../../src/server/migrations/workspace-preview-migration';
const stamp = Date.parse("2026-10-24T14:30:12+08:00"),
  password = "WorkspaceTest2026";
let db: ReturnType<typeof openDatabase>,
  app: Awaited<ReturnType<typeof buildApp>>,
  directory: string,
  hash: string;
let clock=stamp;
const ids = {
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(),
  aa: randomUUID(),
  ab: randomUUID(),
  ac: randomUUID(),
};
let headers: Record<string, Record<string, string>>;
before(async () => {
  hash = await hashPassword(password);
});
beforeEach(async () => {
  clock=stamp;
  mkdirSync(testOutput, { recursive: true });
  directory = mkdtempSync(resolve(testOutput,"r3-test-"));
  db = openDatabase(":memory:");
  headers = {};
  for (const [k, group, phone] of [
    ["a", "g1", "13800000001"],
    ["b", "g1", "13800000002"],
    ["c", "g2", "13800000003"],
  ]) {
    db.prepare(
      "INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES (?,?,?,?,'member',?,0,1,?,?)",
    ).run(
      ids[k as keyof typeof ids],
      k,
      phone,
      group,
      hash,
      stamp - 30 * 86400000,
      stamp,
    );
    db.prepare(
      "INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES (?,?,?,?,1)",
    ).run(
      ids[("a" + k) as keyof typeof ids],
      k + "生活号",
      ids[k as keyof typeof ids],
      group,
    );
  }
  const config = readConfig({
    SESSION_SECRET: randomUUID() + randomUUID(),
    DATA_DIR: directory,
  });
  app = await buildApp({ config, db, now: () => clock, staticFiles: false });
  for (const [k, phone] of [
    ["a", "13800000001"],
    ["b", "13800000002"],
    ["c", "13800000003"],
  ]) {
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/token/login",
      headers: { "x-haomai-request": "web" },
      payload: {
        phone,
        password,
        deviceId: "workspace-" + k,
        clientVersion: "0.2.24",
      },
    });
    assert.equal(r.statusCode, 200);
    headers[k] = {
      authorization: "Bearer " + r.json().token,
      "x-device-id": "workspace-" + k,
    };
  }
});
afterEach(async () => {
  await app.close();
  db.close();
  assert.ok(resolve(directory).startsWith(resolve(testOutput,"r3-test-")));
  rmSync(directory, { recursive: true, force: true });
});
async function post(
  route: string,
  body: Record<string, unknown>,
  who = "a",
  method = "POST",
) {
  const r = await app.inject({
    method: method as any,
    url: "/api/workspace" + route,
    headers: headers[who],
    payload: body,
  });
  return r;
}
async function workspace(who = "a") {
  const r = await app.inject({
    method: "GET",
    url: "/api/workspace",
    headers: headers[who],
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
}
async function video(who = "a", origin = "folder", fileKey = randomUUID()) {
  const r = await post(
    "/files",
    {
      origin,
      files: [
        {
          fileKey,
          filename: "10.24牛肉丸 生活号.mp4",
          folderRef: "folder-01",
          product: "牛肉丸",
          accountId: ids[("a" + who) as keyof typeof ids],
          copy: "家里来了客人，你准备好了吗？\n我家冰箱常备牛肉丸，煮汤放几颗。\n一家人坐下来吃饭，热热闹闹。\n想尝尝的朋友，点下面小黄车。",
          duration: 60,
        },
      ],
    },
    who,
  );
  assert.equal(r.statusCode, 200, r.body);
  return r.json().accepted[0] as string;
}
async function folderExportFixture(who='a'){
  const id=await video(who,'submit'),user=getUser(db,ids[who as 'a'|'b'|'c'])!;
  appendWorkspaceEvent(db,user,id,'ready',{draft:true},stamp+1);
  appendWorkspaceEvent(db,user,id,'imported',{},stamp+2);
  appendWorkspaceEvent(db,user,id,'exported',{},stamp+3);
  const fileKey=db.prepare('SELECT file_key FROM source_files WHERE video_id=?').pluck().get(id) as string;
  return {id,file:{videoId:id,fileKey,filename:'拖来的别处导出.mp4',folderRef:'folder-export-test',folderName:'别处导出',product:'不能覆盖原产品',copy:'不能覆盖原文案'}};
}

test('发布草稿按人按行合并，已定时或已发布时清理且迟到的保存不能写回',async()=>{
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=88').pluck().get(),'workspace_publish_drafts');
  const id=await video(),other=await video('b');
  const save=(videoId:string,changes:Record<string,unknown>|null,who='a')=>
    post('/publish-drafts',{rows:[{videoId,changes}]},who,'PATCH');
  const read=(videoId:string,who='a')=> (workspace(who).then(w=>w.items.find((i:any)=>i.id===videoId)?.publishDraft));
  const stored=(videoId:string)=>db.prepare('SELECT draft_json FROM workspace_publish_drafts WHERE video_id=?').get(videoId);
  assert.equal((await save(other,{aiLabel:'含AI生成内容'})).statusCode,403);
  assert.equal(await read(other,'b'),undefined);

  for(const result of ['scheduled','published'] as const){
    const videoId=result==='scheduled'?id:await video();
    const timing={mode:'sched',pastedDate:'2026-10-25',pastedTime:'12:27'};
    assert.equal((await save(videoId,{timing,trafficOriginal:false,intro:{id:null}})).statusCode,200);
    assert.equal((await save(videoId,{aiLabel:'含AI生成内容'})).statusCode,200);
    assert.deepEqual(await read(videoId),{timing,trafficOriginal:false,intro:{id:null},aiLabel:'含AI生成内容'});
    assert.equal((await save(videoId,{trafficOriginal:null})).statusCode,200);
    const plan=await post('/publish-jobs',{requestId:randomUUID(),items:[{
      videoId,accountId:ids.aa,scheduledAt:result==='scheduled'?stamp+86400000:null,
      productLink:null,productName:'牛肉丸',isOriginal:true,description:'隔离发布草稿回归',
    }]});
    assert.equal(plan.statusCode,200,plan.body);
    const job=plan.json();
    assert.deepEqual(await read(videoId),{timing,intro:{id:null},aiLabel:'含AI生成内容'});
    const complete=await post('/publish-jobs/'+job.id+'/results',{results:[{
      itemId:job.items[0].id,eventId:randomUUID(),result,
    }]});
    assert.equal(complete.statusCode,200,complete.body);
    assert.equal(stored(videoId),undefined);
    assert.equal((await save(videoId,{timing})).statusCode,200);
    assert.equal(stored(videoId),undefined);
  }
  const remain=await video();
  assert.equal((await save(remain,{aiLabel:'含AI生成内容'})).statusCode,200);
  assert.equal((await save(remain,null)).statusCode,200);
  assert.equal(stored(remain),undefined);
});

test('delivery：历史成片、未导入草稿、草稿导出、混剪和去重分别识别',async()=>{
  const user=getUser(db,ids.a)!;
  const cases=[
    {name:'已收成片',ready:{},imported:false,delivery:'video',st:'pub'},
    {name:'未导入剪映草稿',ready:{draft:true},imported:false,delivery:'draft',st:'jy'},
    {name:'草稿导入后导出',ready:{draft:true},imported:true,delivery:'draft',st:'pub'},
    {name:'混剪',ready:{line:'remix'},imported:false,delivery:'draft',st:'pub'},
    {name:'去重',ready:{line:'dedup'},imported:false,delivery:'draft',st:'pub'},
    {name:'曾导入且最后ready不带draft',ready:{},imported:true,delivery:'draft',st:'pub'},
  ];
  const expected=[];
  for(const item of cases){
    const id=await video('a','submit');
    appendWorkspaceEvent(db,user,id,'ready',item.ready,stamp+1);
    if(item.imported){
      appendWorkspaceEvent(db,user,id,'imported',{},stamp+2);
      appendWorkspaceEvent(db,user,id,'exported',{},stamp+3);
    }
    expected.push({...item,id});
  }
  const result=await workspace();
  for(const item of expected){
    const actual=result.items.find((v:any)=>v.id===item.id);
    assert.equal(actual.delivery,item.delivery,item.name);
    assert.equal(actual.st,item.st,item.name);
  }
});

test('delivery：采用最后一条ready；未ready不判成片；兼容事件外键为空的旧数据',async()=>{
  const user=getUser(db,ids.a)!,id=await video('a','submit');
  const delivery=async()=>(await workspace()).items.find((v:any)=>v.id===id).delivery;
  assert.equal(await delivery(),'draft');
  appendWorkspaceEvent(db,user,id,'ready',{draft:true},stamp+1);
  appendWorkspaceEvent(db,user,id,'ready',{},stamp+2);
  assert.equal(await delivery(),'video');
  appendWorkspaceEvent(db,user,id,'ready',{draft:true},stamp+3);
  assert.equal(await delivery(),'draft');
  // Ingest can record events before the videos projection exists.
  const eventId=randomUUID();
  db.prepare('INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,NULL,?,?,?,?,?,1)')
    .run(randomUUID(),eventId,user.id,'ready',stamp+4,stamp+4,JSON.stringify({video_id:id,type:'ready',data:{}}));
  assert.equal(await delivery(),'video');
});

test('迁移48：只清剪映草稿请求，成片不补请求、其他字段不变，且只执行一次',()=>{
  const path=resolve(directory,'preview-v47.sqlite'),old=new Database(path);
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)');
  for(const migration of migrations.filter(m=>m.version<workspacePreviewMigration.version)){
    old.exec(migration.sql);
    old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(migration.version,migration.name,createHash('sha256').update(migration.sql).digest('hex'),stamp);
  }
  const userId=randomUUID(),groupId=randomUUID();
  old.prepare("INSERT INTO groups(id,name,created_at) VALUES(?,'预览迁移测试组',?)").run(groupId,stamp);
  old.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES(?,'迁移夹具','13800000987','member',?,'',?,?)").run(userId,groupId,stamp,stamp);
  const user=getUser(old,userId)!,cases=[
    {name:'video',ready:{},expected:'none'},
    {name:'draft',ready:{draft:true},requested:123,expected:'clear'},
    {name:'imported',ready:{draft:true},imported:true,requested:123,expected:'clear'},
    {name:'exportedDraft',ready:{draft:true},imported:true,exported:true,expected:'none'},
    {name:'remix',ready:{line:'remix'},expected:'none'},
    {name:'dedup',ready:{line:'dedup'},expected:'none'},
    {name:'hasPreview',ready:{},preview:'/api/media/existing.mp4',expected:'none'},
    {name:'alreadyRequested',ready:{},requested:456,expected:'keep'},
    {name:'oldVideo',ready:{},old:true,expected:'none'},
  ];
  const recent=Date.parse('2026-11-17T09:00:00+08:00');
  const records=cases.map(item=>{
    const id=randomUUID();
    appendWorkspaceEvent(old,user,id,'submitted',{line:'talk',product:'迁移测试',copy:'迁移测试'},stamp);
    const at=(item as {old?:boolean}).old?stamp:recent;
    appendWorkspaceEvent(old,user,id,'ready',item.ready,at+1);
    if(item.imported)appendWorkspaceEvent(old,user,id,'imported',{},at+2);
    if(item.exported)appendWorkspaceEvent(old,user,id,'exported',{},at+3);
    old.prepare('UPDATE videos SET preview_path=?,preview_requested_at=? WHERE id=?').run(item.preview||null,item.requested||null,id);
    return {...item,id,before:old.prepare('SELECT * FROM videos WHERE id=?').get(id) as Record<string,unknown>};
  });
  old.close();
  const upgraded=openDatabase(path);
  try{for(const record of records){
    const row=upgraded.prepare('SELECT * FROM videos WHERE id=?').get(record.id);
    assert.deepEqual(row,{...record.before,preview_requested_at:record.expected==='clear'?null:record.before.preview_requested_at},record.name);
  }
  assert.equal(upgraded.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);
  assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version=48').pluck().get(),'clear_draft_preview_requests');
  upgraded.prepare('UPDATE videos SET preview_requested_at=123 WHERE id=?').run(records.find(row=>row.name==='draft')!.id);
  }finally{upgraded.close();}
  const reopened=openDatabase(path);
  try{assert.equal(reopened.prepare('SELECT preview_requested_at FROM videos WHERE id=?').pluck().get(records.find(row=>row.name==='draft')!.id),123);}
  finally{reopened.close();}
});

test('工作台轮询：交件、剪辑、读数、设置、人员和账号变动立即突破旧 ETag',async()=>{
  let tag='';
  const poll=()=>app.inject({url:'/api/workspace',headers:{...headers.a,...(tag?{'if-none-match':tag}:{})}});
  const changed=async()=>{
    const response=await poll();assert.equal(response.statusCode,200,response.body);
    assert.notEqual(response.headers.etag,tag);tag=response.headers.etag as string;
    assert.equal((await poll()).statusCode,304);
    return response.json();
  };
  await changed();
  const id=await video('a','submit');
  assert.equal((await changed()).items.find((v:any)=>v.id===id).st,'make');
  clock++;
  appendWorkspaceEvent(db,getUser(db,ids.a)!,id,'ready',{draft:true},clock);
  assert.equal((await changed()).items.find((v:any)=>v.id===id).draft,true);
  clock++;
  appendWorkspaceEvent(db,getUser(db,ids.a)!,id,'imported',{},clock);
  assert.equal((await changed()).items.find((v:any)=>v.id===id).draft,false);
  const addStat=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,likes,shares,captured_at,match_method,demo) VALUES(?,?,?,'poll-work','轮询夹具',?,?,?,?,?,'publication',1)");
  const previous=randomUUID(),latest=randomUUID();
  addStat.run(previous,ids.aa,id,clock-1000,10,1,1,clock-1);
  addStat.run(latest,ids.aa,id,clock-1000,100,2,3,clock);
  // A future snapshot must not replace the latest visible capture.
  addStat.run(randomUUID(),ids.aa,id,clock-1000,999,9,9,clock+60000);
  let dto=await changed();assert.equal(dto.items.find((v:any)=>v.id===id).plays,'100');assert.equal(dto.stats.plays,100);
  db.prepare('UPDATE account_stats SET plays=200 WHERE id=?').run(latest);
  dto=await changed();assert.equal(dto.items.find((v:any)=>v.id===id).plays,'200');assert.equal(dto.stats.plays,200);
  db.prepare('DELETE FROM account_stats WHERE id=?').run(latest);
  dto=await changed();assert.equal(dto.items.find((v:any)=>v.id===id).plays,'10');
  db.prepare("UPDATE accounts SET name='改名后的号' WHERE id=?").run(ids.aa);
  assert.equal((await changed()).accounts.find((a:any)=>a.id===ids.aa).name,'改名后的号');
  db.prepare("UPDATE users SET name='改名后的同事' WHERE id=?").run(ids.b);
  assert.equal((await changed()).publishAccounts.find((a:any)=>a.id===ids.ab).ownerName,'改名后的同事');
  setPerfEnabled(db,false,clock);
  assert.equal((await changed()).config.perfEnabled,false);
  db.prepare("UPDATE groups SET library_root='Z:\\轮询测试' WHERE id='g1'").run();
  assert.equal((await changed()).config.libraryRoot,'Z:\\轮询测试');
  clock++;
  appendWorkspaceEvent(db,getUser(db,ids.a)!,id,'publication_result',{publicationId:randomUUID(),accountId:ids.aa,result:'published',publishedAt:clock,description:'轮询发布夹具'},clock);
  assert.equal((await changed()).todayPublished,1);
});

test('工作台最新读数：共用号可见、停用号排除，同片多号仍按账号和作品顺序选计数',async()=>{
  const id=await video();
  db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(ids.ab,ids.a,clock);
  const insert=db.prepare('INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method,demo) VALUES(?,?,?,?,?,?,?,?,\'publication\',1)');
  for(const [account,external,plays] of [[ids.ab,'b',200],[ids.aa,'z',100],[ids.aa,'a',50]] as const){
    insert.run(randomUUID(),account,id,external,'夹具',clock-1000,plays,clock-1);
    insert.run(randomUUID(),account,id,external,'夹具',clock-1000,plays+1,clock);
  }
  const expected=db.prepare(`SELECT * FROM (SELECT s.*,ROW_NUMBER() OVER(PARTITION BY s.account_id,s.external_id ORDER BY s.captured_at DESC,s.id DESC) n FROM account_stats s JOIN accounts a ON a.id=s.account_id WHERE a.retired_at IS NULL AND (a.user_id=? OR EXISTS(SELECT 1 FROM account_users au WHERE au.account_id=a.id AND au.user_id=?)) AND s.captured_at<=?) WHERE n=1`).all(ids.a,ids.a,clock) as any[];
  let dto=await workspace();assert.equal(dto.items.find((v:any)=>v.id===id).plays,expected[0].plays.toLocaleString('en-US'));
  assert.equal(dto.stats.plays,expected.reduce((n,s)=>n+s.plays,0));
  db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(clock,ids.ab);
  dto=await workspace();assert.equal(dto.accounts.some((a:any)=>a.id===ids.ab),false);assert.equal(dto.stats.plays,152);
});
test('同片多条定时时，卡片沿用原来先取到的一条，发布单仍用最近的时间', async () => {
  const id = await video(), job = randomUUID();
  db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,?,0,?)")
    .run(job,ids.a,job,'fixture',clock);
  const insert = db.prepare(`
    INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_name,is_original,
      description,short_title,ai_label,result,updated_at)
    VALUES (?,?,?,?,?,?,'产品',1,'','','','scheduled',?)
  `);
  for (const [account,at] of [[ids.aa,clock+120_000],[ids.ab,clock+60_000]] as const) {
    insert.run(randomUUID(),job,id,account,randomUUID(),at,clock);
  }
  const previous = db.prepare("SELECT p.*,j.rename_after FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.result='scheduled'")
    .get(ids.a) as {scheduled_at:number};
  const when = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,
  }).format(previous.scheduled_at);
  const dto = await workspace(), item = dto.items.find((v:any)=>v.id===id);
  assert.equal(item.when,'定时 · '+when);
  assert.equal(item.st,'done');
  assert.equal(dto.publishDay.nextAt,clock+60_000);
});
test('文件夹认回：带原片 videoId 不新建，保留原题、产品、文案、来源和编号，重复请求也只一条',async()=>{
  const {id,file}=await folderExportFixture(),before=(await workspace()).items.find((item:any)=>item.id===id);
  for(let n=0;n<2;n++){
    const response=await post('/files',{origin:'folder',folderExportMatch:true,files:[file]});assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json().recognized,[id]);assert.deepEqual(response.json().accepted,[id]);
    const item=response.json().workspace.items.find((item:any)=>item.id===id);
    for(const key of ['displayName','title','product','script','fileKey','source'])assert.equal(item[key],before[key],key);
    assert.equal(item.st,'pub');
    assert.equal(item.folderName,file.folderName);
    assert.equal(item.folderAddedAt,clock);
  }
  assert.equal(db.prepare('SELECT COUNT(*) FROM videos WHERE user_id=?').pluck().get(ids.a),1);
  const source=db.prepare('SELECT * FROM source_files WHERE video_id=?').get(id) as any;
  assert.equal(source.origin,'submit');assert.equal(source.folder_ref,file.folderRef);assert.notEqual(source.filename,file.filename);
  assert.equal((repostHistory(id).events as any[]).filter(event=>event.type==='exported').length,1);
});
test('文件夹认回：老宿主缺能力开关及 videoId，仍按本机片新建；老网页请求保持旧响应',async()=>{
  const {file}=await folderExportFixture();
  const legacy=await post('/files',{origin:'folder',files:[{fileKey:'local:legacy-export',filename:file.filename}]});
  assert.equal(legacy.statusCode,200,legacy.body);assert.equal(legacy.json().recognized,undefined);assert.equal(legacy.json().accepted.length,1);
  const oldPage=await post('/files',{origin:'folder',files:[file]});assert.equal(oldPage.statusCode,200,oldPage.body);assert.equal(oldPage.json().recognized,undefined);assert.deepEqual(oldPage.json().accepted,[]);
  const unmatched=await post('/files',{origin:'folder',folderExportMatch:true,files:[{fileKey:'local:unmatched-export',filename:'没认上的.mp4'}]});
  assert.equal(unmatched.statusCode,200,unmatched.body);assert.equal(unmatched.json().accepted.length,1);assert.deepEqual(unmatched.json().recognized,[]);
});
for(const status of ['published','scheduled'] as const)test('文件夹认回：登记前变成'+status+'仍跳过，不新建、不改历史',async()=>{
  const {id,file}=await folderExportFixture();if(status==='published')repostPublished(id);else await repostJob(id,'scheduled');
  const before=repostHistory(id),response=await post('/files',{origin:'folder',folderExportMatch:true,trafficRepost:true,files:[{...file,traffic:true}]});
  assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json().accepted,[]);assert.deepEqual(response.json().recognized,[]);assert.deepEqual(response.json().reposted,[]);
  assert.deepEqual(response.json().skipped,[{videoId:id,status}]);assert.deepEqual(repostHistory(id),before);
  assert.equal(db.prepare('SELECT COUNT(*) FROM videos WHERE user_id=?').pluck().get(ids.a),1);
});
test('文件夹认回：别人的片、错误编号和非剪辑来源拒绝，整批回滚',async()=>{
  const a=await folderExportFixture(),b=await folderExportFixture('b');
  let response=await post('/files',{origin:'folder',folderExportMatch:true,files:[b.file]});assert.equal(response.statusCode,403);
  response=await post('/files',{origin:'folder',folderExportMatch:true,files:[{...a.file,fileKey:'local:wrong'}]});assert.equal(response.statusCode,409);
  const folder=await video(),fileKey=db.prepare('SELECT file_key FROM source_files WHERE video_id=?').pluck().get(folder);
  response=await post('/files',{origin:'folder',folderExportMatch:true,files:[{...a.file,videoId:folder,fileKey}]});assert.equal(response.statusCode,409);
  const before=repostHistory(a.id);
  response=await post('/files',{origin:'folder',folderExportMatch:true,files:[a.file,{...a.file,fileKey:'local:wrong'}]});assert.equal(response.statusCode,409);assert.deepEqual(repostHistory(a.id),before);
});
test('文件夹认回：缺 exported 回执时不伪造导出、不新建',async()=>{
  const id=await video('a','submit'),user=getUser(db,ids.a)!;appendWorkspaceEvent(db,user,id,'ready',{},stamp+1);
  const fileKey=db.prepare('SELECT file_key FROM source_files WHERE video_id=?').pluck().get(id);
  const response=await post('/files',{origin:'folder',folderExportMatch:true,files:[{fileKey,videoId:id,filename:'未确认.mp4'}]});
  assert.equal(response.statusCode,409);assert.equal(response.json().code,'FOLDER_EXPORT_SYNC_WAIT');
  assert.equal(db.prepare('SELECT COUNT(*) FROM videos WHERE user_id=?').pluck().get(ids.a),1);
});
// These repost cases deliberately use the existing authenticated loopback harness.
async function repostFixture(traffic = true) {
  const file = {fileKey: randomUUID(), filename: "流量重发合成.mp4", folderRef: "synthetic-repost", folderName: "待发", accountId: ids.aa, traffic, product: "牛肉丸"};
  const response = await post("/files", {origin: "folder", files: [file]});
  assert.equal(response.statusCode, 200, response.body);
  return {file, id: response.json().accepted[0] as string};
}
function repostPublished(id: string) {
  appendWorkspaceEvent(db, getUser(db, ids.a)!, id, "publication_result", {
    publicationId: randomUUID(), accountId: ids.aa, description: "旧片发布描述", result: "published", publishedAt: stamp - 1000,
  }, stamp);
}
async function repostJob(id: string, result: "pending" | "scheduled" | "uncertain") {
  const response = await post("/publish-jobs", {requestId: randomUUID(), items: [{videoId: id, accountId: ids.aa,
    scheduledAt: stamp + 86400000, productLink: null, productName: "", isOriginal: true, description: "旧定时描述", shortTitle: "", aiLabel: "AI"}]});
  assert.equal(response.statusCode, 200, response.body);
  const job = response.json();
  if (result !== "pending") {
    const response = await post("/publish-jobs/" + job.id + "/results", {results: [{itemId: job.items[0].id, eventId: randomUUID(), result}]});
    assert.equal(response.statusCode, 200, response.body);
  }
  return job;
}
function repostHistory(id: string) {
  return {
    video: db.prepare("SELECT * FROM videos WHERE id=?").get(id),
    publications: db.prepare("SELECT * FROM publications WHERE video_id=? ORDER BY rowid").all(id),
    events: db.prepare("SELECT * FROM video_events WHERE json_extract(payload_json,'$.video_id')=? ORDER BY rowid").all(id),
    items: db.prepare("SELECT * FROM publish_items WHERE video_id=? ORDER BY rowid").all(id),
    stats: db.prepare("SELECT * FROM account_stats WHERE video_id=? ORDER BY rowid").all(id),
  };
}
test("流量重发：已发开新行，保留旧记录、事件和数据，号只取本次路径", async () => {
  const {file, id} = await repostFixture(); repostPublished(id);
  db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method,demo) VALUES(?,?,?,'synthetic-repost','旧数据',?,123,?,'publication',1)").run(randomUUID(),ids.aa,id,stamp-1000,stamp);
  const history = repostHistory(id);
  const response = await post("/files", {origin: "folder", trafficRepost: true, files: [{...file, traffic: false, accountId: null}]});
  assert.equal(response.statusCode, 200, response.body);
  const r = response.json(), [next] = r.accepted;
  assert.ok(next && next !== id); assert.deepEqual(r.reposted, [next]); assert.deepEqual(r.skipped, []); assert.deepEqual(r.duplicates, []);
  assert.deepEqual(repostHistory(id), history);
  assert.equal(db.prepare("SELECT file_key FROM source_files WHERE video_id=?").pluck().get(id), "repost:" + id);
  const source = db.prepare("SELECT * FROM source_files WHERE video_id=?").get(next) as any;
  assert.equal(source.file_key, file.fileKey); assert.equal(source.product_confirmed, 0);
  assert.equal(JSON.parse(source.source_json).traffic, true); assert.equal(JSON.parse(source.source_json).cartRequiresChoice, false);
  assert.equal(JSON.parse(source.source_json).folderName, "待发");
  const v = db.prepare("SELECT * FROM videos WHERE id=?").get(next) as any;
  assert.equal(v.product, "流量视频"); assert.equal(v.account_id, null); assert.equal(v.status, "ready");
  assert.deepEqual((repostHistory(next).events as any[]).map(e => e.type), ["submitted", "ready"]);
  assert.equal(r.workspace.items.find((i: any) => i.id === next).fileKey, file.fileKey);
  assert.equal(r.workspace.items.find((i: any) => i.id === id).fileKey, "repost:" + id);
});
test("流量重发：老宿主缺开关仍跳过已发", async () => {
  const {file, id} = await repostFixture(); repostPublished(id);
  const response = await post("/files", {origin: "folder", files: [file]});
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().accepted, []); assert.deepEqual(response.json().reposted, []);
  assert.deepEqual(response.json().skipped, [{videoId: id, status: "published"}]);
});
test("流量重发：可以换到本人的另一个号，不继承旧号", async () => {
  const {file, id} = await repostFixture(); repostPublished(id);
  const accountId = randomUUID();
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,'重发另一个号',?,'g1',1)").run(accountId,ids.a);
  const response = await post("/files", {origin: "folder", trafficRepost: true, files: [{...file,accountId}]});
  assert.equal(response.statusCode, 200, response.body);
  const r = response.json(); assert.equal(r.reposted.length,1);
  assert.equal(r.workspace.items.find((i:any)=>i.id===r.reposted[0]).accountId,accountId);
  assert.equal(db.prepare("SELECT account_id FROM videos WHERE id=?").pluck().get(id),ids.aa);
});
test("流量重发：新行插入失败，旧 key 和历史一起回滚", async () => {
  const {file, id} = await repostFixture(); repostPublished(id);
  const history = repostHistory(id);
  db.exec("CREATE TRIGGER reject_repost BEFORE INSERT ON source_files BEGIN SELECT RAISE(ABORT,'synthetic repost rollback'); END");
  const response = await post("/files", {origin: "folder", trafficRepost: true, files: [file]});
  assert.equal(response.statusCode,500);
  assert.equal(db.prepare("SELECT file_key FROM source_files WHERE video_id=?").pluck().get(id),file.fileKey);
  assert.equal(db.prepare("SELECT COUNT(*) FROM videos WHERE user_id=?").pluck().get(ids.a),1);
  assert.deepEqual(repostHistory(id),history);
});
test("流量重发：已定时开新行，保留旧定时和本次指定号", async () => {
  const {file, id} = await repostFixture(); await repostJob(id, "scheduled");
  const history = repostHistory(id);
  const response = await post("/files", {origin: "folder", trafficRepost: true, files: [file]});
  assert.equal(response.statusCode, 200, response.body);
  const r = response.json(); assert.equal(r.accepted.length, 1); assert.deepEqual(r.reposted, r.accepted); assert.deepEqual(r.skipped, []);
  assert.deepEqual(repostHistory(id), history);
  assert.equal(r.workspace.items.find((i: any) => i.id === r.accepted[0]).accountId, ids.aa);
  assert.ok(r.workspace.pendingRecords.some((i: any) => i.videoId === id && i.result === "scheduled"));
});
test("流量重发：带货已发仍跳过，不能靠本次 traffic 伪装", async () => {
  const {file, id} = await repostFixture(false); repostPublished(id);
  const response = await post("/files", {origin: "folder", trafficRepost: true, files: [{...file, traffic: true}]});
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().reposted, []); assert.deepEqual(response.json().accepted, []);
  assert.deepEqual(response.json().skipped, [{videoId: id, status: "published"}]);
});
test("流量重发：ready 未定时只是重复", async () => {
  const {file, id} = await repostFixture();
  const response = await post("/files", {origin: "folder", trafficRepost: true, files: [file]});
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().reposted, []); assert.deepEqual(response.json().accepted, []);
  assert.deepEqual(response.json().duplicates, [id]); assert.deepEqual(response.json().skipped, []);
});
test("流量重发：旧 publication 单独待核对，没有 publish_item 也不重发", async () => {
  const {file,id}=await repostFixture();repostPublished(id);
  appendWorkspaceEvent(db,getUser(db,ids.a)!,id,"publication_result",{
    publicationId:randomUUID(),accountId:ids.aa,description:"旧宿主待核对",result:"uncertain",
  },stamp+1);
  assert.equal(db.prepare("SELECT COUNT(*) FROM publish_items WHERE video_id=?").pluck().get(id),0);
  const history=repostHistory(id);
  const response=await post("/files",{origin:"folder",trafficRepost:true,files:[file]});
  assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(response.json().accepted,[]);assert.deepEqual(response.json().reposted,[]);
  assert.deepEqual(response.json().duplicates,[id]);assert.deepEqual(repostHistory(id),history);
});
for (const result of ["pending", "uncertain"] as const) for (const published of [false, true]) {
  test("流量重发：" + result + (published ? " 即使标成已发" : "") + " 也不能重发", async () => {
    const {file, id} = await repostFixture(); await repostJob(id, result);
    if (published) repostPublished(id);
    const history = repostHistory(id);
    const response = await post("/files", {origin: "folder", trafficRepost: true, files: [file]});
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().reposted, []); assert.deepEqual(response.json().accepted, []);
    assert.deepEqual(response.json().duplicates, [id]); assert.deepEqual(repostHistory(id), history);
  });
}
test("流量重发：连续两次重发，三条生命周期都留着", async () => {
  const {file, id} = await repostFixture(); let current = id;
  const all = [id];
  for (let n = 0; n < 2; n++) {
    repostPublished(current);
    const response = await post("/files", {origin: "folder", trafficRepost: true, files: [file]});
    assert.equal(response.statusCode, 200, response.body);
    const [next] = response.json().reposted; assert.ok(next && !all.includes(next));
    assert.equal(db.prepare("SELECT file_key FROM source_files WHERE video_id=?").pluck().get(current), "repost:" + current);
    current = next; all.push(next);
  }
  for (const v of all) assert.ok(db.prepare("SELECT id FROM videos WHERE id=?").get(v));
  assert.equal(db.prepare("SELECT file_key FROM source_files WHERE video_id=?").pluck().get(current), file.fileKey);
});
test("流量重发：knownFiles 返回严格布尔 traffic；submit 的开关被忽略", async () => {
  const {file, id} = await repostFixture(); const commerce = await repostFixture(false);
  let w = await workspace();
  assert.equal(w.knownFiles.find((k: any) => k.fileKey === file.fileKey).traffic, true);
  assert.equal(w.knownFiles.find((k: any) => k.fileKey === commerce.file.fileKey).traffic, false);
  db.prepare("UPDATE source_files SET source_json=json_set(source_json,'$.traffic',1) WHERE video_id=?").run(commerce.id);
  w = await workspace(); assert.equal(w.knownFiles.find((k: any) => k.fileKey === commerce.file.fileKey).traffic, false);
  repostPublished(id);
  const response = await post("/files", {origin: "submit", trafficRepost: true, files: [file]});
  assert.equal(response.statusCode, 200, response.body); assert.deepEqual(response.json().accepted, []);
  assert.deepEqual(response.json().duplicates, [id]); assert.equal(response.json().reposted, undefined);
  const fresh = await post("/files", {origin: "folder", trafficRepost: true, files: [{fileKey: randomUUID(), filename: "新带货.mp4"}]});
  assert.equal(fresh.statusCode, 200, fresh.body); assert.deepEqual(fresh.json().reposted, []);
});

test("流量登记和切换保留原文与产品，旧客户端照常登记", async () => {
  const files = [
    {fileKey: randomUUID(), filename: "科普原名.mp4", copy: "保留科普原文", traffic: true},
    {fileKey: randomUUID(), filename: "旧宿主.mp4"},
    {fileKey: randomUUID(), filename: "普通片.mp4", product: "牛肉丸", traffic: false},
  ];
  const registered = await post("/files", {origin: "folder", files});
  assert.equal(registered.statusCode, 200, registered.body);
  const [traffic, legacy, commerce] = registered.json().accepted;
  const get = async (id: string) => (await workspace()).items.find((item: any) => item.id === id);
  const product = (id: string) => db.prepare("SELECT product FROM videos WHERE id=?").pluck().get(id);
  const source = (id: string) => db.prepare("SELECT product_confirmed,source_json FROM source_files WHERE video_id=?").get(id) as any;
  assert.equal(product(traffic), "流量视频");
  assert.equal(source(traffic).product_confirmed, 0);
  assert.equal(JSON.parse(source(traffic).source_json).traffic, true);
  assert.equal((await get(traffic)).traffic, true);
  assert.equal((await get(traffic)).product, "");
  assert.equal((await get(traffic)).script, files[0].copy);
  assert.equal((await get(traffic)).displayName, "科普原名");
  assert.equal(product(legacy), "待选产品");
  assert.equal((await get(legacy)).traffic, false);
  assert.equal((await get(commerce)).traffic, false);
  assert.equal((await get(commerce)).cartRequiresChoice, false);
  assert.ok(!(await workspace()).catalog.names.includes("流量视频"));

  const setTraffic = (id: string, flag: boolean) => post("/videos/" + id, {traffic: flag}, "a", "PATCH");
  for (const flag of [true, false]) {
    const changed = await setTraffic(commerce, flag);
    assert.equal(changed.statusCode, 200, changed.body);
    const item = await get(commerce);
    assert.equal(item.traffic, flag);
    assert.equal(item.cartRequiresChoice, !flag);
    assert.equal(item.product, "牛肉丸");
    assert.equal(item.namingInput.product, "牛肉丸");
  }

  const owner = getUser(db, ids.a)!;
  const eventOnly = randomUUID();
  appendWorkspaceEvent(db, owner, eventOnly, "submitted", {
    line: "talk", product: "牛肉丸", copy: "仅有历史事件", accountId: ids.aa, duration: 2,
  }, clock);
  appendWorkspaceEvent(db, owner, eventOnly, "ready", {}, clock);
  const before = await get(eventOnly);
  assert.equal((await setTraffic(eventOnly, true)).statusCode, 200);
  const after = await get(eventOnly);
  assert.equal(after.traffic, true);
  assert.equal(after.fileKey, before.fileKey);
  assert.deepEqual(after.namingInput, before.namingInput);
});

test("成片文件名按公司产品库与叫法归一，正常产品和流量不改，认不出留待选", async () => {
  const libraryId=randomUUID(),otherLibraryId=randomUUID();
  db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,?,?, ?,1)').run(libraryId,'牛友约牛肉丸',stamp,stamp);
  db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,?,?, ?,1)').run(otherLibraryId,'隔组正式产品',stamp,stamp);
  db.prepare('INSERT INTO library_product_aliases VALUES(?,?)').run(libraryId,'牛肉丸');
  db.prepare('INSERT INTO library_product_aliases VALUES(?,?)').run(otherLibraryId,'隔组品');
  db.prepare("INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES (?,?,?,?,?,1)")
    .run('g1','牛肉丸','牛友约牛肉丸',ids.a,stamp);
  db.prepare("INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES (?,?,?,?,?,1)")
    .run('g2','隔组品','隔组正式产品',ids.c,stamp);
  const owner=getUser(db,ids.a)!;
  appendWorkspaceEvent(db,owner,randomUUID(),'submitted',{line:'autoedit',accountId:null,copy:'合成文案',product:'安然-潮汕牛肉丸(三个放心点款)-有关部',duration:2},stamp);
  const products=['安然-潮汕牛肉丸(三个放心点款)-有关部.mp4','安然-完全陌生品-一段话','已有正常名称','安然-隔组品-结尾','安然-牛友约牛肉丸-结尾'];
  const r=await post('/files',{origin:'folder',files:[...products.map(product=>({fileKey:'make:'+randomUUID(),filename:product,product})),{fileKey:'make:'+randomUUID(),filename:'流量原片.mp4',product:products[0],traffic:true}]});
  assert.equal(r.statusCode,200,r.body);
  const rows=r.json().accepted.map((id:string)=>db.prepare('SELECT v.product,s.product_confirmed,s.source_json FROM videos v JOIN source_files s ON s.video_id=v.id WHERE v.id=?').get(id)) as any[];
  assert.deepEqual(rows.map(r=>[r.product,r.product_confirmed]),[['牛友约牛肉丸',1],['待选产品',0],['已有正常名称',1],['隔组正式产品',1],['牛友约牛肉丸',1],['流量视频',0]]);
  assert.equal(JSON.parse(rows[0].source_json).product,'牛友约牛肉丸');
  assert.equal(JSON.parse(rows[1].source_json).product,'');
});

test('非 make 成片的文件名式产品按原样登记，文件夹与手填均不重认',async()=>{
  db.prepare("INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES (?,?,?,?,?,1)")
    .run('g1','牛肉丸','牛友约牛肉丸',ids.a,stamp);
  const product='安然-潮汕牛肉丸(三个放心点款)-有关部';
  for(const origin of ['folder','submit']){
    const r=await post('/files',{origin,files:[{fileKey:randomUUID(),filename:product+'.mp4',product}]});
    assert.equal(r.statusCode,200,r.body);
    const row=db.prepare('SELECT v.product,s.product_confirmed,s.source_json FROM videos v JOIN source_files s ON s.video_id=v.id WHERE v.id=?').get(r.json().accepted[0]) as any;
    assert.equal(row.product,product);assert.equal(row.product_confirmed,1);assert.equal(JSON.parse(row.source_json).product,product);
  }
});

test("流量发布忽略旧挂车，发布后不覆盖同号带货的习惯", async () => {
  const commerce = await video(), traffic = await video();
  const owner = getUser(db, ids.a)!;
  const published = (videoId: string, publicationId: string, at: number, isOriginal: boolean, description: string) =>
    appendWorkspaceEvent(db, owner, videoId, "publication_result", {
      publicationId, accountId: ids.aa, result: "published", publishedAt: at, isOriginal, description,
    }, at);
  published(commerce, randomUUID(), stamp - 10_000, false, "带货描述");
  const patch = () => post("/videos/" + traffic, {traffic: true}, "a", "PATCH");
  assert.equal((await patch()).statusCode, 200);
  const job = await post("/publish-jobs", {requestId: randomUUID(), items: [{
    videoId: traffic, accountId: ids.aa, scheduledAt: null, productLink: "weixinstorehs/123456",
    productName: "旧购物车", description: "科普描述", isOriginal: true,
  }]});
  assert.equal(job.statusCode, 200, job.body);
  const [item] = job.json().items;
  assert.equal(item.product_link, null);
  assert.equal(item.product_name, "");
  assert.equal((await patch()).statusCode, 409);
  published(traffic, item.publication_id, stamp, true, "科普描述");
  const dto = await workspace();
  assert.equal(dto.accounts.find((a: any) => a.id === ids.aa).isOriginal, 0);
  assert.equal(dto.descriptions["牛肉丸"], "带货描述");
  assert.equal(db.prepare("SELECT last_published_at FROM accounts WHERE id=?").pluck().get(ids.aa), stamp);
});

test('统一命名：服务器给卡片同名加篇号，持久任务短号，跨人元数据写入原子拒绝',async()=>{
  const a=await video('a','submit'),b=await video('a','submit'),other=await video('b','submit');
  for(const [id,part] of [[a,'05'],[b,'06']]){
    db.prepare('UPDATE source_files SET filename=? WHERE video_id=?').run('小山雀-牛肉丸-近很多粉丝呢提醒-篇'+part+'.mp4',id);
    db.prepare('UPDATE videos SET copy=? WHERE id=?').run('近很多，粉丝呢提醒。',id);
  }
  const names=(await workspace()).items.map((v:any)=>v.displayName);
  assert.deepEqual(new Set(names),new Set(['小山雀-牛肉丸-近很多粉丝-篇05','小山雀-牛肉丸-近很多粉丝-篇06']));
  const taskId=randomUUID()+'.3';
  assert.equal((await post('/video-names',{items:[{videoId:a,taskId}]})).statusCode,200);
  assert.equal((await workspace()).items.find((v:any)=>v.id===a).taskId,taskId);
  assert.equal((await post('/video-names',{items:[{videoId:b,taskId},{videoId:other,taskId}]})).statusCode,403);
  assert.equal((await workspace()).items.find((v:any)=>v.id===b).taskId,undefined);
  assert.equal((await workspace()).config.unifiedNaming,1);
});

test('文件夹显示原名及重名短号，任务命名元数据仍可原样登记',async()=>{
  const a=await video(),b=await video();
  const filename='11.3米老诺特骨胶原1.mp4';
  db.prepare('UPDATE source_files SET filename=? WHERE video_id IN (?,?)').run(filename,a,b);
  const taskId=randomUUID()+'.3';
  const response=await post('/video-names',{items:[{videoId:a,taskId,talent:'米老'}]});
  assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(response.json(),{ok:true});
  const items=(await workspace()).items;
  const first=items.find((row:any)=>row.id===a);
  const second=items.find((row:any)=>row.id===b);
  assert.equal(first.displayName,'11.3米老诺特骨胶原1-'+a.slice(0,8));
  assert.equal(second.displayName,'11.3米老诺特骨胶原1-'+b.slice(0,8));
  assert.equal(first.taskId,taskId);
  assert.equal(first.namingInput.talent,'米老');
  assert.equal(first.namingInput.filename,filename);
});

for (const line of ['dedup', 'remix']) test('已有' + line + '成品新拖入：登记子文件夹名，刷新仍能粘贴认回，旧行不补', async () => {
  const id = await video(), untouched = await video();
  db.prepare('UPDATE videos SET line=? WHERE id=?').run(line, id);
  const source = db.prepare('SELECT * FROM source_files WHERE video_id=?').get(id) as any;
  const folderName = line === 'dedup' ? '11.12牛肉丸去重' : '11.12牛肉丸混剪';
  const filename = 'e50ff04cd200c98375aacb8515e7371e-' + (line === 'dedup' ? '去重' : '混剪') + '-1.mp4';
  const file = {fileKey: source.file_key, filename, folderRef: 'synthetic-child-folder', folderName};
  const response = await post('/files', {origin: 'folder', files: [file]});
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().duplicates, [id]);
  for (const dto of [response.json().workspace, await workspace()]) {
    const item = dto.items.find((row: any) => row.id === id);
    assert.equal(item.folderName, folderName);
    assert.equal(item.file, filename);
    assert.equal(item.folderRef, file.folderRef);
    assert.equal(item.folderAddedAt, clock);
    assert.equal(item.st, 'pub');
    assert.equal(dto.items.find((row: any) => row.id === untouched).folderName, undefined);
  }
  const saved = db.prepare('SELECT * FROM source_files WHERE video_id=?').get(id) as any;
  assert.equal(JSON.parse(saved.source_json).folderName, folderName);
  assert.equal(JSON.parse(saved.source_json).copy, JSON.parse(source.source_json).copy);
  assert.equal(saved.origin, source.origin);
});

test("新文件夹登记保留文件夹名给分号用，旧数据和普通重复登记不补写", async () => {
  const oldId = await video();
  const file = {fileKey: randomUUID(), filename: "11.3米老诺特骨胶原1.mp4", folderRef: "opaque"};
  const register = (folderName: string) => post("/files", {origin: "folder", files: [{...file, folderName}]});
  assert.equal((await register("长".repeat(101))).statusCode, 400);
  const first = await register("安然");
  assert.equal(first.statusCode, 200, first.body);
  const [id] = first.json().accepted;
  const duplicate = await register("周周见");
  assert.equal(duplicate.statusCode, 200, duplicate.body);
  assert.deepEqual(duplicate.json().duplicates, [id]);

  const items = (await workspace()).items;
  const item = items.find((row: any) => row.id === id);
  assert.equal(item.folderName, "安然");
  assert.equal(item.namingInput.talent, undefined);
  assert.equal(items.find((row: any) => row.id === oldId).folderName, undefined);
});

test('交剪辑封面：making有图立即显示，coverPath原样可空；剪映里和ready原图逻辑保留',async()=>{
  const making=await video('a','submit'),noCover=await video('a','submit'),ready=await video(),draft=await video('a','submit');
  db.prepare('UPDATE videos SET cover_path=? WHERE id=?').run('/api/media/synthetic-making',making);
  db.prepare('UPDATE videos SET cover_path=? WHERE id=?').run('/api/media/synthetic-ready',ready);
  db.prepare("UPDATE videos SET status='in_jianying',imported_at=NULL,cover_path=? WHERE id=?").run('/api/media/synthetic-draft',draft);
  const items=(await workspace()).items,find=(id:string)=>items.find((item:any)=>item.id===id);
  assert.equal(find(making).st,'make');assert.equal(find(making).img,'/api/media/synthetic-making');assert.equal(find(making).coverPath,'/api/media/synthetic-making');
  assert.equal(find(noCover).coverPath,null);assert.equal(find(noCover).img,'');assert.equal(find(ready).img,'/api/media/synthetic-ready');assert.equal(find(draft).img,'/api/media/synthetic-draft');
  // Old hosts only read the established keys, and do not reject extra ones.
  const {id,fileKey,img}=find(making);assert.deepEqual({id,fileKey,img},{id:making,fileKey:find(making).fileKey,img:'/api/media/synthetic-making'});
});

test("新好麦：第3轮旧库增加后续迁移，保留人员、片子、发布单和旧结果", () => {
  const path=resolve(directory,"upgrade.sqlite"),old=new Database(path);
  old.exec("PRAGMA foreign_keys=ON;CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)");
  for(const m of migrations.filter(m=>m.version<=4)){old.exec(m.sql);old.prepare("INSERT INTO schema_migrations VALUES(?,?,?,?)").run(m.version,m.name,createHash("sha256").update(m.sql).digest("hex"),stamp);}
  const person=randomUUID(),account=randomUUID(),v=randomUUID(),job=randomUUID(),item=randomUUID();
  old.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES(?,?,?,'g1','member',?,?,?)").run(person,"原人员","13812345678",hash,stamp,stamp);
  old.prepare("INSERT INTO accounts(id,name,group_id,user_id) VALUES(?,'原视频号','g1',?)").run(account,person);
  old.prepare("INSERT INTO videos(id,line,user_id,account_id,product,status,submitted_at,updated_at) VALUES(?,'autoedit',?,?,'原片','ready',?,?)").run(v,person,account,stamp,stamp);
  old.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES(?,?,?,'original',1,?)").run(job,person,randomUUID(),stamp);
  old.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at) VALUES(?,?,?,?,?,'原产品',1,'原描述','','AI','failed',?)").run(item,job,v,account,randomUUID(),stamp);old.close();
  const upgraded=openDatabase(path);try{assert.deepEqual(upgraded.prepare("SELECT avatar_filename,avatar_at FROM accounts WHERE id=?").get(account),{avatar_filename:null,avatar_at:null});assert.equal(upgraded.prepare("SELECT COUNT(*) FROM account_sales").pluck().get(),0);const row=upgraded.prepare("SELECT * FROM publish_items WHERE id=?").get(item) as any;assert.equal(row.message,"");assert.equal(row.description,"原描述");assert.equal(row.result,"failed");assert.equal(row.ai_label,"AI");assert.equal(row.comment_selection,0);assert.equal(upgraded.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);assert.equal((upgraded.prepare("SELECT retired_at FROM accounts WHERE id=?").get(account) as any).retired_at,null);assert.equal(row.external_id,null);assert.equal(row.published_at,null);assert.equal(row.not_started,0);assert.equal((upgraded.prepare("SELECT name FROM users WHERE id=?").get(person) as any).name,"原人员");assert.equal((upgraded.prepare("SELECT COUNT(*) n FROM schema_migrations").get() as any).n,migrations.length);}finally{upgraded.close();}
});

test("新好麦第3轮：只有草稿的ready进入剪映里，待导入/已导入分开，queued不把草稿变成成片，旧事件保持兼容", async()=>{
  const jpeg=await sharp({create:{width:16,height:24,channels:3,background:"#003cff"}}).jpeg().toBuffer();
  const created=await post("/files",{origin:"submit",files:[{fileKey:randomUUID(),filename:"测试草稿.mp4",folderRef:"",product:"牛肉丸",accountId:ids.aa,copy:"测试正文",duration:2,draftThumbnail:"data:image/jpeg;base64,"+jpeg.toString("base64")}]});
  assert.equal(created.statusCode,200,created.body);const id=created.json().accepted[0];
  const report=async(type:string,data:any,at:number)=>{const r=await app.inject({method:"POST",url:"/api/ingest/events",headers:headers.a,payload:{events:[{client_event_id:randomUUID(),video_id:id,type,occurred_at:at,data}]}});assert.equal(r.statusCode,200,r.body);};
  await report("ready",{draft:true},stamp+1);let item=(await workspace()).items.find((v:any)=>v.id===id);assert.equal(item.st,"jy");assert.equal(item.draft,true);assert.equal(item.importedAt,null);assert.equal(item.source,"草稿");assert.match(item.img,/^data:image\/jpeg;base64,/);assert.equal((db.prepare("SELECT COUNT(*) n FROM videos WHERE id=? AND status='ready'").get(id) as any).n,0);
  const plan={requestId:randomUUID(),items:[{videoId:id,accountId:ids.aa,scheduledAt:null,productLink:null,productName:"牛肉丸",description:"测试",isOriginal:false,shortTitle:"",aiLabel:"无需标注"}]};assert.equal((await post("/publish-jobs",plan)).statusCode,409);
  await report("queued",{},stamp+2);assert.equal((await workspace()).items.find((v:any)=>v.id===id).st,"jy");
  await report("imported",{},stamp+3);item=(await workspace()).items.find((v:any)=>v.id===id);assert.equal(item.st,"jy");assert.equal(item.draft,false);assert.equal(item.importedAt,stamp+3);
  await report("exported",{},stamp+4);item=(await workspace()).items.find((v:any)=>v.id===id);assert.equal(item.st,"pub");assert.equal(item.draft,false);assert.equal((await post("/publish-jobs",plan)).statusCode,200);
  const old=await video("a","submit");const r=await app.inject({method:"POST",url:"/api/ingest/events",headers:headers.a,payload:{events:[{client_event_id:randomUUID(),video_id:old,type:"ready",occurred_at:stamp+10,data:{}}]}});assert.equal(r.statusCode,200,r.body);assert.equal((await workspace()).items.find((v:any)=>v.id===old).st,"pub");
  const tie=await video("a","submit"),same=await app.inject({method:"POST",url:"/api/ingest/events",headers:headers.a,payload:{events:[{client_event_id:"ffffffff-ffff-4fff-afff-ffffffffffff",video_id:tie,type:"ready",occurred_at:stamp+20,data:{draft:true}},{client_event_id:"00000000-0000-4000-a000-000000000001",video_id:tie,type:"imported",occurred_at:stamp+20,data:{}}]}});assert.equal(same.statusCode,200,same.body);const tied=(await workspace()).items.find((v:any)=>v.id===tie);assert.equal(tied.draft,false);assert.equal(tied.importedAt,stamp+20);
});

test("新好麦第3轮：可选收藏/播放质量/原创/商品只存服务端，同一快照含可选字段也不可变，旧快照仍可重传",async()=>{
  const base={externalId:"fixture-work-001",description:"脱敏离线作品",duration:98,publishedAt:stamp-60000,plays:48,likes:2,shares:1,comments:3};
  const extra={favorites:0,fullPlayRate:0.125,avgPlayTimeSec:34.35,fastFlipRate:0.71,isOriginal:true,product:{id:"fixture-product",title:"测试商品"}};
  const send=(items:any[])=>app.inject({method:"POST",url:"/api/ingest/account-stats",headers:headers.a,payload:{accountId:ids.aa,capturedAt:stamp,items}});
  let r=await send([{...base,...extra}]);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().accepted,1);
  assert.deepEqual(JSON.parse((db.prepare("SELECT extra_json FROM account_stats WHERE external_id=?").get(base.externalId) as any).extra_json),extra);
  r=await send([{...base,...extra}]);assert.equal(r.json().duplicates,1);
  r=await send([{...base,...extra,favorites:1}]);assert.equal(r.statusCode,409);
  const legacy={...base,externalId:"fixture-legacy"};assert.equal((await send([legacy])).json().accepted,1);assert.equal((await send([legacy])).json().duplicates,1);
  assert.equal((db.prepare("SELECT extra_json FROM account_stats WHERE external_id='fixture-legacy'").get() as any).extra_json,"{}");
  for(const wrong of [{favorites:-1},{fullPlayRate:1.1},{avgPlayTimeSec:-1},{fastFlipRate:2},{isOriginal:1},{product:{id:"x",title:"x",token:"not-accepted"}}])assert.equal((await send([{...base,externalId:randomUUID(),...wrong}])).statusCode,400);
});
test("新好麦：三种挂车链接和七种标注经过发布单及真实报数；非法链接拒绝", async () => {
  const urls = ["http://example.invalid/a", "https://example.invalid/b", "weixinstorehs/123456", "weixinstoresubhs/6000000010502947"];
  const labels = ["无需标注", "含AI生成内容", "内容为虚构剧情仅供娱乐", "个人观点仅供参考", "内容包含营销广告", "内容为自行拍摄", "内容为转载"];
  for (const url of urls) assert.equal((await post("/product-links", {product:"牛肉丸",name:"牛肉丸",url})).statusCode, 200);
  for (const url of ["weixinstorehs/no", "weixinstoresubhs/1?q=2", "javascript:alert(1)", "file:///tmp/a", "ftp://example.invalid/a", " weixinstorehs/1"]) {
    assert.equal((await post("/product-links", {product:"牛肉丸",name:"牛肉丸",url})).statusCode, 400);
  }
  for (let k=0;k<labels.length;k++) {
    const id=await video();
    const r=await post("/publish-jobs", {requestId:randomUUID(),items:[{videoId:id,accountId:ids.aa,scheduledAt:null,productLink:urls[k%urls.length],productName:"牛肉丸",isOriginal:true,description:"测试描述",aiLabel:labels[k]}]});
    assert.equal(r.statusCode,200,r.body);
    const job=r.json();
    const result=await post("/publish-jobs/"+job.id+"/results",{results:[{itemId:job.items[0].id,eventId:randomUUID(),result:"published",publishedAt:stamp}]});
    assert.equal(result.statusCode,200,result.body);
    assert.equal((db.prepare("SELECT ai_label FROM publications WHERE video_id=?").get(id) as any).ai_label,labels[k]);
    const event=await app.inject({method:"POST",url:"/api/ingest/events",headers:headers.a,payload:{events:[{client_event_id:randomUUID(),occurred_at:stamp+1,video_id:id,type:"publication_result",data:{publicationId:job.items[0].publication_id,accountId:ids.aa,result:"published",productLink:urls[k%urls.length],isOriginal:true,aiLabel:labels[k]}}]}});
    assert.equal(event.statusCode,200,event.body);
  }
});
test("新好麦：失败原因保存、重读、幂等内容冲突、200字边界；held拒绝入结果和看板", async () => {
  const id=await video();
  const job=(await post("/publish-jobs",{requestId:randomUUID(),items:[{videoId:id,accountId:ids.aa,scheduledAt:null,productLink:"weixinstorehs/1",productName:"牛肉丸",isOriginal:true,description:"测试原因"}]})).json();
  const route="/publish-jobs/"+job.id+"/results";
  const result={itemId:job.items[0].id,eventId:randomUUID(),result:"failed",notStarted:true,message:"平台原话 <script>不执行</script> & 未接收"};
  for(let k=0;k<2;k++) assert.equal((await post(route,{results:[result]})).statusCode,200);
  const read=await app.inject({method:"GET",url:"/api/workspace/publish-jobs/"+job.id,headers:headers.a});
  assert.equal(read.json().items[0].message,result.message);
  assert.equal((await post(route,{results:[{...result,message:"偷偷改原话"}]})).statusCode,409);
  assert.equal((await post(route,{results:[{...result,eventId:randomUUID(),message:"字".repeat(201)}]})).statusCode,400);
  assert.equal((await post(route,{results:[{...result,eventId:randomUUID(),message:"字".repeat(200)}]})).statusCode,200);
  assert.equal((await post(route,{results:[{...result,eventId:randomUUID(),result:"held"}]})).statusCode,400);
  assert.equal((await workspace()).todayPublished,0);
});
function multipart(
  buffer: Buffer,
  mime = "image/jpeg",
  filename = "益生菌参数.jpg",
) {
  const boundary = "r3-" + randomUUID();
  return {
    headers: { "content-type": "multipart/form-data; boundary=" + boundary },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
      ),
      buffer,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}
async function shot(product = "诺特兰德益生菌", who = "a", buffer?: Buffer) {
  const body = multipart(
    buffer ||
      (await sharp({
        create: { width: 80, height: 100, channels: 3, background: "#eeeeee" },
      })
        .jpeg()
        .toBuffer()),
  );
  return app.inject({
    method: "POST",
    url: "/api/workspace/product-shots?product=" + encodeURIComponent(product),
    headers: { ...headers[who], ...body.headers },
    payload: body.payload,
  });
}
async function hot(who = "b") {
  const id = await video(who),
    owner = getUser(db, ids[who as keyof typeof ids])!,
    pub = randomUUID(),
    accountId = ids[("a" + who) as keyof typeof ids];
  appendWorkspaceEvent(
    db,
    owner,
    id,
    "publication_result",
    {
      publicationId: pub,
      accountId,
      result: "published",
      publishedAt: stamp - 1000,
      isOriginal: true,
      description: "牛肉丸",
    },
    stamp,
  );
  const r = await app.inject({
    method: "POST",
    url: "/api/ingest/account-stats",
    headers: headers[who],
    payload: {
      accountId,
      capturedAt: stamp,
      items: [
        {
          externalId: id,
          publicationId: pub,
          description: "牛肉丸",
          duration: 60,
          publishedAt: stamp - 1000,
          plays: 1200,
          likes: 60,
          shares: 35,
          comments: 2,
        },
      ],
    },
  });
  assert.equal(r.statusCode, 200, r.body);
  // Synthetic production markers exercise ranking rules without touching real data.
  db.prepare("UPDATE users SET demo=0").run();
  db.prepare("UPDATE accounts SET demo=0").run();
  db.prepare("UPDATE videos SET demo=0 WHERE id=?").run(id);
  db.prepare("UPDATE account_stats SET demo=0 WHERE video_id=?").run(id);
  return id;
}
test("重拖工作台收掉的文件夹片恢复原视频，只更新来源路径与目录名", async () => {
  const user = getUser(db, ids.a)!;
  const fileKey = randomUUID(), secondKey = randomUUID();
  const manual = await video("a", "folder", fileKey);
  const unwanted = await video("a", "folder", secondKey);
  const original = (await workspace()).items.find((item: any) => item.id === manual);
  for (const [videoId, reason] of [[manual, "manual"], [unwanted, "unwanted"]]) {
    const result = await post("/discarded", {videoIds: [videoId], reason});
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().discarded[0].videoId, videoId);
  }

  clock += 31 * 60_000;
  const file = {fileKey, filename: "搬家后的片子.mp4", folderRef: "moved-ref", folderName: "安然",
    product: "重拖识别的产品", accountId: null, copy: "重拖带来的文案"};
  const second = {...file, fileKey: secondKey};
  const addAgain = () => post("/files", {origin: "folder", files: [file, second]});
  const response = await addAgain();
  assert.equal(response.statusCode, 200, response.body);
  const {accepted, duplicates, restored, skipped} = response.json();
  assert.deepEqual({accepted, duplicates, restored, skipped},
    {accepted: [], duplicates: [], restored: [manual, unwanted], skipped: []});
  assert.equal((await app.inject({url: "/api/workspace/discarded", headers: headers.a})).json().items.length, 0);

  const items = (await workspace()).items;
  for (const id of restored) {
    const item = items.find((row: any) => row.id === id);
    assert.equal(item.st, "pub");
    assert.equal(item.file, file.filename);
    assert.equal(item.folderRef, file.folderRef);
    assert.equal(item.folderName, file.folderName);
    assert.equal(item.folderAddedAt, clock);
    for (const key of ["product", "accountId", "script"]) assert.equal(item[key], original[key]);
    const event = db.prepare("SELECT type FROM video_events WHERE user_id=? AND video_id=? ORDER BY occurred_at DESC LIMIT 1")
      .get(user.id, id);
    assert.deepEqual(event, {type: "restored"});
  }

  const retry = (await addAgain()).json();
  assert.deepEqual(retry.restored, []);
  assert.deepEqual(retry.duplicates, [manual, unwanted]);
  assert.deepEqual(retry.skipped, []);
});

test("批量放回沿用原交件时间，收掉日期和交件日期各自返回", async () => {
  const first = await video("a", "folder");
  clock += 86400000;
  const second = await video("a", "folder");
  clock += 86400000;
  const removed = await post("/discarded", {videoIds: [first,second], reason: "unwanted"});
  assert.equal(removed.statusCode,200,removed.body);
  const events = removed.json().discarded;
  const recent = async () => (await app.inject({url:"/api/workspace/discarded", headers:headers.a})).json().items;
  const listed = new Map((await recent()).map((row:any) => [row.videoId,row]));
  for (const [videoId,submittedAt] of [[first,stamp],[second,stamp+86400000]] as const) {
    assert.equal((listed.get(videoId) as any).at,clock);
    assert.equal((listed.get(videoId) as any).submittedAt,submittedAt);
  }
  const restored = await post("/discarded/restore", {items:events});
  assert.equal(restored.statusCode,200,restored.body);
  assert.deepEqual(restored.json().restored,[first,second]);
  assert.deepEqual(await recent(),[]);
  const workspace = (await app.inject({url:"/api/workspace",headers:headers.a})).json();
  assert.deepEqual([first,second].map(id => {
    const row = workspace.items.find((item:any) => item.id === id);
    return [row.st,row.submittedAt];
  }), [["pub",stamp],["pub",stamp+86400000]]);
  assert.deepEqual((await post("/discarded/restore",{items:events})).json().restored,[]);
});

test("收掉满 168 小时的同一刻从最近列表移除，也不能用旧事件号放回", async () => {
  const id=await video("a","folder");
  const removed=await post("/discarded",{videoIds:[id],reason:"manual"});
  assert.equal(removed.statusCode,200,removed.body);
  const events=removed.json().discarded;
  const recent=async()=> (await app.inject({url:"/api/workspace/discarded",headers:headers.a})).json().items;
  db.prepare("UPDATE sessions SET expires_at=?").run(stamp+8*86400000);
  const [discarded]=await recent();
  clock=discarded.at+7*86400000-1;
  assert.deepEqual((await recent()).map(({videoId,eventId}:typeof events[number])=>({videoId,eventId})),events);
  clock++;
  assert.deepEqual(await recent(),[]);
  assert.deepEqual((await post("/discarded/restore",{items:events})).json().restored,[]);
});

test("重拖按旧片状态报告跳过，非工作台收掉不放回，submit 仍开新片", async () => {
  const user = getUser(db, ids.a)!;
  const keys = Array.from({length: 5}, () => randomUUID());
  const [discarded, inJianying, published, making, ready] = await Promise.all(keys.map((key, index) =>
    video("a", index === 3 ? "submit" : "folder", key)));
  const earlier = await post("/discarded", {videoIds: [discarded], reason: "manual"});
  assert.equal(earlier.statusCode, 200, earlier.body);
  const undone = await post("/discarded/restore", {items: earlier.json().discarded});
  assert.deepEqual(undone.json().restored, [discarded]);
  appendWorkspaceEvent(db, user, discarded, "discarded", {}, clock);
  appendWorkspaceEvent(db, user, inJianying, "imported", {}, clock);
  appendWorkspaceEvent(db, user, published, "publication_result", {
    publicationId: randomUUID(), accountId: ids.aa, description: "合成的已发片",
    result: "published", publishedAt: clock - 86_400_000,
  }, clock);

  const files = keys.map(fileKey => ({fileKey, filename: "重拖同一文件.mp4", folderRef: "new"}));
  const response = await post("/files", {origin: "folder", files});
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().restored, []);
  assert.deepEqual(response.json().duplicates, [discarded, inJianying, published, making, ready]);
  assert.deepEqual(response.json().skipped, [
    {videoId: discarded, status: "discarded"}, {videoId: inJianying, status: "in_jianying"},
    {videoId: published, status: "published"}, {videoId: making, status: "making"},
  ]);
  assert.ok(!response.json().workspace.items.some((item: any) => item.id === published || item.id === discarded));

  const submitted = await post("/files", {origin: "submit", files: [files[0]]});
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.deepEqual(submitted.json().duplicates, []);
  const [newId] = submitted.json().accepted;
  assert.ok(newId && newId !== discarded);
  assert.equal(submitted.json().workspace.items.find((item: any) => item.id === newId).st, "make");
  assert.deepEqual(db.prepare("SELECT status FROM videos WHERE id=?").get(discarded), {status: "discarded"});
});

test("工作台仅本人；文件稳定编号幂等；提交/文件夹来源、元数据和导入按真实状态落库", async () => {
  const key = randomUUID(),
    id = await video("a", "submit", key);
  assert.equal((await workspace()).items[0].st, "make");
  assert.equal((await workspace("b")).items.length, 0);
  const dup = await post("/files", {
    origin: "submit",
    files: [{ fileKey: key, filename: "同一文件.mp4", product: "不同名字" }],
  });
  assert.deepEqual(dup.json().duplicates, [id]);
  assert.equal(
    (await post("/videos/" + id, { product: "别人的" }, "b", "PATCH"))
      .statusCode,
    403,
  );
  assert.equal(
    (await post("/videos/" + id, { accountId: ids.ab }, "a", "PATCH"))
      .statusCode,
    200,
  );
  assert.equal((db.prepare("SELECT user_id FROM accounts WHERE id=?").get(ids.ab) as any).user_id, ids.b);
  assert.equal((await workspace()).items.find((item: any) => item.id === id).accountId, ids.ab);
  assert.equal((await post("/videos/" + id, { accountId: ids.ac }, "a", "PATCH")).statusCode, 403);
  const ready = await video();
  const operationId = randomUUID();
  assert.equal(
    (await post("/imported", { videoIds: [ready], operationId })).statusCode,
    200,
  );
  assert.equal(
    (await workspace()).items.find((x: any) => x.id === ready).st,
    "jy",
  );
  assert.equal(
    (await post("/imported", { videoIds: [ready], operationId })).statusCode,
    200,
  );
  const events = db
    .prepare(
      "SELECT COUNT(*) n FROM video_events WHERE video_id=? AND type='imported'",
    )
    .get(ready) as any;
  assert.equal(events.n, 1);
  assert.equal(
    (await post("/videos/" + ready, { product: "新牛肉丸" }, "a", "PATCH"))
      .statusCode,
    200,
  );
  assert.equal(
    (await workspace()).items.find((x: any) => x.id === ready).product,
    "新牛肉丸",
  );
});
test("公司产品别名跨组共用，旧叫法写入不污染库；待发新链接不会覆盖成功常用描述/挂车；禁用反馈入口", async () => {
  const libraryId=randomUUID();
  db.prepare("INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,'牛肉丸',?,?,1)").run(libraryId,stamp,stamp);
  db.prepare("INSERT INTO library_product_aliases VALUES(?,'公司叫法')").run(libraryId);
  await video();
  assert.equal(
    (await post("/aliases", { alias: "肉丸短叫法", product: "牛肉丸" }))
      .statusCode,
    200,
  );
  assert.equal((await workspace("b")).catalog.aliases[0].product, "牛肉丸");
  assert.equal((await workspace("c")).catalog.aliases[0].product, "牛肉丸");
  assert.ok((await workspace("b")).catalog.aliases.some((a:any)=>a.alias==='肉丸短叫法'&&a.product==='牛肉丸'));
  assert.ok(!(await workspace("c")).catalog.aliases.some((a:any)=>a.alias==='肉丸短叫法'));
  await post("/product-links", {
    product: "牛肉丸",
    name: "肉丸短叫法",
    url: "https://example.invalid/new",
  });
  const w = await workspace();
  assert.equal(w.links.common.length, 0);
  assert.equal(w.links.pending[0].url, "https://example.invalid/new");
  assert.equal(
    (
      await post("/mock-events", {
        events: [
          {
            client_event_id: randomUUID(),
            occurred_at: stamp,
            video_id: await video("b"),
            type: "ready",
            data: {},
          },
        ],
      })
    ).statusCode,
    403,
  );
});
test("本组及公司榜爆款可看封面/文案；失去榜单后媒体权限即时收回", async () => {
  const id = await hot(),
    body = multipart(
      await sharp({
        create: { width: 80, height: 100, channels: 3, background: "#eee" },
      })
        .jpeg()
        .toBuffer(),
    );
  const uploaded = await app.inject({
    method: "POST",
    url: "/api/ingest/cover?videoId=" + id,
    headers: { ...headers.b, ...body.headers },
    payload: body.payload,
  });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  const url = uploaded.json().url;
  assert.equal((await post("/hot-preview", { videoId: id })).statusCode, 200);
  assert.equal(
    (await post("/hot-preview", { videoId: id }, "c")).statusCode,
    200,
  );
  assert.equal((await app.inject({ url, headers: headers.a })).statusCode, 200);
  assert.equal((await app.inject({ url, headers: headers.c })).statusCode, 200);
  assert.ok((await workspace()).hot[0].text.includes("我家冰箱"));
  assert.equal((await workspace("c")).hot.length, 0);
  assert.equal(
    (await post("/chats/open", { videoId: id }, "c")).statusCode,
    200,
  );
  db.prepare("DELETE FROM account_stats WHERE video_id=?").run(id);
  assert.equal((await post("/hot-preview", { videoId: id })).statusCode, 403);
  assert.equal((await app.inject({ url, headers: headers.a })).statusCode, 403);
});
test("产品截图：实际jpg/png解码、3MB和6张上限、私有访问、按产品复用和删除", async () => {
  let r = await shot();
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id;
  assert.equal(
    (await app.inject({ url: "/api/product-shots/" + id, headers: headers.a }))
      .statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/product-shots/" + id, headers: headers.b }))
      .statusCode,
    404,
  );
  assert.equal(
    (await shot("其他", "a", Buffer.alloc(3 * 1024 * 1024 + 1))).statusCode,
    413,
  );
  assert.equal(
    (await shot("其他", "a", Buffer.from("bad image"))).statusCode,
    400,
  );
  for (let n = 0; n < 5; n++) assert.equal((await shot()).statusCode, 200);
  assert.equal((await shot()).statusCode, 400);
  assert.equal(
    (await post("/product-shots/" + id, {}, "a", "DELETE")).statusCode,
    200,
  );
  assert.equal((await shot()).statusCode, 200);
});
test("仿写/改写真保存：3篇、只改所选一句、版本退回、达人、同爆款和产品续聊、并发冲突", async () => {
  const videoId = await hot();
  let r = await post("/chats/open", { videoId });
  assert.equal(r.statusCode, 200, r.body);
  let c = r.json();
  assert.equal(
    (
      await post("/chats/" + c.id + "/action", {
        expectedVersion: c.version,
        action: "generate",
        mode: "imitate",
        product: "诺特兰德益生菌",
      })
    ).statusCode,
    400,
  );
  await shot();
  r = await post("/chats/" + c.id + "/action", {
    expectedVersion: c.version,
    action: "generate",
    mode: "imitate",
    product: "诺特兰德益生菌",
  });
  assert.equal(r.statusCode, 200, r.body);
  c = r.json();
  assert.equal(c.state.cards.length, 3);
  assert.equal(c.product, "诺特兰德益生菌");
  const original = c.state.cards[0].versions[0].split("\n");
  r = await post("/chats/" + c.id + "/action", {
    expectedVersion: c.version,
    action: "revise",
    card: 0,
    sentence: 1,
    instruction: "这一句更口语",
  });
  assert.equal(r.statusCode, 200, r.body);
  c = r.json();
  const changed = c.state.cards[0].versions[1].split("\n");
  assert.notEqual(original[1], changed[1]);
  assert.deepEqual(
    original.filter((_: any, k: number) => k !== 1),
    changed.filter((_: any, k: number) => k !== 1),
  );
  const stale = c.version - 1;
  assert.equal(
    (
      await post("/chats/" + c.id + "/action", {
        expectedVersion: stale,
        action: "undo",
        card: 0,
      })
    ).statusCode,
    409,
  );
  r = await post("/chats/" + c.id + "/action", {
    expectedVersion: c.version,
    action: "undo",
    card: 0,
  });
  c = r.json();
  assert.equal(c.state.cards[0].v, 0);
  r = await post("/chats/" + c.id + "/action", {
    expectedVersion: c.version,
    action: "talent",
    talent: "青禾",
  });
  c = r.json();
  assert.equal(c.state.talent, "青禾");
  const reopened = (await post("/chats/open", { videoId })).json();
  assert.equal(reopened.id, c.id);
  assert.equal(reopened.state.talent, "青禾");
  assert.equal(reopened.shots.length, 1);
  assert.equal(
    (
      await post(
        "/chats/" + c.id + "/action",
        { expectedVersion: c.version, action: "undo", card: 0 },
        "b",
      )
    ).statusCode,
    404,
  );
  const quality = checkDraft("牛肉丸治愈所有不舒服", "牛肉丸示例", "牛肉丸");
  assert.equal(quality.productOk, true);
  assert.equal(quality.lengthOk, false);
  assert.deepEqual(quality.bannedWords, ["治愈"]);
});
test('第6轮：隐藏后刷新仍不出现，今日稿数扣除，原文/历史/费用和业务统计保留，同链接新开',async()=>{
  const input={text:'同一条链接里的牛肉丸原文。',sourceProduct:'牛肉丸',from:'link',platform:'douyin',author:'合成作者',title:'合成标题'};
  let c=(await post('/chats/open',input)).json();
  c=(await post('/chats/'+c.id+'/action',{action:'generate',mode:'rewrite',expectedVersion:c.version})).json();
  const old=db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id) as any;
  db.prepare('INSERT INTO ai_usage VALUES(?,?,?,?,?,?,1,1)').run(randomUUID(),ids.a,'出稿','synthetic-only',stamp,10);
  const usage=db.prepare('SELECT * FROM ai_usage ORDER BY id').all(),before=await workspace();assert.equal(before.todayDrafts,3);
  assert.equal((await post('/chats/'+c.id,{},'a','DELETE')).statusCode,200);
  const hidden=db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id) as any;
  const state=JSON.parse(hidden.state_json);assert.equal(state.hiddenAt,stamp);delete state.hiddenAt;
  assert.deepEqual(state,JSON.parse(old.state_json));assert.equal(hidden.version,old.version+1);
  for(const key of ['source_key','source_video_id','source_text','source_img','source_product','product','created_at','updated_at'])assert.equal(hidden[key],old[key]);
  for(let n=0;n<2;n++){const refreshed=await workspace();assert.equal(refreshed.chats.length,0);assert.equal(refreshed.todayDrafts,0);assert.deepEqual(refreshed.stats,before.stats);}
  assert.deepEqual(db.prepare('SELECT * FROM ai_usage ORDER BY id').all(),usage);
  assert.equal((await post('/chats/'+c.id,{},'a','DELETE')).statusCode,200);assert.deepEqual(db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id),hidden);
  const next=(await post('/chats/open',input)).json();assert.notEqual(next.id,c.id);assert.equal(next.hotId,c.hotId);assert.equal(next.state.cards.length,0);assert.equal(next.author,input.author);assert.equal(next.title,input.title);
  assert.equal((await post('/chats/open',input)).json().id,next.id);
  assert.equal((await post('/chats/'+c.id+'/action',{action:'talent',talent:'青禾',expectedVersion:c.version+1})).statusCode,404);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM conversations').get() as any).n,2);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM schema_migrations').get() as any).n,migrations.length);
});

test('迁移46：投放刹车只加五张表，旧库与全新库迁移计数一致',()=>{
 assert.equal(db.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);
 assert.equal(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name GLOB 'launcher_*'").pluck().get(),5);
 assert.equal(db.prepare('SELECT COUNT(*) FROM schema_migrations').pluck().get(),migrations.length);
});

test('第6轮：只能隐藏本人对话，同组、跨组、未知id均404',async()=>{
  const c=(await post('/chats/open',{text:'不能被其他人隐藏。',from:'text'})).json(),row=db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id);
  for(const who of ['b','c'])assert.equal((await post('/chats/'+c.id,{},who,'DELETE')).statusCode,404);
  assert.equal((await post('/chats/'+randomUUID(),{},'a','DELETE')).statusCode,404);
  assert.deepEqual(db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id),row);
});

test('第6轮：旧版同爆款多个产品隐藏后新开，换产品不复活隐藏稿且活跃稿仍防重复',async()=>{
  const videoId=await hot(),base=(await post('/chats/open',{videoId})).json();
  // Legacy rows have no state.sourceKey and use the original unique source_key.
  const legacyState={...base.state};delete legacyState.sourceKey;
  db.prepare('UPDATE conversations SET source_key=?,state_json=? WHERE id=?').run(videoId,JSON.stringify(legacyState),base.id);
  const targetId=randomUUID(),targetState={...legacyState,product:'诺特兰德益生菌',cards:[]};
  db.prepare('INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) SELECT ?,user_id,source_key,source_video_id,source_product,source_text,source_img,?, ?,0,created_at,updated_at,demo FROM conversations WHERE id=?').run(targetId,targetState.product,JSON.stringify(targetState),base.id);
  assert.equal((await post('/chats/'+targetId,{},'a','DELETE')).statusCode,200);const hidden=db.prepare('SELECT * FROM conversations WHERE id=?').get(targetId);
  await shot();const generated=await post('/chats/'+base.id+'/action',{action:'generate',mode:'imitate',product:targetState.product,expectedVersion:base.version});
  assert.equal(generated.statusCode,200,generated.body);const next=generated.json();assert.notEqual(next.id,targetId);assert.equal(next.hotId,videoId);assert.equal(next.state.cards.length,3);
  assert.equal((await post('/chats/open',{videoId,product:targetState.product})).json().id,next.id);
  assert.equal((await post('/chats/'+base.id+'/action',{action:'product',product:targetState.product,expectedVersion:base.version})).statusCode,409);
  assert.deepEqual(db.prepare('SELECT * FROM conversations WHERE id=?').get(targetId),hidden);
  assert.equal((await post('/chats/'+base.id,{},'a','DELETE')).statusCode,200);
  const reopened=(await post('/chats/open',{videoId,product:base.product})).json();assert.notEqual(reopened.id,base.id);assert.equal(reopened.hotId,videoId);
});

test('第6轮：旧稿改产品名可越过隐藏稿的唯一键，隐藏稿原记录完全不动',async()=>{
  const c=(await post('/chats/open',{text:'旧版外来原文。',sourceProduct:'原产品',product:'原产品'})).json(),state={...c.state};delete state.sourceKey;
  db.prepare('UPDATE conversations SET source_key=?,state_json=? WHERE id=?').run(c.hotId,JSON.stringify(state),c.id);
  const oldId=randomUUID();db.prepare('INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) SELECT ?,user_id,source_key,source_video_id,source_product,source_text,source_img,?, ?,0,created_at,updated_at,demo FROM conversations WHERE id=?').run(oldId,'改后的产品',JSON.stringify({...state,product:'改后的产品',hiddenAt:stamp-1}),c.id);
  const hidden=db.prepare('SELECT * FROM conversations WHERE id=?').get(oldId);
  const r=await post('/chats/'+c.id+'/action',{action:'product',product:'改后的产品',expectedVersion:c.version});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().hotId,c.hotId);
  assert.equal((await post('/chats/open',{sourceKey:c.hotId,text:c.source,product:'改后的产品'})).json().id,c.id);
  assert.deepEqual(db.prepare('SELECT * FROM conversations WHERE id=?').get(oldId),hidden);
  assert.equal((await post('/chats/'+c.id+'/action',{action:'source',text:'原文仍可修改。',expectedVersion:r.json().version})).statusCode,200);
});

async function repeatRows(videoId:string,count:number) {
  const rows=Array.from({length:count},()=>({id:randomUUID(),videoId}));
  const response=await post('/publish-repeats',{rows});
  assert.equal(response.statusCode,200,response.body);
  return rows.map(row=>row.id);
}

async function repeatPlan(videoId:string,repeatId:string|undefined,accountId:string,scheduledAt:number|null,description:string,commentSelection=false) {
  return post('/publish-jobs',{requestId:randomUUID(),items:[{
    videoId,...(repeatId?{repeatId}:{}),accountId,scheduledAt,description,commentSelection,
    productLink:null,productName:'',isOriginal:false,
  }]});
}

async function repeatResult(job:any,result:'published'|'scheduled',externalId?:string) {
  const response=await post('/publish-jobs/'+job.id+'/results',{results:[{
    itemId:job.items[0].id,eventId:randomUUID(),result,
    ...(result==='published'?{publishedAt:clock}:{}),...(externalId?{externalId}:{}),
  }]});
  assert.equal(response.statusCode,200,response.body);
  return response.json();
}

test('同片同号换个时间可排两次',async()=>{
  const videoId=await video(),[repeatId]=await repeatRows(videoId,1);
  const first=await repeatPlan(videoId,undefined,ids.aa,stamp+86400000,'第一天');
  assert.equal(first.statusCode,200,first.body);
  const next=await repeatPlan(videoId,repeatId,ids.aa,stamp+4*86400000,'第四天');
  assert.equal(next.statusCode,200,next.body);
  assert.equal(next.json().items[0].video_id,first.json().items[0].video_id);
  assert.notEqual(next.json().items[0].publication_id,first.json().items[0].publication_id);
});

test('同片同一时间可以分别排给两个号',async()=>{
  const videoId=await video(),[firstId,secondId]=await repeatRows(videoId,2),at=stamp+86400000;
  for(const [repeatId,accountId] of [[firstId,ids.aa],[secondId,ids.ab]]){
    const response=await repeatPlan(videoId,repeatId,accountId,at,'同一时间不同号');
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.json().items[0].account_id,accountId);
  }
});

test('同片同号同时间跨任务也只保留一行',async()=>{
  const videoId=await video(),[firstId,secondId]=await repeatRows(videoId,2),at=stamp+86400000;
  const first=await repeatPlan(videoId,firstId,ids.aa,at,'保留这一行');
  assert.equal(first.statusCode,200,first.body);
  await repeatResult(first.json(),'scheduled');
  const duplicate=await repeatPlan(videoId,secondId,ids.aa,at,'重复的一行');
  assert.equal(duplicate.statusCode,409,duplicate.body);
  assert.match(duplicate.body,/同一时间/u);
  assert.equal(db.prepare('SELECT COUNT(*) FROM publish_items WHERE video_id=?').pluck().get(videoId),1);
});

test('以前已发的片子可以在同号再排并发出',async()=>{
  const videoId=await video();
  const first=await repeatPlan(videoId,undefined,ids.aa,null,'旧文案');
  assert.equal(first.statusCode,200,first.body);
  await repeatResult(first.json(),'published','old-work');
  clock=stamp+86400000;
  const search=await app.inject({method:'GET',url:'/api/workspace/publish-repeats/sources?name='+encodeURIComponent('牛肉丸'),headers:headers.a});
  assert.equal(search.statusCode,200,search.body);
  assert.deepEqual(search.json().items.map((row:any)=>row.id),[videoId]);
  const other=await app.inject({method:'GET',url:'/api/workspace/publish-repeats/sources',headers:headers.b});
  assert.deepEqual(other.json().items,[]);
  const [repeatId]=await repeatRows(videoId,1);
  let current=await workspace();
  assert.equal(current.items.find((row:any)=>row.id===videoId).repeatSourceOnly,true);
  assert.equal(current.publishRepeats.find((row:any)=>row.id===repeatId).st,'pub');
  const next=await repeatPlan(videoId,repeatId,ids.aa,null,'新文案');
  assert.equal(next.statusCode,200,next.body);
  await repeatResult(next.json(),'published','new-work');
  current=await workspace();
  assert.equal(current.items.find((row:any)=>row.id===videoId).st,'done');
  assert.equal(current.publishRepeats.find((row:any)=>row.id===repeatId).externalId,'new-work');
});

for(const result of ['uncertain','failed'] as const)test(result+' 重发行确认拿掉只隐藏这一行，核回的作品照常入账',async()=>{
  const videoId=await video(),[repeatId,siblingId]=await repeatRows(videoId,2);
  const first=await repeatPlan(videoId,undefined,ids.aa,null,'首发已入账');
  await repeatResult(first.json(),'published','first-work');
  const job=(await repeatPlan(videoId,repeatId,ids.ab,null,'上次中断的重发')).json();
  const item=job.items[0],url='/publish-repeats/'+repeatId;
  const remove=(confirmed=false)=>post(url,confirmed?{confirmInterrupted:true}:{},'a','DELETE');
  assert.equal((await remove(true)).statusCode,409);
  const reported=await post('/publish-jobs/'+job.id+'/results',{results:[{
    itemId:item.id,eventId:randomUUID(),result:'uncertain',
  }]});
  assert.equal(reported.statusCode,200);
  // 老记录有时只写 failed，却没有记下“还没开始”。
  if(result==='failed')db.prepare("UPDATE publish_items SET result='failed',not_started=0 WHERE id=?").run(item.id);
  const records=()=>({
    item:db.prepare('SELECT * FROM publish_items WHERE id=?').get(item.id),
    publications:db.prepare('SELECT * FROM publications WHERE video_id=? ORDER BY rowid').all(videoId),
    video:db.prepare('SELECT * FROM videos WHERE id=?').get(videoId),
    source:db.prepare('SELECT * FROM source_files WHERE video_id=?').get(videoId),
  });
  const before=records(),day=async()=>(await app.inject({url:'/api/workspace/publish-day',headers:headers.a})).json();
  const published=(await day()).published;
  assert.ok(published>0);
  assert.equal((await remove()).statusCode,409);
  assert.equal((await post(url,{publishDescription:'修改锁住的行'},'a','PATCH')).statusCode,409);
  assert.equal((await remove(true)).statusCode,200);
  assert.equal((await remove(true)).statusCode,200);
  assert.deepEqual(records(),before);
  const after=await workspace();
  assert.ok(!after.publishRepeats.some((r:any)=>r.id===repeatId));
  assert.ok(after.publishRepeats.some((r:any)=>r.id===siblingId&&r.st==='pub'));
  assert.ok(after.pendingRecords.some((r:any)=>r.publicationId===item.publication_id&&r.result===result));
  assert.equal((await day()).published,published);
  const reconciled=await post('/publish-records/reconcile',{items:[{
    publicationId:item.publication_id,externalId:'found-repeat',publishedAt:clock,
  }]});
  assert.equal(reconciled.statusCode,200);
  assert.equal((await workspace()).publishRepeats.find((r:any)=>r.id===repeatId).st,'done');
  assert.equal((await day()).published,published+1);
});

test('停滞的重发行共用整单活跃判断，恢复进度后仍受保护',async()=>{
  const videoId=await video(),[repeatId]=await repeatRows(videoId,1);
  const job=(await repeatPlan(videoId,repeatId,ids.aa,null,'停下的重发')).json(),item=job.items[0];
  assert.equal((await post('/publish-jobs/'+job.id+'/prepare',{itemId:item.id})).statusCode,200);
  clock+=31*60000;
  const row=async()=>(await workspace()).publishRepeats.find((r:any)=>r.id===repeatId);
  assert.equal((await row()).publishStalled,true);
  const remove=(confirmed=false)=>post('/publish-repeats/'+repeatId,confirmed?{confirmInterrupted:true}:{},'a','DELETE');
  assert.equal((await remove()).statusCode,409);
  db.prepare('UPDATE publish_items SET updated_at=? WHERE id=?').run(clock,item.id);
  assert.equal((await remove(true)).statusCode,409);
  assert.equal((await row()).publishStalled,false);
  clock+=31*60000;
  assert.equal((await remove(true)).statusCode,200);
  assert.equal(await row(),undefined);
  assert.equal(db.prepare('SELECT result FROM publish_items WHERE id=?').pluck().get(item.id),'pending');
});

test('定好时的重发行拒绝编辑和删除，迟到的草稿只保存未锁的行',async()=>{
  const videoId=await video(),[lockedId,draftId]=await repeatRows(videoId,2),at=stamp+86400000;
  const repeatDraft=(id:string,description:string)=>({videoId:id,repeat:true,changes:{description}});
  const saveDrafts=(rows:any[])=>post('/publish-drafts',{rows},'a','PATCH');
  assert.equal((await saveDrafts([repeatDraft(lockedId,'锁定前的草稿')])).statusCode,200);
  const job=await repeatPlan(videoId,lockedId,ids.aa,at,'平台定时用的文案');
  assert.equal(job.statusCode,200,job.body);
  await repeatResult(job.json(),'scheduled');
  assert.equal((await post('/publish-repeats/'+lockedId,{publishDescription:'试图修改'},'a','PATCH')).statusCode,409);
  assert.equal((await post('/publish-repeats/'+lockedId,{},'a','DELETE')).statusCode,409);
  assert.equal((await post('/publish-repeats/'+lockedId,{confirmInterrupted:true},'a','DELETE')).statusCode,409);
  assert.equal((await saveDrafts([repeatDraft(lockedId,'迟到的草稿'),repeatDraft(draftId,'单独保存的草稿')])).statusCode,200);
  const {publishRepeats}=await workspace();
  const locked=publishRepeats.find((row:any)=>row.id===lockedId),draft=publishRepeats.find((row:any)=>row.id===draftId);
  assert.deepEqual([locked.publishLock,locked.scheduledAt,locked.publishDescription,locked.publishDraft.description],
    ['scheduled',at,'平台定时用的文案','锁定前的草稿']);
  assert.equal(draft.publishDraft.description,'单独保存的草稿');
});

test('两次发布分别保留回执、作品编号、精选评论开关和读数',async()=>{
  const videoId=await video(),[repeatId]=await repeatRows(videoId,1);
  const first=await repeatPlan(videoId,undefined,ids.aa,null,'首发文案',true);
  assert.equal(first.statusCode,200,first.body);
  const firstJob=await repeatResult(first.json(),'published','work-first');
  const next=await repeatPlan(videoId,repeatId,ids.aa,null,'重发文案',false);
  assert.equal(next.statusCode,200,next.body);
  const wrongReceipt=await post('/publish-jobs/'+next.json().id+'/results',{results:[{
    itemId:firstJob.items[0].id,eventId:randomUUID(),result:'published',externalId:'work-first',publishedAt:stamp,
  }]});
  assert.equal(wrongReceipt.statusCode,403,wrongReceipt.body);
  const claimedWork=await post('/publish-jobs/'+next.json().id+'/results',{results:[{
    itemId:next.json().items[0].id,eventId:randomUUID(),result:'published',externalId:'work-first',publishedAt:stamp,
  }]});
  assert.equal(claimedWork.statusCode,409,claimedWork.body);
  const nextJob=await repeatResult(next.json(),'published','work-next');
  const items=[firstJob.items[0],nextJob.items[0]];
  assert.deepEqual(items.map(item=>[item.external_id,item.description,item.comment_selection]),[
    ['work-first','首发文案',1],['work-next','重发文案',0],
  ]);
  const stat=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,likes,captured_at,match_method,demo) VALUES(?,?,?,?,?,?,?,?,?,'publication',1)");
  for(const [external,description,plays,likes] of [['work-first','首发文案',100,3],['work-next','重发文案',250,7]]){
    stat.run(randomUUID(),ids.aa,videoId,external,description,stamp,plays,likes,stamp);
  }
  const view=await workspace();
  const firstRow=view.items.find((row:any)=>row.id===videoId),nextRow=view.publishRepeats.find((row:any)=>row.id===repeatId);
  assert.deepEqual([firstRow.plays,firstRow.likes,nextRow.plays,nextRow.likes],['100','3','250','7']);
  assert.equal(nextRow.publicationId,items[1].publication_id);
  assert.notEqual(items[0].publication_id,items[1].publication_id);
  assert.equal(view.todayPublished,2);
});

test('重发行已定时，原片粘表可预先跳过，过期预览也不能另建发布安排',async()=>{
  const videoId=await video(),[repeatId,editable]=await repeatRows(videoId,2);
  const job=await repeatPlan(videoId,repeatId,ids.aa,stamp+86400000,'原定描述');
  await repeatResult(job.json(),'scheduled');
  const view=await workspace();
  assert.equal(view.items.find((row:any)=>row.id===videoId).publishMetadataLock,'scheduled');
  assert.equal(view.publishRepeats.find((row:any)=>row.id===editable).publishMetadataLock,null);
  const rejected=await post('/videos/'+videoId,{publishDescription:'过期的粘表'},'a','PATCH');
  assert.equal(rejected.statusCode,409);assert.equal(rejected.json().publishLock,'scheduled');
  const draft=await post('/publish-drafts',{paste:true,rows:[{videoId,changes:{description:'迟到的草稿'}},
    {videoId:editable,repeat:true,changes:{description:'草稿正常保存'}}]},'a','PATCH');
  assert.deepEqual(draft.json().skipped,[{id:videoId,publishLock:'scheduled',draft:{}}]);
  assert.equal((await workspace()).publishRepeats.find((r:any)=>r.id===editable).publishDraft.description,'草稿正常保存');
  const stale=randomUUID(),open=randomUUID();
  const response=await post('/publish-repeats',{rows:[{id:stale,videoId,pasteFrom:videoId},{id:open,videoId,pasteFrom:editable}]});
  assert.deepEqual(response.json().skipped,[{id:stale,publishLock:'scheduled'}]);
  assert.equal(db.prepare('SELECT count(*) FROM workspace_publish_repeats WHERE id=?').pluck().get(stale),0);
  assert.equal(db.prepare('SELECT count(*) FROM publish_items WHERE video_id=?').pluck().get(videoId),1);
});

test('旧去重片产品冲突，选对产品前不能建发布单，核对成功后才用新产品',async()=>{
  const cream='贵州百灵VC黄芪霜';
  await post('/aliases',{alias:'黄芪霜',product:cream});
  const response=await post('/files',{origin:'folder',files:[{fileKey:'make:'+randomUUID(),filename:'11月28日 黄芪霜-去重A.mp4',
    folderRef:'',product:'修正叶黄素咀嚼片',copy:'贵州百灵的黄芪霜',duration:35}]});
  const id=response.json().accepted[0];
  assert.equal(response.json().workspace.items.find((r:any)=>r.id===id).dedupProductReview,true);
  assert.equal((await repeatPlan(id,undefined,ids.aa,null,'贵州百灵的黄芪霜')).json().code,'DEDUP_PRODUCT_REVIEW');
  appendWorkspaceEvent(db,getUser(db,ids.a)!,id,'ready',{line:'dedup',parentVideoIds:[],makeInfo:{mode:'dedup',version:1,decoration:'A',opening:null,durationSeconds:35,
    encoder:'libx264',listeningSeconds:0,renderingSeconds:20,totalSeconds:22,cpu:'测试',gpu:'测试'}},stamp+1);
  const row=(await workspace()).items.find((r:any)=>r.id===id);
  assert.equal(row.product,'');assert.equal(row.dedupProductReview,true);
  const rejected=await repeatPlan(id,undefined,ids.aa,null,'贵州百灵的黄芪霜');
  assert.equal(rejected.statusCode,409);assert.equal(rejected.json().code,'DEDUP_PRODUCT_REVIEW');
  assert.equal((await post('/videos/'+id,{product:cream},'a','PATCH')).statusCode,200);
  assert.equal((await workspace()).items.find((r:any)=>r.id===id).product,cream);
  const job=await repeatPlan(id,undefined,ids.aa,null,'贵州百灵的黄芪霜');
  assert.equal(job.statusCode,200);assert.equal(job.json().items[0].product,cream);
});

test('另一行发过的进度不会把还没开始的重发行锁住',async()=>{
  const videoId=await video(),[repeatId]=await repeatRows(videoId,1);
  const first=await repeatPlan(videoId,undefined,ids.aa,stamp+86400000,'正在发的行');
  assert.equal(first.statusCode,200,first.body);
  const next=await repeatPlan(videoId,repeatId,ids.aa,stamp+2*86400000,'还没准备的行');
  assert.equal(next.statusCode,200,next.body);
  appendWorkspaceEvent(db,getUser(db,ids.a)!,videoId,'publishing',{},stamp);
  const job=next.json(),response=await post('/publish-jobs/'+job.id+'/results',{results:[{
    itemId:job.items[0].id,eventId:randomUUID(),result:'failed',notStarted:true,message:'停止了，没开始',
  }]});
  assert.equal(response.statusCode,200,response.body);
  assert.equal(response.json().items[0].not_started,1);
  assert.equal((await workspace()).publishRepeats.find((row:any)=>row.id===repeatId).publishLock,null);
});

test("发布单防重/原子校验；定时交给平台不计已发，实际成功才更新链接/描述/原创习惯", async () => {
  const id = await video(),
    plan = {
      requestId: randomUUID(),
      renameAfter: true,
      items: [
        {
          videoId: id,
          accountId: ids.aa,
          scheduledAt: stamp + 86400000,
          productLink: "https://example.invalid/cart",
          productName: "牛肉丸",
          isOriginal: false,
          description: "牛肉丸这次的描述",
          shortTitle: "小标题",
          aiLabel: "AI",
        },
      ],
    };
  let r = await post("/publish-jobs", plan);
  assert.equal(r.statusCode, 200, r.body);
  const job = r.json();
  assert.equal((await post("/publish-jobs", plan)).json().id, job.id);
  assert.equal(
    (await post("/publish-jobs", { ...plan, renameAfter: false })).statusCode,
    409,
  );
  const item = job.items[0];
  assert.equal(
    (await post("/videos/" + id, { product: "排队后改产品" }, "a", "PATCH"))
      .statusCode,
    409,
  );
  assert.equal(
    (await post("/report", { videoId: id, reason: "字幕有错字" })).statusCode,
    409,
  );
  r = await post("/publish-jobs/" + job.id + "/results", {
    results: [{ itemId: item.id, eventId: randomUUID(), result: "scheduled" }],
  });
  assert.equal(r.statusCode, 200, r.body);
  let w = await workspace();
  assert.equal(w.todayPublished, 0);
  assert.equal(w.items.find((i: any) => i.id === id).st, "done");
  assert.equal(w.links.common.length, 0);
  assert.equal(
    (await post("/publish-jobs", { ...plan, requestId: randomUUID() }))
      .statusCode,
    409,
  );
  const result = {
    results: [
      {
        itemId: item.id,
        eventId: randomUUID(),
        result: "published",
        publishedAt: stamp,
      },
    ],
  };
  assert.equal(
    (await post("/publish-jobs/" + job.id + "/results", result)).statusCode,
    200,
  );
  assert.equal(
    (await post("/publish-jobs/" + job.id + "/results", result)).statusCode,
    200,
  );
  w = await workspace();
  assert.equal(w.todayPublished, 1);
  assert.equal(w.links.common[0].url, "https://example.invalid/cart");
  assert.equal(w.descriptions["牛肉丸"], "牛肉丸这次的描述");
  assert.equal(w.accounts[0].isOriginal, 0);
  assert.equal(
    (
      db
        .prepare("SELECT COUNT(*) n FROM publications WHERE video_id=?")
        .get(id) as any
    ).n,
    1,
  );
  assert.equal(
    (
      await post("/publish-jobs/" + job.id + "/results", {
        results: [{ itemId: item.id, eventId: randomUUID(), result: "failed" }],
      })
    ).statusCode,
    200,
  );
  assert.equal((db.prepare('SELECT result FROM publish_items WHERE id=?').get(item.id) as any).result,'published');
  assert.equal((db.prepare('SELECT result FROM publications WHERE client_publication_id=?').get(item.publication_id) as any).result,'published');
});
test("正式账号不能启用假报数/假媒体或cookie发布结果；功能开关与mock配置在服务端生效", async () => {
  const id = await video();
  db.prepare("UPDATE users SET demo=0 WHERE id=?").run(ids.a);
  assert.equal((await workspace()).config.enableMock, false);
  assert.equal((await post("/mock-events", { events: [] })).statusCode, 403);
  const media = multipart(Buffer.from("not a jpg"));
  const bad = await app.inject({
    method: "POST",
    url: "/api/workspace/mock-cover?videoId=" + id,
    headers: { ...headers.a, ...media.headers },
    payload: media.payload,
  });
  assert.equal(bad.statusCode, 403);
  await app.close();
  app = await buildApp({
    config: readConfig({
      SESSION_SECRET: randomUUID() + randomUUID(),
      DATA_DIR: directory,
      ENABLE_VIDEO_REPORT: "false",
      ENABLE_VIDEO_DOWNLOAD: "false",
    }),
    db,
    now: () => stamp,
    staticFiles: false,
  });
  // New secret revokes old tokens by design; use a fresh real device session.
  const r = await app.inject({
    method: "POST",
    url: "/api/auth/token/login",
    headers: { "x-haomai-request": "web" },
    payload: {
      phone: "13800000001",
      password,
      deviceId: "workspace-a",
      clientVersion: "0.2.24",
    },
  });
  headers.a = {
    authorization: "Bearer " + r.json().token,
    "x-device-id": "workspace-a",
  };
  assert.equal(
    (await post("/report", { videoId: id, reason: "字幕有错字" })).statusCode,
    403,
  );
  const d = await workspace();
  assert.equal(d.config.enableVideoReport, false);
  assert.equal(d.config.enableVideoDownload, false);
  assert.throws(
    () =>
      readConfig({
        SESSION_SECRET: randomUUID() + randomUUID(),
        MODEL_PROVIDER: "real",
      }),
    /auto 或 mock/,
  );
});
test("定时作品只在桥读回稳定发布编号后转实际成功，未找到保持定时；核对幂等/不跨人/不接受未来时间", async () => {
  const id = await video(),
    plan = {
      requestId: randomUUID(),
      renameAfter: true,
      items: [
        {
          videoId: id,
          accountId: ids.aa,
          scheduledAt: stamp + 60000,
          productLink: null,
          productName: "牛肉丸",
          isOriginal: true,
          description: "牛肉丸定时",
          shortTitle: "",
          aiLabel: "无需标注",
        },
      ],
    };
  const job = (await post("/publish-jobs", plan)).json(),
    item = job.items[0];
  await post("/publish-jobs/" + job.id + "/results", {
    results: [{ itemId: item.id, eventId: randomUUID(), result: "scheduled" }],
  });
  assert.equal(
    (await workspace()).pendingRecords[0].publicationId,
    item.publication_id,
  );
  assert.equal((await workspace()).todayPublished, 0);
  const record = {
    publicationId: item.publication_id,
    externalId: "platform-work-100",
    publishedAt: stamp,
  };
  assert.equal(
    (await post("/publish-records/reconcile", { items: [record] }, "b"))
      .statusCode,
    403,
  );
  assert.equal(
    (
      await post("/publish-records/reconcile", {
        items: [{ ...record, publishedAt: stamp + 300001 }],
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await post("/publish-records/reconcile", { items: [record] })).statusCode,
    200,
  );
  assert.equal(
    (await post("/publish-records/reconcile", { items: [record] })).statusCode,
    200,
  );
  const d = await workspace();
  assert.equal(d.pendingRecords.length, 0);
  assert.equal(d.todayPublished, 1);
  assert.equal(
    (
      db
        .prepare("SELECT COUNT(*) n FROM publications WHERE video_id=?")
        .get(id) as any
    ).n,
    1,
  );
});
test('动效第三轮：工作台发布单只含本人且无变化仍返回 304',async()=>{
  const a=await video('a'),b=await video('b'),old=await video('a');
  const nextAt=stamp+90_000,previousAt=stamp-30_000;
  const create=async(who:string,id:string,account:string)=>{
    const job=await post('/publish-jobs',{requestId:randomUUID(),renameAfter:false,items:[{
      videoId:id,accountId:account,scheduledAt:nextAt,productName:'测试',productLink:'https://example.invalid/cart',isOriginal:true,description:'测试发布'
    }]},who);
    assert.equal(job.statusCode,200,job.body);
    const {id:jobId,items}=job.json();
    const settled=await post('/publish-jobs/'+jobId+'/results',{results:[{itemId:items[0].id,eventId:randomUUID(),result:'scheduled'}]},who);
    assert.equal(settled.statusCode,200,settled.body);
  };
  await create('a',a,ids.aa);
  await create('b',b,ids.ab);
  db.prepare("INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,created_at) VALUES (?,?,?,?,'published',1,?)").run(randomUUID(),old,ids.aa,previousAt,previousAt);
  const previousDay=previousAt-86400000;
  db.prepare("INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,created_at) VALUES (?,?,?,?,'published',1,?)").run(randomUUID(),b,ids.ab,previousDay,previousDay);
  db.exec('ANALYZE');
  const prepare=db.prepare.bind(db), plans:string[]=[];
  db.prepare=((sql:string)=>{
    const stmt=prepare(sql);
    if(sql.includes('SELECT MAX(p.published_at) FROM videos v')){
      const get=stmt.get.bind(stmt);
      stmt.get=(...args:unknown[])=>{
        plans.push(...(prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as {detail:string}[]).map(row=>row.detail));
        return get(...args);
      };
    }
    return stmt;
  }) as typeof db.prepare;
  const first=await app.inject({url:'/api/workspace',headers:headers.a});
  db.prepare=prepare;
  assert.ok(plans.some(p=>p.includes('SEARCH v USING INDEX videos_scope (user_id=?)')),plans.join('\n'));
  assert.deepEqual(first.json().publishDay,{planned:2,published:1,nextAt,previousAt});
  const submitted=db.prepare('SELECT submitted_at FROM videos WHERE id=?').get(a) as {submitted_at:number};
  assert.equal(first.json().items.find((item:any)=>item.id===a).submittedAt,submitted.submitted_at);
  assert.deepEqual((await workspace('b')).publishDay,{planned:1,published:0,nextAt,previousAt:previousDay});
  for(const [actor,published] of [['a',1],['b',0]] as const){
    const summary=await app.inject({url:'/api/workspace/publish-day',headers:headers[actor]});
    assert.equal(summary.statusCode,200);
    assert.deepEqual(summary.json(),{now:clock,planned:actor==='a'?2:1,published});
  }
  assert.equal((await app.inject({url:'/api/workspace/publish-day'})).statusCode,401);
  clock+=10_000;
  const repeat=await app.inject({url:'/api/workspace',headers:{...headers.a,'if-none-match':String(first.headers.etag)}});
  assert.equal(repeat.statusCode,304);
  assert.equal(repeat.body,'');
});

test('迁移87：投放计划和总览掉线索引共用一个迁移',()=>{
  assert.deepEqual(db.prepare('SELECT version FROM schema_migrations WHERE version BETWEEN 84 AND 87 ORDER BY version').pluck().all(), [84,85,86,87]);
  const loginIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name GLOB 'manage_login_*' ORDER BY name").pluck().all();
  assert.deepEqual(loginIndexes, ['manage_login_publications','manage_login_reads','manage_login_scan_events','manage_login_scan_items','manage_login_scan_results']);
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=87').pluck().get(),'ad_plan_analysis');
  assert.equal(db.prepare('SELECT COUNT(*) FROM schema_migrations').pluck().get(),migrations.length);
  for(const table of ['ad_plan_batches','ad_plan_packages','ad_read_requests','ad_product_params','ad_suggestions','ad_change_log'])
    assert.equal(db.prepare(`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name='demo'`).pluck().get(table),1);
});
