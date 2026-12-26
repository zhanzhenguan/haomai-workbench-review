import {permissionFlags} from '../../auth/permission-flags.js';
import type {LedgerDatabase} from '../../db.js';
import {mergedAccountIds,resolveAccountId} from '../../auth/account-identity.js';
import {legacyFailureClass,noSendEvidenceSql} from '../../utils/publish-failure-evidence.js';

export type CaptureWork={externalId:string;description:string;publishedAt:number;publicationId?:string};
export type CaptureItem={id:string;job_id:string;publication_id:string;video_id:string;account_id:string;user_id:string;demo:number;result:string;description:string;scheduled_at:number|null;external_id:string|null;published_at:number|null;sent_at:number|null;[key:string]:any};
// Comparing the full description avoids the old twelve-character-prefix collision.
export const captureDescription=(value:string)=>value.replace(/\r\n?/gu,'\n').trim();

export function preparedOnDevice(db:LedgerDatabase){
  const find=db.prepare(`SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_prepared'
    AND actor_id=? AND demo=? AND created_at<=? AND json_extract(changes_json,'$.itemId')=?
    AND json_extract(changes_json,'$.jobId')=? AND json_extract(changes_json,'$.deviceId')=?`);
  return (item:Pick<CaptureItem,'id'|'job_id'|'publication_id'|'user_id'|'demo'>,deviceId:string,at:number)=>
    !!find.get(item.publication_id,item.user_id,item.demo,at,item.id,item.job_id,deviceId);
}

export function captureCandidates(db:LedgerDatabase,accountId:string,demo:number,works:CaptureWork[],observedAt=Date.now(),relatedIds:string[]=[]):{item:CaptureItem;work:CaptureWork}[]{
  // Offline merge planning includes registrations not yet in account_merges.
  const canonical=resolveAccountId(db,accountId),ids=[...new Set([canonical,...mergedAccountIds(db,canonical),...relatedIds])],marks=ids.map(()=>'?').join(',');
  const descriptions=new Set(works.map(w=>captureDescription(w.description)).filter(Boolean));
  if(!descriptions.size)return [];
  const publications=db.prepare(`SELECT p.id,p.description,p.external_id,p.publication_id
    FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id ${permissionFlags.isolateDemo?'AND j.demo=p.demo JOIN videos v ON v.id=p.video_id AND v.demo=p.demo AND v.user_id=j.user_id':''}
    WHERE p.account_id IN (${marks}) AND p.demo=?`).all(...ids,demo) as Pick<CaptureItem,'id'|'description'|'external_id'|'publication_id'>[];
  const candidates=publications.filter(p=>descriptions.has(captureDescription(p.description)));
  if(!candidates.length)return [];
  // Only inspect immutable send events for publications a batch can match.
  // Other publications still participate in the external-ID ownership check.
  const rows=db.prepare(`SELECT p.*,j.user_id,
    COALESCE((SELECT MIN(e.occurred_at) FROM video_events e WHERE p.repeat_id IS NULL AND e.video_id=p.video_id AND e.type='publishing' AND e.occurred_at>=j.created_at),
      (SELECT MIN(e.occurred_at) FROM video_events e WHERE e.type='publication_result' AND CAST(json_extract(e.payload_json,'$.data.publicationId') AS TEXT)=p.publication_id),
      (SELECT MIN(a.created_at) FROM audit_logs a WHERE a.action='publish_prepared' AND a.target_id=p.publication_id),
      CASE WHEN p.scheduled_at IS NOT NULL THEN j.created_at ELSE NULL END) sent_at
    FROM json_each(?) candidate CROSS JOIN publish_items p ON p.id=candidate.value
    JOIN publish_jobs j ON j.id=p.job_id`).all(JSON.stringify(candidates.map(p=>p.id))) as CaptureItem[];
  // Include previously read works as well as this batch. Otherwise two matching
  // works split across batches could each appear unique and steal the same row.
  const historical=db.prepare(`SELECT s.external_id externalId,s.description,s.published_at publishedAt
    FROM account_stat_heads h CROSS JOIN account_stats s ON s.id=h.stat_id
    WHERE h.account_id IN (${marks}) AND s.demo=? ORDER BY h.account_id,h.external_id`).all(...ids,demo) as CaptureWork[];
  const byId=new Map(historical.map(w=>[w.externalId,w]));for(const w of works)byId.set(w.externalId,w);
  const byDescription=new Map<string,CaptureItem[]>(),owners=new Map<string,Set<string>>();
  for(const p of rows){
    const description=captureDescription(p.description),items=byDescription.get(description)||[];items.push(p);byDescription.set(description,items);
  }
  for(const p of publications){
    if(p.external_id!==null){const owned=owners.get(p.external_id)||new Set<string>();owned.add(p.publication_id);owners.set(p.external_id,owned);}
  }
  const allWorks=[...byId.values()].flatMap(work=>{
    const items=byDescription.get(captureDescription(work.description));
    return items?[{work,items}]:[];
  });
  // Fetch conflicts for this whole batch/history once, retaining evidence from
  // every capture within this environment, just like the former per-pair EXISTS query.
  const conflicts=new Map<string,Set<string>>();
  for(const s of db.prepare(`SELECT DISTINCT external_id,video_id FROM account_stats
    WHERE account_id IN (${marks}) ${permissionFlags.isolateDemo?"AND demo=? ":""}AND external_id IN (SELECT value FROM json_each(?)) AND video_id IS NOT NULL`).all(...ids,...(permissionFlags.isolateDemo?[demo]:[]),JSON.stringify(allWorks.map(({work})=>work.externalId))) as {external_id:string;video_id:string}[]){
    const videos=conflicts.get(s.external_id)||new Set<string>();videos.add(s.video_id);conflicts.set(s.external_id,videos);
  }
  const fits=(p:CaptureItem,w:CaptureWork)=>{
    if(!w.externalId||!Number.isFinite(w.publishedAt)||w.publishedAt<=0)return false;
    // A platform identifier belongs to exactly one local publication in a scope.
    if([...owners.get(w.externalId)||[]].some(id=>id!==p.publication_id))return false;
    if([...conflicts.get(w.externalId)||[]].some(id=>id!==p.video_id))return false;
    const inWindow=(at:number|null)=>at!==null&&w.publishedAt>=at-60000&&w.publishedAt<=at+300000;
    // Released scheduled works may retain their original upload clock. Both
    // clocks still use the same narrow window; scheduled-only rows never enter stats.
    if(p.scheduled_at!==null)return observedAt>=p.scheduled_at&&(inWindow(p.scheduled_at)||inWindow(p.sent_at));
    return inWindow(p.published_at??p.sent_at);
  };
  const links=new Map<string,CaptureItem>(),claims=new Map<string,number>();
  for(const {work,items} of allWorks){
    const matching=items.filter(item=>fits(item,work));
    if(matching.length===1)links.set(work.externalId,matching[0]);
    for(const item of matching)claims.set(item.id,(claims.get(item.id)||0)+1);
  }
  return works.flatMap(work=>{
    const item=links.get(work.externalId);
    return item&&claims.get(item.id)===1?[{item,work}]:[];
  });
}

