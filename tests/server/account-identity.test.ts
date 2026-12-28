import {appendWorkspaceEvent} from '../../src/server/modules/workspace/workspace-workspace';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,getUser,DAY} from '../../src/server/auth/auth';
import {addAccountUser,removeAccountUser,syncUserAccounts,recordAccountFinder,accountDisplay,userAccounts,isAccountUser,resolveAccountId,mergedAccountIds} from '../../src/server/auth/account-identity';
import {publishingAccounts,publishingAccount,personalStatsAccounts,currentStatsAccountIds} from '../../src/server/modules/publish/publish-service';
import {calculateVideoData,getVideoData,beijingDay,talentRanking} from '../../src/server/modules/video/video-service';
import {dashboardMetrics} from '../../src/server/modules/dashboard/dashboard-metrics';
import {videoFixture} from '../helpers/video-data-fixture.js';
import {publishTalent} from '../../src/shared/publish/publish-sheet-choices';
import {matchPublication} from '../../src/server/modules/publish/publish-service';
import {mergeFixture,mergeNow as now} from '../helpers/account-merge-fixture.js';
import {planAccountMerge,planJson,planMarkdown,sha256,applyAccountMerge,databaseFingerprint,decisionSha256,decisionJson} from '../../src/server/modules/account/account-merge';
function small(){
 const db=openDatabase(':memory:');const ids=['登记人','一起用','管理员','旁人'].map(()=>randomUUID());
 ids.forEach((id,i)=>db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,'fixture',0,?,?)").run(id,['登记人','一起用','管理员','旁人'][i],'1398100000'+i,i===2?'admin':'member',i===2?null:'g1',now,now));
 const account=addAccountUser(db,getUser(db,ids[0])!,'共享号',now).id;return {db,ids,account};
}

test('并号迁移达人/装扮，原绑定优先，冲突可审阅，旧计划和旧批准不通用',()=>{
 for(const scenario of ['move','talent-conflict','outfit-conflict','fill-outfit']){
  const {db,ids,account}=small();try{
   const old=randomUUID(),t1=randomUUID(),t2=randomUUID(),o1=randomUUID(),o2=randomUUID();
   for(const t of [t1,t2])db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(t,t,now,now);
   const otherTalent=scenario==='talent-conflict'?t2:t1;
   for(const [o,t] of [[o1,t1],[o2,otherTalent]])db.prepare('INSERT INTO library_outfits(id,talent_id,name,created_at) VALUES(?,?,?,?)').run(o,t,o,now);
   db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'共享号',?,'g1')").run(old,ids[1]);
   db.prepare('UPDATE accounts SET talent_id=?,outfit_id=? WHERE id=?').run(otherTalent,o2,old);
   if(scenario!=='move')db.prepare('UPDATE accounts SET talent_id=?,outfit_id=? WHERE id=?').run(t1,scenario==='fill-outfit'?null:o1,account);
   const plan=planAccountMerge(db),g=plan.groups[0];assert.equal(g.keep.id,account);
   const expected=scenario==='move'?{talent_id:otherTalent,outfit_id:o2}:scenario==='fill-outfit'?{talent_id:t1,outfit_id:o2}:{talent_id:t1,outfit_id:o1};
   assert.deepEqual(g.binding,expected);
   assert.equal(g.bindingConflicts.length>0,scenario.endsWith('conflict'));
   assert.match(planMarkdown(plan,sha256(planJson(plan))),/合并后达人 \/ 装扮/);
   for(const field of ['talent_id','outfit_id'] as const){
    const changed=structuredClone(plan);changed.groups[0].remove[0][field]=randomUUID();assert.notEqual(decisionSha256(changed),decisionSha256(plan));
   }
   const oldPlan:any=structuredClone(plan);oldPlan.version=1;delete oldPlan.groups[0].binding;delete oldPlan.groups[0].bindingConflicts;
   assert.notEqual(decisionSha256(oldPlan),decisionSha256(plan));
   assert.throws(()=>applyAccountMerge(db,oldPlan,sha256(planJson(oldPlan)),decisionSha256(oldPlan)),/计划结构不匹配/);
   applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now);
   assert.deepEqual(db.prepare('SELECT talent_id,outfit_id FROM accounts WHERE id=?').get(account),expected);
   assert.equal(db.prepare('SELECT id FROM accounts WHERE id=?').get(old),undefined);
   assert.deepEqual(db.pragma('foreign_key_check'),[]);
  }finally{db.close();}
 }
});

