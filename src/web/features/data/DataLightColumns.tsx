import {compareVideoPlays} from '../../../shared/video-data-ranking';
import {useEffect,useId,useMemo,useRef,useState,type CSSProperties,type MouseEvent,type PointerEvent} from 'react';
import {clamp,easeOut,mix,useDataCanvas,type CanvasFrame} from '../../utils/DataCanvas';
import type {DataPhase} from './DataMotion';
import '../../styles/data/data-light-columns.css';

export type LightColumn={id:string;name:string;value:number|null;riseCount?:number;accountCount?:number;freshness?:string;open?:()=>void};
type Bubble={x:number;y:number;size:number;speed:number;phase:number;burst:boolean};
type Tube={rank:number;fromRank:number;rankAt:number;value:number|null;level:number;from:number;target:number;levelAt:number;
  sloshAt:number;seed:number;lift:number;dim:number;bubbles:Bubble[];label:string;name:string;shownName:string;nameWidth:number};
const floor=320,glassHeight=220;
const namesFont='400 13px "Noto Sans SC","Microsoft YaHei",sans-serif';
const boldNamesFont='700 13px "Noto Sans SC","Microsoft YaHei",sans-serif';
const numbersFont='500 13px Inter,"Noto Sans SC",sans-serif';
const fmt=(n:number|null)=>n===null?'—':n.toLocaleString('en-US');
const bubble=(y:number,burst=false):Bubble=>({x:.2+Math.random()*.6,y,size:.7+Math.random()*1.15,speed:.05+Math.random()*.09,phase:Math.random()*Math.PI*2,burst});
function rounded(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number){
  ctx.beginPath();ctx.roundRect(x,y,w,h,r);
}
function fitName(ctx:CanvasRenderingContext2D,name:string,width:number){
  ctx.font=boldNamesFont;
  if(ctx.measureText(name).width<=width)return name;
  const chars=[...name];
  while(chars.length&&ctx.measureText(chars.join('')+'…').width>width)chars.pop();
  return chars.length?chars.join('')+'…':'';
}

function makeTube(item:LightColumn,rank:number,level:number,time:number):Tube{
  return {rank,fromRank:rank,rankAt:time-500,value:item.value,level,from:level,target:level,levelAt:time,
    sloshAt:-Infinity,seed:Math.random()*Math.PI*2,lift:0,dim:0,bubbles:[],label:fmt(item.value),
    name:item.name,shownName:item.name,nameWidth:-1};
}
function syncTubes(tubes:Map<string,Tube>,ordered:LightColumn[],phase:DataPhase|undefined,previous:DataPhase|undefined,time:number,reduced:boolean){
  const waiting=phase==='waiting'||phase==='failed',landing=phase==='landing'&&previous!=='landing';
  const old=[...tubes.values()];
  const max=Math.max(1,...ordered.map(item=>item.value??0));
  const keep=new Set<string>();
  ordered.forEach((item,i)=>{
    keep.add(item.id);
    const ratio=Math.sqrt(Math.max(0,item.value??0)/max);
    const target=waiting?(phase==='failed'?0:.12):ratio?Math.max(.04,ratio*.94):0;
    let t=tubes.get(item.id);
    if(!t||landing||waiting&&phase!==previous){
      const level=landing&&!reduced?(old[i]?.level??.12):target;
      t=makeTube(item,i,level,time);
      if(landing&&!reduced){t.target=target;t.levelAt=time+640+70*i;t.sloshAt=t.levelAt;}
      tubes.set(item.id,t);
    }else{
      if(t.rank!==i){t.fromRank=mix(t.fromRank,t.rank,easeOut((time-t.rankAt)/500));t.rank=i;t.rankAt=time;}
      if(t.target!==target){t.from=t.level;t.target=target;t.levelAt=time;}
      if(!waiting&&t.value!==item.value){
        t.value=item.value;t.label=fmt(item.value);
        if(item.value&&!reduced){t.sloshAt=time;for(let j=0;j<8;j++)t.bubbles.push(bubble(Math.random()*.26,true));}
      }
    }
    if(!waiting&&ratio){
      const want=3+Math.round(10*ratio);
      const steady=t.bubbles.filter(b=>!b.burst).slice(0,want);
      while(steady.length<want)steady.push(bubble(Math.random()));
      t.bubbles=[...steady,...t.bubbles.filter(b=>b.burst)];
    }else t.bubbles=[];
  });
  for(const id of tubes.keys())if(!keep.has(id))tubes.delete(id);
}