export function platformIdentityAvailable(db:LedgerDatabase,accountId:string,publicationId:string,externalId:string){
  const canonical=resolveAccountId(db,accountId),ids=[...new Set([canonical,...mergedAccountIds(db,canonical)])],marks=ids.map(()=>'?').join(',');
  return !db.prepare(`SELECT 1 FROM publish_items WHERE account_id IN (${marks}) AND external_id=? AND publication_id<>?
    UNION ALL SELECT 1 FROM publications WHERE account_id IN (${marks}) AND external_id=? AND client_publication_id<>? LIMIT 1`).get(...ids,externalId,publicationId,...ids,externalId,publicationId);
}

export function failedNeedsReview(db:LedgerDatabase,publicationId:string,notStarted?:boolean,message='',at=Date.now()){
  const p=db.prepare('SELECT p.*,j.created_at job_created_at FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=?').get(publicationId) as any;
  if(!p)return !notStarted;
  if(p.result==='published'||p.result==='scheduled'||p.result==='uncertain'||p.external_id)return true;
  if(db.prepare("SELECT 1 FROM publications WHERE client_publication_id=? AND (result='published' OR external_id IS NOT NULL)").get(publicationId))return true;
  if(db.prepare("SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?").get(publicationId))return false;
  if(!(notStarted===true||legacyFailureClass(message)))return true;
  // The older bridge reports the video ID on generic stages. A repeat's own
  // prepare audit bounds which stages could have come from this publication.
  const stage=`p.repeat_id IS NULL OR EXISTS(SELECT 1 FROM audit_logs a WHERE a.action='publish_prepared'
    AND a.target_id=p.publication_id AND e.received_at>=a.created_at)`;
  return !db.prepare(`SELECT 1 FROM publish_items p WHERE p.publication_id=? AND ${noSendEvidenceSql('p','?',stage)}`).get(publicationId,at);
}
