import {lazy,Suspense,useEffect,useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {manageMoney,managePlays,manageTotals,type ManageData,type ManageGroup,type ManagePeriod,type ManageTalent,type ManageTotals,type OverviewSecondary} from '../../../shared/core/manage';
import {beijingDay} from '../../../server/utils/video-data-time';
import {adTime} from '../../utils/ad-freshness';
import {CoverImage} from '../../components/CoverImage';
import {adUnavailable,metrics,overviewData,overviewMoney,overviewPeriod,periods,values,type Metric} from '../../utils/overview-data';
import boardStyles from '../../styles/data/overview.css?inline';
import {webStyleNonce} from '../../utils/web-style-nonce';
import {useCompanySnapshots} from '../../hooks/company-header-context';
import {accountAlerts,amount,OverviewGroupPicker,OverviewGroupTable,OverviewReadRetry,OverviewReadTags,roi,useOverviewBoard,useOverviewSnapshots} from './OverviewGroupsPanel';

const Chart=lazy(()=>import('./OverviewChart'));
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});

function Segments<T extends string>({label,options,value,choose,disabled=false}:{label:string;options:readonly (readonly [T,string])[];value:T;choose:(value:T)=>void;disabled?:boolean}){
 return <span className="seg ov-segments" role="group" aria-label={label}>{options.map(([id,label])=><button key={id} type="button" aria-pressed={id===value} disabled={disabled} onClick={()=>choose(id)}>{label}</button>)}</span>;
}
function MovingMetric({value,className,metric,children}:{value:number|null;className:string;metric?:Metric;children:ReactNode}){
 const ref=useRef<HTMLSpanElement>(null);
 const previous=useRef(value);
 useLayoutEffect(()=>{
  const changed=previous.current!==value;
  previous.current=value;
  if(changed&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
   const animation=ref.current?.animate([{transform:'translateY(.35em)',opacity:.5},{transform:'translateY(0)',opacity:1}],{duration:260,easing:'cubic-bezier(.18,.75,.2,1)'});
   return()=>animation?.cancel();
  }
 },[value]);
 return <span ref={ref} className={className+' ov-number-moving'} data-ov-metric={metric}>{children}</span>;
}
export function MetricValue({metric,value,compact=false,animate=false,explain=true}:{metric:Metric;value:number|null;compact?:boolean;animate?:boolean;explain?:boolean}){
 const kind=metrics[metric][2];
 const money=kind==='money'&&value!==null&&!compact&&value!==0?overviewMoney(value):'';
 const body=value===null?'—':kind==='money'?money?<>{money.slice(0,-3)}<small>{money.slice(-3)}</small></>:manageMoney(value):kind==='ratio'?value===0?'0':value.toFixed(2):value.toLocaleString('en-US');
 const className='ov-number'+(value===null?' ov-muted ov-no-value':value===0?' ov-muted':''),explainedMetric=explain?metric:undefined;
 return animate?<MovingMetric value={value} className={className} metric={explainedMetric}>{body}</MovingMetric>:<span className={className} data-ov-metric={explainedMetric}>{body}</span>;
}
function MetricTooltip({board,noDeal}:{board:React.RefObject<HTMLElement>;noDeal:boolean}){
 const [anchor,setAnchor]=useState<HTMLElement|null>(null);
 const tip=useRef<HTMLDivElement>(null),id=useId();
 useEffect(()=>{
  const root=board.current;
  if(!root)return;
  const find=(target:EventTarget|null)=>target instanceof Element?target.closest<HTMLElement>('[data-ov-metric]'):null;
  const show=(event:Event)=>setAnchor(find(event.target));
  const leave=(event:PointerEvent|FocusEvent)=>{
   if(find(event.target)!==find(event.relatedTarget))setAnchor(null);
  };
  const hide=()=>setAnchor(null);
  const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')hide();};
  root.addEventListener('pointerover',show);
  root.addEventListener('pointerout',leave);
  root.addEventListener('focusin',show);
  root.addEventListener('focusout',leave);
  document.addEventListener('keydown',escape);
  document.addEventListener('scroll',hide,true);
  return()=>{
   root.removeEventListener('pointerover',show);
   root.removeEventListener('pointerout',leave);
   root.removeEventListener('focusin',show);
   root.removeEventListener('focusout',leave);
   document.removeEventListener('keydown',escape);
   document.removeEventListener('scroll',hide,true);
  };
 },[board]);
 useLayoutEffect(()=>{
  if(!anchor||!tip.current||!board.current)return;
  const {left,top,bottom}=anchor.getBoundingClientRect(),bounds=board.current.getBoundingClientRect();
  const {offsetWidth,offsetHeight}=tip.current;
  tip.current.style.left=Math.max(8,Math.min(left-bounds.left,bounds.width-offsetWidth-8))+'px';
  tip.current.style.top=(bottom+offsetHeight+6<=innerHeight||top<offsetHeight+6?bottom+6:top-offsetHeight-6)-bounds.top+'px';
  anchor.setAttribute('aria-describedby',id);
  return()=>anchor.removeAttribute('aria-describedby');
 },[anchor,board,id,noDeal]);
 const metric=anchor?.dataset.ovMetric as Metric|undefined;
 if(!metric)return null;
 const [label,definition,,source]=metrics[metric];
 return <div className="ov-metric-tooltip" role="tooltip" id={id} ref={tip}>
  <strong>{label}</strong><span>{metric==='commission'&&noDeal?'— · 还没成交':definition}</span><small>来源 · {source}</small>
 </div>;
}
function Photo({url,name='',square=false}:{url?:string|null;name?:string;square?:boolean}){
 const [failed,setFailed]=useState<string>();
 const className=square?'ov-square':'ov-photo';
 return url&&url!==failed?<CoverImage className={className} src={url} alt="" loading="lazy" decoding="async" onError={()=>setFailed(url)}/>:
  <span className={className+' ov-placeholder'} aria-hidden="true">{square?'':name.slice(-1)}</span>;
}
function Time(){const [time,setTime]=useState(Date.now);useEffect(()=>{const timer=setInterval(()=>setTime(Date.now()),1000);return()=>clearInterval(timer);},[]);return <time className="ov-clock">{clock.format(time)}</time>;}


