import {useContext,useEffect,useLayoutEffect,useRef,useState,type KeyboardEventHandler} from 'react';
import {useCover} from '../../components/CoverImage';
import {canMove,PageNumber,play,swapPageText} from '../motion/PageMotion';
import '../../styles/motion/data-motion.css';
import {LoginArrivalContext} from '../auth/LoginDoor';

type Mode='enter'|'change'|'static'|'landing';
export type DataPhase='waiting'|'failed'|'landing';
const fade=[{opacity:0},{opacity:1}];
const rise=[{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}];
const barEase='cubic-bezier(.5,0,.15,1)';
const stampEase='cubic-bezier(.3,.6,.2,1)';
const gold='rgba(245,166,35,0)';

const coverLoops=new Set<Element>();
let coverObserver:IntersectionObserver|undefined;
function useCoverLoops(ref:{current:HTMLElement|null}){
  const nodes=useRef(new Set<HTMLElement>());
  useLayoutEffect(()=>{
    const host=ref.current;if(!host||typeof IntersectionObserver==='undefined')return;
    coverObserver||=new IntersectionObserver(entries=>{for(const entry of entries)(entry.target as HTMLElement).dataset.pmVisible=String(entry.isIntersecting);});
    const next=new Set<HTMLElement>(host.matches('[data-pm-loop="self"]')?[host]:host.querySelectorAll<HTMLElement>('[data-pm-loop="self"]'));
    for(const node of nodes.current)if(!next.has(node)){coverObserver.unobserve(node);coverLoops.delete(node);nodes.current.delete(node);}
    for(const node of next)if(!nodes.current.has(node)){nodes.current.add(node);coverLoops.add(node);node.dataset.pmVisible='false';coverObserver.observe(node);}
  });
  useLayoutEffect(()=>()=>{for(const node of nodes.current){coverObserver?.unobserve(node);coverLoops.delete(node);}nodes.current.clear();if(!coverLoops.size){coverObserver?.disconnect();coverObserver=undefined;}},[]);
}

// Pre-layout the same cosine count at display-frame intervals once, then let
// the native animator select its line. No text replacement or layout read/write in
// a per-frame JS callback. The final accessible text always reserves its size.
const counts=new Set<()=>void>(),countFormat=new Intl.NumberFormat('en-US');
let countMedia:MediaQueryList|undefined;
const stopHiddenCounts=()=>{if(!canMove())for(const stop of [...counts])stop();};
function count(element:HTMLElement,duration:number,delay:number) {
  const final=element.querySelector<HTMLElement>('.pm-count-final');
  const text=final?.textContent||'';
  if(!final||!/^\+?\d[\d,]*$/.test(text))return ()=>{};
  const goal=Number(text.replaceAll(',',''));
  if(!Number.isSafeInteger(goal)||goal<=0)return ()=>{};
  const number=document.createElement('span');
  number.className='pm-count-live';
  number.setAttribute('aria-hidden','true');
  const prefix=text.startsWith('+')?'+':'';
  const track=document.createElement('span');track.className='pm-count-track';
  const frames=Math.ceil(duration/(1000/60)),lines:string[]=[];
  for(let i=0;i<=frames;i++){
    lines.push(prefix+countFormat.format(Math.floor(goal*(1-Math.cos(Math.PI*i/frames))/2)));
  }
  // One preformatted text node, rather than a DOM element for every frame.
  track.textContent=lines.join('\n');number.append(track);
  element.append(number);
  final.style.opacity='0';
  const animation=track.animate([{transform:'translateY(0)'},{transform:'translateY(-'+frames+'lh)'}],{duration,delay,easing:'steps('+frames+',end)',fill:'backwards'});
  const changes=new MutationObserver(()=>{if(final!.textContent!==text)stop();});
  changes.observe(final,{childList:true,characterData:true,subtree:true});
  let stopped=false;
  function stop(){
    if(stopped)return;stopped=true;
    counts.delete(stop);changes.disconnect();animation.cancel();number.remove();final!.style.removeProperty('opacity');
    if(!counts.size){document.removeEventListener('visibilitychange',stopHiddenCounts);countMedia?.removeEventListener('change',stopHiddenCounts);countMedia=undefined;}
  }
  animation.addEventListener('finish',stop,{once:true});
  counts.add(stop);
  if(counts.size===1){countMedia=matchMedia('(prefers-reduced-motion: reduce)');countMedia.addEventListener('change',stopHiddenCounts);document.addEventListener('visibilitychange',stopHiddenCounts);}
  return stop;
}

