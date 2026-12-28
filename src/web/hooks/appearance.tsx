import {timedBridge} from '../utils/perf';
import {useEffect,useRef,useSyncExternalStore} from 'react';
import {useSegmentSliders} from '../features/overview/SegmentSlider';
import '../styles/motion/appearance.css';

export type Appearance = 'system' | 'light' | 'dark';
const options=[['system','跟着电脑'],['light','浅色'],['dark','深色']] as const;
const key='haomai.appearance';
const media=matchMedia('(prefers-color-scheme: dark)');
const bridge=timedBridge(window.haomaiBridge);
const native=bridge?.capabilities?.appearance===1?bridge.appearance:undefined;
const supported=!bridge||!!native;
const query=new URLSearchParams(location.search);
const preview=query.get('theme');
const listeners=new Set<()=>void>();
let timer:ReturnType<typeof setTimeout>;
let revision=0;
let preference:Appearance='system';
try{
  const stored=localStorage.getItem(key);
  if(stored==='light'||stored==='dark')preference=stored;
}catch{}
let queryOverride=preview==='light'||preview==='dark'?preview:undefined;
const notify=()=>listeners.forEach(listener=>listener());
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
// The desktop partition is session-only. The host owns the saved desktop selection.
void native?.get?.().then(value=>{if(!revision){preference=value;notify();}}).catch(()=>{});
const current=()=>(!bridge&&queryOverride)||(!bridge&&preference!=='system'?preference:media.matches?'dark':'light');
function transition() {
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const root=document.documentElement;
  root.dataset.appearanceChanging='true';
  // Establish the transition before React changes the theme classes.
  void root.offsetWidth;
  clearTimeout(timer);
  timer=setTimeout(()=>delete root.dataset.appearanceChanging,330);
}
media.addEventListener('change',()=>{
  if(bridge||preference==='system'&&!queryOverride)transition();
  notify();
});
async function select(next:Appearance){
  const serial=++revision;
  if(native)await native.set(next);
  if(serial!==revision)return;
  const before=current();
  queryOverride=undefined;
  preference=next;
  if(before!==current())transition();
  try{localStorage.setItem(key,next);}catch{}
  notify();
}
export function useTheme(){
  const theme=useSyncExternalStore(subscribe,current);
  useEffect(()=>{
    document.documentElement.style.colorScheme=theme;
  },[theme]);
  return theme;
}
export function AppearanceSetting({say}:{say:(message:string)=>void}){
  const selected=useSyncExternalStore(subscribe,()=>preference);
  const ref=useRef<HTMLDivElement>(null);
  useSegmentSliders(ref,'.pm-seg');
  if(!supported)return null;
  return <div className="appearance-setting" ref={ref}>
    <span>外观</span>
    <div className="seg pm-seg" role="group" aria-label="外观">
      <span className="seg-thumb" aria-hidden="true"/>
      {options.map(([value,label])=><button key={value} type="button" aria-pressed={selected===value} onClick={()=>void select(value).catch(e=>say(e.message))}>{label}</button>)}
    </div>
  </div>;
}
