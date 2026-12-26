import {Fragment,useState} from 'react';
import type {Issue,Member} from '../../../shared/core/dashboard';
import {actionableIssue} from '../../../shared/core/dashboard';
import {ReturnedReason} from './ReturnedLook';
import '../../styles/motion/needs-you-look.css';

export function visibleNeedsIssues(issues:Issue[],members:Member[],role:string,groupId?:string|null){
 return issues.filter(i=>!i.resolved&&(role!=='leader'||i.groupId===groupId||!i.groupId&&members.some(m=>m.id===i.targetId&&m.groupId===groupId)));
}
export function NeedsYouLook({issues,members,role,groupId,onIssue,onAll,renderPrimary=true}:{issues:Issue[];members:Member[];role:string;groupId?:string|null;onIssue:(issue:Issue)=>void;onAll?:()=>void;renderPrimary?:boolean}){
 const [open,setOpen]=useState<string[]>([]);
 const visible=visibleNeedsIssues(issues,members,role,groupId);
 const returned=visible.filter(i=>i.action==='returned'),unreconciled=visible.filter(i=>i.action==='awaiting_reconcile'),actionable=visible.filter(actionableIssue),first=actionable[0];
 const count=returned.reduce((n,i)=>n+(Number(/的 (\d+) 条/.exec(i.title)?.[1])||i.details?.split('\n').filter(Boolean).length||1),0);
 return <div className="todo up alive-spot look-needs-you" aria-label="需要你看"><div className="rd-h"><b>需要你看</b><span role={onAll?'button':undefined} tabIndex={onAll?0:undefined} aria-label={onAll?'查看全部要处理':undefined} onClick={onAll} onKeyDown={e=>{if(onAll&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onAll();}}}>{actionable.length} 件要处理 · {count} 条等重交</span></div>
  {first?<><div className="look-needs-main"><div><div className="rd-next"><i className="dot look-stuck-dot"/><span>{first.title}</span></div><div className="rd-sub">{first.sub}</div></div></div>{actionable.slice(1,4).map(i=><div className="td" key={i.key}><i className="dot look-stuck-dot"/><div className="tt"><span>{i.title}</span><small>{i.sub}</small></div><button className="tbtn" onClick={()=>onIssue(i)}>{i.act}</button></div>)}</>:<div className="look-needs-clear">没有要你处理的事</div>}
  {[{rows:returned,heading:'被退回 · 等组员重交，不用你处理'},{rows:visible.filter(i=>i.action==='awaiting_receipt'),heading:'等原电脑收件'},{rows:unreconciled,heading:'等对账 · 不用你处理'}].map(({rows,heading})=>!!rows.length&&<Fragment key={heading}><div className="look-needs-group">{heading}</div>{rows.map(issue=>{
   const expanded=open.includes(issue.key),detail=(issue.details||issue.sub).split('\n').filter(Boolean),group=members.find(m=>m.id===issue.targetId)?.groupName||'',total=Number(/的 (\d+) 条/.exec(issue.title)?.[1])||detail.length;
   return <div className={'td look-returned-row'+(expanded?' open':'')} key={issue.key}><i className="dot look-back-dot"/><div className="tt"><span>{issue.title}</span>{!expanded&&<small className="look-reason-summary"><span className="look-reason-text">{issue.sub}</span>{total>1&&<span className="look-reason-count">等 {total} 条</span>}</small>}</div><button className="tbtn" aria-expanded={expanded} onClick={()=>setOpen(expanded?open.filter(k=>k!==issue.key):[...open,issue.key])}>{expanded?'收起':issue.act}</button>{expanded&&<div className="look-returned-reasons">{detail.map((line,k)=>{const at=line.indexOf('：');return <div key={k}>{at>=0&&<b>{line.slice(0,at)}</b>}<p><ReturnedReason text={at>=0?line.slice(at+1):line}/></p>{group&&<small>{group}</small>}</div>;})}</div>}</div>;
  })}</Fragment>)}
  {renderPrimary&&first&&<div className="rd-acts"><button type="button" className="lt look-primary-action" onClick={()=>onIssue(first)}>{first.act}</button></div>}
 </div>;
}
