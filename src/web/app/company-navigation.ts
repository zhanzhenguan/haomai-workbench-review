import type {CurrentUser} from '../../shared/schema';
import type {ManageData} from '../../shared/core/manage';

const addresses={
  overview:['/','/'],
  screen:['/overview/screen','/screen'],
  groups:['/overview/groups','/overview/groups'],
  calendar:['/overview/calendar','/overview/calendar'],
  data:['/accounts/videos','/data'],
  talents:['/accounts/talents','/data/talents'],
  ad:['/ops/haitun','/data/ad'],
  hot:['/hot','/data/hot'],
  benchmarks:['/hot/benchmarks','/data/hot/library'],
  clone:['/hot/progress','/data/hot/progress'],
  cloneProducer:['/hot/progress/producer','/hot/progress/producer'],
  copy:['/workspace/copy','/workspace/copy'],
  qihao:['/ops/qihao','/data/qihao'],
  reviews:['/ops/reviews','/workspace/reviews'],
  accounts:['/accounts','/manage/accounts'],
  staff:['/staff','/manage/staff'],
  people:['/staff/roster','/manage/people'],
  cut:['/ops/editing','/manage/cut'],
  cutIssues:['/ops/editing/issues','/manage/cut/issues'],
  cutHelp:['/ops/editing/help','/manage/cut/help'],
  cutDelivery:['/ops/editing/delivery','/manage/cut/delivery'],
  products:['/system/library','/manage/library/products'],
  libraryTalents:['/system/library/talents','/manage/library/talents'],
  styles:['/system/library/styles','/manage/library/styles'],
  intros:['/system/library/intros','/manage/library/intros'],
  deviceHealth:['/system/health','/manage/device-health'],
  settings:['/system/settings','/manage/settings'],
  experience:['/system/settings/experience','/manage/settings/experience'],
  audit:['/system/settings/audit','/manage/settings/audit'],
} as const;
type Addresses=typeof addresses;
export const companyPaths=Object.fromEntries(Object.entries(addresses).map(([key,[path]])=>[key,path])) as {
  readonly [K in keyof Addresses]:Addresses[K][0]
};
const p=companyPaths;
const canonical=new Map<string,string>(Object.values(addresses).map(([path,old])=>[old,path]));
const legacy=new Map<string,string>(Object.values(addresses));
export const companyRoutePath=(path:string)=>canonical.get(path)??path;
export const editingPagePath='/workspace/editing';
export const memberManagePath='/manage';
export const memberQihaoPath='/qihao';
export const memberReviewsPath=addresses.reviews[1];

export function accountSearchPath(id:string,groups?:ManageData['groups']){
  if(!groups)return p.accounts+'?'+new URLSearchParams({account:id});
  for(const group of groups)for(const talent of group.talents){
    if(talent.accounts.some(account=>account.id===id))
      return p.accounts+'?'+new URLSearchParams({group:group.id,talent:talent.id,account:id});
  }
  return p.accounts;
}
export const isSettingsPath=(path:string)=>
  path===p.settings||path===p.experience||path===p.audit;
export type CutPath=typeof p.cut|typeof p.cutIssues|typeof p.cutHelp|typeof p.cutDelivery;
export const isCutPath=(path:string):path is CutPath=>
  path===p.cut||path===p.cutIssues||path===p.cutHelp||path===p.cutDelivery;
export const cutGroupPath=(path:CutPath,groupId?:string|null)=>
  groupId?path+'?'+new URLSearchParams({editingGroup:groupId}):path;

type Path=(typeof p)[keyof typeof p];
export type CompanyIcon='chart'|'tv'|'table'|'calendar'|'eye'|'users'|'monitor'|'grid'|'video'|'trend'|'flame'|'queue'|'list'|
  'sliders'|'scissors'|'rocket'|'box'|'pc'|'settings'|'link'|'user';
type CompanyTab={label:string;path:Path;perf?:string};
export type CompanyLink=CompanyTab&{icon:CompanyIcon;description?:string;tabs?:CompanyTab[]};
export type CompanySection={label:string;icon:CompanyIcon;pages:CompanyLink[];bottomLabel?:string};

