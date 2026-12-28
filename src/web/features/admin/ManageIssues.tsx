import * as Dialog from '@radix-ui/react-dialog';
import {RightDrawer} from '../../components/RightDrawer';
import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState,type CSSProperties,type MouseEvent,type ReactNode,type RefObject} from 'react';
import type {VideoData} from '../../../server/modules/video/video-data';
import type {ManageAccount} from '../../../shared/core/manage';
import {isThrottled,type ManageAccountIssues,type ManageIssue,type ManageThrottle} from '../../../shared/core/manage-issues';
import {api} from '../../utils/api';
import {DataWatch,type ManagePeriod} from '../data/DataWatch';
import {CoverImage} from '../../components/CoverImage';
import '../../styles/admin/manage-issues.css';

// 好麦里 <img> 直连 /api 不带登录凭证会 401，头像和片子封面都走 CoverImage 用接口取图（11-29）。
function PrivateImage({src,fallback=null}:{src:string;fallback?:ReactNode}){
  const [failed,setFailed]=useState('');
  return src!==failed?<CoverImage src={src} alt="" loading="lazy" decoding="async" onError={()=>setFailed(src)}/>:<>{fallback}</>;
}

const redCount=(a:ManageAccount)=>a.issues?.violations??Number(a.violation);
export const hasManageIssues=(a:ManageAccount)=>!!(a.issues?.realname||redCount(a)||a.issues?.throttled);

export function ManageIssueMarks({account:a,onOpen}:{account:ManageAccount;onOpen:(event:MouseEvent<HTMLButtonElement>)=>void}){
  const real=a.issues?.realname,violations=redCount(a),slow=a.issues?.throttled;
  const open=(event:MouseEvent<HTMLButtonElement>)=>{event.stopPropagation();onOpen(event);};
  return <>
    {(real||violations>0)&&<button type="button" className="mg-issue-mark flag" aria-haspopup="dialog" onClick={open}>
      {real?'要实名':violations>1?'违规 '+violations:'违规'}
    </button>}
    {slow&&<button type="button" className="mg-issue-mark mg-issue-slow" aria-haspopup="dialog" onClick={open}>可能限流</button>}
    {real&&<span className="mg-issue-nogo">实名前发不了</span>}
  </>;
}

export function ManageIssueSummary({accounts,only,onToggle}:{accounts:ManageAccount[];only:boolean;onToggle:()=>void}){
  if(!accounts.length)return null;
  const real=accounts.filter(a=>a.issues?.realname).length;
  const red=accounts.filter(a=>a.issues?.realname||redCount(a)).length;
  const slow=accounts.filter(a=>a.issues?.throttled).length;
  return <div className="mg-issue-summary">
    <strong>要看的号</strong><b className="mg-issue-count">{accounts.length}</b>
    <span><i className="mg-issue-mark">要实名</i>{real}</span>
    <span><i className="mg-issue-mark">违规</i>{red}</span>
    <span><i className="mg-issue-mark mg-issue-slow">可能限流</i>{slow}</span>
    <button type="button" aria-pressed={only} onClick={onToggle}>{only?'看全部的号':`只看这 ${accounts.length} 个`}</button>
  </div>;
}

type Film=VideoData['films'][number];
type FilmLookup=Map<string,Film>;
export type ManageIssueSelection={account:ManageAccount;talent:string;trigger:HTMLButtonElement;request:Promise<ManageAccountIssues>;period:ManagePeriod};
export const managePeriodSearch=(p:ManagePeriod)=>new URLSearchParams({period:p.period,...(p.day?{day:p.day}:{})}).toString();
const labels={realname:'要实名',fix:'要改片子',limited:'片子被限',appeal:'申诉没过',other:'违规'};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const formatDate=(at:number)=>dateFormat.format(at).replaceAll('/','-');

