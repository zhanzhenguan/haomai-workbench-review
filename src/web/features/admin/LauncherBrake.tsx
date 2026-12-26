import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode,type CSSProperties} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import type {LauncherControl,LauncherStatus,LauncherTalent} from '../../../shared/core/launcher';
import {manageMoney as money} from '../../../shared/core/manage';
import {api,HttpError} from '../../utils/api';
import '../../styles/admin/launcher-brake.css';

type StatusPatch=(status:LauncherStatus)=>LauncherStatus;
type Brake={data?:LauncherStatus;canEdit:boolean;busy:boolean;saveLimit:(talentId:string,limitFen:number)=>Promise<boolean>;open:()=>void;confirm:(kind:'stop'|'resume'|'revoke',id?:string)=>void;error:string};
const Context=createContext<Brake|undefined>(undefined);
export {Context as LauncherContext};
const dialogs:HTMLElement[]=[];
const clock=(at:number)=>new Date(at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
function ago(at:number|null){if(at===null)return '还没联系';const minutes=Math.max(1,Math.floor((Date.now()-at)/60000));return minutes<60?minutes+' 分钟前':minutes<1440?Math.floor(minutes/60)+' 小时前':Math.floor(minutes/1440)+' 天前';}
function FocusDialog({children,onClose,className,label,alert=false}:{children:ReactNode;onClose:()=>void;className:string;label:string;alert?:boolean}){
 const ref=useRef<HTMLDivElement>(null),close=useRef(onClose);close.current=onClose;
 useLayoutEffect(()=>{const previous=document.activeElement as HTMLElement|null,old=document.body.style.overflow;document.body.style.overflow='hidden';
  const focusable=()=>Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),[tabindex="0"]')||[]);
  const node=ref.current!;dialogs.push(node);(focusable()[0]||node).focus({preventScroll:true});const keys=(e:KeyboardEvent)=>{if(e.defaultPrevented||dialogs.at(-1)!==node)return;if(e.key==='Escape'){e.preventDefault();close.current();}if(e.key==='Tab'){const list=focusable(),first=list[0],last=list.at(-1);if(!list.length){e.preventDefault();node.focus({preventScroll:true});}else if(!node.contains(document.activeElement)){e.preventDefault();first.focus({preventScroll:true});}else if(e.shiftKey&&(document.activeElement===first||document.activeElement===node)){e.preventDefault();last?.focus({preventScroll:true});}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus({preventScroll:true});}}};
  document.addEventListener('keydown',keys);return()=>{document.removeEventListener('keydown',keys);dialogs.splice(dialogs.indexOf(node),1);document.body.style.overflow=old;if(previous?.isConnected)previous.focus({preventScroll:true});else dialogs.at(-1)?.focus({preventScroll:true});};
 },[]);
 return <div className={className} onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div ref={ref} className={alert?'box':'drawer'} role={alert?'alertdialog':'dialog'} aria-modal="true" aria-label={label} tabIndex={-1}>{children}</div></div>;
}
export function LauncherProvider({user,children}:{user:CurrentUser;children:ReactNode}){
 const [data,setData]=useState<LauncherStatus>(),[error,setError]=useState(''),[drawer,setDrawer]=useState(false),[adding,setAdding]=useState(false),[name,setName]=useState(''),[code,setCode]=useState<{id:string;code:string;codeExpiresAt:number}>(),[copied,setCopied]=useState(false),[busy,setBusy]=useState(false),[confirm,setConfirm]=useState<{kind:'stop'|'resume'|'revoke';id?:string}>();
 const [readError,setReadError]=useState('');
 const inFlight=useRef<Promise<void>>(),alive=useRef(true),last=useRef(''),server=useRef<LauncherStatus>(),pending=useRef(new Map<string,StatusPatch>()),revision=useRef(0),acting=useRef(false),denied=useRef(false),canEdit=user.role==='admin'||user.role==='leader';
 const publish=useCallback(()=>{if(!server.current)return;let next=server.current;for(const patch of pending.current.values())next=patch(next);const json=JSON.stringify(next);if(json!==last.current){last.current=json;setData(next);}},[]);
 // Reads started before a write (or before its reply) cannot replace the optimistic view.
 const refresh=useCallback(async function read():Promise<void>{if(pending.current.size)return;if(inFlight.current){await inFlight.current;if(alive.current)return read();return;}const version=revision.current,task=(async()=>{try{const next=await api<LauncherStatus>('/launcher/status',{timeoutMs:10000});if(alive.current&&version===revision.current&&!pending.current.size){server.current=next;publish();setReadError('');}}catch(e){if(e instanceof HttpError&&e.status===403)denied.current=true;if(alive.current&&version===revision.current&&!pending.current.size&&(!(e instanceof HttpError)||e.status!==403))setReadError((e as Error).message);}})();inFlight.current=task;try{await task;}finally{if(inFlight.current===task)inFlight.current=undefined;}},[publish]);
 // 不归爆发组管的组长、小组长看不了投放状态（403）：问过一次被拒就不再每 5 秒问（11-29 服务器日志两天 694 次 403）。
 useEffect(()=>{alive.current=true;const read=()=>{if(!denied.current&&document.visibilityState==='visible')void refresh();};read();const timer=setInterval(read,5000);document.addEventListener('visibilitychange',read);return()=>{alive.current=false;clearInterval(timer);document.removeEventListener('visibilitychange',read);};},[refresh]);
 useEffect(()=>{setCode(current=>current&&!pending.current.has('machine:'+current.id)&&!data?.machines.some(m=>m.id===current.id&&m.pendingCode)?undefined:current);},[data]);
 const mutate=async<T,>(key:string,patch:StatusPatch,work:()=>Promise<T>,commit:(status:LauncherStatus,result:T)=>LauncherStatus,failure:string):Promise<boolean>=>{
  if(!canEdit||!server.current||pending.current.has(key))return false;
  revision.current++;pending.current.set(key,patch);setError('');publish();
  try{const result=await work();if(alive.current)server.current=commit(server.current!,result);return true;}
  catch{if(alive.current)setError(failure);return false;}
  finally{pending.current.delete(key);revision.current++;if(alive.current){publish();if(!pending.current.size)void refresh();}}
 };
 const action=async(work:()=>Promise<unknown>)=>{if(acting.current||!canEdit)return;acting.current=true;setBusy(true);setError('');try{await work();}catch(e){if(alive.current)setError((e as Error).message);}finally{acting.current=false;if(alive.current)setBusy(false);}};
 const makeCode=()=>void action(async()=>{const next=await api<{id:string;code:string;codeExpiresAt:number}>('/launcher/machines',{method:'POST',body:{name}});setCode(next);setName('');setAdding(false);setCopied(false);await refresh();});
 const doConfirm=()=>void action(async()=>{
  if(!confirm)return;setConfirm(undefined);
  if(confirm.kind==='revoke'){
   const remove:StatusPatch=status=>({...status,machines:status.machines.filter(m=>m.id!==confirm.id)});
   if(await mutate('machine:'+confirm.id,remove,()=>api('/launcher/machines/'+confirm.id,{method:'DELETE'}),status=>remove(status),'没停用成，再按一次'))setCode(current=>current?.id===confirm.id?undefined:current);
  }else{
   const paused=confirm.kind==='stop';
   await mutate('control',status=>({...status,paused,pausedBy:user.name,pausedAt:Date.now()}),()=>api<LauncherControl>('/launcher/control',{method:'PUT',body:{paused}}),(status,result)=>({...status,...result}),paused?'没停成，再按一次':'没恢复成，再按一次');
  }
 });
 const saveLimit=(talentId:string,limitFen:number)=>{
  const replace=(status:LauncherStatus,row:LauncherTalent):LauncherStatus=>({...status,talents:status.talents.map(t=>t.talentId===talentId?row:t),totals:{...status.totals,limitFen:status.totals.limitFen+row.limitFen-(status.talents.find(t=>t.talentId===talentId)?.limitFen||0)}});
  return mutate('limit:'+talentId,status=>replace(status,{...status.talents.find(t=>t.talentId===talentId)!,limitFen}),()=>api<LauncherTalent>('/launcher/talents/'+talentId+'/limit',{method:'PUT',body:{limitFen}}),replace,'上限没改成，再按一次');
 };
 const machine=data?.machines.find(m=>m.id===confirm?.id),heading=confirm?.kind==='stop'?'全停投放？':confirm?.kind==='resume'?'恢复投放？':`停用「${machine?.name||''}」？`,description=confirm?.kind==='stop'?'所有投放电脑下一步就停，不再建新计划。':confirm?.kind==='resume'?'各台电脑接着按每个达人的上限建计划。':'停用后它不能再投，要用新码重新配对。';
 const message=error||readError;
 return <Context.Provider value={{data,canEdit,busy,saveLimit,open:()=>setDrawer(true),confirm:(kind,id)=>{if(canEdit&&!acting.current)setConfirm({kind,id});},error:message}}>{children}
  {drawer&&data&&<FocusDialog className="bk-drawer-overlay" label="投放电脑" onClose={()=>{if(!confirm){setDrawer(false);setAdding(false);}}}>
   <header><h3>投放电脑</h3><small>{data.machines.filter(m=>m.online).length} 台在线 · 共 {data.machines.length} 台</small><button className="x" onClick={()=>setDrawer(false)} aria-label="关闭投放电脑">×</button></header>
   <div className="bd">{data.machines.map(m=><div className={'pc'+(m.codeExpiresAt?' wait':'')} key={m.id}><span className={!m.online?'dead':data.paused?'stopdot':'live'}/><b>{m.name}</b><small>{m.codeExpiresAt?(m.codeExpiresAt>Date.now()?'等投手输码'+(m.pendingCode?' · '+m.pendingCode.slice(0,3)+' '+m.pendingCode.slice(3):''):'配对码已过期'):m.online?(data.paused?'在线 · 已全停':m.runningTalents.length?'在线 · 在投'+m.runningTalents.join('、'):'在线 · 空闲'):'离线 '+ago(m.lastSeenAt)}</small><button disabled={!canEdit||busy} className="lk act" onClick={()=>setConfirm({kind:'revoke',id:m.id})}>停用</button></div>)}
    {canEdit&&(code?<div className="code"><small>把这 6 位告诉投手，在投放员里输入</small><div className="dg" aria-label="配对码">{code.code.split('').map((digit,i)=><span key={i} style={{display:'contents'}}>{i===3&&<i className="sp"/>}<i style={{'--k':i} as CSSProperties}>{digit}</i></span>)}</div><small>10 分钟内有效，只能用一次</small><div className="bk-code-actions"><button onClick={()=>{void navigator.clipboard.writeText(code.code).then(()=>setCopied(true)).catch(()=>setError('复制没成功，请直接把六位码告诉投手'));}}>{copied?'已复制':'复制'}</button><button onClick={()=>setCode(undefined)}>好了</button></div></div>:adding?<form className="newpc" onSubmit={e=>{e.preventDefault();makeCode();}}><input autoFocus value={name} onChange={e=>setName(e.target.value)} maxLength={200} aria-label="投放电脑名字" placeholder="叫什么，比如 辉哥的电脑"/><button disabled={busy}>出配对码</button></form>:<button className="addpc" onClick={()=>setAdding(true)}>＋ 加一台投放电脑</button>)}
    {message&&<p className="bk-error" role="alert">{message}</p>}
   </div>
  </FocusDialog>}
  {confirm&&<FocusDialog className="bk-modal" alert label={heading} onClose={()=>{if(!busy)setConfirm(undefined);}}><b>{heading}</b><p>{description}</p><div className="acts"><button className="no" disabled={busy} onClick={()=>setConfirm(undefined)}>取消</button><button className={'yes'+(confirm.kind==='resume'?'':' danger')} disabled={busy} onClick={doConfirm}>{confirm.kind==='stop'?'全停':confirm.kind==='resume'?'恢复':'停用'}</button></div>{error&&<small className="bk-error" role="alert">{error}</small>}</FocusDialog>}
 </Context.Provider>;
}
export function LauncherBar(){const b=useContext(Context);if(!b?.data)return b?.error?<p role="alert" className="bk-error">{b.error}</p>:null;const d=b.data;return <div className={'adbar'+(d.paused?' stopped':'')} aria-label="投放状态"><button className={'sw'+(d.paused?' off':'')} role="switch" aria-checked={!d.paused} disabled={!b.canEdit||b.busy} aria-label={d.paused?'投放已全停，点一下恢复':'投放中，点一下全停'} onClick={()=>b.confirm(d.paused?'resume':'stop')}><span className="trk"><i/></span>{d.paused?'已全停':'投放中'}</button><span className="msg">{d.paused?`${d.pausedAt?clock(d.pausedAt):''} ${d.pausedBy||''}按的，不会再建新计划`:'各台电脑照每个达人的上限在建计划'}</span><button className="pcs" onClick={b.open}>投放电脑 <b>{d.machines.filter(m=>m.online).length}</b> / {d.machines.length} 在线 ›</button><span className="tot">今天已建 <b>{money(d.totals.builtFen)}</b> / {money(d.totals.limitFen)}</span>{b.error&&<small className="bk-error" role="alert">{b.error}</small>}</div>;}
export function LauncherCap({talentId,groupName}:{talentId:string;groupName:string}){const b=useContext(Context),t=b?.data?.talents.find(t=>t.talentId===talentId);return t&&groupName==='爆发组'?<Cap row={t} brake={b!}/>:null;}
function Cap({row:t,brake:b}:{row:LauncherTalent;brake:Brake}){
 const [edit,setEdit]=useState(false),[value,setValue]=useState(''),[saved,setSaved]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),input=useRef<HTMLInputElement>(null);
 useEffect(()=>{if(edit){input.current?.focus({preventScroll:true});input.current?.select();}},[edit]);useEffect(()=>{if(!saved)return;const timer=setTimeout(()=>setSaved(false),1400);return()=>clearTimeout(timer);},[saved]);
 const save=async()=>{if(busy||!b.canEdit)return;const amount=value.trim();if(!/^\d+(\.\d{1,2})?$/.test(amount)){setError('金额最多两位小数');return;}const [yuan,cents='']=amount.split('.'),fen=Number(yuan)*100+Number(cents.padEnd(2,'0'));if(!Number.isSafeInteger(fen)){setError('金额太大');return;}setBusy(true);setEdit(false);setError('');try{if(await b.saveLimit(t.talentId,fen))setSaved(true);else setError('上限没改成，再按一次');}finally{setBusy(false);}};
 const remaining=Math.max(0,t.limitFen-t.builtFen),state=b.data?.paused?'stop':!t.limitFen?'unset':t.builtFen>=t.limitFen?'full':remaining/t.limitFen<.15?'near':'ok',word=state==='stop'?'已全停':state==='unset'?'没设上限，不会投':state==='full'?'到上限了':(state==='near'?'快到了 · ':'')+'还能 '+money(remaining);
 return <div className={'bk '+state} data-launcher-talent={t.talentId}><span className="k">今天已建 / 上限</span><b>{money(t.builtFen)}</b><span className="of">/ {edit?<form className="capin" onSubmit={e=>{e.preventDefault();void save();}}><input ref={input} value={value} onChange={e=>setValue(e.target.value)} inputMode="decimal" aria-label={t.name+'每天上限'} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setEdit(false);setError('');}}}/><button disabled={busy}>存</button></form>:!t.limitFen&&!b.canEdit?<span className="capv">没设</span>:<button className={'capv'+(!t.limitFen?' set':'')} aria-label={'改'+t.name+'每天上限'} disabled={!b.canEdit||busy} onClick={()=>{setValue(String(t.limitFen/100));setEdit(true);setSaved(false);}}>{t.limitFen?money(t.limitFen):'＋ 设上限'}</button>}</span><em>{word}</em>{saved&&<em className="saved" role="status">已存</em>}{t.unknownCount>0&&<small><i title="结果没回来的计划先算作已经花了，第二天清零">含 {t.unknownCount} 笔没回结果</i></small>}{error&&<small className="bk-error" role="alert">{error}</small>}</div>;
}
