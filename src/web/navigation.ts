import {companyPaths,editingPagePath,memberManagePath,memberQihaoPath,memberReviewsPath} from './utils/company-navigation';

export {editingPagePath};
export type MemberRoute="manage"|"workbench"|"digital"|"submit"|"remix"|"dedup"|"publish"|"hot"|"data"|"copy"|"extract"|"editing"|"team"|"qihao"|"clone"|"reviews";
export const memberEntries=[{id:"manage",label:"管理"},{id:"workbench",label:"工作台"},{id:"digital",label:"数字人"},{id:"submit",label:"交给剪辑"},{id:"remix",label:"混剪"},{id:"dedup",label:"去重"},{id:"reviews",label:"云审片"},{id:"publish",label:"发布"},{id:"hot",label:"爆款"},{id:"data",label:"数据"},{id:"copy",label:"文案库"},{id:"extract",label:"视频提取"},{id:"editing",label:"剪辑"},{id:"team",label:"我的小组"},{id:"qihao",label:"起号"},{id:"clone",label:"复刻出片"}] as const;
let editingVisible=false;
export const setEditingVisible=(visible:boolean)=>{editingVisible=visible;};
export const editingNavigation=()=>editingVisible;
let cloudReviewVisible=false;
export const setCloudReviewVisible=(visible:boolean)=>{cloudReviewVisible=visible;};
export function goPage(path:string){
  if(new URL(path,location.href).href===location.href)return;
  history.pushState({},'',path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({top:0,behavior:'instant'});
}
export function goEditing(){
  if(location.pathname!==editingPagePath)history.pushState({},'',editingPagePath);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({top:0,behavior:'instant'});
}
let digitalCount=0;export const setDigitalCount=(count:number)=>{digitalCount=count;};
export const hasMakeBridge=()=>!!window.haomaiBridge?.makeState&&!!window.haomaiBridge?.dedupStart&&!!window.haomaiBridge?.remixStart;
export const hasDigitalHuman=()=>!!window.haomaiBridge?.digitalHuman&&!window.haomaiBridge.isMock;
export const memberNav=(active:MemberRoute,go:(route:MemberRoute)=>void,digitalEnabled=false,teamLead=false)=>memberEntries.filter(n=>(!["manage","team","qihao","clone"].includes(n.id)||teamLead)&&(n.id!=="editing"||editingVisible)&&(n.id!=="reviews"||cloudReviewVisible)&&(n.id!=="digital"||(digitalEnabled&&hasDigitalHuman()))&&(!['remix','dedup'].includes(n.id)||hasMakeBridge())).map(n=>({...n,perf:'nav-'+n.id,cls:n.id===active?"on":"",hasCount:n.id==="digital"&&digitalCount>0,count:String(digitalCount),
  path:n.id==='workbench'&&!teamLead?'/workspace':n.id==='manage'?memberManagePath:n.id==='qihao'?qihaoPath:'/workspace/'+n.id,
  go:()=>n.id==="manage"?goPage(memberManagePath):n.id==="qihao"?goQihao():n.id==="editing"?goEditing():n.id==="reviews"?goPage(memberReviewsPath):go(n.id)}));
export const memberRoute=({pathname,search}:Pick<Location,'pathname'|'search'>=location):MemberRoute=>{
  if(pathname==='/workspace/publish')return 'publish';
  if(pathname==='/workspace/submit')return 'submit';
  if(pathname==='/workspace/data')return 'data';
  if(pathname==='/workspace/copy')return 'copy';
  if(pathname===editingPagePath)return 'editing';
  if(pathname===memberReviewsPath)return 'reviews';
  const legacy=new URLSearchParams(search).get('make');
  if(legacy==='remix'||legacy==='dedup')return legacy;
  return pathname==="/workspace/team"?"team":pathname==="/workspace/clone"?"clone":pathname==="/workspace/digital"?"digital":pathname==="/workspace/hot"?"hot":pathname==="/workspace/extract"?"extract":pathname==="/workspace/remix"?"remix":pathname==="/workspace/dedup"?"dedup":"workbench";
};

export const qihaoPath=memberQihaoPath;
export function goQihao(){
  if(location.pathname!==qihaoPath)history.pushState({},'',qihaoPath);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({top:0,behavior:'instant'});
}
export type NavItem={id:string;label:string;go:()=>void;path?:string;cls?:string;perf?:string;hasCount?:boolean;count?:string;more?:boolean};
export function goManage(){goPage(companyPaths.accounts);}
