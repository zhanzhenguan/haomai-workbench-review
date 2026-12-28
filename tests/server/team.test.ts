import {afterEach,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,DAY,getUser} from '../../src/server/auth/auth';
import {getTeam} from '../../src/server/modules/staff/staff-team';
const now=Date.parse('2026-11-01T14:30:00+08:00');
let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,dir:string;
let ids:Record<string,string>,headers:Record<string,Record<string,string>>,accs:Record<string,string>;
beforeEach(async()=>{
  dir=mkdtempSync(join(tmpdir(),'team-'));
  db=openDatabase(':memory:');ids={};headers={};accs={};
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir});
  for(const [i,[name,role,g,lead]] of [
    ['admin','admin',null,0],['leader','leader','g1',0],['lead','member','g1',1],['lead2','member','g1',1],
    ['a','member','g1',0],['b','member','g1',0],['other','member','g1',0],['away','member','g2',0],['awayLead','member','g2',1],['disabled','member','g1',0],
  ].entries()) {
    ids[name!]=randomUUID();
    db.prepare('INSERT INTO users(id,name,phone,role,group_id,team_lead,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,?,?)').run(ids[name!],name,'138000000'+String(i).padStart(2,'0'),role,g,lead,'unused-test-hash',now-30*DAY,now);
    const session=createSession(db,config,ids[name!],'token',now,'team-'+name);
    headers[name!]={authorization:'Bearer '+session.token,'x-device-id':'team-'+name};
    if(role==='member') {
      accs[name!]=randomUUID();db.prepare('INSERT INTO accounts(id,name,user_id,group_id,last_published_at) VALUES (?,?,?,?,?)').run(accs[name!],name+'号',ids[name!],g,now-10*DAY);
    }
  }
  db.prepare('UPDATE users SET team_lead_id=? WHERE id IN (?,?,?)').run(ids.lead,ids.a,ids.b,ids.disabled);
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(ids.disabled);
  app=await buildApp({config,db,now:()=>now,staticFiles:false});
});
afterEach(async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});});
const req=(who:string,url:string,method:'GET'|'POST'|'PATCH'='GET',payload?:Record<string,unknown>)=>app.inject({url,method,headers:headers[who],payload});
const patch=(name:string,changes:Record<string,unknown>={})=>{
  const u=getUser(db,ids[name])!;
  return req('admin','/api/admin/users/'+u.id,'PATCH',{name:u.name,phone:u.phone,role:u.role,status:u.status,groupId:u.group_id,accounts:[...(db.prepare('SELECT name FROM accounts WHERE user_id=?').all(u.id) as {name:string}[])].map(a=>a.name),...changes});
};
function video(who:string,status='ready',at=now-3*DAY) {
  const id=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,status,stuck_reason,submitted_at,ready_at,updated_at) VALUES (?,'talk',?,?,'牛肉丸','测试文案',?,'缺产品图，卡住',?,?,?)").run(id,ids[who],accs[who],status,at,status==='making'?null:at,now);return id;
}

