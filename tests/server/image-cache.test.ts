import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {imageCacheFixture} from '../helpers/image-cache-fixture.js';
import {getUser} from '../../src/server/auth/auth';
import {getVideoData} from '../../src/server/modules/video/video-service';
let f:Awaited<ReturnType<typeof imageCacheFixture>>;
const headers:Record<string,Record<string,string>>={};
before(async()=>{
  f=await imageCacheFixture(mkdtempSync(join(tmpdir(),'haomai-image-cache-')));
  for(const who of ['member','lead','other','leader']){
    const deviceId='cache-'+who,r=await f.app.inject({method:'POST',url:'/__cache-session',payload:{who,deviceId}});
    headers[who]={authorization:'Bearer '+r.json().token,'x-device-id':deviceId,'x-haomai-request':'web'};
  }
});
after(async()=>{await f?.close();});
const get=(url:string,who='member')=>f.app.inject({url,headers:headers[who]});
const post=(path:string,videoId=f.videoId,who='member')=>f.app.inject({method:'POST',url:'/api/workspace/'+path,headers:headers[who],payload:{videoId}});

test('immutable covers, version changes, short 404, and unchanged authentication/scope',async()=>{
  for(const url of [f.urls.media,f.urls.hotSource,f.urls.benchmark,f.urls.stats+'&v='+f.urls.version]){
    const r=await get(url);assert.equal(r.statusCode,200,r.body);
    assert.equal(r.headers['cache-control'],'private, max-age=31536000, immutable');
    assert.match(r.headers.vary as string,/Authorization/);
    assert.equal((await f.app.inject({url})).statusCode,401);
  }
  assert.equal((await get(f.urls.stats)).headers['cache-control'],'private, no-cache');
  const data=(await get('/api/video-data?scope=me')).json();
  assert.ok(data.films.some((film:any)=>film.coverUrl===f.urls.stats+'&v='+f.urls.version));
  for(const url of [f.urls.missing,'/api/hot-source-covers/'+randomUUID(),'/api/benchmark-covers/'+randomUUID(),f.urls.stats+'&v='+randomUUID()+'.jpg']){
    const r=await get(url);assert.equal(r.statusCode,404);assert.equal(r.headers['cache-control'],'private, max-age=300');
  }
  assert.equal((await get(f.urls.stats,'other')).statusCode,403);
  assert.equal((await get(f.urls.hotSource,'other')).statusCode,404);
});

// 11-29 权限审计 e354e9f 起：小组长看下属在用的号（负责人或共用人是下属），封面和看片不再 403，只读，停用号不算。
// 这里的号负责人在二组、共用给了小组长的下属；数据列表本来就把它的片子列给小组长，现在封面也跟着给。
// （以前这条测的是“封面压掉、读封面 403”。代码不看负责人在哪个组，比审计报告 D2 写的“负责人是同组别人”宽，交整合定。）
test('data list shows the cover of an account a team member uses, matching the read guard',async()=>{
  const aid=f.fixture.accounts.other[0],id=randomUUID();
  f.db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(aid,f.fixture.ids.member,f.now);
  f.db.prepare('INSERT INTO stats_covers VALUES(?,?,?,?,?)').run(aid,'other-0-work-2',id+'.jpg',1,f.now);
  const data=getVideoData(f.db,getUser(f.db,f.fixture.ids.lead)!,f.now,{scope:'team'});
  const film=data.films.find(film=>film.accountId===aid&&film.externalId==='other-0-work-2');
  assert.ok(film);assert.ok(film.coverUrl?.startsWith('/api/stats-covers/'+aid+'?'),String(film.coverUrl));
  assert.notEqual((await get('/api/stats-covers/'+aid+'?externalId=other-0-work-2','lead')).statusCode,403);
  // 下属不再用这个号以后，小组长照旧看不到它的封面。
  f.db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(aid,f.fixture.ids.member);
  assert.equal((await get('/api/stats-covers/'+aid+'?externalId=other-0-work-2','lead')).statusCode,403);
});

test('workspace/hot prefer freshly signed COS/CDN only after original permissions; fallbacks and lists stay unchanged',async()=>{
  for(const path of ['preview','hot-preview']){
    const r=await post(path);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().pending,false);
    const u=new URL(r.json().url);assert.equal(u.pathname,'/'+f.objectKey);
    assert.equal(u.searchParams.get('q-sign-time'),`${Math.floor(f.now/1000)-60};${Math.floor(f.now/1000)+3600}`);
    assert.match(u.searchParams.get('q-signature')!,/^[a-f0-9]{40}$/);
  }
  assert.equal((await post('preview',f.videoId,'other')).statusCode,403);
  assert.equal((await post('hot-preview',f.fixture.videos.member[1])).statusCode,403);
  const old='/api/media/'+randomUUID();f.db.prepare('UPDATE videos SET preview_path=? WHERE id=?').run(old,f.videoId);
  f.config.videoPreviewOnlyUsers=['13800000999'];
  for(const path of ['preview','hot-preview'])assert.deepEqual((await post(path)).json(),{url:old,pending:false});
  f.config.videoPreviewOnlyUsers=undefined;
  const storage=f.config.videoStorage;f.config.videoStorage=undefined;
  assert.deepEqual((await post('preview')).json(),{url:old,pending:false});f.config.videoStorage=storage;
  f.config.videoStorage!.playVia='cdn';assert.match((await post('hot-preview')).json().url,/\?t=\d+&sign=[a-f0-9]{32}$/);
  f.db.prepare('DELETE FROM video_previews WHERE video_id=?').run(f.videoId);
  assert.deepEqual((await post('preview')).json(),{url:old,pending:false});
  f.db.prepare('UPDATE videos SET preview_path=NULL,preview_requested_at=NULL WHERE id=?').run(f.videoId);
  assert.deepEqual((await post('hot-preview')).json(),{url:null,pending:true});
  assert.ok((f.db.prepare('SELECT preview_requested_at t FROM videos WHERE id=?').get(f.videoId) as any).t);
  f.db.prepare('INSERT INTO video_previews(video_id,object_key,bytes,uploaded_by,created_at) VALUES(?,?,?,?,?)').run(f.videoId,f.objectKey,100,f.fixture.ids.member,f.now);
  for(const url of ['/api/workspace','/api/workspace/hot']){
    const first=await get(url);assert.equal(first.statusCode,200,first.body);
    assert.ok(first.headers.etag);assert.ok(!first.body.includes('q-signature')&&!first.body.includes('&sign='));
    f.advance();
    const second=await f.app.inject({url,headers:{...headers.member,'if-none-match':first.headers.etag as string}});
    assert.equal(second.statusCode,304,second.body);
  }
});
