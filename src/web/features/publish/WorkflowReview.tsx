import {useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {clipTime,workflowRejectReasons,workflowReviewStatuses,workflowReviewStatusLabel,WORKFLOW_NOTE_LIMIT,
  type WorkflowRejectReason,type WorkflowReviewItem,type WorkflowReviewPage as ReviewPage,type WorkflowReviewStatus} from '../../../shared/editing/workflow-review';
import {api,HttpError} from '../../utils/api';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {goPage,memberNav} from '../../utils/navigation';
import {TopNav} from '../../components/TopNav';
import '../../styles/publish/workflow-review.css';

type Query={status:WorkflowReviewStatus;talent:string;userId:string;groupId:string};
type Decision={changed:boolean;workspaceReturned:boolean;item:WorkflowReviewItem};
const RENEW_BEFORE=10*60_000;
const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const address=(query:Query,page:number)=>{
  const params=new URLSearchParams({status:query.status,page:String(page)});
  if(query.talent)params.set('talent',query.talent);
  if(query.userId)params.set('userId',query.userId);
  if(query.groupId)params.set('groupId',query.groupId);
  return '/workflow/reviews?'+params;
};
const problem=(error:unknown)=>error instanceof Error&&error.message?error.message:'没连上好麦，稍后再试';

/** 宽屏左边排队、右边看片；窄屏点开哪条就在哪条下面放。 */
function useWide(){
  const query='(min-width:1000px)',[wide,setWide]=useState(()=>matchMedia(query).matches);
  useEffect(()=>{const media=matchMedia(query),sync=()=>setWide(media.matches);sync();media.addEventListener('change',sync);return()=>media.removeEventListener('change',sync);},[]);
  return wide;
}

function Stage({item,skew,onDecided,onChanged,onItem,onVersion}:{
  item:WorkflowReviewItem;skew:number;onDecided:(result:Decision,target:'approved'|'rejected')=>void;onChanged:(message:string)=>void;onItem:(item:WorkflowReviewItem)=>void;onVersion:(id:string)=>void;
}){
  const video=useRef<HTMLVideoElement>(null),resume=useRef(0),renewing=useRef(false),renewedAt=useRef(0),noteBox=useRef<HTMLTextAreaElement>(null);
  const [src,setSrc]=useState(()=>item.previewExpiresAt-(Date.now()+skew)>RENEW_BEFORE?item.previewUrl:'');
  const [broken,setBroken]=useState(false);
  const [clock,setClock]=useState(0),[rejecting,setRejecting]=useState(false),[reason,setReason]=useState<WorkflowRejectReason>();
  const [atSec,setAtSec]=useState<number|null>(null),[note,setNote]=useState(''),[busy,setBusy]=useState<'approved'|'rejected'>(),[error,setError]=useState('');

  // 播放地址只管 30 分钟。快到期或播放出错时换一张新的，从刚才那一秒接着放。
  const renew=useCallback(async()=>{
    if(renewing.current)return;
    renewing.current=true;renewedAt.current=Date.now();setBroken(false);
    resume.current=video.current?.currentTime||resume.current;
    try{const next=await api<{item:WorkflowReviewItem}>('/workflow/reviews/'+item.id);onItem(next.item);
      // 同一秒里签出来的地址一模一样，播放器不会自己重新加载，要推它一下。
      if(video.current?.getAttribute('src')===next.item.previewUrl)video.current.load();else setSrc(next.item.previewUrl);}
    catch{setBroken(true);}
    finally{renewing.current=false;}
  },[item.id,onItem]);
  useEffect(()=>{if(!src)void renew();},[src,renew]);
  const playError=()=>{
    if(!src)return;
    // 刚换过地址还放不出来就是片子本身有问题，不再一直换。
    if(Date.now()-renewedAt.current<60_000)setBroken(true);else void renew();
  };
  const seek=(seconds:number)=>{const player=video.current;if(!player)return;player.currentTime=seconds;setClock(seconds);void player.play().catch(()=>{});};
  const openReject=()=>{
    video.current?.pause();
    setRejecting(true);setError('');
    // 点打回时停在哪一秒，多半就是那一秒有问题；没开始看就不替他填。
    const now=video.current?.currentTime??0;
    setAtSec(now>0?Math.round(now*10)/10:null);
  };
  const send=async(target:'approved'|'rejected')=>{
    if(busy)return;
    if(target==='rejected'&&!reason){setError('先点一个打回原因');return;}
    if(target==='rejected'&&reason==='other'&&!note.trim()){setError('选了“其他”，写一句哪里不对');noteBox.current?.focus();return;}
    setBusy(target);setError('');
    try{
      const result=await api<Decision>(`/workflow/reviews/${item.id}/${target==='approved'?'approve':'reject'}`,{method:'POST',
        body:{expected:item.status,...(target==='rejected'?{reason,atSec,note:note.trim()}:{})}});
      setRejecting(false);onDecided(result,target);
    }catch(e){
      if(e instanceof HttpError&&['WORKFLOW_REVIEW_CHANGED','WORKFLOW_REVIEW_SUPERSEDED','WORKFLOW_REVIEW_MISSING'].includes(e.code)){onChanged(e.message);return;}
      setError(problem(e));
    }finally{setBusy(undefined);}
  };
  const decided=item.status!=='pending_review';
  return <section className="cr-stage" aria-label={'审片：'+item.title}>
    <div className="cr-screen">
      <video ref={video} src={src||undefined} controls playsInline preload="metadata" aria-label={item.title+' 小样'}
        onLoadedMetadata={()=>{if(resume.current&&video.current)video.current.currentTime=resume.current;}}
        onTimeUpdate={event=>setClock(event.currentTarget.currentTime)} onSeeked={event=>setClock(event.currentTarget.currentTime)} onError={playError}/>
      {broken&&<div className="cr-broken" role="alert"><p>小样没放出来</p><button type="button" onClick={()=>void renew()}>再试一次</button></div>}
    </div>
    <div className="cr-desk">
      <div className="cr-facts"><h2>{item.title}</h2>
        <p>{[item.talent,item.submitterName??'没认出提交人',item.groupName,item.durationSec!==null&&clipTime(item.durationSec),item.revision>1&&`第 ${item.revision} 版`].filter(Boolean).join(' · ')}</p></div>
      {item.versions.length>1&&<ol className="cr-versions" aria-label="这条片的前后版">{item.versions.map(v=>
        <li key={v.id}><button type="button" aria-current={v.id===item.id||undefined} onClick={()=>{if(v.id!==item.id)onVersion(v.id);}}>
          <b>第 {v.revision} 版</b><span data-status={v.status}>{workflowReviewStatusLabel[v.status]}</span>
          <small>{v.reject?[v.reject.label,v.reject.atSec!==null&&clipTime(v.reject.atSec)].filter(Boolean).join(' '):stamp.format(v.registeredAt)+' 交'}</small></button></li>)}</ol>}
      {item.reject&&<div className="cr-verdict" data-status="rejected"><b>{item.reject.label}</b>
        {item.reject.atSec!==null&&<button type="button" onClick={()=>seek(item.reject!.atSec!)}>看 {clipTime(item.reject.atSec)}</button>}
        {item.reject.note&&<p>{item.reject.note}</p>}</div>}
      {decided&&<p className="cr-by">{item.decidedBy} {stamp.format(item.decidedAt!)} {workflowReviewStatusLabel[item.status]}{item.superseded&&'，剪辑已交新版'}</p>}
      {rejecting?<form className="cr-reject" onSubmit={event=>{event.preventDefault();void send('rejected');}}>
        <fieldset disabled={!!busy}><legend>哪里不对</legend>
          <div className="cr-reasons" role="radiogroup" aria-label="打回原因">{workflowRejectReasons.map(([code,label])=>
            <button key={code} type="button" role="radio" aria-checked={reason===code} onClick={()=>{setReason(code);setError('');}}>{label}</button>)}</div>
          <div className="cr-time"><button type="button" onClick={()=>setAtSec(Math.round((video.current?.currentTime??0)*10)/10)}>标记当前秒数 {clipTime(clock)}</button>
            {atSec===null?<span>没标时间点</span>:<span className="cr-mark">问题在 <b>{clipTime(atSec)}</b><button type="button" aria-label="去掉时间点" onClick={()=>setAtSec(null)}>×</button></span>}</div>
          <textarea ref={noteBox} aria-label="打回备注" placeholder={reason==='other'?'写一句哪里不对':'补一句怎么改（可不写）'} rows={2} maxLength={WORKFLOW_NOTE_LIMIT} value={note} onChange={event=>setNote(event.target.value)}/>
        </fieldset>
        {error&&<p className="cr-error" role="alert">{error}</p>}
        <div className="cr-actions"><button type="button" className="cr-quiet" disabled={!!busy} onClick={()=>{setRejecting(false);setError('');}}>取消</button>
          <button type="submit" className="cr-no" disabled={!!busy}>{busy?'正在打回…':'确认打回'}</button></div>
      </form>:<>
        {error&&<p className="cr-error" role="alert">{error}</p>}
        {item.canDecide?<div className="cr-actions">
          {item.status!=='rejected'&&<button type="button" className={item.status==='approved'?'cr-quiet':'cr-no'} disabled={!!busy} onClick={openReject}>{item.status==='approved'?'改成打回':'打回'}</button>}
          {item.status!=='approved'&&<button type="button" className={item.status==='rejected'?'cr-quiet':'cr-yes'} disabled={!!busy} onClick={()=>void send('approved')}>{busy==='approved'?'正在提交…':item.status==='rejected'?'改成通过':'通过'}</button>}
        </div>:!item.superseded&&<p className="cr-by">这条由提交人、组长或管理员来审</p>}
      </>}
    </div>
  </section>;
}

export function WorkflowReviewPage({user,theme}:{user:CurrentUser;theme:string}){
  const companyHeader=useCompanyHeader(),wide=useWide();
  const [query,setQuery]=useState<Query>({status:'pending_review',talent:'',userId:'',groupId:''});
  const [data,setData]=useState<ReviewPage>(),[error,setError]=useState(''),[loading,setLoading]=useState(true),[toast,setToast]=useState('');
  const [openId,setOpenId]=useState<string|null>(null);
  // 从某一条点进它的另一版来看：名单里还停在原来那条，换一条看就自动收起。
  const [peek,setPeek]=useState<{from:string;item:WorkflowReviewItem}>();
  const run=useRef(0),skew=useRef(0),loadedAt=useRef(0),openCard=useRef<HTMLLIElement>(null);
  const load=useCallback(async(next:Query,page=1,append=false)=>{
    const id=++run.current;
    setLoading(true);setError('');
    try{
      const result=await api<ReviewPage>(address(next,page));
      if(id!==run.current)return;
      skew.current=result.now-Date.now();loadedAt.current=Date.now();
      setData(old=>append&&old?{...result,items:[...old.items,...result.items.filter(item=>!old.items.some(had=>had.id===item.id))]}:result);
    }catch(e){if(id===run.current)setError(problem(e));}
    finally{if(id===run.current)setLoading(false);}
  },[]);
  useEffect(()=>{void load(query);},[load,query]);
  useEffect(()=>()=>{run.current++;},[]);
  // 切回这个页面时，离上次读超过一分钟就刷新一遍，别对着旧名单审。
  useEffect(()=>{
    const back=()=>{if(document.visibilityState==='visible'&&Date.now()-loadedAt.current>60_000&&!openId)void load(query);};
    document.addEventListener('visibilitychange',back);return()=>document.removeEventListener('visibilitychange',back);
  },[load,query,openId]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),4000);return()=>clearTimeout(timer);},[toast]);
  const items=data?.items??[];
  // 宽屏右边不空着：没选时放第一条。窄屏等他自己点。
  const picked=items.find(item=>item.id===openId)??(wide?items[0]:undefined);
  const open=picked&&peek?.from===picked.id?peek.item:picked;
  useLayoutEffect(()=>{if(!wide&&openId)openCard.current?.scrollIntoView({block:'start',behavior:'instant'});},[openId,wide]);

  const change=(part:Partial<Query>)=>{setPeek(undefined);setOpenId(null);setQuery(old=>({...old,...part}));};
  const show=(id:string|null)=>{setPeek(undefined);setOpenId(id);};
  const showVersion=async(id:string)=>{
    if(!picked)return;
    if(items.some(item=>item.id===id)){show(id);return;}
    try{const {item}=await api<{item:WorkflowReviewItem}>('/workflow/reviews/'+id);setPeek({from:picked.id,item});}
    catch(e){setToast(problem(e));}
  };
  const replace=useCallback((item:WorkflowReviewItem)=>{
    setData(old=>old&&{...old,items:old.items.map(had=>had.id===item.id?item:had)});
    setPeek(old=>old?.item.id===item.id?{...old,item}:old);
  },[]);
  const decided=(before:WorkflowReviewItem)=>({item,workspaceReturned}:Decision,target:'approved'|'rejected')=>{
    const at=items.findIndex(had=>had.id===before.id),following=items[at+1]??items[at-1];
    const said=target==='approved'?'已通过':'已打回，剪辑会收到意见'+(workspaceReturned?'；工作台那条回到“可以发”':'');
    // 审的是点进来看的另一版，不在眼前这个名单里，重新读一遍就对了。
    if(at<0){setToast(said);setPeek(undefined);void load(query);return;}
    setData(old=>old&&{...old,items:old.items.filter(had=>had.id!==item.id),total:Math.max(0,old.total-1),
      counts:{...old.counts,[before.status]:Math.max(0,old.counts[before.status]-1),[target]:old.counts[target]+1}});
    setToast(said);
    show(following?.id??null);
    if(items.length<=1)void load(query);
  };
  const changed=(message:string)=>{setToast(message);show(null);void load(query);};
  const stage=open&&<Stage key={open.id+open.status} item={open} skew={skew.current} onDecided={decided(open)} onChanged={changed} onItem={replace} onVersion={id=>void showVersion(id)}/>;
  const picker=(label:string,value:string,all:string,options:{id:string;text:string}[],pick:(value:string)=>void):ReactNode=>
    options.length>0&&<label className="cr-pick"><span>{label}</span><select aria-label={label} value={value} onChange={event=>pick(event.target.value)}>
      <option value="">{all}</option>{value&&!options.some(o=>o.id===value)&&<option value={value}>{value}</option>}{options.map(o=><option key={o.id} value={o.id}>{o.text}</option>)}</select></label>;
  const filtered=!!(query.talent||query.userId||query.groupId);
  const empty=filtered?'这个筛选下没有片子':query.status==='pending_review'?'都审完了，剪好新的会排到这里':query.status==='approved'?'还没有通过的片子':'没有打回的片子';
  const board=<main className="cr-main">
    {companyHeader?<CompanyPageHead title="云审片" section="剪辑与投流" description="剪好的片先在这里看小样，通过或打回重剪" metric={data&&<><b>{data.counts.pending_review}</b> 条待审</>}/>:<h1>云审片</h1>}
    <div className="cr-bar"><div className="cr-tabs" role="group" aria-label="审片状态">{workflowReviewStatuses.map(status=>
      <button key={status} type="button" aria-pressed={query.status===status} onClick={()=>change({status})}>{workflowReviewStatusLabel[status]}{data&&<b>{data.counts[status]}</b>}</button>)}</div>
      {picker('达人',query.talent,'全部达人',(data?.talents??[]).map(t=>({id:t.name,text:`${t.name}（${t.count}）`})),talent=>change({talent}))}
      {picker('提交人',query.userId,'全部提交人',(data?.submitters??[]).map(s=>({id:s.id,text:`${s.name}（${s.count}）`})),userId=>change({userId}))}
      {(data?.groups.length??0)>1&&picker('组',query.groupId,'全部组',data!.groups.map(g=>({id:g.id,text:g.name})),groupId=>change({groupId}))}
    </div>
    {query.status==='approved'&&<p><a href="/workspace/mobile-publish?from=reviews">去填手机发布单 →</a></p>}
    {error&&<div className="cr-notice" role="alert"><span>{error}</span><button type="button" onClick={()=>void load(query)}>重试</button></div>}
    {!data?loading&&<p className="cr-empty" role="status">正在读片子…</p>:!items.length?!error&&<p className="cr-empty" role="status">{loading?'正在读片子…':empty}</p>:
      <div className="cr-split"><div className="cr-queue"><ul aria-label={workflowReviewStatusLabel[query.status]} aria-busy={loading}>{items.map(item=>{
        const on=picked?.id===item.id;
        return <li key={item.id} ref={on?openCard:undefined} data-open={on||undefined}>
          <button type="button" className="cr-card" aria-expanded={on} onClick={()=>show(on&&!wide?null:item.id)}>
            <span className="cr-play" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M7 4.5v11l9-5.5z"/></svg></span>
            <span className="cr-text"><b>{item.title}</b><small>{[item.talent,item.submitterName,item.revision>1&&`第 ${item.revision} 版`,item.superseded&&'已交新版'].filter(Boolean).join(' · ')}</small>
              {item.reject&&<small className="cr-why">{item.reject.label}{item.reject.atSec!==null&&' '+clipTime(item.reject.atSec)}{item.reject.note&&'：'+item.reject.note}</small>}</span>
            <span className="cr-when">{item.durationSec!==null&&<b>{clipTime(item.durationSec)}</b>}<small>{stamp.format(item.decidedAt??item.registeredAt)}</small></span>
          </button>
          {on&&!wide&&stage}
        </li>;})}</ul>
        {items.length<data.total&&<button type="button" className="cr-more" disabled={loading} onClick={()=>void load(query,Math.floor(items.length/data.pageSize)+1,true)}>{loading?'正在读…':`还有 ${data.total-items.length} 条，再看一页`}</button>}
      </div>{wide&&<div className="cr-side">{stage}</div>}</div>}
    <div className="cr-toast" role="status" aria-live="polite">{toast}</div>
  </main>;
  if(companyHeader)return <div className="cr-page cr-company" data-theme={theme}>{board}</div>;
  const nav=memberNav('reviews',route=>goPage('/workspace'+(route==='workbench'?'':'/'+route)),true,user.teamLead);
  return <div className={'hb cr-page cr-member'+(theme==='dark'?' theme-dark':'')} data-theme={theme}>
    <header className="cr-top"><div className="cr-logo"><svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="1" y="7" width="4" height="7" rx="2" fill="currentColor"/><rect x="8" y="2" width="4" height="16" rx="2" fill="currentColor"/><rect x="15" y="5" width="4" height="12" rx="2" fill="#f5a623"/>
    </svg><div><b>好麦</b><small>{user.groupName} · {user.name}</small></div></div><TopNav items={nav}/></header>
    {board}
  </div>;
}
