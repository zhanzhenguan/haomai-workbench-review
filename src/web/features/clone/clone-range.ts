export interface SourceRange {startSec:number;endSec:number}
import type {ProducerResolution} from '../../../shared/editing/producer';
export const CLONE_MINUTES_PER_SEGMENT=8;
export function cloneDurationSeconds(data:{duration?:unknown;sourceDuration?:unknown;dur?:unknown},prepared?:number){
 for(const value of [prepared,data.duration,data.sourceDuration,data.dur]){
  const numeric=Number(value);if(Number.isFinite(numeric)&&numeric>0)return numeric;
  if(typeof value==='string'&&/^\d+:\d{2}(?::\d{2})?$/.test(value))return value.split(':').reduce((total,part)=>total*60+Number(part),0);
 }
 return 0;
}
// Keep the existing 720P allowance (8 points/sec, up to three attempts). Without a
// verified current tariff, 480P uses a conservative 25% saving, not a quoted price.
export const cloneEstimateNote='保守估算 · 480P 暂按 720P 的 75%，实扣以 LibTV 为准';
export const estimateClone=(seconds:number,resolution:ProducerResolution='720P')=>{const length=Math.max(0,seconds),segments=Math.max(1,Math.ceil(length/30)),factor=resolution==='480P'?.75:1;return {length,segments,low:Math.round(length*8*factor/10)*10,high:Math.round(length*24*factor/10)*10,minutes:segments*CLONE_MINUTES_PER_SEGMENT};};
export const defaultCloneRange=(duration:number):SourceRange=>({startSec:0,endSec:duration*24>2000?Math.min(30,duration):duration});
export function snapCloneSecond(value:number,duration:number,tolerance=0.65){const v=Math.max(0,Math.min(duration,value));const near=[0,15,30,duration].filter(n=>n<=duration).sort((a,b)=>Math.abs(a-v)-Math.abs(b-v))[0];return Math.abs(near-v)<=tolerance?near:Math.round(v*10)/10;}
export function moveCloneRange(range:SourceRange,edge:'start'|'end'|'move',delta:number,duration:number):SourceRange{
 if(edge==='move'){const length=range.endSec-range.startSec,startSec=Math.max(0,Math.min(duration-length,range.startSec+delta));return {startSec:Math.round(startSec*10)/10,endSec:Math.round((startSec+length)*10)/10};}
 if(edge==='start')return {...range,startSec:Math.min(range.endSec-Math.min(1,duration),snapCloneSecond(range.startSec+delta,duration))};
 return {...range,endSec:Math.max(range.startSec+Math.min(1,duration),snapCloneSecond(range.endSec+delta,duration))};
}
export const rangeTime=(seconds:number)=>{const rounded=Math.round(seconds);return Math.floor(rounded/60)+':'+String(rounded%60).padStart(2,'0');};
// The rewrite follows the chosen range, not the whole source video.
export const rewriteSeconds=(c:{sourceRange?:SourceRange;prepared?:{duration?:number}})=>c.sourceRange&&c.sourceRange.endSec>c.sourceRange.startSec?c.sourceRange.endSec-c.sourceRange.startSec:c.prepared?.duration||0;
export const rangeLength=(seconds:number)=>{const rounded=Math.round(seconds);return rounded>=60?Math.floor(rounded/60)+' 分 '+String(rounded%60).padStart(2,'0')+' 秒':rounded+' 秒';};
export const mayConfirmClone=(user:{id:string;role:string;groupId?:string|null},job:{userId:string;groupId?:string|null})=>user.id!==job.userId&&(user.role==='admin'||user.role==='leader'&&user.groupId===job.groupId);
export const cloneWaitText=(user:{id:string;role:string;groupId?:string|null},job:{userId:string;groupId?:string|null})=>user.id===job.userId?'等组长或管理员点「照这个做」 · 你自己点不了':mayConfirmClone(user,job)?'台词写好了，请看过再点「照这个做」':'等组长或管理员点「照这个做」';
