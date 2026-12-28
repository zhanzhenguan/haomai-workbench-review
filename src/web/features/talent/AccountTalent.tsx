import type {Dashboard, Member} from '../../../shared/core/dashboard';
import '../../styles/company/company-gemini-2.css';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import type {CurrentUser} from '../../../shared/schema';
import {api} from '../../utils/api';
import {CoverImage} from '../../components/CoverImage';
import {getTalents,libraryWrite,type LibraryTalent} from '../../utils/company-library-api';
import '../../styles/talent/account-talent.css';

export const ACCOUNT_TALENTS_CHANGED='haomai-account-talents-changed';
export interface TalentAccount {
  id:string;name:string;ownerId:string;ownerName:string;groupId:string;groupName:string;
  talentId:string|null;outfitId:string|null;lastStatsAt:number|null;
}
export function useAccountTalents(user:Pick<CurrentUser,'role'|'groupId'>,refreshKey=0,enabled=true){
  const allowed=user.role==='admin'||user.role==='leader';
  const [accounts,setAccounts]=useState<TalentAccount[]>([]),[talents,setTalents]=useState<LibraryTalent[]>([]);
  const [error,setError]=useState(''),[loaded,setLoaded]=useState(false),[retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!allowed||!enabled)return;
    let live=true;
    void Promise.all([api<{items:TalentAccount[]}>('/library/account-talents'),getTalents()]).then(([a,t])=>{
      if(live){setAccounts(a.items);setTalents(t.items);setError('');setLoaded(true);}
    }).catch(e=>{if(live)setError(e.message||'号和达人没读出来');});
    return()=>{live=false;};
  },[allowed,enabled,user.role,user.groupId,refreshKey,retry]);
  useEffect(()=>{const reload=()=>setRetry(n=>n+1);window.addEventListener(ACCOUNT_TALENTS_CHANGED,reload);return()=>window.removeEventListener(ACCOUNT_TALENTS_CHANGED,reload);},[]);
  const save=async(accountId:string,talentId:string|null,outfitId:string|null)=>{
    await libraryWrite('/account-talents',{accountIds:[accountId],talentId,outfitId});
    setAccounts(rows=>rows.map(a=>a.id===accountId?{...a,talentId,outfitId}:a));
    setTalents(rows=>rows.map(t=>({...t,accounts:[...t.accounts.filter(a=>a.id!==accountId),...(t.id===talentId?[{id:accountId,name:accounts.find(a=>a.id===accountId)?.name||'',groupId:accounts.find(a=>a.id===accountId)?.groupId||'',outfitId}]:[])]})));
    window.dispatchEvent(new Event(ACCOUNT_TALENTS_CHANGED));
  };
  return {allowed,accounts,talents,error,loaded,save,reload:()=>setRetry(n=>n+1)};
}
export type AccountTalents=ReturnType<typeof useAccountTalents>;
const defaultOutfit=(t:LibraryTalent)=>t.outfits.find(o=>o.id===t.defaultOutfitId)||t.outfits[0];
const ordered=(talents:LibraryTalent[])=>talents.map((t,i)=>({t,i})).sort((a,b)=>b.t.accounts.length-a.t.accounts.length||a.i-b.i).map(x=>x.t);
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function Tick(){return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>;}
function Down(){return <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 4.5L6 7.5 9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>;}
function Portrait({talent,outfitId}:{talent?:LibraryTalent;outfitId?:string|null}){
  const [failed,setFailed]=useState('');
  const o=talent&&(talent.outfits.find(o=>o.id===outfitId)||defaultOutfit(talent)),src=o?.avatarUrl||o?.thumbUrl;
  return src&&src!==failed?<CoverImage className={'at-avatar'+(!o?.avatarUrl?' at-reference':'')} src={src} alt="" onError={()=>setFailed(src)}/>:<span className="at-avatar at-initial" aria-hidden="true">{talent?.name.slice(0,1)||'＋'}</span>;
}
function Faces({talents,selected,busy,choose}:{talents:LibraryTalent[];selected?:string|null;busy:boolean;choose:(t:LibraryTalent,button:HTMLButtonElement)=>void}){
  return <div className="at-faces">{ordered(talents).map(t=><button key={t.id} type="button" className={'at-face'+(selected===t.id?' on':'')} title={t.name} aria-pressed={selected===t.id} disabled={busy} onClick={e=>choose(t,e.currentTarget)}><Portrait talent={t}/><span>{t.name}</span></button>)}</div>;
}
export function AccountTalentPicker({account,talents,theme,save,onSaved}:{account:TalentAccount;talents:LibraryTalent[];theme:string;save:AccountTalents['save'];onSaved?:()=>void}){
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(0);
  const trigger=useRef<HTMLButtonElement>(null),pop=useRef<HTMLDivElement>(null),lock=useRef(false),timer=useRef<ReturnType<typeof setTimeout>>();
  const talent=talents.find(t=>t.id===account.talentId),outfit=talent?.outfits.find(o=>o.id===account.outfitId)||(talent&&defaultOutfit(talent));
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  useEffect(()=>{
    if(!saved||reduced())return;
    trigger.current?.animate([{boxShadow:'0 0 0 0 rgba(245,166,35,.65)'},{boxShadow:'0 0 0 10px rgba(245,166,35,0)'}],{duration:1000,easing:'cubic-bezier(.16,1,.3,1)'});
  },[saved]);
  useLayoutEffect(()=>{
    if(!open)return;
    const place=()=>{const b=trigger.current?.getBoundingClientRect(),p=pop.current;if(!b||!p)return;
      const w=p.offsetWidth,h=p.offsetHeight,left=Math.min(innerWidth-w-12,Math.max(12,talent?b.left-8:b.right-w));
      Object.assign(p.style,{left:left+'px',top:(b.bottom+8+h>innerHeight-12?Math.max(12,b.top-h-8):b.bottom+8)+'px'});
      p.style.setProperty('--at-ox',(b.left+b.width/2-left)+'px');
    };
    place();window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
    const outside=(e:PointerEvent)=>{if(!lock.current&&!pop.current?.contains(e.target as Node)&&!trigger.current?.contains(e.target as Node))setOpen(false);};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!lock.current){setOpen(false);trigger.current?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[open,talent?.id,talent?.outfits.length,error]);
  const choose=async(talentId:string|null,outfitId:string|null)=>{
    if(lock.current||account.talentId===talentId&&account.outfitId===outfitId)return;
    lock.current=true;setBusy(true);setError('');
    try{await save(account.id,talentId,outfitId);setSaved(n=>n+1);clearTimeout(timer.current);timer.current=setTimeout(()=>setSaved(0),1400);onSaved?.();}
    catch(e){setError((e as Error).message||'没存上，请再选一次');}
    finally{lock.current=false;setBusy(false);}
  };
  return <span className="account-talent-ui at-control" data-theme={theme}>
    <button ref={trigger} type="button" className={'at-trigger'+(!talent?' none':'')+(open?' open':'')+(saved?' flash':'')} data-save={saved} aria-label={account.name+'：'+(talent?talent.name+'，换达人或衣服':'配达人')} aria-expanded={open} aria-haspopup="dialog" onClick={()=>{setError('');setOpen(!open);}}>
      {talent?<><Portrait talent={talent} outfitId={account.outfitId}/>{talent.name}<small>{outfit?.name||'没选衣服'}</small><Down/></>:<><i aria-hidden="true">+</i>配达人</>}
    </button>
    {open&&createPortal(<div className={'account-talent-ui at-pop'+(!talent?' empty':'')} data-theme={theme} ref={pop} role="dialog" aria-label={'「'+account.name+'」谁出镜'} aria-busy={busy}>
      <h4>「{account.name}」谁出镜<small>归 {account.ownerName}</small><span className={'at-saved'+(saved?' show':'')} role="status"><Tick/>已存</span></h4>
      <Faces talents={talents} selected={account.talentId} busy={busy} choose={t=>void choose(t.id,defaultOutfit(t)?.id||null)}/>
      {talent?<><div className="at-sub">{talent.name}的衣服 · {talent.outfits.length} 套</div><div className="at-outfits">{talent.outfits.map(o=><button key={o.id} type="button" className={'at-outfit'+(outfit?.id===o.id?' on':'')} title={o.name} aria-pressed={outfit?.id===o.id} disabled={busy} onClick={()=>void choose(talent.id,o.id)}><span className="at-outfit-image">{o.thumbUrl||o.url?<CoverImage src={o.thumbUrl||o.url!} alt=""/>:<span className="at-no-image">暂无图片</span>}</span><span>{o.name}</span></button>)}</div></>:<div className="at-sub">点一位达人就配好，衣服先用他默认那套</div>}
      {error&&<p role="alert">{error}</p>}
      <div className="at-footer"><span>{busy?'正在保存…':talent?'选了就存，点外面关掉':'现在没配，这个号在数据页“没配达人”里'}</span>{talent&&<button className="at-link muted" type="button" disabled={busy} onClick={()=>void choose(null,null)}>不配了</button>}</div>
    </div>,document.body)}
  </span>;
}

interface Pending {account:TalentAccount;talent:LibraryTalent;phase:'saving'|'done'|'undo'|'leaving'}
/** Animate a copy, leaving React in charge of both the source and destination. */
async function flyPortrait(source:HTMLImageElement|undefined,target:HTMLElement|undefined){
  if(!source||!target||reduced())return;
  const a=source.getBoundingClientRect(),b=target.getBoundingClientRect(),copy=source.cloneNode() as HTMLImageElement;
  copy.setAttribute('data-account-talent-flight','');
  Object.assign(copy.style,{position:'fixed',left:a.left+'px',top:a.top+'px',width:a.width+'px',height:a.height+'px',margin:0,borderRadius:'50%',objectFit:'cover',objectPosition:'50% 12%',zIndex:'1600',pointerEvents:'none',boxShadow:'0 0 0 2px #f5a623,0 10px 24px rgba(0,0,0,.25)'});
  document.body.appendChild(copy);
  const dx=b.left+b.width/2-a.left-a.width/2,dy=b.top+b.height/2-a.top-a.height/2;
  try{await copy.animate([{transform:'translate(0,0) scale(1)'},{transform:`translate(${dx*.55}px,${dy*.55-34}px) scale(1.15)`,offset:.45},{transform:`translate(${dx}px,${dy}px) scale(${b.width/a.width})`}],{duration:560,easing:'cubic-bezier(.3,.7,.25,1)'}).finished;}finally{copy.remove();}
}
async function collapseElement(element:HTMLElement|null|undefined){
  if(!element||reduced())return;
  // Exact collapse keyframes from the approved src.html.
  await element.animate([{height:element.offsetHeight+'px',opacity:1},{height:'0px',opacity:0,paddingTop:'0px',paddingBottom:'0px',borderTopWidth:'0px'}],{duration:440,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'}).finished.catch(()=>{});
}
export function UnassignedTalents({model,theme,onSaved,accountStats=[]}:{model:AccountTalents;theme:string;onSaved:()=>void;accountStats?:{id:string;yesterdayPlays:number|null}[]}){
  const [open,setOpen]=useState(false),[pending,setPending]=useState<Record<string,Pending>>({}),[error,setError]=useState(''),[allDone,setAllDone]=useState(false);
  const timers=useRef(new Map<string,ReturnType<typeof setTimeout>>()),locks=useRef(new Set<string>()),alive=useRef(true),root=useRef<HTMLDivElement>(null),hadRows=useRef(false);
  const known=new Set(model.talents.map(t=>t.id)),loose=model.accounts.filter(a=>!a.talentId||!known.has(a.talentId));
  const rows=[...model.accounts.filter(a=>loose.some(x=>x.id===a.id)||pending[a.id]),...Object.values(pending).filter(p=>!model.accounts.some(a=>a.id===p.account.id)).map(p=>p.account)];
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;for(const t of timers.current.values())clearTimeout(t);};},[]);
  useEffect(()=>{
    if(loose.length||Object.keys(pending).length){hadRows.current=true;setAllDone(false);return;}
    if(!hadRows.current||!open)return;
    let live=true;
    setAllDone(true);const t=setTimeout(()=>{void collapseElement(root.current).then(()=>{if(live){setAllDone(false);hadRows.current=false;}});},1600);
    return()=>{live=false;clearTimeout(t);};
  },[loose.length,Object.keys(pending).length,open]);
  const remove=(id:string)=>setPending(p=>{const next={...p};delete next[id];return next;});
  const finish=async(id:string)=>{
    setPending(p=>p[id]?{...p,[id]:{...p[id],phase:'leaving'}}:p);
    await collapseElement(root.current?.querySelector<HTMLElement>('[data-account-id="'+id+'"]'));
    if(alive.current)remove(id);timers.current.delete(id);
  };
  const assign=async(a:TalentAccount,t:LibraryTalent,button:HTMLButtonElement)=>{
    if(locks.current.has(a.id)||pending[a.id])return;
    locks.current.add(a.id);setError('');setPending(p=>({...p,[a.id]:{account:a,talent:t,phase:'saving'}}));
    try{
      await model.save(a.id,t.id,defaultOutfit(t)?.id||null);onSaved();
      if(!alive.current)return;
      await flyPortrait(button.querySelector('img')||undefined,root.current?.querySelector<HTMLElement>('[data-account-id="'+a.id+'"] .at-slot')||undefined);
      if(!alive.current)return;
      setPending(p=>({...p,[a.id]:{account:a,talent:t,phase:'done'}}));
      timers.current.set(a.id,setTimeout(()=>finish(a.id),2600));
    }catch(e){if(alive.current){remove(a.id);setError((e as Error).message||'没存上，请再点一次');}}
    finally{locks.current.delete(a.id);}
  };
  const undo=async(a:TalentAccount)=>{
    if(locks.current.has(a.id))return;
    locks.current.add(a.id);clearTimeout(timers.current.get(a.id));setError('');
    setPending(p=>({...p,[a.id]:{...p[a.id],phase:'undo'}}));
    try{await model.save(a.id,null,null);if(alive.current){remove(a.id);onSaved();}}
    catch(e){if(alive.current){setError((e as Error).message||'撤回没存上，请再点一次');setPending(p=>({...p,[a.id]:{...p[a.id],phase:'done'}}));timers.current.set(a.id,setTimeout(()=>finish(a.id),2600));}}
    finally{locks.current.delete(a.id);}
  };
  if(!model.allowed)return null;
  if(model.error)return <p className="account-talent-ui" data-theme={theme} role="alert">{model.error} <button onClick={model.reload}>重新读取配号入口</button></p>;
  if(!rows.length&&!allDone)return null;
  return <div ref={root} className={'account-talent-ui at-unassigned'+(open?' open':'')} data-theme={theme}>
    <button type="button" className="at-expand" aria-expanded={open} onClick={()=>setOpen(!open)}><span className="at-ring"/><b>没配达人 · <span key={loose.length} className="at-count">{loose.length}</span> 个号</b><small>这些号的播放没算进达人榜</small><span className="at-go">{open?'收起':'去配'}<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg></span></button>
    {open&&<section className="at-panel" aria-label="没配达人的号">{rows.length>0&&<div className="at-tip">点头像就配好，用他默认那套衣服</div>}{error&&<p className="at-error" role="alert">{error}</p>}{rows.map(a=>{
      const p=pending[a.id],done=p&&p.phase!=='saving',stats=accountStats.find(s=>s.id===a.id);
      return <div key={a.id} className={'at-account'+(done?' done':'')+(p?.phase==='leaving'?' leaving':'')} data-account-id={a.id} aria-busy={p?.phase==='saving'||p?.phase==='undo'}><span className="at-slot">{done&&<Portrait talent={p.talent}/>}</span><div className="at-account-name"><b>{a.name}</b><small>{done?<>谁出镜：<em>{p.talent.name} · {defaultOutfit(p.talent)?.name||'没选衣服'}</em></>:<>归 {a.ownerName} · {a.groupName} · {stats?.yesterdayPlays!=null?<>昨天 <i>{stats.yesterdayPlays.toLocaleString('en-US')}</i> 播放</>:a.lastStatsAt?'还没有昨天播放':'还没读过数据'}</>}</small></div>{done?<div className="at-okline"><Tick/>配好了<button type="button" className="at-link" disabled={p.phase!=='done'} onClick={()=>void undo(a)}>{p.phase==='undo'?'正在撤回…':'撤回'}</button></div>:<Faces talents={model.talents} busy={!!p} choose={(t,b)=>void assign(a,t,b)}/>}</div>;
    })}{allDone&&<div className="at-all" role="status"><Tick/>都配好了</div>}</section>}
  </div>;
}

