import {api} from '../../lib/api';
import type {StyleCard,StyleRowKey} from '../../../shared/workspace/talent-style';
export interface StyleSample{id:string;talentId:string;groupId:string;status:'queued'|'running'|'ready'|'failed'|'cancelled';draftVersion:number;step:number;percent:number;elapsedSec:number;etaSec:number|null;source:{title:string;deliveredAt:string}|null;frameCount:number;framesFrom?:number;frames?:string[];beforeUrl:string|null;afterUrl:string|null;diffs:string[];checks:{passed:boolean;notes:string[]}|null;reason:string|null;createdAt:string;updatedAt:string;workerAvailable:boolean}
export interface TalentStyle{id:string;name:string;names:string[];avatarUrl:string|null;active:StyleCard|null;draft:StyleCard|null;lower:StyleCard;shown:StyleCard;draftVersion:number;changed:StyleRowKey[];overrides:StyleRowKey[];since:string|null;history:{id:string;at:string;by:string;sampleId:string|null}[];recent:{id:string;url:string|null;readyAt:string}[];intro:{file:string;transition:string;asset:{sha256:string;bytes:number};seconds:number|null;url:string}|null;sample:StyleSample|null;canActivate:boolean;sampleWorkerAvailable:boolean}
export interface StyleOverview{group:{id:string;name:string};groups:{id:string;name:string}[];defaults:StyleCard;talents:TalentStyle[]}
export const stylesRead=(groupId='')=>api<StyleOverview>('/library/styles'+(groupId?'?groupId='+encodeURIComponent(groupId):''));
export const styleWrite=<T=TalentStyle>(id:string,action:string,body:object,method='POST')=>api<T>('/library/styles/talents/'+id+(action?'/'+action:''),{method,body});
export async function uploadStyleIntro(id:string,file:File){
 if(!/\.mp4$/i.test(file.name)||!['video/mp4',''].includes(file.type)||!file.size||file.size>20*1024*1024)throw Error('开头片请用 20MB 以内的 MP4');
 const bytes=await file.arrayBuffer(),sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
 const seconds=await new Promise<number>((resolve,reject)=>{const video=document.createElement('video'),url=URL.createObjectURL(file);video.preload='metadata';const done=()=>{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);};video.onloadedmetadata=()=>{const duration=video.duration;done();Number.isFinite(duration)&&duration>0?resolve(duration):reject(Error('开头片读不出时长'));};video.onerror=()=>{done();reject(Error('开头片打不开，请重新选文件'));};video.src=url;});
 const ticket=await styleWrite<{uploadId:string;url:string;method:string;headers:Record<string,string>}>(id,'intro/prepare',{sha256,bytes:file.size,mime:'video/mp4',seconds});
 await api('/library/styles/talents/'+id+'/intro/file?uploadId='+encodeURIComponent(ticket.uploadId),{method:'POST',file:file.type?file:new File([file],file.name,{type:'video/mp4'}),timeoutMs:60000});
 await styleWrite(id,'intro/finish',{uploadId:ticket.uploadId});return ticket.uploadId;
}
