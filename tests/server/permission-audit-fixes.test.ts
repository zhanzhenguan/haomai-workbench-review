import {permissionFlags} from '../../src/server/auth/permission-flags';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import argon2 from 'argon2';
import Database from 'better-sqlite3';
import {buildApp} from '../../src/server/app';
import {audit,COOKIE,createSession,DAY,getUser,hashPassword} from '../../src/server/auth/auth';
import {adDate} from '../../src/server/modules/ads/ads-ad-data';
import {readConfig} from '../../src/server/infra/config';
import {openDatabase,migrations} from '../../src/server/db';
import {appendWorkspaceEvent} from '../../src/server/modules/workspace/workspace-workspace';

async function fixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),'permission-audit-')),db=openDatabase(':memory:');
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,COOKIE_SECURE:'false',MODEL_PROVIDER:'mock'});
  const now=Date.parse('2026-11-19T08:00:00+08:00'),password=randomUUID(),hash=await hashPassword(password);
  let count=0;
  const add=(name:string,role='member',group:string|null='g1',demo=0,status='active')=>{
    const id=randomUUID(),phone='199'+String(++count).padStart(8,'0');
    db.prepare(`INSERT INTO users(id,name,phone,role,group_id,demo,status,password_hash,must_change_password,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,0,?,?)`).run(id,name,phone,role,group,demo,status,hash,now,now);
    return {id,phone,name};
  };
  const device=(userId:string,deviceId=randomUUID(),registered=true)=>{
    if(registered)db.prepare('INSERT OR IGNORE INTO clients(id,user_id,device_id,last_seen_at,demo) VALUES(?,?,?,?,?)')
      .run(randomUUID(),userId,deviceId,now,getUser(db,userId)!.demo);
    const session=createSession(db,config,userId,'token',now,deviceId);
    return {id:session.id,headers:{authorization:'Bearer '+session.token,'x-device-id':deviceId}};
  };
  const web=(userId:string)=>{
    const session=createSession(db,config,userId,'web',now);
    return {id:session.id,headers:{cookie:COOKIE+'='+session.token,'x-haomai-csrf':session.csrfToken,'x-haomai-request':'web'}};
  };
  const account=(userId:string,name:string)=>{
    const id=randomUUID(),user=getUser(db,userId)!;
    db.prepare('INSERT INTO accounts(id,user_id,name,group_id,demo) VALUES(?,?,?,?,?)').run(id,userId,name,user.group_id,user.demo);
    return id;
  };
  const app=await buildApp({db,config,staticFiles:false,now:()=>now});
  t.after(async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});});
  const call=(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,headers:Record<string,string>,payload?:object)=>
    app.inject({method,url:'/api/'+url,headers,payload});
  return {app,db,config,call,add,account,device,web,now,password,dir};
}

