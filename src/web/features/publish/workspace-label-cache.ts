import {workspaceVideoLabels,folderFileStem} from '../../../shared/workspace/folder-label';
import {videoListNames,shortVideoId,type VideoNameInput} from '../../../shared/video-name';

type Item={id:string;sourceVideoId?:string;st:string;taskId?:string;file:string;product:string;script?:string;namingInput?:VideoNameInput;fromFolder?:boolean;traffic?:boolean;line?:string;fileKey?:string};
// Only naming inputs belong in this key. Selection, clock ticks, preview state,
// and covers leave it alone; an edit in place still invalidates it immediately.
const input=(i:Item)=>[i.id,i.sourceVideoId,i.st,i.taskId,i.file,i.product,i.script,i.fromFolder,i.traffic,i.line,i.fileKey,
 i.namingInput?.product,i.namingInput?.filename,i.namingInput?.copy,i.namingInput?.talent,!!i.namingInput];
function sourceItems(items:readonly Item[]){
 const sources=new Map<string,Item>();
 for(const item of items){
  const id=item.sourceVideoId||item.id;
  if(!sources.has(id)||!item.sourceVideoId)sources.set(id,item.sourceVideoId?{...item,id}:item);
 }
 return [...sources.values()];
}
export class WorkspaceLabelCache{
 private inputs:unknown[][]=[];
 private value={labels:new Map<string,string>(),trafficTitles:new Map<string,string>()};
 read(items:readonly Item[]){
  const next=items.map(input);
  if(next.length===this.inputs.length&&next.every((row,k)=>row.every((v,j)=>v===this.inputs[k][j])))return this.value;
  this.inputs=next;
  const labels=new Map<string,string>();
  for(const st of new Set(items.map(i=>i.st))){
   const list=items.filter(i=>i.st===st),sources=sourceItems(list),names=workspaceVideoLabels(sources);
   const bySource=new Map(sources.map((item,k)=>[item.id,names[k]||item.product]));
   list.forEach(item=>labels.set(item.id,bySource.get(item.sourceVideoId||item.id)||item.product));
  }
  const traffic=items.filter(i=>i.st==='pub'&&i.traffic);
  const made=(i:Item)=>/^(?:make|digital):/u.test(i.fileKey||'')||['dedup','remix'].includes(i.line||'');
  const sources=sourceItems(traffic),generated=sources.filter(made),original=sources.filter(i=>!made(i));
  const names=videoListNames(generated.map(i=>({...i.namingInput||{filename:i.file,copy:i.script},product:'流量视频',id:i.id,taskId:i.taskId})));
  const stems=original.map(i=>folderFileStem(i.file)),counts=new Map<string,number>();
  for(const stem of stems)counts.set(stem,(counts.get(stem)||0)+1);
  const trafficTitles=new Map<string,string>([
   ...generated.map((i,k)=>[i.id,names[k]] as [string,string]),
   ...original.map((i,k)=>[i.id,stems[k]+(counts.get(stems[k])!>1?'-'+shortVideoId(i.id):'')] as [string,string]),
  ]);
  for(const item of traffic)if(item.sourceVideoId)trafficTitles.set(item.id,trafficTitles.get(item.sourceVideoId)||item.product);
  return this.value={labels,trafficTitles};
 }
}
