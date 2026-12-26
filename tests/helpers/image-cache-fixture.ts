import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {openDatabase} from '../../src/server/db';
import {readConfig} from '../../src/server/infra/config';
import {buildApp} from '../../src/server/app';
import {createSession,COOKIE,hashPassword} from '../../src/server/auth/auth';
import {videoFixture,videoFixtureNow as now} from './video-data-fixture.js';
import {newVideoPreviewKey} from '../../src/server/modules/video/video-preview-storage';

// Entirely synthetic and loopback only. Reused for route tests and real-page network evidence.
export async function imageCacheFixture(root:string,origin='http://127.0.0.1:18246'){
  const db=openDatabase(':memory:'),fixture=videoFixture(db,await hashPassword('FixtureOnly2026'),now);
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:root,COOKIE_SECURE:'false',PUBLIC_ORIGIN:origin});
  config.videoStorage={cosOrigin:origin,cdnOrigin:origin,secretId:'fixture-id',secretKey:'fixture-cos',cdnKey:'fixture-cdn',playVia:'cos'};
  let clock=now;
  const dir=resolve(root,'media');mkdirSync(dir,{recursive:true});
  const jpeg=await sharp({create:{width:80,height:120,channels:3,background:'#aabbcc'}}).jpeg().toBuffer();
  const file=()=>{const id=randomUUID();writeFileSync(resolve(dir,id+'.jpg'),jpeg,{flag:'wx'});return id;};
  const videoId=fixture.videos.member[0],mediaId=file(),hotSourceId=file(),benchmarkCoverId=file(),statsId=file(),missingId=randomUUID();
  db.prepare("INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES (?,?,'cover',?,?,?)").run(mediaId,videoId,mediaId+'.jpg',jpeg.length,now);
  db.prepare("UPDATE videos SET cover_path=?,status='ready',ready_at=? WHERE id=?").run('/api/media/'+mediaId,now,videoId);
  db.prepare('INSERT INTO hot_source_covers VALUES(?,?,?,?,?)').run(hotSourceId,fixture.ids.member,hotSourceId+'.jpg',jpeg.length,now);
  db.prepare('INSERT INTO benchmark_covers VALUES(?,?,?,?,?)').run(benchmarkCoverId,fixture.ids.member,benchmarkCoverId+'.jpg',jpeg.length,now);
  db.prepare('INSERT INTO stats_covers VALUES(?,?,?,?,?)').run(fixture.accounts.member[0],'member-0-work-2',statsId+'.jpg',jpeg.length,now);
  // Missing immutable cover exercises negative memory on real data/workspace views.
  db.prepare('UPDATE videos SET cover_path=? WHERE id=?').run('/api/media/'+missingId,fixture.videos.member[1]);
  const benchmarkId=randomUUID();
  db.prepare("INSERT INTO benchmarks(id,platform,title,text,category,category_source,cover_id,first_user_id,first_group_id,created_at,updated_at) VALUES (?,'file','缓存验收对标','本机合成口播文案','益生菌','person',?,?,'g1',?,?)").run(benchmarkId,benchmarkCoverId,fixture.ids.member,now,now);
  db.prepare("INSERT INTO benchmark_collectors VALUES(?,?,'g1',?)").run(benchmarkId,fixture.ids.member,now);
  const objectKey=newVideoPreviewKey('g1',now);
  db.prepare('INSERT INTO video_previews(video_id,object_key,bytes,uploaded_by,created_at) VALUES(?,?,?,?,?)').run(videoId,objectKey,100,fixture.ids.member,now);
  const app=await buildApp({db,config,now:()=>clock,webRoot:process.env.CACHE_WEB_ROOT});
  app.post('/__cache-session',async(req,reply)=>{
    const {who='member',deviceId}=(req.body||{}) as {who?:string;deviceId?:string};
    const id=fixture.ids[who];if(!id)return reply.code(400).send();
    const session=createSession(db,config,id,deviceId?'token':'web',clock,deviceId);
    if(!deviceId)reply.setCookie(COOKIE,session.token,{path:'/',httpOnly:true,sameSite:'lax'});
    return {token:session.token,deviceId};
  });
  const urls={media:'/api/media/'+mediaId,missing:'/api/media/'+missingId,hotSource:'/api/hot-source-covers/'+hotSourceId,benchmark:'/api/benchmark-covers/'+benchmarkCoverId,
    stats:'/api/stats-covers/'+fixture.accounts.member[0]+'?externalId=member-0-work-2',version:statsId+'.jpg'};
  const counts:Record<string,number>={};
  const observed:{path:string;token:boolean;device:boolean}[]=[];
  let previewErrors=0,previewRequests=0;
  app.addHook('onRequest',async req=>{
    if(/^\/api\/(?:media|stats-covers|hot-source-covers|benchmark-covers)\//.test(req.url)){counts[req.url]=(counts[req.url]||0)+1;observed.push({path:req.url,token:!!req.headers.authorization,device:!!req.headers['x-device-id']});}
    if(/^\/api\/workspace\/(?:hot-)?preview$/.test(req.url))previewRequests++;
  });
  app.get('/__cache-fixture',async()=>({urls,videoId,objectKey,fixture,counts,observed,previewRequests}));
  app.get('/__cache-external.jpg',async(_,reply)=>reply.header('Cross-Origin-Resource-Policy','cross-origin').type('image/jpeg').send(jpeg));
  app.post('/__cache-external-cover',async()=>{
    db.prepare('UPDATE videos SET cover_path=? WHERE id=?').run(origin.replace('127.0.0.1','localhost')+'/__cache-external.jpg',videoId);
    return {ok:true};
  });
  const storage=config.videoStorage;
  app.post('/__cache-playback',async req=>{
    const input=req.body as {failures?:number;legacy?:boolean};previewErrors=input.failures||0;previewRequests=0;
    config.videoStorage=input.legacy?undefined:storage;
    db.prepare('UPDATE videos SET preview_path=? WHERE id=?').run(input.legacy?'/__cache-legacy.mp4':null,videoId);
    return {ok:true};
  });
  const movie=(legacy=false)=>readFileSync(process.env[legacy?'CACHE_LEGACY_SAMPLE':'CACHE_VIDEO_SAMPLE']||resolve('tests/fixtures/image-cache-'+(legacy?'legacy':'full')+'.mp4'));
  app.get('/'+objectKey,async(req,reply)=>{
    if(previewErrors>0){previewErrors--;clock+=2000;return reply.code(403).header('Cache-Control','no-store').send();}
    const body=movie(),range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
    reply.type('video/mp4').header('Cache-Control','no-store').header('Accept-Ranges','bytes');
    if(range){const start=Number(range[1]),end=range[2]?Math.min(body.length-1,Number(range[2])):body.length-1;return reply.code(206).header('Content-Range',`bytes ${start}-${end}/${body.length}`).send(body.subarray(start,end+1));}
    return reply.send(body);
  });
  app.get('/__cache-legacy.mp4',async(_,reply)=>reply.type('video/mp4').send(movie(true)));
  app.post('/__cache-counts',async()=>{for(const key of Object.keys(counts))delete counts[key];observed.length=0;return {ok:true};});
  return {app,db,config,fixture,urls,videoId,objectKey,now,advance:()=>{clock+=2000;},close:async()=>{await app.close();db.close();}};
}