test('迁移 13：空库、12 升级、旧用户默认值、原 users 表与历史迁移完整',()=>{
  assert.equal((db.prepare('SELECT MAX(version) AS n FROM schema_migrations').get() as any).n,Math.max(...migrations.map(m=>m.version)));
  const file=join(dir,'old.sqlite'),old=new Database(file);
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');
  for(const m of migrations.filter(m=>m.version<=12)) {
    old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES (?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),now);
  }
  old.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES ('old','旧同事','13900000000','member','g1','hash',?,?)").run(now,now);
  const root=(old.prepare("SELECT rootpage FROM sqlite_master WHERE name='users'").get() as any).rootpage;
  old.close();const upgraded=openDatabase(file);
  assert.equal((upgraded.prepare("SELECT rootpage FROM sqlite_master WHERE name='users'").get() as any).rootpage,root);
  assert.deepEqual(upgraded.prepare("SELECT team_lead,team_lead_id FROM users WHERE id='old'").get(),{team_lead:0,team_lead_id:null});
  assert.equal((upgraded.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as any).n,migrations.length);
  assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);upgraded.close();
});
test('小组范围、首位自己、所有其他身份 403、小组长 dashboard/导出/派人/改人 403',async()=>{
  const r=await req('lead','/api/team');assert.equal(r.statusCode,200);
  assert.deepEqual(r.json().members.map((m:any)=>m.id),[ids.lead,...[ids.a,ids.b].sort()]);
  for(const who of ['admin','leader','a']){const r=await req(who,'/api/team');assert.equal(r.statusCode,403);assert.equal(r.json().message,'只有小组长能看');}
  for(const url of ['/api/dashboard','/api/dashboard/export','/api/admin/users']) assert.equal((await req('lead',url)).statusCode,403);
  assert.equal((await req('lead','/api/dashboard/assignments','POST',{})).statusCode,403);
  assert.equal((await req('lead','/api/admin/users','POST',{})).statusCode,403);
  assert.equal((await req('lead','/api/auth/me')).json().user.teamLead,true);
});
test('小组长仍是 member，工作台和自己交片保持可用；失去条件立即收窄',async()=>{
  assert.equal(getUser(db,ids.lead)!.role,'member');
  assert.equal((await req('lead','/api/workspace')).statusCode,200);
  const v=randomUUID();
  const own=await req('lead','/api/ingest/events','POST',{events:[{client_event_id:randomUUID(),video_id:v,occurred_at:now-1000,type:'submitted',data:{line:'talk',accountId:accs.lead,product:'牛肉丸',copy:'测试文案',duration:58}}]});
  assert.equal(own.statusCode,200,own.body);assert.equal((db.prepare('SELECT user_id FROM videos WHERE id=?').get(v) as any).user_id,ids.lead);
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(ids.lead2);
  assert.equal((await patch('a',{teamLeadId:ids.lead2})).statusCode,400);
  db.prepare('UPDATE users SET team_lead=0 WHERE id=?').run(ids.lead);
  assert.equal((await req('lead','/api/team')).statusCode,403);
  assert.equal((await req('lead','/api/auth/me')).json().user.teamLead,false);
});
test('同一人、三个周期全部统计与组长 dashboard 完全一致，重复发布与最新播放读数',async()=>{
  for(const who of ['lead','a','b']) {
    for(const status of ['making','ready','in_jianying','published','discarded']) video(who,status,now-3600000);
    const old=video(who,'published'),recent=video(who,'published',now-3600000);
    for(const v of [old,recent,recent]) db.prepare("INSERT INTO publications(id,video_id,account_id,result,published_at,is_original,created_at) VALUES (?,?,?,'published',?,0,?)").run(randomUUID(),v,accs[who],now-1000,now);
    for(const [i,plays] of [12,91].entries()) db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,?,'one','文案',?,?,?,'publication')").run(randomUUID(),accs[who],recent,now-1000,plays,now-100+i);
  }
  for(const period of ['day','week','month']) {
    const team=(await req('lead','/api/team?period='+period)).json(),dash=(await req('leader','/api/dashboard?period='+period)).json();
    for(const m of team.members) for(const key of ['sub','make','ready','jy','pub','rate','plays','publishedCohort','eligibleCohort']) assert.equal(m[key],dash.members.find((x:any)=>x.id===m.id)[key],key);
    assert.equal(team.total.pub,6);assert.equal(team.total.plays,273);
    assert.equal(team.total.sub,period==='week'?21:18); // Old fixtures fall in October; this Sunday remains in the same week.
    assert.equal(team.members[0].pub,2);
  }
});
test('小组接口只给可催事、不带制作原因，自己的消息为空且不参与催发',async()=>{
  video('lead');video('a');video('b','making');video('other');
  const r=await req('lead','/api/team'),d=r.json();
  assert.doesNotMatch(r.body,/stuckReason|stuck_reason|卡住|缺产品图|资料待补|先别重交|剪辑电脑|旧版好麦/);
  assert.ok(d.issues.every((i:any)=>(i.key.startsWith('ready:')||i.key.startsWith('idle:'))&&i.action==='member'&&i.targetId!==ids.lead));
  assert.equal(d.members[0].msg,'');assert.equal(d.members.find((m:any)=>m.id===ids.b).msg,'今天的片子和视频号记得核对一下，有需要及时跟我说。');
  assert.deepEqual(d.remindIds,[ids.a]);
  assert.equal(d.issues.find((i:any)=>i.key==='ready:'+ids.a).title,'a 有 1 条可以发，一天多没发');
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),READY_HOURS:'12'});
  assert.equal(getTeam(db,config,getUser(db,ids.lead)!,now,'day').issues.find(i=>i.key==='ready:'+ids.a)!.title,'a 有 1 条可以发，超过 12 小时没发');
});

