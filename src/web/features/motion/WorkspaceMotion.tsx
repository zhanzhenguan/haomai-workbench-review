import {useLayoutEffect,useRef,useState} from 'react';
import '../../styles/motion/workspace-motion.css';
import {canMove,PageNumber,play} from './PageMotion';

export function WorkbenchReadNumber({value,playing}:{value:string;playing:boolean}){
  return <PageNumber value={value} roll={{mode:playing?'enter':'static',duration:700,step:80,delay:700}}/>;
}

export function WorkbenchReadSeed(){
  const ref=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const seed=ref.current!,card=seed.parentElement!;
    const strip=card.querySelector('.video-data-progress');
    const count=card.querySelector('.ready .num');
    if(!strip||!count||!canMove())return;
    const rect=card.getBoundingClientRect(),start=strip.getBoundingClientRect(),end=count.getBoundingClientRect();
    const x=start.left,y=start.top+start.height/2;
    seed.style.left=(x-rect.left-card.clientLeft-5)+'px';
    seed.style.top=(y-rect.top-card.clientTop-5)+'px';
    const dx=end.left+end.width*.3-x,dy=end.top+end.height/2-y;
    const motion=play(seed,[
      {transform:'scale(0)',opacity:1},
      {transform:'scale(1.5)',opacity:1,offset:.32},
      {transform:'translate('+dx+'px,'+dy+'px) scale(2.6)',opacity:0}
    ],560,400,'cubic-bezier(.5,0,.2,1)');
    return()=>motion?.cancel();
  },[]);
  return <span className="vd-seed" ref={ref} aria-hidden="true"/>;
}

type SegmentRow={id:string;pmSegment?:string;label?:string};
export function PublishSegments({rows,paused=false,finished}:{rows:SegmentRow[];paused?:boolean;finished?:number}){
  const ref=useRef<HTMLDivElement>(null), previous=useRef<Map<string,string>>();
  const [celebrate]=useState(()=>!!finished&&Date.now()-finished<900&&canMove());
  const compact=rows.length>40;
  const completed=rows.filter(row=>['done','failed','uncertain'].includes(row.pmSegment||'')).length;
  const progress=completed/Math.max(1,rows.length);
  useLayoutEffect(()=>{
    const before=previous.current;
    previous.current=new Map(rows.map(row=>[row.id,row.pmSegment||'queued']));
    if(!before||!canMove()||compact)return;
    const segments=ref.current?.children;
    rows.forEach((row,index)=>{
      const el=segments?.item(index) as HTMLElement|undefined;
      if(!el||row.pmSegment!=='done'||before.get(row.id)==='done')return;
      const inner=el.firstElementChild as HTMLElement;
      play(inner,[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],600);
      play(el,[{transform:'scaleY(1)'},{transform:'scaleY(2.2)',offset:.3},{transform:'scaleY(1)'}],500,600);
    });
  },[rows,compact]);
  useLayoutEffect(()=>{
    if(!celebrate||!ref.current)return;
    const animations=[...ref.current.children].map((el,i)=>play(el as HTMLElement,[{transform:'scaleY(1)'},{transform:'scaleY(1.9)',offset:.4},{transform:'scaleY(1)'}],480,i*70));
    return()=>animations.forEach(a=>a?.cancel());
  },[celebrate]);
  useLayoutEffect(()=>{
    const el=ref.current;
    if(!el)return;
    const observer=new IntersectionObserver(([entry])=>{el.dataset.pmVisible=String(entry.isIntersecting);});
    observer.observe(el);
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const settle=()=>el.getAnimations({subtree:true}).filter(a=>!(a instanceof CSSAnimation)).forEach(a=>a.cancel());
    const sync=()=>{el.dataset.pmHidden=String(document.hidden);if(document.hidden||media.matches)settle();};
    sync();document.addEventListener('visibilitychange',sync);media.addEventListener('change',sync);
    return()=>{observer.disconnect();document.removeEventListener('visibilitychange',sync);media.removeEventListener('change',sync);settle();};
  },[]);
  if(!rows.length)return null;
  return <div className="pm-publish-segments" ref={ref} data-paused={paused} data-celebrate={celebrate} role="progressbar" aria-label="发布进度" aria-valuenow={completed} aria-valuemax={rows.length}>
    {compact?<span className="pm-publish-aggregate"><i style={{transform:'scaleX('+progress+')'}}/></span>:
      rows.map(row=><span key={row.id} data-segment={row.pmSegment||'queued'} title={row.label}><i/></span>)}
  </div>;
}