test('代发、普通读数、成交和跨人确认各走各的权限',async t=>{
  const {db,call,add,device,account,now}=await fixture(t);
  const owner=add('号负责人'),author=add('发片人'),delegate=add('另一个同组代发人'),foreign=add('别组同事','member','g2');
  const accountId=account(owner.id,'同组号'),sameDevice=randomUUID(),publisher=device(author.id,sameDevice),reader=device(owner.id,sameDevice);
  const delegateHeaders=device(delegate.id).headers;
  const plan=async(userId:string,headers:Record<string,string>,description:string)=>{
    const videoId=randomUUID();
    const author=getUser(db,userId)!;
    appendWorkspaceEvent(db,author,videoId,'submitted',{line:'talk',product:'测试产品',copy:description},now-10);
    appendWorkspaceEvent(db,author,videoId,'ready',{},now-9);
    const r=await call('POST','workspace/publish-jobs',headers,{requestId:randomUUID(),renameAfter:false,items:[{
      videoId,accountId,scheduledAt:null,productLink:null,productName:'',isOriginal:true,description,shortTitle:''
    }]});
    return {response:r,videoId};
  };
  const {response:wanted,videoId:wantedVideo}=await plan(author.id,publisher.headers,'这一条是测试片');
  assert.equal(wanted.statusCode,200,wanted.body);
  const job=wanted.json(),item=job.items[0];
  assert.equal((await plan(delegate.id,delegateHeaders,'另一条正常代发')).response.statusCode,200);
  assert.equal((await plan(foreign.id,device(foreign.id).headers,'别组不代发')).response.statusCode,403);
  assert.equal((await call('POST',`workspace/publish-jobs/${job.id}/prepare`,publisher.headers,{itemId:item.id})).statusCode,200);
  const reads={items:[{accountId,capturedAt:now,result:'ok',works:1,source:'manual'}]};
  assert.equal((await call('POST','ingest/account-reads',delegateHeaders,reads)).statusCode,403);
  db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(accountId,delegate.id,now);
  assert.equal((await call('POST','ingest/account-reads',delegateHeaders,reads)).json().accepted,1);
  const stat={externalId:'fixture-work',description:'这一条是测试片',publishedAt:now,duration:30,plays:77,likes:1,shares:0,comments:0};
  const read=(headers:Record<string,string>,capturedAt:number)=>call('POST','ingest/account-stats',headers,{accountId,capturedAt,items:[stat]});
  const sale={items:[{accountId,finderId:null,capturedAt:now,day:adDate(now-DAY),final:true,amountFen:2500,orders:1,buyers:1,refundFen:0}]};
  if(!permissionFlags.trustedReports){
    const legacyRead=(await read(delegateHeaders,now+1)).json();
    assert.equal(legacyRead.matches[0].videoId,wantedVideo);
    assert.equal(db.prepare('SELECT result FROM publish_items WHERE id=?').pluck().get(item.id),'published');
    assert.deepEqual((await call('POST','ingest/account-sales',delegateHeaders,sale)).json(),{accepted:1,duplicates:0});
    assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action IN ('publish_capture_confirmed','account_sales_ingested')").pluck().get(),0);
    return;
  }
  assert.deepEqual((await read(delegateHeaders,now+1)).json().matches,[{externalId:stat.externalId,videoId:null,method:'unmatched'}]);
  assert.equal(db.prepare('SELECT result FROM publish_items WHERE id=?').pluck().get(item.id),'pending');
  assert.equal((await read(device(owner.id).headers,now+2)).json().accepted,1);
  assert.equal(db.prepare('SELECT result FROM publish_items WHERE id=?').pluck().get(item.id),'pending','该号另一台设备没有这次准备记录');
  const confirmed=(await read(reader.headers,now+3)).json();
  assert.equal(confirmed.accepted,1);
  assert.equal(confirmed.matches[0].videoId,wantedVideo);
  assert.equal(db.prepare('SELECT result FROM publish_items WHERE id=?').pluck().get(item.id),'published');
  assert.equal(db.prepare("SELECT actor_id FROM audit_logs WHERE action='publish_capture_confirmed'").pluck().get(),owner.id);
  assert.equal((await call('POST','ingest/account-sales',delegateHeaders,sale)).statusCode,403);
  assert.equal((await call('POST','ingest/account-sales',device(owner.id,undefined,false).headers,sale)).statusCode,403);
  assert.deepEqual((await call('POST','ingest/account-sales',reader.headers,sale)).json(),{accepted:1,duplicates:0});
  assert.equal(db.prepare("SELECT target_id FROM audit_logs WHERE action='account_sales_ingested'").pluck().get(),accountId);
});

test('开头库保留公司用量，只给有发布号权限的同事按号用量',async t=>{
  const {db,call,add,account,device,now}=await fixture(t);
  const own=add('本组同事'),viewer=add('本组代发人'),other=add('别组同事','member','g2');
  const ownAccount=account(own.id,'甲号'),otherAccount=account(other.id,'乙号'),intro=randomUUID(),headers=device(viewer.id).headers;
  db.prepare(`INSERT INTO intros(id,group_id,uploaded_by,name,object_key,cover_key,sha256,bytes,mime,duration_ms,width,height,cover_bytes,created_at,ready_at)
    VALUES(?,'g1',?,'共享开头','test.mp4','test.jpg',?,10,'video/mp4',1000,240,480,10,?,?)`).run(intro,own.id,'a'.repeat(64),now,now);
  for(const id of [ownAccount,otherAccount,otherAccount])db.prepare('INSERT INTO intro_uses VALUES(?,?,?,?)').run(randomUUID(),intro,id,now);
  const list=await call('GET','library/intros',headers);
  assert.equal(list.json().items[0].totalUses,3);
  assert.equal(list.json().items[0].accountUses,0);
  const scoped=await call('GET','library/intros?accountId='+ownAccount,headers);
  assert.equal(scoped.json().items[0].accountUses,1);
  assert.equal(scoped.json().items[0].totalUses,3);
  assert.equal((await call('GET','library/intros?accountId='+otherAccount,headers)).statusCode,403);
});

