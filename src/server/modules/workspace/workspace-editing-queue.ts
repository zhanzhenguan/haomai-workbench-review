import type {LedgerDatabase} from '../../db.js';
import type {EditingQueueState} from '../../../shared/editing/editing-queue.js';
import {backlogContext} from '../review/review-backlog.js';

export function workspaceEditingQueue(db: LedgerDatabase, userId: string, at: number) {
  const videos=db.prepare("SELECT id,user_id,status,submitted_at,updated_at FROM videos WHERE user_id=? AND status='making' AND merged_into_video_id IS NULL").all(userId) as any[];
  const backlog=backlogContext(db,at,[],videos.map(v=>v.id));
  const states=new Map<string,{state:EditingQueueState;reason:string;requestedAt?:number;localSubmittedAt?:number}>();
  for(const video of videos){
    const result=backlog.classify(video);
    if(result.state==='queued'||result.state==='running'||result.state==='awaiting_import'||result.state==='returned'||result.state==='awaiting_receipt'||result.state==='stuck')states.set(video.id,{...result,state:result.state});
  }
  return states;
}
