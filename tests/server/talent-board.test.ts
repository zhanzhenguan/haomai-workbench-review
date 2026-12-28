import {adTables} from '../../src/server/modules/ads/ads-ad-tables';
import {permissionFlags} from '../../src/server/auth/permission-flags';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../../src/server/app';
import {openDatabase} from '../../src/server/db';
import {readConfig} from '../../src/server/infra/config';
import {createSession,COOKIE,DAY,getUser} from '../../src/server/auth/auth';
import {assertVideoAccountRead,canReadVideoAccount,videoDataRewriteSource,calculateVideoData,getVideoData,talentRanking} from '../../src/server/modules/video/video-service';
import {isTalentBoardFilm,isTalentBoardVideo} from '../../src/server/auth/talent-board-access';
import {videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';
import {fakeVideoCos} from '../helpers/video-preview-fake-cos.js';
import {newVideoPreviewKey} from '../../src/server/modules/video/video-preview-storage';
import {adDate} from '../../src/server/modules/ads/ads-ad-data';
import sharp from 'sharp';
import {makeOutfitAvatar} from '../../src/server/modules/media/media-outfit-avatar';
import {backfillOutfitAvatars} from '../../src/server/modules/media/media-outfit-avatar-backfill';

async function panels(width:number,height:number,ends:number[]){
 const data=Buffer.alloc(width*height*3,255);let start=0;
 for(const [i,end] of ends.entries()){
  for(let y=0;y<height;y++)for(let x=start;x<end;x++){
   const p=(y*width+x)*3;data[p]=i===0?190:20;data[p+1]=i===0?35:120;data[p+2]=i===0?45:210;
  }
  start=end+5;
 }
 return sharp(data,{raw:{width,height,channels:3}}).jpeg({quality:95}).toBuffer();
}
for(const [label,width,height,ends] of [
 ['四格',240,170,[80,130,180,240]],['两格',240,240,[117,240]],['单张',240,427,[240]],
] as const)test('头像裁切：'+label+'，裁区在第一格内，输出方形 JPEG',async()=>{
 const source=await panels(width,height,[...ends]),result=await makeOutfitAvatar(source);
 assert.ok(result.region.left>=0);assert.equal(result.region.top,0);
 assert.ok(result.region.left+result.region.width<=ends[0],JSON.stringify(result.region));
 assert.equal(result.region.width,result.region.height);
 const meta=await sharp(result.jpeg).metadata();assert.equal(meta.width,240);assert.equal(meta.height,240);assert.equal(meta.format,'jpeg');
 const {channels}=await sharp(result.jpeg).stats();assert.ok(channels[0].mean>160);assert.ok(channels[2].mean<80,'不能混入后面的蓝色全身格');
});
test('头像裁切：不把单张的白色外边距当格，透明图和 EXIF 转正后仍取上部',async()=>{
 const source=await sharp({create:{width:240,height:427,channels:4,background:'#0000'}})
  .composite([{input:await sharp({create:{width:160,height:380,channels:3,background:'#b23'}}).png().toBuffer(),left:40,top:20}]).png().toBuffer();
 const result=await makeOutfitAvatar(source);assert.equal(result.panel.width,240);assert.equal(result.region.width,240);
 const rotated=await sharp(await panels(240,427,[240])).withMetadata({orientation:6}).toBuffer();
 const r=await makeOutfitAvatar(rotated);assert.equal(r.panel.width,427);assert.equal(r.panel.height,240);
});

test('头像补生成：只补缺失，可重跑；原图失败回退缩略图，换图竞态不覆盖',async()=>{
 const db=openDatabase(':memory:'),cos=await fakeVideoCos();
 const storage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fixture',secretKey:'fixture',cdnKey:'fixture'};
 const talent=randomUUID(),outfit=randomUUID(),thumbOnly=randomUUID(),bad=randomUUID();
 try{
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talent,'补图夹具',now,now);
  for(const [oid,image,thumb] of [[outfit,'original','thumb'],[thumbOnly,'missing','thumb'],[bad,'broken',null]])
   db.prepare('INSERT INTO library_outfits(id,talent_id,name,image_key,thumb_key,created_at) VALUES(?,?,?,?,?,?)').run(oid,talent,oid,image,thumb,now);
  cos.objects.set('/original',{type:'image/jpeg',data:await panels(240,170,[80,130,180,240])});
  cos.objects.set('/thumb',{type:'image/jpeg',data:await panels(240,240,[117,240])});
  let r=await backfillOutfitAvatars(db,storage);assert.deepEqual(r,{scanned:3,generated:2,changed:0,failed:1});
  const key=db.prepare('SELECT avatar_key FROM library_outfits WHERE id=?').pluck().get(outfit) as string;
  assert.match(key,/-avatar-240\.jpg$/);const object=cos.objects.get('/'+key)!;
  assert.equal(object.cacheControl,'private, max-age=3600, immutable');assert.equal((await sharp(object.data).metadata()).width,240);
  r=await backfillOutfitAvatars(db,storage);assert.deepEqual(r,{scanned:1,generated:0,changed:0,failed:1});
  assert.equal(db.prepare('SELECT avatar_key FROM library_outfits WHERE id=?').pluck().get(outfit),key);
  // Replace the image after a missing-avatar row is read, before its generated image is saved.
  db.prepare('UPDATE library_outfits SET avatar_key=NULL WHERE id=?').run(outfit);
  const originalFetch=globalThis.fetch;let changed=false;
  globalThis.fetch=async(input,init)=>{const res=await originalFetch(input,init);if(init?.method==='PUT'&&!changed){changed=true;db.prepare("UPDATE library_outfits SET image_key='replacement',avatar_key='replacement-avatar' WHERE id=?").run(outfit);}return res;};
  try{await backfillOutfitAvatars(db,storage);}finally{globalThis.fetch=originalFetch;}
  assert.equal(db.prepare('SELECT avatar_key FROM library_outfits WHERE id=?').pluck().get(outfit),'replacement-avatar');
 }finally{await cos.close();db.close();}
});