export function DataCover({source,title,kind,open,openKey,watchReady}:{source?:string|null;title?:string;kind:'hit'|'row'|'drawer';open?:(event?:React.MouseEvent<HTMLElement>)=>void;openKey?:KeyboardEventHandler<HTMLImageElement>;watchReady?:boolean}){
  const authenticated=!!source;
  const coverRef=useRef<HTMLElement>(null);
  const resolved=useCover(source||undefined,coverRef);
  // A pending image can become a title cover in a child-only render. Subscribe
  // here so the replacement does not wait for the whole page's next render.
  useCoverLoops(coverRef);

  const hit=kind==='hit';
  const url=authenticated?resolved:source;
  if(watchReady){
    const image=url?<img src={url} alt="" className={authenticated?'vd-cover-arrived':undefined}/>:kind==='drawer'||url===undefined
      ?<span className="vd-cover-glass" aria-hidden="true"/>
      :<span className={'alive-title-cover'+(kind==='row'?' alive-title-row':'')} data-pm-loop="self"><b>{title}</b><small>没抓到封面，先用标题</small></span>;
    const cover=<>{image}<span className="vd-watch-mark" aria-hidden="true"/></>;
    return kind==='row'?<span ref={coverRef as any} className="vd-watch-cover">{cover}</span>:
      <button ref={coverRef as any} type="button" className="vd-watch-cover" aria-label="看这条片子" onClick={event=>{event.stopPropagation();open?.(event);}}>{cover}</button>;
  }
  if(authenticated&&url===undefined){
    return hit
      ?<button ref={coverRef as any} type="button" className="vd-cover-glass vd-cover-pending" data-pm-loop="self" aria-label={'看片子：'+title} onClick={open}/>
      :<span ref={coverRef as any} className="vd-cover-glass vd-cover-pending" data-pm-loop="self" aria-hidden="true"/>;
  }
  if(url)return <img ref={coverRef as any} src={url} className={authenticated?'vd-cover-arrived':undefined} alt={hit?title:''} role={hit?'button':undefined}
    tabIndex={hit?0:undefined} onClick={open} onKeyDown={openKey}/>;
  if(kind==='drawer')return <span className="vd-cover-glass" aria-hidden="true"/>;
  const fallback=<><b>{title}</b><small>没抓到封面，先用标题</small></>;
  // The title cover loops on its own, so it carries its own offscreen pause (data-pm-loop). Hit
  // cards themselves are marked only for the first place (its ring loops; Data.tsx pmLoop): marking
  // every hit card toggled data-pm-visible ~3000 times in a few seconds of scrolling the company
  // data page, each toggle restyling the whole card.
  return hit
    ?<button ref={coverRef as any} className="alive-title-cover" type="button" data-pm-loop="self" onClick={open}>{fallback}</button>
    :<div ref={coverRef as any} className="alive-title-cover alive-title-row" data-pm-loop="self">{fallback}</div>;
}

