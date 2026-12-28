import {perfFramePage,perfPageBegin,perfReady} from '../../utils/perf';
import {createPortal} from 'react-dom';
import {useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {pmEase} from '../../utils/page-motion-state';
import '../../styles/motion/page-motion.css';
import {useSegmentSliders} from '../overview/SegmentSlider';
import {useDataMotion} from '../data/DataMotion';
import {LoginArrivalContext} from '../auth/LoginDoor';
import {AliveLayer,AliveTicker,useAliveMotion,aliveNumber,type AliveRecord} from '../data/AliveMotion';
import {useOffscreenPaint} from '../../hooks/offscreen-paint';
import {useMotionPreference} from '../../hooks/motion-preference';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const canMove = () => !document.hidden && !reduced();
const frames = {
  enter: [{opacity:0,transform:'translateY(18px) scale(.94)'},{opacity:1,transform:'none'}],
  drop: [{opacity:0,transform:'translateY(-14px)'},{opacity:1,transform:'none'}],
  change: [{backgroundColor:'var(--gold-soft)'},{backgroundColor:'transparent'}],
  failed: [{transform:'translateX(0)'},{transform:'translateX(-5px)'},{transform:'translateX(4px)'},{transform:'translateX(-2px)'},{transform:'none'}],
  grow: [{transform:'scaleY(0)'},{transform:'scaleY(1)'}],
} as const;
export function play(el: HTMLElement | SVGElement, keyframes: Keyframe[], duration: number, delay=0, easing=pmEase, fill:FillMode="backwards") {
  if (!canMove()) return;
  const animation=el.animate(keyframes,{duration,delay,easing,fill});
  animation.addEventListener('finish',()=>animation.cancel(),{once:true});
  el.dataset.pmAnimation=String(Number(el.dataset.pmAnimation||0)+1);
  return animation;
}

// A new roll replaces the one still finishing on the same element (the digit has already changed,
// so the new roll covers the old one's last frames anyway). Left running, the two overlapped
// whenever a busy page delayed a tick (the header clock rolls a 900ms digit every second), and
// Chromium cannot put the second one on the compositor: the clock then ticked the main thread
// every frame while the publish sheet scrolled.
const lastRoll=new WeakMap<Element,Animation>();
function roll(el:HTMLElement,keyframes:Keyframe[],duration:number){
  lastRoll.get(el)?.cancel();
  const animation=play(el,keyframes,duration);
  if(animation)lastRoll.set(el,animation);
}
// Each digit keeps its own DOM slot; unchanged polling results never start an animation.
function LegacyNumber({value,initial=true,changeDelay=0,clipWithOverflow=false}:{value:unknown;initial?:boolean;changeDelay?:number;clipWithOverflow?:boolean}) {
  const target=String(value??''), numeric=/^\d[\d,]*(?:\.\d+)?$/.test(target),number=Number(target.replaceAll(',',''));
  const padded=/^0\d+$/.test(target), zero=padded?'0'.repeat(target.length):'0';
  const [shown,setShown]=useState(()=>initial&&numeric&&number>0&&canMove()?zero:target);
  const first=useRef(true), tween=useRef(false), previous=useRef(shown), element=useRef<HTMLSpanElement>(null);
  useEffect(()=>{
    let raf=0,timer:ReturnType<typeof setTimeout>|undefined;
    const preference=changeDelay?matchMedia('(prefers-reduced-motion: reduce)'):undefined;
    const sync=()=>{if(!canMove()&&timer){clearTimeout(timer);timer=undefined;setShown(target);}};
    if(!first.current&&changeDelay&&canMove()&&numeric&&number>Number(previous.current.replaceAll(',',''))){
      timer=setTimeout(()=>{timer=undefined;setShown(target);},changeDelay);
      document.addEventListener('visibilitychange',sync);
      preference?.addEventListener('change',sync);
    } else if(first.current && initial && numeric && number>0 && canMove()) {
      tween.current=true;
      const started=performance.now(), decimals=target.split('.')[1]?.length||0;
      const frame=()=>{const t=Math.min(1,(performance.now()-started)/1400);if(t<1&&canMove()){const value=number*(1-Math.pow(1-t,4)),digits=value.toFixed(decimals);setShown(target.includes(',')?Number(digits).toLocaleString('en-US',{minimumFractionDigits:decimals,maximumFractionDigits:decimals}):padded?digits.padStart(target.length,'0'):digits);raf=requestAnimationFrame(frame);}else{previous.current=target;tween.current=false;setShown(target);}};
      raf=requestAnimationFrame(frame);
    } else setShown(target);
    first.current=false;
    return()=>{cancelAnimationFrame(raf);clearTimeout(timer);if(preference){document.removeEventListener('visibilitychange',sync);preference.removeEventListener('change',sync);}tween.current=false;};
  },[target,changeDelay]);
  useLayoutEffect(()=>{
    const el=element.current,old=previous.current;
    if(el && old!==shown && !tween.current && canMove()) {
      const direction=Number(shown.replace(/\D/g,''))>=Number(old.replace(/\D/g,''))?1:-1;
      const chars=[...old].reverse();
      [...el.querySelectorAll<HTMLElement>('.pm-digit')].reverse().forEach((slot,i)=>{
        const next=slot.dataset.pmDigit||'';
        if(chars[i]===next)return;
        const now=slot.firstElementChild as HTMLElement;
        const before=slot.lastElementChild as HTMLElement;
        before.dataset.pmOld=chars[i]||'';
        roll(now,[{transform:`translateY(${direction*100}%)`,opacity:.35},{transform:'translateY(0)',opacity:1}],900);
        if(!clipWithOverflow)roll(slot,[{clipPath:'inset(0)'},{clipPath:'inset(0)'}],900);
        roll(before,[{transform:'translateY(0)',opacity:1},{transform:`translateY(${-direction*100}%)`,opacity:0}],900);
      });
      if(!first.current) roll(el,[{transform:'scale(1)'},{transform:'scale(1.08)'},{transform:'scale(1)'}],500);
    }
    previous.current=shown;
  },[shown]);
  return <span ref={element} className={'pm-number'+(clipWithOverflow?' pm-number-clipped':'')} aria-label={target} data-pm-value={target}><span>{[...shown].map((c,i)=>/\d/.test(c)?<span className="pm-digit" data-pm-digit={c} key={shown.length-i}><span>{c}</span><span className="pm-old" aria-hidden="true"/></span>:<span key={shown.length-i}>{c}</span>)}</span></span>;
}
type Roll = {mode:'enter'|'change'|'static'; duration:number; step:number; delay?:number; interrupt?:number};
export function PageNumber({value,initial,roll,changeDelay,clipWithOverflow}:{value:unknown;initial?:boolean;roll?:Roll;changeDelay?:number;clipWithOverflow?:boolean}) {
  return roll?<RollingNumber value={value} roll={roll}/>:<LegacyNumber value={value} initial={initial} changeDelay={changeDelay} clipWithOverflow={clipWithOverflow}/>;
}

const rollDigits=(text:string)=>/^\d(?:[\d,.:/ ]*\d)?$/.test(text);

function RollingNumber({value,roll}:{value:unknown;roll:Roll}){
  const target=String(value??''), numeric=rollDigits(target), root=useRef<HTMLSpanElement>(null), previous=useRef<string>();
  const active=useRef<Animation[]>([]);
  const deferred=useContext(LoginArrivalContext)?.deferred;
  useLayoutEffect(()=>{
    if(deferred)return;
    const el=root.current!, before=previous.current;
    previous.current=target;
    active.current.forEach(a=>a.cancel());
    active.current=[];
    if(roll.mode==='static'||!canMove()||before===target)return;
    if(!numeric||roll.mode==='change'&&before!==undefined&&!rollDigits(before)){
      active.current=swapPageText(el,before,roll.delay);
      return;
    }
    const reset=before===undefined||roll.mode==='enter';
    const oldDigits=before?.match(/\d/g)||[];
    const nextLength=target.match(/\d/g)?.length||0;
    const direction=reset||Number(target.replace(/\D/g,''))>=Number(before.replace(/\D/g,''))?1:-1;
    [...el.querySelectorAll<HTMLElement>('.pm-digit')].forEach(slot=>{
      const index=Number(slot.dataset.index), next=Number(target[index]), old=reset?0:Number(oldDigits[oldDigits.length-nextLength+Number(slot.dataset.order)]??0);
      if(old===next)return;
      const distance=(next-old)*direction;
      const steps=reset?next:(distance+10)%10||10;
      const reel=slot.querySelector<HTMLElement>('.pm-reel')!;
      const strip=document.createDocumentFragment();
      for(let i=0;i<=steps;i++){
        const digit=document.createElement('span');
        digit.dataset.digit=String((old+i*direction+10)%10);
        strip.append(digit);
      }
      if(direction<0)reel.replaceChildren(...Array.from(strip.children).reverse());
      else reel.replaceChildren(strip);
      const timing=(roll.delay||0)+Number(slot.dataset.order)*roll.step;
      const offset='translateY(-'+steps+'lh)';
      const start=direction>0?'translateY(0)':offset, end=direction>0?offset:'translateY(0)';
      const cover=play(slot.querySelector<HTMLElement>('.pm-face')!,[{opacity:0},{opacity:0}],roll.duration,timing);
      const motion=play(reel,[
        {transform:start,opacity:1,filter:'blur(0)'},
        {filter:'blur(1.4px)',offset:.3},
        {transform:end,opacity:1,filter:'blur(0)'}
      ],roll.duration,timing);
      if(cover&&motion)active.current.push(cover,motion);
    });
  },[target,roll.interrupt,deferred]);
  useLayoutEffect(()=>()=>active.current.forEach(a=>a.cancel()),[]);
  let order=0;
  return <span className="pm-number pm-odometer" data-pm-value={target} aria-label={target} ref={root}><span className="pm-swap-next">{[...target].map((char,index)=>numeric&&/\d/.test(char)
    ?<span className="pm-digit" data-index={index} data-order={order++} key={index}><span className="pm-face">{char}</span><span className="pm-reel-window" aria-hidden="true"><span className="pm-reel"/></span></span>:char)}</span></span>;
}
export function swapPageText(el:HTMLElement,before?:string,delay=0) {
  const animations:Animation[]=[];
  if(!canMove())return animations;
  if(before!==undefined){
    const old=document.createElement('span');
    old.className='pm-swap-old';old.textContent=before;old.setAttribute('aria-hidden','true');
    el.append(old);
    const exit=play(old,[{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-10px)'}],170,delay);
    if(exit)animations.push(exit);
    exit?.addEventListener('finish',()=>old.remove(),{once:true});
    exit?.addEventListener('cancel',()=>old.remove(),{once:true});
  }
  const next=el.querySelector<HTMLElement>(':scope > .pm-swap-next')||el;
  const enter=play(next,[{opacity:0,transform:before===undefined?'none':'translateY(10px)'},{opacity:1,transform:'none'}],before===undefined?400:320,delay+(before===undefined?0:170));
  if(enter)animations.push(enter);
  return animations;
}

export function PageClock({value,live=false}:{value:unknown;live?:boolean}) {
  const source=String(value||''),[tick,setTick]=useState<{source:string;value:string}>();
  // Keep the equivalent clipping mode after closing so an in-flight digit cannot overflow.
  const overflowClip=useRef(false);if(live)overflowClip.current=true;
  useEffect(()=>{
    if(!live)return;
    const parts=source.split(':').map(Number);
    if(parts.length!==3||parts.some(n=>!Number.isFinite(n)))return;
    const started=Date.now(),seconds=parts[0]*3600+parts[1]*60+parts[2];
    let timer:ReturnType<typeof setInterval>|undefined;
    const update=()=>{
      const total=((seconds+Math.floor((Date.now()-started)/1000))%86400+86400)%86400;
      const next=[Math.floor(total/3600),Math.floor(total/60)%60,total%60].map(n=>String(n).padStart(2,'0')).join(':');
      setTick({source,value:next});
    };
    const sync=()=>{
      clearInterval(timer);update();
      if(!document.hidden)timer=setInterval(update,1000);
    };
    sync();document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  },[source,live]);
  const shown=live&&tick?.source===source?tick.value:source;
  return <span className="pm-clock">{shown.split(':').map((v,i)=><span key={i}>{i>0?':':null}<PageNumber value={v} initial={false} clipWithOverflow={overflowClip.current}/></span>)}</span>;
}
function LoginHeaderNumber({value,big,changeDelay}:{value:string;big:boolean;changeDelay?:number}){
  const deferred=useContext(LoginArrivalContext)?.deferred;
  const [finished,setFinished]=useState(false);
  const duration=big?900:700, step=big?85:60, delay=big?380:480;
  const total=duration+delay+Math.max(0,value.replace(/\D/g,'').length-1)*step;
  useEffect(()=>{
    if(deferred)return;
    const timer=setTimeout(()=>setFinished(true),total);
    return()=>clearTimeout(timer);
  },[deferred,total]);
  if(finished)return <LegacyNumber value={value} initial={false} changeDelay={changeDelay}/>;
  return <RollingNumber value={value} roll={{mode:'enter',duration,step,delay}}/>;
}
export function PageNumericText({value,loginRoll,changeDelay}:{value:unknown;loginRoll?:'big'|'stat';changeDelay?:number}){
  const text=String(value??'');
  const arrival=useContext(LoginArrivalContext);
  const loginEntry=useRef(!!arrival&&!!loginRoll).current;
  return <>{text.split(/(\d[\d,]*(?:\.\d+)?)/g).map((part,i)=>/^\d/.test(part)
    ?loginEntry?<LoginHeaderNumber key={i} value={part} big={loginRoll==='big'} changeDelay={changeDelay}/>:<PageNumber key={i} value={part} changeDelay={changeDelay}/>
    :part)}</>;
}
export function PageCheck() {return <span className="pm-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 12 4 4 8-9"/></svg></span>;}
export function PageCollapse({resolved,children}:{resolved:boolean;children:ReactNode}) {
  const [collapsed,setCollapsed]=useState(false);
  useEffect(()=>{setCollapsed(false);if(!resolved)return;const timer=setTimeout(()=>setCollapsed(true),250);return()=>clearTimeout(timer);},[resolved]);
  return <div className="pm-collapse" data-pm-collapsed={String(collapsed)}><div>{children}</div></div>;
}
export function PageHistoryRow({children}:{children:ReactNode}) {
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(ref.current){play(ref.current,[...frames.drop],600);play(ref.current,[...frames.change],1600);}},[]);
  return <div className="kv pm-history" ref={ref}>{children}</div>;
}
export function PageBars() {return <span className="pm-bars" data-pm-loop="true" aria-hidden="true"><i/><i/><i/></span>;}
export function PageWait({since,cards=false,text}:{since?:number;cards?:boolean;text?:string}) {
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{if(!since)return;const timer=setInterval(()=>{if(!document.hidden)setNow(Date.now());},1000);const show=()=>setNow(Date.now());document.addEventListener('visibilitychange',show);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',show);};},[since]);
  return <div className="pm-wait" role="status"><span><PageBars/>{text}{since?<span className="pm-elapsed"> · 已用 <PageNumber value={Math.max(0,Math.floor((now-since)/1000))} initial={false}/> 秒</span>:null}</span>{cards?<div className="pm-wait-cards">{[0,1,2].map(i=><div className="pm-pen-card" key={i}><div className="pm-pen" data-pm-loop="true">{[0,1,2,3,4,5].map(j=><i key={j}/>)}</div></div>)}</div>:null}</div>;
}
export function PageProgress({value}:{value?:number}) {return <span className={'pm-progress'+(value===undefined?' pm-indeterminate':'')} data-pm-loop="true"><i style={{transform:`scaleX(${value===undefined?1:value/100})`}}/></span>;}
export function PageSkeleton({page}:{page:string}) {return <div className={'pm-skeleton pm-skeleton-'+page} role="status" aria-label="正在读取"><div className="pm-sk-hero"/ ><div className="pm-sk-cards">{Array.from({length:page==='Leader'||page==='Admin'?10:6},(_,i)=><div key={i}><i data-pm-loop="true"/><b/><span/></div>)}</div></div>;}
export function PageImport({rows=[]}:{rows?:any[]}) {return rows.length?<div className="pm-import" role="status">{rows.map(row=><div className="pm-import-row" key={row.id} data-pm-key={'import:'+row.id} data-pm-state={row.state} data-pm-loop="true"><div className="pm-import-title"><span>{row.name}</span><span>{row.state==='done'?<PageCheck/>:row.state==='waiting'?<PageBars/>:null} {row.label}</span></div>{row.detail?<small>{row.detail}</small>:null}{row.state==='waiting'?<PageProgress value={row.progress}/>:null}</div>)}</div>:null;}
export function PageSettingResult({id,state,text}:{id:string;state?:string;text?:string}) {return <span className="res pm-settings-result" role="status" data-pm-key={'setting:'+id} data-pm-state={state}>{state==='testing'||state==='saving'?<PageBars/>:state==='ok'||state==='saved'?<PageCheck/>:null}<PageNumericText value={text}/></span>;}
export function PageLineChart({lines=[],labels=[],values=[],names=[],scope}:{lines?:any[];labels?:string[];values?:number[][];names?:string[];scope?:string}) {
 const [day,setDay]=useState<number|null>(null);
 const actual=day===null?null:Math.max(0,Math.min(day,labels.length-1));
 return <div className="chart pm-line-chart" role="img" aria-label={'每天发了多少：'+labels.join('、')} onMouseMove={e=>{const r=e.currentTarget.querySelector('svg')!.getBoundingClientRect();setDay(Math.max(0,Math.min(labels.length-1,Math.round((e.clientX-r.left)/r.width*(labels.length-1)))));}} onMouseLeave={()=>setDay(null)}>
  <svg viewBox="0 0 1000 200" preserveAspectRatio="none" data-pm-key={'daily:'+scope} data-pm-enter="line">{lines.map((line,i)=><path className={'ln '+(line.cls||'')} d={line.d} key={line.id||names[i]||i}/>)}{actual!==null?<line className="pm-chart-cross" x1={actual*1000/Math.max(1,labels.length-1)} x2={actual*1000/Math.max(1,labels.length-1)} y1="0" y2="200"/>:null}</svg>
  {lines.map((line,i)=><span className={'elab '+(line.cls||'')} style={{top:line.y+'%'}} key={line.id||names[i]||i}>{line.name}<i/><b><PageNumericText value={line.last}/></b></span>)}
  <div className="xl">{labels.map((label,i)=><span key={i}>{label}</span>)}</div>
  {actual!==null?<span className="pm-chart-tip">{labels[actual]}{values.map((row,i)=><span key={i}> · {names[i]||lines[i]?.name} {row[actual]??'—'}</span>)}</span>:null}
 </div>;
}

const revealPages=new Set(['Main','Hot','Extract','Data','Team','Leader','Admin','AdminSettings']);
const revealFrames=[
  {clipPath:'inset(0 100% 0 0)',transform:'translateX(-10px)'},
  {clipPath:'inset(0 0 0 0)',transform:'none'}
];

function usePageReveal(root:{current:HTMLDivElement|null},page:string,loaded:boolean,tab:string,deferred:boolean,fromLogin:boolean,low:boolean,custom=false){
  const seenTab=useRef<string>();
  useLayoutEffect(()=>{
    if(low||deferred||!revealPages.has(page))return;
    const header=root.current?.querySelector<HTMLElement>('.pm-root :is(.top,header)');
    if(!header)return;
    const motion=play(header,revealFrames,760,0,'cubic-bezier(.7,0,.2,1)');
    return()=>motion?.cancel();
  },[page,tab,deferred,low]);
  useLayoutEffect(()=>{
    if(deferred||!revealPages.has(page))return;
    const host=root.current!;
    if(!loaded||seenTab.current===tab)return;
    seenTab.current=tab;
    if(low||custom)return;
    const animations:Animation[]=[];
    if(fromLogin&&page!=='Data'){
      const dot=host.querySelector<HTMLElement>('.hero .big > i');
      const motion=dot&&play(dot,[{transform:'scale(0)'},{transform:'scale(1.35)',offset:.55},{transform:'scale(1)'}],520,1020);
      if(motion)animations.push(motion);
    }
    function reveal(el:HTMLElement,delay:number,startTime?:number){
      el.dataset.pmRevealed='true';
      if(!canMove())return;
      el.dataset.pmRevealDelay=String(delay);
      const animation=play(el,revealFrames,760,delay,'cubic-bezier(.7,0,.2,1)');
      if(!animation)return;
      // A tab switch may coincide with opening the publish sheet. Let its finite
      // reveal finish so covered cards do not stay clipped to an empty frame.
      animation.id='pm-page-reveal';
      if(startTime!==undefined)animation.startTime=startTime;
      animations.push(animation);
      const clean=()=>delete el.dataset.pmRevealDelay;
      animation.addEventListener('finish',clean,{once:true});
      animation.addEventListener('cancel',clean,{once:true});
      return animation;
    }
    const planRows=()=>{
      const plans:{el:HTMLElement;delay:number}[]=[];
      const candidates=[...host.querySelectorAll<HTMLElement>([
        '.pm-root .hero > :is(div,section,aside)',
        '.pm-root :is(.subsw,.sec,.reelbar,.section-head,.setc,.page-head)',
        '.pm-root main .up',
        '.pm-root :is(.rows,.reel,.grid,.mrows) > :is(.row,.acc,.grp,.mem,.mrow,.card):not(.h)',
        '.pm-root article.card'
      ].join(','))].filter(el=>!el.closest('.mask,.sheet,.drawer')&&!el.querySelector(':scope > .card'));
      let delay=95,rows=0,cards=0,lastRow=95,lastCard=95;
      const selected=new Set<HTMLElement>();
      for(const el of candidates){
        let covered=false;for(let parent=el.parentElement;parent&&parent!==host;parent=parent.parentElement)if(selected.has(parent)){covered=true;break;}
        if(covered)continue;
        selected.add(el);
        if(el.matches('article.card')){
          if(cards++<12){lastCard=delay;delay=Math.min(delay+40,1200);}
          plans.push({el,delay:lastCard});
        }else if(el.matches('.row,.acc,.grp,.mem,.mrow')){
          if(rows++<10){lastRow=delay;delay=Math.min(delay+95,1200);}
          plans.push({el,delay:lastRow});
        }else{
          plans.push({el,delay});
          delay=Math.min(delay+95,1200);
        }
      }
      return plans;
    };
    const plans=planRows(),known=new WeakSet(plans.map(p=>p.el));
    // Read the viewport batch before any reveal writes. Hundreds of offscreen
    // clip-path animations otherwise forced style/layer work during every page
    // entry. If a row enters early, join the original phase; after that finite
    // entry has ended it already has the same final appearance.
    const pending=new Map<Element,number>();let observer:IntersectionObserver|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    let phaseStart=Number(document.timeline.currentTime??performance.now()),anchored=false;
    const positions=['Main','Data'].includes(page)&&canMove()&&typeof IntersectionObserver!=='undefined'?plans.map(plan=>({...plan,box:plan.el.getBoundingClientRect()})):undefined;
    if(positions){
      for(const {el,delay,box} of positions){
        if((page!=='Data'||box.width&&box.height)&&box.bottom>=-240&&box.top<=innerHeight+240){const motion=reveal(el,delay);if(motion&&!anchored){anchored=true;void motion.ready.then(()=>{if(motion.startTime!==null)phaseStart=Number(motion.startTime);}).catch(()=>{});}}
        else {el.dataset.pmRevealed='true';pending.set(el,delay);}
      }
      if(pending.size){
        observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){
          const delay=pending.get(entry.target);if(delay===undefined)continue;
          pending.delete(entry.target);observer?.unobserve(entry.target);
          if(Number(document.timeline.currentTime??performance.now())-phaseStart<delay+760)reveal(entry.target as HTMLElement,delay,phaseStart);
        }},{rootMargin:'240px'});
        for(const el of pending.keys())observer.observe(el);
        const end=Math.max(...pending.values())+800;
        const expire=()=>{const left=end-(Number(document.timeline.currentTime??performance.now())-phaseStart);if(left>0&&!document.hidden)timer=setTimeout(expire,left);else {observer?.disconnect();pending.clear();}};
        timer=setTimeout(expire,end);
      }
    }else for(const {el,delay} of plans)reveal(el,delay);
    // New batches join the very same entry phase; scrolling back never restarts
    // it. Already mounted rows are never removed or replayed by a batch.
    const additions=page==='Data'?new MutationObserver(records=>{
      if(!records.some(r=>[...r.addedNodes].some(n=>n instanceof Element&&(n.matches('article.card,.row,.acc,.grp,.mem')||n.querySelector('article.card,.row,.acc,.grp,.mem')))))return;
      const added=planRows().filter(p=>!known.has(p.el));
      const boxes=added.map(p=>({...p,box:p.el.getBoundingClientRect()}));
      for(const {el,delay,box} of boxes){known.add(el);el.dataset.pmRevealed='true';
        if(Number(document.timeline.currentTime??performance.now())-phaseStart>=delay+760)continue;
        if(box.width&&box.height&&box.bottom>=-240&&box.top<=innerHeight+240)reveal(el,delay,phaseStart);
        else if(observer){pending.set(el,delay);observer.observe(el);}
      }
    }):undefined;
    additions?.observe(host,{subtree:true,childList:true});
    return()=>{additions?.disconnect();observer?.disconnect();clearTimeout(timer);pending.clear();animations.forEach(a=>a.cancel());};
  },[page,loaded,tab,deferred,low]);
}

