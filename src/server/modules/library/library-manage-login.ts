import type {ManageLogin} from '../../../shared/core/manage.js';
import {companyRead} from '../hot/hot-company-read-cache.js';
import type {LedgerDatabase} from '../../db.js';

const inputs=['accounts','account_merges','account_reads','publications','publish_items','publish_jobs','video_events','videos'];
export const unknownManageLogin:ManageLogin={state:'unknown',lastOkAt:null,lostAt:null,expiresAt:null};

function calculateLogin(db:LedgerDatabase,demo:number,ids:string[],now:number){
 const byAccount=new Map<string,ManageLogin>();
 let nextAt=Infinity;
 if(!ids.length)return {byAccount,nextAt};
 const publicTime='COALESCE(p.published_at,p.event_at,p.created_at)';
 const latestRead=(result:'ok'|'scan_required')=>`(SELECT r.captured_at FROM account_reads r INDEXED BY manage_login_reads
   WHERE r.account_id=i.id AND r.demo=@demo AND r.result IN ('ok','scan_required') AND r.result='${result}'
     AND r.captured_at<=@now ORDER BY r.captured_at DESC LIMIT 1)`;
 const rows=db.prepare(`WITH RECURSIVE identities(id,account_id) AS (
   SELECT value,value FROM json_each(@ids)
   UNION SELECT m.old_id,i.account_id FROM identities i JOIN account_merges m ON m.new_id=i.id
 ), stage_accounts AS MATERIALIZED (
   SELECT COALESCE((SELECT CASE WHEN COUNT(DISTINCT p.account_id)=1 THEN MIN(p.account_id) ELSE '' END
     FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
     WHERE p.video_id=v.id AND p.demo=e.demo AND j.demo=e.demo AND j.created_at<=e.occurred_at
     GROUP BY j.created_at ORDER BY j.created_at DESC LIMIT 1),v.account_id) id,e.occurred_at at
   FROM video_events e INDEXED BY manage_login_scan_events
   JOIN videos v ON v.id=COALESCE(e.video_id,json_extract(e.payload_json,'$.video_id')) AND v.demo=e.demo
   WHERE e.demo=@demo AND e.type='scan_required'
 ), scan_times(account_id,at) AS (
   SELECT i.account_id,s.at FROM stage_accounts s JOIN identities i ON i.id=s.id
   UNION ALL
   SELECT i.account_id,e.occurred_at
   FROM identities i CROSS JOIN video_events e INDEXED BY manage_login_scan_results
     ON json_extract(e.payload_json,'$.data.accountId')=i.id
   WHERE e.demo=@demo AND e.type='publication_result'
     AND json_extract(e.payload_json,'$.data.result')='failed' AND json_extract(e.payload_json,'$.data.message')='要扫码'
   UNION ALL
   SELECT i.account_id,COALESCE(e.occurred_at,p.updated_at)
   FROM identities i CROSS JOIN publish_items p INDEXED BY manage_login_scan_items ON p.account_id=i.id
   LEFT JOIN video_events e ON e.client_event_id=p.result_event_key AND e.demo=p.demo AND e.type='publication_result'
   WHERE p.demo=@demo AND p.result='failed' AND p.message='要扫码'
 ), checkpoints(account_id,last_ok_at,lost_at,next_at) AS (
   SELECT i.account_id,${latestRead('ok')},${latestRead('scan_required')},NULL FROM identities i
   UNION ALL
   SELECT i.account_id,
     (SELECT ${publicTime} FROM publications p INDEXED BY manage_login_publications
      WHERE p.demo=@demo AND p.account_id=i.id AND p.result='published' AND ${publicTime}<=@now ORDER BY ${publicTime} DESC LIMIT 1),
     NULL,
     (SELECT ${publicTime} FROM publications p INDEXED BY manage_login_publications
      WHERE p.demo=@demo AND p.account_id=i.id AND p.result='published' AND ${publicTime}>@now ORDER BY ${publicTime} LIMIT 1)
   FROM identities i
   UNION ALL
   SELECT i.account_id,MAX(COALESCE(p.published_at,p.updated_at)) FILTER (WHERE COALESCE(p.published_at,p.updated_at)<=@now),
     NULL,MIN(COALESCE(p.published_at,p.updated_at)) FILTER (WHERE COALESCE(p.published_at,p.updated_at)>@now)
   FROM identities i CROSS JOIN publish_items p INDEXED BY manage_items_account_time ON p.account_id=i.id
   WHERE p.demo=@demo AND p.result='published' GROUP BY i.account_id
   UNION ALL
   SELECT account_id,NULL,MAX(at) FILTER (WHERE at<=@now),MIN(at) FILTER (WHERE at>@now)
   FROM scan_times GROUP BY account_id
 ) SELECT account_id,MAX(last_ok_at) lastOkAt,MAX(lost_at) lostAt,MIN(next_at) nextAt
   FROM checkpoints GROUP BY account_id`).all({ids:JSON.stringify(ids),demo,now}) as
  {account_id:string;lastOkAt:number|null;lostAt:number|null;nextAt:number|null}[];
 for(const row of rows){
  const {lastOkAt,lostAt}=row;
  let state:ManageLogin['state']=lastOkAt===null?'unknown':'ok';
  if(lostAt!==null&&(lastOkAt===null||lostAt>=lastOkAt))state='lost';
  byAccount.set(row.account_id,{state,lastOkAt,lostAt,expiresAt:null});
  nextAt=Math.min(nextAt,row.nextAt??Infinity);
 }
 return {byAccount,nextAt};
}

// Stage events only name a video. Use the latest job time at the event, when
// it points to one account. With no job, use the video's recorded account.
export const manageLogin=(db:LedgerDatabase,demo:number,ids:string[],now:number)=>
 companyRead(db,'manage-login:'+JSON.stringify([demo,ids]),now,()=>calculateLogin(db,demo,ids,now),undefined,value=>value.nextAt,inputs);