const strip=Array.from({length:31},(_,i)=>i%10);
function StandbyNumber({text,phase,main,index}:{text:string;phase:DataPhase;main:boolean;index:number}){
  const root=useRef<HTMLSpanElement>(null);
  const wheels=useRef(new Map<string,Animation>());
  const fromShape=useRef('');
  if(phase==='waiting')fromShape.current=text;
  const landing=phase==='landing';
  const extra=landing?Math.max(0,fromShape.current.length-text.length):0;
  useLayoutEffect(()=>{
    const host=root.current!;
    const running=wheels.current;
    if(!host){running.forEach(a=>a.cancel());running.clear();return;}
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const columns=[...host.querySelectorAll<HTMLElement>('[data-vd-wheel]')];
    const keys=new Set(columns.map(col=>col.dataset.vdWheel));
    for(const [key,animation] of running)if(!keys.has(key)){animation.cancel();running.delete(key);}
    let visible=false;
    columns.forEach((col,i)=>{
      const key=col.dataset.vdWheel!,prior=running.get(key);
      const track=col.firstElementChild as HTMLElement;
      const digit=Number(col.dataset.digit);
      const speed=1150+(i*173)%700;
      const priorDuration=Number(prior?.effect?.getTiming().duration)||speed;
      const position=Number(prior?.currentTime??0)%priorDuration/priorDuration;
      prior?.cancel();
      if(phase==='waiting'){
        const animation=track.animate([{transform:'translateY(0)'},{transform:'translateY(-10lh)'}],{duration:speed,iterations:Infinity});
        animation.pause();
        running.set(key,animation);
      }else if(landing){
        const target=-(20+digit);
        track.style.transform='translateY('+target+'lh)';
        if(!media.matches&&canMove()){
          const delay=main?0:320+index*110;
          const animation=track.animate([
            {transform:'translateY('+(-10*position)+'lh)'},
            {transform:'translateY('+(target-.08)+'lh)',offset:.86},
            {transform:'translateY('+target+'lh)'}
          ],{duration:(main?900:700)+i*(main?130:90),delay,easing:'cubic-bezier(.25,.6,.3,1)',fill:'backwards'});
          running.set(key,animation);
        }
      }
    });
    const sync=()=>{
      if(phase!=='waiting')return;
      for(const a of running.values()){
        if(visible&&!document.hidden&&!media.matches)a.play();
        else a.pause();
      }
    };
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
    if(phase==='waiting')observer.observe(host);
    document.addEventListener('visibilitychange',sync);media.addEventListener('change',sync);
    return()=>{observer.disconnect();document.removeEventListener('visibilitychange',sync);media.removeEventListener('change',sync);};
  },[phase,text,main,index]);
  useLayoutEffect(()=>()=>{wheels.current.forEach(a=>a.cancel());wheels.current.clear();},[]);
  if(phase==='failed')return <span>—</span>;
  return <span ref={root} className="vd-wheel-number" aria-label={landing?text:undefined} aria-hidden={!landing||undefined}>
    <span className="vd-wheel-final" aria-hidden="true">{landing?text:'—'}</span>
    <span className="vd-wheel-strips" aria-hidden="true">
      {extra>0&&<span className="vd-wheel-shrink">{fromShape.current.slice(0,extra).replace(/0/g,'–')}</span>}
      {[...text].map((c,i)=>{
        const key=text.length-i;
        const cls=landing&&key>fromShape.current.length?' vd-wheel-new':'';
        return /\d/.test(c)
          ?<span key={key} className={'vd-wheel-col'+cls} data-vd-wheel={key} data-digit={c}><span>{strip.map((n,j)=><span key={j}>{n}</span>)}</span></span>
          :<span key={key} className={cls||undefined}>{c}</span>;
      })}
    </span>
  </span>;
}
export function DataNumber({value,kind,index,mode='static',phase,interrupt,delay=0}:{value:unknown;kind:'big'|'compare'|'mini'|'account';index:number;mode?:Mode;phase?:DataPhase;interrupt:number;delay?:number}){
  const text=String(value??'');
  if(kind==='compare'&&phase==='landing')return <PageNumber value={text} roll={{mode:'enter',duration:650,step:80,delay:350,interrupt}}/>;
  if(kind==='compare')return <CompareNumber text={text} mode={mode==='landing'?'enter':mode} interrupt={interrupt} delay={delay}/>;
  if(kind==='account')return <PageNumber value={text} roll={{mode:mode==='landing'?'enter':mode,duration:620,step:60,interrupt,delay}}/>;
  if(phase)return <StandbyNumber text={text} phase={phase} main={kind==='big'} index={index}/>;
  const main=kind==='big';
  const entering=mode==='enter';
  const duration=main?(entering?950:700):(entering?700:600);
  const step=main?(entering?130:90):(entering?90:70);
  return <PageNumber value={text} roll={{mode:mode==='landing'?'static':mode,duration,step,interrupt,delay:delay+(main?(entering?80:0):entering?520+index*90:index*60)}}/>;
}

