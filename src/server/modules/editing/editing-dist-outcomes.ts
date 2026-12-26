import {DAY} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';

const fallbackFlag="json_type(e.json,'$.extra.mp4Fallback')";

// A successful publish stage ends after delivery. review_ok happens before that.
// A draft receipt or an older summary cannot override a known MP4 fallback.
function taskOutcomes(byTask:boolean){
  return `WITH evidence AS (
    SELECT nullif(e.task_id,'') task_id, CASE WHEN nullif(e.task_id,'') IS NULL THEN e.event_id END event_id,
      e.at, CASE
        WHEN e.event='mp4_fallback' THEN 'fallback'
        WHEN e.event='done' AND ${fallbackFlag}='true' THEN 'fallback_summary'
        WHEN e.event='stage_fail' AND e.error_code IS NOT 'SERVER_FALLBACK' THEN 'failed'
        WHEN (e.event='done' OR (e.event='stage_end' AND nullif(e.task_id,'') IS NOT NULL))
          AND json_extract(e.json,'$.extra.success') IS NOT 0 AND ${fallbackFlag} IS NOT 'true' THEN
          CASE WHEN e.event='done' AND ${fallbackFlag}='false' THEN 'done' ELSE 'unflagged_done' END
      END result
    FROM editing_dist_events e
    WHERE e.group_id=@groupId AND e.at BETWEEN @from AND @now ${byTask?'AND e.task_id=@taskId':''}
      AND (e.event IN ('done','stage_fail','mp4_fallback') OR (e.event='stage_end' AND e.stage='publish'))
      ${byTask?"AND e.event<>'stage_fail'":''}
    UNION ALL
    SELECT c.task_id,NULL,c.completed_at,CASE WHEN c.kind='video' THEN 'done' ELSE 'unflagged_done' END
    FROM editing_queue_completions c JOIN users u ON u.id=c.user_id JOIN videos v ON v.id=c.video_id AND v.demo=u.demo
    WHERE u.group_id=@groupId AND c.completed_at BETWEEN @from AND @now ${byTask?'AND c.task_id=@taskId':''}
  ), rollup AS (
    SELECT task_id,
      min(CASE WHEN result='done' THEN at END) done_at,
      min(CASE WHEN result='unflagged_done' THEN at END) unflagged_at,
      min(CASE WHEN result='failed' THEN at END) failed_at,
      coalesce(min(CASE WHEN result='fallback' THEN at END),min(CASE WHEN result='fallback_summary' THEN at END)) fallback_at
    FROM evidence GROUP BY task_id,event_id
  ), outcomes AS (
    SELECT task_id,
      CASE WHEN fallback_at IS NOT NULL THEN done_at
        ELSE coalesce(min(done_at,unflagged_at),done_at,unflagged_at) END done_at,
      coalesce(min(failed_at,fallback_at),failed_at,fallback_at) failed_at
    FROM rollup
  )`;
}

export function editingOutcomeDays(db:LedgerDatabase,groupId:string,start:number,now:number,from:number){
  return db.prepare<{}, {day:number;done:number;failed:number;done24h:number}>(`${taskOutcomes(false)}
    SELECT CAST((coalesce(done_at,failed_at)-@start)/@day AS INTEGER) day,
      sum(done_at IS NOT NULL) done, sum(done_at IS NULL) failed,
      sum(done_at IS NOT NULL AND done_at>=@rollingStart) done24h
    FROM outcomes WHERE coalesce(done_at,failed_at)>=@start GROUP BY day`)
    .all({groupId,start,now,from,day:DAY,rollingStart:now-DAY});
}

export function editingTaskCompletion(db:LedgerDatabase,now:number){
  const lookup=db.prepare<{}, {done_at:number|null}>(`${taskOutcomes(true)} SELECT done_at FROM outcomes`);
  const results=new Map<string,number|null>();
  return (groupId:string,taskId:string|null)=>{
    if(!taskId)return null;
    const key=JSON.stringify([groupId,taskId]);
    if(!results.has(key))results.set(key,lookup.get({groupId,taskId,from:0,now})?.done_at??null);
    return results.get(key)??null;
  };
}

export function reconcileEditingTaskIssues(db:LedgerDatabase,groupId:string,now:number){
  const issues=db.prepare<[string],{id:string;count:number;error_code:string}>(`SELECT id,count,error_code FROM editing_dist_issues
    WHERE group_id=? AND closed_at IS NULL AND error_code<>'MP4_FALLBACK'`).all(groupId);
  if(!issues.length)return;
  type Reports={task_id:string|null;count:number};
  const failures=db.prepare<[string],Reports>(`SELECT task_id,count(*) count FROM editing_dist_events
    WHERE issue_id=? AND event='stage_fail' GROUP BY task_id`);
  const stall=db.prepare<[string],Reports>('SELECT task_id,1 count FROM editing_dist_issue_samples WHERE issue_id=?');
  const close=db.prepare(`UPDATE editing_dist_issues SET closed_at=max(last_at,?),closed_by='auto'
    WHERE id=? AND closed_at IS NULL`);
  const completedAt=editingTaskCompletion(db,now);
  for(const issue of issues){
    const reports=(issue.error_code==='STUCK'?stall:failures).all(issue.id);
    // Failure issues can include multiple tasks. The sample list only keeps five entries.
    if(reports.reduce((total,report)=>total+report.count,0)!==issue.count)continue;
    let lastCompletion:number|null=null;
    for(const {task_id} of reports){
      const at=completedAt(groupId,task_id);
      if(at===null){lastCompletion=null;break;}
      lastCompletion=Math.max(lastCompletion??at,at);
    }
    if(lastCompletion!==null)close.run(lastCompletion,issue.id);
  }
}