const refreshMs=5*60_000;
const dayMs=86_400_000;
const rolloverRetryMs=10_000;
const rolloverAttempts=3;
function painted(signal:AbortSignal){
 return new Promise<boolean>(resolve=>{
  let first=0,second=0;
  const stop=()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);resolve(false);};
  signal.addEventListener('abort',stop,{once:true});
  first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
   signal.removeEventListener('abort',stop);
   resolve(!signal.aborted&&!document.hidden);
  });});
 });
}

function useSnapshot(period:ManagePeriod,group:string){
 const key=period+'|'+group;
 const snapshots=useCompanySnapshots();
 const timing=useRef<{offset?:number;day?:number;waiting?:{day:number;misses:number};skipDay?:number}>({});
 const [rollover,setRollover]=useState(false);
 const [first,setFirst]=useState<{period:ManagePeriod;data:ManageData;readAt:number}>();
 const [second,setSecond]=useState<{key:string;today:string;data:OverviewSecondary;readAt:number}>();
 const [failure,setFailure]=useState<{key:string;primary:boolean}>();
 useEffect(()=>{
  let timer=0,due=0,active:AbortController|undefined;
  const time=timing.current;
  const nextMidnight=()=>{
   const {offset,day,waiting,skipDay}=time;
   if(offset===undefined||day===undefined||waiting||skipDay===day)return Infinity;
   return day+dayMs-offset;
  };
  const schedule=()=>{
   clearTimeout(timer);
   if(document.hidden)return;
   const delay=Math.min(nextMidnight()-Date.now(),active?Infinity:due-performance.now());
   if(Number.isFinite(delay))timer=window.setTimeout(wake,Math.max(0,delay));
  };
  const wake=()=>{
   if(!document.hidden){
    const now=Date.now();
    if(now>=nextMidnight()){
     time.waiting={day:beijingDay(now+(time.offset??0)),misses:0};
     setRollover(true);
     setFailure(undefined);
     active?.abort();
     active=undefined;
     due=0;
    }
    if(!active&&performance.now()>=due)void load();
   }
   schedule();
  };
  const load=async()=>{
   const controller=new AbortController(),{signal}=controller;
   active=controller;
   due=performance.now()+refreshMs;
   let primary=true;
   try{
    const data=await overviewData.read(period,signal);
    if(signal.aborted)return;
    const receivedAt=Date.now();
    if(typeof data.observedAt==='number'&&Number.isFinite(data.observedAt))time.offset=data.observedAt-receivedAt;
    const day=Date.parse(data.today+'T00:00:00+08:00'),waiting=time.waiting;
    setFailure(undefined);
    if(waiting&&day<waiting.day){
     if(++waiting.misses<rolloverAttempts){
      due=performance.now()+rolloverRetryMs;
      return;
     }
     // Keep showing the server's day and let the regular poll pick up its next date.
     time.skipDay=day;
    }
    if(time.skipDay!==day)time.skipDay=undefined;
    time.day=Number.isFinite(day)?day:undefined;
    time.waiting=undefined;
    setRollover(false);
    setFirst({period,data,readAt:receivedAt+(time.offset??0)});
    snapshots?.manage(data,receivedAt);
    schedule();
    primary=false;
    if(document.hidden||!await painted(signal)){
     if(!signal.aborted)due=0;
     return;
    }
    const more=await overviewData.secondary(period,group,signal);
    if(!signal.aborted)setSecond({key,today:data.today,data:more,readAt:Date.now()+(time.offset??0)});
   }catch{
    if(!signal.aborted)setFailure({key,primary});
   }finally{
    if(active===controller){active=undefined;schedule();}
   }
  };
  document.addEventListener('visibilitychange',wake);
  schedule();
  return()=>{active?.abort();active=undefined;clearTimeout(timer);document.removeEventListener('visibilitychange',wake);};
 },[period,group,key,snapshots]);
 const failed=failure?.key===key?failure:undefined;
 const shown=first?.period===period&&!rollover?first:undefined;
 const more=second?.key===key&&second.today===shown?.data.today?second:undefined;
 return {data:shown?.data,readAt:shown?.readAt,secondary:more?.data,secondaryReadAt:more?.readAt,rollover,
  error:failed?.primary?'大屏数据读不到，稍后会重试':'',
  secondaryError:failed&&!failed.primary?'排行和曲线读不到，稍后会重试':''};
}


