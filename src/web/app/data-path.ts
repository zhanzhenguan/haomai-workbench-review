// Which video-data request a page opens with. Kept apart from Data.tsx so the first screen can ask for it
// during the login door without loading the whole video-data page.
import type { CurrentUser } from "../../shared/schema";
export const savedScope=()=>{try{return localStorage.getItem('haomai.video-data.scope')==='team'?'team':'me';}catch{return 'me';}};
export const initialScope=(user:CurrentUser)=>!user.teamLead?'me':matchMedia('(max-width:900px)').matches&&!window.haomaiBridge?.videoData?'team':savedScope();
export const dataScope=(user:CurrentUser,scope:string)=>user.role==='admin'?'all':user.role==='leader'?'group':scope;
export function dataPath(scope:string,period:string,groupId:string|null,userId:string|null,talentId:string|null=null){
  // 11-10: a 达人 view is company-wide and needs no scope.
  if(talentId)return '/video-data?'+new URLSearchParams({talent:talentId,period});
  const query=new URLSearchParams({scope,period});
  if(groupId)query.set('groupId',groupId);
  if(userId)query.set('userId',userId);
  return '/video-data?'+query;
}
export function loginVideoDataPath(user:CurrentUser,search:string){
  const query=new URLSearchParams(search);
  return dataPath(dataScope(user,initialScope(user)),'day',user.role==='admin'?query.get('group'):null,query.get('person'),query.get('talent'));
}