test('榜单和达人详情接口优先新头像、带已裁标志；没有新头像回退 thumb',async()=>{
 const db=openDatabase(':memory:'),f=videoFixture(db,'',now),cos=await fakeVideoCos();
 const dir=mkdtempSync(join(tmpdir(),'talent-avatar-')),config=readConfig({DATA_DIR:dir,COOKIE_SECURE:'false',SESSION_SECRET:randomUUID()+randomUUID()});
 config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fixture',secretKey:'fixture',cdnKey:'fixture',playVia:'cos'};
 const app=await buildApp({db,config,now:()=>now,staticFiles:false});
 const session=createSession(db,config,f.ids.member,'web',now),headers={cookie:COOKIE+'='+session.token};
 const tid=randomUUID(),oid=randomUUID();
 try{
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(tid,'头像优先夹具',now,now);
  db.prepare('INSERT INTO library_outfits(id,talent_id,name,thumb_key,avatar_key,created_at) VALUES(?,?,?,?,?,?)').run(oid,tid,'默认','legacy-thumb','new-avatar',now);
  db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(oid,tid);db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(tid,f.accounts.member[0]);
  for(const cropped of [true,false]){
   if(!cropped)db.prepare('UPDATE library_outfits SET avatar_key=NULL WHERE id=?').run(oid);
   const ranks=await app.inject({url:'/api/video-data/talents',headers}),detail=await app.inject({url:'/api/video-data?talent='+tid,headers});
   assert.equal(ranks.statusCode,200);assert.equal(detail.statusCode,200);
   for(const talent of [ranks.json().talents.find((t:any)=>t.id===tid),detail.json().talent]){
    assert.equal(new URL(talent.avatarUrl).pathname,cropped?'/new-avatar':'/legacy-thumb');assert.equal(talent.avatarCropped,cropped);
   }
  }
 }finally{await app.close();await cos.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

test('真实SQLite夹具复现：登记人不在users范围，榜上best被达人路径的更新别名替换；统一按绑定选片',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),actor=getUser(db,f.ids.member)!,talent=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talent,'多号达人',now,now);
  const [a,b]=f.accounts.member,external='member-0-work-0';
  db.prepare('UPDATE accounts SET talent_id=? WHERE id IN (?,?)').run(talent,a,b);
  // A historical registration whose owner's demo changed is outside the old
  // user-membership query. It still belongs to the same real binding roster.
  db.prepare('UPDATE accounts SET user_id=?,retired_at=? WHERE id=?').run(f.ids.other,now-1,b);
  db.prepare('UPDATE users SET demo=1 WHERE id=?').run(f.ids.other);
  db.prepare('UPDATE account_stats SET external_id=? WHERE account_id=?').run(external,b);
  db.prepare('UPDATE account_stats SET captured_at=captured_at+1,yesterday_plays=9000 WHERE account_id=?').run(b);
  const users=db.prepare('SELECT * FROM users WHERE demo=0').all() as typeof actor[];
  const old=calculateVideoData(db,users,now,true,undefined,undefined,true);
  const oldBest=old.films.find(v=>v.accountId===a&&v.externalId===external)!;
  const detail=getVideoData(db,actor,now,{talentId:talent});
  assert.ok(oldBest);assert.equal(detail.films.some(v=>v.id===oldBest.id),false,'修前榜单编号确实不在达人路径里');
  const rank=talentRanking(db,0,now).talents.find(t=>t.id===talent)!;
  assert.ok(detail.films.some(v=>v.id===rank.best?.filmId));assert.equal(rank.best?.accountId,b);
  const evidence=process.env.HAOMAI_TASK_ARTIFACTS||tmpdir();mkdirSync(evidence,{recursive:true});
  writeFileSync(join(evidence,'talent-best-reproduction.json'),JSON.stringify({database:'isolated SQLite :memory:, production schema',synthetic:true,oldBest:oldBest.id,oldBestInDrillDown:detail.films.some(v=>v.id===oldBest.id),newBest:rank.best?.filmId,newBestInDrillDown:detail.films.some(v=>v.id===rank.best?.filmId),retiredAccount:b,ownerOutsideUsers:true},null,2));
  assert.equal(detail.accounts.some(v=>v.id===b),false,'停用号不进当前账号列表，但历史片子保留');
  db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(b,actor.id,now);
  assert.equal(talentRanking(db,0,now).talents.find(t=>t.id===talent)!.best?.filmId,rank.best?.filmId,'共用关系不改变best');
 }finally{db.close();}
});

