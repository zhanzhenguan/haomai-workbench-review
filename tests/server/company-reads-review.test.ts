import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {openDatabase} from '../../src/server/db';
import {getUser,DAY} from '../../src/server/auth/auth';
import {getVideoData,talentRanking} from '../../src/server/modules/video/video-service';
import {registerVideoData} from '../../src/server/modules/video/video-data-routes';
import {videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';
import {maintainVideoData} from '../../src/server/maintenance';
import {planAccountMerge,applyAccountMerge,planJson,decisionSha256,sha256} from '../../src/server/modules/account/account-merge';
import {newVideoPreviewKey} from '../../src/server/modules/video/video-preview-storage';
import {adDate} from '../../src/server/modules/ads/ads-ad-data';

function fixture(file=':memory:'){
 const db=openDatabase(file),f=videoFixture(db,'',now),tid=randomUUID();
 db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(tid,'独立复核达人',now,now);
 for(const aid of [f.accounts.member[0],f.accounts.other[0]])db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(tid,aid);
 const views=()=>{
  const actor=(key:string)=>getUser(db,f.ids[key])!;
  return {rank:talentRanking(db,0,now),demoRank:talentRanking(db,1,now),
   all:getVideoData(db,actor('admin'),now,{scope:'all'}),
   group:getVideoData(db,actor('leader'),now,{scope:'group'}),
   team:getVideoData(db,actor('lead'),now,{scope:'team'}),
   talent:getVideoData(db,actor('member'),now,{talentId:tid})};
 };
 // A transaction bypasses both derived caches; compare whole public results,
 // rather than treating revision increments as proof of correct page values.
 const fresh=()=>db.transaction(views)();
 return {db,f,tid,views,fresh};
}

for(const [label,mutate] of [
 ['人员改名',({db,f}:ReturnType<typeof fixture>)=>db.prepare("UPDATE users SET name='换名字' WHERE id=?").run(f.ids.member)],
 ['人员调组',({db,f}:ReturnType<typeof fixture>)=>db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(f.ids.member)],
 ['人员停用',({db,f}:ReturnType<typeof fixture>)=>db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(f.ids.member)],
 ['人员角色变化',({db,f}:ReturnType<typeof fixture>)=>db.prepare("UPDATE users SET role='leader' WHERE id=?").run(f.ids.member)],
 ['人员演示标记变化',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE users SET demo=1 WHERE id=?').run(f.ids.other)],
 ['账号登记人变化',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(f.ids.other,f.accounts.member[0])],
 ['账号调组',({db,f}:ReturnType<typeof fixture>)=>db.prepare("UPDATE accounts SET group_id='g2' WHERE id=?").run(f.accounts.member[0])],
 ['账号停用',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(now,f.accounts.member[0])],
 ['账号演示标记变化',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE accounts SET demo=1 WHERE id=?').run(f.accounts.other[0])],
 ['读数统计列变化',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE account_stats SET likes=91,comments=73,shares=333,extra_json=? WHERE account_id=?').run('{"favorites":29,"fullPlayRate":0.9}',f.accounts.member[0])],
 ['读数移动时间',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE account_stats SET captured_at=captured_at+1 WHERE account_id=?').run(f.accounts.member[0])],
 ['读数日志粉丝变化',({db,f}:ReturnType<typeof fixture>)=>db.prepare('UPDATE account_reads SET fans=9876 WHERE account_id=?').run(f.accounts.member[0])],
] as const)test('独立缓存对照：'+label+'后，下一次各范围均与不走缓存结果一致',()=>{
 const x=fixture();try{x.views();mutate(x);assert.deepEqual(x.views(),x.fresh());}finally{x.db.close();}
});

test('独立缓存对照：改写返回的多层对象不能污染同范围下一个身份',()=>{
 const x=fixture();try{
  const original=x.views(),data=getVideoData(x.db,getUser(x.db,x.f.ids.admin)!,now,{talentId:x.tid});
  data.films[0].extra.product.title='污染';data.films[0].history[0].plays=-1;data.accounts[0].userIds.push('污染');data.people[0].week.plays=-1;
  const rank=talentRanking(x.db,0,now);rank.talents[0].best!.coverUrl='污染';rank.talents[0].week.plays=-1;
  assert.deepEqual(x.views(),original);
 }finally{x.db.close();}
});

test('独立缓存对照：批量重导与外键级联删除下一次立即刷新',()=>{
 const x=fixture();try{
  x.views();const aid=x.f.accounts.member[0],rows=x.db.prepare('SELECT * FROM account_stats WHERE account_id=?').all(aid) as Record<string,any>[];
  x.db.transaction(()=>{
   x.db.prepare('DELETE FROM account_stats WHERE account_id=?').run(aid);
   for(const row of rows){const next={...row,plays:row.plays+100,yesterday_plays:17},keys=Object.keys(next);x.db.prepare(`INSERT INTO account_stats(${keys}) VALUES(${keys.map(()=>'?')})`).run(...Object.values(next));}
  })();assert.deepEqual(x.views(),x.fresh());
  x.db.prepare('DELETE FROM accounts WHERE id=?').run(aid);assert.deepEqual(x.views(),x.fresh());
 }finally{x.db.close();}
});

test('独立缓存对照：真实维护清理和并号事务都刷新结果',()=>{
 const dir=mkdtempSync(join(tmpdir(),'company-review-maintenance-')),x=fixture();try{
  const aid=x.f.accounts.member[0],film=x.views().talent.films.find(f=>f.accountId===aid)!;
  x.db.prepare('UPDATE videos SET cover_path=NULL WHERE id=?').run(film.videoId);
  x.db.prepare('INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES(?,?,?,1,?)').run(aid,film.externalId,randomUUID()+'.jpg',now-91*DAY);
  assert.ok(x.views().talent.films.find(f=>f.id===film.id)!.coverUrl);
  maintainVideoData(x.db,dir,now);assert.equal(x.views().talent.films.find(f=>f.id===film.id)!.coverUrl,null);assert.deepEqual(x.views(),x.fresh());
  const second=x.f.accounts.lead[1];x.db.prepare('UPDATE accounts SET name=(SELECT name FROM accounts WHERE id=?) WHERE id=?').run(aid,second);
  x.views();const plan=planAccountMerge(x.db);assert.equal(plan.groups.length,1);
  applyAccountMerge(x.db,plan,sha256(planJson(plan)),decisionSha256(plan),now);
  assert.deepEqual(x.views(),x.fresh());assert.equal(x.db.prepare('SELECT COUNT(*) n FROM account_merges').pluck().get(),1);
 }finally{x.db.close();rmSync(dir,{recursive:true,force:true});}
});

test('独立缓存对照：外部连接批量写入、回滚、重新打开均无旧结果',()=>{
 const dir=mkdtempSync(join(tmpdir(),'company-review-external-')),file=join(dir,'db.sqlite'),x=fixture(file),other=openDatabase(file);
 try{
  const original=x.views();assert.throws(()=>other.transaction(()=>{other.prepare('UPDATE account_stats SET plays=777777').run();throw Error('rollback');})());assert.deepEqual(x.views(),original);
  other.transaction(()=>{other.prepare('UPDATE account_stats SET plays=plays+17').run();other.prepare("UPDATE accounts SET name='外部改名' WHERE id=?").run(x.f.accounts.member[0]);})();
  assert.deepEqual(x.views(),x.fresh());
  const expected=talentRanking(x.db,0,now);other.close();x.db.close();
  const reopened=openDatabase(file);try{assert.deepEqual(talentRanking(reopened,0,now),expected);}finally{reopened.close();}
 }finally{if(other.open)other.close();if(x.db.open)x.db.close();rmSync(dir,{recursive:true,force:true});}
});

test('独立缓存对照：跨月跨年、未来读数和窗口退出逐时刻与冷计算一致',()=>{
 const x=fixture();try{
  const at=Date.parse('2026-12-31T23:59:59.999+08:00'),aid=x.f.accounts.member[0];
  x.db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=?').run(at-30*DAY,aid);
  const sample=x.db.prepare('SELECT * FROM account_stats WHERE account_id=? LIMIT 1').get(aid) as Record<string,any>;
  const future={...sample,id:randomUUID(),captured_at:at+1,plays:4567,published_at:at+1},keys=Object.keys(future);x.db.prepare(`INSERT INTO account_stats(${keys}) VALUES(${keys.map(()=>'?')})`).run(...Object.values(future));
  for(const tick of [at,at+.25,at+1,at+2,at+DAY,at]){
   const read=()=>({rank:talentRanking(x.db,0,tick),data:getVideoData(x.db,getUser(x.db,x.f.ids.admin)!,tick,{scope:'all'})});
   assert.deepEqual(read(),x.db.transaction(read)(),String(tick));
  }
 }finally{x.db.close();}
});

test('HTTP权限复核：共享计算后仍按当前身份处理封面、仿写、投流、预览和分享；新预览不需清汇总',async()=>{
 const x=fixture(),app=Fastify(),enabled=new Set<string>();let signed=0;
 registerVideoData(app,x.db,()=>now,async req=>{req.auth={user:getUser(x.db,String(req.headers['x-review-actor']))!} as any;},actor=>enabled.has(actor.id),key=>key?'review-image-'+(++signed):null);
 const read=async(who:string,talent=true)=>{
  const r=await app.inject({url:'/api/video-data?'+(talent?'talent='+x.tid:'scope=all'),headers:{'x-review-actor':x.f.ids[who]}});assert.equal(r.statusCode,200);return r.json();
 };
 try{
  const aid=x.f.accounts.other[0],vid=x.f.videos.other[0],ext='export/'+'b'.repeat(50),oid=randomUUID();
  x.db.prepare('UPDATE account_stats SET external_id=? WHERE account_id=? AND video_id=?').run(ext,aid,vid);
  x.db.prepare('UPDATE videos SET cover_path=? WHERE id=?').run('/api/media/'+randomUUID(),vid);
  x.db.prepare('INSERT INTO library_outfits(id,talent_id,name,thumb_key,created_at) VALUES(?,?,?, ?,?)').run(oid,x.tid,'衣服','review-thumb',now);
  x.db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(oid,x.tid);
  x.db.prepare('INSERT INTO ad_video_days(source,export_key,day,export_id,nickname,finder_username,product_id,product_name,published_at,plan_num,quota_fen,cost_fen,amount_fen,orders,net_amount_fen,net_orders,read_at) VALUES(?,?,?,?,?,?,?,?,?,1,100,100,200,1,200,1,?)').run('haitun:review','b'.repeat(26),adDate(now-DAY),ext,'测试号','review','p','产品',now-DAY,now);
  const film=(d:any)=>d.films.find((f:any)=>f.videoId===vid);
  const admin=await read('admin');assert.ok(film(admin).ad);const image=admin.talent.avatarUrl;
  const member=await read('member');assert.ok(film(member).coverUrl);assert.ok(film(member).canRewrite);assert.ok(!('ad' in film(member)));assert.ok(!('previewAvailable' in film(member)));assert.notEqual(member.talent.avatarUrl,image);
  assert.ok(!('ad' in film(await read('leader'))));assert.ok(film(await read('otherLeader')).ad);
  // These tables are deliberately outside the shared calculation's trigger set.
  enabled.add(x.f.ids.member);x.db.prepare('INSERT INTO video_previews(video_id,object_key,bytes,created_at) VALUES(?,?,16,?)').run(vid,newVideoPreviewKey('g2',now),now);
  x.db.prepare('INSERT INTO video_share_links(account_id,external_id,share_url,fetched_at) VALUES(?,?,?,?)').run(aid,ext,'https://weixin.qq.com/sph/review',now);
  const live=film(await read('member'));assert.equal(live.previewAvailable,true);assert.equal(live.shareUrl,'https://weixin.qq.com/sph/review');
  x.db.prepare('UPDATE ad_video_days SET cost_fen=900').run();assert.equal(film(await read('admin')).ad.cost,9);assert.ok(!('ad' in film(await read('member'))));
  x.db.prepare('UPDATE accounts SET talent_id=NULL WHERE id=?').run(aid);assert.ok(!(await read('member')).films.some((f:any)=>f.accountId===aid));
  // Return DTO mutation has no route back into the shared objects.
  film(admin).extra.favorites=-100;assert.notEqual((await read('admin',false)).films.find((f:any)=>f.videoId===vid)?.extra.favorites,-100);
 }finally{await app.close();x.db.close();}
});