const emptyTotals=manageTotals([]);

function BoardPanel({title,sub,children,className=''}:{title:string;sub?:string;children:ReactNode;className?:string}){
 return <section className={'wall-box ov-panel '+className}><h2>{title}{sub&&<small>{sub}</small>}</h2>{children}</section>;
}

function Board({board,data,dashboardRead,readAt,period,group,isAdmin,secondary,secondaryReadAt,filters,wall,toggleWall,scopeName,error,secondaryError,wallError,rollover}:{
 board:React.RefObject<HTMLElement>; data?:ManageData;dashboardRead:ReturnType<typeof useOverviewBoard>;period:ManagePeriod;group:string;isAdmin:boolean;
 secondary?:OverviewSecondary;filters:ReactNode;readAt?:number;secondaryReadAt?:number;
 wall:boolean;toggleWall:()=>void;scopeName:string;error:string;secondaryError:string;wallError:string;rollover:boolean;
}){
 const snapshots=useOverviewSnapshots();
 const dashboard=dashboardRead.value;
 const groups=data?.groups.filter(g=>!group||g.id===group)??[];
 const talents=new Map<string,{entry:ManageTalent;groupName:string}[]>();
 for(const group of groups)for(const entry of group.talents){
  const entries=talents.get(entry.id);
  if(entries)entries.push({entry,groupName:group.name});
  else talents.set(entry.id,[{entry,groupName:group.name}]);
 }
 const combined=[...talents.values()].map(entries=>{
  const rows=entries.map(row=>row.entry);
  const groupName=entries.map(row=>row.groupName).join(' / ');
  return rows.length===1?{...rows[0],groupName}:{
   ...rows[0],...manageTotals(rows),accounts:rows.flatMap(t=>t.accounts),groupName,
  };
 });
 const accounts=combined.flatMap(t=>t.accounts);
 const total=(group?groups[0]:data?.total)??emptyTotals;
 const at=data?.observedAt??Date.now();
 const adPaused=secondary?.adPaused??!!total.adPaused,adNeedLogin=secondary?.adNeedLogin??!!total.adNeedLogin;
 const unavailable=adUnavailable({adPaused:false,adNeedLogin},period)&&!adPaused;
 const nums=values(total,accounts,unavailable);
 const noDeal=nums.returnFen===0;
 const missing=nums.costFen===null&&nums.returnFen===null;
 const night=!!data&&period==='today'&&(at+8*3600000)%86_400_000<3600000&&(nums.returnFen===null||noDeal);
 if(night&&noDeal)nums.roi=null;
 const bySale=(a:ManageTotals,b:ManageTotals)=>(b.salesFen??-1)-(a.salesFen??-1);
 const ranked=combined.filter(t=>t.salesFen!==null).sort((a,b)=>bySale(a,b)||a.name.localeCompare(b.name,'zh-CN')).slice(0,5);
 const sale=(row:ManageTotals)=>total.salesFen!==null?row.salesFen:unavailable||adUnavailable(row,period)?null:row.returnFen;
 const top=accounts.filter(a=>sale(a)!==null).sort((a,b)=>(sale(b)??-1)-(sale(a)??-1)).slice(0,3);
 const lost=accounts.filter(a=>a.login.state==='lost'&&!a.violation);
 const violations=accounts.filter(a=>a.violation);
 const shownLost=lost.slice(0,5-Number(violations.length>0));
 const alerts=[...shownLost,...violations.slice(0,5-shownLost.length)];
 const products=secondary?.products.slice(0,5)??[];
 const films=secondary?.films.slice(0,3)??[];
 const scope=group?dashboard?.groups.find(g=>g.id===group):undefined;
 const output=group?scope:dashboard?.total;
 const connected=group?scope?.online:dashboard?.online;
 const people=group?scope?.ppl:dashboard?.people;
 const today=period==='today'||period==='day';
 const snapshotOnline=today&&!group&&snapshots?.dashboard?.scope==='day'?snapshots.dashboard.value?.online:undefined;
 const stuck=group?scope?.stuck:snapshots?.dashboard?.value?.stuck??dashboard?.stuck;
 const issueCount=accountAlerts(data,group);
 const warning=error?(readAt===undefined?error:'这次没读到，先显示 '+adTime(readAt)+' 的数'):
  secondaryError&&(secondaryReadAt===undefined?secondaryError:'排行和曲线这次没读到，先显示 '+adTime(secondaryReadAt)+' 的');
 const initialSecondaryError=secondary?'':secondaryError;
 const periodLabel=period==='today'?'今日':period==='week'?'近 7 天':period==='month'?'本月':'昨日';
 return <section className={'wallboard ov-board ov-black'+(wall?' ov-wall':'')} ref={board} aria-label="好麦 · 总览大屏" aria-busy={!data&&!error}
  data-numbers-ready={!!data}>
  <div className="wall-top">
   <div><span className="tag dark">实时经营大屏 · 可挂墙全屏展示</span><small>只算带货号成交 · 起号播放看「起号流量监控」</small></div>
   <div className="ov-board-status"><Time/><span className="live-dot">5 分钟自动刷新</span>
    <button type="button" className="ov-wall-button" onClick={toggleWall}>{wall?'退出挂墙':'全屏挂墙'}</button>
   </div>
  </div>
  <div className="ov-read-tags">
   <div className="toolbar wall-toolbar">{wall?<span>{scopeName} · {periodLabel}</span>:filters}
     <OverviewReadTags data={data} group={group} lastRead={secondary?.lastRead} paused={adPaused||undefined} salesLastRead={secondary?.salesLastReadAt}/>
   </div>
   <div className="wall-read-notice">
    {(warning||rollover||wallError)&&<p className="ov-wall-error" data-status={warning||wallError?'warning':'loading'} role="status">{wallError||warning||'正在读今天的数…'}</p>}
   </div>
  </div>
  <div className="wall-hero-grid">
   <div data-ov-metric="salesFen" tabIndex={wall?undefined:0}><div className="wall-label">{periodLabel}全部成交 GMV</div>
    <strong className="wall-big-num"><MetricValue metric="salesFen" value={nums.salesFen} animate explain={false}/></strong>
    <small className="g2-wall-output" role="status">
     {dashboard?<>{today?'今日':periodLabel}已发 <b>{output?.pub??'—'}</b> 条 / 交了 <b>{output?.sub??'—'}</b> 条 · 在线 <b>{connected??'—'} / {people??'—'}</b> 人</>:
      dashboardRead.status==='failed'?<OverviewReadRetry retry={dashboardRead.retry}/>:
      <>{today?'今日':periodLabel}已发 读取中… / 交了 读取中… · 在线 {snapshotOnline===undefined?'读取中…':<><b>{snapshotOnline}</b> 人</>}</>}
    </small>
    {dashboardRead.status==='failed'&&dashboardRead.readAt!==undefined&&<small className="g2-wall-output-warning" role="status">
     发片和在线这次没读到，先显示 {adTime(dashboardRead.readAt)} 的
    </small>}
   </div>
   <div data-ov-metric="costFen" tabIndex={wall?undefined:0}><div className="wall-label">海豚投流消耗</div>
    <strong className="wall-big-num white"><MetricValue metric="costFen" value={nums.costFen} animate explain={false}/></strong>
    <small data-ov-metric="returnFen">投流卖回 <b><MetricValue metric="returnFen" value={nums.returnFen} animate explain={false}/></b>
      {nums.orders!==null&&<> · <MetricValue metric="orders" value={nums.orders} explain={false}/> 单</>}</small>
    {adPaused&&<small>读数员暂停中，显示的是最后一次快照</small>}
    {!adPaused&&adNeedLogin&&<small>海豚要重新登录</small>}
   </div>
   <div data-ov-metric="commission" tabIndex={wall?undefined:0}><div className="wall-label">佣金 ROI <small>回本线 1.00</small>
    {nums.commission!==null&&<span className={'tag '+(nums.commission>=1?'green':'red')}>{nums.commission>1?'盈利':nums.commission===1?'回本':'低于回本'}</span>}</div>
    <strong className="wall-big-num white"><MetricValue metric="commission" value={nums.commission} animate explain={false}/> <small data-ov-metric="roi">投流 ROI <MetricValue metric="roi" value={nums.roi} animate explain={false}/></small></strong>
    <div className="roi-ruler" aria-label="佣金回本尺"><i className="roi-break-mark" title="回本线 1.00"/>
      {nums.commission!==null&&<i className="roi-dot" style={{left:Math.max(0,Math.min(100,nums.commission*50))+'%'}}/>}
    </div>
    <div className="roi-labels"><span>0.0</span><span>回本 1.00</span><span>2.0+</span></div>
   </div>
  </div>
  <div className="wall-sub-grid">
   <BoardPanel title="达人成交排行" sub="按全部 GMV">
    {night&&<p className="ov-list-note">刚过零点，还没开卖{secondary?.yesterdayTop&&<> · 昨天第一名 {secondary.yesterdayTop.name} {manageMoney(secondary.yesterdayTop.fen)}</>}</p>}
    {!ranked.length&&!night&&<p className="ov-empty">{data?'还没读到达人真实成交':'正在读达人排行…'}</p>}
    {ranked.map((talent,i)=><div className="wall-rank-row" key={talent.id}><span className="wall-rank-idx">{i+1}</span><Photo url={talent.avatarUrl} name={talent.name}/>
      <span><strong>{talent.name}</strong><small>{talent.groupName}</small></span><b>{amount(talent.salesFen)}</b></div>)}
   </BoardPanel>
   <BoardPanel title="热卖商品排行" sub="投流口径">
    {products.length?products.map((p,i)=><div className="wall-rank-row" key={p.name}><span className="wall-rank-idx">{i+1}</span>
      <Photo square url={p.coverUrl}/><span><strong>{p.name}</strong></span><b>{amount(p.returnFen)}</b></div>):
      <p className="ov-empty">{initialSecondaryError||(secondary?'还没接':'正在读商品排行…')}</p>}
   </BoardPanel>
   <BoardPanel title="爆款成片 & 紧急预警" sub={missing||night?'按播放':'按投流 GMV'}>
    {!films.length&&<p className="ov-empty">{initialSecondaryError||(secondary?'片子排行还没读到':'正在读片子排行…')}</p>}
    {films.map(f=><div className="wall-rank-row wall-film" key={f.accountId+'|'+f.externalId}>
      <Photo square url={f.coverUrl}/><span><strong title={f.title}>{f.title}</strong><small>{f.account} · 播放 {managePlays(f.plays)} · 赞 {managePlays(f.likes)}</small></span>
      <b>{f.returnFen===null?managePlays(f.plays):amount(f.returnFen)}{f.roi!==null&&<small>ROI {roi(f.roi)}</small>}</b></div>)}
    <p className="wall-alert-summary">卡住 {stuck??'—'} 条 · 掉线 / 违规号 {issueCount??'—'} 个</p>
   </BoardPanel>
  </div>
  <div className="wall-more-grid">
   <BoardPanel title="投流按小时曲线" className="ov-chart-panel"><Suspense fallback={<p className="ov-empty">正在读投流曲线…</p>}>
    {secondary||secondaryError?<Chart key={period+'|'+scopeName} hours={unavailable?[]:secondary?.hours} previous={secondary?.previous} range={period} disabled={wall}
     error={initialSecondaryError} at={at} lastRead={secondary?.lastRead??total.adCoverage.through} adPaused={adPaused} adNeedLogin={adNeedLogin}/>:
     <p className="ov-empty">正在读投流曲线…</p>}
   </Suspense></BoardPanel>
   <BoardPanel title="号前三" sub={total.salesFen!==null?'按全部 GMV':'按投流 GMV'}>
    {top.length?<div className="ov-podium">{[1,0,2].map(index=>{const a=top[index];return a?
     <div className={'ov-podium-'+index} key={a.id}><Photo url={a.avatarUrl} name={a.name}/><b title={a.name}>{a.name}</b>
      <MetricValue metric={nums.salesFen===null?'returnFen':'salesFen'} value={sale(a)} compact/><i>{index+1}</i></div>:<span key={index}/>;})}</div>:
     <p className="ov-empty">读到成交以后排行</p>}
    {alerts.length?alerts.map(a=><div key={a.id} className="ov-alert"><b>{a.violation?'违规':'掉线'}</b><span>{a.name}</span>
      <small>{a.login.state==='lost'?'要扫码':'有违规提醒'}{a.login.state==='lost'&&a.violation?' · 有违规提醒':''}</small></div>):
      <p className="ov-list-note">{data?'暂无掉线或违规提醒':'正在读提醒…'}</p>}
   </BoardPanel>
  </div>
  {isAdmin&&<OverviewGroupTable dashboard={dashboard} manage={data} group={group} periodLabel={periodLabel} read={dashboardRead}/>}
  {!wall&&<MetricTooltip board={board} noDeal={noDeal}/>}
 </section>;
}

