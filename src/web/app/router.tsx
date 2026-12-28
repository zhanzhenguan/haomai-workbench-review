import type {CurrentUser} from '../../shared/schema';
import {lazyPage} from '../lazy-page';
import {installPerf} from '../utils/perf';
import {installBuildRefresh} from '../utils/build-refresh';
import {editingPagePath,memberRoute,type MemberRoute} from '../utils/navigation';
import {companyLocation,companyPaths as cp,companyRoutePath,isCutPath,memberCompanyLocation,memberManagePath,memberQihaoPath,memberReviewsPath} from '../utils/company-navigation';
import {loginVideoDataPath} from '../utils/data-path';
import {goPage} from '../hooks/video-read';
installPerf();
installBuildRefresh();
// 11-09: each role's page is its own file, fetched when needed (lazy-page.tsx).
export const MemberPage=lazyPage(()=>import('../features/staff/Member'),m=>m.MemberPage);
export const AdminPage=lazyPage(()=>import('../features/admin/Admin'),m=>m.AdminPage);
const ScreenPage=lazyPage(()=>import('../features/overview/OverviewSlot'),m=>m.OverviewSlot);
const OverviewGroupsPage=lazyPage(()=>import('../features/overview/OverviewGroups'),m=>m.OverviewGroupsPage);
const PublishCalendarPage=lazyPage(()=>import('../features/publish/PublishCalendar'),m=>m.PublishCalendarPage);
export const LeaderPage=lazyPage(()=>import('../features/staff/Leader'),m=>m.LeaderPage);
export const DataPage=lazyPage(()=>import('../features/data/Data'),m=>m.DataPage);
const CopyLibraryPage=lazyPage(()=>import('../features/clone/CopyLibrary'),m=>m.CopyLibraryPage);
const QihaoPage=lazyPage(()=>import('../features/qihao/Qihao'),m=>m.QihaoPage);
const WorkflowReviewPage=lazyPage(()=>import('../features/publish/WorkflowReview'),m=>m.WorkflowReviewPage);
export const mobilePublishPath='/workspace/mobile-publish';
const MobilePublishSheet=lazyPage(()=>import('../features/publish/MobilePublishSheet'),m=>m.MobilePublishSheet);
const DeviceHealthPage=lazyPage(()=>import('../features/admin/DeviceHealth'),m=>m.DeviceHealthPage);
const StaffWallPage=lazyPage(()=>import('../features/staff/StaffWall'),m=>m.StaffWallPage);
export const ManagePage=lazyPage(()=>import('../features/admin/Manage'),m=>m.ManagePage);
const EditingManagePage=lazyPage(()=>import('../features/editing/EditingManage'),m=>m.EditingManagePage);
const EditingPage=lazyPage(()=>import('../features/editing/EditingPage'),m=>m.EditingPage);
const AdminSettingsPage=lazyPage(()=>import('../features/admin/AdminSettings'),m=>m.AdminSettingsPage);
const AdminAuditPage=lazyPage(()=>import('../features/admin/AdminAudit'),m=>m.AdminAuditPage);
const CompanyStylesPage=lazyPage(()=>import('../features/library/CompanyStyles'),m=>m.CompanyStylesPage);
export const CompanyLibraryPage=lazyPage(()=>import('../features/library/CompanyLibrary'),m=>m.CompanyLibraryPage);
const IntroLibraryPage=lazyPage(()=>import('../features/qihao/IntroLibrary'),m=>m.IntroLibraryPage);
export const CloneRoot=lazyPage(()=>import('../features/clone/CloneEntry'),m=>m.CloneRoot,null);
// The member pages Member.tsx opens. Fetching them from here too lets an address like /workspace/hot start
// both files at once, and keeps each page's file independent of Member's (a release touching one leaves the others).
const memberPageFiles:Partial<Record<MemberRoute,()=>Promise<unknown>>>={
  copy:()=>import('../features/clone/CopyLibrary'),
  hot:()=>import('../features/hot/Hot'),extract:()=>import('../features/digital/Extract'),data:()=>import('../features/data/Data'),digital:()=>import('../features/digital/DigitalPage'),
  remix:()=>import('../features/make/MakePage'),dedup:()=>import('../features/make/MakePage'),team:()=>import('../features/staff/Team'),clone:()=>import('../features/staff/Team'),
};
const ROLE_KEY='haomai-page-role';
export const PREFETCH_MS=3000;
export const browserLocation=()=>location.pathname+location.search+location.hash;
export const rememberedRole=()=>{try{const role=localStorage.getItem(ROLE_KEY);return role==='admin'||role==='leader'||role==='member'?role:'';}catch{return '';}};
export const rememberRole=(role:string)=>{try{localStorage.setItem(ROLE_KEY,role);}catch{/* only a head start next time */}};
export function pageFile(role:CurrentUser['role'],href:string,startup=false){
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
export function preloadPage(role:CurrentUser['role'],href=browserLocation()){
  void pageFile(role,href,true)?.catch(()=>{});
}
// Same person on the same computer as last time: fetch their page while 好麦 checks the login.
const guessedRole=rememberedRole();
if(guessedRole)preloadPage(guessedRole);
export function loginLanding(user: CurrentUser) {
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

export function loginRequestPath(user: CurrentUser, href: string) {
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

/** 地址对应哪一页：登录后由壳把页面放进公司外壳里。 */
export function PageOutlet({user,path,theme,canEdit,cloudReview,onLogout}:{
  user:CurrentUser;path:string;theme:string;canEdit:boolean;cloudReview:boolean;onLogout:()=>void;
}){
  return path===mobilePublishPath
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
      ? <ManagePage user={user} theme={theme} onLogout={onLogout}/>
    : isCutPath(path)&&user.role!=='member'
      ? <EditingManagePage key={path} path={path} user={user} theme={theme} initialGroup={new URLSearchParams(location.search).get('editingGroup')}/>
    : path===cp.settings&&user.role==='admin'
      ? <AdminSettingsPage key={path} user={user} theme={theme} onLogout={onLogout} onBack={people=>goPage(people?cp.people:cp.overview)} onExperience={()=>goPage(cp.experience)}/>
    : path===cp.audit&&user.role==='admin'
      ? <AdminAuditPage/>
    : path===cp.styles&&user.role!=='member'
      ? <CompanyStylesPage theme={theme}/>
    : path === '/library/intros' || path===cp.intros&&user.role!=='member'
      ? <IntroLibraryPage user={user} theme={theme}/>
    : path === '/library/products' || path === '/library/talents' || (path===cp.products||path===cp.libraryTalents)&&user.role!=='member'
      ? <CompanyLibraryPage user={user} theme={theme} kind={path===cp.products||path==='/library/products'?'products':'talents'}/>
    : user.role !== 'member' && (path===cp.data||path===cp.ad||path===cp.talents)
      ? <DataPage user={user} theme={theme} onLogout={onLogout} companySection={path===cp.ad?'ad':path===cp.talents?'talents':undefined}/>
      : user.role === 'admin'
        ? <AdminPage user={user} theme={theme} onLogout={onLogout} path={path} search={location.search}/>
        : user.role === 'leader'
          ? <LeaderPage user={user} theme={theme} onLogout={onLogout} path={path}/>
          : <MemberPage user={user} theme={theme} onLogout={onLogout}/>;
}