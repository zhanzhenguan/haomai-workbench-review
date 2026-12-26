// 11-09: /api/workspace answers 304 when nothing changed. The benchmark blocks (组长派的对标, background task) are
// added by a hook after the handler, so the 304 tag must count them too, or a new assignment never reaches open 好麦.
import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,DAY} from '../../src/server/auth/auth';

let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,dir:string,at:number;
const ids:Record<string,string>={},headers:Record<string,Record<string,string>>={};
beforeEach(async()=>{
  dir=mkdtempSync(join(tmpdir(),'workspace-etag-'));at=Date.parse('2026-11-09T12:00:00+08:00');db=openDatabase(':memory:');
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir,COOKIE_SECURE:'false',SETTINGS_KEY:randomBytes(32).toString('hex'),MODEL_PROVIDER:'auto'});
  for(const [i,[name,role]] of [['a','member'],['lead','leader']].entries()){
    const id=ids[name]=randomUUID();db.prepare('INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)').run(id,name,'1390000010'+i,role,'g1','unused-hash',at,at);
    const s=createSession(db,config,id,'token',at,'etag-'+name);db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run(at+365*DAY,id);
    headers[name]={authorization:'Bearer '+s.token,'x-device-id':'etag-'+name,'sec-haomai-native':'1','x-haomai-ai-bridge':'1'};
  }
  app=await buildApp({config,db,now:()=>at,staticFiles:false,relayFetch:async()=>{throw Error('server must not call network');}});
});
afterEach(async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});});
const request=(path:string,who:string,body?:unknown,extra:Record<string,string>={})=>app.inject({url:'/api'+path,method:body===undefined?'GET':'POST',headers:{...headers[who],...extra},...(body===undefined?{}:{payload:body as any})});

test('a benchmark assigned by the 组长 reaches the member poll instead of a 304',async()=>{
  const collected=await request('/benchmarks','a',{platform:'douyin',dedupKey:'douyin:etag-1',shareUrl:'https://www.douyin.com/video/1',title:'准备一杯',author:'分享者',category:'骨胶原',text:'今天给爸妈准备一杯骨胶原，早上一杯晚上一杯，冲开淡淡的没有腥味。',stats:{shares:'1.2万'}});
  assert.equal(collected.statusCode,200,collected.body);
  const first=await request('/workspace','a');assert.equal(first.statusCode,200,first.body);
  const tag=first.headers.etag as string;assert.equal(first.json().benchmark.assigned.length,0);
  at+=15000;
  // Nothing changed: still a 304, so the poll stays cheap.
  assert.equal((await request('/workspace','a',undefined,{'if-none-match':tag})).statusCode,304);
  const assigned=await request('/benchmarks/'+collected.json().item.id+'/assign','lead',{assigneeId:ids.a});assert.equal(assigned.statusCode,200,assigned.body);
  at+=15000;
  const next=await request('/workspace','a',undefined,{'if-none-match':tag});
  assert.equal(next.statusCode,200);
  assert.equal(next.json().benchmark.assigned.length,1);
  assert.notEqual(next.headers.etag,tag);
  at+=15000;
  assert.equal((await request('/workspace','a',undefined,{'if-none-match':next.headers.etag as string})).statusCode,304);
});

test('warm workspace 304 cannot bypass revoked, expired, disabled or first-password authentication',async()=>{
  const first=await request('/workspace','a'),extra={'if-none-match':String(first.headers.etag)};
  assert.equal((await request('/workspace','a',undefined,extra)).statusCode,304);
  db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=?').run(at,ids.a);
  assert.equal((await request('/workspace','a',undefined,extra)).statusCode,401);
  db.prepare('UPDATE sessions SET revoked_at=NULL WHERE user_id=?').run(ids.a);
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(ids.a);
  assert.equal((await request('/workspace','a',undefined,extra)).statusCode,401);
  db.prepare("UPDATE users SET status='active',must_change_password=1 WHERE id=?").run(ids.a);
  assert.equal((await request('/workspace','a',undefined,extra)).statusCode,403);
  db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(ids.a);
  db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run(at,ids.a);
  assert.equal((await request('/workspace','a',undefined,extra)).statusCode,401);
});