function drawTube(frame:CanvasFrame,t:Tube,item:LightColumn,cx:number,w:number,opacity:number,dark:boolean,waiting:boolean,labels:number,focused:boolean){
  const {ctx,time,dt,reduced}=frame;
  const lift=t.lift*7,top=floor-glassHeight-lift,bottom=floor-lift,x=cx-w/2;
  const inset=2.5,iw=w-2*inset,ih=glassHeight-2*inset;
  const liquid=ih*t.level,surface=bottom-inset-liquid,lead=t.rank===0&&!!item.value&&!waiting;
  const age=(time-t.sloshAt)/1000;
  const slosh=!reduced&&age>=0&&age<4?Math.exp(-age*2):0;
  const tick=time/1000;
  ctx.save();ctx.globalAlpha=opacity;
  if(lead||t.lift>.01){
    ctx.save();
    ctx.translate(cx,(top+bottom)/2);ctx.scale(w/2+17,glassHeight/2+14);
    const halo=ctx.createRadialGradient(0,0,0,0,0,1);
    halo.addColorStop(0,'rgba(245,166,35,'+(lead?.23+t.lift*.24:t.lift*.33)+')');
    halo.addColorStop(.60,'rgba(245,166,35,'+(lead?.10+t.lift*.12:t.lift*.14)+')');halo.addColorStop(1,'rgba(245,166,35,0)');
    ctx.fillStyle=halo;ctx.fillRect(-1,-1,2,2);ctx.restore();
  }
  const glass=ctx.createLinearGradient(x,0,x+w,0);
  const alpha=dark?[.10,.03,.08]:[.75,.28,.60];
  glass.addColorStop(0,'rgba(255,255,255,'+alpha[0]+')');glass.addColorStop(.45,'rgba(255,255,255,'+alpha[1]+')');
  glass.addColorStop(1,'rgba(255,255,255,'+alpha[2]+')');
  rounded(ctx,x,top,w,glassHeight,w/2);ctx.fillStyle=glass;ctx.fill();
  ctx.strokeStyle=dark?'rgba(255,255,255,.16)':'rgba(20,20,20,.13)';ctx.lineWidth=1;ctx.stroke();
  if(t.level>.002){
    ctx.save();rounded(ctx,x+inset,top+inset,iw,ih,iw/2);ctx.clip();
    const edge=(f:number)=>surface+(reduced?0:Math.sin(f*6.9+tick*2.3+t.seed)*(.58+slosh*3.5)+Math.sin(f*3.5-tick*1.3+t.seed)*(.22+slosh*2.4));
    const gold=ctx.createLinearGradient(0,surface,0,bottom);
    gold.addColorStop(0,lead?'#ffe3a0':'rgba(255,214,140,.95)');
    gold.addColorStop(.28,lead?'#ffc65c':'rgba(245,176,70,.85)');
    gold.addColorStop(1,lead?'#d9800f':'rgba(214,136,30,.85)');
    const wave=new Path2D();wave.moveTo(x+inset,edge(0));
    for(let j=1;j<=12;j++)wave.lineTo(x+inset+iw*j/12,edge(j/12));
    const fill=new Path2D(wave);fill.lineTo(x+w,bottom+1);fill.lineTo(x,bottom+1);fill.closePath();
    ctx.fillStyle=gold;ctx.fill(fill);ctx.lineWidth=1.1;ctx.strokeStyle='rgba(255,248,225,.9)';ctx.stroke(wave);
    if(!reduced&&!waiting){
      for(let j=t.bubbles.length-1;j>=0;j--){
        const b=t.bubbles[j];
        b.y+=b.speed*dt*(b.burst?3:1+slosh*.6);
        if(b.y>1){if(b.burst){t.bubbles.splice(j,1);continue;}Object.assign(b,bubble(0));}
        const y=bottom-inset-b.y*liquid;
        if(y<surface+2)continue;
        const bx=x+inset+iw*b.x+Math.sin(tick*2+b.phase)*1.25;
        ctx.beginPath();ctx.arc(bx,y,b.size,0,Math.PI*2);ctx.fillStyle='rgba(255,250,235,'+(.25+.35*(1-b.y))+')';ctx.fill();
      }
    }
    ctx.restore();
    const reflection=ctx.createLinearGradient(0,floor+2,0,floor+35);
    reflection.addColorStop(0,dark?'rgba(245,166,35,.22)':'rgba(245,166,35,.18)');reflection.addColorStop(1,'rgba(245,166,35,0)');
    rounded(ctx,x+inset,floor+2,iw,33,Math.min(5,iw/2));ctx.fillStyle=reflection;ctx.fill();
  }
  ctx.fillStyle=dark?'rgba(255,255,255,.12)':'rgba(255,255,255,.70)';
  ctx.fillRect(x+Math.min(4.5,w*.18),top+9,2,glassHeight-18);
  ctx.restore();
  if(labels>0){
    ctx.save();ctx.globalAlpha=opacity*labels;ctx.textAlign='center';ctx.textBaseline='top';
    if(t.rank<3||focused){
      ctx.fillStyle=dark?'#f1f0eb':'#141414';ctx.font=numbersFont;
      ctx.fillText(t.label,cx,Math.min(floor-30,surface-17));
    }
    ctx.fillStyle=focused?(dark?'#f1f0eb':'#141414'):(dark?'#b5b3ab':'#4a4842');ctx.font=focused?boldNamesFont:namesFont;
    ctx.fillText(t.shownName,cx,floor+7);ctx.restore();
  }
}

