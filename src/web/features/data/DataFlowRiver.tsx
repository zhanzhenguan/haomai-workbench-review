import {useEffect,useRef} from 'react';
import {clamp,easeOut,mix,smooth,useDataCanvas,type CanvasFrame} from '../../utils/DataCanvas';
import type {DataPhase} from './DataMotion';

type Sample={x:number;y:number;w:number;gap:boolean;nx:number;ny:number};
type XY={x:number;y:number};
const offsets=[-.8,-.59,-.38,-.19,0,.19,.38,.59,.8];
const N=288;
const range=(n:number)=>Array.from({length:n},(_,i)=>i);
type Geometry={center:Sample[];lanes:XY[][];lines:Path2D[];broken:Path2D;band:Path2D;hasGap:boolean;end?:XY};

function build(series:readonly (number|null)[],width:number,height:number):Geometry{
  const first=series.findIndex(n=>n!==null);
  const days=series.slice(Math.max(0,first));
  const known=days.flatMap((value,i)=>value===null?[]:[{value,i}]);
  const one=known.length===1, left=12, span=Math.max(1,width-24);
  const raw:{x:number;y:number;w:number;gap:boolean}[]=[];
  if(one)raw.push({x:left,y:height/2,w:0,gap:false},{x:left+span,y:height/2,w:0,gap:false});
  else{
    const max=Math.max(1,...known.map(p=>p.value)),min=Math.min(...known.map(p=>p.value));
    const x=(i:number)=>left+span*i/Math.max(1,days.length-1);
    const y=(n:number)=>height-22-(height-44)*(n-min)/Math.max(1,max-min);
    const w=(v:number)=>7+25*clamp(v/max);
    known.forEach((a,i)=>{
      const b=known[i+1];
      if(!b){raw.push({x:x(a.i),y:y(a.value),w:w(a.value),gap:false});return;}
      const gap=b.i-a.i>1;
      for(let j=0;j<40;j++){
        const t=j/40;
        // Cubic with its two control points halfway between days, as in the sample.
        const u=1-t, p=gap?t:1.5*u*u*t+1.5*u*t*t+t*t*t;
        raw.push({x:mix(x(a.i),x(b.i),p),y:mix(y(a.value),y(b.value),gap?t:smooth(t)),w:w(mix(a.value,b.value,t)),gap});
      }
    });
  }
  const lengths=[0];
  for(let i=1;i<raw.length;i++)lengths[i]=lengths[i-1]+Math.hypot(raw[i].x-raw[i-1].x,raw[i].y-raw[i-1].y);
  let at=0;
  const center=range(N+1).map((i):Sample=>{
    const length=lengths.at(-1)!*i/N;
    while(at<raw.length-2&&length>=lengths[at+1])at++;
    const a=raw[at],b=raw[at+1],t=(length-lengths[at])/Math.max(.0001,lengths[at+1]-lengths[at]);
    const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
    return {x:mix(a.x,b.x,t),y:mix(a.y,b.y,t),w:mix(a.w,b.w,t),gap:a.gap,nx:-dy/d,ny:dx/d};
  });
  const lanes=(one?[0]:offsets).map(k=>center.map((p,i)=>{
    const off=k*p.w/2*(1-smooth((i/N-.82)/.18));
    return {x:p.x+p.nx*off,y:p.y+p.ny*off};
  }));
  const lines=lanes.map(()=>new Path2D()),broken=new Path2D();
  for(let start=0;start<N;){
    let end=start+1;
    const gap=center[start].gap;
    while(end<N&&center[end].gap===gap)end++;
    const trace=(path:Path2D,lane:readonly XY[])=>{
      path.moveTo(lane[start].x,lane[start].y);
      for(let i=start+1;i<=end;i++)path.lineTo(lane[i].x,lane[i].y);
    };
    if(gap)trace(broken,center);else lines.forEach((path,i)=>trace(path,lanes[i]));
    start=end;
  }
  return {center,lanes,lines,broken,band:bandPath(center,1),hasGap:center.some(p=>p.gap),end:one||series.at(-1)!==null?center[N]:undefined};
}