function CompareNumber({text,mode,interrupt,delay}:{text:string;mode:Mode;interrupt:number;delay:number}){
  const ref=useRef<HTMLSpanElement>(null);
  const deferred=useContext(LoginArrivalContext)?.deferred;
  useLayoutEffect(()=>{
    if(!deferred&&mode==='enter'&&canMove())return count(ref.current!,1300,delay+350);
  },[text,interrupt,deferred]);
  return <span className="pm-compare-count" ref={ref}><span className="pm-count-final"><PageNumber value={text} roll={{mode:mode==='enter'||mode==='landing'?'static':mode,duration:600,step:80,interrupt}}/></span></span>;
}

export function DataRowNumber({value,mode,delay=520,interrupt}:{value:string;mode?:Mode;delay?:number;interrupt:number}){
  if(mode!=='landing')return <span className="pm-count-final">{value}</span>;
  const plus=value.startsWith('+');
  return <>{plus&&'+'}<PageNumber value={plus?value.slice(1):value} roll={{mode:'enter',duration:620,step:60,delay,interrupt}}/></>;
}

export function DataLabel({value,mode,interrupt}:{value:string;mode:Mode;interrupt:number}){
  const previous=useRef<string>();
  const ref=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const before=previous.current;
    previous.current=value;
    if(mode==='change'&&before!==value){
      const animations=swapPageText(ref.current!,before,60);
      return()=>animations.forEach(a=>a.cancel());
    }
  },[value,interrupt]);
  return <span className="pm-label-swap" ref={ref}><span className="pm-swap-next">{value}</span></span>;
}