test('升权撤网页和设备会话，降权立即生效，旧会话撤掉时改密事务拒绝写入',async t=>{
  const {db,call,add,device,web,now,password}=await fixture(t);
  const admin=device(add('正式管理员','admin',null).id).headers,target=add('准备调岗的组员');
  const edit=(role:string)=>call('PATCH','admin/users/'+target.id,admin,{name:target.name,phone:target.phone,groupId:'g1',role,status:'active',accounts:[]});
  for(const role of ['leader','admin']){
    const fromWeb=web(target.id),fromDevice=device(target.id);
    assert.equal((await edit(role)).statusCode,200);
    for(const {headers} of [fromWeb,fromDevice])assert.equal((await call('GET','auth/me',headers)).statusCode,401);
  }
  const old=device(target.id);
  assert.equal((await call('GET','admin/audit',old.headers)).statusCode,200);
  assert.equal((await edit('member')).statusCode,200);
  assert.equal((await call('GET','auth/me',old.headers)).json().user.role,'member');
  assert.equal((await call('GET','admin/audit',old.headers)).statusCode,403);
  const verify=argon2.verify,original=getUser(db,target.id)!.password_hash;
  t.mock.method(argon2,'verify',async(hash:string,attempt:string)=>{
    const ok=await verify(hash,attempt);
    db.prepare('UPDATE sessions SET revoked_at=? WHERE id=?').run(now,old.id);
    return ok;
  });
  const fresh=randomUUID(),changed=await call('POST','auth/password',old.headers,{currentPassword:password,newPassword:fresh,confirmPassword:fresh});
  assert.equal(changed.statusCode,401);
  assert.equal((await call('GET','auth/me',old.headers)).statusCode,401);
  assert.equal(getUser(db,target.id)!.password_hash,original);
});

