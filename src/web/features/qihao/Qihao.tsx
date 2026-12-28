import {CompanyPageHead} from '../../components/CompanyPageHead';
import * as Dialog from '@radix-ui/react-dialog';
import {memo,useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import type {QihaoBridge,QihaoAccount,QihaoCover,QihaoGroup,QihaoPageData,QihaoSourceProgress,QihaoTalent} from '../../../shared/core/qihao';
import {api} from '../../utils/api';
import {bridge,qihaoPreparationBridge} from '../../utils/bridge';
import type {CurrentUser} from '../../../shared/schema';
import {goPage} from '../../hooks/video-read';
import {memberNav,qihaoPath} from '../../utils/navigation';
import {TopNav} from '../../components/TopNav';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {RightDrawer} from '../../components/RightDrawer';
import {animateQihao} from '../../utils/qihao-motion';
import {QihaoBattery,QihaoLibrary,qihaoProgressStore,qihaoTimeLabel} from './QihaoLibrary';
import {CompanyQihao} from '../accounts/CompanyQihao';
import '../../styles/data/qihao.css';

const fmt=(n:number|null)=>n===null?'—':n.toLocaleString('en-US');
const compact=(n:number)=>n<10000?String(n):Math.round(n/1000)/10+'万';
const signed=(n:number)=>n>=0?'+'+fmt(n):fmt(n);
type GroupDetails=Pick<QihaoGroup,'id'|'gate'>;
export type SettingsSelection={group:GroupDetails;talent:QihaoTalent;trigger:HTMLButtonElement};
export type Mutate=(route:string,body:object,method?:string)=>Promise<boolean>;

function Portrait({talent}:{talent:QihaoTalent}){
  return talent.avatarUrl?<img className="qi-avatar" src={talent.avatarUrl} alt="" loading="lazy"/>:
    <span className="qi-avatar qi-avatar-empty" aria-hidden="true">{talent.name.slice(-1)}</span>;
}
function Thumb({film,children}:{film:QihaoCover;children?:React.ReactNode}){
  return <>{film.coverUrl&&<img src={film.coverUrl} alt="" loading="lazy" decoding="async"/>}
    {film.likes!==null&&<span className="qi-likes">♥ {compact(film.likes)}</span>}{children}</>;
}
function FanCount({account:a}:{account:QihaoAccount}){
  return a.weekAgo===null||a.weekAgo===a.fans?<b>{fmt(a.fans)}</b>:
    <b aria-label={fmt(a.fans)} className="qi-roll-window"><span className="qi-roll" data-qihao-roll aria-hidden="true">
      <span>{fmt(a.weekAgo)}</span><span>{fmt(a.fans)}</span>
    </span></b>;
}
const AccountCard=memo(function AccountCard({account:a,gate,now,mutate,repeatDays,canAutoPublish}:{account:QihaoAccount;gate:number;now:number;mutate:Mutate;repeatDays:number;canAutoPublish:boolean}){
  const [removing,setRemoving]=useState(false);
  const autoPublish=canAutoPublish&&a.autoPublish;
  async function leave(){
    if(removing)return;
    setRemoving(true);
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)await new Promise(resolve=>setTimeout(resolve,280));
    if(!await mutate('remove',{accountId:a.id}))setRemoving(false);
  }
  return <article className={'qi-account'+(a.graduated?' qi-graduated':'')+(a.stuck?' qi-stuck':'')+(removing?' qi-removing':'')}>
    <div className="qi-account-head">
      <b className="qi-account-name" title={a.name}>{a.name}</b>
      {autoPublish&&!a.graduated&&<span className="qi-auto-tag">自动发</span>}
      <span className="qi-week">{a.stuck?'这周没动':a.growth===null?'这周 —':'这周 '+signed(a.growth)}</span>
    </div>
    <div className="qi-fans"><FanCount account={a}/><small>粉</small>
      {!a.graduated&&<span className="qi-gap">差 <b>{fmt(a.fans===null?null:Math.max(0,gate-a.fans))}</b></span>}
    </div>
    {a.graduated?<><div className="qi-passed">过 {fmt(gate)} 了，不再排起号片</div>
      <div className="qi-ready-line"><b>能带货了</b><button type="button" onClick={()=>void leave()} disabled={removing}>移出起号</button></div></>:
      <div className="qi-slots">{a.slots.map((slot,i)=>{
        const scheduledRepeat=slot?.repeat&&!slot.published&&slot.publishState==='scheduled';
        const repeatReason='这个号没发过的片子用完了，重发满 '+repeatDays+' 天的旧片';
        const state=slot?.published?'✓ 已发'+(slot.publishedAt==null?'':' '+qihaoTimeLabel(slot.publishedAt)):
          slot?.publishState==='scheduled'?(scheduledRepeat?'重发':'到点发')+' '+qihaoTimeLabel(slot.scheduledAt):
          slot?.publishState==='login'?'要扫码':slot?.publishState==='failed'?'没发成':
          slot?.publishState==='uncertain'?'等核对':slot&&(!autoPublish||slot.scheduledAt<=now)&&!slot.repeat?'还没发':'';
        const stateClass=slot?.published?'published':slot?.publishState==='scheduled'?(scheduledRepeat?'waiting':'scheduled'):
          slot?.publishState?'blocked':'waiting';
        return <div key={i} className="qi-slot">
          <div className={'qi-thumb'+(!slot?' qi-slot-empty':'')} data-qihao-destination={slot?.sourceId}>
            {slot?<Thumb film={slot}/>:<span>{a.violationDays?'有违规通知，歇 '+a.violationDays+' 天':'片源不够'}</span>}
            <span className="qi-today">{i===0?'早':'晚'}</span>
          </div>
          {(state||slot?.repeat)&&<div className="qi-slot-tags">
            {state&&<span className={'qi-late-text qi-slot-'+stateClass} title={scheduledRepeat?repeatReason:slot?.reason||undefined}>{state}</span>}
            {slot?.repeat&&!scheduledRepeat&&<span className="qi-late-text qi-slot-waiting" title={repeatReason}>重发</span>}
          </div>}
        </div>;
      })}</div>}
    {!a.graduated&&<div className="qi-plays"><span>均播 <b>{fmt(a.average)}</b></span><span>最高 <b>{fmt(a.maximum)}</b></span></div>}
  </article>;
});
const TalentBlock=memo(function TalentBlock({groupId,gate,cooldownDays,repeatDays,talent:t,now,day,open,mutate,add,refresh,progress,eager}:{
  groupId:string;gate:number;cooldownDays:number;repeatDays:number;talent:QihaoTalent;now:number;day:number;
  add?:QihaoBridge['addSources'];refresh:()=>Promise<void>;progress:ReturnType<typeof qihaoProgressStore>;
  open:(selection:SettingsSelection)=>void;mutate:Mutate;eager:boolean;
}){
  const accounts=t.accounts.filter(a=>a.enabled).sort((a,b)=>Number(b.graduated)-Number(a.graduated)||
    Number(a.stuck)-Number(b.stuck)||(b.growth??0)-(a.growth??0));
  const exclude=useCallback((sourceId:string)=>{void mutate('exclude',{groupId,talentId:t.id,sourceId});},[groupId,t.id,mutate]);
  return <section className="qi-talent">
    <div className="qi-talent-head"><Portrait talent={t}/><div><h2>{t.name}</h2><div className="qi-muted">片库 {t.libraryCount} 条 · 本周新加 {t.newThisWeek} 条 · {accounts.filter(a=>!a.graduated).length} 个小号在养</div></div>
      <QihaoBattery talent={t} repeatDays={repeatDays}/>
      <button type="button" className="qi-link" onClick={e=>open({group:{id:groupId,gate},talent:t,trigger:e.currentTarget})}>设置</button>
    </div>
    <QihaoLibrary groupId={groupId} t={t} day={day} cooldownDays={cooldownDays} repeatDays={repeatDays}
      add={add} refresh={refresh} progress={progress} exclude={exclude} eager={eager}/>
    <div className="qi-accounts">{accounts.map(a=><AccountCard key={a.id} account={a} gate={gate} now={now} mutate={mutate} repeatDays={repeatDays} canAutoPublish={!!add}/>)}</div>
  </section>;
});
const Hero=memo(function Hero({group,mutate,canPrepare,canAutoPublish,canEditGroup}:{group:QihaoGroup;mutate:Mutate;canPrepare:boolean;canAutoPublish:boolean;canEditGroup:boolean}){
  const accounts=group.talents.flatMap(t=>t.accounts.filter(a=>a.enabled)),ready=accounts.filter(a=>a.graduated).length;
  const [editing,setEditing]=useState(false),[gate,setGate]=useState(group.gate);
  async function save(e:FormEvent){e.preventDefault();if(await mutate('gate',{groupId:group.id,gate},'PATCH'))setEditing(false);}
  return <section className="qi-hero">
    <div><div className="qi-eyebrow">起号 · 每天早晚各一条{canAutoPublish?'，勾了自动发的号到点自己发':canPrepare?'，好麦自己排进发布单':''}</div>
      <div className="qi-total"><b>{accounts.length-ready}</b><span>个号在养</span></div>
      {editing?<form className="qi-gate" onSubmit={e=>void save(e)}>够 <input autoFocus aria-label="带货粉丝门槛" type="number" min={1} max={1000000000} required value={gate||''}
        onChange={e=>setGate(Number(e.target.value))} onKeyDown={e=>{if(e.key==='Escape')setEditing(false);}}/> 粉就能带货 · <button type="submit">好</button></form>:
        <div className="qi-gate">够 {fmt(group.gate)} 粉就能带货{canEditGroup&&<> · <button type="button" onClick={()=>{setGate(group.gate);setEditing(true);}}>改</button></>}</div>}
    </div>
    <div className="qi-kpis"><div><b>{fmt(group.sourceCount)}</b><small>片库</small></div>
      <div><b>{signed(accounts.reduce((n,a)=>n+(a.growth??0),0))}</b><small>这周涨粉</small></div>
      {canAutoPublish&&<div><b>{group.autoPublishCount}</b><small>个号自动发</small></div>}
      <div><b>{ready}</b><small>能带货了</small></div></div>
  </section>;
});
function Settings({container,selection,onClose,save,canAutoPublish}:{container:HTMLElement;selection:SettingsSelection;
  onClose:()=>void;save:(body:object)=>Promise<boolean>;canAutoPublish:boolean}){
  const {group,talent:t,trigger}=selection,close=useRef<HTMLButtonElement>(null);
  const [selected,setSelected]=useState(()=>new Set(t.accounts.filter(a=>a.enabled).map(a=>a.id)));
  const [automatic,setAutomatic]=useState(()=>new Set(t.accounts.filter(a=>a.autoPublish).map(a=>a.id)));
  const options=[...t.accounts].sort((a,b)=>Number(b.enabled)-Number(a.enabled)||
    Number(b.graduated)-Number(a.graduated)||(b.growth??0)-(a.growth??0));
  const [busy,setBusy]=useState(false);
  async function submit(e:FormEvent){
    e.preventDefault();if(busy)return;setBusy(true);
    if(await save({groupId:group.id,talentId:t.id,selected:[...selected],
      ...(canAutoPublish?{autoPublish:[...automatic].filter(id=>selected.has(id))}:{})}))onClose();
    else setBusy(false);
  }
  return <RightDrawer open container={container} trigger={trigger} initialFocus={close} onClose={onClose}
    overlayClass="qi-overlay" contentClass="qi-drawer">
    <header className="qi-drawer-head"><Portrait talent={t}/><Dialog.Title>{t.name} · 起号设置</Dialog.Title>
      <Dialog.Close ref={close} aria-label="关闭设置">×</Dialog.Close></header>
    <form onSubmit={e=>void submit(e)} className="qi-settings-form">
      <div className="qi-drawer-body">
        <Dialog.Description className="qi-muted">起号小号 · 好麦先勾好了没挂过车、不到 {fmt(group.gate)} 粉的</Dialog.Description>
        <div className="qi-option-heading"><b>起号</b>{canAutoPublish&&<b>自动发</b>}</div>
        {options.map(a=><div key={a.id} className="qi-account-option">
          <input type="checkbox" id={'qi-account-'+a.id} checked={selected.has(a.id)}
            onChange={e=>{const next=new Set(selected);if(e.target.checked)next.add(a.id);else next.delete(a.id);setSelected(next);}}/>
          <label htmlFor={'qi-account-'+a.id}><b>{a.name}</b></label>
          <small>{a.cart?'在带货':a.graduated?'过 '+fmt(group.gate)+' 了':'没挂过车'}</small><span>{fmt(a.fans)}</span>
          {canAutoPublish&&<label className="qi-auto-label"><input type="checkbox" aria-label={a.name+' 自动发'}
            checked={!a.graduated&&!a.cart&&selected.has(a.id)&&automatic.has(a.id)} disabled={!selected.has(a.id)||a.graduated||a.cart}
            onChange={e=>{const next=new Set(automatic);if(e.target.checked)next.add(a.id);else next.delete(a.id);setAutomatic(next);}}/><i/></label>}
        </div>)}
        {canAutoPublish&&<p className="qi-muted qi-auto-note">勾了“自动发”的号，到点自己发，不用点“开始发布”。第一周先勾 2～3 个号试试。</p>}
      </div>
      <footer className="qi-drawer-foot"><button type="submit" disabled={busy}>好了</button></footer>
    </form>
  </RightDrawer>;
}