const overview:CompanySection={label:'经营总览',icon:'chart',bottomLabel:'总览',pages:[
  {label:'实时经营总览',path:p.overview,icon:'tv',perf:'nav-overview',description:'挂墙大屏版与经营数据版一键切换',tabs:[
    {label:'挂墙大屏版',path:p.screen},{label:'经营数据版',path:p.overview,perf:'nav-overview'},
  ]},
  {label:'四组进度与排行',path:p.groups,icon:'table',description:'各组交了、已发、发布率和今日成交对照'},
  {label:'全组排片日历',path:p.calendar,icon:'calendar',description:'按天看各达人排了多少、发了多少'},
]};
const accounts:CompanySection={label:'账号监控',icon:'monitor',bottomLabel:'账号',pages:[
  {label:'号的情况 · 矩阵',path:p.accounts,icon:'grid',description:'只算带货号：今日成交、排期和发布、掉线与违规预警'},
  {label:'视频数据与复盘',path:p.data,icon:'video',perf:'nav-data',description:'单条成片的播放、成交和投流表现'},
  {label:'达人榜',path:p.talents,icon:'trend'},
]};
const hot:CompanySection={label:'爆款与复刻',icon:'flame',bottomLabel:'爆款',pages:[
  {label:'公司爆款 & 对标库',path:p.hot,icon:'flame',perf:'nav-hot',description:'公司爆款与外部对标合一，一键派人仿写',tabs:[
    {label:'公司爆款',path:p.hot,perf:'nav-hot'},{label:'对标库',path:p.benchmarks},
  ]},
  {label:'复刻出片进度',path:p.clone,icon:'queue',description:'复刻批次、出片进度与台词核对',tabs:[
    {label:'复刻单',path:p.clone},{label:'出片员设置',path:p.cloneProducer},
  ]},
  {label:'文案库',path:p.copy,icon:'list'},
]};
const ops:CompanySection={label:'剪辑与投流',icon:'sliders',bottomLabel:'剪辑',pages:[
  {label:'四组剪辑协作',path:p.cut,icon:'scissors',description:'各组剪辑进度、问题单、求助和交付设置',tabs:[
    {label:'各组剪辑',path:p.cut},{label:'问题单',path:p.cutIssues},{label:'各组求助',path:p.cutHelp},{label:'交付设置',path:p.cutDelivery},
  ]},
  {label:'海豚投流洞察',path:p.ad,icon:'trend',description:'投流花了多少、卖回多少'},
  {label:'起号流量监控',path:p.qihao,icon:'rocket',description:'小号自然流播放，跟带货看板分开'},
]};
const library:CompanyLink={label:'统一资产库',path:p.products,icon:'box',description:'产品、角色、开头和成片风格',tabs:[
  {label:'产品库',path:p.products},{label:'角色库',path:p.libraryTalents},{label:'开头库',path:p.intros},{label:'成片风格',path:p.styles},
]};
const health:CompanyLink={label:'同事电脑健康',path:p.deviceHealth,icon:'pc',description:'电脑在线、磁盘、好麦版本和日志'};
const settings:CompanyLink={label:'系统与体验设置',path:p.settings,icon:'settings',perf:'nav-settings',description:'基本设置、体验和操作日志',tabs:[
  {label:'基本设置',path:p.settings,perf:'nav-settings'},{label:'体验',path:p.experience,perf:'nav-perf'},
  {label:'操作日志',path:p.audit},
]};
const reviews:CompanyLink={label:'云审片',path:p.reviews,icon:'video',description:'剪好的片先在这里看小样，通过或打回重剪'};
function companySections(role:'admin'|'leader',cloudReview=false):CompanySection[]{
  const admin=role==='admin';
  const hotSection=admin?hot:{...hot,pages:hot.pages.map(page=>page.path===p.clone?{...page,tabs:page.tabs?.filter(tab=>tab.path!==p.cloneProducer)}:page)};
  return [admin?overview:{...overview,pages:overview.pages.filter(page=>page.path!==p.groups)},{label:'员工监控',icon:'eye',pages:[
    {label:'员工实时状态墙',path:p.staff,icon:'eye',description:'按组看在线、产出、卡住和最近操作'},
    {label:admin?'人员与账号配置':'组员',path:p.people,icon:'users',perf:'nav-people',description:'加人建号、组长和小组长层级、好麦客户端版本'},
  ]},accounts,hotSection,cloudReview?{...ops,pages:[ops.pages[0],reviews,...ops.pages.slice(1)]}:ops,{label:'资产与系统',icon:'box',pages:admin?[library,health,settings]:[library,health]}];
}
export function companyNavigation(path:string,role:'admin'|'leader',cloudReview=false){
  const sections=companySections(role,cloudReview);
  const target=path===editingPagePath?p.cut:path;
  for(const section of sections){
    const page=section.pages.find(link=>link.path===target||link.tabs?.some(tab=>tab.path===target));
    if(page)return {sections,section,page,active:page.path};
  }
  return {sections,section:sections[0],page:undefined,active:undefined};
}

