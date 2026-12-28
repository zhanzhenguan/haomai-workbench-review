import {useCallback,useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {canMove,PageNumber} from '../motion/PageMotion';
import '../../styles/motion/alive-motion.css';
import {useOffscreenPaint} from '../../hooks/offscreen-paint';
import {currentMotion,useMotionPreference} from '../../hooks/motion-preference';

type Point = {x:number;y:number};
type Effect = {node:Element;animation:Animation};
type Change = {key:string;label:string;delta:number;source?:HTMLElement;delay?:number;short?:boolean};
type MotionRoot = RefObject<HTMLDivElement>;
export type AliveRecord={key:string;count:number|null;name:string;reads?:number;fallback?:string;};

const gold = '#f5a623';
const beamEase = 'cubic-bezier(.5,0,.3,1)';
const rebound = 'cubic-bezier(.34,1.56,.64,1)';
const svgNS = 'http://www.w3.org/2000/svg';
const widePointer = '(min-width:901px) and (hover:hover) and (pointer:fine)';

function center(element:Element):Point {
  const r=element.getBoundingClientRect();
  return {x:r.left+r.width/2,y:r.top+r.height/2};
}

function inViewport(element:Element) {
  const r=element.getBoundingClientRect();
  return r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth && r.width>0 && r.height>0;
}

function element(parent:Element,className:string,point?:Point) {
  const node=document.createElement('span');
  node.className=className;
  if(point)Object.assign(node.style,{left:point.x+'px',top:point.y+'px'});
  parent.append(node);
  return node;
}

export function useAliveMotion(root:MotionRoot,enabled:boolean,scope?:string) {
  const low=useMotionPreference()==='low';
  const layer=useRef<HTMLDivElement>(null);
  const background=useRef<HTMLDivElement|null>(null);
  // The header clip is written on the grid itself. On the frame it was inherited by every element
  // of the page, so each change (scrolling past the header and back) restyled the whole page.
  const headerClip=useRef('');
  const backgroundRef=useCallback((node:HTMLDivElement|null)=>{
    background.current=node;
    if(node&&headerClip.current)node.style.setProperty('--alive-header-bottom',headerClip.current);
  },[]);
  const effects=useRef(new Map<string,Set<Effect>>());
  const timers=useRef(new Set<ReturnType<typeof setTimeout>>());

  function track(type:string,limit:number,node:Element,animation:Animation) {
    let group=effects.current.get(type);
    if(!group){group=new Set();effects.current.set(type,group);}
    if(group.size>=limit){animation.cancel();node.remove();return false;}
    const item={node,animation};
    group.add(item);
    const dispose=()=>{group.delete(item);node.remove();};
    animation.addEventListener('finish',dispose,{once:true});
    animation.addEventListener('cancel',dispose,{once:true});
    return true;
  }

  function clear() {
    for(const group of effects.current.values())for(const {node,animation} of group){animation.cancel();node.remove();}
    effects.current.clear();
    timers.current.forEach(clearTimeout);
    timers.current.clear();
  }

  function after(delay:number,fn:()=>void) {
    if(!delay){fn();return;}
    const timer=setTimeout(()=>{timers.current.delete(timer);fn();},delay);
    timers.current.add(timer);
  }

  function ripple(point:Point) {
    const host=background.current;
    if(!host||currentMotion()==='low'||!canMove()||(effects.current.get('ripple')?.size||0)>=3)return;
    const node=element(host,'alive-ripple');
    node.style.setProperty('--alive-origin-x',point.x+'px');
    node.style.setProperty('--alive-origin-y',point.y+'px');
    track('ripple',3,node,node.animate(
      [{'--alive-radius':'0px',opacity:.9},{'--alive-radius':'900px',opacity:0}] as Keyframe[],
      {duration:2200,easing:'ease-out'}
    ));
  }

  function sparks(target:HTMLElement|Point,count=18) {
    if(!layer.current||!canMove()||document.querySelectorAll('.alive-sparks').length>=2)return;
    const point=target instanceof HTMLElement?center(target):target;
    const group=element(layer.current,'alive-sparks',point);
    const groupAnimation=group.animate([{opacity:1},{opacity:1}],{duration:1100});
    if(!track('burst',2,group,groupAnimation))return;
    const remaining=30-document.querySelectorAll('.alive-spark,.alive-embers i').length;
    for(let i=0;i<Math.min(count,remaining);i++){
      const angle=Math.PI*2*i/count, reach=24+Math.random()*53;
      const x=Math.cos(angle)*reach,y=Math.sin(angle)*reach;
      const dot=element(group,'alive-spark');
      const duration=800+Math.random()*300;
      track('spark',30,dot,dot.animate([{transform:'scale(.5)',opacity:1},{transform:'translate('+x+'px,'+y+'px) scale(.2)',opacity:0}],{duration,easing:'ease-out'}));
    }
    const ring=element(group,'alive-ring');
    ring.animate([{transform:'scale(.3)',opacity:.85},{transform:'scale(3)',opacity:0}],{duration:950,easing:'ease-out',fill:'forwards'});
  }

  function confetti(target:HTMLElement) {
    if(!layer.current||!canMove()||!inViewport(target))return;
    const activeBursts=Array.from(document.querySelectorAll('.alive-sparks'));
    if(activeBursts.length>=2){
      const oldest=activeBursts[0];
      for(const group of effects.current.values())for(const effect of group)if(effect.node===oldest||oldest.contains(effect.node))group.delete(effect);
      oldest.getAnimations({subtree:true}).forEach(a=>a.cancel());
      oldest.remove();
    }
    const box=target.getBoundingClientRect();
    const group=element(layer.current,'alive-sparks',{x:box.left+box.width/2,y:Math.max(16,box.top+28)});
    if(!track('burst',2,group,group.animate([{opacity:1},{opacity:1}],{duration:3000})))return;
    for(let i=0;i<80;i++){
      const piece=element(group,'alive-confetti');
      const x=(Math.random()-.5)*Math.min(820,box.width+180),y=110+Math.random()*420;
      const spin=(Math.random()-.5)*1600;
      piece.style.background=['#f5a623','#ffd36b','#fff1c2'][i%3];
      piece.animate([
        {transform:'translate(0,0) rotate(0)',opacity:1},
        {transform:'translate('+x*.45+'px,-'+(28+Math.random()*75)+'px) rotate('+spin*.45+'deg)',offset:.24,opacity:1},
        {transform:'translate('+x+'px,'+y+'px) rotate('+spin+'deg)',opacity:0}
      ],{duration:2000+Math.random()*950,easing:'ease-out',fill:'forwards'});
    }
    ripple(center(target));
  }

  function beam(change:Change,target:HTMLElement|undefined|null,arrive?:()=>void) {
    const sourcePoint=change.source?center(change.source):undefined;
    after(change.delay||0,()=>{
      const host=layer.current;
      const source=change.source;
      const settle=()=>{
        arrive?.();
        if(!host||!target||!inViewport(target)||!canMove())return;
        const end=center(target);
        sparks(end);
        ripple(end);
        if(!change.label)return;
        const label=element(host,'alive-note',{x:Math.min(innerWidth-210,Math.max(8,end.x+25)),y:end.y-8});
        label.textContent=change.label;
        track('note',3,label,label.animate([
          {transform:'translateY(30px)',opacity:0},{transform:'none',opacity:1,offset:.18},
          {opacity:1,offset:.75},{transform:'translateY(-24px)',opacity:0}
        ],{duration:2700,fill:'both'}));
      };
      if(!host||!target||!source||!canMove()||!inViewport(target)) {arrive?.();return;}
      if(document.querySelectorAll('.alive-beam').length>=2){arrive?.();return;}
      const a=source.isConnected?center(source):sourcePoint!,b=center(target);
      const x=Math.min(innerWidth,Math.max(0,a.x)),y=Math.min(innerHeight,Math.max(0,a.y));
      const curve=change.short?32:120;
      const svg=document.createElementNS(svgNS,'svg');
      svg.setAttribute('class','alive-beam');
      const path=document.createElementNS(svgNS,'path');
      path.setAttribute('d','M '+x+','+y+' C '+(x-curve)+','+(y-curve*1.33)+' '+(b.x+curve)+','+(b.y-curve)+' '+b.x+','+b.y);
      svg.append(path);
      host.append(svg);
      const length=path.getTotalLength();
      path.style.strokeDasharray=Math.min(120,length*.65)+' '+length;
      const animation=path.animate([{strokeDashoffset:Math.min(120,length*.65)},{strokeDashoffset:-length}],{duration:900,easing:beamEase});
      if(track('beam',2,svg,animation)) {
        animation.addEventListener('finish',settle,{once:true});
        animation.addEventListener('cancel',()=>arrive?.(),{once:true});
      } else arrive?.();
    });
  }

  function dust(source:HTMLElement,target:HTMLElement,arrive:()=>void) {
    if(!layer.current||!canMove()||!inViewport(target)){arrive();return;}
    const a=center(source),b=center(target);
    const available=Math.min(18,30-document.querySelectorAll('.alive-spark,.alive-embers i').length);
    source.animate([{opacity:.52,filter:'blur(1.8px)'},{opacity:1,filter:'none'}],{duration:500,easing:'ease-out'});
    if(available<=0){arrive();return;}
    for(let i=0;i<available;i++){
      const piece=element(layer.current,'alive-spark',{x:0,y:0});
      const drift=(i-(available-1)/2)*4;
      piece.style.offsetPath='path("M '+(a.x+drift)+','+(a.y+drift/4)+' C '+(a.x-110)+','+(a.y-70+drift)+' '+(b.x+100)+','+(b.y-145+drift)+' '+b.x+','+b.y+'")';
      const flight=piece.animate([{offsetDistance:'0%',opacity:.9},{offsetDistance:'100%',opacity:.15}],{delay:i*14,duration:650,easing:beamEase,fill:'both'});
      track('spark',30,piece,flight);
      if(i===available-1)flight.addEventListener('finish',arrive,{once:true});
    }
  }

  useEffect(()=>{
    if(!enabled)return;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const visibility=()=>{if(!canMove())clear();};
    document.addEventListener('visibilitychange',visibility);
    reduced.addEventListener('change',visibility);
    return()=>{
      document.removeEventListener('visibilitychange',visibility);
      reduced.removeEventListener('change',visibility);
      clear();
    };
  },[enabled,scope]);
  useLayoutEffect(()=>{
    if(!low)return;
    for(const {node,animation} of effects.current.get('ripple')||[]){animation.cancel();node.remove();}
  },[low]);
  useEffect(()=>{
    const frame=root.current,fx=layer.current;
    if(low||!enabled||!frame||!fx)return;
    const pointer=matchMedia(widePointer);
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let active:HTMLElement|undefined;
    let raf=0;
    let next:Pick<PointerEvent,'clientX'|'clientY'|'target'>|undefined;
    let scrolling=false,scrollTimer:ReturnType<typeof setTimeout>|undefined;
    const reset=(node?:HTMLElement)=>{
      if(!node)return;
      node.style.removeProperty('--alive-x');
      node.style.removeProperty('--alive-y');
      node.style.removeProperty('--alive-rx');
      node.style.removeProperty('--alive-ry');
      delete node.dataset.aliveLit;
    };
    const render=()=>{
      raf=0;
      if(scrolling||!next||currentMotion()==='low'||!canMove()||!pointer.matches)return;
      const {clientX:x,clientY:y,target}=next;
      if(!(target instanceof Element))return;
      if(frame.dataset.pmBackgroundPaused==='true'){
        // Keep the covered grid in place; foreground card highlights still follow the pointer.
      }else if(target.closest('.vd-light-columns')){
        background.current?.style.removeProperty('--alive-grid-x');
        background.current?.style.removeProperty('--alive-grid-y');
      }else{
        background.current?.style.setProperty('--alive-grid-x',x+'px');
        background.current?.style.setProperty('--alive-grid-y',y+'px');
      }
      const card=target.closest<HTMLElement>('[data-alive-card],.alive-spot');
      if(active!==card)reset(active);
      active=card||undefined;
      if(card){
        const base=card.getBoundingClientRect(),px=Math.max(0,Math.min(1,(x-base.left)/base.width)),py=Math.max(0,Math.min(1,(y-base.top)/base.height));
        // The glow layer exists only while lit (alive-motion.css): unlit it is fully transparent anyway.
        card.dataset.aliveLit='true';card.style.setProperty('--alive-x',px*100+'%');card.style.setProperty('--alive-y',py*100+'%');
        card.style.setProperty('--alive-rx',(7-14*py)+'deg');card.style.setProperty('--alive-ry',(16*px-8)+'deg');
      }
    };
    let hovered:string|undefined;
    const highlight=(event?:Event)=>{
      const current=event?.target instanceof Element?event.target.closest<HTMLElement>('[data-alive-person]'):null;
      const id=current?.dataset.alivePerson;
      if(id===hovered)return;
      hovered=id;
      frame.dataset.aliveDim=String(!!id);
      frame.querySelectorAll<HTMLElement>('[data-alive-person]').forEach(node=>{node.dataset.active=String(node.dataset.alivePerson===id);});
    };
    const move=(event:PointerEvent)=>{
      if(event.pointerType!=='mouse'||!pointer.matches||!canMove())return;
      next=event;
      if(scrolling)return;
      highlight(event);
      if(!raf)raf=requestAnimationFrame(render);
    };
    const scroll=()=>{
      if(!scrolling){scrolling=true;frame.dataset.aliveScrolling='true';cancelAnimationFrame(raf);raf=0;}
      clearTimeout(scrollTimer);
      scrollTimer=setTimeout(()=>{
        scrolling=false;delete frame.dataset.aliveScrolling;
        if(!next)return;
        // A stationary mouse now points at another card. Measure that card only
        // after scrolling settles, using the most recent pointer coordinates.
        next={clientX:next.clientX,clientY:next.clientY,target:document.elementFromPoint(next.clientX,next.clientY)};
        if(!raf)raf=requestAnimationFrame(render);
      },180);
    };
    const resetPointer=()=>{
      highlight();
      cancelAnimationFrame(raf);raf=0;next=undefined;
      reset(active);active=undefined;
      background.current?.style.removeProperty('--alive-grid-x');
      background.current?.style.removeProperty('--alive-grid-y');
    };
    const visibility=()=>{if(!canMove())resetPointer();};
    const top=frame.querySelector('.pm-root :is(.top,header)')??frame.querySelector(':scope > .hb > :is(.top,header)');
    // Measure at most once per frame, after animations have updated, and write only a new value.
    // Reading the header in every scroll event forced an extra layout per event on a busy page.
    // Once the header is more than a screen above the view its bottom is off screen and the clip
    // stays 0, so scrolling further down a long page measures nothing until it comes back near.
    let clipFrame=0,headerNear=true;
    const measureHeader=()=>{const value=Math.max(0,top?.getBoundingClientRect().bottom||0)+'px';if(value!==headerClip.current||background.current?.style.getPropertyValue('--alive-header-bottom')!==value){headerClip.current=value;background.current?.style.setProperty('--alive-header-bottom',value);}};
    const clipHeader=()=>{if(headerNear&&!clipFrame)clipFrame=requestAnimationFrame(()=>{clipFrame=0;measureHeader();});};
    const headerSize=new ResizeObserver(measureHeader);
    const headerView=new IntersectionObserver(entries=>{headerNear=entries[entries.length-1].isIntersecting;measureHeader();},{rootMargin:'100% 0px 0px 0px'});
    if(top){headerSize.observe(top);headerView.observe(top);window.addEventListener('scroll',clipHeader,{passive:true});measureHeader();}
    frame.addEventListener('pointermove',move,{passive:true});
    frame.addEventListener('wheel',scroll,{passive:true});
    document.addEventListener('scroll',scroll,{passive:true,capture:true});
    frame.addEventListener('pointerleave',resetPointer);
    document.addEventListener('visibilitychange',visibility);
    reduced.addEventListener('change',visibility);
    pointer.addEventListener('change',resetPointer);
    return ()=>{
      headerSize.disconnect();headerView.disconnect();cancelAnimationFrame(clipFrame);
      window.removeEventListener('scroll',clipHeader);
      frame.removeEventListener('pointermove',move);
      frame.removeEventListener('wheel',scroll);
      document.removeEventListener('scroll',scroll,true);clearTimeout(scrollTimer);delete frame.dataset.aliveScrolling;
      frame.removeEventListener('pointerleave',resetPointer);
      document.removeEventListener('visibilitychange',visibility);
      reduced.removeEventListener('change',visibility);
      pointer.removeEventListener('change',resetPointer);
      resetPointer();
    };
  },[enabled,scope,low]);

  return {layer,background:backgroundRef,beam,sparks,ripple,confetti,dust};
}

export function AliveLayer({layer}:{layer:MotionRoot}) {
  return <div className="alive-layer" ref={layer} aria-hidden="true"/>;
}

// The mouse grid for pages outside PageMotionFrame (数字人、混剪、去重). Only the
// grid: no beams or ticker, and a re-render only checks which .hb is the host,
// so pages that poll a lot stay as cheap as before.
export function AliveGridFrame({children}:{children:ReactNode}) {
  const root=useRef<HTMLDivElement>(null);
  useOffscreenPaint(root,'.dm-row,.hb:not(.make-page) .hero');
  const [host,setHost]=useState<HTMLElement|null>(null),[hosts,setHosts]=useState(0);
  const seen=useRef<{host:Element|null;top:Element|null}>({host:null,top:null});
  // A page can swap its .hb or its header (混剪 while loading); re-attach so the header clip follows.
  const alive=useAliveMotion(root,true,String(hosts));
  useLayoutEffect(()=>{
    const next=root.current?.querySelector<HTMLElement>(':scope > .hb')??null;
    const top=next?.querySelector(':scope > :is(.top,header)')??null;
    if(next===seen.current.host&&top===seen.current.top)return;
    seen.current={host:next,top};
    setHost(next);setHosts(n=>n+1);
  });
  return <div className="alive-grid-frame" ref={root}>{children}{host&&createPortal(<div className="alive-background" ref={alive.background} aria-hidden="true"><i className="alive-grid"/></div>,host)}<AliveLayer layer={alive.layer}/></div>;
}

export function useVisibleClock(interval:number,enabled=true,clock:()=>number=Date.now) {
  const [now,setNow]=useState(clock);
  useEffect(()=>{
    if(!enabled)return;
    let timer:ReturnType<typeof setInterval>|undefined;
    const sync=()=>{
      clearInterval(timer);
      if(document.hidden)return;
      setNow(clock());
      timer=setInterval(()=>setNow(clock()),interval);
    };
    sync();
    document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  },[interval,enabled,clock]);
  return now;
}

export const aliveNumber=(value:number)=>new Intl.NumberFormat('en-US').format(value);
export function AliveNumber({value,delay}:{value:number|string;delay?:number}) {
  return <span className="alive-number"><PageNumber value={value} roll={{mode:'change',duration:360,step:28,delay}}/></span>;
}

export function heat(value:number,bounds:readonly [number,number,number]=[.7,1.2,2]) {
  return value<bounds[0]?0:value<bounds[1]?1:value<bounds[2]?2:3;
}
export function Heat({tier,detail}:{tier?:number;detail?:string}) {
  if(tier===undefined)return null;
  return <span className="alive-heat" data-tier={tier} data-pm-loop="true"><span>{tier>=2&&<i aria-hidden="true"/>}{['降温','平稳','升温','爆了'][tier]}</span>{detail&&<small>{detail}</small>}</span>;
}

type Standing={id:string;name:string;count:number};
export type Battle={total:number;planned?:number;rank?:Standing[];now:number};
export const publishHourlyHeat=[.5,2,4] as const;

export function TodayBattle({data,dataPhase,compact=false}:{data?:Battle;dataPhase?:'waiting'|'failed'|'landing';compact?:boolean}) {
  const now=useVisibleClock(60_000,!!data);
  const list=useRef<HTMLOListElement>(null);
  const panel=useRef<HTMLElement>(null);
  const previous=useRef(new Map<string,{position:number;top?:number;count:number}>());
  const fx=useAliveMotion(panel as MotionRoot,!!data);
  const rank=[...(data?.rank||[])].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN'));
  const visibleRank=rank.slice(0,4);
  useLayoutEffect(()=>{
    if(!data)return;
    const next=new Map(rank.map((row,position)=>[row.id,{position,count:row.count,top:undefined as number|undefined}]));
    for(const row of Array.from(list.current?.children||[]) as HTMLElement[]){
      const id=row.dataset.standing!,current=next.get(id)!;
      const {count,position}=current,top=row.getBoundingClientRect().top;
      const before=previous.current.get(id);
      current.top=top;
      if(!before||count<=before.count||!canMove()||!inViewport(row))continue;
      if(position<before.position){
        const distance=before.top===undefined?row.offsetHeight:before.top-top;
        if(distance>2)row.animate([{transform:'translateY('+distance+'px)'},{transform:'none'}],{duration:620,easing:rebound});
        fx.sparks(row);
      }
      const delta=element(row,'alive-rank-delta');
      delta.textContent='+'+(count-before.count);
      const anim=delta.animate([{opacity:0,transform:'translateY(6px)'},{opacity:1,offset:.2},{opacity:1,offset:.75},{opacity:0,transform:'translateY(-6px)'}],{duration:1400,fill:'both'});
      anim.addEventListener('finish',()=>delta.remove(),{once:true});
      anim.addEventListener('cancel',()=>delta.remove(),{once:true});
    }
    previous.current=next;
  },[rank.map(r=>r.id+':'+r.count).join('|')]);
  const standby=dataPhase==='waiting'||dataPhase==='failed';
  if(standby)return <section className="alive-battle alive-spot vd-battle-standby" data-pm-loop="true" aria-label="今天战况">
    <i className="vd-card-scan" aria-hidden="true"/><h4>今天战况</h4>
    <div className="alive-battle-steps" aria-hidden="true">{Array.from({length:32},(_,i)=><i key={i} style={{'--vd-delay':i*28+'ms'} as CSSProperties}/>)}</div>
  </section>;
  if(!data)return null;
  const hour=Math.max(1,((now+8*3600000)%86400000)/3600000);
  const planned=data.planned;
  const steps=compact?32:planned??0;
  const completed=compact?Math.round(Math.min(1,data.total/Math.max(1,planned??0))*steps):data.total;
  return <section className="alive-battle alive-spot" data-pm-loop="true" ref={panel} aria-label="今天战况">
    {compact&&<i className="vd-card-scan" aria-hidden="true"/>}<h4>今天战况 <Heat tier={heat(data.total/hour,publishHourlyHeat)}/></h4>
    <div className="alive-battle-count">{dataPhase==='landing'?<PageNumber value={data.total} roll={{mode:'enter',duration:700,step:90,delay:400,interrupt:0}}/>:<AliveNumber value={data.total}/>} <small>条今天已发</small></div>
    {planned!==undefined&&planned>0&&<>
      <div className="alive-battle-steps" aria-hidden="true">{Array.from({length:steps},(_,i)=><i key={i} data-step={i<completed?'done':i===completed?'next':''} style={compact?{'--vd-delay':i*24+'ms'} as CSSProperties:undefined}/>)}</div>
      <small>发布单今天排了 {planned} 条 · 还剩 {Math.max(0,planned-data.total)} 条</small>
    </>}
    {!!visibleRank.length&&<ol ref={list}>{visibleRank.map(row=><li key={row.id} data-standing={row.id}><span>{row.name}</span><b><AliveNumber value={row.count}/></b></li>)}</ol>}
    <AliveLayer layer={fx.layer}/>
  </section>;
}

// The ticker hides while any dialog or mask is open. This used to be a body:has(...) rule, but a
// :has() anchored on body made Chrome re-check it for every element added or removed anywhere,
// and each check restyled every img and button on the page (on the company data page: once per
// arriving cover while scrolling). Watching the few things that can open a dialog costs nothing.
const openDialog=':is(.mask,[role="dialog"],[role="alertdialog"],dialog[open]):not([hidden])';
const dialogLike='.mask,[role="dialog"],[role="alertdialog"],dialog';
const wasDialogLike=/(^|\s)mask(\s|$)|^(dialog|alertdialog)$/;
function useDialogOpen() {
  const [open,setOpen]=useState(false);
  useLayoutEffect(()=>{
    let current=false;
    const check=()=>{const next=!!document.body.querySelector(openDialog);if(next!==current){current=next;setOpen(next);}};
    const adds=(node:Node)=>node instanceof Element&&(node.matches(openDialog)||!!node.querySelector(openDialog));
    const observer=new MutationObserver(records=>{
      for(const record of records){
        const target=record.target as Element;
        const relevant=record.type==='attributes'
          ?target.matches(dialogLike)||wasDialogLike.test(record.oldValue||'')
          :(current&&record.removedNodes.length>0)||Array.prototype.some.call(record.addedNodes,adds);
        if(relevant){check();return;}
      }
    });
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeOldValue:true,attributeFilter:['class','role','open','hidden']});
    check();
    return()=>observer.disconnect();
  },[]);
  return open;
}

