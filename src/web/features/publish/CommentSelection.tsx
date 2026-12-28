import {CoverImage} from '../../components/CoverImage';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {commentSelectionMessage,type CommentSelectionRow} from '../../../shared/publish/comment-selection';
import {bridge} from '../../utils/bridge';
import {localSelection,selectionProblems,type SelectionFilm} from '../../utils/comment-selection-state';
import '../../styles/publish/comment-selection.css';

const ease='cubic-bezier(.16,1,.3,1)';
const moving=()=>!matchMedia('(prefers-reduced-motion: reduce)').matches&&!document.hidden;
function animate(el:Element|null,frames:Keyframe[],duration:number,delay=0,easing=ease,fill:FillMode='backwards'){
  if(!el||!moving())return undefined;
  return el.animate(frames,{duration,delay,easing,fill});
}
export function SelectionIcon({kind='ok',large=false}:{kind?:string;large?:boolean}){
  if(large)return <svg className="cs-icon" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="20" fill="var(--gold)"/><circle cx="22" cy="22" r="16.3" fill="none" stroke="var(--on-gold)" strokeOpacity=".35" strokeWidth="1" strokeDasharray="2 2.4"/><path d="M14 22.6l5.3 5.3L30.6 16.2" fill="none" stroke="var(--on-gold)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/></svg>;
  return <svg className={'cs-icon '+(kind==='busy'?'cs-spin':'')} viewBox="0 0 16 16" aria-hidden="true">
    {kind==='ok'?<><circle cx="8" cy="8" r="7" fill="var(--gold)"/><path d="M4.8 8.3l2.1 2.1 4.3-4.6" fill="none" stroke="var(--on-gold)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></>:kind==='busy'?<><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.8"/><path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></>:kind==='bad'?<><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.3v4.5" stroke="var(--sheet)" strokeWidth="1.8" strokeLinecap="round"/><circle cx="8" cy="11.4" r="1.05" fill="var(--sheet)"/></>:kind==='warn'?<><path d="M2 5.2V2h3.2M10.8 2H14v3.2M14 10.8V14h-3.2M5.2 14H2v-3.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><rect x="5.4" y="5.4" width="5.2" height="5.2" rx="1" fill="currentColor"/></>:<><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.4"/>{kind==='mute'?<path d="M4.2 11.8l7.6-7.6" stroke="currentColor" strokeWidth="1.4"/>:<><line className="cs-hand" x1="8" y1="8" x2="8" y2="4.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/><line x1="8" y1="8" x2="10.5" y2="8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></>}</>}
  </svg>;
}
function stamp(host:HTMLElement,big=false,delay=120){
  animate(host.querySelector('.cs-icon'),[{transform:`scale(${big?2.4:2.1}) rotate(${big?-24:-20}deg)`,opacity:0},{transform:`scale(${big?.88:.86}) rotate(0)`,opacity:1,offset:.55},{transform:'scale(1)',opacity:1}],big?560:500,delay,'cubic-bezier(.3,1.3,.5,1)');
  for(const [i,ring] of host.querySelectorAll('.cs-ring').entries())animate(ring,[{transform:'scale(.4)',opacity:0},{transform:'scale(.9)',opacity:.95,offset:.22},{transform:'scale(2.7)',opacity:0}],720,delay+180+i*180,'cubic-bezier(.2,.8,.3,1)');
}
export function selectionWash(host:Element|null){
  animate(host?.querySelector(':scope > .cs-wash')??null,[{opacity:0},{opacity:1,offset:.18},{opacity:0}],1600,0,'ease-out');
}
export function FlipText({value,children,className='',onShown,initialMotion=true}:{value:string;children:ReactNode;className?:string;onShown?:()=>void;initialMotion?:boolean}){
  const [shown,setShown]=useState(value);
  const ref=useRef<HTMLSpanElement>(null),rendered=useRef(children),prior=useRef<string>(),shownCallback=useRef(onShown);
  // Freeze the old value's latest rendered content while it flips out.
  if(shown===value)rendered.current=children;
  shownCallback.current=onShown;
  useLayoutEffect(()=>{
    if(shown===value)return;
    let active=true;
    // Hold the flipped-away pose until React swaps the text; without it the old
    // text springs back for one frame before the new one flips in.
    const out=animate(ref.current,[{transform:'rotateX(0)',opacity:1},{transform:'rotateX(88deg)',opacity:.1}],170,0,'cubic-bezier(.55,0,.9,.45)','both');
    if(out)void out.finished.catch(()=>{}).then(()=>{if(active)setShown(value);});
    else setShown(value);
    return()=>{active=false;out?.cancel();};
  },[value,shown]);
  useLayoutEffect(()=>{
    const a=prior.current!==undefined||initialMotion?animate(ref.current,[{transform:'rotateX(-88deg)',opacity:.1},{transform:'rotateX(0)',opacity:1}],380,0,'cubic-bezier(.2,1.25,.4,1)'):undefined;
    if(prior.current!==undefined&&prior.current!==shown)shownCallback.current?.();
    prior.current=shown;
    return()=>a?.cancel();
  },[shown]);
  return <span className={'cs-flip '+className} ref={ref}>{rendered.current}</span>;
}
export function SelectionStatus({row,animateOnAppear=false}:{row?:CommentSelectionRow;animateOnAppear?:boolean}){
  const ref=useRef<HTMLDivElement>(null);
  const kind=!row?'':row.status==='opened'?'ok':row.running?'busy':row.reason==='unsupported'?'mute':row.status==='waiting'&&row.reason==='login'?'warn':row.status==='failed'?'bad':'wait';
  const text=row?commentSelectionMessage(row):'',key=kind+text,previous=useRef(key);
  const reveal=()=>{
    const host=ref.current;if(!host)return;
    if(kind==='ok'){stamp(host);selectionWash(host.closest('.cs-publish-row,.row,.cs-film-host')??null);}
    if(kind==='bad')animate(host.querySelector('.cs-icon'),[{transform:'scale(1)'},{transform:'scale(1.4)'},{transform:'scale(1)'}],460,220,'cubic-bezier(.3,1.6,.5,1)');
  };
  useLayoutEffect(()=>{if(!previous.current&&key&&animateOnAppear)reveal();previous.current=key;},[key]);
  if(!row)return null;
  return <div className="csline" ref={ref} aria-live="polite" data-selection-status={kind}>
    <FlipText value={key} onShown={reveal} initialMotion={animateOnAppear}><span className={'csA '+kind}><span className="cs-seal"><SelectionIcon kind={kind}/><span className="cs-ring"/></span><span>{text}</span></span></FlipText>
  </div>;
}
export function RollingNumber({value}:{value:number}){
  const ref=useRef<HTMLSpanElement>(null),prior=useRef<number>(),motions=useRef(new Set<Animation>());
  useLayoutEffect(()=>{
    const el=ref.current!,before=prior.current;
    if(value===before)return;
    prior.current=value;
    const next=document.createElement('span');next.className='cs-digit-layer';next.textContent=String(value);next.setAttribute('aria-hidden','true');
    const old=el.lastElementChild;
    if(before===undefined||!moving()){el.replaceChildren(next);return;}
    el.append(next);
    const up=value<before;
    const track=(element:Element,frames:Keyframe[],remove=false)=>{
      const a=element.animate(frames,{duration:420,easing:ease,fill:remove?'forwards':'none'});
      motions.current.add(a);
      void a.finished.catch(()=>{}).then(()=>{motions.current.delete(a);if(remove)element.remove();});
    };
    if(old)track(old,[{transform:'translateY(0)'},{transform:`translateY(${up?-100:100}%)`}],true);
    track(next,[{transform:`translateY(${up?100:-100}%)`},{transform:'translateY(0)'}]);
  },[value]);
  useLayoutEffect(()=>()=>{motions.current.forEach(a=>a.cancel());motions.current.clear();},[]);
  return <span className="cs-digit" aria-label={String(value)} ref={ref}/>;
}
export function useRecentCommentSelection(){
  const [rows,setRows]=useState<CommentSelectionRow[]>([]),[pending,setPending]=useState<Record<string,'scan'|'retry'>>({}),[error,setError]=useState('');
  // The first async snapshot supplies initial content; later snapshots can animate changes.
  const [revision,setRevision]=useState(0);
  const host=bridge(new URLSearchParams(location.search).get('mock')==='1');
  const selection=host?.commentSelection,epoch=useRef(0),locks=useRef(new Set<string>()),alive=useRef(false);
  const refresh=useCallback(async()=>{
    const serial=++epoch.current;
    if(!selection){setRows([]);return;}
    try{const result=await selection.getState({recent:true});if(alive.current&&serial===epoch.current){setRows(result.rows||[]);setRevision(n=>n+1);}}catch{/* A disconnected host keeps its last known state. */}
  },[selection]);
  useEffect(()=>{alive.current=true;void refresh();const unsubscribe=host?.onEvent?.(e=>{if(e.type==='comment_selection_changed')void refresh();});return()=>{alive.current=false;epoch.current++;unsubscribe?.();};},[host,refresh]);
  const act=async(row:CommentSelectionRow,kind:'scan'|'retry')=>{
    if(!selection||locks.current.has(row.publicationId))return;
    locks.current.add(row.publicationId);setPending(p=>({...p,[row.publicationId]:kind}));setError('');
    try{if(kind==='scan')await selection.scan?.({publicationId:row.publicationId});else await selection.retry({publicationId:row.publicationId});await refresh();}
    catch(e){if(alive.current)setError(e instanceof Error?e.message:'暂时没能打开，请再试一次');}
    finally{locks.current.delete(row.publicationId);if(alive.current)setPending(p=>{const next={...p};delete next[row.publicationId];return next;});}
  };
  return {rows,revision,pending,error,canScan:typeof selection?.scan==='function',act};
}
export type RecentSelection=ReturnType<typeof useRecentCommentSelection>;
export function SelectionTodo({selection,films,openingLogin,loginMessage,reveal}:{selection:RecentSelection;films:SelectionFilm[];openingLogin?:boolean;loginMessage?:string;reveal:(film:SelectionFilm)=>void}){
  const problems=selectionProblems(selection.rows,films),count=problems.length;
  const lastProblems=useRef(problems);if(count)lastProblems.current=problems;
  const [open,setOpen]=useState(false),[done,setDone]=useState(false),[visible,setVisible]=useState(false);
  const had=useRef(false),wrap=useRef<HTMLDivElement>(null),container=useRef<HTMLDivElement>(null),lastOpen=useRef(false);
  const doneSeal=useCallback((el:HTMLSpanElement|null)=>{if(el)stamp(el,false,0);},[]);
  useEffect(()=>{
    if(count){had.current=true;setVisible(true);setDone(false);return;}
    if(!had.current)return;
    setDone(true);setOpen(false);
    let collapse:Animation|undefined;
    const timer=setTimeout(()=>{
      const el=container.current;
      collapse=el?animate(el,[{height:el.offsetHeight+'px',opacity:1},{height:'0px',opacity:0}],380):undefined;
      const hide=()=>{setVisible(false);had.current=false;};
      if(collapse)void collapse.finished.then(hide,()=>{});else hide();
    },moving()?2450:0);
    return()=>{clearTimeout(timer);collapse?.cancel();};
  },[count]);
  useLayoutEffect(()=>{
    const el=wrap.current;if(!el||open===lastOpen.current)return;
    lastOpen.current=open;el.hidden=false;
    const h=el.scrollHeight;
    const a=animate(el,open?[{height:'0px',clipPath:'inset(0 0 100% 0)'},{height:h+'px',clipPath:'inset(0)'}]:[{height:h+'px',clipPath:'inset(0)'},{height:'0px',clipPath:'inset(0 0 100% 0)'}],open?480:380);
    if(open)el.querySelectorAll('.cs-todo-item').forEach((item,i)=>animate(item,[{opacity:0,transform:'translateY(-8px)'},{opacity:1,transform:'translateY(0)'}],400,120+i*70));
    if(a)void a.finished.catch(()=>{}).then(()=>{if(!open)el.hidden=true;});else el.hidden=!open;
    return()=>a?.cancel();
  },[open]);
  if(!count&&!visible)return null;
  const login=problems.filter(r=>r.status==='waiting'&&r.reason==='login').length,failed=count-login;
  const title=<>{failed>0&&<><RollingNumber value={failed}/> 条没开成</>}{!!failed&&!!login&&'、'}{login>0&&<><RollingNumber value={login}/> 条要扫码</>}</>;
  return <div className="cs-todo" ref={container}>
    <div className="todo">{done?<span className="cs-todo-spacer" aria-hidden="true"/>:<i className="w"/>}<p><b><FlipText value={done?'done':`${!!failed}:${!!login}`}>
      {done?<span ref={doneSeal} className="cs-todo-seal"><span className="cs-seal"><SelectionIcon/><span className="cs-ring"/></span>精选评论都开好了</span>:<>精选评论：{title}</>}
    </FlipText></b>{!done&&<small>点开看是哪几条，在这里就能处理</small>}</p>{!done&&<button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起':'看是哪几条'}</button>}</div>
    <div className="cs-todo-wrap" ref={wrap} hidden={!open&&lastOpen.current===false}>
      {(count?problems:lastProblems.current).map(row=>{const film=films.find(f=>localSelection(f,[row])),pending=selection.pending[row.publicationId],isLogin=row.status==='waiting'&&row.reason==='login';
        const opening=pending==='scan'||!!openingLogin&&isLogin;
        return <div key={row.publicationId} className="cs-todo-item">
          <button type="button" className="cs-todo-target" disabled={!film} onClick={()=>film&&reveal(film)}>{film?.coverUrl&&<CoverImage src={film.coverUrl} alt=""/>}<span><b>{row.name}</b><small><i className={isLogin?'warn':'bad'}/>{row.account} · {commentSelectionMessage({...row,running:false})}</small></span></button>
          {opening?<span className="cs-todo-busy" role="status"><SelectionIcon kind="busy"/>{loginMessage||'正在打开扫码窗口…'}</span>:row.running||pending?<span className="cs-todo-busy" role="status"><SelectionIcon kind="busy"/>正在开…</span>:isLogin&&!selection.canScan?<small>到视频数据页点「再拿一次」后扫码</small>:<button type="button" onClick={()=>void selection.act(row,isLogin?'scan':'retry')}>{isLogin?'去扫码':'再试一次'}</button>}
        </div>;
      })}
    </div>
    {selection.error&&<p className="cs-error" role="alert">{selection.error}</p>}
  </div>;
}

export type PublishSelectionRow={introPair?:ReactNode;introProgress?:ReactNode;introFailure?:ReactNode;id:string;displayName?:string;product:string;img?:string;account:string;when:string;label:string;msg?:string;confirmAbsent?:()=>void;captureNote?:string;result?:string;status?:string;whenText?:string;selection?:CommentSelectionRow;orig?:boolean;commentSelection?:boolean;lastOriginal?:string;lastCommentSelection?:string};
function PublishRow({row,enabled}:{row:PublishSelectionRow;enabled:boolean}){
  const ref=useRef<HTMLDivElement>(null),previous=useRef<string>(),status=row.status||'';
  const successful=['published','scheduled'].includes(row.result||'');
  const eligible=successful&&status==='ok'&&!!row.commentSelection;
  const [selectionReady,setSelectionReady]=useState(false);
  useEffect(()=>{
    if(!eligible){setSelectionReady(false);return;}
    const timer=setTimeout(()=>setSelectionReady(true),moving()?850:0);
    return()=>clearTimeout(timer);
  },[eligible]);
  useLayoutEffect(()=>{
    const el=ref.current;if(!el)return;
    const line=el.querySelector<HTMLElement>('.cs-progress')!,fill=line.querySelector('b')!,head=line.querySelector('i')!;
    const motions:Animation[]=[];const add=(a?:Animation)=>{if(a)motions.push(a);};
    const successful=['published','scheduled'].includes(row.result||'');
    if(status==='sending'){
      line.style.opacity='1';
      add(animate(fill,[{transform:'scaleX(0)'},{transform:'scaleX(.84)'}],1150,0,'cubic-bezier(.2,.7,.3,1)'));
      add(animate(head,[{transform:'translateX(0)',opacity:0},{opacity:1,offset:.1},{transform:`translateX(${el.clientWidth*.84}px)`,opacity:1}],1150,0,'cubic-bezier(.2,.7,.3,1)'));
      fill.style.transform='scaleX(.84)';head.style.transform=`translateX(${el.clientWidth*.84}px)`;
    }else if(status==='failed'){
      line.style.opacity='0';
      add(animate(line,[{opacity:1},{opacity:0}],300));
    }else if(previous.current!==undefined&&successful&&status==='ok'){
      line.style.opacity='1';
      add(animate(fill,[{transform:'scaleX(.84)'},{transform:'scaleX(1)'}],260,0,'cubic-bezier(.4,0,.2,1)'));
      fill.style.transform='scaleX(1)';
      add(animate(head,[{transform:`translateX(${el.clientWidth*.84}px) scale(1)`,opacity:1},{transform:`translateX(${el.clientWidth}px) scale(1)`,opacity:1,offset:.45},{transform:`translateX(${el.clientWidth}px) scale(2.4)`,opacity:0}],620,0,'cubic-bezier(.4,0,.2,1)'));
      head.style.opacity='0';line.style.opacity='0';
      add(animate(line,[{opacity:1},{opacity:0}],700,640));
      selectionWash(el);
      add(animate(el.querySelector('.cs-gloss'),[{transform:'translateX(-120%)',opacity:0},{opacity:1,offset:.3},{transform:'translateX(140%)',opacity:0}],800,0,'cubic-bezier(.4,0,.2,1)'));
    }else line.style.opacity='0';
    previous.current=status;return()=>motions.forEach(a=>a.cancel());
  },[status,row.result]);
  const timeRevealed=()=>{
    const host=ref.current;if(!host)return;
    if(status==='failed')animate(host.querySelector('.cs-publish-time .cs-icon'),[{transform:'scale(1)'},{transform:'scale(1.4)'},{transform:'scale(1)'}],460,0,'cubic-bezier(.3,1.6,.5,1)');
    else if(row.result==='published'){const seal=host.querySelector<HTMLElement>('.cs-publish-time .cs-seal');if(seal)stamp(seal,false,120);}
  };
  return <div className="cs-publish-row" data-video-id={row.id} data-intro={!!row.introPair} data-publish-status={status==='ok'?row.result:status} ref={ref}>
    <i className="cs-wash"/><span className="cs-cover">{row.introPair||(row.img&&<CoverImage src={row.img} alt=""/>)}<i className="cs-gloss"/></span>
    <div className="cs-publish-name"><b>{row.displayName||row.product}</b><small>{row.account}</small>{row.captureNote&&<small className="cs-publication-id">{row.captureNote}</small>}<SelectionStatus row={eligible&&selectionReady?row.selection:undefined} animateOnAppear/>{row.msg&&<small className="cs-error">{row.msg}</small>}</div>
    <div className="cs-switches">{row.confirmAbsent&&<button type="button" className="bs sm" onClick={row.confirmAbsent}>视频号上没有，重发</button>}<button type="button" className="cs-toggle" aria-label="原创" aria-pressed={!!row.orig} disabled><i/>原创</button>{enabled&&<button type="button" className="cs-toggle" aria-label="精选评论" aria-pressed={!!row.commentSelection} disabled><i/>精选评论</button>}</div>
    <div className="cs-publish-time"><FlipText value={(row.result||status)+row.whenText} onShown={timeRevealed}><span className={status==='failed'?'cs-publish-failed':row.result==='published'?'cs-published':successful?'cs-scheduled':''}>{status==='failed'?<SelectionIcon kind="bad"/>:row.result==='published'?<span className="cs-seal"><SelectionIcon/><span className="cs-ring"/></span>:row.result==='scheduled'?<SelectionIcon kind="wait"/>:null}{status==='failed'?'没发出去':row.whenText||row.label}</span></FlipText></div>
    {row.introProgress}{row.introFailure}<div className="cs-progress"><b/><i/></div>
  </div>;
}
export function SelectionPublishRows({rows=[],enabled=false}:{rows?:PublishSelectionRow[];enabled?:boolean}){
  return <div className="cs-publish-list">{rows.map(row=><PublishRow row={row} enabled={enabled} key={row.id}/>)}</div>;
}
export function SelectionCompletion({rows=[],finished,onFinish}:{rows?:PublishSelectionRow[];finished?:number;onFinish:()=>void}){
  const ref=useRef<HTMLDivElement>(null),[count,setCount]=useState(0);
  const good=rows.filter(r=>r.result==='published'||r.result==='scheduled'),failed=rows.length-good.length,published=good.filter(r=>r.result==='published').length;
  const scheduled=good.filter(r=>r.result==='scheduled');
  useLayoutEffect(()=>{
    if(!finished||failed||!ref.current)return;const el=ref.current,timers:ReturnType<typeof setTimeout>[]=[];
    const seal=el.querySelector<HTMLElement>('.cs-finish-seal');
    if(!moving()){setCount(good.length);if(seal)seal.style.opacity='';return;}
    if(seal)seal.style.opacity='0';
    const reveal=animate(el,[{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0)'}],780,0,'cubic-bezier(.65,0,.25,1)');
    const edge=animate(el.querySelector('.cs-edge'),[{transform:'translateX(0)',opacity:0},{opacity:1,offset:.08},{opacity:1,offset:.9},{transform:`translateX(${el.clientWidth}px)`,opacity:0}],780,0,'cubic-bezier(.65,0,.25,1)');
    const steps=Math.min(good.length,40);for(let n=1;n<=steps;n++)timers.push(setTimeout(()=>setCount(Math.round(good.length*n/steps)),351+n*120));
    timers.push(setTimeout(()=>{if(seal)seal.style.opacity='';stamp(el,true,0);const sheet=el.closest('.sheet');animate(sheet?.querySelector('.cs-sheet-scan')??null,[{transform:'translateY(-60%)',opacity:0},{opacity:1,offset:.15},{opacity:1,offset:.8},{transform:'translateY(60%)',opacity:0}],1300,300,'cubic-bezier(.45,0,.2,1)');},351+steps*120+420));
    return()=>{timers.forEach(clearTimeout);reveal?.cancel();edge?.cancel();};
  },[finished,good.length,failed]);
  if(!finished||failed)return null;
  const times=[...new Set(scheduled.map(r=>r.whenText?.replace(' 定时 · 已排上','')).filter(Boolean))];
  return <div className="cs-finish" ref={ref} role="status"><i className="cs-edge"/><div className="cs-finish-left"><span className="cs-finish-number"><RollingNumber value={count}/></span><div><b>{scheduled.length?'条都确认好了':'条都发出去了'}</b><small>{published} 条已经发出{scheduled.length>0&&` · ${scheduled.length} 条${times.length===1?' '+times[0]:''} 定时发`}</small></div></div><span className="cs-finish-seal"><SelectionIcon large/><span className="cs-ring"/><span className="cs-ring"/></span><button type="button" onClick={onFinish}>好的</button></div>;
}