test('正式和演示管理员的人员、组、审计、媒体和读数员写入互不串环境',async t=>{
  const {db,call,add,device,now,dir}=await fixture(t);
  db.prepare("INSERT INTO groups(id,name,demo,created_at) VALUES('fixture-demo','演示测试组',1,?)").run(now);
  const prod=add('正式管理员','admin',null),demo=add('演示管理员','admin',null,1),demoUser=add('演示同事','member','fixture-demo',1),prodUser=add('正式同事');
  const a=device(prod.id).headers,b=device(demo.id).headers,demoDevice=device(demoUser.id);
  if(!permissionFlags.isolateDemo){
    assert.ok((await call('GET','groups',a)).json().some((g:{id:string})=>g.id==='fixture-demo'));
    assert.equal((await call('GET','admin/users/'+demoUser.id,a)).statusCode,200);
    assert.equal((await call('GET','admin/users/'+prodUser.id,b)).statusCode,200);
    return;
  }
  assert.ok((await call('GET','groups',a)).json().every((g:{id:string})=>g.id!=='fixture-demo'));
  assert.deepEqual((await call('GET','groups',b)).json().map((g:{id:string})=>g.id),['fixture-demo']);
  assert.equal((await call('PATCH','admin/groups/fixture-demo',a,{name:'被改'})).statusCode,404);
  assert.equal((await call('PATCH','admin/users/'+prodUser.id,a,{name:prodUser.name,phone:prodUser.phone,role:'member',status:'active',groupId:'fixture-demo',accounts:[]})).statusCode,400);
  assert.equal((await call('GET','admin/users/'+prodUser.id,b)).statusCode,404);
  assert.equal((await call('GET','admin/users/'+demoUser.id,a)).statusCode,404);
  assert.ok((await call('GET','admin/users',b)).json().people.every((p:{id:string})=>p.id===demo.id||p.id===demoUser.id));
  assert.equal((await call('DELETE','admin/tokens/'+demoDevice.id,a)).statusCode,404);
  audit(db,getUser(db,prod.id)!,'fixture_prod',null,{},now);
  audit(db,getUser(db,demo.id)!,'fixture_demo',null,{},now);
  assert.deepEqual((await call('GET','admin/audit',a)).json().logs.map((r:{action:string})=>r.action),['fixture_prod']);
  assert.deepEqual((await call('GET','admin/audit',b)).json().logs.map((r:{action:string})=>r.action),['fixture_demo']);
  const film=randomUUID(),media=randomUUID();
  db.prepare("INSERT INTO videos(id,line,user_id,product,demo,status,submitted_at,updated_at) VALUES(?,'talk',?,'演示产品',1,'ready',?,?)").run(film,demoUser.id,now,now);
  db.prepare("INSERT INTO media_uploads VALUES(?,?,'cover',?,4,?,1)").run(media,film,media+'.jpg',now);
  mkdirSync(join(dir,'media','avatars'),{recursive:true});
  writeFileSync(join(dir,'media',media+'.jpg'),Buffer.from('test'));
  assert.equal((await call('GET','media/'+media,a)).statusCode,404);
  assert.equal((await call('GET','media/'+media,b)).statusCode,200);
  assert.deepEqual((await call('GET','videos',a)).json().videos,[]);
  assert.equal((await call('GET','videos',b)).json().videos[0].id,film);
  const productionReader=(await call('POST','admin/ad/readers',a,{name:'正式读数员'})).json();
  const demoReader=(await call('POST','admin/ad/readers',b,{name:'演示读数员'})).json();
  const snapshot=(name:string,cashFen:number)=>({source:'haitun:both',readAt:now,rows:[{finderUsername:'same',nickname:name,cashFen,online:1,authAt:null,expiresAt:null,department:''}]});
  for(const [reader,name,cash] of [[productionReader,'正式号',1200],[demoReader,'演示号',9000]] as const)
    assert.equal((await call('POST','ad/reader/accounts',{authorization:'Bearer '+reader.key},snapshot(name,cash))).json().accepted,1);
  assert.deepEqual((await call('GET','ad/overview',a)).json().accounts.map((r:{nickname:string})=>r.nickname),['正式号']);
  assert.deepEqual((await call('GET','ad/overview',b)).json().accounts.map((r:{nickname:string})=>r.nickname),['演示号']);
  assert.equal((await call('DELETE','admin/ad/readers/'+productionReader.id,b)).statusCode,404);
  assert.deepEqual((await call('GET','admin/ad/status',a)).json().readers.map((r:{id:string})=>r.id),[productionReader.id]);
  assert.deepEqual((await call('GET','admin/ad/status',b)).json().readers.map((r:{id:string})=>r.id),[demoReader.id]);
});