function IssueReason({reason}:{reason:string}){
  const id=useId(),paragraph=useRef<HTMLParagraphElement>(null);
  const [expanded,setExpanded]=useState(false),[overflow,setOverflow]=useState(false);
  useLayoutEffect(()=>{
    const el=paragraph.current;
    if(!el||expanded)return;
    const measure=()=>setOverflow(el.scrollHeight>el.clientHeight);
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[reason,expanded]);
  return <>
    <p id={id} ref={paragraph} className={'mg-issue-reason'+(expanded?'':' is-clamped')}>{reason}</p>
    {overflow&&<button type="button" className="mg-issue-original" aria-expanded={expanded} aria-controls={id} onClick={()=>setExpanded(v=>!v)}>{expanded?'收起':'看平台原文'}</button>}
  </>;
}

function Notice({item,film,play,delay}:{item:ManageIssue;film?:Film;play:()=>void;delay:CSSProperties}){
  const title=item.videoTitle||film?.title;
  const video=title&&<>
    {film?.coverUrl&&<PrivateImage src={film.coverUrl}/>}
    <span><b>{title}</b>{item.videoPublishedAt!==null&&<small>{formatDate(item.videoPublishedAt)} 发的</small>}</span>
  </>;
  return <article className={'mg-issue-event is-'+item.kind} style={delay}>
    <div className="mg-issue-event-head"><span className="mg-issue-kind">{item.at===null?item.title:labels[item.kind]}</span>{item.at!==null&&<time dateTime={new Date(item.at).toISOString()}>{formatDate(item.at)}</time>}</div>
    {video&&(item.filmExternalId?<button type="button" className="mg-issue-film" onClick={play}>{video}</button>:<div className="mg-issue-film">{video}</div>)}
    {item.reason&&<IssueReason reason={item.reason}/>}
    <div className="mg-issue-action">{item.action}</div>
  </article>;
}

function Throttle({throttle:t,delay}:{throttle:ManageThrottle;delay:CSSProperties}){
  const pct=Math.round(100*t.recentMedian/t.usualMedian);
  return <article className="mg-issue-event is-slow" style={delay}>
    <div className="mg-issue-event-head"><span className="mg-issue-kind">可能限流</span><span>今天算的</span></div>
    <div className="mg-issue-compare" aria-label={`${t.recentMedian} 比 ${t.usualMedian}`}>
      <div><b>{t.recentMedian}</b><small>近三天</small></div><span>比</span><div><b>{t.usualMedian}</b><small>平时</small></div>
    </div>
    <p className="mg-issue-reason">近三天发了 {t.recentCount} 条，发出后 1 到 3 天的播放只有平时的 {pct}%</p>
    <div className="mg-issue-action">去手机上看看</div>
  </article>;
}

function DrawerDetails({accountId,request,closeButton,period}:{accountId:string;request:Promise<ManageAccountIssues>;closeButton:RefObject<HTMLButtonElement>;period:ManagePeriod}){
  const [details,setDetails]=useState<ManageAccountIssues>(),[error,setError]=useState(false);
  const [lookup,setLookup]=useState<FilmLookup>(),[filmError,setFilmError]=useState(false),[watching,setWatching]=useState<Film>();
  const films=useRef<Promise<FilmLookup>>(),watchTrigger=useRef<HTMLElement>();
  const search=managePeriodSearch(period);
  const loadFilms=useCallback(()=>films.current??=api<{films:Film[]}>('/manage/accounts/'+encodeURIComponent(accountId)+'?'+search)
    .then(({films})=>new Map(films.map(f=>[f.externalId,f])))
    .catch(error=>{films.current=undefined;throw error;}),[accountId,search]);
  useEffect(()=>{
    let active=true;
    void request.then(result=>{
      if(!active)return;
      setDetails(result);
      if(result.items.some(item=>item.filmExternalId))void loadFilms().then(result=>{if(active)setLookup(result);},()=>{});
    },()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[request,loadFilms]);
  const play=(id:string)=>{
    watchTrigger.current=document.activeElement instanceof HTMLElement?document.activeElement:undefined;
    setFilmError(false);
    void loadFilms().then(result=>{
      setLookup(result);
      const film=result.get(id);
      if(film)setWatching(film);
      else setFilmError(true);
    },()=>setFilmError(true));
  };
  const items=details?.items.slice().sort((a,b)=>Number(b.kind==='realname')-Number(a.kind==='realname')||(b.at??0)-(a.at??0))||[];
  const throttle=isThrottled(details?.throttle??null)?details?.throttle:null;
  const delay=(index:number)=>({'--mg-issue-delay':`${index*40}ms`} as CSSProperties);
  const renderItem=(item:ManageIssue,index:number)=><Notice key={`${item.at}:${item.title}:${index}`} item={item}
    film={item.filmExternalId?lookup?.get(item.filmExternalId):undefined}
    delay={delay(index)} play={()=>{if(item.filmExternalId)play(item.filmExternalId);}}/>;
  const withoutReal=items.findIndex(item=>item.kind!=='realname');
  const firstOther=withoutReal<0?items.length:withoutReal;
  return <div className="mg-issue-events" aria-busy={!details&&!error}>
    {error?<p role="alert">详情暂时读不到，关掉再点一次。</p>:!details?<p role="status">正在读详情…</p>:null}
    {filmError&&<p role="alert">片子暂时打不开。</p>}
    {details&&!items.length&&!throttle&&<p role="status">近 30 天没有平台通知。</p>}
    {items.slice(0,firstOther).map(renderItem)}
    {throttle&&<Throttle throttle={throttle} delay={delay(firstOther)}/>}
    {items.slice(firstOther).map((item,index)=>renderItem(item,index+firstOther+Number(!!throttle)))}
    {watching&&<DataWatch key={watching.externalId} film={watching} previewScope="manage" managePeriod={period} onMissing={()=>{}} onClose={()=>{
      setWatching(undefined);
      requestAnimationFrame(()=>{
        const el=watchTrigger.current?.isConnected?watchTrigger.current:closeButton.current;
        el?.focus({preventScroll:true});
      });
    }}/>}
  </div>;
}

export function ManageIssueDrawer({container,selection,open,onClose}:{container:HTMLElement;selection:ManageIssueSelection;open:boolean;onClose:()=>void}){
  const {account,talent,trigger,request}=selection,closeButton=useRef<HTMLButtonElement>(null);
  return <RightDrawer container={container} overlayClass="mg-issue-overlay" contentClass="mg-issue-drawer"
    open={open} onClose={onClose} trigger={trigger} initialFocus={closeButton}>
        <header className="mg-issue-drawer-head">
          {account.avatarUrl?<PrivateImage src={account.avatarUrl} fallback={<span className="mg-no-photo" aria-hidden="true"/>}/>:<span className="mg-no-photo" aria-hidden="true"/>}
          <div><Dialog.Title>{account.name}</Dialog.Title><Dialog.Description>{talent} · {account.owner.name} 在发 · 小组长 {account.owner.leadName||'—'}</Dialog.Description></div>
          <Dialog.Close ref={closeButton} type="button" aria-label="关闭详情">×</Dialog.Close>
        </header>
        {account.issues?.realname&&<div className="mg-issue-banner"><b>实名前这个号发不了</b><span>去手机上完成视频号实名</span></div>}
        <DrawerDetails accountId={account.id} request={request} closeButton={closeButton} period={selection.period}/>
        <footer className="mg-issue-drawer-foot">平台通知是读数据时一起读到的 · 近 30 天</footer>
  </RightDrawer>;
}