/** Search uses the same module, page and tab definitions as the shell. */
export function companySearchSections(sections:CompanySection[]):CompanySection[]{
  return sections.map(section=>({...section,pages:section.pages.flatMap(page=>[
    page,...(page.tabs??[]).filter(tab=>tab.path!==page.path).map(tab=>({...tab,icon:page.icon})),
  ])}));
}

/** Match the old member URL before applying the existing member and team-lead rules. */
export function memberCompanyLocation(href:string){
  const {pathname,search,hash}=new URL(href,location.href);
  return (legacy.get(pathname)??pathname)+search+hash;
}

function removeRouteParam(url:URL,key:string){
  // Keep the spelling, order and escaping of unrelated parameters in old bookmarks.
  if(!url.searchParams.has(key))return;
  url.search=url.search.slice(1).split('&').filter(part=>!new URLSearchParams(part).has(key)).join('&');
}

/** Canonicalize browser routes after the role is known. API paths are independent. */
export function companyLocation(user:Pick<CurrentUser,'role'|'workflowCloudReviewEnabled'>,href:string){
  const url=new URL(href,location.href);
  const {pathname,searchParams}=url;
  const oldFestivals=pathname==='/system/settings/festivals'||pathname==='/manage/settings/festivals';
  if(user.role==='member'){
    const path=companyRoutePath(pathname);
    return oldFestivals||isSettingsPath(path)||path===p.groups||path===p.calendar||path===p.screen||path===p.staff||path===p.styles||path===p.ad||path===p.talents||path===p.cloneProducer||
      isCutPath(path)&&path!==p.cut||path===p.reviews&&!user.workflowCloudReviewEnabled?'/workspace':memberCompanyLocation(href);
  }
  if(oldFestivals){
    url.pathname=p.calendar;
    url.hash='festivals';
  }else url.pathname=companyRoutePath(pathname);
  if(pathname==='/'||pathname==='/admin'){
    const section=searchParams.get('section');
    url.pathname=section==='hot'?p.benchmarks:section==='clone'?p.clone:
      section==='people'||searchParams.has('accountTalent')||url.hash==='#account-talents'?p.people:p.overview;
    removeRouteParam(url,'section');
  }else if(pathname===memberManagePath)url.pathname=searchParams.has('editingGroup')?p.cut:p.accounts;
  else if(pathname===memberQihaoPath)url.pathname=p.qihao;
  else if(pathname==='/admin/people')url.pathname=user.role==='admin'?p.people:p.overview;
  else if(pathname==='/admin/settings')url.pathname=p.settings;
  else if(pathname==='/admin/perf')url.pathname=p.experience;
  else if(pathname==='/library/products')url.pathname=p.products;
  else if(pathname==='/library/talents')url.pathname=p.libraryTalents;
  else if(pathname==='/library/intros')url.pathname=p.intros;
  else if(pathname==='/workspace'||pathname==='/login')url.pathname=p.overview;
  if(url.pathname===p.libraryTalents&&searchParams.get('tab')==='style'){
    url.pathname=p.styles;
    removeRouteParam(url,'tab');
  }
  if(user.role==='leader'&&(isSettingsPath(url.pathname)||url.pathname===p.groups))
    url.pathname=p.overview;
  if(user.role==='leader'&&url.pathname===p.cloneProducer)url.pathname=p.clone;
  if(url.pathname===p.reviews&&!user.workflowCloudReviewEnabled)url.pathname=p.overview;
  if(!legacy.has(url.pathname)&&url.pathname!==editingPagePath&&url.pathname!=='/workspace/mobile-publish')
    url.pathname=p.overview;
  return url.pathname+url.search+url.hash;
}
