import type {VideoData} from '../../server/modules/video/video-data';
import type {VideoReadState} from '../hooks/video-read';

export function currentVideoData<T extends Pick<VideoData,'isMine'|'accounts'|'summary'>>(data:T,accountIds?:string[]):T {
  if(!data.isMine||!accountIds)return data;
  const ids=new Set(accountIds),accounts=data.accounts.filter(a=>ids.has(a.id));
  const readCount=accounts.filter(a=>!a.missingAccountIds.length).length;
  return {...data,accounts,summary:{...data.summary,accountCount:accounts.length,readCount,
    missingAccountIds:accounts.flatMap(a=>a.missingAccountIds),
    readAt:Math.max(0,...accounts.map(a=>a.readAt??0))||null,lastReadAt:Math.max(0,...accounts.map(a=>a.lastReadAt??0))||null}};
}

export const videoScanLabel=(problem:{accountName:string;scan?:{accounts:string}})=>'扫码登 '+(problem.scan?.accounts||problem.accountName);

export function currentReadState(state:VideoReadState|undefined,accounts:readonly {id:string}[]){
  if(!state)return state;
  const ids=new Set(accounts.map(a=>a.id)),accountIds=(state.accountIds??[...ids]).filter(id=>ids.has(id));
  const allowed=new Set(accountIds);
  const stale=(state.accountIds?.length??accountIds.length)!==accountIds.length||state.problems.some(p=>!allowed.has(p.accountId));
  const problems=state.problems.filter(p=>allowed.has(p.accountId)).map(p=>
    stale&&p.scan?{...p,scan:{...p.scan,accounts:p.accountName}}:p);
  const status=state.status==='scan_required'&&!problems.some(p=>p.result==='scan_required'||p.result==='not_logged_here')?'completed':state.status;
  return {...state,status,accountIds,problems,done:Math.min(state.done,allowed.size),total:Math.min(state.total,allowed.size)};
}

// The server records successful reads for the day. A local login can expire
// afterward, so current native problems must also count as unread.
export function unreadVideoAccountIds(data:Pick<VideoData,'accounts'>,problems:{accountId:string}[]=[]){
 const current=new Set(data.accounts.map(a=>a.id));
 return [...new Set([...data.accounts.flatMap(a=>a.missingAccountIds),...problems.map(p=>p.accountId)])].filter(id=>current.has(id));
}