test('旧库只有打开隔离才迁移组和签发记录，来源冲突的快照保留待核对',t=>{
  const dir=mkdtempSync(join(tmpdir(),'permission-upgrade-'));
  const path=join(dir,'legacy.sqlite');
  const old=new Database(path);
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)');
  for(const migration of migrations.filter(m=>m.version<=57)){
    old.exec(migration.sql);
    old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,0)').run(migration.version,migration.name,createHash('sha256').update(migration.sql).digest('hex'));
  }
  old.exec(`
    INSERT INTO users(id,name,phone,role,group_id,password_hash,demo,created_at,updated_at) VALUES
      ('old-member','旧演示员','19900000000','member','g1','fixture',1,1,1),
      ('old-formal','旧正式员','19900000001','member','g1','fixture',0,1,1);
    INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES
      ('old-demo-account','旧演示号','old-member','g1',1),
      ('old-formal-account','旧正式号','old-formal','g1',0);
    INSERT INTO make_workers(id,name,key_hash,created_at) VALUES ('formal','formal','1',1),('demo','demo','2',1),('unverified','unverified','3',1);
    INSERT INTO ad_readers(id,name,key_hash,created_at) VALUES ('formal','formal','1',1),('demo','demo','2',1),('unverified','unverified','3',1);
    INSERT INTO audit_logs(id,actor_name,action,target_id,changes_json,created_at,demo) VALUES
      ('audit-ad-formal','example','ad_reader_issue','formal','{}',1,0),
      ('audit-ad-demo','example','ad_reader_issue','demo','{}',1,1),
      ('audit-make-formal','example','make_worker_issue','formal','{}',1,0),
      ('audit-make-demo','example','make_worker_issue','demo','{}',1,1);
    INSERT INTO ad_read_log(reader_id,source,kind,day,started_at,finished_at,state,code,message,rows) VALUES
      ('formal','shared','accounts',NULL,10,10,'ok','INGEST_COMPLETE','',1),
      ('demo','shared','accounts',NULL,11,11,'ok','INGEST_COMPLETE','',1),
      ('formal','shared','accounts',NULL,12,12,'ok','INGEST_COMPLETE','',1),
      ('demo','shared','accounts',NULL,12,12,'ok','INGEST_COMPLETE','',1),
      ('unverified','other','accounts',NULL,14,14,'ok','INGEST_COMPLETE','',1),
      ('demo','shared','today','2026-11-19',15,15,'ok','INGEST_COMPLETE','',1);
    INSERT INTO ad_accounts VALUES
      ('shared','formal','',0,1,NULL,NULL,'',10),('shared','demo','',0,1,NULL,NULL,'',11),
      ('shared','collision','',0,1,NULL,NULL,'',12),('shared','no-log','',0,1,NULL,NULL,'',13),
      ('other','unknown-reader','',0,1,NULL,NULL,'',14),('formal-only','historical','',0,1,NULL,NULL,'',20);
    INSERT INTO ad_video_days VALUES ('shared','demo-video','2026-11-19','','','','','',0,0,0,0,0,0,0,0,15);
    INSERT INTO ad_video_snaps VALUES ('shared','demo-video','2026-11-19',15,0,0,0);
  `);
  old.close();
  const db=openDatabase(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal(!!db.prepare('SELECT 1 FROM schema_migrations WHERE version=70').get(),permissionFlags.isolateDemo);
  const group=permissionFlags.isolateDemo?'demo-g1':'g1';
  assert.deepEqual(db.prepare('SELECT group_id FROM users ORDER BY id').pluck().all(),['g1',group]);
  assert.deepEqual(db.prepare('SELECT group_id FROM accounts ORDER BY id').pluck().all(),[group,'g1']);
  assert.equal(db.prepare('SELECT count(*) FROM ad_accounts').pluck().get(),6);
  for(const table of ['ad_readers','make_workers']){
    assert.deepEqual(db.prepare(`SELECT id,demo,revoked_at FROM ${table} ORDER BY id`).raw().all(),
      [['demo',permissionFlags.isolateDemo?1:0,null],['formal',0,null],['unverified',permissionFlags.isolateDemo?2:0,null]]);
  }
  if(!permissionFlags.isolateDemo){
    assert.equal(db.prepare("SELECT count(*) FROM sqlite_master WHERE name LIKE 'scoped_ad_%'").pluck().get(),0);
    return;
  }
  assert.deepEqual(db.prepare('SELECT reader_id,demo FROM scoped_ad_read_log ORDER BY id').raw().all(),
    [['formal',0],['demo',1],['formal',0],['demo',1],['unverified',2],['demo',1]]);
  assert.deepEqual(db.prepare('SELECT finder_username,demo FROM scoped_ad_accounts ORDER BY finder_username').raw().all(),
    [['collision',2],['demo',1],['formal',0],['historical',0],['no-log',2],['unknown-reader',2]]);
  for(const table of ['scoped_ad_video_days','scoped_ad_video_snaps'])
    assert.equal(db.prepare(`SELECT demo FROM ${table}`).pluck().get(),1);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
