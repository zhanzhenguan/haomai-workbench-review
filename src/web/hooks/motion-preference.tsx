import {useRef,useSyncExternalStore} from 'react';
import {timedBridge} from '../utils/perf';
import {useSegmentSliders} from '../features/overview/SegmentSlider';

export type MotionPreference = 'full' | 'low';
const key='haomai.motion';
const listeners=new Set<()=>void>();
export const subscribeMotion=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
let preference:MotionPreference='full',saved:MotionPreference='full',revision=0;
let pending=Promise.resolve();
export const currentMotion=()=>preference;
export const useMotionPreference=()=>useSyncExternalStore(subscribeMotion,currentMotion,()=>'full');

function motionStorage(){
  if(typeof window==='undefined')return {browser:false,native:undefined};
  const bridge=timedBridge(window.haomaiBridge);
  return {browser:!bridge,native:bridge?.capabilities?.motion===1?bridge.motion:undefined};
}

function apply(mode:MotionPreference){
  if(preference===mode)return;
  preference=mode;
  if(typeof window!=='undefined'){
    const {dataset}=window.document.documentElement;
    if(mode==='low')dataset.motion='low';
    else delete dataset.motion;
  }
  listeners.forEach(listener=>listener());
}

export function initializeMotion(){
  const {browser,native}=motionStorage();
  if(!native){
    if(browser){
      try{if(window.localStorage.getItem(key)==='low')apply('low');}catch{}
    }
    return Promise.resolve();
  }
  return new Promise<void>(resolve=>{
    const timer=setTimeout(resolve,300);
    const finish=(mode?:MotionPreference)=>{
      clearTimeout(timer);
      resolve();
      if(!revision&&performance.now()<deadline&&mode==='low')apply(saved=mode);
    };
    const deadline=performance.now()+300;
    void Promise.resolve().then(()=>native.get()).then(finish,()=>finish());
  });
}

async function select(mode:MotionPreference){
  const {browser,native}=motionStorage();
  if(mode===preference||!browser&&!native)return;
  const serial=++revision;
  apply(mode);
  if(!native){
    try{window.localStorage.setItem(key,mode);}catch{}
    return;
  }
  const write=pending.then(async()=>{await native.set(mode);saved=mode;});
  pending=write.catch(()=>{});
  try{await write;}
  catch(error){
    if(serial===revision){apply(saved);throw error;}
  }
}

const options=[['full','完整'],['low','低配']] as const;
export function MotionSetting({say}:{say:(message:string)=>void}){
  const selected=useMotionPreference();
  const ref=useRef<HTMLDivElement>(null);
  useSegmentSliders(ref,'.pm-seg');
  const {browser,native}=motionStorage();
  if(!browser&&!native)return null;
  return <div className="appearance-setting" ref={ref}>
    <span>动效</span>
    <div className="seg pm-seg" role="group" aria-label="动效">
      <span className="seg-thumb" aria-hidden="true"/>
      {options.map(([mode,label])=><button key={mode} type="button" aria-pressed={selected===mode} onClick={()=>void select(mode).catch(e=>say(e.message))}>{label}</button>)}
    </div>
  </div>;
}
