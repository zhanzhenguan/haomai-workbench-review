import {api} from './api';
import {withWebUpload} from '../app/build-refresh';
import {INTRO_MAX_BYTES,type IntroLibraryData,type IntroTalent} from '../../shared/intro';
export const getIntros=()=>api('/library/intros?kind=all') as Promise<IntroLibraryData>;
export async function getIntroTalents():Promise<IntroTalent[]>{
  const {items}=await api('/library/talents') as {items:{id:string;name:string;defaultOutfitId:string|null;outfits:{id:string;avatarUrl:string|null;thumbUrl:string|null}[]}[]};
  return items.map(talent=>{
    const outfit=talent.outfits.find(o=>o.id===talent.defaultOutfitId)||talent.outfits[0];
    return {id:talent.id,name:talent.name,avatarUrl:outfit?.avatarUrl||outfit?.thumbUrl||null};
  });
}
export const introWrite=(path:string,body:unknown={},method='POST')=>api('/library/intros/'+path,{method,body});
export function introDuration(ms:number){const s=Math.round(ms/1000);return s<60?s+'s':Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
export function hashIntro(file:File):Promise<string>{
  const worker=new Worker(new URL('./intro-hash.worker.ts',import.meta.url),{type:'module'});
  return new Promise((resolve,reject)=>{worker.onmessage=e=>{worker.terminate();e.data.error?reject(new Error(e.data.error)):resolve(e.data.hash);};worker.onerror=()=>{worker.terminate();reject(new Error('文件没读完整，请重新传'));};worker.postMessage(file);});
}
export async function introMetadata(file:File){
  if(!file.size||file.size>INTRO_MAX_BYTES)throw new Error('单个文件不能超过 2GB');
  const url=URL.createObjectURL(file),video=document.createElement('video');video.preload='metadata';video.muted=true;video.src=url;
  const event=(name:string)=>new Promise<void>((resolve,reject)=>{let timer:ReturnType<typeof setTimeout>;const cleanup=()=>{clearTimeout(timer);video.removeEventListener(name,done);video.removeEventListener('error',fail);};const done=()=>{cleanup();resolve();},fail=()=>{cleanup();reject(new Error('这个视频读不了'));};video.addEventListener(name,done,{once:true});video.addEventListener('error',fail,{once:true});timer=setTimeout(fail,30000);});
  try{
    await event('loadedmetadata');if(!Number.isFinite(video.duration)||video.duration<=0||!video.videoWidth||!video.videoHeight)throw new Error('这个视频读不了');
    const width=video.videoWidth,height=video.videoHeight,durationMs=Math.round(video.duration*1000);
    const loaded=event('seeked');video.currentTime=Math.min(1,video.duration/2);await loaded;
    const canvas=document.createElement('canvas'),scale=Math.min(1,640/Math.max(width,height));canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));canvas.getContext('2d')!.drawImage(video,0,0,canvas.width,canvas.height);
    const cover=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('封面没读出来')),'image/jpeg',.82));
    return {width,height,durationMs,cover};
  }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
}
export async function uploadIntro(file:File,progress:(value:number)=>void,externalSignal?:AbortSignal){
  if(!file.size||file.size>INTRO_MAX_BYTES)throw new Error('单个文件不能超过 2GB');
  return withWebUpload(()=>sendIntro(file,progress,externalSignal));
}
async function sendIntro(file:File,progress:(value:number)=>void,externalSignal?:AbortSignal){
  const controller=new AbortController(),signal=externalSignal?AbortSignal.any([controller.signal,externalSignal]):controller.signal;
  let id:string|undefined,finished=false;
  const abort=()=>{controller.abort();if(id&&!finished)void api('/library/intros/uploads/'+id+'/abort',{method:'POST',body:{},keepalive:true}).catch(()=>{});};
  window.addEventListener('pagehide',abort);
  try{
  const [meta,sha256]=await Promise.all([introMetadata(file),hashIntro(file)]);
  signal.throwIfAborted();
  const extension=file.name.split('.').pop()?.toLowerCase(),mime=file.type||({mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',mkv:'video/x-matroska',avi:'video/x-msvideo',mpeg:'video/mpeg'} as Record<string,string>)[extension||''];
  // Keep preparation alive long enough to learn the id and abort it if navigation
  // happened during Initiate. No large request uses keepalive.
  const grant=await introWrite('uploads',{filename:file.name,mime,bytes:file.size,sha256,durationMs:meta.durationMs,width:meta.width,height:meta.height,coverBytes:meta.cover.size,guessTalent:true});
  id=grant.id;signal.throwIfAborted();
  const base='/library/intros/uploads/'+id,partBytes=Math.min(grant.partBytes,16*1024*1024);
  if(!Number.isInteger(partBytes)||partBytes<=0)throw Error('没传完整，请重新传');
  const retry=async(fn:()=>Promise<unknown>)=>{for(let attempt=0;;attempt++){signal.throwIfAborted();try{return await fn();}catch(e){if(signal.aborted||attempt>=2)throw e;}}};
  for(let start=0,n=1;start<file.size;start+=partBytes,n++){
    const part=new File([file.slice(start,start+partBytes)],'part-'+n,{type:mime});
    await retry(async()=>{
      // A lost acknowledgement can leave this part committed at the server.
      // Check progress before retrying, so successful parts are never resent.
      const state=await api(base,{signal,timeoutMs:30000});
      if(state.nextPart>n)return;
      await api(base+'/parts/'+n,{method:'POST',file:part,signal,timeoutMs:120000,onUploadProgress:p=>progress(.95*(start+part.size*p/100)/file.size)});
    });
    progress(.95*Math.min(file.size,start+part.size)/file.size);
  }
  await retry(()=>api(base+'/complete',{method:'POST',body:{},signal,timeoutMs:240000}));
  await retry(()=>api(base+'/cover',{method:'POST',file:new File([meta.cover],'cover.jpg',{type:'image/jpeg'}),signal,timeoutMs:120000}));
  await api('/library/intros/'+id+'/ready',{method:'POST',body:{},signal,timeoutMs:90000});finished=true;progress(1);return grant;
  }catch(e){if(id&&!finished)await api('/library/intros/uploads/'+id+'/abort',{method:'POST',body:{},keepalive:true,timeoutMs:5000}).catch(()=>{});if(!id&&!signal.aborted)throw e;throw new Error(signal.aborted?'上传已取消':'没传完整，请重新传');}
  finally{window.removeEventListener('pagehide',abort);}
}
