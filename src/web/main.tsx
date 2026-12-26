import './styles';
import {installPerf} from './utils/perf';
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "framer-motion";
import { webStyleNonce } from "./utils/web-style-nonce";
import { MotionFeedback } from "./features/motion/motion-feedback";
import { api, HttpError, type LoginResult } from "./utils/api";
import { LoginPage, loginDestinationText } from "./features/auth/Login";
import { canPlayLoginDoor, claimOpeningDoor, LoginArrivalContext, LoginDoor, OpeningDoor, PrefetchedReadContext, useLoginDoor, type PrefetchedRead } from "./features/auth/LoginDoor";
import { restoreNativeSession } from "./utils/api";
import { useTheme } from "./features/motion/ui";
import type { CurrentUser } from "../shared/schema";
import {loginVideoDataPath} from './utils/data-path';
import {lazyPage,preloadQuietly} from './lazy-page';
import {editingPagePath,memberRoute,setCloudReviewVisible,setEditingVisible,type MemberRoute} from './utils/navigation';
import {companyLocation,companyPaths as cp,companyRoutePath,isCutPath,memberCompanyLocation,memberManagePath,memberQihaoPath,memberReviewsPath} from './utils/company-navigation';
import {CompanyShell} from './features/company/CompanyShell';
import {editingBridge} from './utils/editing-dist-bridge';
import {goPage} from './utils/video-read';
import {BuildRefreshBar} from './features/admin/BuildRefresh';
import {OldHostBar} from './features/admin/OldHostBar';
import {BuildNavigationPreload,installBuildRefresh} from './utils/build-refresh';
import {SwarmOpening,swarmOpeningEnabled} from './swarm-opening/SwarmOpening';
import {initializeMotion,useMotionPreference} from './features/motion/motion-preference';
import './styles/motion/motion-low.css';
installPerf();
installBuildRefresh();
// 11-09: each role's page is its own file, fetched when needed (lazy-page.tsx).
const MemberPage=lazyPage(()=>import('./features/staff/Member'),m=>m.MemberPage);
const AdminPage=lazyPage(()=>import('./features/admin/Admin'),m=>m.AdminPage);
const ScreenPage=lazyPage(()=>import('./features/overview/OverviewSlot'),m=>m.OverviewSlot);
const OverviewGroupsPage=lazyPage(()=>import('./features/overview/OverviewGroups'),m=>m.OverviewGroupsPage);
const PublishCalendarPage=lazyPage(()=>import('./features/publish/PublishCalendar'),m=>m.PublishCalendarPage);
const LeaderPage=lazyPage(()=>import('./features/staff/Leader'),m=>m.LeaderPage);
const DataPage=lazyPage(()=>import('./features/data/Data'),m=>m.DataPage);
const CopyLibraryPage=lazyPage(()=>import('./features/clone/CopyLibrary'),m=>m.CopyLibraryPage);
const QihaoPage=lazyPage(()=>import('./features/qihao/Qihao'),m=>m.QihaoPage);
const WorkflowReviewPage=lazyPage(()=>import('./features/publish/WorkflowReview'),m=>m.WorkflowReviewPage);
const mobilePublishPath='/workspace/mobile-publish';
const MobilePublishSheet=lazyPage(()=>import('./features/publish/MobilePublishSheet'),m=>m.MobilePublishSheet);
const DeviceHealthPage=lazyPage(()=>import('./features/admin/DeviceHealth'),m=>m.DeviceHealthPage);
const StaffWallPage=lazyPage(()=>import('./features/staff/StaffWall'),m=>m.StaffWallPage);
const ManagePage=lazyPage(()=>import('./features/admin/Manage'),m=>m.ManagePage);
const EditingManagePage=lazyPage(()=>import('./features/editing/EditingManage'),m=>m.EditingManagePage);
const EditingPage=lazyPage(()=>import('./features/editing/EditingPage'),m=>m.EditingPage);
const AdminSettingsPage=lazyPage(()=>import('./features/admin/AdminSettings'),m=>m.AdminSettingsPage);
const AdminAuditPage=lazyPage(()=>import('./features/admin/AdminAudit'),m=>m.AdminAuditPage);
const CompanyStylesPage=lazyPage(()=>import('./features/library/CompanyStyles'),m=>m.CompanyStylesPage);
const CompanyLibraryPage=lazyPage(()=>import('./features/library/CompanyLibrary'),m=>m.CompanyLibraryPage);
const IntroLibraryPage=lazyPage(()=>import('./features/qihao/IntroLibrary'),m=>m.IntroLibraryPage);
const CloneRoot=lazyPage(()=>import('./features/clone/CloneEntry'),m=>m.CloneRoot,null);
// The member pages Member.tsx opens. Fetching them from here too lets an address like /workspace/hot start
// both files at once, and keeps each page's file independent of Member's (a release touching one leaves the others).
const memberPageFiles:Partial<Record<MemberRoute,()=>Promise<unknown>>>={
  copy:()=>import('./features/clone/CopyLibrary'),
  hot:()=>import('./features/hot/Hot'),extract:()=>import('./features/digital/Extract'),data:()=>import('./features/data/Data'),digital:()=>import('./features/digital/DigitalPage'),
  remix:()=>import('./features/make/MakePage'),dedup:()=>import('./features/make/MakePage'),team:()=>import('./features/staff/Team'),clone:()=>import('./features/staff/Team'),
};
const ROLE_KEY='haomai-page-role',PREFETCH_MS=3000;
const initialReadMaxAge=15_000;
const rememberedRole=()=>{try{const role=localStorage.getItem(ROLE_KEY);return role==='admin'||role==='leader'||role==='member'?role:'';}catch{return '';}};
const rememberRole=(role:string)=>{try{localStorage.setItem(ROLE_KEY,role);}catch{/* only a head start next time */}};
const browserLocation=()=>location.pathname+location.search+location.hash;
function pageFile(role:CurrentUser['role'],href:string,startup=false){
  if(new URL(href,location.href).pathname===mobilePublishPath)return MobilePublishSheet.preload();
  if(companyRoutePath(new URL(href,location.href).pathname)===cp.reviews)return WorkflowReviewPage.preload();
  const address=new URL(companyLocation({role},href),location.href),path=companyRoutePath(address.pathname);
  if(path===editingPagePath)return EditingPage.preload();
  if(path===cp.copy&&role!=='member')return CopyLibraryPage.preload();
  if(path===memberQihaoPath||path===cp.qihao)return QihaoPage.preload();
  if(path===cp.staff&&(role==='admin'||role==='leader'))return StaffWallPage.preload();
  if(path===cp.deviceHealth)return DeviceHealthPage.preload();
  if(path===memberManagePath||path===cp.accounts)return ManagePage.preload();
  if(isCutPath(path)&&role!=='member')return EditingManagePage.preload();
  if(path===cp.styles&&role!=='member')return CompanyStylesPage.preload();
  if(path===cp.screen&&role!=='member')return ScreenPage.preload();
  if(path===cp.groups&&role==='admin')return OverviewGroupsPage.preload();
  if(path===cp.calendar&&role!=='member')return PublishCalendarPage.preload();
  // These role bundles already include the shared clone code through the overview helpers.
  if(path===cp.overview&&role!=='member')return (role==='admin'?AdminPage:LeaderPage).preload();
  if(startup)void CloneRoot.preload().catch(()=>{});
  if(path==='/library/products'||path==='/library/talents'||path===cp.products||path===cp.libraryTalents)return CompanyLibraryPage.preload();
  if(path==='/library/intros'||path===cp.intros)return IntroLibraryPage.preload();
  if(role!=='member'&&(path===cp.data||path===cp.ad||path===cp.talents))return DataPage.preload();
  if(path===cp.settings)return AdminSettingsPage.preload();
  if(path===cp.audit)return AdminAuditPage.preload();
  if(path===cp.ad)return;
  if(role==='admin')return AdminPage.preload();
  if(role==='leader')return LeaderPage.preload();
  const route=memberRoute(address);
  if(startup)void MemberPage.preload().then(m=>m.preloadMemberRoute(route),()=>{});
  return Promise.all([MemberPage.preload(),memberPageFiles[route]?.()]);
}
/** Start fetching the destination while 好麦 checks the login. */
function preloadPage(role:CurrentUser['role'],href=browserLocation()){
  void pageFile(role,href,true)?.catch(()=>{});
}
// Same person on the same computer as last time: fetch their page while 好麦 checks the login.
const guessedRole=rememberedRole();
if(guessedRole)preloadPage(guessedRole);
function loginLanding(user: CurrentUser) {
  if(user.role!=='member')return companyLocation(user,browserLocation());
  const href=memberCompanyLocation(browserLocation());
  const current=href.split(/[?#]/,1)[0];
  if(user.teamLead&&['/','/workspace','/login'].includes(current))return memberManagePath;
  if(companyRoutePath(current)===cp.deviceHealth||companyLocation(user,href)!==href)return '/workspace';
  if(current===memberManagePath||current===memberQihaoPath)return user.teamLead?href:'/workspace';
  if (!matchMedia('(max-width:900px)').matches || !['/','/workspace'].includes(current)) return href;
  if (user.teamLead && !window.haomaiBridge?.videoData) return '/workspace/data';
  return href;
}

function loginRequestPath(user: CurrentUser, href: string) {
  const {pathname:path,search,searchParams}=new URL(href,location.href);
  if(path===mobilePublishPath)return;
  if(path===editingPagePath||path===memberQihaoPath||path===cp.qihao||path===cp.deviceHealth||isCutPath(path)||companyRoutePath(path)===cp.reviews)return;
  if(path===memberManagePath||path===cp.accounts){
    const period=searchParams.get('period')||'day',day=searchParams.get('day');
    return '/manage?'+new URLSearchParams({period,...(day?{day}:{})});
  }
  if (path === cp.data && user.role !== 'member' || path === '/workspace/data' && user.role === 'member') {
    return loginVideoDataPath(user,search);
  }
  if (user.role !== 'member') {
    if(path===cp.overview||path===cp.hot||path===cp.benchmarks||path===cp.people&&user.role==='leader')return '/dashboard?period=day';
    return;
  }
  if (!['hot','extract','team','clone'].includes(memberRoute())) return '/workspace';
  if ((memberRoute()==='team'||memberRoute()==='clone') && user.teamLead) return '/team?period=day';
}

function App() {
  const [href,setHref]=useState(browserLocation);
  const path=href.split(/[?#]/,1)[0];
  const [user, setUser] = useState<CurrentUser | null>(null),
    [ready, setReady] = useState(false);
  const initialRead=useRef<{href:string;userId:string;read:PrefetchedRead;cancel:()=>void}|null>(null);
  const clearInitialRead=()=>{
    initialRead.current?.cancel();
    initialRead.current=null;
  };
  useEffect(()=>{
    const change=()=>{
      const current=browserLocation(),next=user?companyLocation(user,current):current;
      if(initialRead.current?.href!==next)clearInitialRead();
      if(next!==current)history.replaceState(history.state,'',next);
      setHref(next);
    };
    window.addEventListener('popstate',change);
    return()=>window.removeEventListener('popstate',change);
  },[user]);
  const editHost=editingBridge();
  const [machineAccess,setMachineAccess]=useState<{user:string;enabled:boolean}>();
  const checkingEditAccess=!!editHost&&user?.role==='member'&&machineAccess?.user!==user.id;
  const canEdit=!!editHost&&!!user&&(user.role!=='member'||machineAccess?.user===user.id&&machineAccess.enabled);
  setEditingVisible(canEdit);
  const cloudReview=!!user?.workflowCloudReviewEnabled;
  setCloudReviewVisible(cloudReview);
  useEffect(()=>{
    if(!editHost||!user||user.role!=='member')return;
    const id=user.id;
    let active=true;
    void Promise.resolve().then(()=>editHost.getState()).then(state=>{
      if(active)setMachineAccess({user:id,enabled:state?.enabled===true});
    },()=>{if(active)setMachineAccess({user:id,enabled:false});});
    return ()=>{active=false;};
  },[editHost,user]);
  useEffect(()=>{
    if(user&&path===editingPagePath&&!canEdit&&!checkingEditAccess)goPage(user.role!=='member'?cp.accounts:user.teamLead?memberManagePath:'/workspace');
  },[path,user,canEdit,checkingEditAccess]);
  const [opening,setOpening]=useState(()=>claimOpeningDoor(new URLSearchParams(location.search).get('swarm')==='1'));
  const [swarm,setSwarm]=useState(false);
  const lowMotion=useMotionPreference()==='low';
  const startup=useRef(opening);
  const theme = useTheme();
  const entrance = useLoginDoor();
  const {door} = entrance;
  const destinationRoot=useRef<HTMLDivElement>(null);
  const showSwarm=swarm&&!lowMotion;
  const blocked=opening||showSwarm||door?.phase==='covered'||door?.phase==='closing';
  useLayoutEffect(()=>{if(lowMotion)setSwarm(false);},[lowMotion]);
  useLayoutEffect(()=>{if(destinationRoot.current)destinationRoot.current.inert=blocked;},[blocked,swarm]);
  const arrive = (next:CurrentUser, nextPath = loginLanding(next), resetScroll=false) => {
    if(initialRead.current?.href!==nextPath||initialRead.current.userId!==next.id)clearInitialRead();
    if (nextPath !== browserLocation()) {
      if(next.role==='member')goPage(nextPath);
      else history.replaceState(history.state,'',nextPath);
    }
    if(next.role!=='member')setHref(nextPath);
    if(resetScroll) window.scrollTo({top:0,behavior:'instant'});
    setUser(next);
  };
  const start = (next:CurrentUser, card:HTMLElement|null) => {
    const nextPath=loginLanding(next);
    preloadPage(next.role,nextPath);
    return entrance.begin({
      user:next, card, destination:loginDestinationText(next), requestPath:loginRequestPath(next,nextPath),
      arrive:()=>arrive(next,nextPath,true)
    });
  };
  const leave = () => {
    entrance.clear();
    clearInitialRead();
    setUser(null);
    setMachineAccess(undefined);
  };
  useEffect(() => {
    let active = true;
    const motionReady=initializeMotion();
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const skip=()=>{
      if(canPlayLoginDoor())return;
      startup.current=false;
      setOpening(false);
    };
    document.addEventListener('visibilitychange',skip);
    motion.addEventListener('change',skip);
    restoreNativeSession()
      .then(() => api<LoginResult>("/auth/me"))
      .then(async (result) => {
        if (!active || result.user.mustChangePassword) return;
        const next=result.user;
        const nextPath=loginLanding(next);
        const firstPath=nextPath.split(/[?#]/,1)[0];
        const requestPath=next.role!=='member'&&(firstPath===cp.overview||firstPath===cp.accounts)?loginRequestPath(next,nextPath):undefined;
        const startupDoor=startup.current&&canPlayLoginDoor();
        const initialPage=requestPath&&!startupDoor?(firstPath===cp.accounts?ManagePage:next.role==='admin'?AdminPage:LeaderPage):undefined;
        const pageReady=initialPage?.preload().catch(()=>{});
        if(!initialPage)preloadPage(next.role,nextPath);
        if(requestPath&&initialPage){
          // Overlap the existing first request and the role-page download after auth/me.
          const controller=new AbortController();
          let pending:Promise<unknown>|undefined=api<unknown>(requestPath,{signal:controller.signal,timeoutMs:20_000});
          let payload:{data:unknown;at:number}|undefined;
          const release=()=>{pending=undefined;payload=undefined;};
          const timedOut=(error:unknown)=>error instanceof HttpError&&error.code==='TIMEOUT';
          const matches=(path:string)=>path===requestPath&&browserLocation()===nextPath;
          const expired=()=>payload!==undefined&&performance.now()-payload.at>initialReadMaxAge;
          void pending.then(data=>{if(pending)payload={data,at:performance.now()};},error=>{if(timedOut(error))release();});
          initialRead.current={
            href:nextPath,userId:next.id,
            cancel(){release();controller.abort();},
            read:{
              peek<T>(path:string){return matches(path)&&!expired()?payload?.data as T|undefined:undefined;},
              take<T>(path:string,fetchFresh:()=>Promise<T>){
                if(!matches(path)||!pending)return;
                const request=expired()?undefined:pending as Promise<T>;
                release();
                return request?.catch(error=>{
                  if(timedOut(error)&&!controller.signal.aborted)return fetchFresh();
                  throw error;
                });
              }
            }
          };
        }
        if(startupDoor)await motionReady;
        if(!active)return;
        if(startup.current && canPlayLoginDoor()) {
          setSwarm(swarmOpeningEnabled());
          entrance.begin({
            user:next, card:null, startup:true, destination:loginDestinationText(next),
            requestPath:loginRequestPath(next,nextPath), arrive:()=>arrive(next,nextPath)
          });
          setOpening(false);
        } else {
          // Mount the account page with its first payload when the module is already resolved.
          if(firstPath===cp.accounts&&pageReady)await pageReady;
          if(active)arrive(next);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
      clearInitialRead();
      document.removeEventListener('visibilitychange',skip);
      motion.removeEventListener('change',skip);
    };
  }, []);
  // 11-09: a few seconds after the first page is up, fetch this person's other pages one by one.
  useEffect(()=>{
    if(!user)return;
    rememberRole(user.role);
    const {role}=user,teamLead=!!user.teamLead;
    const rolePage=role==='member'?()=>MemberPage.preload().then(m=>m.preloadMemberPages(teamLead)):
      role==='admin'?AdminPage.preload:LeaderPage.preload;
    const timer=setTimeout(()=>{
      const pages=[DataPage.preload,CompanyLibraryPage.preload];
      void preloadQuietly(role!=='member'&&location.pathname===cp.screen?pages:[rolePage,...pages]);
    },PREFETCH_MS);
    return()=>clearTimeout(timer);
  },[user]);
  if (!ready)
    return opening ? <OpeningDoor/> : (
      <div className={"hb" + (theme === "dark" ? " theme-dark" : "")}>
        <div className="auth-wait" role="status">
          正在打开好麦…
        </div>
      </div>
    );
  const destination = !user
    ? <LoginPage theme={theme} onLogin={start} onCancel={entrance.cancel} opening={door?.phase==='opening'} />
    : path===mobilePublishPath
      ? <MobilePublishSheet key={user.id} user={user}/>
    : path === editingPagePath
      ? canEdit?<EditingPage key={user.id} user={user} theme={theme}/>:null
    : path===cp.screen && user.role!=='member'
      ? <ScreenPage user={user}/>
    : path===cp.groups && user.role==='admin'
      ? <OverviewGroupsPage user={user} theme={theme}/>
    : path===cp.calendar && user.role!=='member'
      ? <PublishCalendarPage user={user}/>
    : path === cp.copy && user.role!=='member'
      ? <CopyLibraryPage user={user} theme={theme}/>
    : (path===cp.qihao&&user.role!=='member'||path===memberQihaoPath&&user.role==='member'&&user.teamLead)
      ? <QihaoPage key={user.id} user={user} theme={theme}/>
    : cloudReview&&path===(user.role==='member'?memberReviewsPath:cp.reviews)
      ? <WorkflowReviewPage key={user.id} user={user} theme={theme}/>
    : path===cp.staff && (user.role==='admin'||user.role==='leader')
      ? <StaffWallPage key={user.id} user={user} who={new URLSearchParams(location.search).get('who')}/>
    : path === cp.deviceHealth && user.role!=='member'
      ? <DeviceHealthPage key={user.id} user={user} theme={theme}/>
    : (path===cp.accounts&&user.role!=='member'||path===memberManagePath&&user.role==='member'&&user.teamLead)
      ? <ManagePage user={user} theme={theme} onLogout={leave}/>
    : isCutPath(path)&&user.role!=='member'
      ? <EditingManagePage key={path} path={path} user={user} theme={theme} initialGroup={new URLSearchParams(location.search).get('editingGroup')}/>
    : path===cp.settings&&user.role==='admin'
      ? <AdminSettingsPage key={path} user={user} theme={theme} onLogout={leave} onBack={people=>goPage(people?cp.people:cp.overview)} onExperience={()=>goPage(cp.experience)}/>
    : path===cp.audit&&user.role==='admin'
      ? <AdminAuditPage/>
    : path===cp.styles&&user.role!=='member'
      ? <CompanyStylesPage theme={theme}/>
    : path === '/library/intros' || path===cp.intros&&user.role!=='member'
      ? <IntroLibraryPage user={user} theme={theme}/>
    : path === '/library/products' || path === '/library/talents' || (path===cp.products||path===cp.libraryTalents)&&user.role!=='member'
      ? <CompanyLibraryPage user={user} theme={theme} kind={path===cp.products||path==='/library/products'?'products':'talents'}/>
    : user.role !== 'member' && (path===cp.data||path===cp.ad||path===cp.talents)
      ? <DataPage user={user} theme={theme} onLogout={leave} companySection={path===cp.ad?'ad':path===cp.talents?'talents':undefined}/>
      : user.role === 'admin'
        ? <AdminPage user={user} theme={theme} onLogout={leave} path={path} search={location.search}/>
        : user.role === 'leader'
          ? <LeaderPage user={user} theme={theme} onLogout={leave} path={path}/>
          : <MemberPage user={user} theme={theme} onLogout={leave}/>;
  const arrival = user && door ? {...door.arrival, deferred:door.phase === 'covered'} : null;
  const prefetched=initialRead.current?.href===href&&initialRead.current.userId===user?.id?initialRead.current.read:null;
  return <>
    {user && <OldHostBar theme={theme}/>}
    <LoginArrivalContext.Provider value={arrival}><PrefetchedReadContext.Provider value={prefetched}><BuildNavigationPreload.Provider value={user?target=>pageFile(user.role,target):undefined}>
      <div ref={destinationRoot} style={{display:'contents'}}>
      {user&&user.role!=='member'&&path!==mobilePublishPath?<CompanyShell key={JSON.stringify([user.id,user.role,user.groupId,user.groupName])} user={user} theme={theme} path={path} onLogout={leave}>{destination}</CompanyShell>:destination}
    </div></BuildNavigationPreload.Provider></PrefetchedReadContext.Provider></LoginArrivalContext.Provider>
    {showSwarm && <SwarmOpening destination={destinationRoot} theme={theme} closing={door?.phase==='closing'} onDone={()=>setSwarm(false)}/>}
    {door && <LoginDoor door={door}/>}
    {user && <CloneRoot user={user} theme={theme}/>}
    {user && <BuildRefreshBar theme={theme}/>}
    {opening && !user && <OpeningDoor leaving onClose={()=>setOpening(false)}/>}
  </>;
}
createRoot(document.getElementById("root")!).render(
  <MotionConfig nonce={webStyleNonce}><MotionFeedback/><App /></MotionConfig>,
);