// Stable keys identify domain records. Only changed records receive one-shot feedback.
export function PageMotionFrame({page,v,children}:{page:string;v:Record<string,any>;children:ReactNode}) {
  const root=useRef<HTMLDivElement>(null),seen=useRef(new Map<string,string>()),scope=useRef(''),initialized=useRef(false);
  const low=useMotionPreference()==='low';
  const entering=useRef(new Set<Animation>());
  const dataRows='.data-page .rows > :is(.row,.mem,.acc,.grp):not(.h,.vd-placeholder)';
  const workbenchRows='.pm-root article.card,.publish-item';
  useOffscreenPaint(root,page==='Main'?workbenchRows+',.pm-root .hero':'.pm-root .hero'+(page==='Data'?','+dataRows:''),page==='Data'?dataRows:page==='Main'?workbenchRows:undefined);
  const io=useRef<IntersectionObserver>(),observed=useRef(new Set<Element>());
  const [allDone,setAllDone]=useState(false),previousBusy=useRef(false);
  const backgroundPaused=page==='Main'&&!!v.pubEditing;
  const heldBackground=useRef(new Set<Animation>());
  const busy=!!(v.hasWork||v.isBusy),loaded=v.pmLoaded!==false,scopeKey=String(v.pmScope||page);
  const perfId=perfFramePage(page,v);
  useLayoutEffect(()=>{perfPageBegin(perfId);},[perfId]);
  useEffect(()=>{if(loaded&&!v.perfWaiting)perfReady(perfId);},[loaded,perfId,v.perfWaiting]);
  const arrival=useContext(LoginArrivalContext);
  const deferred=arrival?.deferred??false;
  const aliveEnabled=['Data','Main','Leader','Admin','Hot','Extract'].includes(page);
  // 我的小组 and 设置 get only the mouse grid, like every other workspace page.
  const gridEnabled=aliveEnabled||page==='Team'||page==='AdminSettings';
  const alive=useAliveMotion(root,gridEnabled&&!deferred,scopeKey);
  const [backgroundHost,setBackgroundHost]=useState<HTMLElement|null>(null);
  useLayoutEffect(()=>{if(gridEnabled)setBackgroundHost(root.current?.querySelector<HTMLElement>('.pm-root')??null);},[gridEnabled,page]);
  const records=useRef<{scope:string;rows:Map<string,AliveRecord>;}>();
  const landedDataSerial=useRef<number>();
  const finish=useRef<number>();
  const extractAccepted=useRef<string>();
  useLayoutEffect(()=>{
    const frame=root.current!;
    if(!aliveEnabled||deferred||!loaded)return;
    const next=new Map<string,AliveRecord>((v.aliveRecords||[]).map((row:AliveRecord)=>[row.key,row]));
    const before=records.current;
    records.current={scope:scopeKey,rows:next};
    if(page==='Data'&&v.pmDataMotion==='landing'&&landedDataSerial.current!==v.pmDataSerial){
      landedDataSerial.current=v.pmDataSerial;
      const dot=frame.querySelector('.hero .dot')?.getBoundingClientRect();
      if(dot)alive.ripple({x:dot.left+dot.width/2,y:dot.top+dot.height/2});
      return;
    }
    if(before?.scope!==scopeKey)return;
    const target=frame.querySelector<HTMLElement>('.hero .big');
    const lookup=(key:string)=>frame.querySelector<HTMLElement>('[data-alive-source="'+CSS.escape(key)+'"],[data-pm-key="'+CSS.escape(key)+'"]');
    const pulse=(node?:HTMLElement|null)=>{
      if(node&&canMove())play(node,[{backgroundColor:'rgba(245,166,35,.28)'},{backgroundColor:'transparent'}],1400);
    };
    for(const row of next.values()){
      const previous=before.rows.get(row.key);
      if(previous?.count==null||row.count==null||row.count<=previous.count)continue;
      const delta=row.count-previous.count;
      const source=lookup(row.key)||lookup(row.fallback||'')||frame.querySelector<HTMLElement>('.hero .card');
      const fromCard=row.key.startsWith('card:')||row.key.startsWith('extract:');
      const publish=row.key.startsWith('publish:');
      if(source&&canMove()){
        if(page==='Extract'&&fromCard){
          source.setAttribute('data-alive-finish','');
          setTimeout(()=>source.removeAttribute('data-alive-finish'),4000);
          const image=source.querySelector('img');
          if(image)play(image,[{filter:'grayscale(1) blur(5px)',opacity:.55},{filter:'none',opacity:1}],950);
        }
        pulse(source);
        pulse(frame.querySelector<HTMLElement>('[data-alive-row="'+CSS.escape(row.key)+'"]'));
        if(!fromCard&&page!=='Data'){
          const bar=frame.querySelector<HTMLElement>('[data-pm-key="bar-gold:'+CSS.escape(row.key)+'"]');
          if(bar&&bar.getBoundingClientRect().top>0&&bar.getBoundingClientRect().top<innerHeight)alive.sparks(bar,8);
        }
      }
      const destination=publish?frame.querySelector<HTMLElement>('.alive-publish-running .sh-hd h2'):target;
      const note=page==='Data'
        ? '+'+aliveNumber(delta)+' '+row.name+' 刚读完 '+Math.max(0,(row.reads||0)-(previous.reads||0))+' 个号'
        : '+'+aliveNumber(delta)+' '+row.name+(page==='Leader'||page==='Admin'?'发了 '+delta+' 条':'');
      const made=row.key.startsWith('card:');
      alive.beam({key:row.key,source:source||undefined,label:note,delta,short:publish,delay:made?5420:0},destination);
    }
  });
  useLayoutEffect(()=>{
    const old=finish.current;
    finish.current=v.aliveRunFinish;
    if(old===v.aliveRunFinish||!v.aliveRunFinish||!v.aliveAllPublished||!loaded)return;
    const sheet=root.current?.querySelector<HTMLElement>('.alive-publish');
    if(sheet)alive.confetti(sheet);
  },[v.aliveRunFinish]);
  useLayoutEffect(()=>{
    const id=v.aliveExtractAccepted as string|undefined;
    if(!id||extractAccepted.current===id)return;
    const frame=root.current!;
    const card=frame.querySelector<HTMLElement>('[data-pm-key="extract:'+CSS.escape(id)+'"]');
    const input=frame.querySelector<HTMLElement>('.rd-ta');
    if(!card||!input)return;
    extractAccepted.current=id;
    alive.dust(input,card,()=>{
      if(card.isConnected)play(card,[{transform:'perspective(700px) translateY(-55px) rotateX(-38deg)',opacity:0},{transform:'none',opacity:1}],620,0,'cubic-bezier(.34,1.56,.64,1)');
    });
  });
  usePageReveal(root,page,loaded,String(v.pmPageTab??scopeKey),deferred,!!arrival,low,page==='Data'&&(v.pmDataMotion==='landing'||v.dataPhase==='failed'));
  useSegmentSliders(root,page==='Data'?'.pm-seg':'.data-page .pm-seg');
  useDataMotion(root,v,page==='Data'&&!deferred,low);
  useEffect(()=>{if(loaded&&deferred)arrival?.ready();},[loaded,deferred,arrival?.ready]);
  useEffect(()=>{
    const frame=root.current!;
    const mq=matchMedia('(prefers-reduced-motion: reduce)');
    const sync=()=>{frame.dataset.pmPaused=String(document.hidden||mq.matches);if(document.hidden||mq.matches)frame.getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getTiming().iterations)).forEach(a=>a.finish());};
    io.current=new IntersectionObserver(entries=>{for(const e of entries)(e.target as HTMLElement).dataset.pmVisible=String(e.isIntersecting);});
    frame.querySelectorAll('[data-pm-loop]:not([data-pm-loop="self"])').forEach(el=>{observed.current.add(el);io.current!.observe(el);});
    const drag=(event:Event)=>{const e=event as DragEvent;const el=(e.target as Element)?.closest<HTMLElement>('.pm-drop');if(!el)return;if(e.type==='dragenter'||e.type==='dragover')el.classList.add('pm-drag-over');else if(e.type==='drop'||!el.contains(e.relatedTarget as Node))el.classList.remove('pm-drag-over');};
    for(const name of ['dragenter','dragover','dragleave','drop'])frame.addEventListener(name,drag,true);
    sync();document.addEventListener('visibilitychange',sync);mq.addEventListener('change',sync);
    return()=>{io.current?.disconnect();for(const name of ['dragenter','dragover','dragleave','drop'])frame.removeEventListener(name,drag,true);document.removeEventListener('visibilitychange',sync);mq.removeEventListener('change',sync);frame.getAnimations({subtree:true}).forEach(a=>a.cancel());};
  },[]);
  useEffect(()=>{let timer:ReturnType<typeof setTimeout>|undefined;if(previousBusy.current&&!busy&&loaded){setAllDone(true);timer=setTimeout(()=>setAllDone(false),3000);}else if(busy)setAllDone(false);previousBusy.current=busy;return()=>clearTimeout(timer);},[busy,loaded]);
  useLayoutEffect(()=>{
    if(low){for(const animation of entering.current)animation.cancel();entering.current.clear();}
  },[low]);
  useLayoutEffect(()=>{
    const frame=root.current!;
    frame.querySelectorAll('[data-pm-loop]:not([data-pm-loop="self"])').forEach(el=>{if(!observed.current.has(el)){observed.current.add(el);io.current?.observe(el);}});
    // Drop detached nodes rather than retaining every old list row.
    for(const el of observed.current)if(!frame.contains(el)){io.current?.unobserve(el);observed.current.delete(el);}
    if(!loaded||deferred)return;
    const first=!initialized.current||scope.current!==scopeKey;
    frame.querySelectorAll<HTMLElement>('[data-pm-key]').forEach((el,i)=>{
      // The receipt check is visible briefly in the sheet; enter cards together
      // only after that sheet closes, rather than animating behind its mask.
      if(el.dataset.pmSubmitArrival==='true'&&v.isSubmit)return;
      const key=scopeKey+':'+el.dataset.pmKey,state=el.dataset.pmState||'',before=seen.current.get(key),newRow=before===undefined;
      if((first||newRow)&&(!low||el.dataset.pmSubmitArrival==='true')) {
        const trackEntry=(animation?:Animation)=>{
          if(!animation||el.dataset.pmSubmitArrival==='true')return;
          entering.current.add(animation);
          void animation.finished.then(()=>entering.current.delete(animation),()=>entering.current.delete(animation));
        };
        if(el.dataset.pmEnter==='grow')trackEntry(play(el,el.dataset.pmAxis==='x'?[{transform:'scaleX(0)'},{transform:'scaleX(1)'}]:[...frames.grow],900,Math.min(i*55,650)));
        else if(el.dataset.pmEnter==='line') {el.querySelectorAll<SVGPathElement>('path').forEach(path=>{if(typeof path.getTotalLength!=='function')return;const length=path.getTotalLength();trackEntry(play(path,[{strokeDasharray:String(length),strokeDashoffset:String(length)},{strokeDasharray:String(length),strokeDashoffset:'0'}],1600));});}
        else if(el.dataset.pmEnter&&!el.dataset.pmRevealed&&!el.dataset.pmScan)trackEntry(play(el,[...(el.dataset.pmEnter==='drop'?frames.drop:frames.enter)],el.dataset.pmSubmitArrival==='true'?650:page==='Hot'?700:600,el.dataset.pmSubmitArrival==='true'?0:Math.min(i*80,700)));
      }
      if(before!==undefined&&before!==state) {
        if(state==='failed'||state==='bad')play(el,[...frames.failed],500);
        else if(state==='done'||state==='ready') {play(el,[...frames.change],1600);const image=el.querySelector<HTMLElement>('img');if(image)play(image,[{opacity:.45},{opacity:1}],1400);}
        else if(el.dataset.pmChange==='text')play(el,[...frames.change],1600);
        if(el.dataset.pmEnter==='grow'){
          const oldSize=parseFloat(before),newSize=parseFloat(state);
          if(newSize>0&&Number.isFinite(oldSize))play(el,[{transform:`scale${el.dataset.pmAxis==='x'?'X':'Y'}(${oldSize/newSize})`},{transform:'none'}],900);
        }
      }
      seen.current.set(key,state);
    });
    initialized.current=true;scope.current=scopeKey;
  });
  // Behind an open sheet, mark covered cards outside the window so CSS hides them (page-motion.css):
  // each one held a compositor layer for its paused effects. The page cannot scroll under the mask;
  // a resize or a scroll from code marks again. Closing the sheet removes every mark.
  useLayoutEffect(()=>{
    const main=backgroundPaused?root.current?.querySelector<HTMLElement>('.pm-root > main'):null;
    if(!main)return;
    let frame=0;
    const mark=()=>{
      frame=0;
      const margin=200,bottom=innerHeight+margin,right=innerWidth+margin;
      const items=[...main.querySelectorAll<HTMLElement>('[data-pm-key]')];
      // Read every box before writing a mark: a write between reads forces one layout per card.
      const off=items.map(el=>{const r=el.getBoundingClientRect();return r.bottom< -margin||r.top>bottom||r.right< -margin||r.left>right;});
      items.forEach((el,i)=>{if(off[i])el.dataset.pmOffstage='true';else if(el.dataset.pmOffstage)delete el.dataset.pmOffstage;});
    };
    const later=()=>{if(!frame)frame=requestAnimationFrame(mark);};
    mark();addEventListener('resize',later);addEventListener('scroll',later);
    return()=>{
      cancelAnimationFrame(frame);removeEventListener('resize',later);removeEventListener('scroll',later);
      for(const el of main.querySelectorAll<HTMLElement>('[data-pm-offstage]'))delete el.dataset.pmOffstage;
    };
  },[backgroundPaused]);
  // While the sheet is open, scroll events from inside it skip React. No React handler there wants
  // them, but the dialog's scroll lock (react-remove-scroll in Radix Dialog) took every one through
  // React's onScrollCapture and walked up the tree reading computed style and scroll sizes, for a
  // result it only uses with wheel and touch events: a forced style recalc on most scrolled frames.
  // Wheel and touch events still reach it, so the lock behaves as before.
  useEffect(()=>{
    if(!backgroundPaused)return;
    const skip=(event:Event)=>{const target=event.target;if(target instanceof Element&&target.closest('.pm-root > .mask')&&!target.closest('.nav,.tabs'))event.stopImmediatePropagation();};
    addEventListener('scroll',skip,true);
    return()=>removeEventListener('scroll',skip,true);
  },[backgroundPaused]);
  useLayoutEffect(()=>{
    if(backgroundPaused){
      // CSS loops are held by the scoped rule. Only resume WAAPI effects we paused ourselves.
      // Read every playState before pausing any: each pause() dirties style, and reading
      // playState after it recalculated the whole page once per animation (~200 when a sheet opens).
      const running=(root.current?.querySelector('.pm-root > main')?.getAnimations({subtree:true})||[])
        .filter(animation=>!(animation instanceof CSSAnimation)&&animation.id!=='pm-page-reveal')
        .filter(animation=>animation.playState==='running');
      for(const animation of running){animation.pause();heldBackground.current.add(animation);}
    }else{
      for(const animation of heldBackground.current)if(animation.playState==='paused'){
        if(canMove())animation.play();
        else if(Number.isFinite(animation.effect?.getTiming().iterations))animation.finish();
      }
      heldBackground.current.clear();
    }
  });
  return <div className={'pm-frame pm-'+page} ref={root} data-pm-pending-rows={v.pmProgressivePending?"true":undefined} data-pm-background-paused={backgroundPaused?'true':undefined} data-pm-loaded={String(loaded)} data-pm-busy={String(busy)} data-pm-making={String(v.pmMaking??busy)} data-pm-complete={String(allDone)} data-pm-connection={v.pmConnection||''} data-alive-dark={String(String(v.themeClass||'').includes('theme-dark'))}>{children}{backgroundHost&&createPortal(<div className="alive-background" ref={alive.background} aria-hidden="true"><i className="alive-grid"/></div>,backgroundHost)}{gridEnabled&&<AliveLayer layer={alive.layer}/>}{aliveEnabled&&<><AliveTicker root={root} anchor={v.showPublishHero===false&&(page==="Admin"&&v.adminShowOverview||page==="Leader"&&v.leaderShowOverview)?"main.wrap > .hero":undefined} label={v.aliveTickerLabel||''} value={loaded?v.aliveTickerValue:undefined} detail={v.aliveTickerDetail} series={v.aliveSeries}/></>}{v.pmCelebration?<div className={(v.themeClass||'hb')+' pm-celebrate'} role="status" key={v.pmCelebration.at}>{`今天的 ${v.pmCelebration.n} 条都发出去了`}</div>:null}</div>;
}