test('跨达人同一作品、共用多号、未来快照和30天边界：每个best都在自己的films里',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),actor=getUser(db,f.ids.member)!;
  for(const [i,ids] of [f.accounts.member,f.accounts.lead,f.accounts.other].entries()){
   const talent=randomUUID();db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(talent,'达人'+i,now,now);
   for(const id of ids)db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(talent,id);
   const aid=ids[0];db.prepare("UPDATE account_stats SET external_id='shared-external' WHERE account_id=? AND external_id LIKE '%work-0'").run(aid);
   db.prepare('INSERT INTO account_users VALUES(?,?,?)').run(aid,actor.id,now);
   if(i===1)db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(now,aid);
   db.prepare("UPDATE account_stats SET published_at=? WHERE account_id=? AND external_id='shared-external'").run(now-30*DAY,aid);
   const sample=db.prepare("SELECT * FROM account_stats WHERE account_id=? AND external_id='shared-external' ORDER BY captured_at DESC LIMIT 1").get(aid) as Record<string,any>;
   const future:Record<string,any>={...sample,id:randomUUID(),captured_at:now+1000,video_id:null,yesterday_plays:999999};
   const cols=Object.keys(future);db.prepare(`INSERT INTO account_stats(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`).run(...cols.map(k=>future[k]));
  }
  for(const r of talentRanking(db,0,now).talents){
   assert.ok(r.best?.filmId);const detail=getVideoData(db,actor,now,{talentId:r.id});
   assert.ok(detail.films.some(f=>f.id===r.best!.filmId),r.name);
   assert.ok(detail.films.some(f=>f.externalId==='shared-external'&&f.publishedAt===now-30*DAY));
   assert.ok(detail.films.every(f=>f.capturedAt<=now));
  }
 }finally{db.close();}
});

