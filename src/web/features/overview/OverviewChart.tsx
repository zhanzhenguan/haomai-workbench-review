import {useEffect,useRef,useState,type MouseEvent} from 'react';
import type {AdHour} from '../../../shared/ad';
import type {ManagePeriod} from '../../../shared/core/manage';
import {MetricValue} from './Overview';
import {overviewYuan} from '../../utils/overview-data';

const lines=[
 ['cost','消耗','#5a86d6','costFen'],
 ['amount','GMV','#c98410','returnFen'],
 ['orders','订单','#d6d4cc','orders'],
 ['roi','ROI','#d6d4cc','roi'],
] as const;
type Line=typeof lines[number][0];
const lanes=[
 {label:'¥ 消耗 · GMV',weight:3,keys:['cost','amount'],minimum:100},
 {label:'订单',weight:1,keys:['orders'],minimum:4},
 {label:'ROI',weight:1,keys:['roi'],minimum:1},
];
const clock=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'});
const axisNumber=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
const hourLabel=(hour:number)=>String(hour).padStart(2,'0')+':00';
const moneyTick=(yuan:number)=>yuan<10000?overviewYuan(yuan):'¥'+axisNumber.format(yuan/10000)+'万';
function axisMax(max:number){
 const step=10**Math.floor(Math.log10(max));
 return Math.ceil(max/(step/2))*(step/2);
}

