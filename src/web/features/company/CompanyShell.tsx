import {useLayoutEffect,useRef,useState,useSyncExternalStore,type MouseEvent,type ReactNode} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import type {ManageData} from '../../../shared/core/manage';
import {roleLabels} from '../../../shared/core/role-labels';
import {Avatar,AvatarEditor} from '../../components/Avatar';
import {AppearanceSetting} from '../../hooks/appearance';
import {api,logoutRequest} from '../../utils/api';
import {accountSearchPath,companyNavigation,companyPaths,companySearchSections,type CompanyIcon,type CompanyLink,type CompanySection} from '../../utils/company-navigation';
import {CompanyHeaderContext} from '../../hooks/company-header-context';
import {CompanySearch} from './CompanySearch';
import {CompanyAlerts,CompanyWater} from '../accounts/CompanyStatus';
import {cutTotals,CompanySnapshots} from '../../utils/company-snapshots';
import {goPage} from '../../hooks/video-read';
import {useBuildNavigation} from '../../utils/build-refresh';
import {editingPagePath} from '../../utils/navigation';
import {Sheet} from '../../components/ui';
import '../../styles/company/company-shell.css';

const icons:Record<CompanyIcon|'side'|'menu'|'more'|'x'|'moon'|'sun'|'search',ReactNode>={
  chart: <> <path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/> </>,
  tv: <> <rect x="2" y="7" width="20" height="15" rx="2"/><polyline points="17 2 12 7 7 2"/> </>,
  table: <path d="M3 4h18v16H3zM3 9h18M9 9v11M15 9v11"/>,
  calendar: <path d="M3 5h18v16H3zM3 10h18M7 3v4M17 3v4M7 14h2M11 14h2M15 14h2M7 17h2M11 17h2"/>,
  eye: <> <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/> </>,
  users: <> <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/> </>,
  monitor: <> <rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/> </>,
  grid: <> <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/> </>,
  video: <> <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/> </>,
  trend: <> <polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/> </>,
  flame: <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>,
  queue: <> <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/> </>,
  list: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>,
  sliders: <> <line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/> </>,
  scissors: <> <circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/> </>,
  rocket: <> <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/> </>,
  box: <> <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/> </>,
  pc: <> <rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/> </>,
  settings: <> <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/> </>,
  link: <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>,
  user: <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8"/>,
  side: <path d="M3 3h18v18H3zM9 3v18"/>,
  menu: <path d="M3 6h18M3 12h18M3 18h18"/>,
  more: <path d="M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"/>,
  x: <path d="M18 6 6 18M6 6l12 12"/>,
  moon: <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>,
  sun: <path d="M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>,
  search: <path d="M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0zM16 16l5 5"/>,
};
function Icon({name}:{name:keyof typeof icons}){
  return <svg className="company-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{icons[name]}</svg>;
}

const liteAdminUrl='https://lite.example.com/admin/';

function WorkspaceSwitch({switching,open}:{switching:boolean;open:()=>void}){
  return <div className="company-workspaces" role="group" aria-label="切换后台">
    <a href={liteAdminUrl} rel="noopener noreferrer" aria-busy={switching} onClick={event=>{
      if(event.button!==0||event.ctrlKey||event.shiftKey||event.metaKey||event.altKey)return;
      event.preventDefault();
      open();
    }}>{switching?'正在进…':'对外产品'}</a>
    <span aria-current="true">内部中枢</span>
  </div>;
}

type Menu='all'|'more'|'appearance';
const sidebarKey='haomai.company.sidebar.collapsed';
const mobileQuery='(max-width:860px)';
function readCollapsed(){
  try{return localStorage.getItem(sidebarKey)==='1';}catch{return false;}
}

