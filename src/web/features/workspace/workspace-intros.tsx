import {api} from '../../utils/api';
import {introDuration} from '../../utils/intro-api';
import {IntroPicker,IntroAttachment} from '../intro/IntroPicker';
import {INTRO_ERRORS,WORKSPACE_INTRO_BATCH_SIZE,introError,type Intro,type IntroContext,type IntroContextResult,type WorkspaceIntroData} from '../../../shared/intro';
import {MEDIA_RENEW_MARGIN,responseMediaExpiry} from '../../../shared/media-expiry';

type Film={id:string;sourceVideoId?:string;accountId?:string|null;product:string;st:string;publishLock?:boolean};
type Summary={key:string;result:IntroContextResult;expiresAt:number};
type RequestRow={videoId:string;repeat?:true;accountId:string|null;overrideId?:string};
type Picker={ids:string[];sheet:boolean;batch:boolean;anchor?:DOMRect;key?:string;choices?:Map<string,Intro[]>;error?:string};
type IntroState={
  summaries:Map<string,Summary>;pending:Map<string,{key:string;input:RequestRow;task:Promise<void>;batch:boolean}>;
  groups:NonNullable<WorkspaceIntroData['groups']>;overrides:Map<string,Intro|null>;invalid:Set<string>;
  visible:string[];queued:boolean;picker?:Picker;
};
const states=new WeakMap<object,IntroState>();
export function introState(c:object){
  let state=states.get(c);
  if(!state){
    state={summaries:new Map(),pending:new Map(),groups:[],overrides:new Map(),invalid:new Set(),visible:[],queued:false};
    states.set(c,state);
  }
  return state;
}
const changed='原开头已失效，请重选或明确不加';
const waiting='开头还在读取，请稍后再试';
const failed='暂时没读到开头，请再试一次';
const introVersion=(c:any):string|undefined=>c.dto?.introVersion;
const draftIntro=(c:any,id:string):{id:string|null}|undefined=>c.state.publishDraftIntros?.[id];
const filmIdentity=(c:any,item:Film)=>JSON.stringify([introVersion(c),item.accountId||null,item.product,item.st,
  c.activeJob?.items?.find((row:any)=>row.video_id===item.id)?.intro_error_code||null]);
