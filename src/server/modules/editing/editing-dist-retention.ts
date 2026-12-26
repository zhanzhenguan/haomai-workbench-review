import {DAY} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {pruneEditingBudgets} from './editing-dist-budget.js';
import {humanEditingQuestion} from './editing-dist-alerts.js';

export const editingEventRetention=30*DAY;
export const chinaDay=(at:number)=>new Date(at+8*60*60_000).toISOString().slice(0,10);
export const firstDay=(now:number)=>chinaDay(now-6*DAY);

export function pruneQueueDaily(db:LedgerDatabase,now:number){
  db.prepare('DELETE FROM editing_dist_queue_daily WHERE day<?').run(firstDay(now));
}

export function pruneEditingEvents(db:LedgerDatabase,now:number){
  return db.transaction(()=>{
    pruneQueueDaily(db,now);
    pruneEditingBudgets(db,now);
    db.prepare(`DELETE FROM editing_dist_windows WHERE seen_at<? AND coalesce(heartbeat_received_at,heartbeat_watch_from,0)<?`)
      .run(now-editingEventRetention,now-editingEventRetention);
    db.prepare('DELETE FROM editing_dist_machines WHERE received_at<?').run(now-editingEventRetention);
    db.prepare('DELETE FROM editing_dist_issues WHERE last_at<?').run(now-90*DAY);
    const cutoff=now-editingEventRetention;
    return db.prepare(`DELETE FROM editing_dist_event_ids AS ids WHERE received_at<? AND NOT EXISTS (
      SELECT 1 FROM editing_dist_events e LEFT JOIN editing_dist_help_closures c USING(demo,group_id,event_id)
      WHERE e.demo=ids.demo AND e.group_id=ids.group_id AND e.event_id=ids.event_id AND ${humanEditingQuestion}
        AND (c.closed_at IS NULL OR c.closed_at>=?))`).run(cutoff,cutoff).changes;
  }).immediate();
}
