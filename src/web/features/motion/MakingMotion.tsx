import {memo,useEffect,useLayoutEffect,useRef,useState} from "react";
import {elapsedProduction,type RowBinding,type MakingStep} from "../../utils/digital-making";
import "../../styles/motion/making-motion.css";

// One IntersectionObserver for every row/card; hidden documents stop clocks too.
const observed=new Map<Element,(visible:boolean)=>void>();
let observer:IntersectionObserver|undefined;
const environmentListeners=new Set<()=>void>();
let listening=false;
const reduced=()=>typeof matchMedia!=="undefined"&&matchMedia("(prefers-reduced-motion: reduce)").matches;
const environment=()=>typeof document==="undefined"||document.hidden?0:reduced()?1:2;
function subscribeEnvironment(fn:()=>void){
  environmentListeners.add(fn);
  if(!listening){listening=true;const notify=()=>environmentListeners.forEach(f=>f());document.addEventListener("visibilitychange",notify);matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",notify);}
  return ()=>{environmentListeners.delete(fn);};
}
type MakingGate={visible:boolean;active:boolean;clockActive:boolean;listeners:Set<()=>void>};
function useMakingGate<T extends HTMLElement>(){
  const ref=useRef<T>(null),store=useRef<MakingGate>();
  const gate=store.current||=( {visible:false,active:false,clockActive:false,listeners:new Set()} );
  useEffect(()=>{
    const element=ref.current;if(!element)return;
    const shot=element.matches('.dm-card-film')?element.closest<HTMLElement>('.shot'):null;
    const batch=element.matches('.dm-batch-progress')?element.closest<HTMLElement>('.batch'):null;
    const sync=()=>{
      const allowed=environment();gate.active=gate.visible&&allowed===2;
      const active=String(gate.active);if(element.dataset.dmActive!==active)element.dataset.dmActive=active;
      if(shot&&shot.dataset.dmActive!==active)shot.dataset.dmActive=active;
      // Only the progress bar controls the batch celebration. Matching :has()
      // against every row's changing active attribute invalidated the batch.
      if(batch&&batch.dataset.dmProgressActive!==active)batch.dataset.dmProgressActive=active;
      const clockActive=gate.visible&&allowed>0;
      if(clockActive!==gate.clockActive){gate.clockActive=clockActive;gate.listeners.forEach(fn=>fn());}
    };
    const visible=(value:boolean)=>{gate.visible=value;sync();};
    const unsubscribe=subscribeEnvironment(sync);sync();
    if(typeof IntersectionObserver==="undefined"){visible(true);return unsubscribe;}
    observer||=new IntersectionObserver(entries=>entries.forEach(e=>observed.get(e.target)?.(e.isIntersecting)),{threshold:0});
    observed.set(element,visible);observer.observe(element);
    return ()=>{observer?.unobserve(element);observed.delete(element);batch?.removeAttribute('data-dm-progress-active');unsubscribe();};
  },[]);
  return {ref,gate};
}
function Check({gold=false}:{gold?:boolean}){return <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.5 6 10.2 11.2 4" fill="none" stroke={gold?"var(--black)":"var(--paper)"} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>;}
function Bars({five=false}:{five?:boolean}){return <span className={five?"dm-wave":"dm-bars"} aria-hidden="true">{Array.from({length:five?5:3},(_,i)=><i key={i}/>)}</span>;}
function Step({label,state}:{label:string;state:MakingStep}){
  const previous=useRef(state),[just,setJust]=useState(false);
  useEffect(()=>{const changed=state==="done"&&previous.current!=="done";previous.current=state;setJust(changed);if(!changed)return;const timer=setTimeout(()=>setJust(false),900);return()=>clearTimeout(timer);},[state]);
  return <span className={"dm-step "+state+(just?" dm-just":"")}><span className="dm-node"><Check/></span><span className="dm-flow"/><span className="dm-fill"/><span>{label}</span></span>;
}
function ProductionTime({since,gate}:{since?:number;gate:MakingGate}){
  const ref=useRef<HTMLSpanElement>(null);
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    const update=()=>{
      clearTimeout(timer);
      const now=Date.now(),text=elapsedProduction(since,now);
      if(ref.current&&ref.current.textContent!==text)ref.current.textContent=text;
      // The label changes on this task's minute boundary, not the wall clock's.
      if(gate.clockActive&&since&&Number.isFinite(since))timer=setTimeout(update,since>now?Math.min(60000,since-now):60000-(now-since)%60000);
    };
    gate.listeners.add(update);update();return()=>{clearTimeout(timer);gate.listeners.delete(update);};
  },[gate,since]);
  return <span ref={ref}>{elapsedProduction(since)}</span>;
}
function EditingHint({text}:{text:string}){
  const phrase="“剪映里”",at=text.indexOf(phrase);
  return at<0?<>{text}</>:<>{text.slice(0,at)}<span className="dm-keep">{phrase}</span>{text.slice(at+phrase.length)}</>;
}
export const MakingRow=memo(function MakingRow({binding:given,row}:{binding?:RowBinding;signature?:string;row?:any}){
  const binding=given||{current:row};
  const r=binding.current,m=r.motion,{ref,gate}=useMakingGate<HTMLDivElement>(),previous=useRef(m?.kind),[change,setChange]=useState(false),[shake,setShake]=useState(false);
  useEffect(()=>{if(previous.current===m?.kind)return;previous.current=m?.kind;setChange(true);setShake(m?.kind==="fail");const timer=setTimeout(()=>{setChange(false);setShake(false);},1100);return()=>clearTimeout(timer);},[m?.kind]);
  const invoke=(index:number)=>binding.current.acts?.[index]?.go();
  return <div ref={ref} className={"row dm-row dm-"+(m?.kind||"queue")+" "+r.rowCls+(shake?" dm-shake":"")} data-dm-id={r.id} data-dm-active="false" onDragOver={e=>e.preventDefault()} onDrop={e=>binding.current.drop?.(e)}>
    <button className={"th dm-thumb "+r.thCls+(r.randomAvatar?" dm-random":"")} type="button" onClick={()=>binding.current.open?.()} aria-label={r.thLabel} title={r.randomAvatar?"到飞影时随机挑一个形象":undefined}>
      {r.randomAvatar?<span className="dm-random-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c5 0 7-12 12-12h3m-4-4 4 4-4 4"/></svg><span>随机</span></span>:<img className="dm-image" src={r.img} alt=""/>}
      {m?.kind==="voice"&&<Bars five/>}{m?.kind==="hifly"&&<span className="dm-scan" aria-hidden="true"/>}
      {m?.kind==="download"&&<span className="dm-download-bar" aria-hidden="true"><i/></span>}
      {m?.made&&!m?.needsPerson&&<span className="dm-tick"><Check gold/></span>}
      {r.hasDur&&<span className="du">{r.dur}</span>}
    </button>
    <div className="tx"><b>{r.product}</b><span>{r.lead}</span></div>
    <div className="track dm-track" aria-label={r.trackLabel}>{r.track.map((s:any,i:number)=><Step key={i} label={s.l} state={s.cls}/>)}</div>
    <div className={"stt dm-status"+(change?" dm-change":"")}>
      <span className={"pill "+(m?.needsPerson?"dm-warning":"")}>{m?.needsPerson?<i className="dm-lamp"/>:m?.kind==="voice"||m?.kind==="hifly"?<Bars/>:m?.kind==="editing"?<i className="dm-film"/>:null}<span className="dm-label">{r.label}</span></span>
      <small className={m?.needsPerson?"warn":r.subCls}>{m?.kind==="hifly"&&m.since?<ProductionTime since={m.since} gate={gate}/>:m?.editing?<EditingHint text={r.sub}/>:r.sub}</small>
      {m?.kind==="download"&&<span className="dm-download-bar dm-download-status" aria-hidden="true"><i/></span>}
    </div>
    <div className="ac">{(r.acts||[]).map((a:any,i:number)=><span key={a.label} title={a.title||undefined}><button className={a.cls} type="button" disabled={!!a.disabled} aria-label={a.ariaLabel} onClick={()=>invoke(i)}>{a.label}</button></span>)}</div>
  </div>;
},(a,b)=>!!a.binding&&a.binding===b.binding&&a.signature===b.signature);