export default function OverviewChart({hours,previous,range,disabled,error,at,lastRead,adPaused,adNeedLogin}:{
 hours?:AdHour[];previous?:{day:string;hours:AdHour[]};range:ManagePeriod;disabled:boolean;error:string;at:number;lastRead?:number|null;adPaused:boolean;adNeedLogin:boolean;
}){
 const [visible,setVisible]=useState(()=>new Set<Line>(lines.map(([key])=>key)));
 const [activeTab,setTab]=useState<'hours'|'plans'>('hours');
 const tab=disabled?'hours':activeTab;
 const [hover,setHover]=useState<{hour:number;left:number;top:number}>();
 const [historical,setHistorical]=useState(false);
 const graph=useRef<HTMLDivElement>(null);
 const [size,setSize]=useState({width:0,height:0});
 const history=historical&&!hours?.some(h=>h.read)?previous:undefined;
 const source=history?.hours??hours;
 const data=source?.filter(h=>h.read)??[];
 const canDraw=tab==='hours'&&data.length>0&&visible.size>0;
 useEffect(()=>{
  const element=graph.current;
  if(!element)return;
  const observer=new ResizeObserver(([entry])=>{
   const {width,height}=entry.contentRect;
   setSize(old=>old.width===width&&old.height===height?old:{width,height});
  });
  observer.observe(element);
  return()=>observer.disconnect();
 },[canDraw]);
 const {width,height}=size;
 const left=57,right=19;
 const x=(hour:number)=>left+hour*(width-left-right)/23;
 const shown=lanes.filter(lane=>lines.some(([key])=>lane.keys.includes(key)&&visible.has(key)));
 const weight=shown.reduce((sum,lane)=>sum+lane.weight,0);
 const gap=width<540?26:35,top=32,bottom=height-26;
 const remaining=Math.max(0,bottom-top-gap*(shown.length-1)-32*shown.length);
 const move=(event:MouseEvent<SVGSVGElement>)=>{
  const rect=event.currentTarget.getBoundingClientRect();
  const px=event.clientX-rect.left,py=event.clientY-rect.top;
  setHover({hour:Math.max(0,Math.min(23,Math.round((px-left)*23/(width-left-right)))),left:Math.max(0,Math.min(px+12,width-175)),top:Math.max(0,Math.min(py+10,height-135))});
 };
 let laneTop=top;
 const draw=(lane:typeof lanes[number])=>{
  const keys=lines.filter(([key])=>lane.keys.includes(key)&&visible.has(key));
  const hi=axisMax(Math.max(lane.minimum,...data.flatMap(h=>keys.map(([key])=>h[key]??0))));
  const h=32+remaining*lane.weight/weight;
  const from=laneTop;
  laneTop+=h+gap;
  const y=(n:number)=>from+h-n/hi*h;
  return <g key={lane.label} data-chart-lane={lane.label}>
   <text className={lane.weight===3?'ov-chart-money-label':undefined} x={width-right} y={from-7} textAnchor="end">{lane.label}</text>
   {[hi,hi/2,0].map(amount=><g key={amount}><line x1={left} x2={width-right} y1={y(amount)} y2={y(amount)} className="ov-chart-grid"/>
    {amount>0&&<text x={left-6} y={y(amount)+4} textAnchor="end">{lane.weight===3?moneyTick(amount):axisNumber.format(amount)}</text>}
   </g>)}
   {keys.map(([key,,color])=>{
    const segments:{x:number;y:number}[][]=[];
    let segment:typeof segments[number]|undefined;
    for(const hour of source??[]){
     const value=hour[key];
     if(!hour.read||value===null){segment=undefined;continue;}
     if(!segment){segment=[];segments.push(segment);}
     segment.push({x:x(hour.hour),y:y(value)});
    }
    const last=segments.at(-1)?.at(-1);
    return <g key={key} stroke={color} fill={color}>
     {segments.map(points=>{
      const path=points.map(p=>p.x+','+p.y).join(' ');
      return <g key={points[0].x}>{key==='amount'&&<polygon points={`${points[0].x},${y(0)} ${path} ${points.at(-1)!.x},${y(0)}`} stroke="none" fillOpacity=".17"/>}<polyline points={path} fill="none" strokeWidth="2"/></g>;
     })}
     {last&&<circle cx={last.x} cy={last.y} r="3"/>}
    </g>;
   })}
  </g>;
 };
 const time=clock.format(at),[hour,minute]=time.split(':').map(Number);
 const now=range==='today'&&!history?x(Math.min(23,hour+minute/60)):undefined;
 const nowLabelLeft=matchMedia('(max-width:565px)').matches?now!==undefined&&now>width/2:hour>17;
 const selected=source?.find(h=>h.hour===hover?.hour&&h.read);
 const lastDay=lastRead?new Date(lastRead+8*3600000).toISOString().slice(5,10):previous?.day.slice(5);
 return <>
  <div className="ov-chart-head"><div className="ov-chart-tabs">
   <button disabled={disabled} aria-pressed={tab==='hours'} onClick={()=>setTab('hours')}>按小时 · 投流</button>
   <button disabled={disabled} aria-pressed={tab==='plans'} onClick={()=>setTab('plans')}>计划列表</button>
  </div><span className="ov-spacer"/>{tab==='hours'&&lines.map(([key,label,color])=><button className="ov-line-toggle" key={key} disabled={disabled} aria-pressed={visible.has(key)} onClick={()=>setVisible(old=>{const next=new Set(old);if(next.has(key))next.delete(key);else next.add(key);return next;})}><i style={{backgroundColor:color}}/>{label}</button>)}</div>
  {tab==='plans'?<div className="ov-empty ov-chart-empty ov-plan-empty"><strong>计划包还没接上</strong></div>:<>
   <p className="ov-chart-note">全部 GMV 一天只读几次，画不出每小时；这里只有投流那部分</p>
   {history&&<div className="ov-chart-history"><span>{history.day.slice(5)} 的数{adPaused&&' · 海豚停之前最后一天'}</span> {!disabled&&<button onClick={()=>setHistorical(false)}>返回当日</button>}</div>}
   {canDraw?<div className={history?"ov-graph ov-graph-history":"ov-graph"} ref={graph}>
    {width>100&&height>0&&<svg width={width} height={height} role="img" aria-label="投流按小时，消耗、GMV、订单与 ROI" onMouseMove={disabled?undefined:move} onMouseLeave={()=>setHover(undefined)}>
     {shown.map(draw)}
     {(width<510?[0,6,12,18,23]:[0,4,8,12,16,20,23]).map(h=><text key={h} x={x(h)} y={height-6} textAnchor="middle">{hourLabel(h)}</text>)}
     {now!==undefined&&<g><line className="ov-chart-now" x1={now} x2={now} y1="21" y2={bottom}/><text x={now+(nowLabelLeft?-5:5)} y="15" textAnchor={nowLabelLeft?'end':'start'}>现在 {time}</text></g>}
     {!disabled&&hover&&<line className="ov-chart-hover" x1={x(hover.hour)} x2={x(hover.hour)} y1="19" y2={bottom}/>}
    </svg>}
    {!disabled&&hover&&<div className="ov-chart-tip" style={{left:hover.left,top:hover.top}}><b>{hourLabel(hover.hour)} 这一小时</b>{lines.filter(([key])=>visible.has(key)).map(([key,label,color,metric])=>{
     const value=selected?.[key]??null;
     return <div key={key} className="ov-chart-tip-row"><span><i style={{backgroundColor:color}}/>{label}</span>
      <b>{value!==null&&(key==='cost'||key==='amount')?overviewYuan(value):<MetricValue metric={metric} value={value} explain={false}/>}</b></div>;
    })}</div>}
   </div>:<div className="ov-empty ov-chart-empty">
    {error?<span>{error}</span>:!hours?<span>正在读投流曲线…</span>:range==='week'||range==='month'?<span>按小时曲线请选今天或昨天</span>:data.length?<span>选一条线查看曲线</span>:<><strong>{adPaused&&lastDay?'海豚读数员 '+lastDay+' 起停了，曲线没有新数':adPaused?'海豚读数员停了，曲线没有新数':adNeedLogin?'海豚要重新登录，曲线没有新数':'海豚还没读到小时数据'}</strong><span>恢复以后，这里按小时画消耗、GMV、订单、ROI</span></>}
    {previous&&!disabled&&!data.length&&<button className="ov-wall-button" onClick={()=>setHistorical(true)}>看 {previous.day.slice(5)} 那天的曲线</button>}
   </div>}
  </>}
 </>;
}