export function AccountTalentLine({account,talents,theme,save}:{account:TalentAccount;talents:LibraryTalent[];theme:string;save:AccountTalents['save']}){
  return <span className="at-account-line" data-account-id={account.id}><span className="at-line-name" title={account.name}>{account.name}</span><AccountTalentPicker account={account} talents={talents} theme={theme} save={save}/></span>;
}
/** The server supplies only the leader's group; no client-side scope can widen it. */
export function GroupAccountTalents({user,theme,people=[],today=false}:{user:CurrentUser;theme:string;people?:Member[];today?:boolean}){
  const companyHeader=useCompanyHeader();
  const model=useAccountTalents(user),[q,setQ]=useState(''),[filter,setFilter]=useState(()=>new URLSearchParams(location.search).get('accountTalent')||'');
  const selected=model.talents.find(t=>t.id===filter),rows=model.accounts.filter(a=>(!filter||a.talentId===filter)&&(!q||[a.name,a.ownerName].some(s=>s.includes(q)))),owners=[...new Set(rows.map(a=>a.ownerId))];
  useEffect(()=>{if((filter||location.hash==='#account-talents')&&model.loaded)document.getElementById('account-talents')?.scrollIntoView();},[filter,model.loaded]);
  const [daily,setDaily]=useState<Member[]>();
  useEffect(()=>{
    if(today)return;
    const controller=new AbortController();
    api<Dashboard>('/dashboard?period=day',{signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted)setDaily(data.members);
    }).catch(()=>{});
    return()=>controller.abort();
  },[today]);
  if(!model.allowed)return null;
  const matches=people.filter(p=>!rows.some(a=>a.ownerId===p.id)&&(!q||p.name.includes(q))&&!filter);
  const ids=[...owners,...matches.map(p=>p.id)];
  return <section id="account-talents" className="account-talent-ui at-people gemini-2 panel" data-theme={theme} aria-label="人员与账号">
    {companyHeader ? <>
      <CompanyPageHead title="组员" section="账号与人员" description={<>{user.groupName} · {ids.length} 人 · {rows.length} 个号</>}/>
      <div className="company-people-tools"><input type="search" aria-label="搜名字、视频号" placeholder="搜名字、视频号" value={q} onChange={e=>setQ(e.target.value)}/></div>
    </> : <div className="at-people-head"><h2>人员与账号</h2><span>{user.groupName} · {ids.length} 人 · {rows.length} 个号</span><input type="search" aria-label="搜名字、视频号" placeholder="搜名字、视频号" value={q} onChange={e=>setQ(e.target.value)}/></div>}
    {filter&&<p>只看 {selected?.name||'这位达人'} 的号 <button className="at-link" onClick={()=>{setFilter('');const url=new URL(location.href);url.searchParams.delete('accountTalent');history.replaceState({},'',url);}}>看全部</button></p>}{model.error&&<p role="alert">{model.error} <button onClick={model.reload}>重新读取</button></p>}{!model.loaded&&!model.error&&<p role="status">正在读取账号…</p>}<div className="table-wrap"><table className="data-table"><thead><tr><th>姓名</th><th>身份</th><th>视频号 · 谁出镜</th><th>今日发片</th></tr></thead><tbody>
    {ids.map(id=>{
      const accounts=rows.filter(a=>a.ownerId===id), p=people.find(row=>row.id===id);
      const name=p?.name??accounts[0].ownerName;
      const metrics=(today?people:daily??[]).find(row=>row.id===id);
      return <tr key={id}><th scope="row"><span className="at-person-name"><i>{name.slice(-1)}</i>{name}</span></th>
        <td>{p?.teamLead?'小组长':(p?.role||(id===user.id?'leader':'member'))==='leader'?'组长':'组员'}</td>
        <td>{accounts.length?<span className="at-account-lines">{accounts.map(a=><AccountTalentLine key={a.id} account={a} talents={model.talents} theme={theme} save={model.save}/>)}</span>:'—'}</td>
        <td>{metrics?metrics.pub+' / '+metrics.sub:'—'}</td></tr>;
    })}
    </tbody></table></div>{model.loaded&&!ids.length&&<p className="g2-state">没有符合条件的组员</p>}</section>;
}

export function TalentAccountCount({count}:{count:number}){
  const previous=useRef(count),[bump,setBump]=useState(false);
  useEffect(()=>{if(previous.current===count)return;previous.current=count;setBump(true);const timer=setTimeout(()=>setBump(false),1100);return()=>clearTimeout(timer);},[count]);
  return <small className={'at-account-count'+(!count?' zero':'')+(bump?' bump':'')}>{count?<>配了 <b>{count}</b> 个号</>:'还没配号'}</small>;
}