test('editing a person retires history, deletes empty accounts, hands off shared accounts and saves group/role together',async()=>{
 const {db,ids,account}=small(),config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),COOKIE_SECURE:'false'});
 const app=await buildApp({db,config,now:()=>now,staticFiles:false});
 try{
  const owner=getUser(db,ids[0])!,other=getUser(db,ids[1])!;
  const empty=addAccountUser(db,owner,'没有历史',now).id,shared=addAccountUser(db,owner,'仍在共用',now).id;
  addAccountUser(db,other,'仍在共用',now);
  const joined=addAccountUser(db,other,'别人登记',now).id;addAccountUser(db,owner,'别人登记',now);
  db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source) VALUES (?,?,?,?,'ok','manual')").run(randomUUID(),account,owner.id,now);
  // Legacy redundant owner membership is also removed on retirement.
  db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(account,owner.id,now);
  const s=createSession(db,config,ids[2],'token',now,'retire-fixture');
  const headers={authorization:'Bearer '+s.token,'x-device-id':'retire-fixture','x-haomai-request':'web'};
  const r=await app.inject({method:'PATCH',url:'/api/admin/users/'+owner.id,headers,payload:{name:owner.name,phone:owner.phone,groupId:'g2',role:'leader',status:'active',accounts:[]}});
  assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().user.accounts,[]);
  assert.ok(r.json().user.accountNotices.includes(`「共享号」有历史记录，已停用：不再算${owner.name}的号，以前的数据留着`));
  assert.equal(getUser(db,owner.id)!.group_id,'g2');assert.equal(getUser(db,owner.id)!.role,'leader');
  assert.deepEqual(db.prepare('SELECT user_id,group_id,retired_at FROM accounts WHERE id=?').get(account),{user_id:owner.id,group_id:'g1',retired_at:now});
  assert.equal(db.prepare('SELECT id FROM accounts WHERE id=?').get(empty),undefined);
  assert.equal((db.prepare('SELECT user_id FROM accounts WHERE id=?').get(shared) as any).user_id,other.id);
  assert.equal((db.prepare('SELECT user_id FROM accounts WHERE id=?').get(joined) as any).user_id,other.id);
  assert.equal(db.prepare('SELECT 1 FROM account_users WHERE user_id=?').get(owner.id),undefined);
  assert.deepEqual(userAccounts(db,owner.id),[]);assert.deepEqual(accountDisplay(db,owner.id),[]);assert.equal(isAccountUser(db,account,owner.id),false);
  assert.deepEqual(db.prepare("SELECT actor_id,target_id,created_at FROM audit_logs WHERE action='account_retire'").get(),{actor_id:ids[2],target_id:account,created_at:now});
  assert.equal((db.prepare('SELECT COUNT(*) n FROM account_reads WHERE account_id=?').get(account) as any).n,1);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
 }finally{await app.close();db.close();}
});

test('retirement preserves company/group/person films, plays, talent and dashboard metrics while shrinking only the managed roster',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'fixture',now),owner=getUser(db,f.ids.member)!,admin=getUser(db,f.ids.admin)!,leader=getUser(db,f.ids.leader)!;
  const aid=f.accounts.member[0],talent=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at,demo) VALUES (?,?,?,?,0)').run(talent,'历史达人',now,now);
  db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(talent,aid);
  const inputs=[{scope:'all' as const},{scope:'group' as const,groupId:'g1'},{scope:'all' as const,userId:owner.id}];
  const snapshot=(d:ReturnType<typeof getVideoData>)=>({plays:d.summary.yesterdayPlays,total:d.summary.total30,rise:d.summary.riseCount,shares:d.summary.sharesYesterday,week:d.summary.week.plays,month:d.summary.month.plays,daily:d.summary.dailyPlays,films:d.films,people:d.people.map(p=>[p.id,p.yesterdayPlays,p.total30,p.works,p.worksByPeriod]),groups:d.groups.map(g=>[g.id,g.yesterdayPlays,g.total30])});
  const before=inputs.map(i=>getVideoData(db,admin,now,i)),mine=getVideoData(db,owner,now,{scope:'me'}),talents=talentRanking(db,0,now);
  const ids=new Set([owner.id]),metric=dashboardMetrics(db,now,ids).metric(ids,now-30*DAY,now+1);
  removeAccountUser(db,owner.id,aid,now);
  inputs.forEach((i,n)=>{const after=getVideoData(db,admin,now,i);assert.deepEqual(snapshot(after),snapshot(before[n]));assert.equal(after.summary.accountCount,before[n].summary.accountCount-1);assert.equal(after.summary.readCount,before[n].summary.readCount-1);assert.equal(after.accounts.some(a=>a.id===aid),false);assert.equal(after.summary.missingAccountIds.includes(aid),false);});
  assert.deepEqual(snapshot(getVideoData(db,owner,now,{scope:'me'})),snapshot(mine));
  assert.ok(getVideoData(db,leader,now,{scope:'group',userId:owner.id}).films.some(f=>f.accountId===aid));
  const t=talentRanking(db,0,now).talents.find(t=>t.id===talent)!,old=talents.talents.find(t=>t.id===talent)!;
  assert.equal(t.accountCount,0);assert.equal(t.yesterdayPlays,old.yesterdayPlays);assert.equal(t.total30,old.total30);assert.equal(t.works,old.works);assert.deepEqual(t.best,old.best);
  const dashboard=dashboardMetrics(db,now,ids);assert.deepEqual(dashboard.metric(ids,now-30*DAY,now+1),metric);assert.equal(dashboard.accounts.some(a=>a.id===aid),false);
  const count=(db.prepare('SELECT COUNT(*) n FROM accounts').get() as any).n,stats=(db.prepare('SELECT COUNT(*) n FROM account_stats WHERE account_id=?').get(aid) as any).n;
  assert.equal(addAccountUser(db,getUser(db,f.ids.peer)!, (db.prepare('SELECT name FROM accounts WHERE id=?').get(aid) as any).name,now+1).id,aid);
  assert.deepEqual(db.prepare('SELECT user_id,retired_at FROM accounts WHERE id=?').get(aid),{user_id:f.ids.peer,retired_at:null});
  assert.equal((db.prepare('SELECT COUNT(*) n FROM accounts').get() as any).n,count);assert.equal((db.prepare('SELECT COUNT(*) n FROM account_stats WHERE account_id=?').get(aid) as any).n,stats);
  assert.ok(getVideoData(db,getUser(db,f.ids.peer)!,now,{scope:'me'}).films.some(f=>f.accountId===aid));
 }finally{db.close();}
});

