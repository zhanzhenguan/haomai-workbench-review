import {useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {goPage} from '../../hooks/video-read';
import '../../styles/shell/member-stuck-strip.css';

export interface StuckStripPayload {
  title:string;
  line1:string;
  line2:string;
  go:'去扫码'|'去登录'|'去验证'|'去看看';
  face:string;
  itemId?:string;
  /** stuckAlerts capability: native host owns sound and keeps the same alert across route/reload. */
  alertId?:number;
  managed?:boolean;
  silent?:boolean;
}
export interface StuckStripBridge {version:2;show(payload:StuckStripPayload):boolean;hide():void}
declare global {interface Window {haomaiStuckStrip?:StuckStripBridge}}

const icon='/assets/haomai-stuck-96.png',chime='/assets/haomai-stuck-chime.mp3';
const still=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
// 11-29 桌面巡检 B：收起记在 sessionStorage，同一次打开好麦内换页回来也不再弹同一条。
// 宿主的 alertId 从启动时刻的毫秒数起、每条加一，一次运行里不会重复；重开好麦是新窗口，sessionStorage 也是新的。
const dismissKey='haomai.stuck-dismissed';
const readDismissed=()=>{try{const id=Number(sessionStorage.getItem(dismissKey));return Number.isSafeInteger(id)&&id>0?id:undefined;}catch{return undefined;}};
const saveDismissed=(id:number|undefined)=>{try{if(id===undefined)sessionStorage.removeItem(dismissKey);else sessionStorage.setItem(dismissKey,String(id));}catch{/* 存不了就只记在这一页 */}};

/** Kept in every member route, outside the page content and below its dialogs. */
export function MemberStuckStrip({theme,route}:{theme:string;route:string}) {
  const [entry,setEntry]=useState<{payload:StuckStripPayload;key:number}|null>(null);
  const [leaving,setLeaving]=useState(false);
  const [host,setHost]=useState<HTMLElement|null>(null);
  const slot=useRef<HTMLDivElement>(null),sequence=useRef(0);
  const active=useRef<StuckStripPayload|null>(null),dismissed=useRef<number|undefined>(readDismissed());
  const closeTimer=useRef<ReturnType<typeof setTimeout>>();
  const cancelClose=()=>{clearTimeout(closeTimer.current);closeTimer.current=undefined;};
  const hide=()=>{cancelClose();active.current=null;setLeaving(false);setEntry(null);};
  const managed=(payload:StuckStripPayload)=>payload.managed===true&&window.haomaiBridge?.capabilities?.stuckAlerts===1;

  useLayoutEffect(()=>{
    const bridge:StuckStripBridge={
      version:2,
      show(payload){
        const native=managed(payload);
        if(!native&&location.pathname==='/workspace/digital')return false;
        if(native&&payload.alertId===dismissed.current)return true;
        if(native&&active.current?.alertId===payload.alertId&&JSON.stringify(active.current)===JSON.stringify(payload))return true;
        const same=native&&active.current?.alertId===payload.alertId;
        active.current={...payload};
        cancelClose();setLeaving(false);setEntry({payload:{...payload},key:++sequence.current});
        if(!same&&!native)try {const audio=new Audio(chime);audio.volume=.6;void audio.play().catch(()=>{});} catch {/* Old host: retain legacy web sound. */}
        return true;
      },
      hide(){dismissed.current=undefined;saveDismissed(undefined);hide();},
    };
    window.haomaiStuckStrip=bridge;
    return()=>{cancelClose();if(window.haomaiStuckStrip===bridge)delete window.haomaiStuckStrip;};
  },[]);
  useLayoutEffect(()=>{if(route==='digital'&&active.current&&!managed(active.current))hide();},[route]);

  useLayoutEffect(()=>{
    if(!entry)return;
    const header=document.querySelector<HTMLElement>('.hb .top');
    const nextHost=header?.closest<HTMLElement>('.hb')||null;
    if(nextHost!==host)setHost(nextHost);
    // Lazy member pages may still be loading when the host sends the reminder.
    if(!header){
      const pending=new MutationObserver(()=>{
        const root=document.querySelector<HTMLElement>('.hb .top')?.closest<HTMLElement>('.hb');
        if(root){pending.disconnect();setHost(root);}
      });
      pending.observe(document.getElementById('root')!,{childList:true,subtree:true});
      return()=>pending.disconnect();
    }
    const content=header?.closest('.hb')?.querySelector<HTMLElement>('.wrap');
    const position=()=>{
      const head=header?.getBoundingClientRect(),body=content?.getBoundingClientRect();
      // 11-29: once the header has scrolled away the page's own floating bars (sticky tabs, number ticker, publish bar)
      // own the top edge, and the strip used to sit under them with its buttons covered. Dock it at the bottom instead.
      const docked=!!head&&head.bottom<=0;
      if(slot.current)Object.assign(slot.current.style,{
        top:docked?'auto':Math.max(0,head?.bottom||0)+'px',
        bottom:docked?'16px':'auto',
        left:Math.max(0,body?.left||0)+'px',
        right:Math.max(0,innerWidth-(body?.right||innerWidth))+'px',
      });
    };
    position();
    const observer=new ResizeObserver(position);
    if(header)observer.observe(header);if(content)observer.observe(content);
    window.addEventListener('resize',position);window.addEventListener('scroll',position,{passive:true});
    return()=>{observer.disconnect();window.removeEventListener('resize',position);window.removeEventListener('scroll',position);};
  },[entry,route,host]);

  if(!entry)return null;
  const p=entry.payload;
  const dismiss=()=>{
    if(managed(p)){dismissed.current=p.alertId;saveDismissed(p.alertId);}
    if(still())return hide();
    setLeaving(true);cancelClose();closeTimer.current=setTimeout(hide,200);
  };
  const open=()=>{if(managed(p)){dismissed.current=p.alertId;saveDismissed(p.alertId);}goPage('/workspace/digital'+(p.itemId?'?item='+encodeURIComponent(p.itemId):''));hide();};
  const content=<div ref={slot} className={'hm-stuck-slot'+(theme==='dark'?' hm-stuck-dark':'')}>
    <div key={entry.key} className={'hm-stuck'+(leaving?' hm-stuck-leaving':'')} role="status" aria-live="polite" aria-atomic="true">
      <img src={p.face||icon} className={p.face?'':'hm-stuck-app'} alt="" onError={e=>{if(e.currentTarget.getAttribute('src')!==icon)e.currentTarget.src=icon;e.currentTarget.className='hm-stuck-app';}}/>
      <div className="hm-stuck-text"><b>{p.title}</b><small title={p.line2?p.line1+'，'+p.line2:p.line1}>{p.line2?p.line1+'，'+p.line2:p.line1}</small></div>
      <button className="hm-stuck-go" type="button" onClick={open}>{p.go}</button>
      <button className="hm-stuck-x" type="button" aria-label="收起" onClick={dismiss}>✕</button>
    </div>
  </div>;
  return host?createPortal(content,host):content;
}
