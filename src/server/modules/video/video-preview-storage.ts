import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';

export const VIDEO_PREVIEW_LIMIT=20*1024*1024;
const mp4='video/mp4';
export const videoPreviewKey=/^g[a-z0-9]{8}\/\d{6}\/[a-f0-9-]{36}\.mp4$/;

export function newVideoPreviewKey(groupId:string,now:number){
  const group=createHash('sha256').update(groupId).digest('hex').slice(0,8);
  const month=new Date(now+8*3600000).toISOString().slice(0,7).replace('-','');
  return 'g'+group+'/'+month+'/'+randomUUID()+'.mp4';
}

function sha1(value:string){return createHash('sha1').update(value).digest('hex');}
function hmac(key:string,value:string){return createHmac('sha1',key).update(value).digest('hex');}
function encode(value:string){return encodeURIComponent(value).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());}

export function signCos(config:VideoStorage,method:'PUT'|'POST'|'HEAD'|'GET'|'DELETE',key:string,now:number,bytes?:number,mime='video/mp4',cacheControl?:string,until?:number,query:Record<string,string>={},extraHeaders:Record<string,string>={}){
  const url=new URL('/'+key,config.cosOrigin);
  const headers:Record<string,string>={host:url.host,...extraHeaders};
  if(method==='PUT'||method==='POST'){headers['content-type']=mime;headers['content-length']=String(bytes??0);}
  if(method==='PUT'&&cacheControl)headers['cache-control']=cacheControl;
  const names=Object.keys(headers).sort();
  const canonical=names.map(name=>name+'='+encode(headers[name])).join('&');
  // 播放用的 GET 开始时间往前拨 60 秒：服务器时钟比 COS 快几秒时不至于 403。
  const start=Math.floor(now/1000),interval=(method==='GET'?start-60:start)+';'+(until!==undefined?Math.floor(until/1000):start+(method==='PUT'?600:method==='GET'?3600:60));
  // COS canonicalizes query names to lowercase before RFC3986 encoding and sorting.
  const params=Object.entries(query).map(([name,value])=>[encode(name.toLowerCase()),encode(value)]).sort(([a],[b])=>a.localeCompare(b));
  const http=method.toLowerCase()+'\n'+url.pathname+'\n'+params.map(([name,value])=>name+'='+value).join('&')+'\n'+canonical+'\n';
  url.search=new URLSearchParams({...query,
    'q-sign-algorithm':'sha1','q-ak':config.secretId,'q-sign-time':interval,'q-key-time':interval,
    'q-header-list':names.join(';'),'q-url-param-list':params.map(([name])=>name).join(';'),
    'q-signature':hmac(hmac(config.secretKey,interval),'sha1\n'+interval+'\n'+sha1(http)+'\n'),
  }).toString();
  delete headers.host;
  return {url:url.href,headers};
}

const HOUR=3600000;

export function signVideoCdn(config:VideoStorage,key:string,now:number,until=now+HOUR){
  const path='/'+key,t=Math.floor(until/1000);
  const sign=createHash('md5').update(config.cdnKey+path+t).digest('hex');
  return config.cdnOrigin+path+'?t='+t+'&sign='+sign;
}

/** 播放地址：默认签名 CDN 链接；VIDEO_PLAY_VIA=cos 时给存储桶 1 小时签名直链（只签 host，浏览器拖进度条的 Range 不影响签名）。 */
export function signVideoPlay(config:VideoStorage,key:string,now:number,{until=now+HOUR,versionId}:{until?:number;versionId?:string|null}={}){
  return config.playVia==='cos'
    ?signCos(config,'GET',key,now,undefined,undefined,undefined,until,versionId?{versionId}:{}).url
    :signVideoCdn(config,key,now,until);
}

/** 11-09：库里的图片按整点签名，同一张图一小时内地址不变、离过期总还有 1–2 小时。
 * 原来每秒一个新地址，产品库、角色库、复刻弹窗每拿一次列表都是新链接，浏览器缓存一次都用不上，只能重新下载。
 * 只给图片用：视频、声音的播放器出错时靠要一个新链接重试，它们仍走 signVideoPlay。 */
export function signStableImage(config:VideoStorage,key:string,now:number){
  const hour=Math.floor(now/HOUR)*HOUR;
  return config.playVia==='cos'?signCos(config,'GET',key,hour,undefined,undefined,undefined,hour+2*HOUR).url:signVideoCdn(config,key,hour+HOUR);
}

export function signPreviewTicket(secret:string,body:string){
  return createHmac('sha256',secret).update('video-preview-upload:').update(body).digest('base64url');
}
export function validPreviewTicket(secret:string,body:string,signature:string){
  const expected=Buffer.from(signPreviewTicket(secret,body));
  const supplied=Buffer.from(signature);
  return expected.length===supplied.length&&timingSafeEqual(expected,supplied);
}

export function videoPreviewLookup(db:LedgerDatabase){
  const byVideo=db.prepare('SELECT object_key FROM video_previews WHERE video_id=?');
  // Backfill preserves the folder video's immutable history and stored objects.
  // Follow only active merges so undo immediately restores the former lookup.
  const byMergedVideo=db.prepare(`SELECT p.object_key FROM folder_original_merges m
    JOIN video_previews p ON p.video_id=m.folder_video_id
    WHERE m.original_video_id=? AND m.undone_at IS NULL`);
  const byWork=db.prepare('SELECT object_key FROM video_previews WHERE account_id=? AND external_id=?');
  return (videoId:string|null,accountId:string,externalId:string)=>{
    const record=((videoId?byVideo.get(videoId)??byMergedVideo.get(videoId):undefined)??byWork.get(accountId,externalId)) as {object_key:string}|undefined;
    return record&&videoPreviewKey.test(record.object_key)?record.object_key:undefined;
  };
}
