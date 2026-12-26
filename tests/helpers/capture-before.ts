// Byte oracle from 440488f; intentionally keep the pre-optimization algorithm.
import type {LedgerDatabase} from '../../src/server/db.js';
import {mergedAccountIds,resolveAccountId} from '../../src/server/auth/account-identity.js';


export type CaptureWork={externalId:string;description:string;publishedAt:number;publicationId?:string};
export type CaptureItem={id:string;publication_id:string;video_id:string;account_id:string;user_id:string;demo:number;result:string;description:string;scheduled_at:number|null;external_id:string|null;published_at:number|null;sent_at:number|null;[key:string]:any};
// Comparing the full description avoids the old twelve-character-prefix collision.
export const captureDescription=(value:string)=>value.replace(/\r\n?/gu,'\n').trim();

export function referenceCaptureCandidates(db:LedgerDatabase,accountId:string,demo:number,works:CaptureWork[],observedAt=Date.now(),relatedIds:string[]=[]):{item:CaptureItem;work:CaptureWork}[]{
  // Offline merge planning includes registrations not yet in account_merges.
  const canonical=resolveAccountId(db,accountId),ids=[...new Set([canonical,...mergedAccountIds(db,canonical),...relatedIds])],marks=ids.map(()=>'?').join(',');
  const rows=db.prepare(`SELECT p.*,j.user_id,
    COALESCE((SELECT MIN(e.occurred_at) FROM video_events e WHERE e.video_id=p.video_id AND e.type='publishing' AND e.occurred_at>=j.created_at),
      (SELECT MIN(e.occurred_at) FROM video_events e WHERE e.type='publication_result' AND json_extract(e.payload_json,'$.data.publicationId')=p.publication_id),
      (SELECT MIN(a.created_at) FROM audit_logs a WHERE a.action='publish_prepared' AND a.target_id=p.publication_id),
      CASE WHEN p.scheduled_at IS NOT NULL THEN j.created_at ELSE NULL END) sent_at
    FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.account_id IN (${marks}) AND p.demo=?`).all(...ids,demo) as CaptureItem[];
  // Include previously read works as well as this batch. Otherwise two matching
  // works split across batches could each appear unique and steal the same row.
  const historical=db.prepare(`SELECT s.external_id externalId,s.description,s.published_at publishedAt FROM account_stats s
    WHERE s.account_id IN (${marks}) AND s.demo=? AND s.rowid=(SELECT s2.rowid FROM account_stats s2 WHERE s2.account_id=s.account_id AND s2.external_id=s.external_id ORDER BY captured_at DESC,rowid DESC LIMIT 1)`).all(...ids,demo) as CaptureWork[];
  const byId=new Map(historical.map(w=>[w.externalId,w]));for(const w of works)byId.set(w.externalId,w);
  const allWorks=[...byId.values()];
  const fits=(p:CaptureItem,w:CaptureWork)=>{
    if(!w.externalId||!Number.isFinite(w.publishedAt)||w.publishedAt<=0)return false;
    const description=captureDescription(w.description);if(!description||description!==captureDescription(p.description))return false;
    // A platform identifier belongs to exactly one local publication in a scope.
    if(rows.some(other=>other.publication_id!==p.publication_id&&other.external_id===w.externalId))return false;
    const other=db.prepare(`SELECT 1 FROM account_stats WHERE account_id IN (${marks}) AND external_id=? AND video_id IS NOT NULL AND video_id<>? LIMIT 1`).get(...ids,w.externalId,p.video_id);
    if(other)return false;
    const inWindow=(at:number|null)=>at!==null&&w.publishedAt>=at-60000&&w.publishedAt<=at+300000;
    // Released scheduled works may retain their original upload clock. Both
    // clocks still use the same narrow window; scheduled-only rows never enter stats.
    if(p.scheduled_at!==null)return observedAt>=p.scheduled_at&&(inWindow(p.scheduled_at)||inWindow(p.sent_at));
    return inWindow(p.published_at??p.sent_at);
  };
  const links=allWorks.map(work=>({work,items:rows.filter(item=>fits(item,work))}));
  return works.flatMap(work=>{
    const link=links.find(l=>l.work.externalId===work.externalId);if(link?.items.length!==1)return [];
    const item=link.items[0];if(links.filter(l=>l.items.some(p=>p.id===item.id)).length!==1)return [];
    return [{item,work}];
  });
}