test('停用小组长的原组员显式保留跟随可改手机号，新选另一个停用小组长仍拒绝',async()=>{
  assert.equal((await patch('lead',{status:'disabled'})).statusCode,200);
  assert.equal((await patch('lead2',{status:'disabled'})).statusCode,200);
  const r=await patch('a',{phone:'13900000009',teamLeadId:ids.lead});
  assert.equal(r.statusCode,200,r.body);
  assert.equal(getUser(db,ids.a)!.phone,'13900000009');
  assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
  assert.equal((await patch('a',{teamLeadId:ids.lead2})).statusCode,400);
  assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
});

test('孤立封面记录照旧走 ownedVideo 的404，不把 undefined 传给 getUser',async()=>{
  const media=randomUUID();
  db.pragma('foreign_keys=OFF');
  db.prepare("INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES (?,?,'cover',?,4,?)").run(media,randomUUID(),randomUUID()+'.jpg',now);
  db.pragma('foreign_keys=ON');
  const r=await req('lead','/api/media/'+media);
  assert.equal(r.statusCode,404,r.body);
});
test('催发只许手下，混合越权整批回滚，组长看到上次催他',async()=>{
  const send=(targets:string[])=>req('lead','/api/team/nudges','POST',{messages:targets.map(name=>({targetId:ids[name],text:'请发片'}))});
  for(const who of ['lead','other','away','disabled','lead2']) assert.equal((await send([who])).statusCode,403);
  assert.equal((await send(['a','other'])).statusCode,403);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM nudges').get() as any).n,0);
  assert.equal((await send(['a'])).statusCode,200);
  assert.equal((await req('leader','/api/dashboard')).json().members.find((m:any)=>m.id===ids.a).lastNudgeAt,now);
  assert.equal((await req('a','/api/team/nudges','POST',{messages:[{targetId:ids.b,text:'a'}]})).statusCode,403);
});
test('封面只读放行；别人的封面/手下预览/替手下 publish 模式仍 403',async()=>{
  mkdirSync(join(dir,'media'));
  for(const who of ['a','other','away','disabled']) {
    const v=video(who),id=randomUUID(),path=randomUUID()+'.jpg';writeFileSync(join(dir,'media',path),Buffer.from([0xff,0xd8,0xff,0xd9]));
    db.prepare("INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES (?,?,'cover',?,4,?)").run(id,v,path,now);
    assert.equal((await req('lead','/api/media/'+id)).statusCode,who==='a'?200:403);
    if(who==='a') {
      const preview=randomUUID(),mp4=randomUUID()+'.mp4';writeFileSync(join(dir,'media',mp4),'video');
      db.prepare("INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES (?,?,'preview',?,5,?)").run(preview,v,mp4,now);
      assert.equal((await req('lead','/api/media/'+preview)).statusCode,403);
      const result=await req('lead','/api/ingest/events','POST',{events:[{client_event_id:randomUUID(),video_id:v,user_id:ids.a,occurred_at:now-1000,type:'publication_result',data:{publicationId:randomUUID(),accountId:accs.a,result:'published',publishedAt:now-1000,isOriginal:false,productLink:'https://example.invalid/product',productName:'牛肉丸',description:'测试'}}]});
      assert.equal(result.statusCode,403,result.body);
    }
  }
});
test('管理员小组长选择校验、角色限制、teamMemberIds 校验、失败不留改动',async()=>{
  for(const teamLeadId of [ids.awayLead,ids.other,ids.a,ids.leader]) assert.equal((await patch('a',{teamLeadId})).statusCode,400);
  assert.equal((await patch('leader',{teamLead:true})).statusCode,400);
  assert.equal((await patch('lead',{teamLeadId:ids.lead2})).statusCode,400);
  assert.equal((await patch('other',{teamMemberIds:[ids.a]})).statusCode,400);
  for(const member of [ids.lead,ids.lead2,ids.away]) assert.equal((await patch('lead',{teamMemberIds:[member]})).statusCode,400);
  assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
  assert.equal((await patch('a',{teamLeadId:ids.lead2})).statusCode,200);
  assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead2);
});
test('PATCH 省略新字段保留；转普通组员清手下、转小组长清自己的跟随、角色变化清理',async()=>{
  assert.equal((await patch('lead',{name:'改名'})).statusCode,200);
  assert.equal(getUser(db,ids.lead)!.team_lead,1);assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
  await patch('a',{name:'甲'});assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
  await patch('a',{teamLead:true});assert.equal(getUser(db,ids.a)!.team_lead_id,null);
  await patch('lead',{teamLead:false});assert.equal(getUser(db,ids.b)!.team_lead_id,null);
  await patch('lead2',{teamMemberIds:[ids.b]});await patch('lead2',{role:'leader'});
  assert.equal(getUser(db,ids.b)!.team_lead_id,null);assert.equal(getUser(db,ids.lead2)!.team_lead,0);
});
test('换组清双向关系；停用保留手下和自己的关系，重新启用恢复',async()=>{
  await patch('lead',{status:'disabled'});assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
  await patch('lead',{status:'active'});db.prepare('UPDATE sessions SET revoked_at=NULL WHERE user_id=?').run(ids.lead);assert.equal((await req('lead','/api/team')).json().members.length,3);
  await patch('a',{status:'disabled'});assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead);
  await patch('a',{status:'active'});await patch('b',{groupId:'g2'});assert.equal(getUser(db,ids.b)!.team_lead_id,null);
  await patch('lead',{groupId:'g2'});assert.equal(getUser(db,ids.a)!.team_lead_id,null);
  assert.equal(getUser(db,ids.disabled)!.team_lead_id,null);
});
test('名单可挪人、替换移除、审计带 before/after、名单和导出带小组',async()=>{
  await patch('lead2',{teamMemberIds:[ids.a]});assert.equal(getUser(db,ids.a)!.team_lead_id,ids.lead2);
  await patch('lead2',{teamMemberIds:[ids.b]});assert.equal(getUser(db,ids.a)!.team_lead_id,null);
  const people=(await req('admin','/api/admin/users')).json().people;
  assert.equal(people.find((p:any)=>p.id===ids.lead2).teamSize,1);
  assert.equal(people.find((p:any)=>p.id===ids.b).teamLeadName,'lead2');
  const audit=JSON.parse((db.prepare("SELECT changes_json FROM audit_logs WHERE action='edit_user' ORDER BY rowid DESC LIMIT 1").get() as any).changes_json);
  assert.deepEqual(audit.after.teamMemberIds,[ids.b]);assert.deepEqual(audit.before.teamMemberIds,[ids.a]);assert.ok(audit.assignments.before&&audit.assignments.after);
  const dash=(await req('leader','/api/dashboard')).json();assert.equal(dash.groups[0].members.find((m:any)=>m.id===ids.b).teamLeadName,'lead2');
  const csv=await req('leader','/api/dashboard/export');assert.match(csv.body,/"姓名","小组"/);assert.match(csv.body,/"b","lead2"/);assert.match(csv.body,/"lead2","lead2"/);
});
test('新建默认与显式小组长、批量导入身份小组长',async()=>{
  const r=await req('admin','/api/admin/users','POST',{name:'新同事',phone:'13900000001',role:'member',groupId:'g1'});assert.equal(r.statusCode,201);assert.equal(r.json().user.teamLead,false);assert.equal(r.json().user.teamLeadId,null);
  const lead=await req('admin','/api/admin/users','POST',{name:'新小组长',phone:'13900000002',role:'member',groupId:'g1',teamLead:true,teamMemberIds:[ids.a]});assert.equal(lead.statusCode,201);assert.equal(lead.json().user.teamLead,true);assert.equal(getUser(db,ids.a)!.team_lead_id,lead.json().user.id);
  const boundary='team-import',csv='名字,手机号,组,身份,视频号\r\n导入小组长,13900000003,爆发组,小组长,测试号\r\n';
  const imported=await app.inject({method:'POST',url:'/api/admin/users/import',headers:{...headers.admin,'content-type':'multipart/form-data; boundary='+boundary},payload:Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="team.csv"\r\nContent-Type: text/csv\r\n\r\n'+csv+'\r\n--'+boundary+'--\r\n')});
  assert.equal(imported.statusCode,201,imported.body);assert.equal(imported.json().created[0].user.teamLead,true);
});