// Use actual source/target geometry. The detached shadow survives route unmount.
export function flyToSubmit(event?:{currentTarget:EventTarget|null}) {
  if(!canMove())return;
  const source=(event?.currentTarget as HTMLElement)?.closest('.paper,.script-card,.scard,.sc') as HTMLElement|null;
  const target=[...document.querySelectorAll<HTMLElement>('nav.nav button')].find(x=>['交给剪辑','提交'].includes(x.textContent?.trim()||''));
  if(!source||!target)return;
  const a=source.getBoundingClientRect(),b=target.getBoundingClientRect();
  const shadow=document.createElement('div');shadow.className='pm-flight';const theme=getComputedStyle(source);Object.assign(shadow.style,{left:a.left+'px',top:a.top+'px',width:a.width+'px',height:a.height+'px',borderColor:theme.getPropertyValue('--gold'),background:theme.getPropertyValue('--paper'),boxShadow:theme.getPropertyValue('--sh-lift')});document.body.appendChild(shadow);
  const dx=b.left-a.left,dy=b.top-a.top;
  const move=shadow.animate([{transform:'none',opacity:.55},{transform:`translate(${dx*.46}px,${dy*.46-110}px) scale(.48)`,opacity:.65,offset:.55},{transform:`translate(${dx}px,${dy}px) scale(.08)`,opacity:0}],{duration:800,easing:'cubic-bezier(.5,0,.2,1)'});
  move.onfinish=()=>{shadow.remove();const t=[...document.querySelectorAll<HTMLElement>('nav.nav button')].find(x=>['交给剪辑','提交'].includes(x.textContent?.trim()||''));if(t){t.classList.add('pm-submitted');setTimeout(()=>t.classList.remove('pm-submitted'),1800);}};
  setTimeout(()=>shadow.remove(),1200);
}