function RollingNumber({value}:{value:number}){
  const previous=useRef(value),[from,setFrom]=useState(value);
  useLayoutEffect(()=>{setFrom(previous.current);previous.current=value;},[value]);
  return <b className="dm-number" aria-label={String(value)}><span key={value} className={from===value?"":"dm-number-roll"} aria-hidden="true">{from!==value&&<i>{from}</i>}<i>{value}</i></span></b>;
}
export function MakingCounts({data,fallback}:{data:any;fallback?:string}){return data?<span className="dm-counts"><RollingNumber value={data.done}/> 篇做好 · <RollingNumber value={data.making}/> 篇在做 · <RollingNumber value={data.wait}/> 篇等你</span>:<span>{fallback}</span>;}
export function MakingBatchProgress({data:input}:{data:any}){
  const data=input||{allDone:false,done:0,making:0,wait:0,segments:[]};
  const {ref}=useMakingGate<HTMLDivElement>(),last=useRef(data.allDone),[celebrate,setCelebrate]=useState(false);
  useEffect(()=>{const changed=data.allDone&&!last.current;last.current=data.allDone;setCelebrate(changed);if(!changed)return;const timer=setTimeout(()=>setCelebrate(false),2100);return()=>clearTimeout(timer);},[data.allDone]);
  useLayoutEffect(()=>{
    const batch=ref.current?.closest<HTMLElement>('.batch');if(!batch)return;
    if(celebrate)batch.dataset.dmCelebrate='true';else delete batch.dataset.dmCelebrate;
    return()=>{delete batch.dataset.dmCelebrate;};
  },[celebrate]);
  return <div ref={ref} className={"dm-batch-progress"+(celebrate?" dm-celebrate":"")} hidden={!input} data-dm-active="false">
    <div className="dm-segments" aria-label={data.done+" 篇做好，"+data.making+" 篇在做，"+data.wait+" 篇等你"}>{data.segments.map((s:any)=><i key={s.id} className={s.cls}/>)}</div>
    {(data.allDone||data.editingSummary)&&<p className="dm-batch-done">{(data.editingDone===undefined||data.editingDone>0)&&<span className="dm-batch-tick"><Check gold/></span>}{data.completionText||data.editingSummary||"这一批数字人都做好了，剪辑进度在工作台看"}</p>}
  </div>;
}

export function MakingCardFilm({card}:{card:any}){
  const {ref,gate}=useMakingGate<HTMLSpanElement>(),making=card.makingStatus==="make",completed=!!card.makingCompleted;
  useEffect(()=>{const shot=ref.current?.closest(".shot");if(!shot)return;shot.setAttribute("data-dm-making",making?"making":completed?"complete":"none");shot.setAttribute("data-dm-active",String(gate.active));return()=>{shot.removeAttribute("data-dm-making");shot.removeAttribute("data-dm-active");};},[making,completed]);
  return <span ref={ref} hidden={!making&&!completed} className={"dm-card-film"+(completed?" dm-card-complete":"")} data-dm-active="false">
    {making?<><span className="dm-card-caption"><i className="dm-film"/>剪辑在做</span><span className="dm-card-line" aria-hidden="true"><i/></span></>:<span className="dm-tick"><Check gold/></span>}
  </span>;
}
