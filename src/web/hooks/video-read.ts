import {PollTimeoutNotice} from '../utils/poll-timeout';
import {currentReadState} from '../utils/video-data-roster';
import {timedBridge} from '../utils/perf';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {api} from '../utils/api';
import {bridge} from '../utils/bridge';
import type {WorkbenchReadSummary} from '../../server/modules/video/video-data';

export type VideoReadProblem={accountId:string;accountName:string;result:'scan_required'|'not_logged_here'|'failed'|'quota_reached'|'upload_pending'|'upload_failed';message:string;scan?:{reason:'unselected'|'expired';accounts:string}};
export type VideoReadState={version:1;status:'idle'|'reading'|'scan_required'|'completed'|'failed';done:number;total:number;completedAt?:number;cooldownAt?:number|null;problems:VideoReadProblem[];openingLogin?:boolean;loginMessage?:string;accountIds?:string[]};


export function videoReadProblemMessage(problem:VideoReadProblem){
  if(problem.result!=='scan_required'||!problem.scan)return problem.message;
  const hint=problem.scan.reason==='unselected'?'这个微信在别处登过，点「扫码」重新登一下':'登录过期了，点「扫码」';
  return hint+'（'+problem.scan.accounts+'）';
}
/** Round 1 contract only. The native implementation is a separate task. */
export interface VideoReadBridge {
  getState():Promise<VideoReadState>;
  refreshAccounts?():Promise<VideoReadState>;
  read(input:{source:'manual'}):Promise<VideoReadState>;
  openLogin(input:{accountId:string}):Promise<void>;
  subscribe(handler:(state:VideoReadState)=>void):()=>void;
}
export class MockVideoReadBridge implements VideoReadBridge {
  private handlers=new Set<(s:VideoReadState)=>void>();
  state:VideoReadState={version:1,status:'idle',done:0,total:5,problems:[]};
  constructor(){const mode=new URLSearchParams(location.search).get('vdMock');if(mode==='reading')this.state={...this.state,status:'reading',done:3};if(mode==='scan')this.state={...this.state,status:'scan_required',problems:[{accountId:'mock-account',accountName:'样例1602',result:'scan_required',message:'有 1 个微信要扫一下码：样例1602 等 5 个号'}]};}
  async getState(){return this.state;}
  emit(state:VideoReadState){this.state=state;for(const h of this.handlers)h(state);}
  async read(){this.emit({...this.state,status:'reading',done:0,problems:[]});setTimeout(()=>this.emit({...this.state,status:'completed',done:5,completedAt:Date.now()}),800);return this.state;}
  async openLogin(){await this.read();}
  subscribe(h:(s:VideoReadState)=>void){this.handlers.add(h);return()=>{this.handlers.delete(h);};}
}
export {goPage} from '../utils/navigation';
export const videoNumber=(n:number|null|undefined)=>n===null||n===undefined?'—':n.toLocaleString('en-US');
const clockTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
export const videoTime=(at:number|null|undefined)=>at?clockTime.format(at):'—';
export function useVideoRead(onComplete:(observedAt?:number)=>void,enabled=true){
  const [host,setHost]=useState<VideoReadBridge>(),[state,setState]=useState<VideoReadState>(),[error,setError]=useState('');
  useEffect(()=>{if(!enabled)return;let active=true,unlisten:(()=>void)|undefined;
    void (async()=>{let h=timedBridge(window.haomaiBridge)?.videoData;
      if(new URLSearchParams(location.search).get('mock')==='1'){const dto=await api('/workspace');h=bridge(!!dto.config.enableMock)?.videoData;}
      if(!active)return;setHost(h);if(!h)return;
      const completed=new Set<number>();let reading=false,events=0;
      const receive=(s:VideoReadState)=>{
        if(!active||s.version!==1)return;
        events++;setState(s);
        if(s.status==='completed'&&s.completedAt&&!completed.has(s.completedAt)){
          completed.add(s.completedAt);onComplete(reading?s.completedAt:undefined);
        }
        reading=s.status==='reading';
      };
      unlisten=h.subscribe(receive);
      const snapshot=await h.getState();
      if(!active){unlisten?.();return;}
      if(!events)receive(snapshot);
      const refresh=()=>{void h!.refreshAccounts?.().catch(()=>{});};
      const unsubscribe=unlisten;
      window.addEventListener('haomai:workspace-roster',refresh);
      unlisten=()=>{unsubscribe?.();window.removeEventListener('haomai:workspace-roster',refresh);};
      refresh();
    })().catch(e=>{if(active)setError(e.message);});return()=>{active=false;unlisten?.();};
  },[enabled,onComplete]);
  const read=useCallback(async()=>{if(!host)return;setError('');try{setState(await host.read({source:'manual'}));}catch(e){setError((e as Error).message);}},[host]);
  const scan=useCallback(async(accountId:string)=>{if(!host)return;setError('');try{await host.openLogin({accountId});setState(await host.getState());}catch(e){setError((e as Error).message);}},[host]);
  return {host,state,error,read,scan};
}