test('停用号退出所有读数名单，旧好麦可以继续上报在用号',async()=>{
 const {db,ids,account}=small(),config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),COOKIE_SECURE:'false'}),app=await buildApp({db,config,now:()=>now,staticFiles:false});
 try{
  const owner=getUser(db,ids[0])!,admin=getUser(db,ids[2])!,active=addAccountUser(db,owner,'活跃号',now).id,talent=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at,demo) VALUES (?,?,?,?,0)').run(talent,'历史达人',now,now);
  db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(talent,account);
  db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source) VALUES (?,?,?,?,'ok','morning')").run(randomUUID(),account,owner.id,now-1);
  const headers=(id:string)=>{const s=createSession(db,config,id,'token',now,'retired-host');return {authorization:'Bearer '+s.token,'x-device-id':'retired-host','x-haomai-request':'web'};},own=headers(owner.id),ah=headers(admin.id);
  const beforeTalents=await app.inject({url:'/api/video-data/talents',headers:ah});assert.equal(beforeTalents.json().talents.find((t:any)=>t.id===talent).accountCount,1);
  removeAccountUser(db,owner.id,account,now);
  const afterTalents=await app.inject({url:'/api/video-data/talents',headers:ah});assert.equal(afterTalents.json().talents.find((t:any)=>t.id===talent).accountCount,0);
  for(const user of [owner,admin,getUser(db,ids[1])!]){const picks=publishingAccounts(db,user);assert.equal(picks.some(a=>a.id===account),false);assert.equal(publishTalent(undefined,'共享号-产品.mp4',picks.map(a=>a.name)),'');assert.equal(currentStatsAccountIds(db,user).includes(account),false);assert.equal(personalStatsAccounts(db,user).some(a=>a.id===account),false);assert.throws(()=>publishingAccount(db,user,account),/只能选择/);}
  const workspace=await app.inject({url:'/api/workspace',headers:own});assert.equal(workspace.statusCode,200,workspace.body);
  for(const key of ['accounts','publishAccounts'])assert.equal(workspace.json()[key].some((a:any)=>a.id===account),false);
  assert.equal(workspace.json().statsAccountIds.includes(account),false);
  assert.deepEqual(workspace.json().videoDataAccountIds,workspace.json().statsAccountIds);
  for(const h of [own,ah]){const r=await app.inject({url:'/api/accounts',headers:h});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().accounts.some((a:any)=>a.id===account),false);}
  const person=await app.inject({url:'/api/admin/users/'+owner.id,headers:ah});assert.equal(person.statusCode,200,person.body);assert.deepEqual(person.json().accounts,['活跃号']);
  const make=await app.inject({url:'/api/make/enabled',headers:own});assert.equal(make.statusCode,200,make.body);assert.equal(make.json().accounts.some((a:any)=>a.id===account),false);
  const library=await app.inject({url:'/api/library/talents',headers:ah});assert.equal(library.statusCode,200,library.body);assert.deepEqual(library.json().items.find((t:any)=>t.id===talent).accounts,[]);
  const receipt={accountId:active,capturedAt:now,result:'ok',works:0,source:'morning'};
  const send=(items:unknown[])=>app.inject({method:'POST',url:'/api/ingest/account-reads',headers:own,payload:{items}});
  assert.equal((await send([receipt,{...receipt,accountId:account}])).statusCode,403);
  assert.equal(db.prepare('SELECT count(*) FROM account_reads WHERE captured_at=?').pluck().get(now),0);
  assert.equal((await send([receipt])).json().accepted,1);
  const stats=await app.inject({method:'POST',url:'/api/ingest/account-stats',headers:own,payload:{accountId:account,capturedAt:now,items:[{externalId:'old-host-history',description:'旧宿主上报的历史片子',publishedAt:now-DAY,duration:30,plays:123,likes:0,shares:0,comments:0}]}});
  assert.equal(stats.statusCode,403,stats.body);
  assert.equal(db.prepare('SELECT count(*) FROM account_stats WHERE account_id=?').pluck().get(account),0);
  assert.equal(getVideoData(db,owner,now,{scope:'me'}).summary.accountCount,1);
  assert.equal(isAccountUser(db,account,owner.id),false);
  const refused=await app.inject({method:'POST',url:'/api/ingest/account-reads',headers:headers(ids[1]),payload:{items:[{accountId:account,capturedAt:now,result:'ok',source:'morning'}]}});assert.equal(refused.statusCode,403);
 }finally{await app.close();db.close();}
});