function shareRows<T extends {id:string}>(previous:T[],next:T[],share:(old:T,row:T)=>T){
  const indexed=new Map(previous.map(row=>[row.id,row]));
  const rows=next.map(row=>{const old=indexed.get(row.id);return old?share(old,row):row;});
  return rows.length===previous.length&&rows.every((row,i)=>row===previous[i])?previous:rows;
}
function sharePage(previous:QihaoPageData|undefined,next:QihaoPageData){
  if(!previous)return next;
  const same=<T,>(old:T,row:T)=>JSON.stringify(old)===JSON.stringify(row)?old:row;
  return {...next,groups:shareRows(previous.groups,next.groups,(old,group)=>{
    const talents=shareRows(old.talents,group.talents,(before,talent)=>{
      const {sources,accounts,...details}=talent;
      const {sources:oldSources,accounts:oldAccounts,...oldDetails}=before;
      const sharedSources=shareRows(oldSources,sources,same),sharedAccounts=shareRows(oldAccounts,accounts,same);
      return sharedSources===oldSources&&sharedAccounts===oldAccounts&&same(oldDetails,details)===oldDetails?before:
        {...details,sources:sharedSources,accounts:sharedAccounts};
    });
    return talents===old.talents&&old.gate===group.gate&&old.repeatDays===group.repeatDays&&old.cooldownDays===group.cooldownDays&&
      old.sourceCount===group.sourceCount&&old.autoPublishCount===group.autoPublishCount?old:{...group,talents};
  })};
}