function bandPath(center:Sample[],scale:number){
  const path=new Path2D();
  if(!center[0].w)return path;
  for(let start=0;start<N;){
    let end=start+1;
    const gap=center[start].gap;
    while(end<N&&center[end].gap===gap)end++;
    if(!gap){
      const edge=(i:number,sign:number)=>{
        const p=center[i],w=p.w*scale*sign/2;
        return [p.x+p.nx*w,p.y+p.ny*w] as const;
      };
      path.moveTo(...edge(start,1));
      for(let i=start+1;i<=end;i++)path.lineTo(...edge(i,1));
      for(let i=end;i>=start;i--)path.lineTo(...edge(i,-1));
      path.closePath();
    }
    start=end;
  }
  return path;
}
function point(lane:XY[],t:number){
  const i=Math.min(N-1,Math.floor(t*N)),f=t*N-i,a=lane[i],b=lane[i+1];
  return {x:mix(a.x,b.x,f),y:mix(a.y,b.y,f)};
}
// Build short path pieces, skipping missing days even when a tail spans the gap.
function trace(path:Path2D,geometry:Geometry,lane:XY[],lo:number,hi:number){
  if(!geometry.hasGap){
    const start=point(lane,lo),end=point(lane,hi);
    path.moveTo(start.x,start.y);
    for(let i=Math.floor(lo*N)+3;i<hi*N;i+=3)path.lineTo(lane[i].x,lane[i].y);
    path.lineTo(end.x,end.y);
    return;
  }
  let pen=false;
  for(let i=Math.floor(lo*N);i<N&&i<hi*N;i++){
    if(geometry.center[i].gap){pen=false;continue;}
    if(!pen){
      const a=lo>i/N?point(lane,lo):lane[i];
      path.moveTo(a.x,a.y);pen=true;
    }
    const b=hi<(i+1)/N?point(lane,hi):lane[i+1];
    path.lineTo(b.x,b.y);
  }
}

type Pulse={lane:number;position:number;speed:number;length:number;weight:number;seed:number};
const pulse=(position=Math.random()):Pulse=>({
  lane:Math.floor(Math.random()*9),position,speed:1/(8+Math.random()*6),length:.08+Math.random()*.14,
  weight:Math.floor(Math.random()*3),seed:Math.random()*Math.PI*2
});
type Ring={at:number;strong:boolean};
function state(){
  return {pulses:range(30).map(()=>pulse()),phase:undefined as DataPhase|undefined,
    landingAt:0,surgeAt:undefined as number|undefined,ringAt:0,rings:[] as Ring[],flash:0,
    impulse:0,key:'',geometry:undefined as Geometry|undefined,gradient:undefined as CanvasGradient|undefined,bed:undefined as ImageBitmap|undefined,bedRequested:false};
}