function route(isAdmin:boolean){
 const query=new URLSearchParams(location.search);
 return {period:overviewPeriod(query),group:isAdmin?(query.get('group')??query.get('boardGroup')??''):''};
}

export default function Overview({isAdmin,groupName,loadingFrame}:{isAdmin:boolean;groupName:string;loadingFrame:ReactNode}){
 const [{period,group},setFilters]=useState(()=>route(isAdmin));
 const [wall,setWall]=useState(false),[wallError,setWallError]=useState('');
 const board=useRef<HTMLElement>(null);
 const {data,readAt,secondary,secondaryReadAt,error,secondaryError,rollover}=useSnapshot(period,group);
 const dashboardRead=useOverviewBoard(period==='today'||period==='day'?'day':period);
 const opened=useRef(false);
 if(secondary||error||secondaryError)opened.current=true;
 const knownGroups=useRef<ManageGroup[]>([]);
 if(data)knownGroups.current=data.groups;
 useEffect(()=>{
  const change=()=>setWall(document.fullscreenElement===board.current);
  const escape=(event:KeyboardEvent)=>{
   if(event.key==='Escape'&&document.fullscreenElement===board.current)void document.exitFullscreen().catch(()=>{});
  };
  const restore=()=>setFilters(route(isAdmin));
  document.addEventListener('fullscreenchange',change);
  document.addEventListener('keydown',escape);
  window.addEventListener('popstate',restore);
  return()=>{document.removeEventListener('fullscreenchange',change);document.removeEventListener('keydown',escape);window.removeEventListener('popstate',restore);};
 },[isAdmin]);
 const toggleWall=async()=>{
  if(!board.current)return;
  setWallError('');
  try{
   if(document.fullscreenElement===board.current)await document.exitFullscreen();
   else await board.current.requestFullscreen();
  }catch{setWallError('浏览器没能切换挂墙，请再试一次');}
 };
 const choose=(nextPeriod:ManagePeriod,nextGroup:string)=>{
  const url=new URL(location.href);
  if(nextPeriod==='today')url.searchParams.delete('boardPeriod');
  else url.searchParams.set('boardPeriod',nextPeriod);
  url.searchParams.delete('boardGroup');
  if(nextGroup)url.searchParams.set('group',nextGroup);
  else url.searchParams.delete('group');
  history.replaceState(history.state,'',url);
  setFilters({period:nextPeriod,group:nextGroup});
 };
 const groups=data?.groups.filter(g=>!group||g.id===group)??[];
 const filters=<div className="ov-filters">
  {isAdmin&&<OverviewGroupPicker groups={knownGroups.current} group={group} onSelect={value=>choose(period,value)}/>}
  <Segments label="大屏日期" options={periods} value={period} choose={value=>choose(value,group)}/>
 </div>;
 const scopeName=isAdmin?groups.find(g=>g.id===group)?.name??'全公司':groupName;
 if(!opened.current)return loadingFrame;
 return <><style nonce={webStyleNonce}>{boardStyles}</style>
  <Board {...{data,dashboardRead,readAt,period,group,isAdmin,secondary,secondaryReadAt,filters,wall,toggleWall,scopeName,error,secondaryError,wallError,rollover}} board={board}/></>;
}
