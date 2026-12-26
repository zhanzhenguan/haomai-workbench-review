import {createContext,memo,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import type {AdFilm,AdHour,AdMetrics,AdPeriod} from '../../../shared/ad';
import {exportKey} from '../../../shared/ad';
import type {adOverview,adFilmDetail} from '../../../server/modules/ads/ad-data';
import type {VideoData} from '../../../server/modules/video/video-data';
import {api} from '../../utils/api';
import {DataCover} from '../data/DataMotion';
import {adTime,adDayFormat as dayFormat,adFreshnessTime,adTentative,isAdStale} from '../../utils/ad-freshness';
import '../../styles/data/ad-ledger.css';

type Overview=ReturnType<typeof adOverview>;
type Detail=ReturnType<typeof adFilmDetail>;
type Film=VideoData['films'][number];
const moneyInteger=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
const moneyDecimal=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
export const adMoney=(n:number)=>'¥'+(n===0?'0':(Math.abs(n)>=100?moneyInteger:moneyDecimal).format(n));
export {adTime} from '../../utils/ad-freshness';
const roi=(n:AdMetrics)=>n.roi===null?'—':n.roi.toFixed(2);
const verdict=(n:AdMetrics,line:number)=>n.roi===null?'mut':n.roi>=line?'ok':'warn';
const accountWarning=(a:{online:number;expiresAt:number|null})=>!a.online||a.expiresAt!==null&&a.expiresAt-Date.now()<6*3600000;
const periodLabel=(p:AdPeriod)=>p==='day'?'昨天':p==='week'?'近 7 天':'本月';
type Ledger={data?:Overview;user:CurrentUser;period:AdPeriod;group:string;groups:{id:string;name:string}[];changeGroup:(id:string)=>void;saveLine:(n:number)=>Promise<void>;error:string;stale:boolean;at:number};
const LedgerContext=createContext<Ledger|null>(null);
export const useAdLedger=()=>useContext(LedgerContext);
// Without an overview, company video data identifies a real ad by its export key.
export function useAdConnected(externalId:string){
  const ledger=useAdLedger();
  if(ledger&&!ledger.data&&ledger.user.role!=='member')return !!exportKey(externalId);
  return ledger?.data?.source.length!==0;
}
export function AdLedgerProvider({children,user,period,groupId,groups,enabled}:{children:ReactNode;user:CurrentUser;period:AdPeriod;groupId:string|null;groups:{id:string;name:string}[];enabled:boolean}){
  const [snapshot,setSnapshot]=useState<{key:string;actor:string;period:AdPeriod;data:Overview}>(),[group,setGroup]=useState(groupId||''),[error,setError]=useState(''),[at,setAt]=useState(Date.now);
  useEffect(()=>setGroup(groupId||''),[groupId]);
  const key=period+':'+group,data=snapshot?.actor===user.id?snapshot.data:undefined;
  useEffect(()=>{
    if(!enabled||user.role!=='admin'&&user.role!=='leader')return;let live=true,busy=false;
    const load=async()=>{if(document.hidden||busy)return;busy=true;try{const value=await api<Overview>('/ad/overview?period='+period+(group?'&groupId='+encodeURIComponent(group):''));if(live){setSnapshot(old=>old?.key===key&&old.data===value?old:{key,actor:user.id,period,data:value});setAt(Date.now());setError('');}}catch(e){if(live){setAt(Date.now());setError((e as Error).message);}}finally{busy=false;}};
    void load();const timer=setInterval(()=>void load(),60_000);document.addEventListener('visibilitychange',load);
    return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',load);};
  },[enabled,user.id,user.role,period,group,key]);
  const saveLine=async(breakEvenRoi:number)=>{const value=await api<{breakEvenRoi:number}>('/admin/ad/settings',{method:'PUT',body:{breakEvenRoi}});setSnapshot(old=>old?{...old,data:{...old.data,breakEvenRoi:value.breakEvenRoi}}:old);};
  const stale=!!data&&isAdStale(data.freshness,at);
  return <LedgerContext.Provider value={{data,user,period:data?snapshot!.period:period,group,groups,changeGroup:setGroup,saveLine,error,stale,at}}>{children}</LedgerContext.Provider>;
}
function BreakEven(){
  const context=useContext(LedgerContext)!,value=context.data!.breakEvenRoi;
  const [editing,setEditing]=useState(false),[draft,setDraft]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);const saving=useRef(false);
  const save=async()=>{if(saving.current)return;const n=Number(draft);if(!Number.isFinite(n)||n<.5||n>10||Math.abs(n*100-Math.round(n*100))>1e-8){setError('填 0.5–10，最多两位小数');return;}saving.current=true;setBusy(true);try{await context.saveLine(n);setEditing(false);setError('');}catch(e){setError((e as Error).message);}finally{saving.current=false;setBusy(false);}};
  return <div className="ad-break-even">{editing?<label>回本线 <input autoFocus type="number" step="0.01" min="0.5" max="10" aria-label="回本线" value={draft} disabled={busy} onChange={e=>setDraft(e.target.value)} onBlur={()=>void save()} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void save();}if(e.key==='Escape')setEditing(false);}}/></label>:context.user.role==='admin'?<button type="button" onClick={()=>{setDraft(String(value));setEditing(true);}}>回本线 {value.toFixed(value%1?2:1)}</button>:<span>回本线 {value.toFixed(value%1?2:1)}</span>}{error&&<span role="alert">{error}</span>}</div>;
}
export function AdHourRows({hours,compact=false,stale=false,lastRead}:{hours:AdHour[];compact?:boolean;stale?:boolean;lastRead?:string}){
  const read=hours.filter(h=>h.read),shown=compact?read.slice(-3):read,root=useRef<HTMLDivElement>(null),previous=useRef<string>();
  const signature=shown.map(h=>h.hour+':'+h.readAt).join('|');
  useLayoutEffect(()=>{const host=root.current;if(host&&previous.current&&previous.current!==signature&&!stale&&!matchMedia('(prefers-reduced-motion:reduce)').matches){const shift=host.animate([{transform:'translateY(28px)'},{transform:'translateY(0)'}],{duration:500,easing:'cubic-bezier(.16,1,.3,1)'});const last=host.lastElementChild;const fade=last?.animate([{opacity:0,transform:'translateX(-10px)'},{opacity:1,transform:'translateX(0)'}],{duration:500});previous.current=signature;return()=>{shift.cancel();fade?.cancel();};}previous.current=signature;},[signature,stale]);
  return <div className={compact?'ad-hour-window':'ad-hour-list'}><div className="ad-hour-lines" ref={root}>{shown.length?shown.map((h,i)=><div key={h.hour} className={'ad-hour'+(!stale&&i===shown.length-1?' live':'')} data-hour={h.hour} data-cumulative={h.includesEarlier||undefined}>
    <time title={h.includesEarlier?'包含 0 点到第一次读数之间的数':undefined}>{h.includesEarlier?'到 ':''}{String(h.hour).padStart(2,'0')}:00</time><span>花 {adMoney(h.includesEarlier?h.cumulative.cost:h.cost)}</span><span>卖 {adMoney(h.includesEarlier?h.cumulative.amount:h.amount)}</span>
  </div>):<div className="ad-empty-hours">今天还没读到{lastRead&&' · 最后读到 '+lastRead}</div>}</div></div>;
}
export const AdReceipt=memo(function AdReceipt({companyControls}:{companyControls?:ReactNode}){
  const c=useContext(LedgerContext);if(!c)return null;const {data,user,period,group,groups,changeGroup,stale,at}=c;
  if(!data?.source.length)return null;
  const n=data.totals.period,kind=verdict(n,data.breakEvenRoi),readAt=data.totals.today.readAt,filmCount=data.films.filter(f=>f.ad.cost>0).length;
  const {lastSuccessAt,needLogin}=data.freshness,lastRead=lastSuccessAt?adFreshnessTime(lastSuccessAt,at):undefined;
  const freshnessText=needLogin?'海豚要重新登录'+(lastRead?' · 截至 '+lastRead+' · 暂计':''):!lastRead?'海豚 2 小时没读到':stale?'海豚 '+lastRead+' 以后没读到 · 暂计':'海豚 '+lastRead+' 读到';
  const todayFreshness=data.todayFreshness??data.freshness,todayStale=isAdStale(todayFreshness,at),todayThrough=todayFreshness.lastSuccessAt;
  return <section className={'ad-skin ad-receipt'+(companyControls?' panel':'')+(stale?' stale':'')} aria-label="投流小票">
    {companyControls&&<div className="panel-head"><h2>投流小票</h2>{companyControls}</div>}
    <div className="ad-receipt-head">{!companyControls&&<b>投流</b>}{user.role==='admin'&&<div className="ad-scope" aria-label="投流范围"><button type="button" aria-pressed={!group} onClick={()=>changeGroup('')}>全公司</button><select className={group?'selected':''} aria-label="投流小组" value={group} onChange={e=>changeGroup(e.target.value)}><option value="">各组</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></div>}<span className={'ad-fresh'+(stale?' bad':'')}>{freshnessText}</span></div>
    <div className="ad-day">{periodLabel(period)}{period==='day'?' '+dayFormat.format(Date.now()-86400000).replace('/','-'):''}</div>
    {companyControls?<div className="g4-receipt-metrics kpi-grid">
      <div className="ad-receipt-row kpi-card"><span>花出去</span><b>{adMoney(n.cost)}</b></div>
      <div className="ad-receipt-row kpi-card accent"><span>卖回来</span><b>{adMoney(n.amount)}</b></div>
    </div>:<><div className="ad-receipt-row"><span>花出去</span><b>{adMoney(n.cost)}</b></div><div className="ad-receipt-row"><span>卖回来</span><b>{adMoney(n.amount)}</b></div><div className="ad-cut"/></>}
    <div className="ad-big"><span>每花 1 块卖回</span><b>{roi(n)}</b><em key={kind+':'+data.breakEvenRoi+':'+n.roi} className={'ad-stamp '+kind}>{kind==='mut'?'还没花':kind==='ok'?'回本了':'没回本'}</em><BreakEven/></div>
    <div className="ad-receipt-note">{n.orders} 单 · {filmCount} 条片子在花钱{stale&&lastRead?' · 暂计':''}</div>
    <div className="ad-receipt-today"><div className="ad-today-label">今天</div><AdHourRows hours={data.hourly} compact stale={todayStale} lastRead={todayThrough?adFreshnessTime(todayThrough,at):undefined}/><div className="ad-sum">{todayStale?'数停在 ':'到 '}{adTime(todayThrough??readAt)} · 花 {adMoney(data.totals.today.cost)} · 卖回 {adMoney(data.totals.today.amount)} · <b>{roi(data.totals.today)}</b>{todayStale&&todayThrough?' · 暂计':''}</div></div>
  </section>;
});
export const AdFilms=memo(function AdFilms({onOpen,company=false}:{onOpen:(f:AdFilm)=>void;company?:boolean}){
  const c=useContext(LedgerContext),[mode,setMode]=useState<'period'|'today'>('period'),[all,setAll]=useState(false),[accounts,setAccounts]=useState(false),accountBox=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(!accounts)return;const close=(e:PointerEvent)=>{if(!accountBox.current?.contains(e.target as Node))setAccounts(false);};const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setAccounts(false);};document.addEventListener('pointerdown',close);document.addEventListener('keydown',key);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',key);};},[accounts]);
  useEffect(()=>setAll(false),[mode,c?.group,c?.period]);
  if(!c?.data?.source.length)return null;const {data,user,period}=c,line=data.breakEvenRoi,list=mode==='today'?data.todayFilms:data.films,visible=all?list:list.slice(0,10),at=adTime(data.totals.today.readAt),down=data.accounts?.filter(accountWarning)||[];
  const ticket=(f:AdFilm,i:number,pending=false)=>{const n=mode==='today'?(f.adToday||{cost:0,amount:0,orders:0,roi:null}):f.ad,zero=n.amount===0,tentative=adTentative(mode==='today'?f.todayCoverage:f.coverage,c.at);
    const className='ad-ticket'+(pending?' pending':'')+(zero?' zero':'')+(!f.matched?' unmatched':'');
    if(company)return <tr key={f.exportKey} className={className}>
      <td><div className="ad-ticket-cover">{f.matched?
        <DataCover source={f.coverUrl} title={f.product||f.title} kind="hit" open={()=>onOpen(f)} openKey={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onOpen(f);}}}/>:null}
        <div>{f.matched?<button type="button" className="g4-text-button" onClick={()=>onOpen(f)}>{f.product||f.title}</button>:<b>{f.product||f.title}</b>}
          {f.matched&&!pending&&<small className="ad-natural">昨天播放 {yesterdayPlays(f)}</small>}
          {!f.matched&&<small className="ad-unmatched-tag">没对上</small>}
        </div></div></td>
      <td>{f.account}<small>{dayFormat.format(f.publishedAt).replace('/','-')}</small></td>
      <td className="ad-ticket-amount"><b>{pending?'还没花':zero?'没卖出':adMoney(n.amount)}</b></td>
      <td className="ad-ticket-tail" onClick={f.matched?()=>onOpen(f):undefined}>
        <span className="ad-ticket-cost">{pending?f.planNum+' 个计划 · 预算 '+adMoney(f.quota):'花 '+adMoney(n.cost)+' · '+n.orders+' 单'}</span>
        {!pending&&tentative&&<small>{tentative}</small>}
      </td>
      <td>{pending?'—':<span className={'ad-roi '+verdict(n,line)}>{roi(n)}</span>}</td>
    </tr>;
    return <article key={f.exportKey} className={className}>
      <div className="ad-ticket-cover">{f.matched?<DataCover source={f.coverUrl} title={f.product||f.title} kind="hit" open={()=>onOpen(f)} openKey={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onOpen(f);}}}/>:<div className="ad-unmatched-cover"><b>{f.product}</b><small>没对上</small></div>}{!pending&&<span className="ad-ticket-rank">{i+1}</span>}<div className="ad-ticket-name"><b>{f.product}</b><small>{f.account} · {dayFormat.format(f.publishedAt).replace('/','-')}</small></div></div>
      <div className="ad-ticket-tail" onClick={f.matched?()=>onOpen(f):undefined}><div className="ad-ticket-amount"><b>{pending?'还没花':zero?'没卖出':adMoney(n.amount)}</b>{!pending&&!zero&&<span>卖回</span>}</div><div className="ad-ticket-cost">{pending?f.planNum+' 个计划 · 预算 '+adMoney(f.quota):'花 '+adMoney(n.cost)+(n.orders?' · '+n.orders+' 单':'')+(tentative?' · '+tentative:'')}</div><div className="ad-ticket-foot">{pending?<span>{f.account}</span>:<>{!zero&&<span className={'ad-roi '+verdict(n,line)}>{roi(n)}</span>}{f.matched&&<span className={'ad-natural'+((f.yesterdayPlays||0)>0?' up':'')}>昨天播放 {yesterdayPlays(f)}</span>}{!f.matched&&<span className="ad-unmatched-tag">没对上</span>}</>}</div></div>
    </article>;
  };
  const filmRows=(films:AdFilm[],pending=false)=>company?<div className="table-wrap"><table className="data-table" aria-label={pending?'今天新片':'投流片子'}>
    <thead><tr>{['片子','账号 · 日期','卖回',pending?'计划 · 预算':'花 · 单','ROI'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{films.map((f,i)=>ticket(f,i,pending))}</tbody>
  </table></div>:<div className="ad-tickets">{films.map((f,i)=>ticket(f,i,pending))}</div>;
  return <section className={'ad-skin ad-films'+(company?' panel':'')} aria-label="投流的片子"><div className={'ad-films-head'+(company?' panel-head':'')}><h2>投流的片子</h2><span>{list.filter(f=>(mode==='today'?f.adToday?.cost:f.ad.cost)||0).length} 条在花钱 · 按卖回排{list.some(f=>!f.matched)?' · 已对上的片子排在前面':''}</span><div className="ad-mode" aria-label="投流片子周期"><button type="button" aria-pressed={mode==='period'} onClick={()=>setMode('period')}>{periodLabel(period)}</button><button type="button" aria-pressed={mode==='today'} onClick={()=>setMode('today')}>今天到 {at}</button></div>
    {user.role==='admin'&&<div className="ad-accounts" ref={accountBox}><button type="button" aria-expanded={accounts} onClick={()=>setAccounts(v=>!v)}>投放号 {data.accounts?.length||0} 个{down.length>0&&<> · <b>{down.map(a=>a.nickname+(!a.online?' 掉线':' 快到期')).join('、')}</b></>}</button>{accounts&&<div className="ad-account-pop" aria-label="投放号列表">{data.accounts?.map(a=><div key={a.source+a.finderUsername} className={'ad-account-row'+(accountWarning(a)?' warn':'')}><span>{a.nickname}</span><b>{adMoney(a.cash)}</b><small>{a.online?'在线':'掉线'} · {a.hoursRemaining===null?'到期未知':'还剩 '+a.hoursRemaining+' 小时'}</small></div>)}</div>}</div>}</div>
    {filmRows(visible)}{!list.length&&<p className="ad-empty">这段时间还没有花费或成交</p>}{list.length>10&&<button type="button" className="ad-show-all" onClick={()=>setAll(v=>!v)}>{all?'收起':'看全部 '+list.length+' 条'}</button>}
    {data.pendingFilms.length>0&&<><div className="ad-subheading">今天新片 <span>建了计划，还没花钱 · {data.pendingFilms.length} 条</span></div>{filmRows(data.pendingFilms,true)}</>}
  </section>;
});