export function PlaybackRiver({series=[],rate=1,impulse=0,phase,dark=false}:{series?:(number|null)[];rate?:number;impulse?:number;phase?:DataPhase;dark?:boolean}){
  const ref=useRef<HTMLCanvasElement>(null),scene=useRef<ReturnType<typeof state>>();
  const first=series.findIndex(n=>n!==null),count=series.filter(n=>n!==null).length;
  const shown=count>0||!!phase;
  const key=series.join(',');
  const draw=({ctx,width,height,time,dt,reduced}:CanvasFrame)=>{
    const s=scene.current??(scene.current=state());
    if(s.phase!==phase){
      if(phase==='landing')s.landingAt=time+120;
      if(phase==='waiting'||phase==='failed'){s.rings=[];s.surgeAt=undefined;s.flash=0;}
      s.phase=phase;
    }
    if(impulse!==s.impulse){
      if(impulse&&!reduced&&phase!=='waiting'&&phase!=='failed')s.surgeAt=time;
      s.impulse=impulse;
    }
    if(reduced){s.rings=[];s.surgeAt=undefined;s.flash=0;}
    ctx.clearRect(0,0,width,height);
    const waiting=phase==='waiting';
    if(phase==='failed'||waiting&&reduced||!waiting&&!count)return;
    const cacheKey=[key,ctx.canvas.width,ctx.canvas.height,width,height,dark].join(':');
    if(count&&s.key!==cacheKey){
      s.bed?.close();s.bed=undefined;s.bedRequested=false;
      s.geometry=build(series,width,height);s.key=cacheKey;
      const g=ctx.createLinearGradient(0,0,width,0);
      g.addColorStop(0,'rgba(245,166,35,.03)');g.addColorStop(.7,dark?'rgba(245,166,35,.12)':'rgba(245,166,35,.10)');
      g.addColorStop(1,dark?'rgba(245,166,35,.24)':'rgba(245,166,35,.20)');s.gradient=g;
    }
    const geometry=waiting?undefined:s.geometry;
    const m=waiting?0:phase==='landing'&&!reduced?easeOut((time-s.landingAt)/1200):1;
    if(geometry&&m>0){
      if(m===1&&s.bed&&!reduced)ctx.drawImage(s.bed,0,0,width,height);
      else{
        ctx.fillStyle=s.gradient!;ctx.fill(m===1?geometry.band:bandPath(geometry.center,m));
        ctx.globalAlpha=m;ctx.lineWidth=1;
        geometry.lines.forEach((line,i)=>{
          ctx.strokeStyle='rgba(245,166,35,'+((geometry.lanes.length===1||i===4?.30:.07)*(dark?1.3:1))+')';
          ctx.stroke(line);
        });
        if(geometry.hasGap){ctx.setLineDash([4,5]);ctx.strokeStyle='rgba(245,166,35,.34)';ctx.stroke(geometry.broken);ctx.setLineDash([]);}
        ctx.globalAlpha=1;
        // Snapshot only the bed. It changes with the data or theme, never with the moving lights.
        if(m===1&&!reduced&&!s.bedRequested&&typeof createImageBitmap==='function'){
          s.bedRequested=true;
          void createImageBitmap(ctx.canvas).then(bitmap=>{
            if(scene.current===s&&s.key===cacheKey)s.bed=bitmap;else bitmap.close();
          }).catch(()=>{});
        }
      }
    }
    const end=geometry?.end;
    if(!reduced){
      const surge=s.surgeAt===undefined?undefined:(time-s.surgeAt)/950;
      if(surge!==undefined&&surge>=1){s.surgeAt=undefined;s.flash=1;s.rings.push({at:time,strong:true});}
      const speed=(.7+.3*clamp(Number.isFinite(rate)?rate:1,0,4))*(s.surgeAt===undefined?1:2.6);
      const strandCount=geometry?.lanes.length??9,n=count===1?8:30;
      const shades=6, trails=range(3*shades).map(()=>new Path2D()),heads=range(3).map(()=>new Path2D());
      const dust=range(5).map(()=>new Path2D());
      const tailAlpha=smooth((m-.42)/.58);
      for(let i=0;i<s.pulses.length;i++){
        const p=s.pulses[i];
        const active=i<n;
        p.position+=p.speed*dt*(waiting?.74:speed);
        if(p.position>1+p.length){
          const prev=p.lane;
          Object.assign(p,pulse(0));
          if(p.lane===prev)p.lane=(prev+1)%9;
        }
        const lane=geometry?.lanes[p.lane%strandCount];
        if(active&&lane&&p.position>=1&&p.position-p.speed*dt*speed<1&&end)s.flash=clamp(s.flash+.20);
        if(active&&geometry&&lane&&tailAlpha>0){
          for(let j=0;j<shades;j++){
            const a=clamp(p.position-p.length*(1-j/shades)),b=clamp(p.position-p.length*(1-(j+1)/shades));
            if(b>a)trace(trails[p.weight*shades+j],geometry,lane,a,b);
          }
          if(p.position<=1&&!geometry.center[Math.floor(p.position*N)].gap){
            const q=point(lane,p.position),r=.68+p.weight*.13;
            heads[p.weight].moveTo(q.x+r,q.y);heads[p.weight].arc(q.x,q.y,r,0,Math.PI*2);
          }
        }
        if(m<1){
          for(let j=0;j<5;j++){
            const t=p.position-j*p.length/4;
            if(t<0||t>1)continue;
            const q=lane?point(lane,t):undefined;
            if(geometry?.center[Math.floor(t*N)].gap&&m>.8)continue;
            const x=12+Math.max(1,width-24)*t;
            const phase=time/650+t*10+p.seed;
            const y=height/2+Math.sin(t*10+time/720)*13+Math.sin(t*22-time/1100)*5+Math.sin(phase)*height*.24;
            const xx=mix(x,q?.x??x,m),yy=mix(y,q?.y??y,m);
            const r=(.65+p.weight*.18)*(1-.35*m);
            const light=Math.min(1,t*7,(1-t)*8)*(.35+.6*(j+1)/5);
            const bin=Math.min(4,Math.floor(light*5));dust[bin].moveTo(xx+r,yy);dust[bin].arc(xx,yy,r,0,Math.PI*2);
          }
        }
      }
      if(tailAlpha>0){
        ctx.save();ctx.globalCompositeOperation=dark?'lighter':'source-over';ctx.lineCap='round';
        trails.forEach((path,i)=>{
          const f=(i%shades+1)/shades;
          ctx.strokeStyle=(dark?'rgba(255,200,110,':'rgba(232,140,6,')+(f*f*.88*tailAlpha)+')';
          ctx.lineWidth=(1.1+Math.floor(i/shades)*.45)*(.35+.65*f);ctx.stroke(path);
        });
        ctx.fillStyle=dark?'#fff1c8':'#f5a623';ctx.globalAlpha=tailAlpha;heads.forEach(path=>ctx.fill(path));ctx.globalAlpha=1;
        if(geometry&&surge!==undefined&&surge<1){
          const wave=new Path2D();
          geometry.lanes.forEach(lane=>trace(wave,geometry,lane,Math.max(0,surge-.09),surge));
          ctx.strokeStyle=dark?'rgba(255,226,160,.95)':'rgba(245,166,35,.95)';ctx.lineWidth=1.5;ctx.stroke(wave);
        }
        ctx.restore();
      }
      if(m<1){
        ctx.fillStyle='#f5a623';
        dust.forEach((path,i)=>{ctx.globalAlpha=(1-tailAlpha)*(.12+i*.16);ctx.fill(path);});ctx.globalAlpha=1;
      }
    }
    if(end&&m>0){
      s.flash*=Math.pow(.90,dt*60);
      if(!reduced&&time-s.ringAt>=1800){s.ringAt=time;s.rings.push({at:time,strong:false});}
      ctx.save();ctx.globalAlpha=m;
      for(const ring of s.rings){
        const f=(time-ring.at)/(ring.strong?1000:900);
        if(f>=1)continue;
        ctx.beginPath();ctx.arc(end.x,end.y,5+(ring.strong?24:17)*easeOut(f),0,Math.PI*2);
        ctx.strokeStyle='rgba(245,166,35,'+((ring.strong?.85:.48)*(1-f)**2)+')';ctx.lineWidth=1;ctx.stroke();
      }
      s.rings=s.rings.filter(ring=>time-ring.at<1000);
      const radius=11+s.flash*8,halo=ctx.createRadialGradient(end.x,end.y,0,end.x,end.y,radius);
      halo.addColorStop(0,'rgba(245,166,35,'+(.45+s.flash*.25)+')');halo.addColorStop(1,'rgba(245,166,35,0)');
      ctx.fillStyle=halo;ctx.fillRect(end.x-radius,end.y-radius,radius*2,radius*2);
      ctx.beginPath();ctx.arc(end.x,end.y,4,0,Math.PI*2);ctx.fillStyle='#f5a623';ctx.fill();
      ctx.beginPath();ctx.arc(end.x,end.y,1.75,0,Math.PI*2);ctx.fillStyle='#fff6dc';ctx.fill();
      ctx.restore();
    }
  };
  const invalidate=useDataCanvas(ref,shown,phase!=='failed'&&(count>0||phase==='waiting'),draw);
  useEffect(()=>{if(shown)invalidate();},[invalidate,shown,key,phase,dark,impulse]);
  useEffect(()=>()=>{scene.current?.bed?.close();scene.current=undefined;},[shown]);
  if(!shown)return null;
  return <div className="alive-river-wrap">
    <canvas className="alive-river" ref={ref} role={count?'img':undefined} aria-hidden={!count||undefined}
      aria-label={count?'近 7 天每天播放：'+series.map(n=>n===null?'暂无数据':n.toLocaleString('en-US')).join('、'):undefined}/>
    <div className="alive-river-labels" data-landing={phase==='landing'} aria-hidden={!count||undefined}>
      {count>0&&<><span>{count===1?(first===series.length-1?'昨天之前还没有数据':'只有 1 天的数据'):'近 '+(series.length-first)+' 天'}</span><span>昨天</span></>}
    </div>
  </div>;
}
