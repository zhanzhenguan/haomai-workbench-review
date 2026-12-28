import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type MouseEvent,type ReactNode} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {compareManageSales,manageTotals,manageMoney as money,managePlays as num,type ManageData,type ManageTotals,type ManageAccount,type ManageTalent,type ManageFilmMetrics,type ManageFilmRanking} from '../../../shared/core/manage';
import type {VideoData} from '../../../server/modules/video/video-data';
import {beijingDay} from '../../../server/utils/video-data-time';
import type {ManageAccountIssues} from '../../../shared/core/manage-issues';
import {api,logoutRequest} from '../../utils/api';
import {goPage} from '../../hooks/video-read';
import {DataWatch} from '../data/DataWatch';
import {adTentative,isAdCoverageStale} from '../../utils/ad-freshness';
import {Avatar,AvatarEditor} from '../../components/Avatar';
import {Sheet} from '../../components/ui';
import {memberNav} from '../../utils/navigation';
import {TopNav} from '../../components/TopNav';
import {useCompanyHeader,useCompanySnapshots} from '../../hooks/company-header-context';
import '../../styles/admin/manage.css';
import {hasManageIssues,ManageIssueDrawer,ManageIssueMarks,ManageIssueSummary,managePeriodSearch,type ManageIssueSelection} from './ManageIssues';
import {LoginArrivalContext,PrefetchedReadContext} from '../auth/LoginDoor';
import {LauncherProvider,LauncherBar,LauncherCap} from './LauncherBrake';
import {CoverImage} from '../../components/CoverImage';
import {CompanyAccountsMatrix,hasMatrixIssue} from '../accounts/CompanyAccountsMatrix';
type Film=VideoData['films'][number]&ManageFilmMetrics;
const DAY=86_400_000;
const playCoverage=(t:ManageTotals)=>t.playCoverage&&t.playCoverage.read<t.playCoverage.expected?`${t.playCoverage.read}/${t.playCoverage.expected} 已读`:undefined;
const roi=(r:number|null)=>r===null?'—':r.toFixed(2);
const sales=(t:ManageTotals)=>t.salesFen===null?'—（没读到）':money(t.salesFen)+(t.salesCoverage.read<t.salesCoverage.expected?' · '+t.salesCoverage.read+'/'+t.salesCoverage.expected+' 已读':'');
// 大数字里只放钱；“没读到”“几个已读”用小字跟在后面，不跟着放大。
const salesView=(t:ManageTotals)=>t.salesFen===null?<>—<small className="mg-unread">没读到</small></>:<>{money(t.salesFen)}{t.salesCoverage.read<t.salesCoverage.expected&&<small className="mg-unread">{t.salesCoverage.read}/{t.salesCoverage.expected} 已读</small>}</>;
const adReturn=(t:ManageTotals)=>{
 const tentative=adTentative(t.adCoverage,Date.now(),t.adNeedLogin);
 return '投流卖回 '+(t.adCoverage.read?money(t.returnFen):'—')+(tentative?' · '+tentative:'');
};
const dim=(a:ManageAccount,as:ManageAccount[])=>{
 if(hasManageIssues(a)||a.salesFen===null)return '';
 const top=Math.max(...as.map(a=>a.salesFen??0));
 return a.salesFen===0?'d3':a.salesFen<top*.08?'d2':a.salesFen<top*.2?'d1':'';
};
// 好麦里只给接口请求带登录凭证，<img> 直连 /api 的头像一律 401（11-29 服务器日志：管理页头像在好麦各版本里全部打不开）。
// 走 CoverImage 用接口取图；取不到就显示名字最后一个字。
function Picture({url,className,name}:{url:string|null;className?:string;name?:string}){
 const [failed,setFailed]=useState('');
 return url&&url!==failed?<CoverImage className={className} src={url} alt="" loading="lazy" decoding="async" onError={()=>setFailed(url)}/>:<span aria-hidden="true" className={'mg-no-photo '+(className||'')}>{name&&Array.from(name.trim()).at(-1)}</span>;
}
function Seats({account:a,index=0}:{account:ManageAccount;index?:number}){return <span className="seats" aria-label={'今天排了 '+a.planned+'，发了 '+a.published} style={{'--d':Math.min(index,60)} as CSSProperties}>{Array.from({length:a.capacity},(_,s)=><i key={s} className={s<a.published?'f':s<a.planned?'r':''} style={{'--s':s} as CSSProperties}/>)}</span>;}
function Numbers({totals:t,label,detail=false}:{totals:ManageTotals;label:string;detail?:boolean}){return <><div className="n1"><span className="k">{label}</span><b className="money" title={sales(t)}>{salesView(t)}</b></div><div><span className="k">{detail?'播放':'投产'}</span><b title={detail?playCoverage(t):undefined} className={!detail&&t.roi!==null&&t.roi<1?'roi-low':''}>{detail?num(t.plays):roi(t.roi)}</b>{!detail&&<small className="k">{adReturn(t)}</small>}</div><div className="pf"><span className="k">{detail?'投产':'排了/能发'}</span><b className={detail&&t.roi!==null&&t.roi<1?'roi-low':''}>{detail?roi(t.roi):<>{t.planned}<i> / {t.capacity}</i></>}</b>{detail&&<small className="k">{adReturn(t)}</small>}</div><div><span className="k">{detail?'排了 / 发了':'发了'}</span><b>{detail?t.planned+' / '+t.published:t.published}</b></div></>;}
function Summary({t,label}:{t:ManageTotals;label:string}){return <>{([[label,salesView(t)],['投产',roi(t.roi)],['能发',t.capacity],['排了',t.planned],['发了',t.published]] as [string,ReactNode][]).map(([k,v],i)=><span className="kv" key={k}>{k} <b className={i===0?'big g':k==='投产'&&t.roi!==null&&t.roi<1?'roi-low':''}>{v}</b>{i===1&&<small className="until">{adReturn(t)}</small>}</span>)}</>;}
export function ManagePage({user,theme,onLogout}:{user:CurrentUser;theme:string;onLogout:()=>void}){
 useLayoutEffect(()=>{document.body.classList.add('manage-page-open');return()=>document.body.classList.remove('manage-page-open');},[]);
 const [refresh,setRefresh]=useState(0);
 const arrival=useRef(useContext(LoginArrivalContext));
 const prefetched=useRef(useContext(PrefetchedReadContext));
 const [search,setSearch]=useState(location.search);
 const companyHeader=useCompanyHeader(()=>setMe(true));
 const q=new URLSearchParams(search),period=q.get('period')||'day',day=q.get('day')||'',sort=q.get('sort')||'sales',person=q.get('person')||'',talentId=q.get('talent')||'',groupId=q.get('group')||'',accountId=q.get('account')||'';
 const requestPath='/manage?'+new URLSearchParams({period,...(day?{day}:{})});
 const [data,setData]=useState<ManageData|undefined>(()=>prefetched.current?.peek<ManageData>(requestPath)),[error,setError]=useState(''),[daysOpen,setDaysOpen]=useState(false),[me,setMe]=useState(false),[toast,setToast]=useState('');
 const issueRequests=useRef(new Map<string,Promise<ManageAccountIssues>>());
 const [onlyIssues,setOnlyIssues]=useState(false),[issueOpen,setIssueOpen]=useState(false),[issueSelection,setIssueSelection]=useState<ManageIssueSelection>();
 const snapshots=useCompanySnapshots();
 const root=useRef<HTMLDivElement>(null),track=useRef<HTMLDivElement>(null),oldPositions=useRef(new Map<string,DOMRect>()),entered=useRef(false),[entering,setEntering]=useState(false),[filmData,setFilmData]=useState<{today?:string;films:Film[];ranking:ManageFilmRanking}>(),[filmError,setFilmError]=useState(''),[watching,setWatching]=useState<Film>();
 const filmRangeIsCurrent=filmData?.today===undefined||filmData.today===data?.today;
 const films=filmRangeIsCurrent?filmData?.films:undefined,filmRanking=filmData?.ranking??'ad';
 const change=(patch:Record<string,string>,scroll=false)=>{const next=new URLSearchParams(location.search);for(const [k,v]of Object.entries(patch)){if(v)next.set(k,v);else next.delete(k);}history.pushState({},'', location.pathname+(next.size?'?'+next:''));setSearch(location.search);if(scroll)window.scrollTo({top:0,behavior:'instant'});};
 useEffect(()=>{const pop=()=>setSearch(location.search);window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
 useEffect(()=>{
  let midnight:number|undefined;
  const reload=()=>{if(!document.hidden)setRefresh(value=>value+1);};
  const nextMidnight=()=>{
   const now=Date.now();
   midnight=window.setTimeout(()=>{reload();nextMidnight();},Math.max(1,beijingDay(now)+DAY-now));
  };
  nextMidnight();
  const visible=()=>{if(document.hidden)return;clearTimeout(midnight);nextMidnight();reload();};
  const interval=window.setInterval(reload,60_000);
  document.addEventListener('visibilitychange',visible);
  window.addEventListener('focus',visible);
  return()=>{clearTimeout(midnight);clearInterval(interval);document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',visible);};
 },[]);
 useEffect(()=>{
  let active=true;
  setError('');
  const read=()=>api<ManageData>(requestPath);
  const initial=refresh===0?(arrival.current?.take<ManageData>(requestPath)??prefetched.current?.take(requestPath,read)):undefined;
  void (initial??read()).then(d=>{
   if(active)setData(d);
   if(active)snapshots?.manage(d);
  }).catch(e=>{if(active)setError(e.message);});
  return()=>{active=false;};
 },[requestPath,refresh]);
 useEffect(()=>{if(!data||entered.current)return;entered.current=true;const reduced=matchMedia('(prefers-reduced-motion: reduce)');if(reduced.matches)return;setEntering(true);const done=()=>setEntering(false),timer=setTimeout(done,1700);reduced.addEventListener('change',done);return()=>{clearTimeout(timer);reduced.removeEventListener('change',done);};},[!!data]);
 useEffect(()=>{setFilmData(undefined);setWatching(undefined);},[accountId,period,day,data?.today]);
 useEffect(()=>{
  let active=true;
  setFilmError('');
  if(accountId&&data?.today)void api<NonNullable<typeof filmData>>('/manage/accounts/'+accountId+'?'+new URLSearchParams({period,...(day?{day}:{})}))
   .then(d=>{if(active)setFilmData(d);}).catch(e=>{if(active)setFilmError(e.message);});
  return()=>{active=false;};
 },[accountId,period,day,data]);
 useLayoutEffect(()=>{if(!track.current)return;const pane=track.current.children[accountId?2:talentId?1:0] as HTMLElement;if(!pane)return;const fit=()=>{if(track.current?.parentElement)track.current.parentElement.style.height=pane.offsetHeight+'px';};fit();const observer=new ResizeObserver(fit);observer.observe(pane);return()=>observer.disconnect();},[data,person,talentId,accountId,films,filmError]);
 useLayoutEffect(()=>{const saved=oldPositions.current;if(!saved.size)return;for(const el of root.current?.querySelectorAll<HTMLElement>('[data-talent-key]')||[]){const old=saved.get(el.dataset.talentKey!);if(old){const next=el.getBoundingClientRect();if(!matchMedia('(prefers-reduced-motion: reduce)').matches)el.animate([{transform:`translate(${old.left-next.left}px,${old.top-next.top}px)`},{transform:'none'}],{duration:600,easing:'cubic-bezier(.16,1,.3,1)'});}}saved.clear();},[sort]);
 useLayoutEffect(()=>{for(const [i,pane]of Array.from(track.current?.children||[]).entries())(pane as HTMLElement).inert=i!==(accountId?2:talentId?1:0);},[data,accountId,talentId]);
 const pickSort=(next:string)=>{for(const el of root.current?.querySelectorAll<HTMLElement>('[data-talent-key]')||[])oldPositions.current.set(el.dataset.talentKey!,el.getBoundingClientRect());change({sort:next});};
 const pickPerson=(id:string)=>change({person:id,talent:'',group:companyHeader?groupId:'',account:''},true);
 const pickTalent=(g:string,t:string)=>change({group:g,talent:t,account:''},true);
 const pickAccount=(g:string,t:string,a:string)=>companyHeader?change({account:a}):change({group:g,talent:t,account:a},true);
 const openIssues=(event:MouseEvent<HTMLButtonElement>,a:ManageAccount,t:ManageTalent)=>{
  const pending=issueRequests.current;
  const scope={period,...(day?{day}:{})},key=a.id+'?'+managePeriodSearch(scope);
  let request=pending.get(key);
  if(!request){
   request=api<ManageAccountIssues>('/manage/accounts/'+encodeURIComponent(a.id)+'/issues?'+managePeriodSearch(scope));
   pending.set(key,request);
   const clear=()=>{pending.delete(key);};
   void request.then(clear,clear);
  }
  setIssueSelection({account:a,talent:t.name,trigger:event.currentTarget,request,period:scope});
  setIssueOpen(true);
 };
 const groups=useMemo(()=>data?.groups.map(g=>{
  const talents=g.talents.map(t=>{
   const accounts=t.accounts.filter(a=>!person||a.owner.id===person);
   return {...t,accounts,avatarUrl:accounts[0]?.avatarUrl||null,...manageTotals(accounts)};
  }).filter(t=>t.accounts.length).sort((a,b)=>{
   if(sort==='roi')return (b.roi??-1)-(a.roi??-1)||compareManageSales(a,b);
   if(sort==='count')return (companyHeader?b.published-a.published:b.count-a.count)||compareManageSales(a,b);
   return compareManageSales(a,b)||a.id.localeCompare(b.id);
  });
  return {...g,talents,...manageTotals(talents)};
 })||[],[data,person,sort,companyHeader]);
 const issueCheck=companyHeader?hasMatrixIssue:hasManageIssues;
 const flagged=useMemo(()=>groups.filter(g=>!companyHeader||!groupId||g.id===groupId).flatMap(g=>g.talents.flatMap(t=>t.accounts.filter(issueCheck))),[groups,issueCheck,companyHeader,groupId]);
 const filtering=onlyIssues&&(!!companyHeader||flagged.length>0);
 const boardGroups=useMemo(()=>filtering?groups.flatMap(g=>{
  const talents=g.talents.flatMap(t=>{
   const accounts=t.accounts.filter(issueCheck);
   return accounts.length?[{...t,accounts,...manageTotals(accounts)}]:[];
  });
  return talents.length?[{...g,talents,...manageTotals(talents)}]:[];
 }):groups,[groups,filtering,issueCheck]);
 const selected=companyHeader&&accountId?data?.groups.flatMap(g=>g.talents).find(t=>t.accounts.some(a=>a.id===accountId)):groups.find(g=>g.id===groupId)?.talents.find(t=>t.id===talentId),account=selected?.accounts.find(a=>a.id===accountId),level=accountId?2:talentId?1:0;
 const total=manageTotals(companyHeader&&groupId?boardGroups.filter(g=>g.id===groupId):boardGroups),who=data?.people.find(p=>p.id===person),label=data?.salesLabel||'卖了',perLabel=day||{today:'今天',day:'昨天',week:'近 7 天',month:'本月'}[period as 'day']||'昨天';
 const at=Date.now(),coverage=total.adCoverage,tentative=adTentative(coverage,at,total.adNeedLogin);
 const adWarning=coverage.expected&&(total.adNeedLogin||isAdCoverageStale(coverage,at))?
  (total.adNeedLogin?'海豚要重新登录，投流数是旧数':'海豚数旧了')+(tentative?' · '+tentative:''):null;
 const peopleGroups=[...new Set(data?.people.map(p=>p.leadId)||[])].map(id=>({id,people:data!.people.filter(p=>p.leadId===id)}));
 const nav=memberNav('manage',r=>goPage('/workspace'+(r==='workbench'?'':'/'+r)),false,true);
 const owners=(t:ManageTalent)=>[...new Map(t.accounts.map(a=>[a.owner.id,a.owner])).values()].map((o,i)=><span key={o.id}>{i>0?' · ':''}<button className="who-l" onClick={()=>pickPerson(o.id)}>{o.name}</button></span>);
 const leads=(t:ManageTalent)=>[...new Set(t.accounts.map(a=>a.owner.leadName).filter(Boolean))].join('、')||'—';
 const portrait=(t:ManageTalent,g:string)=><div className="tp"><button className="tpi" aria-label={'查看'+t.name+'的号'} onClick={()=>pickTalent(g,t.id)}><Picture className="pt" url={t.avatarUrl} name={t.name}/></button><span><button className="tpn" onClick={()=>pickTalent(g,t.id)}><b>{t.name}</b></button><small>{owners(t)}</small><small>小组长 {leads(t)}</small></span></div>;
 const accountButton=(a:ManageAccount,t:ManageTalent,g:string)=><button type="button" className="mg-account-link" aria-label={a.name} onClick={()=>pickAccount(g,t.id,a.id)}/>;
 const issueMarks=(a:ManageAccount,t:ManageTalent)=>hasManageIssues(a)&&<ManageIssueMarks account={a} onOpen={event=>openIssues(event,a,t)}/>;
 const issueClass=(a:ManageAccount)=>`${a.issues?.realname?' mg-account-real':''}${a.issues?.throttled?' mg-account-slow':''}${issueOpen&&issueSelection?.account.id===a.id?' mg-account-issue-open':''}`;
 const accountContent=account&&<><div className="th"><Picture url={account.avatarUrl}/><div><h2>{account.name}</h2><div className="sub">{selected!.name}的号 · {account.owner.name} 在发 · 小组长 {account.owner.leadName||'—'}</div></div><div className="nums"><Numbers totals={account} label={perLabel+label} detail/></div></div>{filmError&&<p role="alert">{filmError}</p>}{!films&&!filmError&&<p role="status">正在读片子…</p>}<div className="films">{films?.map(f=><button className="film" data-external-id={f.externalId} key={f.id} onClick={()=>setWatching(f)}><span className="cv"><Picture url={f.coverUrl}/>{f.gold&&<span className="tag">{filmRanking==='ad'?'卖得最多':'播放最多'}</span>}</span><b>{f.product||f.title}</b><small>{new Date(f.publishedAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'})} · {filmRanking==='ad'?'投流卖回':'播放'} <i>{filmRanking==='ad'?(f.ad?money(Math.round(f.ad.amount*100)):'—'):num(f.periodPlays)}</i></small></button>)}</div>{films?.length===0&&<p>还没有片子</p>}</>;
 return <div ref={root} className={'hb manage-page'+(theme==='dark'?' theme-dark':'')} aria-busy={!data&&!error}><div className="gridbg" aria-hidden="true"/>
  <LauncherProvider user={user}>{!companyHeader&&<header className="top"><div className="logo"><svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true"><rect x="1" y="7" width="4" height="7" rx="2" fill="currentColor"/><rect x="8" y="2" width="4" height="16" rx="2" fill="currentColor"/><rect x="15" y="5" width="4" height="10" rx="2" fill="var(--gold)"/></svg><div><b>好麦</b><small>{user.role==='admin'?'管理员':user.groupName+(user.role==='leader'?' · 组长':' · 小组长')}</small></div></div><TopNav items={nav}/><button type="button" className="mg-me" aria-label="我的账号" onClick={()=>setMe(true)}><Avatar user={user}/></button></header>}
  <main className="wrap">{companyHeader?<>
   <CompanyPageHead title="号的情况 · 矩阵" section="账号监控" description={(user.role==='admin'?'全公司':user.groupName)+' · 只算带货号'} metric={data&&<><b>{total.count}</b> 个号</>}/>
   {error&&<p role="alert">{error}</p>}{!data&&!error&&<p role="status">正在读管理数据…</p>}
   <CompanyAccountsMatrix groups={boardGroups} groupOptions={data?.groups??[]} groupId={groupId} talentId={talentId} admin={user.role==='admin'}
    people={peopleGroups} person={person} period={period} day={day} today={data?.today} sort={sort} onlyIssues={onlyIssues} issueCount={flagged.length}
    label={perLabel+label} warning={adWarning||null} entering={entering} change={change} pickPerson={pickPerson} pickSort={pickSort} toggleIssues={()=>setOnlyIssues(value=>!value)}
    pickTalent={pickTalent} pickAccount={pickAccount} openIssues={openIssues} account={account} adReturn={adReturn}
    drawer={<>{accountContent}{account&&selected&&issueMarks(account,selected)}</>}/>
  </>:<>{companyHeader&&level===0?
   <CompanyPageHead title="号的情况" section="账号与人员"
    description={<span className="who">{user.role==='admin'?'全公司':user.role==='leader'?user.groupName:user.name+'带的人'} · 只算带货号{adWarning&&<> · <b className="ad-warning">{adWarning}</b></>}</span>}
    metric={data&&<><b>{total.count}</b> 个号</>}/>:<div className="ph">{level===0?<><h1>{companyHeader?'号的情况':'管理'}</h1><span className="who">{user.role==='admin'?'全公司':user.role==='leader'?user.groupName:user.name+'带的人'} · 只算带货号{adWarning&&<> · <b className="ad-warning">{adWarning}</b></>}</span></>:<div className="crumb"><button onClick={()=>change({talent:'',group:'',account:''},true)}>{companyHeader?'号的情况':'管理'}</button><i>›</i>{level===1?<b>{selected?.name||'达人'}</b>:<><button onClick={()=>change({account:''},true)}>{selected?.name||'达人'}</button><i>›</i><b>{account?.name||'视频号'}</b></>}</div>}</div>}
   {level===0&&<><div className="ctl"><span className="mini">{[['day','昨天'],['week','近 7 天'],['month','本月']].map(([p,l])=><button key={p} className={!day&&period===p?'on':''} onClick={()=>change({period:p,day:''})}>{l}</button>)}</span><button className={'datebtn'+(day?' on':'')} onClick={()=>setDaysOpen(v=>!v)} aria-expanded={daysOpen}>{day||'选日期'} ▾</button><span className="lab">排序</span><span className="mini">{[['sales',label],['roi','投产'],['count','号数']].map(([p,l])=><button key={p} className={sort===p?'on':''} onClick={()=>pickSort(p)}>{l}</button>)}</span><div className={'days'+(daysOpen?' open':'')}>{data&&Array.from({length:14},(_,i)=>new Date(Date.parse(data.today+'T00:00:00Z')-(i+1)*86400000).toISOString().slice(0,10)).map(d=><button key={d} className={day===d?'on':''} onClick={()=>change({day:d})}>{d.slice(5)}</button>)}</div></div>
    <div className="people"><button className={'pp all'+(!person?' on':'')} onClick={()=>pickPerson('')}>全部</button>{peopleGroups.map((g,i)=><span className="mg-people-group" key={g.id||'none'}>{i>0&&<span className="sep"/>}{g.people.map(p=><button key={p.id} className={'pp'+(person===p.id?' on':'')} title={p.leadName?'小组长 '+p.leadName:''} onClick={()=>pickPerson(p.id)}><span className="ini">{p.name.slice(-1)}</span>{p.name}</button>)}</span>)}</div></>}
   {level===0&&<LauncherBar/>}
   {level===0&&<ManageIssueSummary accounts={flagged} only={filtering} onToggle={()=>setOnlyIssues(value=>!value)}/>}
   {who&&<div className="pbar"><b className="nm">{who.name}</b><small>小组长 {who.leadName||'—'} · 负责 {groups.flatMap(g=>g.talents.map(t=>t.name+' '+t.count+' 个号')).join('、')}</small><Summary t={total} label={label}/><button className="x" onClick={()=>pickPerson('')}>看全部</button></div>}
   {error&&<p role="alert">{error}</p>}{!data&&!error&&<p role="status">正在读管理数据…</p>}
   {data&&<div className="vp"><div className="track" ref={track} style={{transform:`translateX(-${level*100}%)`}}>
    <section className="pane" aria-hidden={level!==0}><div className={'dA'+(entering?' mg-enter':'')}>
     {boardGroups.map(g=>g.talents.length?<section key={g.id}><div className="grp-h"><h2>{g.name}</h2><small>组长 {g.leader} · {g.talents.length} 位达人 · {g.count} 个号</small><div className="sum"><Summary t={g} label={label}/></div></div><div className="hall">{g.talents.map(t=><article className="tb" data-talent-key={g.id+':'+t.id} key={t.id}><div>{portrait(t,g.id)}</div><div className="tiles">{t.accounts.map((a,i)=><div key={a.id} className={'tileA '+dim(a,t.accounts)+issueClass(a)} title={a.name+' · 排了 '+a.planned+' · 发了 '+a.published}>{accountButton(a,t,g.id)}<Picture url={a.avatarUrl}/><span className="tn">{a.name.replace(t.name,'').replace(/^Liao/,'')||a.name}</span><b title={sales(a)}>{a.salesFen===null?'—':money(a.salesFen)}</b><Seats account={a} index={i}/>{issueMarks(a,t)}</div>)}</div><div className="nums"><Numbers totals={t} label={label}/><LauncherCap talentId={t.id} groupName={g.name}/></div></article>)}</div></section>:!person&&user.role==='admin'?<div className="ph-grp" key={g.id}><b>{g.name}</b>{g.members} 个人，还没接号</div>:null)}
     {!groups.some(g=>g.talents.length)&&<div className="ph-grp">还没接号</div>}
     <div className="legendA"><span><i className="seats"><i className="f"/></i>发了</span><span><i className="seats"><i className="r"/></i>排了还没发</span><span><i className="seats"><i/></i>空着</span><span>一个号一天最多 5 条</span></div>
     {!person&&user.role!=='member'&&<div className="total"><h3>{user.role==='admin'?'全公司':user.groupName} · {perLabel}</h3><Summary t={total} label={label}/>{!companyHeader&&<span className="kv">{total.count} 个号</span>}</div>}
    </div></section>
    <section className="pane" aria-hidden={level!==1}>{selected&&<><div className="th"><Picture url={selected.avatarUrl} name={selected.name}/><div><h2>{selected.name}</h2><div className="sub">{groups.find(g=>g.id===groupId)?.name} · {owners(selected)} · 小组长 {leads(selected)} · {selected.count} 个号</div></div><div className="nums"><Numbers totals={selected} label={perLabel+label}/></div></div><div className="acards">{selected.accounts.map(a=><div className={'acard '+dim(a,selected.accounts)+issueClass(a)} key={a.id}>{accountButton(a,selected,groupId)}<span className="hd"><Picture url={a.avatarUrl}/><span>{a.name}</span></span><span className="big money" title={sales(a)}>{salesView(a)}</span><span className="row">播放 <b title={playCoverage(a)}>{num(a.plays)}</b></span><span className="row">投产 <b className={a.roi!==null&&a.roi<1?'roi-low':''}>{roi(a.roi)}</b> <small>{adReturn(a)}</small></span><span className="row">排了 / 发了 <b>{a.planned} / {a.published}</b></span><span className="who2">{a.owner.name} 在发</span>{issueMarks(a,selected)}</div>)}</div></>}</section>
    <section className="pane" aria-hidden={level!==2}>{accountContent}</section>
   </div></div>}
  </>}</main></LauncherProvider>
  {issueSelection&&root.current&&<ManageIssueDrawer key={issueSelection.account.id} container={root.current} selection={issueSelection} open={issueOpen} onClose={()=>setIssueOpen(false)}/>}
  {watching&&<DataWatch film={watching} onClose={()=>setWatching(undefined)} previewScope="manage" managePeriod={{period,...(day?{day}:{})}} onMissing={()=>{}}/>}
  {me&&<Sheet title="我的账号" sub={user.name} onClose={()=>setMe(false)} footer={<button className="bp sm" onClick={()=>void logoutRequest().then(onLogout).catch(e=>setToast(e.message))}>退出登录</button>}><AvatarEditor user={user} say={setToast}/></Sheet>}{toast&&<div role="status" className="toast" onClick={()=>setToast('')}>{toast}</div>}
 </div>;
}