test('merge keeps an active same-name registration active and never adds the retired owner back as a manager',()=>{
 const {db,ids,account}=small();try{
  db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source) VALUES (?,?,?,?,'ok','morning')").run(randomUUID(),account,ids[0],now);
  removeAccountUser(db,ids[0],account,now);
  const active=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'共享号',?,'g1')").run(active,ids[1]);
  const plan=planAccountMerge(db);assert.equal(plan.groups[0].keep.id,active);
  applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now+1);
  assert.equal(resolveAccountId(db,account),active);assert.equal((db.prepare('SELECT retired_at FROM accounts WHERE id=?').get(active) as any).retired_at,null);
  assert.equal(isAccountUser(db,active,ids[0]),false);assert.equal(isAccountUser(db,active,ids[1]),true);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM account_reads WHERE account_id=?').get(active) as any).n,1);
 }finally{db.close();}
});
test('changing groups removes shared names from the carried form without recreating or joining them in the new group',()=>{
 const {db,ids,account}=small();try{
  const user=getUser(db,ids[1])!,owner=getUser(db,ids[0])!;
  addAccountUser(db,user,'共享号',now);
  const own=addAccountUser(db,user,'自己独有的号',now).id;
  const other=getUser(db,ids[3])!;
  db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(other.id);
  const target=addAccountUser(db,getUser(db,other.id)!,'共享号',now).id;
  const notices=db.transaction(()=>{
   db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(user.id);
   return syncUserAccounts(db,user,getUser(db,user.id)!,['共享号','自己独有的号','新独有的号'],now+1);
  })();
  assert.deepEqual(notices,[`换组以后不再和 ${owner.name} 一起用：共享号`]);
  assert.equal(personalStatsAccounts(db,getUser(db,user.id)!).some(a=>[account,target].includes(a.id)),false);
  assert.equal(db.prepare('SELECT 1 FROM account_users WHERE user_id=?').get(user.id),undefined);
  assert.equal((db.prepare('SELECT group_id FROM accounts WHERE id=?').get(own) as any).group_id,'g2');
  assert.equal((db.prepare("SELECT COUNT(*) n FROM accounts WHERE name='共享号'").get() as any).n,2);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM accounts WHERE name='新独有的号' AND user_id=?").get(user.id) as any).n,1);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
 }finally{db.close();}
});

test('approval hashes only decisions; a fresh plan with new row counts accepts the daytime approval',()=>{
 const {db,ids,account}=small();try{
  const old=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'共享号',?,'g1')").run(old,ids[1]);
  const daytime=planAccountMerge(db),approved=decisionSha256(daytime),before=databaseFingerprint(db);
  db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES (?,?,?,?,'ok',0,'manual')").run(randomUUID(),account,ids[0],now);
  const fresh=planAccountMerge(db);
  assert.notEqual(fresh.fingerprint,daytime.fingerprint);assert.notDeepEqual(fresh.groups[0].counts,daytime.groups[0].counts);
  assert.equal(decisionSha256(fresh),approved);assert.equal(decisionJson(fresh),decisionJson(daytime));
  const preApply=databaseFingerprint(db);assert.notEqual(before,preApply);
  assert.throws(()=>applyAccountMerge(db,fresh,sha256(planJson(fresh))),/--approved/);
  assert.equal(databaseFingerprint(db),preApply);
  assert.throws(()=>applyAccountMerge(db,daytime,sha256(planJson(daytime)),approved),/已变化/);
  assert.equal(applyAccountMerge(db,fresh,sha256(planJson(fresh)),approved,now).groups,1);
  const audit=JSON.parse((db.prepare("SELECT changes_json FROM audit_logs WHERE action='account_merge'").get() as any).changes_json);
  assert.equal(audit.approvedDecisionSha256,approved);
 }finally{db.close();}
});