export function MemberLightColumns({bars=[],dataPhase,dark=false,period='昨天'}:{bars?:LightColumn[];dataPhase?:DataPhase;dark?:boolean;period?:string}){
  const host=useRef<HTMLDivElement>(null),scroller=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null);
  const [focus,setFocus]=useState<string>();
  const [view,setView]=useState({width:0,left:0});
  const tipId=useId();
  const scene=useRef({tubes:new Map<string,Tube>(),signature:'',phase:undefined as DataPhase|undefined,landingAt:0});
  const waiting=dataPhase==='waiting'||dataPhase==='failed';
  const ordered=useMemo(()=>[...bars].sort((a,b)=>compareVideoPlays(a.value,b.value)),[bars]);
  const shown=ordered.length>0;
  const key=JSON.stringify(ordered.map(b=>[b.id,b.name,b.value]));
  const selected=waiting?undefined:ordered.find(item=>item.id===focus);
  const lastSelected=useRef<LightColumn>();
  const tipPosition=useRef<CSSProperties>();
  if(selected)lastSelected.current=selected;
  if(waiting)lastSelected.current=undefined;
  const setCurrent=(id?:string)=>setFocus(id);
  const draw=(frame:CanvasFrame)=>{
    const {ctx,width,height,time,dt,reduced,systemReduced}=frame;
    const s=scene.current,signature=key+':'+dataPhase;
    if(s.signature!==signature){
      if(dataPhase==='landing'&&s.phase!=='landing')s.landingAt=time;
      syncTubes(s.tubes,ordered,dataPhase,s.phase,time,reduced);s.signature=signature;s.phase=dataPhase;
    }
    ctx.clearRect(0,0,width,height);
    if(!ordered.length)return;
    const left=scroller.current?.scrollLeft??0;
    const cell=Math.max(34,width/ordered.length),w=clamp(cell*.46,16,30);
    const labels=waiting?0:dataPhase==='landing'&&!reduced?clamp((time-s.landingAt-1350)/320):1;
    const ground=ctx.createLinearGradient(0,0,width,0);
    ground.addColorStop(0,'rgba(245,166,35,0)');ground.addColorStop(.5,dark?'rgba(245,166,35,.50)':'rgba(245,166,35,.40)');ground.addColorStop(1,'rgba(245,166,35,0)');
    ctx.fillStyle=ground;ctx.fillRect(0,floor+.5,width,1);
    const sweep=(((time/1000)%6)/6)*(width+280)-140;
    const sweepGradient=ctx.createLinearGradient(sweep-30,0,sweep+30,0);
    sweepGradient.addColorStop(0,'rgba(255,255,255,0)');sweepGradient.addColorStop(.5,dark?'rgba(255,255,255,.18)':'rgba(255,255,255,.55)');sweepGradient.addColorStop(1,'rgba(255,255,255,0)');
    const ease=reduced||dataPhase==='failed'?1:1-Math.exp(-dt*13);
    const focused=selected?.id;
    let rankingMoved=false;
    for(const item of ordered){
      const t=s.tubes.get(item.id)!;
      const progress=systemReduced||waiting?1:easeOut((time-t.rankAt)/500);
      const rank=mix(t.fromRank,t.rank,progress);
      if(progress===1)t.fromRank=t.rank;
      else if(t.fromRank!==t.rank)rankingMoved=true;
      const cx=(rank+.5)*cell-left;
      t.level=dataPhase==='waiting'&&!reduced?.12+.026*Math.sin(time/440+t.rank*.8):mix(t.from,t.target,reduced?1:easeOut((time-t.levelAt)/1000));
      t.lift=mix(t.lift,focused===item.id?1:0,ease);
      t.dim=mix(t.dim,focused&&focused!==item.id?1:0,ease);
      if(cx< -34||cx>width+34)continue;
      if(t.nameWidth!==cell||item.name!==t.name){
        t.name=item.name;
        t.shownName=fitName(ctx,item.name,cell-4);t.nameWidth=cell;
      }
      const opacity=1-.62*t.dim;
      drawTube(frame,t,item,cx,w,opacity,dark,waiting,labels,focused===item.id);
      if(!reduced&&dataPhase!=='failed'&&Math.abs(cx-sweep)<30+w/2){
        ctx.save();ctx.globalAlpha=opacity;
        rounded(ctx,cx-w/2,floor-glassHeight-t.lift*7,w,glassHeight,w/2);ctx.clip();
        ctx.fillStyle=sweepGradient;ctx.fillRect(cx-w/2,floor-glassHeight-7,w,glassHeight+7);ctx.restore();
      }
    }
    return rankingMoved;
  };
  const invalidate=useDataCanvas(canvas,shown,dataPhase!=='failed',draw);
  useEffect(()=>{invalidate();},[invalidate,key,dataPhase,dark,selected?.id]);
  useEffect(()=>{
    const el=scroller.current;
    if(!el||!shown)return;
    const update=()=>{setView({width:el.clientWidth,left:el.scrollLeft});invalidate();};
    const ro=new ResizeObserver(update);ro.observe(el);el.addEventListener('scroll',update,{passive:true});update();
    return()=>{ro.disconnect();el.removeEventListener('scroll',update);};
  },[shown,invalidate]);

  const cell=Math.max(34,view.width/Math.max(1,ordered.length));
  const reveal=(i:number)=>{
    const scroll=scroller.current;if(!scroll)return;
    const lo=i*cell,hi=lo+cell;
    if(lo<scroll.scrollLeft)scroll.scrollLeft=lo;
    else if(hi>scroll.scrollLeft+scroll.clientWidth)scroll.scrollLeft=hi-scroll.clientWidth;
  };
  const at=(clientX:number)=>{
    const rect=host.current?.getBoundingClientRect();if(!rect)return undefined;
    return ordered[clamp(Math.floor((clientX-rect.left+(scroller.current?.scrollLeft??0))/cell),0,ordered.length-1)];
  };
  const hover=(e:PointerEvent)=>{
    if(!waiting&&e.pointerType==='mouse'&&matchMedia('(min-width:901px)').matches)setCurrent(at(e.clientX)?.id);
  };
  const tap=(e:MouseEvent)=>{
    if(waiting||!matchMedia('(max-width:900px), (pointer:coarse)').matches)return;
    const id=at(e.clientX)?.id;setCurrent(id===focus?undefined:id);
  };
  useEffect(()=>{
    const el=host.current,grid=el?.closest('.alive-people-grid');
    if(!el||!grid||waiting||!shown)return;
    const row=(target:EventTarget|null)=>target instanceof Element?target.closest<HTMLElement>('[data-light-person]'):null;
    const over=(e:Event)=>{
      if((e as globalThis.PointerEvent).pointerType!=='mouse'||!matchMedia('(min-width:901px)').matches)return;
      const id=row(e.target)?.dataset.lightPerson,i=ordered.findIndex(item=>item.id===id);
      if(i>=0){setCurrent(id);reveal(i);}
    };
    const out=(e:Event)=>{
      const ev=e as globalThis.PointerEvent,from=row(ev.target),to=row(ev.relatedTarget);
      if(ev.pointerType==='mouse'&&from&&!to&&!(ev.relatedTarget instanceof Node&&el.contains(ev.relatedTarget)))setCurrent();
    };
    const outside=(e:globalThis.PointerEvent)=>{if(e.target instanceof Node&&!el.contains(e.target))setCurrent();};
    grid.addEventListener('pointerover',over);grid.addEventListener('pointerout',out);document.addEventListener('pointerdown',outside);
    return()=>{grid.removeEventListener('pointerover',over);grid.removeEventListener('pointerout',out);document.removeEventListener('pointerdown',outside);};
  },[key,cell,waiting,shown]);
  useEffect(()=>{
    const grid=host.current?.closest('.alive-people-grid');
    if(!grid)return;
    const rows=Array.from(grid.querySelectorAll<HTMLElement>('[data-light-person]'));
    grid.toggleAttribute('data-light-focus',!!selected);
    rows.forEach(row=>row.toggleAttribute('data-light-active',row.dataset.person===selected?.id&&!!selected));
    return()=>{grid.removeAttribute('data-light-focus');rows.forEach(row=>row.removeAttribute('data-light-active'));};
  },[selected?.id,key]);
  useEffect(()=>{if(waiting||focus&&!selected)setCurrent();},[waiting,key]);

  if(!shown)return null;
  const anchor=selected?(ordered.indexOf(selected)+.5)*cell-view.left:0;
  const tipInset=view.width<420?96:72;
  const tipLeft=clamp(anchor,tipInset,Math.max(tipInset,view.width-tipInset));
  if(selected)tipPosition.current={'--vd-tip-left':tipLeft+'px','--vd-tip-tail':clamp(anchor-tipLeft,-76,76)+'px'} as CSSProperties;
  const tooltipItem=selected??lastSelected.current;
  return <div className="vd-light-columns" ref={host} aria-hidden={waiting||undefined} tabIndex={waiting?undefined:0}
    role={waiting?undefined:'region'} aria-label="跑量光柱，左右方向键切换，回车查看片子"
    aria-describedby={selected?tipId:undefined}
    onPointerMove={hover} onPointerLeave={e=>{if(e.pointerType==='mouse'&&matchMedia('(min-width:901px)').matches)setCurrent();}}
    onClick={tap} onBlur={()=>{if(matchMedia('(min-width:901px)').matches)setCurrent();}}
    onFocus={e=>{if(e.currentTarget.matches(':focus-visible')&&!focus)setCurrent(ordered[0]?.id);}}
    onKeyDown={e=>{
      if(waiting)return;
      if(e.key==='Escape'){setCurrent();return;}
      if(e.key==='Enter'&&selected?.open){e.preventDefault();selected.open();return;}
      if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
      e.preventDefault();
      const i=selected?ordered.indexOf(selected)+(e.key==='ArrowRight'?1:-1):e.key==='ArrowRight'?0:ordered.length-1;
      const next=(i+ordered.length)%ordered.length;
      setCurrent(ordered[next].id);reveal(next);
    }}>
    <div className="vd-light-scroll" ref={scroller}><div className="vd-light-track" style={{minWidth:ordered.length*34}}/></div>
    <canvas ref={canvas} className="vd-light-canvas" aria-hidden="true"/>
    <div className="vd-light-tip" id={tipId} data-show={!!selected} style={tipPosition.current} aria-hidden={!selected}>
      {tooltipItem&&<><b>{tooltipItem.name}</b>{tooltipItem.value!==null?<><em>{fmt(tooltipItem.value)}</em> 次播放<br/>起量 {tooltipItem.riseCount??0} 条 · {tooltipItem.accountCount??0} 个号</>:<>{period}还没有读到播放数据<br/>{tooltipItem.accountCount??0} 个号{tooltipItem.freshness?' · '+tooltipItem.freshness:''}</>}</>}
    </div>
  </div>;
}