export function QihaoPage({user,theme}:{user:CurrentUser;theme:string}){
  const [data,setData]=useState<QihaoPageData>(),[error,setError]=useState(''),[selection,setSelection]=useState<SettingsSelection>();
  const root=useRef<HTMLDivElement>(null),page=useRef<HTMLElement>(null),writing=useRef(false);
  const ready=!!data;
  const host=bridge(),qihao=qihaoPreparationBridge(host),canPrepare=!!qihao;
  const add=typeof qihao?.addSources==='function'?qihao.addSources:undefined;
  const progress=useMemo(qihaoProgressStore,[user.id]);
  const revision=useRef(0),reading=useRef(false);
  const refresh=useCallback(async()=>{
    if(writing.current||reading.current)return;
    const started=revision.current;
    reading.current=true;
    try{
      const updated=await api<QihaoPageData>('/qihao');
      if(started===revision.current&&!writing.current)setData(old=>sharePage(old,updated));
    }catch(e){setError((e as Error).message);}
    finally{reading.current=false;}
  },[]);
  useEffect(()=>host?.onEvent?.((event:QihaoSourceProgress)=>{
    if(event.type==='qihao_source_progress')progress.set(event.sourceId,event.percent);
  }),[host,progress]);
  useEffect(()=>{
    if(data)progress.clearFinished(new Set(data.groups.flatMap(g=>g.talents.flatMap(t=>t.sources.filter(s=>s.status==='downloading').map(s=>s.id)))));
  },[data,progress]);
  const downloading=data?.groups.some(g=>g.talents.some(t=>t.sources.some(s=>s.status==='downloading')));
  useEffect(()=>{
    if(!ready)return;
    const timer=setInterval(()=>{if(!document.hidden)void refresh();},downloading?3000:30000);
    return ()=>clearInterval(timer);
  },[ready,downloading,user.id]);
  const [slotClock,setSlotClock]=useState(0);
  useEffect(()=>{
    if(!data)return;
    const started=performance.now();
    const deadlines=data.groups.flatMap(g=>g.talents.flatMap(t=>t.accounts.flatMap(a=>a.slots
      .filter(slot=>slot&&!slot.published&&slot.scheduledAt>data.now).map(slot=>slot!.scheduledAt)))).sort((a,b)=>a-b);
    let timer:ReturnType<typeof setTimeout>;
    function tick(){
      const at=data!.now+Math.floor(performance.now()-started);
      setSlotClock(at);
      const next=deadlines.find(time=>time>at);
      if(next!==undefined)timer=setTimeout(tick,next-at);
    }
    tick();
    return ()=>clearTimeout(timer);
  },[data]);
  useEffect(()=>{
    let active=true;
    void api<QihaoPageData>('/qihao').then(d=>{if(active)setData(d);},e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[user.id]);
  useEffect(()=>{
    if(!data||!page.current)return;
    let last=Infinity,fly=false;
    try{
      const key='qihao-open:'+user.id,stored=localStorage.getItem(key);
      const dayKey='qihao-deal:'+user.id,hasSlots=data.groups.some(g=>g.talents.some(t=>t.accounts.some(a=>a.enabled&&a.slots.some(Boolean))));
      if(stored&&Number.isFinite(Number(stored)))last=Number(stored);
      localStorage.setItem(key,String(data.now));
      if(hasSlots&&localStorage.getItem(dayKey)!==String(data.day)){
        localStorage.setItem(dayKey,String(data.day));fly=true;
      }
    }catch{last=Infinity;fly=false;}
    return animateQihao(page.current,last,fly);
  },[ready,user.id]);
  const mutate=useCallback(async(route:string,body:object,method='POST')=>{
    if(writing.current)return false;
    writing.current=true;revision.current++;setError('');
    try{const next=await api<QihaoPageData>('/qihao/'+route,{method,body});setData(old=>sharePage(old,next));return true;}
    catch(e){setError((e as Error).message);return false;}
    finally{writing.current=false;}
  },[]);
  // 小组长 only manages their own team's accounts; the group's fan gate belongs to 组长 and 管理员.
  const canEditGroup=user.role==='admin'||user.role==='leader';
  const companyHeader=useCompanyHeader();
  const nav=memberNav('qihao',r=>goPage('/workspace'+(r==='workbench'?'':'/'+r)),true,true);
  return <div className={'hb qihao-page'+(theme==='dark'?' theme-dark':'')} ref={root} aria-busy={!data&&!error}>
    {!companyHeader&&<header className="top qi-top"><div className="logo"><svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="1" y="7" width="4" height="7" rx="2" fill="currentColor"/><rect x="8" y="2" width="4" height="16" rx="2" fill="currentColor"/><rect x="15" y="5" width="4" height="12" rx="2" fill="#e5a12b"/>
    </svg><div><b>好麦</b><small>{user.role==='admin'?'管理员':user.groupName+(user.role==='leader'?' · 组长':' · 小组长')}</small></div></div>
      <TopNav items={nav}/>
    </header>}
    <main className="qi-wrap" ref={page}>
      {companyHeader&&<CompanyPageHead title="起号流量监控" section="剪辑与投流" description={
        '每天早晚各一条，够粉就能带货'+(add?' · 勾了自动发的号到点自己发':canPrepare?' · 好麦自己排进发布单':'')}
        metric={data&&<><b>{data.groups.reduce((sum,g)=>sum+g.talents.reduce((n,t)=>n+t.accounts.filter(a=>a.enabled&&!a.graduated).length,0),0)}</b> 个号在养</>}/>}
      {error&&<p role="alert">{error}</p>}
      {/* 浏览器里本来就没有好麦程序，不是版本旧：分开说 */}
      {!canPrepare&&<p className="qi-muted" role="status">{host?'好麦升级到新版后才能自动备片和发起号片。':'在好麦里打开才能自动备片和发起号片。'}</p>}
      {companyHeader&&data?<CompanyQihao data={data} now={Math.max(data.now,slotClock)} mutate={mutate}
        add={add} refresh={refresh} progress={progress} open={setSelection} canEditGroup={canEditGroup}/>:
      data?.groups.map(g=><div key={g.id}><Hero group={g} mutate={mutate} canPrepare={canPrepare} canAutoPublish={!!add} canEditGroup={canEditGroup}/>
        {g.talents.map((t,i)=><TalentBlock key={t.id} groupId={g.id} gate={g.gate} repeatDays={g.repeatDays} cooldownDays={g.cooldownDays}
          talent={t} day={data.day} now={Math.max(data.now,slotClock)} mutate={mutate} add={add} refresh={refresh}
          progress={progress} open={setSelection} eager={i===0}/>)}</div>)}
    </main>
    {selection&&root.current&&<Settings container={root.current} selection={selection} onClose={()=>setSelection(undefined)} canAutoPublish={!!add}
      save={body=>mutate('talent',body,'PATCH')}/>}
  </div>;
}
