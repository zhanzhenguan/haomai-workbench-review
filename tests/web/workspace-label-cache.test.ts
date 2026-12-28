import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkspaceLabelCache} from '../../src/web/features/publish/workspace-label-cache';
import {workspaceVideoLabels,folderFileStem} from '../../src/shared/workspace/folder-label';
import {shortVideoId,videoListNames} from '../../src/shared/video-name';
function uncached(items:any[]){
 const labels=new Map<string,string>();for(const st of new Set(items.map(i=>i.st))){const list=items.filter(i=>i.st===st),names=workspaceVideoLabels(list);list.forEach((i,k)=>labels.set(i.id,names[k]||i.product));}
 const traffic=items.filter(i=>i.st==='pub'&&i.traffic),made=(i:any)=>/^(?:make|digital):/u.test(i.fileKey||'')||['dedup','remix'].includes(i.line),generated=traffic.filter(made),original=traffic.filter(i=>!made(i));
 const names=videoListNames(generated.map(i=>({...i.namingInput||{filename:i.file,copy:i.script},product:'流量视频',id:i.id,taskId:i.taskId}))),stems=original.map(i=>folderFileStem(i.file));
 return {labels,trafficTitles:new Map([...generated.map((i,k)=>[i.id,names[k]] as [string,string]),...original.map((i,k)=>[i.id,stems[k]+(stems.filter(s=>s===stems[k]).length>1?'-'+shortVideoId(i.id):'')] as [string,string])])};
}
test('cached labels equal the original naming policy through edits, moves, duplicates and removal',()=>{
 const c=new WorkspaceLabelCache(),items=Array.from({length:18},(_,n)=>({id:'video-'+n,st:n%3?'pub':'done',file:n%4?'达人-骨胶原-同名.mp4':'原文件.mp4',product:'骨胶原',script:'早上起来精神很好。'.repeat(15),line:n%2?'talk':'remix',fromFolder:true,traffic:n%3===1,fileKey:'make:'+n,namingInput:{talent:'达人',product:'骨胶原',copy:'早上起来精神很好。'}}));
 for(const n of [0,4,9])(items[n] as any).namingInput=undefined;
 const check=()=>assert.deepEqual(c.read(items),uncached(items));check();
 const before=c.read(items);(items[0] as any).sel=true;(items[0] as any).img='changed';assert.equal(c.read(items),before);
 for(const edit of [()=>items[1].namingInput.copy='全新的文案',()=>items[1].st='done',()=>items[1].file='换文件.mp4',()=>items[2].traffic=true,()=>items[3].fileKey='folder',()=>items[4].line='dedup',()=>items.reverse(),()=>items.pop(),()=>items.splice(0,items.length)]){edit();check();}
});
