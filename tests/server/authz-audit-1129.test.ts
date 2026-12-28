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
  const dir=mkdtempSync(join(tmpdir(),'authz-1129-')),db=openDatabase(':memory:');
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

test('夹具能起：未登录读工作台 401',async t=>{
  const {call}=await fixture(t);
  assert.equal((await call('GET','workspace',{})).statusCode,401);
});

async function readyVideo(db:any,userId:string,now:number,copy:string){
  const videoId=randomUUID(),author=getUser(db,userId)!;
  appendWorkspaceEvent(db,author,videoId,'submitted',{line:'talk',product:'测试产品',copy},now-10);
  appendWorkspaceEvent(db,author,videoId,'ready',{},now-9);
  return videoId;
}

test('发布中途另一行的号被停用，已发那行的结果照样交得回来',async t=>{
  const {db,call,add,device,account,now}=await fixture(t);
  const owner=add('发片人'),host=device(owner.id);
  const keep=account(owner.id,'还在用的号'),retire=account(owner.id,'要停用的号');
  const items=[];
  for(const accountId of [keep,retire])items.push({videoId:await readyVideo(db,owner.id,now,'测试片'+accountId.slice(0,4)),accountId,
    scheduledAt:null,productLink:null,productName:'',isOriginal:true,description:'测试片',shortTitle:''});
  const created=await call('POST','workspace/publish-jobs',host.headers,{requestId:randomUUID(),renameAfter:false,items});
  assert.equal(created.statusCode,200,created.body);
  const job=created.json(),first=job.items.find((i:any)=>i.account_id===keep);
  assert.equal((await call('POST',`workspace/publish-jobs/${job.id}/prepare`,host.headers,{itemId:first.id})).statusCode,200);
  db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(now,retire);
  const r=await call('POST',`workspace/publish-jobs/${job.id}/results`,host.headers,{results:[{itemId:first.id,eventId:randomUUID(),result:'published',externalId:'fixture-work-1',publishedAt:now}]});
  assert.equal(r.statusCode,200,r.body);
  assert.equal(db.prepare('SELECT result FROM publish_items WHERE id=?').pluck().get(first.id),'published');
  // 别人的单照样交不了
  const other=add('别人'),otherHost=device(other.id);
  assert.equal((await call('POST',`workspace/publish-jobs/${job.id}/results`,otherHost.headers,{results:[{itemId:first.id,eventId:randomUUID(),result:'failed'}]})).statusCode,404);
  // 取单（准备发）仍按号核：停用号那行还在等发，取单要拒
  assert.equal((await call('GET',`workspace/publish-jobs/${job.id}`,host.headers)).statusCode,403);
});

test('小组长看下属共用号的片子：封面能读，别人的号照样不能读',async t=>{
  const {db,call,add,account,web,now,dir}=await fixture(t);
  const lead=add('小组长'),member=add('下属'),owner=add('同组非下属'),stranger=add('同组另一人');
  db.prepare('UPDATE users SET team_lead=1 WHERE id=?').run(lead.id);
  db.prepare('UPDATE users SET team_lead_id=? WHERE id=?').run(lead.id,member.id);
  const shared=account(owner.id,'下属共用的号'),other=account(stranger.id,'别人的号');
  db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(shared,member.id,now);
  mkdirSync(join(dir,'media'),{recursive:true});
  const cover=(accountId:string)=>{const filename=randomUUID()+'.jpg';writeFileSync(join(dir,'media',filename),Buffer.from([0xff,0xd8,0xff,0xd9]));
    db.prepare('INSERT INTO stats_covers VALUES(?,?,?,?,?)').run(accountId,'work-'+accountId.slice(0,6),filename,4,now);return 'work-'+accountId.slice(0,6);};
  const sharedWork=cover(shared),otherWork=cover(other),headers=web(lead.id).headers;
  const r=await call('GET',`stats-covers/${shared}?externalId=${sharedWork}`,headers);
  assert.equal(r.statusCode,200,r.body);
  assert.equal((await call('GET',`stats-covers/${other}?externalId=${otherWork}`,headers)).statusCode,403);
  db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(shared,member.id);
  assert.equal((await call('GET',`stats-covers/${shared}?externalId=${sharedWork}`,headers)).statusCode,403,'下属不再共用后就读不了');
});