test('a changed keeper, removal, member or conflict changes the decision; a fresh but unapproved decision cannot apply',()=>{
 const {db,ids,account}=small();try{
  const old=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'共享号',?,'g1')").run(old,ids[1]);
  const daytime=planAccountMerge(db),approved=decisionSha256(daytime);
  for(const change of ['keep','remove','members','conflicts']){
   const altered=structuredClone(daytime),g=altered.groups[0];
   if(change==='keep')g.keep.id=randomUUID();else if(change==='remove')g.remove[0].id=randomUUID();
   else if(change==='members')g.members.push(ids[3]);else g.conflicts.push('new conflict');
   assert.notEqual(decisionSha256(altered),approved,change);
  }
  db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(account,ids[3],now);
  const fresh=planAccountMerge(db),snapshot=databaseFingerprint(db);
  assert.notEqual(decisionSha256(fresh),approved);
  assert.throws(()=>applyAccountMerge(db,fresh,sha256(planJson(fresh)),approved),/决定摘要.*不一致/);
  assert.equal(databaseFingerprint(db),snapshot);
 }finally{db.close();}
});
test('one registration, shared membership, all removal cases, group guard and cascade safety',()=>{
 const {db,ids,account}=small();try{
  const other=getUser(db,ids[1])!,owner=getUser(db,ids[0])!;
  assert.match(addAccountUser(db,other,' 共享号 ',now+1).shared!,/已登记在 登记人 名下/);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM accounts').get() as any).n,1);
  assert.equal(addAccountUser(db,other,'共享号',now+2).shared,undefined);
  assert.equal(personalStatsAccounts(db,other)[0].id,account);
  assert.equal(publishingAccounts(db,other)[0].id,account);
  assert.throws(()=>db.transaction(()=>syncUserAccounts(db,owner,{...owner,group_id:'g2'},['共享号'],now))(),/还有 一起用 在用/);
  removeAccountUser(db,other.id,account);assert.equal(personalStatsAccounts(db,other).length,0);
  addAccountUser(db,other,'共享号',now);removeAccountUser(db,owner.id,account);
  assert.equal((db.prepare('SELECT user_id FROM accounts').get() as any).user_id,other.id);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM account_users').get() as any).n,0);
  db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES (?,?,?,?,'ok',0,'manual')").run(randomUUID(),account,other.id,now);
  assert.match(removeAccountUser(db,other.id,account,now)!,/有历史记录，已停用/);
  assert.equal((db.prepare('SELECT retired_at FROM accounts WHERE id=?').get(account) as any).retired_at,now);
  assert.deepEqual(accountDisplay(db,other.id),[]);
  const empty=addAccountUser(db,owner,'可删的空号',now).id;removeAccountUser(db,owner.id,empty);assert.equal(db.prepare('SELECT 1 FROM accounts WHERE id=?').get(empty),undefined);
  addAccountUser(db,owner,'共享号',now);db.prepare('DELETE FROM users WHERE id=?').run(owner.id);assert.deepEqual(db.pragma('foreign_key_check'),[]);assert.equal((db.prepare('SELECT COUNT(*) n FROM account_users').get() as any).n,0);
 }finally{db.close();}
});
test('shared actor and old ID: reads, notification, stats, job response, result, media and finder evidence',async()=>{
 const {db,ids,account}=small(),config=readConfig({SESSION_SECRET:'offline-only-account-fixture-secret',COOKIE_SECURE:'false'});
 config.videoStorage={cosOrigin:'http://127.0.0.1:1',cdnOrigin:'http://127.0.0.1:1',secretId:'fixture',secretKey:'fixture',cdnKey:'fixture'};
 const app=await buildApp({db,config,now:()=>now,staticFiles:false});const old:string=randomUUID();
 const headers=(i:number)=>{const s=createSession(db,config,ids[i],'token',now,'fixture'+i);return {authorization:'Bearer '+s.token,'x-device-id':'fixture'+i,'x-haomai-request':'web'};};const shared=headers(1),admin=headers(2);
 const post=(url:string,payload:object,h=shared)=>app.inject({method:'POST',url:'/api/'+url,headers:h,payload});
 try{
  addAccountUser(db,getUser(db,ids[1])!,'共享号',now);db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(old,account,now,'fixture');
  let r=await post('ingest/account-reads',{items:[{accountId:old,capturedAt:now,result:'ok',works:1,source:'manual',finderId:'sph_fixture'}]});assert.equal(r.statusCode,200,r.body);
  r=await post('ingest/channel-notifications',{accountId:old,capturedAt:now,raw:'{}'});assert.equal(r.statusCode,200,r.body);
  assert.equal((db.prepare('SELECT account_id FROM channel_notifications').get() as any).account_id,account);
  r=await post('ingest/account-stats',{accountId:old,capturedAt:now,items:[{externalId:'global-fixture',description:'长描述离线测试作品编号一二三四五六',publishedAt:now-DAY,duration:30,plays:20,likes:1,shares:2,comments:1}]});assert.equal(r.statusCode,200,r.body);
  assert.equal((db.prepare('SELECT account_id FROM account_stats').get() as any).account_id,account);
  db.prepare('INSERT INTO stats_covers VALUES(?,?,?,?,?)').run(account,'global-fixture',randomUUID()+'.jpg',10,now);
  r=await post('ingest/stats-cover?accountId='+old+'&externalId=global-fixture',{});assert.equal(r.statusCode,200,r.body);assert.ok(r.json().url.includes(old));
  r=await post('video-data/preview',{accountId:old,externalId:'global-fixture'});assert.equal(r.statusCode,200,r.body);
  r=await post('ingest/video-preview/wanted',{reads:[{accountId:old,capturedAt:now,externalIds:['global-fixture']}]});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().wanted[0].accountId,old);
  r=await post('ingest/video-preview/prepare',{subject:{accountId:old,externalId:'global-fixture'},bytes:10});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().state,'upload');
  r=await post('ingest/video-share',{accountId:old,externalId:'global-fixture',capturedAt:now,shareUrl:'https://weixin.qq.com/sph/local_fixture'});assert.equal(r.statusCode,200,r.body);assert.equal((db.prepare('SELECT account_id FROM video_share_links').get() as any).account_id,account);
  const video=randomUUID();appendWorkspaceEvent(db,getUser(db,ids[1])!,video,'submitted',{line:'talk',accountId:old,product:'夹具',copy:'本机文案'},now-1000);appendWorkspaceEvent(db,getUser(db,ids[1])!,video,'ready',{},now-900);
  const plan={requestId:randomUUID(),items:[{videoId:video,accountId:old,scheduledAt:null,productLink:null,productName:'夹具',description:'离线发布描述',isOriginal:true}]};
  r=await post('workspace/publish-jobs',plan);assert.equal(r.statusCode,200,r.body);const job=r.json();assert.equal(job.items[0].account_id,old);assert.equal((db.prepare('SELECT account_id FROM publish_items').get() as any).account_id,account);
  assert.equal((await post('workspace/publish-jobs',plan)).statusCode,200);
  r=await post('ingest/events',{events:[{client_event_id:randomUUID(),video_id:video,type:'publication_result',occurred_at:now,data:{publicationId:job.items[0].publication_id,accountId:old,result:'published',publishedAt:now,description:'离线发布描述',isOriginal:true}}]});assert.equal(r.statusCode,200,r.body);assert.equal((db.prepare('SELECT account_id FROM publications').get() as any).account_id,account);
  const picks=publishingAccounts(db,getUser(db,ids[1])!);assert.deepEqual(picks[0].mergedIds,[old]);assert.ok(picks[0].registrationOrder>0);assert.equal(picks[0].workCount,1);assert.ok(!picks[0].mergedIds.includes(account));
  r=await post('ingest/account-reads',{items:[{accountId:old,capturedAt:now-1,result:'failed',source:'manual',finderId:'sph_bad'}]});assert.equal(r.statusCode,400);
  r=await post('ingest/account-reads',{items:[{accountId:old,capturedAt:now-1,result:'ok',source:'manual',finderId:' padded '}]});assert.equal(r.statusCode,400);
  const another=addAccountUser(db,getUser(db,ids[3])!,'另一个名字',now).id;recordAccountFinder(db,getUser(db,ids[3])!,another,'sph_fixture',now-2);
  assert.equal(accountDisplay(db,ids[1])[0].suspected[0].id,another);
  assert.equal((db.prepare('SELECT finder_id FROM accounts WHERE id=?').get(another) as any).finder_id,null);
  recordAccountFinder(db,getUser(db,ids[1])!,account,'sph_changed',now);assert.equal((db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='account_finder_changed'").get() as any).n,1);
  assert.throws(()=>db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(old,another,now,''),/UNIQUE/);assert.throws(()=>db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(account,account,now,''),/CHECK/);
  r=await app.inject({url:'/api/admin/users?q='+encodeURIComponent('共享号'),headers:admin});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().people.length,2);
 }finally{await app.close();db.close();}
});
test('publication matching: scheduled, immediate, uncertain, legacy ID, unique candidate and prior claim',()=>{
 const {db,ids,account}=small();let seq=0;
 const make=(kind:string,at:number,description:string)=>{const video=randomUUID(),job=randomUUID(),pub=randomUUID(),id=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,status,submitted_at,updated_at) VALUES (?,'talk',?,?,'夹具','ready',?,?)").run(video,ids[0],account,now,now);db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,'x',0,?)").run(job,ids[0],job,now);db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,description,result,updated_at,product_name,is_original,short_title,ai_label) VALUES (?,?,?,?,?,?,?,?,?,'',0,'','')").run(id,job,video,account,pub,kind==='scheduled'?at:null,description,kind,now+100*DAY);if(kind!=='scheduled')db.prepare("INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json) VALUES (?,?,?,?,'publication_result',?,?,?)").run(randomUUID(),randomUUID(),video,ids[0],at,at,JSON.stringify({data:{publicationId:pub}}));return {video,pub,id};};
 try{
  // Full-caption matching includes topics: the submitted caption must contain it too.
  for(const kind of ['scheduled','published','uncertain']){const description='测试长描述独立作品'+(++seq)+'一二三四五六',p=make(kind,now-DAY,description+' #话题');assert.equal(matchPublication(db,account,0,{externalId:'e'+seq,description:description+' #话题',publishedAt:now-DAY+60000})?.video_id,p.video);assert.equal(matchPublication(db,account,0,{externalId:'id'+seq,description:'无关',publishedAt:now,publicationId:p.pub})?.video_id,p.video);}
  const dup='两条候选的独立长描述一二三四五六';make('scheduled',now-2*DAY,dup);make('scheduled',now-2*DAY,dup);assert.equal(matchPublication(db,account,0,{externalId:'ambiguous',description:dup,publishedAt:now-2*DAY}),undefined);
  const desc='被别的作品已经认走的长描述',p=make('uncertain',now-3*DAY,desc);db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,captured_at,match_method) VALUES (?,?,?,'claimed','x',?,?,'publication')").run(randomUUID(),account,p.video,now-3*DAY,now);assert.equal(matchPublication(db,account,0,{externalId:'another',description:desc,publishedAt:now-3*DAY}),undefined);
 }finally{db.close();}
});
test('display chooses linked, latest, lexical while the daily series chooses the latest reading',()=>{
 const {db,ids,account}=small();try{
  db.prepare('UPDATE accounts SET registered_at=? WHERE id=?').run(now-4*DAY,account);
  const second=addAccountUser(db,getUser(db,ids[1])!,'重号',now-4*DAY).id,third=addAccountUser(db,getUser(db,ids[3])!,'又一个',now-4*DAY).id;addAccountUser(db,getUser(db,ids[1])!,'共享号',now-4*DAY);
  const video=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at) VALUES (?,'talk',?,'夹具','ready',?,?)").run(video,ids[0],now,now);
  for(const [aid,uid,linked,n,offset] of [[account,ids[0],video,600,0],[second,ids[1],null,900,1],[third,ids[3],null,1000,2]] as const){for(let d=0;d<3;d++){db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source) VALUES (?,?,?,?,'ok','morning')").run(randomUUID(),aid,uid,now-d*DAY+offset);db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,shares,captured_at,match_method,yesterday_plays) VALUES (?,?,?,'same','测试作品',?,?,?,?,'unmatched',?)").run(randomUUID(),aid,linked,beijingDay(now)-DAY+1,n*(4-d),4-d,now-d*DAY+offset,n);}}
  const users=ids.map(id=>getUser(db,id)!);const d=calculateVideoData(db,users,now+10);assert.equal(d.films.length,1);assert.equal(d.films[0].accountId,account);assert.equal(d.summary.yesterdayPlays,1000);assert.equal(d.summary.total30,2400);assert.equal(d.summary.riseCount,1);assert.equal(d.summary.sharesYesterday,1);assert.deepEqual(d.summary.dailyPlays.slice(-3),[1000,1000,1000]);assert.equal(d.groups[0].yesterdayPlays,1000);assert.equal(d.people.find(p=>p.id===ids[1])!.yesterdayPlays,900);assert.equal(d.people.find(p=>p.id===ids[1])!.works,1);assert.equal(d.people.find(p=>p.id===ids[1])!.worksByPeriod.day,1);
  db.prepare('UPDATE account_stats SET video_id=NULL WHERE account_id=?').run(account);assert.equal(calculateVideoData(db,users,now+10).films[0].accountId,third);
  db.prepare('UPDATE account_stats SET captured_at=captured_at-2 WHERE account_id=?').run(third);db.prepare('UPDATE account_stats SET captured_at=captured_at-1 WHERE account_id=?').run(second);assert.equal(calculateVideoData(db,users,now+10).films[0].accountId,[account,second,third].sort()[0]);
 }finally{db.close();}
});
test('30 reviewed groups: deterministic plan, exact membership, transactional merge, history refresh, chain flatten, repeat/change/unknown/unique guards',()=>{
 const db=openDatabase(':memory:');try{
  const f=mergeFixture(db);const plan=planAccountMerge(db);assert.equal(plan.groups.length,30);assert.equal((db.prepare('SELECT COUNT(*) n FROM accounts').get() as any).n,63);assert.equal(planJson(plan),planJson(planAccountMerge(db)));
  for(const expected of f.groups){const group=plan.groups.find(g=>g.keep.name===expected.name)!;assert.equal(group.keep.id,expected.keep);assert.deepEqual(group.members,expected.members.sort());}
  const users=[...f.users.values()].map(id=>getUser(db,id)!);const before=calculateVideoData(db,users,now);const numeric=(d:ReturnType<typeof calculateVideoData>)=>[d.summary.yesterdayPlays,d.summary.total30,d.summary.riseCount,d.summary.sharesYesterday,d.summary.dailyPlays];
  const firstOld=randomUUID();db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(firstOld,f.groups[0].old[0],now,'prior');const current=planAccountMerge(db),fingerprint=databaseFingerprint(db),sha=sha256(planJson(current));
  db.exec('CREATE TABLE unexpected(account_id TEXT REFERENCES accounts(id))');assert.throws(()=>applyAccountMerge(db,current,sha,decisionSha256(current)),/未知/);db.exec('DROP TABLE unexpected');assert.equal(databaseFingerprint(db),fingerprint);
  db.prepare('UPDATE users SET name=name||\'x\' WHERE id=?').run(users[0].id);assert.throws(()=>applyAccountMerge(db,current,sha,decisionSha256(current)),/已变化/);db.prepare('UPDATE users SET name=? WHERE id=?').run(users[0].name,users[0].id);
  // A monotonic input revision also records a write followed by a restore. Re-plan before applying.
  const refreshed=planAccountMerge(db);const result=applyAccountMerge(db,refreshed,sha256(planJson(refreshed)),decisionSha256(refreshed),now);assert.equal(result.groups,30);assert.equal((db.prepare('SELECT COUNT(*) n FROM accounts').get() as any).n,30);assert.equal(resolveAccountId(db,firstOld),f.groups[0].keep);assert.ok(mergedAccountIds(db,f.groups[0].keep).includes(firstOld));assert.deepEqual(numeric(calculateVideoData(db,users,now)),numeric(before));assert.throws(()=>applyAccountMerge(db,current,sha,decisionSha256(current)),/已变化/);assert.deepEqual(db.pragma('foreign_key_check'),[]);
 }finally{db.close();}
 const conflict=openDatabase(':memory:');try{const f=mergeFixture(conflict),g=f.groups[0];const row=conflict.prepare('SELECT * FROM publish_items WHERE account_id=? LIMIT 1').get(g.keep) as any;conflict.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,description,updated_at,product_name,is_original,short_title,ai_label) VALUES (?,?,?,?,?,?,?,'',0,'','')").run(randomUUID(),row.job_id,row.video_id,g.old[0],randomUUID(),'collision',now);const plan=planAccountMerge(conflict),before=databaseFingerprint(conflict);assert.throws(()=>applyAccountMerge(conflict,plan,sha256(planJson(plan)),decisionSha256(plan)),/UNIQUE/);assert.equal(databaseFingerprint(conflict),before);}finally{conflict.close();}
});

