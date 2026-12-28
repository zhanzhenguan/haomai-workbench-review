import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../../src/server/db';
import {registerLibrary} from '../../src/server/modules/library/library-routes';
import {readConfig} from '../../src/server/infra/config';
import {talentRanking} from '../../src/server/modules/video/video-service';
import {videoFixture,videoFixtureNow} from '../helpers/video-data-fixture.js';

test('配号清单按组隔离；新达人配号、换衣服、改成不配及时更新榜单',async()=>{
  const db=openDatabase(':memory:'),f=videoFixture(db,'unused-fixture-hash'),app=Fastify();
  app.setErrorHandler((e:any,_req,reply)=>reply.code(e.status||500).send({code:e.code,message:e.message}));
  registerLibrary(app,db,readConfig({SESSION_SECRET:randomUUID()+randomUUID()}),()=>videoFixtureNow,async req=>{
    const key=String(req.headers['x-fixture-role']||'leader');
    req.auth={user:db.prepare('SELECT * FROM users WHERE id=?').get(f.ids[key])} as any;
  });
  const call=(method:any,url:string,payload?:object,role='leader')=>app.inject({method,url:'/api/library/'+url,payload,headers:{'x-fixture-role':role}});
  try{
    const member=await call('GET','account-talents',undefined,'member');assert.equal(member.statusCode,403);
    const leader=(await call('GET','account-talents')).json().items,admin=(await call('GET','account-talents',undefined,'admin')).json().items;
    assert.ok(leader.length>0);assert.ok(leader.every((a:any)=>a.groupId==='g1'));
    assert.ok(admin.length>leader.length);assert.ok(admin.some((a:any)=>a.groupId==='g2'));
    const own=leader.find((a:any)=>a.id===f.accounts.member[0]);assert.equal(own.ownerName,'同事4');assert.ok(own.lastStatsAt);
    const t=(await call('POST','talents',{name:'新来的测试达人'})).json();
    const o=(await call('POST',`talents/${t.id}/outfits`,{name:'白衣服'})).json();
    const o2=(await call('POST',`talents/${t.id}/outfits`,{name:'蓝衣服'})).json();
    assert.equal((await call('PATCH',`talents/${t.id}`,{defaultOutfitId:o.id})).statusCode,200);
    const assign=(accountIds:string[],talentId:string|null,outfitId:string|null,role='leader')=>call('POST','account-talents',{accountIds,talentId,outfitId},role);
    assert.equal((await assign([own.id],t.id,o.id,'member')).statusCode,403);
    assert.equal((await assign([own.id,f.accounts.other[0]],t.id,o.id)).statusCode,403);
    assert.equal((db.prepare('SELECT talent_id FROM accounts WHERE id=?').get(own.id) as any).talent_id,null);
    assert.equal((await assign([own.id],t.id,o.id)).statusCode,200);
    assert.ok(talentRanking(db,0,videoFixtureNow).talents.some(a=>a.id===t.id&&a.accountCount===1));
    assert.equal((await assign([own.id],t.id,o2.id)).statusCode,200);
    assert.equal((db.prepare('SELECT outfit_id FROM accounts WHERE id=?').get(own.id) as any).outfit_id,o2.id);
    assert.equal((await assign([own.id],null,null)).statusCode,200);
    assert.ok(!talentRanking(db,0,videoFixtureNow).talents.some(a=>a.id===t.id));
    assert.equal((await assign([f.accounts.other[0]],t.id,o.id,'admin')).statusCode,200);
    assert.ok(talentRanking(db,0,videoFixtureNow).talents.some(a=>a.id===t.id));
    db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(videoFixtureNow,own.id);
    assert.ok(!(await call('GET','account-talents')).json().items.some((a:any)=>a.id===own.id));
    assert.equal((await assign([own.id],t.id,o.id)).statusCode,403);
    db.prepare('UPDATE accounts SET demo=1 WHERE id=?').run(f.accounts.member[1]);
    assert.ok(!(await call('GET','account-talents',undefined,'admin')).json().items.some((a:any)=>a.id===f.accounts.member[1]));
    assert.equal((await assign([f.accounts.member[1]],t.id,o.id,'admin')).statusCode,403);
    // The first read arrives after assignment: revision triggers must refresh
    // the board and the account's data timestamp without waiting for a TTL.
    const freshId=randomUUID(),freshTalent=(await call('POST','talents',{name:'首读后上榜达人'})).json();
    db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)').run(freshId,'新号',f.ids.member,'g1');
    assert.equal((await assign([freshId],freshTalent.id,null)).statusCode,200);
    const beforeRead=(await call('GET','account-talents')).json().items.find((a:any)=>a.id===freshId);assert.equal(beforeRead.lastStatsAt,null);
    talentRanking(db,0,videoFixtureNow); // Prime the shared cached result first.
    db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES(?,?,?,?,'ok',1,'manual')").run(randomUUID(),freshId,f.ids.member,videoFixtureNow);
    db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,yesterday_plays) VALUES(?,?,'first-read','测试片子',?,321,?,'unmatched',321)").run(randomUUID(),freshId,videoFixtureNow-2*86400000,videoFixtureNow);
    const afterRead=talentRanking(db,0,videoFixtureNow).talents.find(a=>a.id===freshTalent.id);assert.equal(afterRead?.accountCount,1);assert.equal(afterRead?.yesterdayPlays,321);
    assert.equal((await call('GET','account-talents')).json().items.find((a:any)=>a.id===freshId).lastStatsAt,videoFixtureNow);
  }finally{await app.close();db.close();}
});