export function CompanyShell({user,theme,path,onLogout,children}:{
  user:CurrentUser;theme:string;path:string;onLogout:()=>void;children:ReactNode;
}){
  const [summary,setSummary]=useState<HTMLSpanElement|null>(null);
  const [description,setDescription]=useState<HTMLDivElement|null>(null);
  const [actions,setActions]=useState<HTMLDivElement|null>(null);
  const [me,setMe]=useState(false),[error,setError]=useState('');
  const [collapsed,setCollapsed]=useState(readCollapsed);
  const [menu,setMenu]=useState<Menu|null>(null),[appearanceMessage,setAppearanceMessage]=useState('');
  const opener=useRef<HTMLButtonElement|null>(null);
  const account=useRef<(()=>void)|null>(null);
  const tabs=useRef<HTMLElement>(null),modules=useRef<HTMLElement>(null),shell=useRef<HTMLDivElement>(null);
  const admin=user.role==='admin';
  const [switching,setSwitching]=useState(false);
  const switchPending=useRef(false);
  useLayoutEffect(()=>{
    if(!admin)return;
    function resetSwitch(event:PageTransitionEvent){
      if(!event.persisted)return;
      switchPending.current=false;
      setSwitching(false);
    }
    window.addEventListener('pageshow',resetSwitch);
    return ()=>window.removeEventListener('pageshow',resetSwitch);
  },[admin]);
  async function openLiteAdmin(){
    if(switchPending.current)return;
    switchPending.current=true;
    setSwitching(true);
    try{
      const {url}=await api<{url:string}>('/sso/lite',{method:'POST'});
      location.assign(url||liteAdminUrl);
    }catch{
      location.assign(liteAdminUrl);
    }
  }
  const accountGroups=useRef<ManageData['groups']>();
  const [snapshots]=useState(()=>new CompanySnapshots(data=>{
    if(location.pathname!==companyPaths.accounts||data.period!=='day')return;
    const params=new URLSearchParams(location.search);
    if(params.has('day')||(params.get('period')||'day')!=='day')return;
    accountGroups.current=data.groups;
    // A cold search link only knows the account. Complete it with the page's own read.
    const id=params.get('account');
    if(id&&params.size===1){
      history.replaceState(history.state,'',accountSearchPath(id,data.groups)+location.hash);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }));
  useLayoutEffect(()=>{accountGroups.current=undefined;},[path]);
  const [alertsOpen,setAlertsOpen]=useState(false);
  useLayoutEffect(()=>setAlertsOpen(false),[path]);
  function changeAlerts(open:boolean){
    if(open)snapshots.refresh();
    setAlertsOpen(open);
  }
  const cut=cutTotals(useSyncExternalStore(snapshots.subscribe,snapshots.getSnapshot).cut);
  const pageReadsEditing=path===companyPaths.cut||path===companyPaths.cutDelivery;
  useLayoutEffect(()=>{if(admin&&!pageReadsEditing)return snapshots.watchEditing();},[admin,pageReadsEditing,snapshots]);
  useLayoutEffect(()=>snapshots.dispose,[snapshots]);
  const water=<CompanyWater store={snapshots} canSeeAd={admin||user.groupName==='爆发组'}/>;
  const {sections,section,page,active}=companyNavigation(path,admin?'admin':'leader',user.workflowCloudReviewEnabled);
  const pageHead=page&&path!==editingPagePath?{description,actions}:undefined;
  const cutBadge=(cut.issues??0)+(cut.help??0);
  const {press,open}=useBuildNavigation();

  useLayoutEffect(()=>{
    const mobile=matchMedia(mobileQuery);
    const sync=()=>{
      setMenu(null);
      const row=mobile.matches?tabs.current:modules.current;
      const link=row?.querySelector<HTMLElement>('[aria-current]');
      if(row&&link){
        const a=link.getBoundingClientRect(),b=row.getBoundingClientRect();
        if(a.right>b.right)row.scrollLeft+=a.right-b.right;
        else if(a.left<b.left)row.scrollLeft-=b.left-a.left;
      }
    };
    sync();
    mobile.addEventListener('change',sync);
    return ()=>mobile.removeEventListener('change',sync);
  },[path]);

  function closeMenu(){
    setMenu(null);
    opener.current?.focus({preventScroll:true});
  }
  function toggleMenu(which:Menu,button:HTMLButtonElement){
    opener.current=button;
    setMenu(menu===which?null:which);
  }
  useLayoutEffect(()=>{
    if(!menu)return;
    const panel=shell.current?.querySelector<HTMLElement>('#company-'+menu+'-menu');
    panel?.focus({preventScroll:true});
    const dismiss=(event:Event)=>{
      const node=event.target;
      if(node instanceof Node&&!panel?.contains(node)&&!opener.current?.contains(node)&&
        !(menu==='all'&&node instanceof Element&&node.closest('.company-search-panel,.company-search-shade')))setMenu(null);
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!(event.target instanceof Element&&event.target.closest('.company-search-panel'))){
        event.preventDefault();closeMenu();
      }
    };
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('focusin',dismiss);
    document.addEventListener('keydown',escape);
    return ()=>{
      document.removeEventListener('pointerdown',dismiss);
      document.removeEventListener('focusin',dismiss);
      document.removeEventListener('keydown',escape);
    };
  },[menu]);

  function toggleSidebar(){
    const next=!collapsed;
    setCollapsed(next);
    try{localStorage.setItem(sidebarKey,next?'1':'0');}catch{}
  }

  function follow(event:MouseEvent<HTMLAnchorElement>,target:string){
    if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    if(menu)closeMenu();
    open(event,target===path?undefined:target,()=>goPage(target));
  }
  function navLink(link:CompanyLink,selected:boolean,text=link.label){
    const badge=link.path===companyPaths.cut?cutBadge:0;
    return <a key={link.path} aria-description={badge?badge+' 条待处理':undefined} href={link.path} aria-label={link.label} title={link.label}
      aria-current={selected?'page':undefined} data-perf={link.perf} onPointerDown={press}
      onClick={event=>follow(event,link.path)}><Icon name={link.icon}/><span>{text}</span>{!!badge&&<b className="company-page-badge">{badge}</b>}</a>;
  }
  const sectionLink=(block:CompanySection,text=block.label)=>
    navLink({...block.pages[0],label:block.label,icon:block.icon},block===section,text);
  const all=menu==='all';
  const searchOptions={sections:companySearchSections(sections),container:shell,icon:Icon,
    accountPath:(id:string)=>accountSearchPath(id,accountGroups.current)};
  const mobileMenu=(menu==='all'||menu==='more')&&<>
    <div className="company-menu-shade" aria-hidden="true"/>
    <nav id={'company-'+menu+'-menu'} className="company-mobile-panel" aria-label={all?'全部菜单':'更多'} tabIndex={-1}>
      <div className="company-menu-heading"><strong>{all?'全部菜单':'更多'}</strong>
        <button className="company-icon-button" type="button" aria-label="关闭菜单" onClick={closeMenu}><Icon name="x"/></button>
      </div>
      {all&&admin&&<WorkspaceSwitch switching={switching} open={openLiteAdmin}/>}
      {all&&<div className="company-mobile-tools">
        <button className="company-icon-button company-mobile-search" type="button"
          onClick={()=>shell.current?.querySelector<HTMLButtonElement>('.company-search-trigger')?.click()}>
          <Icon name="search"/>搜索
        </button>
        <AppearanceSetting say={setAppearanceMessage}/>
        {appearanceMessage&&<p role="status">{appearanceMessage}</p>}
      </div>}
      {(all?sections:sections.filter(block=>!block.bottomLabel)).map(block=><div className="company-menu-group" key={block.pages[0].path}>
        {all?<><div className="company-section-name">{sectionLink(block)}</div>
          {block.pages.map(link=>navLink(link,link.path===active))}</>:sectionLink(block)}
      </div>)}
      {all&&water}
    </nav>
  </>;

  return <CompanyHeaderContext.Provider value={{account,summary,pageHead,snapshots,openAlerts:()=>changeAlerts(true)}}>
    <div className="company-shell" ref={shell} data-theme={theme} data-collapsed={collapsed}>
      <header className="company-header"><div className="company-header-row">
        <a className="company-brand" href={companyPaths.overview} onPointerDown={press} onClick={event=>follow(event,companyPaths.overview)}>
          <img src="/assets/company-logo.svg" alt="" width="32" height="32"/>
          <div><b>好麦中台</b><small>{admin?'内部中枢':user.groupName+' · 组长'}</small></div>
        </a>
        {admin&&<WorkspaceSwitch switching={switching} open={openLiteAdmin}/>}
        <button className="company-hamburger company-icon-button" type="button" aria-label="打开全部菜单"
          aria-expanded={menu==='all'} aria-controls="company-all-menu" onClick={event=>toggleMenu('all',event.currentTarget)}><Icon name="menu"/></button>
        <b className="company-mobile-title">{section.label}</b>
        <nav ref={modules} className="company-primary" aria-label="主导航">{sections.map(block=>sectionLink(block))}</nav>
        {(admin||user.role==='leader')&&<CompanySearch key={'search:'+path} {...searchOptions}/>}
        <CompanyAlerts key={path} store={snapshots} container={shell} open={alertsOpen} setOpen={changeAlerts}/>
        <div className="company-appearance">
          <button type="button" className="company-icon-button" aria-label="切换外观" title="切换外观"
            aria-controls="company-appearance-menu" aria-expanded={menu==='appearance'}
            onClick={event=>toggleMenu('appearance',event.currentTarget)}><Icon name={theme==='dark'?'sun':'moon'}/></button>
          <div id="company-appearance-menu" className="company-appearance-menu" hidden={menu!=='appearance'} tabIndex={-1}>
            <AppearanceSetting say={setAppearanceMessage}/>
            {appearanceMessage&&<p role="status">{appearanceMessage}</p>}
          </div>
        </div>
        <button type="button" className="company-account" aria-label="我的账号" title={user.name}
          onClick={()=>{if(account.current)account.current();else{setError('');setMe(true);}}}>
          <Avatar user={user} size={26}/><span className="company-account-name"><b>{user.name}</b><small>{admin?'管理员':'组长'}</small></span>
        </button>
      </div></header>
      <div className="company-layout">
        <aside className="company-sidebar">
          <div className="company-section-name"><b>{section.label}</b>
            <button type="button" className="company-collapse" onClick={toggleSidebar}
              aria-label={collapsed?'展开菜单':'收起菜单'} title={collapsed?'展开菜单':'收起菜单'} aria-expanded={!collapsed}>
              <Icon name="side"/>
            </button>
          </div>
          <nav className="company-pages" aria-label="当前块的页">
            {section.pages.map(link=>navLink(link,link.path===active))}
          </nav>
          {!collapsed&&water}
        </aside>
        <div className="company-content" data-screen={path===companyPaths.screen||undefined}>
          {page&&pageHead&&<div className="company-shell-head company-nav-width">
            <header className="company-page-head">
              <div className="company-page-intro">
                <div className="company-page-heading"><h1>{page.label}</h1><span>好麦内部后台 · {section.label}</span></div>
                <div className="company-page-description" ref={setDescription}/>
                {page.description&&<div className="company-page-default">{page.description}</div>}
              </div>
              <div className="company-page-right">
                <span className="company-header-summary" ref={setSummary}/>
                <div className="company-page-controls" ref={setActions}/>
              </div>
            </header>
            {page.tabs&&<nav className="company-tabs" ref={tabs} aria-label="页内导航">
              {page.tabs.map(tab=>{
                const badge=tab.path===companyPaths.cutIssues?cut.issues:tab.path===companyPaths.cutHelp?cut.help:0;
                return <a key={tab.path} href={tab.path} aria-label={tab.label} aria-description={badge?badge+(tab.path===companyPaths.cutIssues?' 张没关':' 条没处理'):undefined}
                  aria-current={tab.path===path?'page':undefined}
                  data-perf={tab.perf} onPointerDown={press} onClick={event=>follow(event,tab.path)}>
                  {tab.label}{!!badge&&<b className="company-page-badge">{badge}</b>}
                </a>;
              })}
            </nav>}
          </div>}
          {children}
        </div>
      </div>
      <nav className="company-bottom" aria-label="主导航">
        {sections.filter(block=>block.bottomLabel).map(block=>sectionLink(block,block.bottomLabel))}
        <button type="button" aria-expanded={menu==='more'} aria-controls="company-more-menu" data-active={!section.bottomLabel}
          onClick={event=>toggleMenu('more',event.currentTarget)}>
          <Icon name="more"/><span>更多</span>
        </button>
      </nav>
      {mobileMenu}
      {me&&<div className={'hb company-account-layer'+(theme==='dark'?' theme-dark':'')}>
        <Sheet title="我的账号" sub={user.name+' · '+roleLabels[user.role]} onClose={()=>setMe(false)}
          footer={<button className="bp sm" onClick={()=>void logoutRequest().then(onLogout).catch(e=>setError(e.message))}>退出登录</button>}>
          <AvatarEditor user={user} say={setError}/><p className="note">{user.phone}</p>
          {error&&<p role="status">{error}</p>}
        </Sheet>
      </div>}
    </div>
  </CompanyHeaderContext.Provider>;
}