const yesterdayPlays=(f:{yesterdayPlays?:number|null;yesterdayPlaysEstimated?:boolean})=>
  f.yesterdayPlays==null?'—':(f.yesterdayPlaysEstimated?'约 ':'')+(f.yesterdayPlays>=0?'+':'')+f.yesterdayPlays.toLocaleString('en-US');
export function adAsFilm(f:AdFilm):Film{
  return {id:f.filmId!,accountId:f.accountId!,externalId:f.externalId,videoId:f.videoId||null,ownerId:f.ownerId||'',person:f.person||'',groupId:f.groupId||null,groupName:f.groupName||null,account:f.account,title:f.title||f.product,description:f.description||f.title||f.product,product:f.product,coverUrl:f.coverUrl||null,publishedAt:f.publishedAt,capturedAt:f.adToday?.readAt||Date.now(),duration:f.duration??null,yesterdayPlays:f.yesterdayPlays??null,yesterdayPlaysEstimated:!!f.yesterdayPlaysEstimated,plays:f.plays||0,shares:f.shares||0,likes:f.likes||0,comments:0,extra:{},label:null,tag:'',why:'',reason:null,history:[],canRewrite:false,noCopyMessage:'',ad:f.ad,...(f.adToday?{adToday:f.adToday}:{})};
}
export function AdWatchNumbers({film}:{film:Film}){
  const [detail,setDetail]=useState<Detail>(),[error,setError]=useState(''),context=useContext(LedgerContext),key=exportKey(film.externalId);
  // A new receipt may correct yesterday without changing today's read time.
  useEffect(()=>{let live=true;if(!key)return;void api<Detail>('/ad/film?key='+encodeURIComponent(key)).then(d=>{if(live)setDetail(d);}).catch(e=>{if(live)setError((e as Error).message);});return()=>{live=false;};},[key,film,context?.data]);
  const yesterday=new Date(Date.now()-86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
  // A card's ad metric can cover a week/month. Never label that amount yesterday.
  const day=detail?.daily.find(d=>d.day===yesterday);
  const n=day?(day.read?day:undefined):(context?.period==='day'?film.ad:undefined);
  const tentative=adTentative(day?.coverage,Date.now());
  const line=context?.data?.breakEvenRoi??detail?.breakEvenRoi??1,kind=n?verdict(n,line):'mut';
  const latest=detail?.hourly.filter(h=>h.read).at(-1),current=latest?{...latest.cumulative,readAt:latest.readAt}:film.adToday;
  return <div className="ad-watch-numbers">
    <div className="ad-watch-pair">
      <div><span>昨天涨的播放</span><b>{yesterdayPlays(film)}</b><small className="ad-natural-totals"><span>总播放 {film.plays.toLocaleString('en-US')}</span>{' '}<span>· 赞 {film.likes}</span>{' '}<span>· 转 {film.shares}</span></small></div>
      <div><span>投流 · 昨天卖回</span><b>{n?n.amount?adMoney(n.amount):'没卖出':'—'}</b><small>{n?'花 '+adMoney(n.cost)+(n.orders?' · '+n.orders+' 单':'')+(tentative?' · '+tentative:''):detail?'昨天没读到':'正在拿昨天的数'}</small>{n&&<em className={'ad-watch-verdict '+kind}>{roi(n)} · {kind==='ok'?'回本了':kind==='warn'?'没回本':'还没花'}</em>}</div>
    </div>
    <div className="ad-watch-hour-title">今天 · 每小时一行</div>
    {detail?<><AdHourRows hours={detail.hourly}/><div className="ad-watch-sum">到 {adTime(current?.readAt)} · 花 {adMoney(current?.cost||0)} · 卖回 {adMoney(current?.amount||0)} · {current?roi(current):'—'}</div></>:<p role="status">{error||'正在拿每小时的数'}</p>}
  </div>;
}