test('达人榜：数据库判定跨组看片/两种封面/分享/仿写，未绑定/过期/删除/跨demo仍403，投流与原权限不变',async()=>{
  const db=openDatabase(':memory:'),f=videoFixture(db,'',now),dir=mkdtempSync(join(tmpdir(),'talent-board-'));
  const cos=await fakeVideoCos();
  const config=readConfig({DATA_DIR:dir,COOKIE_SECURE:'false',SESSION_SECRET:randomUUID()+randomUUID()});
  config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fixture',secretKey:'fixture',cdnKey:'fixture'};
  const app=await buildApp({db,config,now:()=>now,staticFiles:false});
  const headers=Object.fromEntries(['member','leader','otherLeader','admin'].map(k=>{const session=createSession(db,config,f.ids[k],'web',now);return [k,{cookie:COOKIE+'='+session.token,'x-haomai-csrf':session.csrfToken,'x-haomai-request':'web'}];}));
  const talent=randomUUID(),aid=f.accounts.other[0],vid=f.videos.other[0],ext='export/'+'a'.repeat(50),cover=randomUUID(),stats=randomUUID()+'.jpg';
  const actor=getUser(db,f.ids.member)!;
  const post=(who:string='member')=>app.inject({method:'POST',url:'/api/video-data/preview',headers:headers[who],payload:{accountId:aid,externalId:ext}});
  const get=(url:string,who='member')=>app.inject({url,headers:headers[who]});
  const bound=()=>db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(talent,aid);
  try{
    db.prepare("INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,'权限夹具达人',?,?)").run(talent,now,now);bound();
    db.prepare('UPDATE account_stats SET external_id=? WHERE account_id=? AND video_id=?').run(ext,aid,vid);
    db.prepare('UPDATE account_stats SET shares=0 WHERE video_id=?').run(vid);
    db.prepare(`INSERT INTO ${adTables.days}(source,export_key,day,export_id,nickname,finder_username,product_id,product_name,published_at,plan_num,quota_fen,cost_fen,amount_fen,orders,net_amount_fen,net_orders,read_at) VALUES(?,?,?,?,?,?,?,?,?,1,100000,34500,50000,10,50000,10,?)`)
      .run('haitun:talent-fixture','a'.repeat(26),adDate(now- DAY),ext,'B组号','B-finder','p','B产品',now-2*DAY,now);
    mkdirSync(join(dir,'media'),{recursive:true});writeFileSync(join(dir,'media',stats),Buffer.from('fixture-image'));
    db.prepare("INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES(?,?,?,13,?)").run(aid,ext,stats,now);
    db.prepare('INSERT INTO video_previews(video_id,object_key,bytes,uploaded_by,created_at) VALUES(?,?,16,?,?)').run(vid,newVideoPreviewKey('g2',now),f.ids.other,now);
    db.prepare("INSERT INTO video_share_links(account_id,external_id,share_url,fetched_at) VALUES(?,?,'https://weixin.qq.com/sph/fixture',?)").run(aid,ext,now);
    const statsCover='/api/stats-covers/'+aid+'?externalId='+ext;
    const blocked=async(mediaStatus=403)=>{
      assert.equal((await post()).statusCode,403);assert.equal((await get(statsCover)).statusCode,403);
      assert.equal((await get('/api/media/'+cover)).statusCode,mediaStatus);
      assert.equal(videoDataRewriteSource(db,actor,now,vid),undefined);
      assert.throws(()=>assertVideoAccountRead(db,actor,aid));
    };
    assert.equal(isTalentBoardFilm(db,actor,now,aid,ext),true);
    assert.equal(isTalentBoardVideo(db,actor,now,vid),true);
    assert.throws(()=>assertVideoAccountRead(db,actor,aid),'board grant must not broaden account access');
    assert.equal(canReadVideoAccount(actor,getUser(db,f.ids.other)),false);
    let reply=await post();assert.equal(reply.statusCode,200);assert.equal(reply.json().state,'ready');assert.equal(reply.json().shareUrl,'https://weixin.qq.com/sph/fixture');
    assert.equal((await get(statsCover)).statusCode,200);
    db.prepare('UPDATE videos SET cover_path=NULL WHERE id=?').run(vid);
    const statsFilm=(await get('/api/video-data?talent='+talent)).json().films.find((v:any)=>v.videoId===vid);
    assert.equal(new URL(statsFilm.coverUrl,'http://fixture').pathname,'/api/stats-covers/'+aid);
    assert.equal(new URL(statsFilm.coverUrl,'http://fixture').searchParams.get('externalId'),ext);
    assert.ok(videoDataRewriteSource(db,actor,now,vid)?.text);
    // Actual media-cover route, not just the advertising flag. Original video is still locked.
    db.prepare('INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES(?,?,?,?,13,?)').run(cover,vid,'cover',stats,now);
    db.prepare('UPDATE videos SET cover_path=? WHERE id=?').run('/api/media/'+cover,vid);
    assert.equal((await get('/api/media/'+cover)).statusCode,200);
    const raw=randomUUID();db.prepare('INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES(?,?,?,?,13,?)').run(raw,vid,'preview',randomUUID()+'.mp4',now);
    assert.equal((await get('/api/media/'+raw)).statusCode,403);
    const data=(await get('/api/video-data?talent='+talent)).json();const film=data.films.find((v:any)=>v.videoId===vid);
    assert.equal(film.previewAvailable,true);assert.equal(film.canRewrite,true);assert.equal(film.coverUrl,'/api/media/'+cover);assert.equal(film.shareUrl,'https://weixin.qq.com/sph/fixture');
    assert.ok(data.films.every((v:any)=>!v.ad&&!v.adToday));assert.equal((await get('/api/ad/overview')).statusCode,403);
    // Execute the same source endpoint that “仿写这条” opens.
    reply=await app.inject({method:'POST',url:'/api/workspace/chats/open',headers:headers.member,payload:{videoId:vid,videoData:true}});
    assert.equal(reply.statusCode,200,reply.body);
    const rank=(await get('/api/video-data/talents')).json().talents.find((t:any)=>t.id===talent);
    assert.equal(rank.best.filmId,film.id);assert.equal(rank.best.accountId,aid);
    db.prepare('UPDATE account_stats SET plays=plays+1 WHERE rowid=(SELECT rowid FROM account_stats WHERE account_id=? AND external_id=? ORDER BY captured_at DESC LIMIT 1)').run(aid,ext);
    const freshRank=(await get('/api/video-data/talents')).json().talents.find((t:any)=>t.id===talent);
    assert.equal(freshRank.total30,rank.total30+1,'同一分钟的新读数立即进入榜单');
    const externalReply=await app.inject({method:'POST',url:'/api/video-data/preview',headers:headers.member,payload:{accountId:aid,externalId:'other-0-work-2'}});
    assert.equal(externalReply.statusCode,200);assert.equal(externalReply.json().state,'missing');assert.ok(externalReply.json().message);
    const externalFilm=(await get('/api/video-data?talent='+talent)).json().films.find((v:any)=>v.externalId==='other-0-work-2');
    assert.equal(externalFilm.canRewrite,false);assert.equal(externalFilm.previewAvailable,false);assert.equal(externalFilm.shareUrl,null);
    for(const who of ['otherLeader','admin']){assert.equal((await post(who)).statusCode,200);assert.doesNotThrow(()=>assertVideoAccountRead(db,getUser(db,f.ids[who])!,aid));}
    const adminFilm=(await get('/api/video-data?talent='+talent,'admin')).json().films.find((v:any)=>v.videoId===vid);
    assert.equal(adminFilm.ad.cost,345,'admin still receives the real paid metrics');
    const ownLeaderFilm=(await get('/api/video-data?talent='+talent,'otherLeader')).json().films.find((v:any)=>v.videoId===vid);
    assert.equal(ownLeaderFilm.ad.cost,345,'own group leader result unchanged');
    const foreignLeaderFilm=(await get('/api/video-data?talent='+talent,'leader')).json().films.find((v:any)=>v.videoId===vid);
    assert.equal(foreignLeaderFilm.ad,undefined);assert.equal(foreignLeaderFilm.adToday,undefined);
    assert.throws(()=>assertVideoAccountRead(db,getUser(db,f.ids.leader)!,aid));
    db.prepare('UPDATE accounts SET talent_id=NULL WHERE id=?').run(aid);await blocked();bound();
    db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=? AND external_id=?').run(now-30*DAY-1,aid,ext);await blocked();
    db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=? AND external_id=?').run(now-30*DAY,aid,ext);assert.equal(isTalentBoardFilm(db,actor,now,aid,ext),true);
    db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=? AND external_id=?').run(now+1,aid,ext);await blocked();
    db.prepare('UPDATE account_stats SET published_at=? WHERE account_id=? AND external_id=?').run(now-2*DAY,aid,ext);
    db.prepare('UPDATE library_talents SET deleted_at=? WHERE id=?').run(now,talent);await blocked();
    assert.ok(!(await get('/api/video-data/talents')).json().talents.some((t:any)=>t.id===talent),'删除达人立即生效');
    db.prepare('UPDATE library_talents SET deleted_at=NULL,demo=1 WHERE id=?').run(talent);await blocked();
    db.prepare('UPDATE library_talents SET demo=0 WHERE id=?').run(talent);
    db.prepare('UPDATE videos SET demo=1 WHERE id=?').run(vid);await blocked(permissionFlags.isolateDemo?404:403);db.prepare('UPDATE videos SET demo=0 WHERE id=?').run(vid);
    db.prepare('UPDATE account_stats SET demo=1 WHERE account_id=? AND external_id=?').run(aid,ext);await blocked();db.prepare('UPDATE account_stats SET demo=0 WHERE account_id=? AND external_id=?').run(aid,ext);
    db.prepare('UPDATE accounts SET demo=1 WHERE id=?').run(aid);await blocked();
  }finally{await app.close();await cos.close();db.close();rmSync(dir,{recursive:true,force:true});}
});
