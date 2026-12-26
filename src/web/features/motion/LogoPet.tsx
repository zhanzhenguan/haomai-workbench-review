import {memo,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {logoSprite} from '../../utils/logo-pet-art';
import {advanceLogoGoal,logoCaption,logoGoals,logoHour,logoPeriod,logoStateFor,type GoalRecord,type LogoData,type LogoPage,type LogoState} from '../../utils/logo-pet-state';
import '../../styles/motion/logo-pet.css';
import {completedDateLabel} from '../../utils/publish-dates';

const memory=new Map<string,GoalRecord>();
const dateMemory=new Map<string,string[]>();
function useDateGoal(page:LogoPage,data:LogoData,now:number){
  const [celebration,setCelebration]=useState<LogoData['completedDates']>();
  const event=data.completedDates,key=`haomai.logo-dates.v1:${data.scope||'guest'}:${logoPeriod(page,now)}`;
  useEffect(()=>{
    if(page!=='workbench'||!event)return;
    let previous=dateMemory.get(key)||[];try{previous=JSON.parse(localStorage.getItem(key)||'null')||previous;}catch{}
    if(previous.includes(event.id))return;
    const saved=[...previous,event.id].slice(-100);dateMemory.set(key,saved);try{localStorage.setItem(key,JSON.stringify(saved));}catch{}
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)setCelebration(event);
  },[key,event?.id,page]);
  useEffect(()=>{if(!celebration)return;const media=matchMedia('(prefers-reduced-motion: reduce)'),stop=()=>{if(media.matches)setCelebration(undefined);};
    const timer=setTimeout(()=>setCelebration(undefined),6000);media.addEventListener('change',stop);return()=>{clearTimeout(timer);media.removeEventListener('change',stop);};},[celebration?.id]);
  return celebration;
}
function useGoal(page:LogoPage,data:LogoData,now:number) {
  const [celebration,setCelebration]=useState('');
  const key=`haomai.logo-goal.v1:${data.scope||'guest'}:${page}:${logoPeriod(page,now)}`;
  const count=Math.max(0,Math.floor(data.count||0));
  const loaded=data.loaded!==false;
  useEffect(()=>{
    if(!loaded||!['workbench','hot'].includes(page))return;
    let previous=memory.get(key);
    try{const saved=localStorage.getItem(key);if(saved)previous=JSON.parse(saved) as GoalRecord;}catch{/* Memory still prevents repeats when storage is blocked. */}
    const {record,hit}=advanceLogoGoal(previous,count,logoGoals[page]);
    memory.set(key,record);
    try{localStorage.setItem(key,JSON.stringify(record));}catch{}
    if(hit)setCelebration(key);
  },[key,count,loaded,page]);
  useEffect(()=>{if(!celebration)return;const timer=setTimeout(()=>setCelebration(''),6000);return()=>clearTimeout(timer);},[celebration]);
  return celebration===key;
}
const Sprite=memo(function Sprite({state,count,goal}:{state:LogoState;count:number;goal:number}) {
  const html=useMemo(()=>({__html:logoSprite(state,count,goal)}),[state,count,goal]);
  return <div className="logo-pet-sprite" dangerouslySetInnerHTML={html}/>;
});

type LogoProps={page:LogoPage;data?:LogoData;caption?:ReactNode};
export const LogoPet=memo(function LogoPet({page,data={},caption}:LogoProps) {
  const ref=useRef<HTMLDivElement>(null);
  const [now,setNow]=useState(Date.now),[online,setOnline]=useState(()=>navigator.onLine);
  const justHitGoal=useGoal(page,data,now);
  const justCompleted=useDateGoal(page,data,now);
  const count=page==='login'?0:Math.max(0,Math.floor(data.count||0));
  const state=logoStateFor[page](data,{online,hour:logoHour(now),justHitGoal:justHitGoal||!!justCompleted,now:Date.now()});
  useEffect(()=>{
    const node=ref.current;if(!node)return;
    const observer=new IntersectionObserver(entries=>{for(const e of entries)node.dataset.paused=String(!e.isIntersecting||document.hidden);});
    const visibility=()=>{if(document.hidden)node.dataset.paused='true';else{observer.unobserve(node);observer.observe(node);setNow(Date.now());}};
    observer.observe(node);document.addEventListener('visibilitychange',visibility);
    const network=()=>setOnline(navigator.onLine);
    window.addEventListener('online',network);window.addEventListener('offline',network);
    const timer=setInterval(()=>setNow(Date.now()),60000);
    return()=>{observer.disconnect();clearInterval(timer);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('online',network);window.removeEventListener('offline',network);};
  },[]);
  return <div ref={ref} className="stagewrap up logo-pet" data-logo-page={page} data-logo-state={state} data-logo-count={count} data-paused="true">
    <div className="logo-pet-stage" aria-hidden="true"><Sprite state={state} count={count} goal={logoGoals[page]}/></div>
    <div className="fig" role="status">{state==='party'&&justCompleted?'今天发了 '+count+' 条 · '+completedDateLabel(justCompleted.days):logoCaption(state,count,logoHour(now),page,caption)}</div>
  </div>;
},(before,after)=>{
  if(before.page!==after.page||before.caption!==after.caption)return false;
  if(before.page!=='workbench')return false;
  const a=before.data||{},b=after.data||{};
  const signalContext={online:true,hour:14,justHitGoal:false,now:Date.now()};
  // Controllers tick every second and receive cloned host snapshots. Only these
  // signals affect the scene. Clock/network/goal changes have their own hooks.
  return a.loaded===b.loaded&&a.scope===b.scope&&a.count===b.count&&a.connection===b.connection&&a.completedDates?.id===b.completedDates?.id&&
    logoStateFor[before.page](a,signalContext)===logoStateFor[after.page](b,signalContext);
});
