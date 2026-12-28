// Presentation derived only from the existing host DTO; no workflow mutations.
export type MakingKind="queue"|"voice"|"hifly"|"download"|"editing"|"done"|"wait"|"fail";
export type MakingStep=""|"done"|"now"|"wait"|"bad";
export type EditingStage="submitted"|"ready"|"imported"|"exported"|"published";
const editingWords:Record<EditingStage,{label:string;sub:string}>={
  submitted:{label:"正在剪辑",sub:"剪好后到工作台“剪映里”导入"},
  ready:{label:"剪好了",sub:"去工作台“剪映里”导入"},
  imported:{label:"去剪映",sub:"在剪映里导出后会自动回到“可以发”"},
  exported:{label:"可以发",sub:"到工作台“可以发”安排发布"},
  published:{label:"已发",sub:"已经发出去了"},
};
export interface MakingState {kind:MakingKind;steps:MakingStep[];since?:number;made:boolean;needsPerson:boolean;editing?:{stage:EditingStage;label:string;sub:string}}
export function makingState(item:any,task:any={},blocked=false):MakingState{
  const made=!!item.hasVideo||item.status==="handed"||item.status==="folder";
  let kind:MakingKind="queue",stage=item.audioId?1:0;
  if(made){kind="done";stage=3;}
  else if(item.status==="voicing"){kind="voice";stage=0;}
  else if(task.status==="download"){kind="download";stage=2;}
  else if(item.status==="hifly"){kind="hifly";stage=1;}
  if(item.status==="waiting_login"||item.documentEdited||blocked&&item.status==="queued")kind="wait";
  if(item.status==="failed")kind="fail";
  const waiting=kind==="wait",failed=kind==="fail";
  // Older hosts omit editing. Handoff alone still leaves the last step unknown.
  const steps=Array.from({length:4},(_,i):MakingStep=>i===3?"":i<stage?"done":i!==stage?"":failed?"bad":waiting?"wait":["voice","hifly","download"].includes(kind)?"now":"");
  const editingStage=item.editing?.stage as EditingStage;
  const editing=!item.traffic&&made&&!waiting&&!failed&&Object.hasOwn(editingWords,editingStage)?{stage:editingStage,...editingWords[editingStage]}:undefined;
  if(item.traffic&&item.status==="handed")steps[3]="done";
  if(editing){steps[3]=editing.stage==="submitted"?"now":"done";if(editing.stage==="submitted")kind="editing";}
  const raw=Number(task.firstSubmittedAt||task.submittedAt),since=Number.isFinite(raw)&&raw>0?raw:undefined;
  return {kind,steps,since:kind==="hifly"&&task.status==="remote"?since:undefined,made,needsPerson:waiting||failed,...(editing?{editing}:{})};
}
export function elapsedProduction(since:number|undefined,now=Date.now()){
  if(!since||!Number.isFinite(since)||since>now)return "";
  const mins=Math.floor((now-since)/60000),hours=Math.floor(mins/60);
  return "已做 "+(hours?hours+" 小时 "+mins%60+" 分":mins?mins+" 分钟":"不到 1 分钟")+" · 一般 2–4 小时";
}
export function batchMaking(items:any[],tasks:Map<string,any>,blocked=false){
  const segments=items.map(item=>({id:item.id,state:makingState(item,tasks.get(item.id),blocked)}));
  const done=segments.filter(x=>x.state.made&&!x.state.needsPerson).length,wait=segments.filter(x=>x.state.needsPerson).length;
  const editing=segments.flatMap(x=>x.state.editing?[x.state.editing]:[]),inEditing=editing.filter(x=>x.stage==="submitted").length;
  return {done,wait,making:segments.length-done-wait,allDone:segments.length>0&&done===segments.length,segments:segments.map(x=>({id:x.id,cls:x.state.needsPerson?"wait":x.state.made?"done":"making"})),...(editing.length?{editingDone:editing.length-inEditing,editingSummary:(editing.length-inEditing)+" 篇剪好了，"+inEditing+" 篇在剪"}:{})};
}
export interface RowBinding {current:any}
export function prepareMakingView(v:any,dto:any,bindings:Map<string,RowBinding>){
  const items=new Map<string,any>((dto?.items||[]).map((i:any)=>[i.id,i])),tasks=new Map<string,any>((dto?.hiflyTasks||[]).map((t:any)=>[t.itemId,t]));
  const active=new Set<string>();
  for(const batch of v.pastBatches||[]){
    const progress=batchMaking((dto?.items||[]).filter((i:any)=>i.batchId===batch.id),tasks,!!dto?.a2e?.blocked);
    if(progress.editingSummary)batch.summary=progress.editingSummary;
  }
  for(const batch of v.batches||[]){
    const batchItems=(dto?.items||[]).filter((i:any)=>i.batchId===batch.id);
    batch.motion=batchMaking(batchItems,tasks,!!dto?.a2e?.blocked);
    const traffic=batchItems.filter((i:any)=>i.traffic);
    if(traffic.length&&batch.motion.allDone){
      const ready=traffic.filter((i:any)=>i.status==="handed").length;
      batch.motion.completionText=[
        ...(ready?[ready+" 篇已放进可以发"]:[]),
        ...(traffic.length>ready?[traffic.length-ready+" 篇等登记"]:[]),
        ...(batch.motion.editingSummary?[batch.motion.editingSummary]:[]),
      ].join("，");
    }
    for(const group of batch.groups||[])group.rows=group.rows.map((row:any)=>{
      const item=items.get(row.id);if(!item)return {id:row.id,binding:{current:row},signature:JSON.stringify(row),brandNote:row.brandNote||""};
      row.motion=makingState(item,tasks.get(item.id),!!dto?.a2e?.blocked);
      if(item.status==="queued"&&dto?.a2e?.blocked&&typeof v.openA2e==="function")row.acts=[{label:"看 A2E 页面",cls:"bs sm",go:v.openA2e},...(row.acts||[])];
      row.track=row.track.map((s:any,i:number)=>({...s,cls:row.motion.steps[i]}));
      row.trackLabel=row.track.map((s:any)=>s.l+({done:"好了",now:"在做",wait:"等你",bad:"没成"}[s.cls as string]||"未确认")).join("，");
      if(row.motion.kind==="download"){row.label="正在下载";row.sub=item.message||"做好后自动放进数字人文件夹";}
      if(row.motion.editing){row.label=row.motion.editing.label;row.sub=row.motion.editing.sub;row.subCls="dm-editing-sub";}
      const signature=JSON.stringify(row),binding=bindings.get(row.id)||{current:row};binding.current=row;bindings.set(row.id,binding);active.add(row.id);
      // 牌子对不上的提醒画在这一行下面（11-29），跟着行走，不进动效行本身。
      return {id:row.id,binding,signature,brandNote:row.brandNote||""};
    });
  }
  for(const id of bindings.keys())if(!active.has(id))bindings.delete(id);
}