const filmKey=(c:any,item:Film)=>JSON.stringify([filmIdentity(c,item),draftIntro(c,item.id)]);
const film=(c:any,id:string):Film|undefined=>c.state.items.find((item:Film)=>item.id===id);
function summary(c:any,item:Film){
  const entry=introState(c).summaries.get(item.id);
  if(entry?.key===filmKey(c,item)&&entry.expiresAt-Date.now()>MEDIA_RENEW_MARGIN)return entry.result;
}
function context(state:IntroContextResult|undefined){
  return state&&'selected' in state?state:undefined;
}
function requestRow(c:any,item:Film):RequestRow{
  const overrideId=(draftIntro(c,item.id)??introState(c).overrides.get(item.id))?.id;
  return {videoId:item.id,...(item.sourceVideoId?{repeat:true}:{}),accountId:item.accountId||null,...(overrideId?{overrideId}:{})};
}
function requestContext(items:RequestRow[],mode:'summary'|'picker'){
  return api<WorkspaceIntroData>('/workspace/intros/context',{method:'POST',body:{mode,items},timeoutMs:8000});
}
function readError(error:unknown){
  const e=error as {code?:string;message?:string};
  return e?.code==='TIMEOUT'?{code:'TIMEOUT',message:failed}:{code:e?.code||'INTRO_READ',message:e?.message||failed};
}
export async function loadWorkspaceIntros(c:any,ids=introState(c).visible,retry=false,priority=false){
  if(document.hidden||c.stopped||introVersion(c)===undefined)return;
  const s=introState(c),items=new Map<string,Film>(c.state.items.map((item:Film)=>[item.id,item]));
  const tasks=new Set<Promise<void>>();
  const needed=[...new Set(ids)].flatMap(id=>{
    const item=items.get(id);
    if(item?.st!=='pub'||item.publishLock||c.rowSaves?.get(id)?.task)return [];
    const key=filmKey(c,item),pending=s.pending.get(id);
    if(!retry&&summary(c,item))return [];
    if(pending?.key===key&&!(priority&&pending.batch)){tasks.add(pending.task);return [];}
    return [{key,input:requestRow(c,item)}];
  });
  type PendingRow=typeof needed[number];
  const accept=(rows:PendingRow[],data?:WorkspaceIntroData,error?:ReturnType<typeof readError>)=>{
    if(c.stopped)return;
    const returned=new Map(data?.items.map(item=>[item.videoId,item]));
    let updated=false;
    for(const {key,input} of rows){
      const id=input.videoId,item=film(c,id);
      if(!item||filmKey(c,item)!==key||s.pending.get(id)?.input!==input||requestRow(c,item).overrideId!==input.overrideId)continue;
      const result=returned.get(id)??{videoId:id,error:error??{code:'INTRO_READ',message:failed}};
      s.summaries.set(id,{key,result,expiresAt:responseMediaExpiry(result)});
      const ctx=context(result);
      if(ctx&&input.overrideId&&!c.dto?.publishDrafts){
        if(ctx.override)s.overrides.set(id,ctx.override);
        else {s.overrides.delete(id);s.invalid.add(id);}
      }
      updated=true;
    }
    if(updated){
      if(data?.groups)s.groups=data.groups;
      c.onChange();
    }
  };
  const fetchRows=(rows:PendingRow[])=>requestContext(rows.map(row=>row.input),'summary');
  const batches:PendingRow[][]=[];
  for(let i=0;i<needed.length;i+=WORKSPACE_INTRO_BATCH_SIZE)batches.push(needed.slice(i,i+WORKSPACE_INTRO_BATCH_SIZE));
  const slots=Array.from({length:4},()=>Promise.resolve());
  for(const [index,rows] of batches.entries()){
    const slot=index%slots.length;
    const task=slots[slot].then(async()=>{
      const relevant=({input}:PendingRow)=>s.pending.get(input.videoId)?.input===input;
      const current=rows.filter(relevant);
      if(!current.length||c.stopped||document.hidden)return;
      try{accept(current,await fetchRows(current));}
      catch(error){
        const e=error as {code?:string;status?:number};
        if(!['TIMEOUT','NETWORK'].includes(e.code||'')&&(e.status||0)<500){accept(current,undefined,readError(error));return;}
        // A broken batch gets one retry per row, so a stuck row can't hold up its neighbours twice.
        const retryRows=current.filter(relevant);
        for(let i=0;i<retryRows.length&&!c.stopped&&!document.hidden;i+=5)await Promise.all(retryRows.slice(i,i+5).map(async row=>{
          if(!relevant(row))return;
          try{accept([row],await fetchRows([row]));}catch(error){accept([row],undefined,readError(error));}
        }));
      }
    }).finally(()=>{
      for(const {input} of rows)if(s.pending.get(input.videoId)?.task===task)s.pending.delete(input.videoId);
    });
    slots[slot]=task;
    for(const {key,input} of rows)s.pending.set(input.videoId,{key,input,task,batch:rows.length>1});
    tasks.add(task);
  }
  await Promise.all(tasks);
}
function queueSummaries(c:any,ids:string[]){
  const s=introState(c);
  s.visible=ids;
  if(!s.queued){
    s.queued=true;
    queueMicrotask(()=>{s.queued=false;void loadWorkspaceIntros(c);});
  }
}
function selection(c:any,item:Film,sheet:boolean):{
  selected:Intro|null|undefined;error?:string;invalid?:boolean;failure?:NonNullable<IntroContext['failure']>;
} {
  const s=introState(c),data=summary(c,item),ctx=context(data);
  if(!ctx)return {selected:undefined,error:data&&'error' in data?data.error.message:undefined};
  if(ctx.failure&&introError(ctx.failure.code))return {selected:null,failure:ctx.failure};
  const draft=sheet&&draftIntro(c,item.id);
  if(draft){
    if(draft.id===null)return {selected:null};
    return ctx.override?{selected:ctx.override}:{selected:null,error:changed,invalid:true};
  }
  if(sheet&&s.overrides.has(item.id))return {selected:s.overrides.get(item.id)??null};
  if((sheet&&s.invalid.has(item.id))||ctx.selectionInvalid)return {selected:null,error:changed,invalid:true};
  return {selected:ctx.selected};
}
export function publishIntro(c:any,item:Film):{introId?:string|null;error?:string} {
  if(introVersion(c)===undefined)return {};
  const resolved=selection(c,item,true);
  if(resolved.error||resolved.selected===undefined)return {error:resolved.error||waiting};
  if(resolved.failure)return {error:'请先换个开头，或选择不加开头'};
  return {introId:resolved.selected?.id??null};
}
async function choose(c:any,ids:string[],i:Intro|null,sheet:boolean){
  if(!ids.length)return;
  const s=introState(c);
  const rows=ids.map(id=>{
    const item=film(c,id),ctx=item&&context(summary(c,item));
    if(!item||!ctx)throw new Error(waiting);
    if(i?.kind==='talent'&&i.talentId!==ctx.talentId)throw new Error(changed);
    return {item,ctx,key:filmIdentity(c,item)};
  });
  const introId=i?.id??null;
  const apply=({item,ctx,key}:typeof rows[number])=>{
    const current=film(c,item.id);
    if(!current||filmIdentity(c,current)!==key)return;
    s.pending.delete(item.id);
    s.invalid.delete(item.id);
    if(sheet&&!c.dto?.publishDrafts)s.overrides.set(item.id,i);
    else s.overrides.delete(item.id);
    const result={...ctx,failure:null,...(sheet?{override:i}:{selected:i,explicit:true,selectionInvalid:false})};
    s.summaries.set(item.id,{key:filmKey(c,current),result,expiresAt:responseMediaExpiry(result)});
  };
  try{
    for(const row of rows){
      if(!row.ctx.failure)continue;
      await api('/workspace/publish-records/'+row.ctx.failure.publicationId+'/intro',{method:'PATCH',body:{introId}});
      if(!sheet)apply(row);
    }
    const remaining=rows.filter(({ctx})=>!ctx.failure);
    if(sheet){
      await c.savePublishDraftIntros?.(ids,introId);
      rows.forEach(apply);
      return;
    }
    for(let offset=0;offset<remaining.length;offset+=2000){
      const batch=remaining.slice(offset,offset+2000);
      const items=batch.map(({item})=>({videoId:item.id,introId,accountId:item.accountId||null}));
      await api('/workspace/intros/selection',{method:'PATCH',body:{items}});
      batch.forEach(apply);
    }
  }finally{
    c.onChange();
  }
}
export function renderWorkspaceIntros(c:any,v:any){
  const s=introState(c);if(introVersion(c)===undefined)return;
  const itemsById=new Map<string,any>(c.state.items.map((item:any)=>[item.id,item]));
  const sheetIds:string[]=(v.rows||[]).map((row:any)=>row.id);
  const dayIds:string[]=(v.cards||[]).filter((card:any)=>!card.draftDayHidden).map((card:any)=>card.id);
  queueSummaries(c,[...(c.state.sheet==='publish'?[...sheetIds,...(v.runRows||[]).map((row:any)=>row.id)]:dayIds),c.state.pvId].filter(Boolean));
  const info=(id:string)=>{const item=itemsById.get(id);return item&&summary(c,item);};
  const readyContext=(id:string)=>context(info(id));
  const resolve=(id:string,sheet:boolean)=>{
    const item=itemsById.get(id);
    return item?selection(c,item,sheet):{selected:undefined};
  };
  const selected=(id:string,sheet:boolean)=>resolve(id,sheet).selected;
  const skipFixed=(ids:string[])=>{
    const skipped=ids.filter(id=>readyContext(id)?.fixedIntro);
    if(skipped.length){
      const names=skipped.map(id=>readyContext(id)?.talent?.name||itemsById.get(id)?.displayName||'这条');
      c.say([...new Set(names)].join('、')+'已带固定开头，没加',false,true);
    }
    return ids.filter(id=>!skipped.includes(id));
  };
  const open=(ids:string[],sheet:boolean,batch=false)=>(e?:any)=>{
    e?.stopPropagation();
    if(!ids.length)return;
    if(batch&&ids.every(id=>readyContext(id)?.fixedIntro)){skipFixed(ids);return;}
    s.picker={ids,sheet,batch,anchor:e?.currentTarget?.getBoundingClientRect()};c.onChange();
    void loadWorkspaceIntros(c,ids,false,!batch);
  };
  const save=(ids:string[],i:Intro|null,sheet:boolean)=>void c.act(()=>choose(c,ids,i,sheet));
  const error=(id:string,mode:'cover'|'row',sheet=mode==='row')=>{
    const state=resolve(id,sheet);
    if(state.error)return <span className={'intro-scope intro-inline intro-failure '+(sheet?'intro-row-failure':'intro-cover-failure')}>
      <span className="why"><b>{state.error}</b><span className="wb">
        {state.invalid?<><button onClick={open([id],sheet)}>换个开头</button><button onClick={e=>{e.stopPropagation();save([id],null,sheet);}}>不加开头</button></>:
          <button onClick={e=>{e.stopPropagation();void loadWorkspaceIntros(c,[id],true);}}>再试一次</button>}
      </span></span>
    </span>;
    const f=state.failure;if(!f||!introError(f.code))return null;
    return <span className={'intro-scope intro-inline intro-failure '+(mode==='cover'?'intro-cover-failure':'intro-row-failure')}>{mode==='cover'&&<span className="miss">没拼成</span>}<span className="why"><b>{mode==='row'?'没发 · ':''}{f.message||INTRO_ERRORS[f.code]}</b><small>{f.name}</small><span className="wb"><button onClick={open([id],mode==='row')}>换个开头</button><button onClick={e=>{e.stopPropagation();save([id],null,mode==='row');}}>{mode==='row'?'不加开头发':'不加开头'}</button></span></span></span>;
  };
  for(const card of v.cards||[]){const item=itemsById.get(card.id);if(item?.st!=='pub'||item.publishLock)continue;const ctx=readyContext(item.id),i=selected(item.id,false);
    card.introOverlay=<>{error(item.id,'cover')||<IntroAttachment selected={i} fixed={ctx?.fixedIntro} filmDuration={item.dur} pick={open([item.id],false)}/>}</>;card.hasIntro=!!i;
    if(i)card.dur=introDuration(i.durationMs)+'+'+item.dur;
  }
  v.introHeader=<span className="intro-scope intro-inline intro-column-heading"><span>开头</span></span>;
  v.introEnabled=true;
  for(const row of v.rows||[]){const item=itemsById.get(row.id);if(!item)continue;const ctx=readyContext(item.id),i=selected(item.id,true);
    row.introCell=error(item.id,'row')||<IntroAttachment mode="row" remove={()=>save([item.id],null,true)} selected={i} fixed={ctx?.fixedIntro} pick={open([item.id],true)} disabled={!!item.publishLock}/>;
    row.introPair=i?<span className="intro-pair"><img className="f" src={row.img}/><img className="o" src={i.coverUrl||undefined}/></span>:null;row.hasIntro=!!i;row.introNote=i?'前面加 '+Math.round(i.durationMs/1000)+' 秒':'';
  }
  const ids:string[]=c.state.items.filter((i:any)=>i.sel&&i.st==='pub'&&!i.publishLock).map((i:any)=>i.id);
  v.introBatch=<span className="intro-scope intro-inline intro-batch"><button onClick={open(ids,ids.some(id=>!!itemsById.get(id)?.sourceVideoId),true)}>换成同一个</button></span>;
  const pv=itemsById.get(c.state.pvId),pi=pv&&selected(pv.id,false);
  if(pv?.st==='pub'&&v.pv){
    v.pv.intro=pi;v.pv.filmDuration=pv.dur;
    v.pv.introDetail=error(pv.id,'row',false)||<span className="intro-scope intro-inline intro-detail"><IntroAttachment mode="detail" selected={pi} fixed={readyContext(pv.id)?.fixedIntro} pick={open([pv.id],false)}/>{pi&&<button className="intro-remove" onClick={()=>save([pv.id],null,false)}>去掉</button>}</span>;
  }
  if(s.picker){
    const p=s.picker,contexts=p.ids.map(readyContext);
    const targets=p.ids.filter(id=>!p.batch||!readyContext(id)?.fixedIntro);
    const primary=readyContext(targets[0]||p.ids[0]);
    const key=JSON.stringify(p.ids.map(id=>{const item=itemsById.get(id);return item&&filmKey(c,item);}));
    if(p.key!==key){p.key=key;p.choices=undefined;p.error=undefined;}
    const summaryError=p.ids.map(info).find(data=>data&&'error' in data)?.error?.message;
    if(contexts.every(Boolean)&&!p.choices&&!p.error){
      p.choices=new Map();
      const pending=p.choices;
      const requested=targets.map(id=>requestRow(c,itemsById.get(id)));
      const batches:RequestRow[][]=[];
      for(let i=0;i<requested.length;i+=WORKSPACE_INTRO_BATCH_SIZE)batches.push(requested.slice(i,i+WORKSPACE_INTRO_BATCH_SIZE));
      queueMicrotask(()=>void Promise.all(batches.map(items=>requestContext(items,'picker'))).then(data=>{
        if(c.stopped||s.picker!==p||p.choices!==pending)return;
        for(const result of data.flatMap(d=>d.items)){
          if('error' in result)p.error=result.error.message;
          else pending.set(result.videoId,result.choices||[]);
        }
        c.onChange();
      },error=>{
        if(c.stopped||s.picker!==p||p.choices!==pending)return;
        p.error=readError(error).message;c.onChange();
      }));
    }
    const ready=contexts.every(Boolean)&&targets.every(id=>p.choices?.has(id))&&!p.error;
    const mixed=p.batch&&new Set(targets.map(id=>readyContext(id)?.talentId??null)).size>1;
    const allowed=targets.map(id=>new Set(p.choices?.get(id)?.map(i=>i.id)));
    const choices=(p.choices?.get(targets[0])||[]).filter(i=>ready&&allowed.every(ids=>ids.has(i.id))&&(!mixed||i.kind!=='talent'));
    const current=targets.length?selected(targets[0],p.sheet):null;
    const active=current&&targets.every(id=>selected(id,p.sheet)?.id===current.id)?current:null;
    const recommended=primary?.suggestion;
    const groupId=active?.groupId||(recommended&&choices.some(i=>i.id===recommended.id)?recommended.groupId:null)||c.user.groupId||'';
    v.introDialog=<IntroPicker product={primary?.product||''} choices={choices} groups={s.groups} groupId={groupId} talent={mixed?null:primary?.talent??null} mixed={mixed} fixed={!p.batch&&!!primary?.fixedIntro} fixedUnknown={!p.batch&&primary?.fixedIntroKnown===false} count={targets.length} ready={ready} selected={active?.id} theme={c.props.theme} anchor={p.anchor}
      readError={summaryError||p.error} onRetry={()=>{p.choices=undefined;p.error=undefined;void loadWorkspaceIntros(c,p.ids,true);c.onChange();}}
      onPick={async i=>choose(c,p.batch?skipFixed(p.ids):targets,i,p.sheet)} onClose={()=>{s.picker=undefined;c.onChange();}}/>;
  }
  for(const row of v.runRows||[]){
    const item=itemsById.get(row.id),choice=item&&selected(item.id,true),jobItem=c.activeJob?.items?.find((i:any)=>i.video_id===row.id);
    const introId=jobItem&&('intro' in jobItem||'intro_id' in jobItem)?jobItem.intro?.id||jobItem.intro_id||null:choice?.id;
    const previous=context(s.summaries.get(row.id)?.result);
    const intro=[choice,previous?.selected,previous?.suggestion,s.overrides.get(row.id)].find(i=>i?.id===introId);
    row.introPair=intro?<span className="intro-pair"><img className="f" src={row.img}/><img className="o" src={intro.coverUrl||undefined}/></span>:null;
    const stage=c.state.run?.introProgress?.[row.id];if(stage!==undefined){row.whenText='拼开头…';row.msg='';row.hasMsg=false;row.introProgress=<span className="intro-splice-progress" role="progressbar" aria-label="拼开头" aria-valuenow={stage} aria-valuemin={0} aria-valuemax={100}><i style={{transform:'scaleX('+stage/100+')'}}/></span>;}row.introFailure=error(row.id,'row');
  }
}