export function useDataMotion(root:{current:HTMLDivElement|null}, v:Record<string,any>, enabled:boolean,low:boolean){
  useLayoutEffect(()=>{
    if(!enabled||low||!['enter','landing'].includes(v.pmDataMotion)||!canMove())return;
    const hero=root.current?.querySelector<HTMLElement>('.data-page .hero');
    if(!hero)return;
    const animations:Animation[]=[];
    const animate=(el:HTMLElement|null,frames:Keyframe[],duration:number,delay:number)=>{
      if(!el)return;
      const animation=play(el,frames,duration,delay);
      if(animation)animations.push(animation);
    };
    if(v.pmDataMotion==='landing'){
      animate(hero.querySelector('.lab'),rise,600,260);
      animate(hero.querySelector('.vd-summary-line'),rise,600,350);
      animate(hero.querySelector('.big .dot'),[{boxShadow:'0 0 0 0 rgba(245,166,35,.9)'},{boxShadow:'0 0 0 34px '+gold}],1100,0);
      hero.querySelectorAll<HTMLElement>('.alive-side > :is(.card,.alive-battle)').forEach((card,i)=>{
        const height=Math.max(1,card.offsetHeight),start=160+150*i;
        for(const child of Array.from(card.children) as HTMLElement[]){
          if(child.matches('.vd-card-scan,h4,.alive-battle-steps,.alive-layer,ol'))continue;
          const portion=(child.offsetTop+child.offsetHeight*.5)/height;
          animate(child,[{opacity:0,clipPath:'inset(0 0 100% 0)'},{opacity:1,clipPath:'inset(0)'}],380,start+portion*700);
        }
        animate(card.querySelector('h4 > :last-child'),fade,400,start+300);
      });
      hero.querySelectorAll<HTMLElement>('.alive-battle li').forEach((row,i)=>animate(row,[{opacity:0,transform:'translateX(-12px)'},{opacity:1,transform:'none'}],500,640+i*80));
      root.current?.querySelectorAll<HTMLElement>('.hits > .hit:not(.vd-placeholder),.mrows > .row:not(.h,.vd-placeholder)').forEach((el,i)=>{
        if(i>=8||el.getBoundingClientRect().top>=innerHeight)return;
        animate(el,[{opacity:0,transform:'perspective(1000px) translateY(30px) rotateX(18deg)'},{opacity:1,transform:'none'}],800,700+i*80);
        animate(el.querySelector('.alive-medal'),[{opacity:0,transform:'scale(2.2) rotate(-25deg)'},{opacity:1,transform:'scale(.9)',offset:.7},{opacity:1,transform:'none'}],520,1300+i*160);
      });
      return()=>animations.forEach(a=>a.cancel());
    }
    const base=v.pmBigDelay||0;
    animate(hero.querySelector('.lab'),rise,500,base);
    animate(hero.querySelector('.sub'),rise,600,base+350);
    hero.querySelectorAll<HTMLElement>('.minis > div').forEach((el,i)=>animate(el,rise,600,base+500+i*90));
    const digits=(hero.querySelector('.pm-odometer')?.getAttribute('aria-label')||'').replace(/\D/g,'').length;
    const settle=Math.max(1480,1030+(digits-1)*130);
    const dot=hero.querySelector<HTMLElement>('.big .dot');
    animate(dot,[{transform:'scale(0)'},{transform:'scale(1.35)',offset:.5},{transform:'scale(1)'}],520,base+settle);
    animate(dot,[{boxShadow:'0 0 0 0 rgba(245,166,35,.5)'},{boxShadow:'0 0 0 18px '+gold}],950,base+settle+220);
    return()=>animations.forEach(a=>a.cancel());
  },[enabled,low,v.pmDataSerial,v.pmDataInterrupt]);

  useLayoutEffect(()=>{
    if(!enabled||low||!v.ready||v.standby||!canMove())return;
    const host=root.current!;
    const cleanups:(()=>void)[]=[];
    let stamped=0,queued=0;
    const rows=[...host.querySelectorAll<HTMLElement>('.data-page .rows > :is(.row,.mem,.acc,.grp):not(.h,.vd-placeholder)')];
    const animateRow=(row:HTMLElement,delay:number,queueStamp:boolean)=>{
      if(!canMove())return;
      const bar=row.querySelector<HTMLElement>('.bar > i');
      const label=row.querySelector<HTMLElement>('.tag');
      const number=row.querySelector<HTMLElement>('.y > b');
      const hasBar=!!bar&&parseFloat(bar.style.width)>0;
      const goldRow=label?.classList.contains('up')||bar?.classList.contains('g');
      const animations:Animation[]=[];
      const add=(element:HTMLElement,frames:Keyframe[],ms:number,start:number,ease?:string,fill?:FillMode)=>{
        const animation=play(element,frames,ms,start,ease,fill);
        if(animation)animations.push(animation);
      };
      if(v.pmDataMotion==='landing'&&!row.matches('.row'))add(row,[{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0)'}],640,Math.max(0,delay-80),'cubic-bezier(.7,0,.2,1)');
      if(bar&&hasBar){
        add(bar,[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],800,delay,barEase);
        const head=document.createElement('span');
        head.className='vd-head'+(goldRow?' gold':'');
        head.setAttribute('aria-hidden','true');
        // The track has the bar's final width. Moving it by its own width puts
        // the dot centre at 0 -> bar width, without reading offsetWidth after
        // starting animations or appending DOM (a forced layout per row).
        const track=document.createElement('span');
        track.className='vd-head-track';track.style.width=bar.style.width;
        track.setAttribute('aria-hidden','true');track.append(head);bar.parentElement!.append(track);
        add(track,[{transform:'translate(-100%,-50%)'},{transform:'translate(0,-50%)'}],800,delay,barEase);
        add(head,[
          {opacity:0,easing:barEase},
          {opacity:1,offset:48/1220},
          {opacity:1,offset:800/1220,easing:'ease-out'},
          {opacity:0}
        ],1220,delay,'linear','none');
        animations.at(-1)?.addEventListener('finish',()=>track.remove(),{once:true});
        cleanups.push(()=>track.remove());
      }
      if(number)cleanups.push(count(number,800,delay));
      const stamp=label?.classList.contains('up')&&queueStamp&&stamped++<5;
      if(label&&stamp){
        const stampAt=delay+(hasBar?800:0);
        stampTag(label,row,stampAt,add,cleanups);
      }else if(label&&!label.classList.contains('up'))add(label,fade,400,delay);
      if(goldRow&&hasBar&&!stamp)add(row,[{backgroundColor:'rgba(245,166,35,.16)'},{backgroundColor:gold}],1100,delay+800,'ease-out','none');
      cleanups.push(()=>animations.forEach(a=>a.cancel()));
    };
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries)if(entry.isIntersecting){
        const row=entry.target as HTMLElement;observer.unobserve(row);animateRow(row,150,false);
      }
    });
    const positions=rows.map(row=>({row,rect:row.getBoundingClientRect()}));
    for(const {row,rect} of positions){
      if(queued<8&&rect.width&&rect.bottom>0&&rect.top<window.innerHeight){
        const reveal=row.dataset.pmRevealDelay===undefined?0:Number(row.dataset.pmRevealDelay)+760;
        animateRow(row,v.pmDataMotion==='landing'?520+queued++*60:150+queued++*240+reveal,true);
      }else observer.observe(row);
    }
    const watched=new WeakSet<Element>(rows);
    const additions=new MutationObserver(records=>{
      for(const record of records)for(const node of record.addedNodes){
        if(!(node instanceof HTMLElement))continue;
        const added=node.matches('.row,.mem,.acc,.grp')?[node]:[...node.querySelectorAll<HTMLElement>('.row,.mem,.acc,.grp')];
        for(const row of added)if(!watched.has(row)&&row.matches('.rows > :is(.row,.mem,.acc,.grp):not(.h,.vd-placeholder)')){watched.add(row);observer.observe(row);}
      }
    });
    additions.observe(host,{subtree:true,childList:true});
    const stop=()=>{additions.disconnect();observer.disconnect();cleanups.splice(0).forEach(clean=>clean());};
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const interrupt=()=>{if(!canMove())stop();};
    document.addEventListener('visibilitychange',interrupt);
    media.addEventListener('change',interrupt);
    return()=>{
      document.removeEventListener('visibilitychange',interrupt);
      media.removeEventListener('change',interrupt);
      stop();
    };
  },[enabled,low,v.ready,v.pmDataList]);

  useLayoutEffect(()=>{
    if(!enabled||!v.pmDataDrawer||!canMove())return;
    const tag=root.current?.querySelector<HTMLElement>('.drawer .tag');
    if(!tag)return;
    const animations:Animation[]=[];
    const cleanups:(()=>void)[]=[];
    const add=(element:HTMLElement,frames:Keyframe[],ms:number,start:number,ease?:string,fill?:FillMode)=>{
      const animation=play(element,frames,ms,start,ease,fill);
      if(animation)animations.push(animation);
    };
    if(tag.classList.contains('up'))stampTag(tag,tag.closest('.dw-hd') as HTMLElement,120,add,cleanups);
    else add(tag,fade,400,120);
    return()=>{animations.forEach(a=>a.cancel());cleanups.forEach(clean=>clean());};
  },[enabled,v.pmDataDrawer]);
}

function stampTag(tag:HTMLElement,row:HTMLElement,delay:number,add:(element:HTMLElement,frames:Keyframe[],ms:number,start:number,ease?:string,fill?:FillMode)=>void,cleanups:(()=>void)[]){
  add(tag,[{transform:'scale(2) rotate(-14deg)',opacity:0},{transform:'scale(.9) rotate(0deg)',opacity:1,offset:.7},{transform:'scale(1)',opacity:1}],460,delay,stampEase);
  const ring=document.createElement('span');
  ring.className='vd-tag-ring';
  ring.setAttribute('aria-hidden','true');
  tag.append(ring);
  add(ring,[{transform:'scale(1)',opacity:.85},{transform:'scale(1.5,2.1)',opacity:0}],650,delay+320,'ease-out','none');
  add(row,[{backgroundColor:'rgba(245,166,35,.16)'},{backgroundColor:gold}],1000,delay+300,'ease-out','none');
  add(row,[{transform:'translateY(0)'},{transform:'translateY(1.5px)',offset:.3},{transform:'translateY(0)'}],220,delay+320,undefined,'none');
  cleanups.push(()=>ring.remove());
}
