import {useEffect,useRef,useState} from 'react';
import type {VideoReadProblem,VideoReadState} from '../../utils/video-read';
import '../../styles/motion/scan-look.css';

type ScanGroup={key:string;id:string;names:string;first:string;count:number};
export function scanGroups(problems:VideoReadProblem[]){
 const groups=new Map<string,ScanGroup>();
 for(const problem of problems){if(!['scan_required','not_logged_here'].includes(problem.result))continue;
  const names=problem.scan?.accounts||problem.accountName,key=problem.scan?.accounts||problem.accountId;
  if(groups.has(key))continue;
  const count=Number(/等\s*(\d+)\s*个号/.exec(names)?.[1])||names.split(/[、，,]/).filter(Boolean).length;
  groups.set(key,{key,id:problem.accountId,names:names.replace(/\s*等\s*\d+\s*个号.*$/,''),first:problem.accountName,count});
 }return [...groups.values()];
}
const QR=()=> <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/></svg>;
export function ScanRow({group,state,onScan,otherCount=0}:{group:ScanGroup;state:'expired'|'wait'|'wrong'|'done';onScan:()=>void;otherCount?:number}){
 const title=state==='wait'?'扫码窗口开着，用手机微信扫':state==='wrong'?'你扫的微信里没有「'+group.first+'」':state==='done'?group.first+(group.count>1?' 等 '+group.count+' 个号都登上了':' 登上了'):null;
 const hint=state==='wait'?'要扫的是管「'+group.first+'」的那个微信':state==='wrong'?'请用管这个号的微信再扫一次':state==='done'?'正在读数，几分钟后这里的数会更新':group.count>1?'登录过期了 · 这 '+group.count+' 个号是同一个微信管的，扫一次都登上':otherCount?'登录过期了 · 另外 '+otherCount+' 个号都读到了':'登录过期了，扫码后继续读数';
 const content=<><span className="qr">{state==='wrong'?<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 8v5M12 16.5v.01"/><circle cx="12" cy="12" r="9"/></svg>:state==='done'?<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>:<QR/>}</span><span className="t"><b>{title||<>扫码登 {group.names}{group.count>1&&<em> 等 {group.count} 个号</em>}</>}</b><small>{hint}</small></span>{(state==='expired'||state==='wrong')&&<span className="go">{state==='wrong'?'再扫一次':'扫码'}</span>}</>;
 return state==='done'||state==='wait'?<div className={'look-scan '+state} role="status">{content}</div>:<button type="button" className={'look-scan '+(state==='expired'?'':state)} onClick={onScan}>{content}</button>;
}
export function ScanRows({problems,state,host,accountCount,freshness,freshnessAt,unreadAccountIds,readLabel,readDisabled,readHint,onRead,onScan}:{problems:VideoReadProblem[];state?:VideoReadState;host:boolean;accountCount:number;freshness:string;freshnessAt:string;unreadAccountIds:string[];readLabel:string;readDisabled:boolean;readHint?:string;onRead:()=>void;onScan:(id:string)=>Promise<void>}){
 const [active,setActive]=useState<string>(),remembered=useRef<ScanGroup[]>([]),wasOpening=useRef(false);
 useEffect(()=>{
  if(!state?.openingLogin&&['completed','failed'].includes(state?.status||'')){setActive(undefined);wasOpening.current=false;}
 },[state?.status,state?.openingLogin]);
 const lastRoster=useRef<string[]>();
 const allowed=new Set(state?.accountIds);
 if(state?.accountIds){
  if(lastRoster.current?.some(id=>!allowed.has(id)))remembered.current=[];
  lastRoster.current=state.accountIds;
 }
 const lastUnread=useRef<string[]>([]);if(!state?.openingLogin)lastUnread.current=unreadAccountIds;
 else if(state.accountIds)lastUnread.current=lastUnread.current.filter(id=>allowed.has(id));
 const unread=state?.openingLogin?[...new Set([...lastUnread.current,...unreadAccountIds])]:unreadAccountIds;
 // Data's rendered problem rows use `scan` for a click handler. Keep the native
 // problem metadata here so accounts from the same WeChat share one scan row.
 const nativeProblems=state?.problems.filter(p=>!state.accountIds||state.accountIds.includes(p.accountId));
 // While the scan window is open, keep the native WeChat grouping even if its
 // problem list is temporarily empty; server rows have no grouping metadata.
 const current=scanGroups(nativeProblems?.length||state?.openingLogin||state&&['reading','completed'].includes(state.status)?nativeProblems||[]:problems);if(current.length)remembered.current=[...new Map([...remembered.current,...current].map(g=>[g.id,g])).values()];
 if(state?.openingLogin)wasOpening.current=true;
 const done=!!active&&wasOpening.current&&!state?.openingLogin&&!current.some(g=>g.id===active)&&state?.status==='reading';
 const groups=done?[...remembered.current.filter(g=>g.id===active),...current]:state?.openingLogin&&!current.length?remembered.current.filter(g=>!active||g.id===active):current;
 const scan=(id:string)=>{wasOpening.current=false;setActive(id);void onScan(id);};
 return <><div className="fresh look-scan-fresh"><span>{readHint??(done?'刚刚登上 · '+(groups[0]?.count||1)+' 个号都在读':unread.length?freshnessAt+' · '+unread.length+' 个号没读到':freshness)}</span>{(!groups.length||state?.status==='idle'&&!state.problems.length)&&<button className={'pbtn go'+(readHint?' busy-button':'')} data-perf="read-retry" disabled={readDisabled} onClick={onRead}>{readLabel}</button>}</div>{host&&groups.map(g=>{
  const waiting=!!state?.openingLogin&&(active===g.id||!active),wrong=!waiting&&!!state?.loginMessage&&/没有|不对|扫错|不是|未找到/.test(state.loginMessage)&&(active===g.id||!active);
  return <ScanRow key={g.key} group={g} state={done&&g.id===active?'done':waiting?'wait':wrong?'wrong':'expired'} otherCount={Math.max(0,accountCount-unread.length)} onScan={()=>scan(g.id)}/>;
 })}{problems.filter(p=>!['scan_required','not_logged_here'].includes(p.result)).map(p=><div className="fresh" key={p.accountId+':'+p.result}><span>{p.message}</span></div>)}</>;
}
