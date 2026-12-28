import {currentVideoData,currentReadState,videoScanLabel,unreadVideoAccountIds} from '../../utils/video-data-roster';
import {rankVideoRows,videoPeriodPlays,compareVideoPlays} from '../../../shared/video-data-ranking';
import {ScanRows} from '../overview/ScanRows';
import {PollTimeoutNotice} from '../../utils/poll-timeout';
import {useCallback,useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import type {VideoData} from '../../../server/modules/video/video-data';
import {TalentBoard} from '../talent/TalentBoard';
import {CompanyTalentsPage} from '../library/CompanyDataPages';
import {CompanyHaitun} from '../accounts/CompanyHaitun';
import {CompanyVideos,type CompanyVideoBoardValues} from '../accounts/CompanyVideos';
import {companyPaths,memberCompanyLocation} from '../../utils/company-navigation';
import {ProgressiveDataView as DataView} from '../overview/ProgressiveDataView';
import {DataWatch,requestVideoPreview,type PreviewResult} from './DataWatch';
import {AdLedgerProvider,adAsFilm} from '../talent/AdLedger';
import type {AdFilm} from '../../../shared/ad';
import {api,copyText,logoutRequest} from '../../utils/api';
import {memberNav} from '../../utils/navigation';
import {useCompanyHeader} from '../../hooks/company-header-context';
import type {MemberRoute} from '../../utils/navigation';
import {PrototypeModal,Sheet} from '../../components/ui';
import {AvatarEditor} from '../../components/Avatar';
import {LoginArrivalContext} from '../auth/LoginDoor';
import {dataPath,dataScope,initialScope} from '../../utils/data-path';
import {heat,useVisibleClock,type AliveRecord,type Battle} from './AliveMotion';
import type {Dashboard} from '../../../shared/core/dashboard';
import {goPage,useVideoRead,videoNumber as num,videoReadProblemMessage,videoTime as time} from '../../hooks/video-read';
import {SelectionTodo,useRecentCommentSelection,selectionWash} from '../publish/CommentSelection';
import {selectionForFilm,type SelectionFilm} from '../../utils/comment-selection-state';

type Film=VideoData['films'][number];

type LoadShape={big:string;minis:string[];groups:number;people:number;accounts:number;multiAccount:boolean};
const placeholders=(count:number)=>Array.from({length:count},(_,i)=>({id:i,delay:i*85}));
const wheelShape=(text:string)=>text.replace(/[0-9]/g,'0');
const exitSlots=(count:number)=>placeholders(Math.max(0,count)).map(p=>({...p,cls:'vd-slot-exit'}));
const waitingNumber='000,000';
// Built once: the page re-renders every 30 seconds and formats a date per film (1700 on the company page).
const monthDay=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
const monthDayTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const keyboard=(f:()=>void)=>(e:React.KeyboardEvent)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();f();}};
export {loginVideoDataPath} from '../../utils/data-path';
export function DataPage({user,theme,onNavigate,digitalEnabled=false,onLogout,companySection}:{user:CurrentUser;theme:string;onNavigate?:(route:MemberRoute)=>void;digitalEnabled?:boolean;onLogout:()=>void;companySection?:'ad'|'talents'}){
  const [interrupt,setInterrupt]=useState(0),[me,setMe]=useState(false);
  const companyHeader=useCompanyHeader(()=>setMe(true));
  const inCompany=companyHeader&&(user.role==='admin'||user.role==='leader');
  const section=inCompany?companySection:undefined;
  const [boardReady,setBoardReady]=useState(false);
  const boardInitialized=useCallback(()=>setBoardReady(true),[]);
  const [scope,setScope]=useState<'me'|'team'>(()=>initialScope(user));
  const [locationKey,setLocationKey]=useState(location.search),[period,setPeriod]=useState<'day'|'week'|'month'>('day'),[mode,setMode]=useState('person');
  const [snapshot,setSnapshot]=useState<{data:VideoData;key:string;motion:'enter'|'change'|'static'|'landing';serial:number;arrivals:number;flowVersion:number;rowsVersion:number;fromShape?:LoadShape}>();
  const prior=useRef<VideoData>();
  const [battle,setBattle]=useState<Battle>();
  const [battleVersion,refreshBattle]=useState(0);
  const nowTick=useVisibleClock(30_000,!!snapshot);
  useEffect(()=>{
    if(section)return;
    let active=true;
    const load=async()=>{
      if(document.hidden)return;
      try {
        if(user.role==='member'){
          const d=await api<{now:number;planned:number;published:number}>('/workspace/publish-day');
          if(active)setBattle({total:d.published,planned:d.planned,now:d.now});
        }else{
          const d=await api<Dashboard>('/dashboard?period=day');
          const standings=user.role==='admin'?d.publishDay?.people:d.publishDay?.rows;
          const people=standings?standings.map(p=>({id:p.id,name:p.name,count:p.published})):d.members.map(p=>({id:p.id,name:p.name,count:p.pub}));
          if(active)setBattle({total:d.publishDay?.published??d.total.pub,planned:d.publishDay?.planned,rank:people,now:d.now});
        }
      }catch{ /* Keep the last successful battle data. */ }
    };
    void load();
    document.addEventListener('visibilitychange',load);
    return()=>{active=false;document.removeEventListener('visibilitychange',load);};
  },[user.id,user.role,battleVersion,section]);
  const committed=useRef<string>(), pending=useRef(false), snap=useRef(false), manual=useRef(false);
  const changeScope=()=>{
    snap.current=pending.current||!!document.querySelector('.data-page .hero .pm-odometer')?.closest('.hero')?.getAnimations({subtree:true}).some(a=>a.playState==='running'||a.pending);
    pending.current=true;
    setInterrupt(n=>n+1);
  };
  const [failure,setFailure]=useState<{key:string;message:string}>(),[waitingKey,setWaitingKey]=useState<string>();
  const waiting=useRef<string>(),waitTimer=useRef<ReturnType<typeof setTimeout>>(),shapes=useRef(new Map<string,LoadShape>());
  const[toast,setToast]=useState(''),[filter,setFilter]=useState('all'),[selectedAccount,setAccount]=useState<string>();
  const [drawer,setDrawer]=useState<string>(),[assign,setAssign]=useState<Film>(),[assignee,setAssignee]=useState(''),[assignPeople,setAssignPeople]=useState<any[]>([]),[busy,setBusy]=useState(false);
  const [watching,setWatching]=useState<string>();
  const [adWatching,setAdWatching]=useState<Film>();
  const [previewOverride,setPreviewOverride]=useState<{film:Film;state:PreviewResult['state']}>();
  const watchTrigger=useRef<HTMLElement>();
  const generation=useRef(0),mounted=useRef(true),loadedAt=useRef(Date.now()),toastTimer=useRef<ReturnType<typeof setTimeout>>();
  const query=new URLSearchParams(section?'':locationKey),groupId=user.role==='admin'?query.get('group'):null,userId=query.get('person'),talentId=userId?null:query.get('talent');
  const activeScope=dataScope(user,scope);
  const arrival=useRef(useContext(LoginArrivalContext));
  const scopeKey=[activeScope,period,groupId,userId,talentId].join(':');
  // Natural metrics already include all three periods. Keep this same viewer's
  // mounted company/group view during a period-only ad refresh, avoiding a full
  // teardown and scroll jump. Scope/person/talent changes still discard it.
  const periodOnly=(user.role==='admin'||user.role==='leader')&&!userId&&!talentId&&snapshot&&snapshot.key===[activeScope,snapshot.data.period,groupId,userId,talentId].join(':');
  const loadedData=snapshot?.key===scopeKey||periodOnly?snapshot?.data:undefined;
  const [roster,setRoster]=useState<string[]>();
  const data=loadedData?currentVideoData(loadedData,roster):undefined;
  const error=failure?.key===scopeKey?failure.message:'';
  const phase=error&&!data?'failed':!data&&waitingKey===scopeKey?'waiting':data&&snapshot?.motion==='landing'?'landing':undefined;
  const standby=phase==='waiting'||phase==='failed';
  const accountId=selectedAccount??(userId||inCompany?query.get('account'):'')??'';
  const account=data?.accounts.some(a=>a.id===accountId)?accountId:'';
  const timeoutNotice=useRef(new PollTimeoutNotice());
  const reload=useCallback(async(observedAt?:number,background=false)=>{
    const serial=++generation.current;
    clearTimeout(waitTimer.current);
    setFailure(undefined);
    if(waiting.current!==scopeKey){waiting.current=undefined;setWaitingKey(undefined);}
    if(committed.current!==scopeKey)waitTimer.current=setTimeout(()=>{
      if(serial===generation.current){waiting.current=scopeKey;setWaitingKey(scopeKey);}
    },300);
    try{
      const path=dataPath(activeScope,period,groupId,userId,talentId);
      const d=await (arrival.current?.take<VideoData>(path)??api<VideoData>(path,{timeoutMs:background?20000:undefined}));
      if(!mounted.current||serial!==generation.current)return;
      const switched=committed.current!==scopeKey;
      const old=prior.current;
      const arrivals=!switched&&old?.summary.yesterdayPlays!=null&&d.summary.yesterdayPlays!=null&&d.summary.yesterdayPlays>old.summary.yesterdayPlays?serial:0;
      const previousPeople=new Map(old?.people.map(p=>[p.id,p.yesterdayPlays]));
      const peopleChanged=!switched&&d.people.some(p=>previousPeople.has(p.id)?previousPeople.get(p.id)!==p.yesterdayPlays:!!p.yesterdayPlays);
      const flowChanged=!switched&&(peopleChanged||d.summary.yesterdayPlays!==old?.summary.yesterdayPlays||
        d.summary.dailyPlays?.join(',')!==old?.summary.dailyPlays?.join(','));
      const oldPlays=new Map(old?.accounts.map(a=>[a.id,a.yesterdayPlays]));
      const accountsChanged=!switched&&d.accounts.some(a=>oldPlays.get(a.id)!==a.yesterdayPlays);
      const motion=switched?(periodOnly?'change':waiting.current===scopeKey?'landing':'enter'):!snap.current&&(flowChanged||accountsChanged||observedAt&&manual.current)?'change':'static';
      waiting.current=undefined;setWaitingKey(undefined);
      pending.current=false;snap.current=false;
      if(observedAt)manual.current=false;
      committed.current=scopeKey;prior.current=d;
      loadedAt.current=Date.now();
      const summary=d.summary;
      const shape={big:wheelShape(num(summary.yesterdayPlays)),minis:[num(summary.riseCount),d.isMine?num(summary.sharesYesterday):summary.readCount+' / '+summary.accountCount,num(summary.total30)].map(wheelShape),
        groups:d.groups.length,people:d.people.length,accounts:d.accounts.length,multiAccount:d.accounts.length>1};
      if(shapes.current.size>=32&&!shapes.current.has(scopeKey))shapes.current.delete(shapes.current.keys().next().value!);
      const fromShape=shapes.current.get(scopeKey);
      shapes.current.set(scopeKey,shape);
      timeoutNotice.current.success();
      setSnapshot(previous=>({data:d,key:scopeKey,motion,serial,arrivals,flowVersion:switched?0:flowChanged?serial:previous?.flowVersion??0,rowsVersion:flowChanged||accountsChanged?serial:previous?.rowsVersion??0,fromShape}));
    }catch(e){
      if(mounted.current&&serial===generation.current){
        pending.current=false;
        if(committed.current!==scopeKey){waiting.current=scopeKey;setWaitingKey(scopeKey);}
        const show=(message:string)=>setFailure({key:scopeKey,message});
        if(!background||!timeoutNotice.current.failure(e,show))show((e as Error).message||'暂时拿不到数据，请再试一次');
      }
    }finally{if(serial===generation.current)clearTimeout(waitTimer.current);}
  },[activeScope,period,groupId,userId,scopeKey]);
  const read=useVideoRead(reload,user.role==='member');
  const uploadsPending=!!data?.accounts.some(a=>a.upload?.state==='pending');
  useEffect(()=>{
    if(!uploadsPending)return;
    const timer=setInterval(()=>{if(!document.hidden)void reload(undefined,true);},30000);
    return ()=>clearInterval(timer);
  },[uploadsPending,reload]);
  const rosterKey=read.state?.accountIds?.slice().sort().join(',');
  const previousRoster=useRef<string>();
  useLayoutEffect(()=>{
    const ids=read.state?.accountIds;
    setRoster(ids);
    if(!ids||activeScope!=='me'||userId||talentId)return;
    const previous=previousRoster.current;
    if(previous===rosterKey||previous===undefined&&!loadedData?.isMine)return;
    previousRoster.current=rosterKey;
    // Either the first roster or the first personal response can arrive last.
    // Refresh the whole result so films, alerts and deduplicated totals agree.
    const current=new Set(ids);
    if(previous!==undefined||loadedData?.accounts.some(a=>!current.has(a.id))){
      setSnapshot(undefined);
      void reload();
    }
  },[read.state?.accountIds,rosterKey,loadedData,activeScope,userId,talentId,reload]);
  const selection=useRecentCommentSelection();
  const priorSelections=useRef<Map<string,string>>();
  useLayoutEffect(()=>{
    if(!data)return;
    const states=new Map((data.selectionFilms??data.films).map(film=>{
      const row=selectionForFilm(film,selection.rows);
      return [film.id,row?[row.status,row.reason,row.running,row.dueAt,row.scheduledAt].join(':'):''];
    }));
    const before=priorSelections.current;priorSelections.current=states;
    if(!before||![...states].some(([id,state])=>before.has(id)&&before.get(id)!==state))return;
    // Pending entry washes must not look like other films changed selection status.
    document.querySelectorAll('.mrows > .row[data-i]').forEach(row=>{
      row.getAnimations().forEach(animation=>{
        const effect=animation.effect;
        if(effect instanceof KeyframeEffect&&effect.getKeyframes().some(frame=>frame.backgroundColor!==undefined))animation.cancel();
      });
    });
  },[data,selection.rows]);
  const revealSelection=(film:SelectionFilm)=>{
    setFilter('all');setAccount(film.accountId);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const row=Array.from(document.querySelectorAll<HTMLElement>('.mrows [data-i]')).find(el=>el.dataset.i===film.id);
      row?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'center'});
      selectionWash(row??null);
      if(row&&!matchMedia('(prefers-reduced-motion: reduce)').matches)row.querySelector('.cs-scan-row')?.animate([{transform:'translateX(-62%)',opacity:0},{opacity:1,offset:.15},{opacity:1,offset:.8},{transform:'translateX(62%)',opacity:0}],{duration:1100,easing:'cubic-bezier(.45,0,.2,1)'});
    }));
  };
  useEffect(()=>{mounted.current=true;void reload();const timer=setInterval(()=>{if(!document.hidden){void reload(undefined,true);refreshBattle(n=>n+1);}},300000);return()=>{mounted.current=false;generation.current++;clearTimeout(waitTimer.current);clearInterval(timer);};},[reload]);
  useEffect(()=>{let last=location.search;const changed=()=>{if(last===location.search)return;last=location.search;changeScope();setLocationKey(last);setDrawer(undefined);setWatching(undefined);setFilter('all');setAccount(undefined);};window.addEventListener('popstate',changed);return()=>window.removeEventListener('popstate',changed);},[]);
  useEffect(()=>()=>clearTimeout(toastTimer.current),[]);
  useLayoutEffect(()=>{
    if(inCompany){setDrawer(undefined);setWatching(undefined);setAdWatching(undefined);setAssign(undefined);setToast('');setMe(false);}
  },[inCompany,section]);
  const overlayOpen=!!(drawer||assign||watching);
  useEffect(()=>{if(!overlayOpen)return;const old=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=old;};},[overlayOpen]);
  useEffect(()=>{if(!drawer&&!assign)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape'){setDrawer(undefined);setAssign(undefined);}};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close);},[drawer,assign]);
  const say=(s:string)=>{setToast(s);clearTimeout(toastTimer.current);toastTimer.current=setTimeout(()=>setToast(''),2600);};
  const copy=async(text:string)=>{try{await copyText(text);say('复制好了，去微信说');}catch(e){say((e as Error).message);}};
  const chooseScope=(next:'me'|'team')=>{if(next===scope&&!userId)return;if(!userId)changeScope();setScope(next);setAccount(undefined);setFilter('all');try{localStorage.setItem('haomai.video-data.scope',next);}catch{}if(userId)goPage('/workspace/data');};
  const mayRewrite=(f:Film)=>f.canRewrite&&user.role==='member'&&!!data?.isMine&&!data.readOnly;
  const rewrite=(f:Film)=>{if(mayRewrite(f))goPage('/workspace/hot?dataVideo='+encodeURIComponent(f.videoId!));};
  const openAssign=async(f:Film)=>{if(!data?.canAssign||!f.canRewrite||matchMedia('(max-width:900px)').matches)return;setAssignee('');setAssign(f);try{const d=await api('/dashboard');setAssignPeople(d.members.filter((p:any)=>p.id!==f.ownerId&&p.status==='active'));}catch(e){say((e as Error).message);}};
  const previewStatus=(film:Film)=>previewOverride?.film===film?previewOverride.state:
    film.previewAvailable===undefined?'disabled':film.previewAvailable?'ready':'missing';
  const openWatch=(film:Film,event?:React.MouseEvent<HTMLElement>)=>{
    const origin=event?.currentTarget;
    if(!drawer){
      const button=origin?.matches('[role="button"],button')?origin:origin?.querySelector<HTMLElement>('.vd-watch-cover');
      watchTrigger.current=button??(document.activeElement instanceof HTMLElement?document.activeElement:undefined);
    }
    setDrawer(undefined);
    setWatching(film.id);
  };
  const closeWatch=()=>{
    setWatching(undefined);
    const origin=watchTrigger.current;
    requestAnimationFrame(()=>{if(origin?.isConnected)origin.focus({preventScroll:true});});
  };
  const openFilm=(film:Film,event?:React.MouseEvent<HTMLElement>)=>{
    setAdWatching(undefined);
    const status=previewStatus(film);
    if(status!=='disabled'||film.ad||film.adToday){openWatch(film,event);return;}
    const origin=event?.currentTarget;
    watchTrigger.current=origin??(document.activeElement instanceof HTMLElement?document.activeElement:undefined);
    setDrawer(film.id);
    // The watch return above currently leaves only 'disabled' here.
    if((status as PreviewResult['state'])==='missing')void requestVideoPreview(film).then(result=>{if(mounted.current)setPreviewOverride({film,state:result.state});}).catch(()=>{});
  };
  const watched=watching?(adWatching?.id===watching?adWatching:data?.films.find(film=>film.id===watching)):undefined;
  const openAdFilm=(f:AdFilm)=>{if(!f.matched)return;const latest=adAsFilm(f),existing=data?.films.find(v=>v.id===f.filmId);const film=existing?{...existing,ad:latest.ad,adToday:latest.adToday}:latest;setAdWatching(film);openWatch(film);};
  const showGroup=(id:string)=>goPage((user.role==='member'?memberCompanyLocation(companyPaths.data):companyPaths.data)+'?group='+encodeURIComponent(id));
  const showPerson=(id:string,accountId?:string)=>{const q=new URLSearchParams();if(groupId)q.set('group',groupId);q.set('person',id);if(accountId)q.set('account',accountId);goPage((user.role==='member'?'/workspace/data':companyPaths.data)+'?'+q);};
  const dataHome=user.role==='member'?'/workspace/data':companyPaths.data;

  const back=()=>{if(talentId){if(user.role!=='member'&&!data?.isMine)setMode('person');goPage(dataHome);return;}if(userId){goPage((user.role==='member'?'/workspace/data':companyPaths.data)+(groupId?'?group='+encodeURIComponent(groupId):''));}else goPage(user.role==='member'?memberCompanyLocation(companyPaths.data):companyPaths.data);};
  // 方案丙：管理员、组长的入口清单全站一份（navigation.ts）。
  const navigation=user.role==='member'?memberNav('data',r=>onNavigate?onNavigate(r):goPage('/workspace'+(r==='workbench'?'':'/'+r)),digitalEnabled,!!user.teamLead):[];
  const v:any={standaloneHeader:!companyHeader,dataPage:true,dataDark:theme==='dark',themeClass:'hb data-page'+(theme==='dark'?' theme-dark':''),avatarUser:user,openMe:()=>setMe(true),pmLoaded:!!data||!!error,pmScope:scopeKey,aliveBattle:data?battle:undefined,dataPhase:phase,pmBigDelay:snapshot?.motion==='enter'?855:snapshot?.arrivals?900:0,pmMiniDelay:snapshot?.motion==='enter'?855:0,pmCompareDelay:snapshot?.motion==='enter'?855:0,pmDataMotion:data?snapshot?.motion:undefined,pmDataSerial:snapshot?.serial,pmDataInterrupt:interrupt,pmDataList:[snapshot?.key,snapshot?.rowsVersion,filter,account,mode].join(':'),pmDataDrawer:drawer,brandSub:user.role==='admin'?'管理员':user.groupName+(user.role==='leader'?' · 组长':user.teamLead?' · 小组长':''),nav:navigation,showRolePicker:false,showPrototypeNote:false,showPrototypeSettings:false,showWorkbench:false,isTeamLead:!!user.teamLead,scopes:[['me','我的号'],['team','我的小组']].map(([id,label])=>({label,cls:scope===id?'on':'',sel:scope===id,pick:()=>chooseScope(id as 'me'|'team')})),error,backgroundError:!!error&&!!data,reload:()=>void reload(),ready:!!data||standby,toast,hasBack:!!groupId||!!userId||!!talentId,back,backLabel:talentId?'‹ 回到达人跑量':userId?'‹ 回到跑量排行':'‹ 回到全公司',closeAll:()=>setDrawer(undefined),stopProp:(e:React.MouseEvent)=>e.stopPropagation(),assignmentDialog:null};
  Object.assign(v,{peopleHead:'组员',lastHead:'数据什么时候拿的'});
  if(standby){
    const shape=shapes.current.get(scopeKey);
    const company=user.role==='admin'&&!groupId&&!userId&&!talentId;
    const mine=activeScope==='me'&&!userId&&!talentId;
    const people=!company&&!mine&&!userId&&!talentId;
    const personalAccounts=!!talentId||!!userId&&(shape?.multiAccount??true);
    const defaults=['00',mine?'00':'00 / 00','0,000,000'];
    const digits=phase==='failed'?['—','—','—']:defaults.map((n,i)=>shape?.minis[i]?.includes('0')?shape.minis[i]:n);
    Object.assign(v,{standby,waitingForData:phase==='waiting',heroLabel:'昨天',yesterday:phase==='failed'?'—':shape?.big.includes('0')?shape.big:waitingNumber,
      riseCount:digits[0],secondLabel:mine?'昨天新增转发':'今天拿到数据的号',secondValue:digits[1],total30:digits[2],
      todoTitle:mine?'今天先做这两件':company?'要看的':'要盯的',showGroups:company,showPeople:people,showHits:!mine&&!userId&&!talentId,
      showFilms:mine||!!userId||!!talentId,filmsTitle:mine?'我的片子':'片子',showAccounts:personalAccounts||people,personalAccounts,
      accountsTitle:personalAccounts?'视频号':'本组视频号',peopleTitle:user.teamLead?'我的小组 · 组员跑量':'组员跑量',
      periodLabel:({day:'昨天',week:'近 7 天',month:'本月'})[period],
      groupSlots:placeholders(shape?.groups??2),peopleSlots:placeholders(shape?.people??6),accountSlots:placeholders(shape?.accounts??4),
      filmSlots:placeholders(6),hitSlots:placeholders(6),
      aliveSculpture:placeholders(Math.min(24,shape?.people??6)).map(p=>({id:String(p.id),name:'',value:null}))});
  }
  if(data&&(!section||drawer)){const s=data.summary,mine=data.isMine,person=data.people.find(p=>p.id===userId),talent=talentId?data.talent:undefined,now=data.now+Math.max(0,nowTick-loadedAt.current);
    const cooldownAt=read.state?.cooldownAt;
    const readAt=cooldownAt===undefined?Math.max(s.readAt||0,read.state?.completedAt||0):cooldownAt??0;
    const cooldown=readAt>0&&now-readAt<1800000;
    const readState=mine?currentReadState(read.state,data.accounts):read.state,reading=readState?.status==='reading';
    const quotaReachedIds=new Set(mine?readState?.problems.filter(p=>p.result==='quota_reached').map(p=>p.accountId):undefined);
    const allQuotaReached=!!read.host&&!reading&&!!readState?.accountIds?.length&&
      readState.accountIds.every(id=>quotaReachedIds.has(id))&&readState.problems.every(p=>p.result==='quota_reached');
    const unreadAccountIds=unreadVideoAccountIds(data,readState?.problems);
    const lastTaken=(at:number|null|undefined)=>{if(!at)return '';const day=(t:number)=>Math.floor((t+8*3600000)/86400000),age=day(data.now)-day(at);return (age===0?'今天':age===1?'昨天':monthDay.format(at))+' '+time(at);};
    const relative=(at:number|null|undefined)=>{
      if(!at)return '';
      const minutes=Math.max(0,Math.floor((now-at)/60000));
      return minutes<1?'刚刚':minutes<45?minutes+' 分钟前':lastTaken(at);
    };
    const freshClass=(at:number|null|undefined)=>at&&now-at<45*60000?' alive-fresh':'';
    const freshness=(p:{readCount:number;accountCount:number;readAt:number|null;lastReadAt:number|null})=>p.readCount?p.readCount===p.accountCount?relative(p.readAt):relative(p.readAt)+' · '+p.readCount+'/'+p.accountCount+' 个号读到了':(p.lastReadAt?lastTaken(p.lastReadAt)+' · ':'')+'今天还没拿';
    const value=(p:Pick<VideoData['people'][number],'yesterdayPlays'|'week'|'month'>)=>videoPeriodPlays(p,period);
    const periodRows=<T extends VideoData['people'][number]|VideoData['groups'][number]|VideoData['teams'][number]>(rows:T[])=>
      data.period===period?rows:rankVideoRows(rows,period);
    // Once per render, not once per film or person (1700 films made this quadratic).
    const filmTop=data.filmMaxYesterdayPlays??Math.max(1,...data.films.map(f=>f.yesterdayPlays||0)),peopleTop=Math.max(1,...data.people.map(p=>value(p)||0));
    const hitRank=new Map(data.films.filter(f=>f.label==='up').slice(0,3).map((f,i)=>[f.id,i+1]));
    const film=(f:Film,index=0)=>({delay:700+Math.min(index,8)*80,id:f.id,selection:selectionForFilm(f,selection.rows),animateSelection:selection.revision>1,title:f.title,img:f.coverUrl,aliveCard:f.label==='up'?'true':undefined,rank:hitRank.get(f.id),medal:hitRank.has(f.id),subtitle:[f.account,f.product,monthDay.format(f.publishedAt)+' 发'].filter(Boolean).join(' · '),yesterday:f.yesterdayPlays===null?'—':(f.yesterdayPlaysEstimated?'约 ':'')+(f.yesterdayPlays>=0?'+':'')+num(f.yesterdayPlays),plays:num(f.plays),shares:num(f.shares),tag:f.tag,tagCls:f.label==='new'?'mid':f.label||'',why:f.why,numberCls:f.yesterdayPlays===null?'dash':f.label==='up'?'g':'',barCls:f.label==='up'?'g':'',width:Math.max(0,(f.yesterdayPlays||0)/filmTop*100),canListRewrite:f.label==='up'&&mayRewrite(f),canAssign:data.canAssign&&f.canRewrite,watchReady:previewStatus(f)==='ready',aria:previewStatus(f)==='ready'?'看这条片子':'看'+f.title+'的数字',open:(e?:React.MouseEvent<HTMLElement>)=>openFilm(f,e),openCard:previewStatus(f)==='ready'?(e:React.MouseEvent<HTMLElement>)=>{if(!(e.target instanceof Element&&e.target.closest('button')))openWatch(f,e);}:undefined,openKey:(e:React.KeyboardEvent)=>{if(e.target===e.currentTarget)keyboard(()=>openFilm(f))(e);},rewrite:(e?:React.MouseEvent)=>{e?.stopPropagation();rewrite(f);},assign:()=>void openAssign(f)});
    // A 达人 view works like a person's: his accounts filter his films.
    const personalAccounts=mine||!!talent||!!userId&&!!person&&person.id!==user.id&&(user.role!=='member'||!!user.teamLead)||!!inCompany&&!!groupId;
    const accounts=[...data.accounts].sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||(b.week.plays??-1)-(a.week.plays??-1)||a.name.localeCompare(b.name,'zh-CN'));
    const maxAccountPlays=Math.max(1,...accounts.map(a=>a.yesterdayPlays??0));
    const filmCounts=new Map<string,number>();
    for(const f of data.films)filmCounts.set(f.accountId,(filmCounts.get(f.accountId)??0)+1);
    const accountRows=accounts.map((a,index)=>{
      const picked=personalAccounts&&account===a.id;
      const accountReading=mine&&!!read.host&&reading&&(!readState.accountIds||readState.accountIds.includes(a.id))&&!readState.problems.some(p=>p.accountId===a.id);
      const newerReadProblem=!a.upload||(a.latestRead?.captured_at??0)>a.upload.capturedAt;
      const needsScan=!accountReading&&mine&&!!read.host&&(readState?.problems.some(p=>p.accountId===a.id&&['scan_required','not_logged_here'].includes(p.result))||newerReadProblem&&['scan_required','not_logged_here'].includes(a.latestRead?.result||''));
      const quotaReached=quotaReachedIds.has(a.id);
      const open=()=>{
        if(!personalAccounts){showPerson(a.user_id,a.id);return;}
        setAccount(picked?'':a.id);
        document.querySelector('#data-films-heading')?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      };
      return {id:a.id,name:a.name,note:talent?a.person+' · 近 30 天 '+(filmCounts.get(a.id)??0)+' 条':personalAccounts?'近 30 天 '+(filmCounts.get(a.id)??0)+' 条片子':a.person,
        yesterday:num(a.yesterdayPlays),riseCount:num(a.riseCount),weekPlays:num(a.week.coverage?.hasValues===false?null:a.week.plays),fans:num(a.fans),
        delay:snapshot?.motion==='landing'?600+Math.min(index,8)*60:150+Math.min(index,8)*90,width:(a.yesterdayPlays??0)/maxAccountPlays*100,barCls:a.riseCount?'g':'',cls:picked?'selected':'',picked:personalAccounts?picked:undefined,
        freshness:accountReading?'正在读':a.upload?.state==='pending'?'已拿到，正在上传':a.upload?.state==='failed'?'上传失败':quotaReached?'今天已读满 6 次':needsScan?'登录过期':a.missingAccountIds.length?(a.lastReadAt?lastTaken(a.lastReadAt)+' · ':'')+'今天还没拿':relative(a.readAt)+'读到',
        canScan:needsScan,scan:(e:React.MouseEvent)=>{e.stopPropagation();void read.scan(a.id);},
        freshCls:(a.missingAccountIds.length?'stale':'')+freshClass(a.readAt),open,openKey:keyboard(open),
        aria:personalAccounts?'只看‘'+a.name+'’的片子':'看'+a.person+'的‘'+a.name+'’的片子'};
    });
    const films=data.films.filter(f=>(!account||f.accountId===account)&&(filter==='all'||f.label===filter));
    let people:any[]=periodRows(data.people).map((p,index)=>({...p,lightId:p.id,delay:520+Math.min(index,8)*60,works:p.worksByPeriod[period],plays:num(value(p)),barCls:p.riseCount?'g':'',width:(value(p)||0)/peopleTop*100,freshness:freshness(p)+(p.sharedAccounts?.length?' · 共用 '+p.sharedAccounts.join('、'):''),freshCls:(p.readCount<p.accountCount?'stale':'')+freshClass(p.readAt),aliveValue:value(p),aria:'看'+p.name+'的片子',open:()=>showPerson(p.id),openKey:keyboard(()=>showPerson(p.id))}));
    const hasTeams=user.role!=='member'&&data.people.some(p=>p.teamLead);
    if(hasTeams&&mode==='team'){
      const leads=new Map(data.people.filter(p=>p.teamLead).map(p=>[p.id,p.name]));
      people=periodRows(data.teams).flatMap(total=>{
        const id='team:'+total.id,name=total.id==='unassigned'?'没分小组':leads.get(total.id)+' 的小组';
        const members=total.id==='unassigned'?people.filter(p=>!p.teamLead&&!leads.has(p.teamLeadId)):
          people.filter(p=>p.id===total.id||p.teamLeadId===total.id).sort((a,b)=>Number(b.id===total.id)-Number(a.id===total.id));
        const plays=value(total);
        return [{id,lightId:id,name,aliveValue:plays,accountCount:total?.accountCount,plays:num(plays),
          riseCount:total?.riseCount,works:total?.worksByPeriod[period],width:0,
          freshness:total?freshness(total):'',aria:name,open:()=>{},openKey:()=>{}},
          ...members.map(p=>({...p,lightId:id}))];
      });
    }
    const talentOnly=!userId&&!talent&&(mine||data.isCompany);
    const modes=talentOnly?[]:[['person','按人'],...(hasTeams?[['team','按小组']]:[])];
    const aliveRecords:AliveRecord[]=data.people.map(p=>({key:'person:'+p.id,name:p.name,count:p.yesterdayPlays,reads:p.readCount,fallback:'group:'+p.groupId}));
    if(mine&&!aliveRecords.length)aliveRecords.push({key:'me',name:user.name,count:s.yesterdayPlays,reads:s.readCount});
    const series=s.dailyPlays;
    const usual=series?.slice(1,6);
    const average=usual?.length===5&&usual.every(n=>n!==null)?usual.reduce<number>((n,p)=>n+(p||0),0)/5:undefined;
    const currentComplete=s.coverage.read===s.coverage.expected;
    const ratio=currentComplete&&average!==undefined&&s.yesterdayPlays!==null?(average>0?s.yesterdayPlays/average:s.yesterdayPlays>0?Infinity:1):undefined;
    Object.assign(v,{
      aliveRecords,aliveSeries:series,aliveRate:ratio,aliveImpulse:snapshot?.flowVersion,
      aliveSculpture:people.filter(p=>mode==='team'&&hasTeams?p.id.startsWith('team:'):true).map(p=>({id:p.id,name:p.name,value:p.aliveValue,riseCount:p.riseCount,accountCount:p.accountCount,freshness:p.freshness,open:mode==='team'&&hasTeams?undefined:p.open})),
      aliveHeat:ratio===undefined?undefined:heat(ratio),aliveHeatDetail:ratio===undefined?undefined:Number.isFinite(ratio)?'是平时的 '+ratio.toFixed(1)+' 倍':'前 5 天平均为 0',
      aliveTickerValue:num(s.yesterdayPlays),aliveTickerLabel:'昨天',aliveTickerDetail:'次播放'+(ratio===undefined?'':' · '+['降温','平稳','升温','爆了'][heat(ratio)])
    });
    const nativeProblems=readState?.problems?.filter(p=>!readState.accountIds||readState.accountIds.includes(p.accountId))??[];
    const readProblems=[...nativeProblems];
    for(const a of data.accounts){
      if(a.upload){
        const pending=a.upload.state==='pending';
        readProblems.push({accountId:a.id,accountName:a.name,result:pending?'upload_pending':'upload_failed',
          message:'“'+a.name+'”'+(pending?'已拿到，正在上传':'上传失败，暂时显示上次的数据')});
      }else if(!nativeProblems.length&&a.missingAccountIds.length){
        const result=a.latestRead?.result;
        readProblems.push({accountId:a.id,accountName:a.name,result:result==='ok'||!result?'failed':result,
          message:'“'+a.name+'”'+(result==='not_logged_here'?'还没在这台电脑登过':result==='failed'?'这次没读到，过会儿再拿一次':result==='scan_required'?'要扫一下码':'今天还没拿数据')});
      }
    }
    Object.assign(v,{isMine:mine,showFilms:mine||!!userId||!!talent,// A member's own films and the company's groups come first; the company-wide 达人 list follows them.
      showPeople:talentOnly?false:!mine&&!data.isCompany&&!userId&&!talent,showGroups:data.isCompany,showHits:!mine&&!userId&&!talent,showAccounts:talent?accounts.length>0:personalAccounts?accounts.length>1:!mine&&!data.isCompany&&!userId,personalAccounts,accountsTitle:personalAccounts?(mine?'我':talent?talent.name:person?.name??'本组')+'的 '+accounts.length+' 个号':'本组视频号',accountsHint:personalAccounts?'按昨天新增播放排 · 点一个号只看它的片子':s.accountCount+' 个 · 按昨天新增播放排',
      heroLabel:'昨天 · '+(talent?'达人'+talent.name+'的 '+s.accountCount+' 个号':person?person.name+'的 '+s.accountCount+' 个号':mine?'我的 '+s.accountCount+' 个号':data.isCompany?'全公司 '+data.groups.length+' 个组 · '+s.accountCount+' 个号':user.teamLead?'我的小组 '+data.people.length+' 个人 · '+s.accountCount+' 个号':'全组 '+s.accountCount+' 个号'),yesterday:num(s.yesterdayPlays),comparison:s.delta===null?(currentComplete?'前一天数据没拿全':'昨天数据没拿全'):s.delta>=0?'比前一天多 ':'比前一天少 ',comparisonNumber:s.delta===null?'':num(Math.abs(s.delta)),riseCount:num(s.riseCount),secondLabel:mine?'昨天新增转发':'今天拿到数据的号',secondValue:mine?num(s.sharesYesterday):s.coverage.read+' / '+s.coverage.expected,total30:num(s.total30),todoTitle:mine?'今天先做这两件':data.isCompany?'要看的':'要盯的',todoHint:mine?'看完就知道干什么':data.todos.length+' 件',
      todos:data.todos.map(t=>{const f=data.films.find(f=>f.id===t.filmId),allowed=t.action==='rewrite'?!!f&&mayRewrite(f):t.action==='assign'?data.canAssign:!!t.action;return {...t,cls:t.kind==='missing'||t.kind==='low'?'w':'',hasAction:allowed,buttonCls:t.action==='assign'?'desktop-assign':'',action:({rewrite:'去仿写','filter-low':'看是哪几条',copy:t.kind==='missing'?'复制提醒的话':'复制去微信说',assign:'派人仿写',group:'看这个组'} as any)[t.action||''],go:()=>{if(t.action==='filter-low'){setFilter('low');document.querySelector('.mrows')?.scrollIntoView({behavior:'smooth'});}if(t.action==='copy')void copy(t.text||'');if(t.action==='group')showGroup(t.groupId!);if(t.action==='rewrite'&&f)rewrite(f);if(t.action==='assign'&&f)void openAssign(f);}};}),
      freshness:'数据 '+(relative(s.readAt)||'还没拿到')+' · '+(s.readCount===s.accountCount?s.accountCount+' 个号都读到了':s.readCount+'/'+s.accountCount+' 个号读到了'),readLabel:!read.host?'更新好麦后能一键拿':reading?'正在拿 · 已拿 '+readState.done+' 个号':cooldown&&!allQuotaReached?'30 分钟后可再拿':'再拿一次',readDisabled:!read.host||reading||cooldown||allQuotaReached,readAgain:()=>{manual.current=true;void read.read();},
      readProblems:readProblems.map(p=>({...p,message:videoReadProblemMessage(p),canScan:!!read.host&&(p.result==='scan_required'||p.result==='not_logged_here'),action:videoScanLabel(p),scan:()=>void read.scan(p.accountId)})),
      filmsTitle:talent?talent.name+'的片子':person?person.name+'的片子':'我的片子',hasAccountsFilter:accounts.length>1||(!!userId&&!!account),accountFilter:account,pickAccount:(e:React.ChangeEvent<HTMLSelectElement>)=>setAccount(e.target.value),accountOptions:accounts,filters:[['all','全部'],['up','起量的'],['low','没跑起来']].map(([id,label])=>({label:label+' '+data.films.filter(f=>(!account||f.accountId===account)&&(id==='all'||f.label===id)).length,cls:filter===id?'on':'',sel:filter===id,pick:()=>setFilter(id)})),films:mine||userId||talent?films.map(film):[],noFilms:!films.length,emptyFilmsText:'这里还没有片子',peopleTitle:user.teamLead?'我的小组 · 组员跑量':'组员跑量',peopleHead:'组员',lastHead:'数据什么时候拿的',hasTeams:modes.length>1,groupModes:modes.map(([id,label])=>({label,cls:mode===id?'on':'',sel:mode===id,pick:()=>setMode(id)})),periodLabel:({day:'昨天',week:'近 7 天',month:'本月'})[period],periods:[['day','昨天'],['week','近 7 天'],['month','本月']].map(([id,label])=>({label,cls:period===id?'on':'',sel:period===id,pick:()=>{if(period!==id){changeScope();setPeriod(id as typeof period);}}})),people,
      groups:periodRows(data.groups).map((g,index)=>({...g,delay:520+Math.min(index,8)*60,plays:num(value(g)),weekPlays:num(g.week.coverage?.hasValues===false?null:g.week.plays),width:(value(g)||0)/Math.max(1,...data.groups.map(g=>value(g)||0))*100,freshCls:g.readCount<g.accountCount/2?'stale':'',open:()=>showGroup(g.id),openKey:keyboard(()=>showGroup(g.id))})),hitsHint:(data.isCompany?'全公司 ':'')+data.films.filter(f=>f.label==='up').length+' 条'+(user.role==='leader'?' · 点一下能派人仿写':''),hits:data.films.filter(f=>f.label==='up').map((f,index)=>({...film(f),rank:index<3?index+1:undefined,pmLoop:index===0||undefined,medal:index<3,subtitle:[f.person,f.product,f.account].filter(Boolean).join(' · ')})),accounts:accountRows,hasDrawer:!!drawer&&(data.films.some(f=>f.id===drawer)||adWatching?.id===drawer)});
    // While a WeChat needs a scan, re-reading cannot help. The top button then opens the
    // first scan window, so colleagues are not left with a button that only reads again.
    // Only for a prompt from 好麦's own list: 1.2.22 opens a scan window just for those, and right after 好麦
    // restarts its list is empty while these rows come from the server. Then 再拿一次 refills that list, so keep it.
    const firstScan=readState?.problems?.length?(v.readProblems as any[]).find(p=>p.canScan&&p.result==='scan_required'):undefined;
    if(firstScan&&!reading)Object.assign(v,{readLabel:firstScan.action,readDisabled:!!readState?.openingLogin,readAgain:firstScan.scan});
    v.scanRows=mine?<ScanRows problems={v.readProblems} state={readState} host={!!read.host} accountCount={s.accountCount} freshness={v.freshness} freshnessAt={'数据 '+(relative(s.readAt)||'还没拿到')} unreadAccountIds={unreadAccountIds} readLabel={v.readLabel} readDisabled={v.readDisabled} readHint={allQuotaReached?'今天读满了，明早 7 点自动读':undefined} onRead={v.readAgain} onScan={read.scan}/>:null;
    if(phase==='landing'){
      const from=snapshot?.fromShape;
      Object.assign(v,{groupSlots:exitSlots((from?.groups??2)-data.groups.length),peopleSlots:exitSlots((from?.people??6)-people.length),
        accountSlots:exitSlots((from?.accounts??4)-accounts.length),filmSlots:exitSlots(6-films.length),hitSlots:exitSlots(6-v.hits.length)});
    }
    const f=adWatching?.id===drawer?adWatching:data.films.find(f=>f.id===drawer);if(f){const x=f.extra,percent=(n:any)=>typeof n==='number'?Math.round(n*100)+'%':'—',metric=(n:any)=>typeof n==='number'?num(n):'—';v.d={...film(f),open:(e:React.MouseEvent<HTMLElement>)=>openWatch(f,e),previewMissing:previewStatus(f)==='missing',canRewrite:mayRewrite(f),sharesDetail:'聊天 '+metric(x.sharesChat)+' · 朋友圈 '+metric(x.sharesSns),noCopyMessage:f.noCopyMessage,metrics:[['点赞',num(f.likes)],['收藏',metric(x.favorites)],['评论',num(f.comments)],['看完的人',percent(x.fullPlayRate)],['平均看',typeof x.avgPlayTimeSec==='number'?x.avgPlayTimeSec+' 秒（片子 '+(f.duration??'—')+' 秒）':'—'],['不到 3 秒就划走',percent(x.fastFlipRate)],['带来关注',metric(x.follows)],['挂的商品',x.product?.title||'没挂'],['发布时间',monthDayTime.format(f.publishedAt)]].map(([label,value])=>({label,value})),points:f.history.map((h,i)=>i*66+','+(50-(h.plays||0)/Math.max(1,...f.history.map(h=>h.plays||0))*44)).join(' '),stroke:f.label==='up'?'#f5a623':theme==='dark'?'#d6d4cc':'#3b3a36',days:f.history.map(h=>({date:h.date,value:num(h.plays)})),footer:'数据 '+time(f.capturedAt)+' 拿的'};}
  }
  const talentBoard=!inCompany&&data&&!userId&&!talentId?<TalentBoard accountStats={data.accounts} user={user} theme={theme} onReady={boardInitialized} canUseRewrite={user.role==='member'} refreshKey={snapshot?.serial??0} onNumbers={film=>{setAdWatching(film);setDrawer(film.id);}}/>:null;
  // The member's board stays under the top block.
  // The bottom slot stays in the approved prototype but is no longer filled.
  v.talentBoardTop=talentBoard;v.talentBoard=null;v.pmRowsCanComplete=!talentBoard||boardReady;
  v.selectionTodo=data?<SelectionTodo selection={selection} films={data.selectionFilms??data.films} openingLogin={read.state?.openingLogin} loginMessage={read.state?.loginMessage} reveal={revealSelection}/>:null;
  const showAdLedger=!!data&&!userId&&!talentId&&(user.role==='admin'&&data.isCompany||user.role==='leader');
  v.showAdLedger=showAdLedger;v.openAdFilm=openAdFilm;
  // Changing a period updates this page in place, without replaying its page curtain.
  if(showAdLedger)v.pmPageTab=[activeScope,groupId,userId,talentId].join(':');
  v.openingLogin=!!read.state?.openingLogin;v.loginMessage=read.state?.loginMessage||'正在打开扫码窗口…';
  if(read.error&&!error)v.error=read.error;
  if(assign)v.assignmentDialog=<PrototypeModal title="派人仿写" onClose={()=>setAssign(undefined)}><div className="mask" onClick={()=>setAssign(undefined)}><section className="drawer" onClick={e=>e.stopPropagation()}><div className="dw-hd"><h2>派人仿写 · {assign.title||assign.product}</h2><button className="x" aria-label="关闭派活" onClick={()=>setAssign(undefined)}>×</button></div><div className="dw-bd"><label>派给谁<select className="pick" aria-label="派给谁" value={assignee} onChange={e=>setAssignee(e.target.value)}><option value="">选一位同事</option>{assignPeople.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div><div className="dw-ft"><span>{busy?'正在登记':''}</span><button disabled={!assignee||busy} onClick={()=>void (async()=>{setBusy(true);try{await api('/dashboard/assignments',{method:'POST',body:{videoId:assign.videoId,assigneeId:assignee,videoData:true}});say('已派给同事仿写');setAssign(undefined);}catch(e){say((e as Error).message);}finally{setBusy(false);}})()}>派给他</button></div></section></div></PrototypeModal>;
  let content;
  const companyVideos=!!inCompany&&!section;
  if(inCompany){
    v.showAdLedger=false;
    if(talentId)v.back=()=>goPage(companyPaths.talents);
    if(section==='ad')content=<CompanyHaitun user={user} theme={theme} period={period} onPeriod={setPeriod} onOpen={openAdFilm}/>;
    if(section==='talents')content=<CompanyTalentsPage user={user} theme={theme} data={data} refreshKey={snapshot?.serial??0}
      error={error} onRetry={()=>void reload()} onNumbers={film=>{setAdWatching(film);setDrawer(film.id);}}/>;
    if(companyVideos){
      const companyTop=user.role==='admin'&&!groupId&&!userId&&!talentId;
      const films=data?.films??[];
      const table=companyTop?[...new Map(films.filter(f=>f.label==='up'||f.ad||f.adToday).map(f=>[f.id,f])).values()]:
        films.filter(f=>(!account||f.accountId===account)&&(filter==='all'||f.label===filter));
      const review=films.find(f=>f.id===drawer);
      content=<CompanyVideos data={data} v={v as CompanyVideoBoardValues} table={table} companyTop={companyTop} error={v.error}
        title={groupId&&!userId&&!talentId?'本组的片子':v.filmsTitle||'片子明细'} filterAccount={account} review={review}
        onRetry={()=>void reload()} onAccount={setAccount} onReview={f=>setDrawer(f?.id)} onWatch={openWatch}
        onAssign={f=>void openAssign(f)} canAssign={!!data?.canAssign}/>;
    }
  }
  const ledgerGroup=section==='ad'&&user.role==='admin'?new URLSearchParams(location.search).get('group'):groupId;
  return <AdLedgerProvider key={section} user={user} period={period} groupId={ledgerGroup} groups={data?.groups||[]} enabled={inCompany?section==='ad':showAdLedger}>
    {content??<DataView v={v}/>}
    {(section&&(v.hasDrawer||assign||toast)||companyVideos&&(assign||toast))&&<div className="company-data-overlays"><DataView v={{...v,standaloneHeader:false,hasBack:false,ready:false,hasDrawer:!companyVideos&&v.hasDrawer}}/></div>}
    {watched&&<DataWatch key={watched.id} film={watched} onClose={closeWatch}
    onNumbers={()=>{setWatching(undefined);setDrawer(watched.id);}}
    onMissing={state=>{setPreviewOverride({film:watched,state});}}
    onRewrite={mayRewrite(watched)?()=>{setWatching(undefined);rewrite(watched);}:undefined}/>}{me&&<div className={'hb data-account-layer'+(theme==='dark'?' theme-dark':'')}><Sheet title="我的账号" onClose={()=>setMe(false)} footer={<button className="bp sm" onClick={()=>void logoutRequest().then(onLogout).catch(e=>say(e.message))}>退出登录</button>}><AvatarEditor user={user} say={say}/><p className="note">{user.phone}</p></Sheet></div>}</AdLedgerProvider>;
}