test('merge collision policies retain keeper snapshots/files/habits, newest share, all reads, and report orphan assets',()=>{
 const {db,ids,account}=small(),old=randomUUID();try{
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,last_published_at) VALUES (?,'共享号',?,'g1',?)").run(old,ids[1],now);
  for(const [aid,suffix,n] of [[account,'keep',1],[old,'old',2]] as const){
   db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method) VALUES (?,?,'same','x',?,?,?,'unmatched')").run(randomUUID(),aid,now-DAY,n,now);
   db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source) VALUES (?,?,?,?,'ok','manual')").run(randomUUID(),aid,ids[1],now);
   db.prepare("INSERT INTO account_work_flags VALUES (?,'same',?,'{}',0)").run(aid,now);
   db.prepare("INSERT INTO channel_notifications VALUES (?,?,?,?,?,'same-hash',0)").run(randomUUID(),aid,ids[1],now,'{}');
   db.prepare("INSERT INTO video_preview_requests VALUES (?,'same','2026-11-05',?,?)").run(aid,ids[1],now);
   db.prepare("INSERT INTO stats_covers VALUES (?,'same',?,10,?)").run(aid,suffix+'.jpg',now);
   db.prepare("INSERT INTO video_previews VALUES (NULL,?,'same',?,10,?,?)").run(aid,suffix+'.mp4',ids[1],now);
   db.prepare("INSERT INTO video_share_links VALUES (?,'same',?,?)").run(aid,'https://weixin.qq.com/sph/'+suffix,now+n);
   db.prepare('INSERT INTO account_habits VALUES (?,?,?,0,?)').run(aid,n===1?1:0,now,n===1?1:0);
   db.prepare("INSERT INTO account_finder_seen VALUES (?,'sph_shared',?,?)").run(aid,now-n,now+n);
   db.prepare('INSERT INTO qihao_auto_login_notices VALUES(?,?)').run(aid,now-DAY);
  }
  db.prepare('INSERT INTO qihao_auto_login_notices VALUES(?,?)').run(old,now);
  // Equal row counts and distinct-work counts fall back to the first rowid.
  const plan=planAccountMerge(db);assert.equal(plan.groups[0].keep.id,account);const r=applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now);
  assert.equal(r.skipped.account_stats,1);assert.equal(r.abandoned.length,2);
  assert.equal((db.prepare('SELECT plays FROM account_stats').get() as any).plays,1);
  assert.equal((db.prepare('SELECT filename FROM stats_covers').get() as any).filename,'keep.jpg');
  assert.equal((db.prepare('SELECT object_key FROM video_previews').get() as any).object_key,'keep.mp4');
  assert.match((db.prepare('SELECT share_url FROM video_share_links').get() as any).share_url,/old$/);
  assert.equal((db.prepare('SELECT comment_selection FROM account_habits').get() as any).comment_selection,1);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM account_reads').get() as any).n,2);
  assert.equal((db.prepare('SELECT last_published_at FROM accounts').get() as any).last_published_at,now);
  const seen=db.prepare('SELECT * FROM account_finder_seen').get() as any;assert.equal(seen.first_seen_at,now-2);assert.equal(seen.last_seen_at,now+2);
  assert.deepEqual(db.prepare('SELECT account_id,day FROM qihao_auto_login_notices ORDER BY day').all(),
    [{account_id:account,day:now-DAY},{account_id:account,day:now}]);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
 }finally{db.close();}
});