export function AliveTicker({root,anchor='.hero .big',label,value,detail,series}:{root:MotionRoot;anchor?:string;label:string;value?:number|string;detail?:string;series?:readonly (number|null)[]}) {
  const [show,setShow]=useState(false);
  const dialog=useDialogOpen();
  useEffect(()=>{
    const target=root.current?.querySelector(anchor);
    if(!target){setShow(false);return;}
    const observer=new IntersectionObserver(([entry])=>setShow(!entry.isIntersecting&&entry.boundingClientRect.bottom<=0));
    observer.observe(target);
    return()=>observer.disconnect();
  },[root,anchor,value!==undefined]);
  if(value===undefined)return null;
  const known=series?.filter((n):n is number=>n!==null)||[];
  const max=Math.max(1,...known),min=Math.min(...known,0);
  const points=known.map((y,i)=>(100*i/Math.max(1,known.length-1))+','+(21-19*(y-min)/(max-min||1))).join(' ');
  return <aside className="alive-ticker" data-show={show} data-dialog-open={dialog||undefined} aria-hidden={!show}><span>{label}</span><b><AliveNumber value={value}/></b>{detail&&<small>{detail}</small>}{points&&<svg viewBox="0 0 100 24"><polyline points={points}/></svg>}</aside>;
}

