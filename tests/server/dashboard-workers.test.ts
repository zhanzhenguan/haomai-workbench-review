import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import {createSession,getUser} from '../../src/server/auth/auth';
import {readConfig} from '../../src/server/infra/config';
import {getDashboard} from '../../src/server/modules/dashboard/dashboard-service';
import {registerDashboard} from '../../src/server/modules/dashboard/dashboard-routes';
import {DashboardWorkers} from '../../src/server/modules/dashboard/dashboard-workers';
import {openDatabase} from '../../src/server/db';
import {getTeam} from '../../src/server/modules/staff/staff-team';
import {registerTeam} from '../../src/server/modules/staff/staff-team-routes';
import {videoFixture,videoFixtureNow as at} from '../helpers/video-data-fixture.js';

async function fixture(workerUrl?:URL){
  const dir=mkdtempSync(join(tmpdir(),'dashboard-workers-')),db=openDatabase(join(dir,'ledger.sqlite'));
  const {ids,videos}=videoFixture(db,'',at);
  const config=readConfig({DATA_DIR:dir,SESSION_SECRET:randomUUID()+randomUUID()});
  const pool=await DashboardWorkers.start(db,{
    stuckHours:config.stuckHours,idleDays:config.idleDays,minClientVersion:config.minClientVersion,readyHours:config.readyHours,
  },workerUrl);
  assert.ok(pool?.available);
  const app=Fastify();
  const auth=async(req:any)=>{
    const id=ids[String(req.headers['x-test-actor'])];
    req.auth={user:getUser(db,id),session:{id:createSession(db,config,id,'web',at).id}};
  };
  registerDashboard(app,db,config,()=>at,auth,pool);
  registerTeam(app,db,config,()=>at,auth,pool);
  const query=(path:string,actor:string)=>app.inject({url:'/api/'+path,headers:{'x-test-actor':actor}});
  const close=async()=>{await app.close();await pool.close();db.close();rmSync(dir,{recursive:true,force:true});};
  return {db,config,pool,ids,videos,query,close};
}

test('只读工作线程按管理员、组长和小组长的权限给出同一份结果，提交后立即可见',async()=>{
  const f=await fixture();
  try{
    const signal=new AbortController().signal;
    const get=async(role:string,kind:'dashboard'|'team')=>{
      const user=getUser(f.db,f.ids[role])!;
      const fromWorker=await f.pool.run({kind,actorId:user.id,at,period:'day'},signal);
      const direct=kind==='dashboard'?getDashboard(f.db,f.config,user,at,'day'):getTeam(f.db,f.config,user,at,'day');
      assert.equal(JSON.stringify(fromWorker?.data),JSON.stringify(direct));
      const response=await f.query(kind,role);
      assert.equal(response.statusCode,200);
      assert.equal(response.body,JSON.stringify(direct));
      return response;
    };
    await get('admin','dashboard');
    const leader=await get('leader','dashboard'),team=await get('lead','team');
    assert.ok(!leader.json().members.some((member:any)=>member.id===f.ids.other));
    assert.ok(!team.json().members.some((member:any)=>member.id===f.ids.outside));
    f.db.prepare("UPDATE videos SET status='making',updated_at=? WHERE id=?").run(at,f.videos.member[0]);
    const next=await get('lead','team');
    assert.equal(next.json().total.make,team.json().total.make+1);
    assert.equal(await f.pool.run({kind:'dashboard',actorId:f.ids.member,at,period:'day'},signal),undefined);
  }finally{await f.close();}
});

test('看板只补载发生变动的人员，其他组交片不影响本组',()=>{
  const db=openDatabase(':memory:');
  try{
    const {ids,videos}=videoFixture(db,'',at),leader=getUser(db,ids.leader)!;
    const config={stuckHours:24,idleDays:3,minClientVersion:'1.2.0'};
    const prepare=db.prepare.bind(db),reads:string[]=[];
    db.prepare=((sql:string)=>{
      const stmt=prepare(sql);
      if(sql.includes('FROM videos INDEXED BY videos_dashboard_owner')){
        const all=stmt.all.bind(stmt);
        stmt.all=((id:string)=>{reads.push(id);return all(id);}) as typeof stmt.all;
      }
      return stmt;
    }) as typeof db.prepare;
    const read=()=>getDashboard(db,config,leader,at,'day');
    const first=read();
    reads.length=0;
    db.prepare("UPDATE videos SET status='making' WHERE id=?").run(videos.other[0]);
    assert.deepEqual(read(),first);
    assert.deepEqual(reads,[]);
    db.prepare("UPDATE videos SET status='making' WHERE id=?").run(videos.member[0]);
    assert.equal(read().total.make,first.total.make+1);
    assert.deepEqual(reads,[ids.member]);
  }finally{db.close();}
});

test('工作线程算完时成员已移出小组，响应按最新权限重算',async()=>{
  const f=await fixture();
  try{
    const run=f.pool.run.bind(f.pool);
    f.pool.run=async(job,signal)=>{
      const value=await run(job,signal);
      assert.ok((value?.data as ReturnType<typeof getTeam>).members.some(member=>member.id===f.ids.member));
      f.db.prepare('UPDATE users SET team_lead_id=NULL WHERE id=?').run(f.ids.member);
      return value;
    };
    const response=await f.query('team','lead');
    assert.equal(response.statusCode,200);
    assert.ok(!response.json().members.some((member:any)=>member.id===f.ids.member));
  }finally{await f.close();}
});

test('工作线程在计算时退出，原请求用主线程得到完整响应',async()=>{
  const source=`import {parentPort} from 'node:worker_threads';
    parentPort.once('message',()=>process.exit(1));parentPort.postMessage({ready:true});`;
  const f=await fixture(new URL('data:text/javascript,'+encodeURIComponent(source)));
  try{
    const response=await f.query('team','lead');
    assert.equal(response.statusCode,200);
    assert.equal(response.body,JSON.stringify(getTeam(f.db,f.config,getUser(f.db,f.ids.lead)!,at,'day')));
  }finally{await f.close();}
});