export function useWorkbenchVideoRead(enabled:boolean,onError:(message:string)=>void,accounts?:readonly {id:string}[]){
  const [summary,setSummary]=useState<WorkbenchReadSummary>();
  const [readingLayer,setReadingLayer]=useState(true);
  const [completion,setCompletion]=useState<{at:number;phase:'pending'|'play'}>();
  const [percent,setPercent]=useState(0),[reduce,setReduce]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  const progress=useRef({active:false,done:0,since:0,value:0}),generation=useRef(0);
  const timeoutNotice=useRef(new PollTimeoutNotice());
  const load=useCallback((observedAt?:number,background=false)=>{
    const request=++generation.current;
    const card=document.querySelector('.video-data-card .reading')?.getBoundingClientRect();
    const visible=observedAt&&!document.hidden&&!!card&&card.bottom>0&&card.top<window.innerHeight;
    if(visible){
      setReadingLayer(true);
      setCompletion({at:observedAt,phase:'pending'});
    }
    void api<WorkbenchReadSummary>('/video-data/read-summary',{timeoutMs:background?20000:undefined}).then(data=>{
      if(request!==generation.current)return;
      timeoutNotice.current.success();setSummary(data);
      if(visible)setCompletion(data.readCount&&!document.hidden?{at:observedAt,phase:'play'}:undefined);
    }).catch(e=>{
      if(request!==generation.current)return;
      setCompletion(undefined);if(!background||!timeoutNotice.current.failure(e,onError))onError(e.message);
    });
  },[onError]);
  const read=useVideoRead(load,enabled),state=currentReadState(read.state,accounts??[]);
  const rosterKey=accounts?.map(a=>a.id).sort().join(',');
  const reading=enabled&&state?.status==='reading',done=state?.done??0,total=state?.total??0;
  const needsScan=state?.status==='scan_required';
  const finishing=enabled&&state?.status==='completed'&&!!completion&&state.completedAt===completion.at;
  const playing=finishing&&completion.phase==='play'&&!reduce;
  useEffect(()=>{
    if(!enabled)return;
    load();
    const timer=setInterval(()=>load(undefined,true),300000);
    return()=>{clearInterval(timer);generation.current++;setCompletion(undefined);};
  },[enabled,load,rosterKey]);
  useEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)'),sync=()=>setReduce(media.matches);
    media.addEventListener('change',sync);return()=>media.removeEventListener('change',sync);
  },[]);
  useLayoutEffect(()=>{
    const p=progress.current,now=performance.now();
    if(!reading){p.active=false;return;}
    if(!p.active){
      p.active=true;p.value=0;p.done=done;p.since=now;
      setCompletion(undefined);
    }
    if(p.done!==done){p.done=done;p.since=now;}
    const update=()=>{
      const creep=reduce?0:.85*(1-Math.exp(-(performance.now()-p.since)/5000));
      p.value=Math.max(p.value,Math.min(100,100*(done+creep)/Math.max(total,1)));
      setPercent(p.value);
    };
    update();
    if(reduce||p.value===100)return;
    const timer=setInterval(update,100);
    return()=>clearInterval(timer);
  },[reading,done,total,reduce]);
  useEffect(()=>{
    if(!playing)return;
    const hide=setTimeout(()=>setReadingLayer(false),1300);
    const finish=setTimeout(()=>setCompletion(undefined),2300);
    const settle=()=>{if(document.hidden)setCompletion(undefined);};
    document.addEventListener('visibilitychange',settle);
    return()=>{clearTimeout(hide);clearTimeout(finish);document.removeEventListener('visibilitychange',settle);};
  },[playing]);
  return {...read,state,summary,done,needsScan,playing,percent:playing?100:percent,
    showReading:reading||playing&&readingLayer||finishing&&completion.phase==='pending'};
}