export function HotEmbers({items=[]}:{items?:{x:number;delay:number;life:number}[]}) {
  return <span className="alive-embers" aria-hidden="true">{items.map((p,i)=><i key={i} style={{'--ember-x':p.x+'%','--ember-delay':p.delay+'ms','--ember-life':p.life+'ms'} as CSSProperties}/>)}</span>;
}

export function ExtractWater({progress}:{progress?:number}) {
  return <span className="alive-water" data-indeterminate={progress===undefined} style={{'--alive-water':(progress??0)+'%'} as CSSProperties} aria-hidden="true"/>;
}

export function AliveCountdown({at,previous,label,ring=false,clock=Date.now,onElapsed}:{at?:number;previous?:number;label:string;ring?:boolean;clock?:()=>number;onElapsed?:()=>void}) {
  const host=useRef<HTMLDivElement>(null);
  const [visible,setVisible]=useState(true);
  // The timer drives renders; read again when a workspace response recalibrates the clock.
  useVisibleClock(1000,!!at&&visible,clock);
  const now=clock();
  const elapsed=useRef<number>();
  useEffect(()=>{
    if(at&&at<=now&&elapsed.current!==at){elapsed.current=at;onElapsed?.();}
  },[at,now,onElapsed]);
  useEffect(()=>{
    const node=host.current;
    if(!node)return;
    const observer=new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting));
    observer.observe(node);
    return()=>observer.disconnect();
  },[at]);
  if(!at||at<=now)return null;
  const seconds=Math.ceil((at-now)/1000),days=Math.floor(seconds/86400);
  const clockText=[(ring?Math.floor(seconds/3600):Math.floor(seconds/3600)%24),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
  const ratio=previous&&previous<at?Math.max(0,Math.min(1,(now-previous)/(at-previous))):undefined;
  return <div ref={host} className={ring?'alive-countdown':'alive-holiday'} data-pm-loop="true">
    {ring&&ratio!==undefined&&<svg className="alive-countdown-ring" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="13"/><circle cx="16" cy="16" r="13" pathLength="1" strokeDasharray={ratio+' 1'}/></svg>}
    <span>{label}</span>
    {!ring&&days>0&&<span><AliveNumber value={days}/> 天</span>}
    <AliveNumber value={clockText}/>
    {!ring&&<span>· 该备片了</span>}
  </div>;
}
