// 好麦的外壳：登录门禁、全员共用的全局包裹（动效、公司头部上下文），以及门和开场动画这些覆盖层。
// 地址对应哪一页由 ../router.tsx 决定，这里只负责把页面放进外壳里。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MotionConfig } from "framer-motion";
import { webStyleNonce } from '../../utils/web-style-nonce';
import { MotionFeedback } from '../../features/motion/motion-feedback';
import { api, HttpError, restoreNativeSession, type LoginResult } from '../../utils/api';
import { LoginPage, loginDestinationText } from '../../features/auth/Login';
import { canPlayLoginDoor, claimOpeningDoor, LoginArrivalContext, LoginDoor, OpeningDoor, PrefetchedReadContext, useLoginDoor, type PrefetchedRead } from '../../features/auth/LoginDoor';
import { useTheme } from '../../components/ui';
import type { CurrentUser } from '../../../shared/schema';
import { preloadQuietly } from '../../lazy-page';
import { AdminPage, browserLocation, CloneRoot, CompanyLibraryPage, DataPage, LeaderPage, loginLanding, loginRequestPath, ManagePage, MemberPage, PageOutlet, pageFile, PREFETCH_MS, preloadPage, rememberRole } from '../router';
import { PageFrame, TopBar } from './top-nav';
import { editingBridge } from '../../utils/editing-dist-bridge';
import { editingPagePath, setCloudReviewVisible, setEditingVisible } from '../../utils/navigation';
import { companyLocation, companyPaths as cp, memberManagePath } from '../../utils/company-navigation';
import { goPage } from '../../hooks/video-read';
import { BuildRefreshBar } from '../../features/admin/BuildRefresh';
import { BuildNavigationPreload } from '../../utils/build-refresh';
import { SwarmOpening, swarmOpeningEnabled } from '../../swarm-opening/SwarmOpening';
import { initializeMotion, useMotionPreference } from '../../hooks/motion-preference';
import '../../styles/motion/motion-low.css';
const initialReadMaxAge=15_000;

function AppShell() {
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
    : <PageOutlet user={user} path={path} theme={theme} canEdit={canEdit} cloudReview={cloudReview} onLogout={leave}/>;
  const arrival = user && door ? {...door.arrival, deferred:door.phase === 'covered'} : null;
  const prefetched=initialRead.current?.href===href&&initialRead.current.userId===user?.id?initialRead.current.read:null;
  return <>
    {user && <TopBar theme={theme}/>}
    <LoginArrivalContext.Provider value={arrival}><PrefetchedReadContext.Provider value={prefetched}><BuildNavigationPreload.Provider value={user?target=>pageFile(user.role,target):undefined}>
      <div ref={destinationRoot} style={{display:'contents'}}>
      <PageFrame user={user} theme={theme} path={path} onLogout={leave}>{destination}</PageFrame>
    </div></BuildNavigationPreload.Provider></PrefetchedReadContext.Provider></LoginArrivalContext.Provider>
    {showSwarm && <SwarmOpening destination={destinationRoot} theme={theme} closing={door?.phase==='closing'} onDone={()=>setSwarm(false)}/>}
    {door && <LoginDoor door={door}/>}
    {user && <CloneRoot user={user} theme={theme}/>}
    {user && <BuildRefreshBar theme={theme}/>}
    {opening && !user && <OpeningDoor leaving onClose={()=>setOpening(false)}/>}
  </>;
}

/** main.tsx 只挂这一个组件：动效 Provider 也是全局包裹的一部分。 */
export function App(){
  return <MotionConfig nonce={webStyleNonce}><MotionFeedback/><AppShell /></MotionConfig>;
}