test('merge plan backfills every history row without changing publish result or creating publications',()=>{
 const {db,ids,account}=small();try{
  const video=randomUUID(),job=randomUUID(),pub=randomUUID();
  db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at) VALUES (?,'talk',?,'夹具','ready',?,?)").run(video,ids[0],now,now);
  db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,'fixture',0,?)").run(job,ids[0],job,now);
  db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_name,is_original,description,short_title,ai_label,result,updated_at) VALUES (?,?,?,?,?,?,'',0,'离线补认作品文案一二三四五六 #话题','','','scheduled',?)").run(randomUUID(),job,video,account,pub,now-DAY,now);
  for(const captured of [now-100,now])db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,captured_at,match_method) VALUES (?,?,'old-platform-id','离线补认作品文案一二三四五六 #话题',?,?,'unmatched')").run(randomUUID(),account,now-DAY,captured);
  const plan=planAccountMerge(db);assert.equal(plan.backfills.length,1);const result=applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now);assert.equal(result.backfilledRows,2);assert.equal((db.prepare("SELECT COUNT(*) n FROM account_stats WHERE video_id=? AND match_method='publication'").get(video) as any).n,2);assert.equal((db.prepare('SELECT result FROM publish_items').get() as any).result,'scheduled');assert.equal((db.prepare('SELECT COUNT(*) n FROM publications').get() as any).n,0);
 }finally{db.close();}
});
