import type {LedgerDatabase} from '../../db.js';
import {DAY} from '../../auth/auth.js';
import type {PublishStanding} from '../../../shared/core/dashboard.js';

type Person={id:string;name:string;group_id:string|null;group_name:string|null};
export const publishPair=(videoId:string,accountId:string)=>JSON.stringify([videoId,accountId]);
type SeatRow={video_id:string;repeat_id?:string|null;account_id:string;result:string;scheduled_at:number|null;published_at:number|null};
export const plannedSeat=1, publishedSeat=2;
export function publishSeat(item:SeatRow,start:number,now:number){
  const end=start+DAY,at=item.published_at;
  if(item.result==='published'&&at!==null&&at>=start&&at<end&&at<=now)return plannedSeat|publishedSeat;
  const scheduled=item.scheduled_at;
  return (item.result==='scheduled'||item.result==='pending')&&scheduled!==null&&scheduled>=start&&scheduled<end?plannedSeat:0;
}
export function publishSeats(items:Iterable<SeatRow>,start:number,now:number){
  const planned=new Set<string>(),published=new Set<string>();
  for(const item of items){
    const key=publishPair(item.repeat_id||item.video_id,item.account_id);
    const seat=publishSeat(item,start,now);
    if(seat&plannedSeat)planned.add(key);
    if(seat&publishedSeat)published.add(key);
  }
  return {planned:planned.size,published:published.size};
}
export function publishedSeatsByAccount(db:LedgerDatabase,accounts:string[],start:number,now:number){
  const rows=db.prepare(`SELECT p.video_id,i.repeat_id,p.account_id,p.result,NULL scheduled_at,p.published_at
    FROM publications p INDEXED BY publications_published_boundary
    JOIN videos v ON v.id=p.video_id
    LEFT JOIN publish_items i ON i.publication_id=p.client_publication_id
    WHERE p.result='published' AND p.published_at>=? AND p.published_at<=?
      AND p.account_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL`)
    .all(start,now,JSON.stringify(accounts)) as SeatRow[];
  const byAccount=new Map<string,SeatRow[]>();
  for(const row of rows){
    if(!byAccount.has(row.account_id))byAccount.set(row.account_id,[]);
    byAccount.get(row.account_id)!.push(row);
  }
  return byAccount;
}

export function workspacePublishDay(db:LedgerDatabase,owner:string,start:number,now:number,nextAt:number|null) {
  const previousAt=db.prepare(`SELECT MAX(p.published_at) FROM videos v INDEXED BY videos_scope
    CROSS JOIN publications p INDEXED BY publications_video_result_time ON p.video_id=v.id
    WHERE v.user_id=? AND p.result='published' AND p.published_at<=?`).pluck().get(owner,now) as number|null;
  return {...publishSeats(publishFacts(db,[owner],start,now),start,now),previousAt,nextAt};
}

const standaloneFailures=`
  UNION ALL
  SELECT v.user_id owner,p.video_id,NULL repeat_id,p.account_id,p.result,p.scheduled_at,NULL published_at
  FROM publications p JOIN videos v ON v.id=p.video_id
  WHERE p.result='failed' AND p.scheduled_at>=? AND p.scheduled_at<?
    AND v.user_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM publish_items i WHERE i.publication_id=p.client_publication_id)
`;

export function publishFacts(db:LedgerDatabase,ownerIds:string[],start:number,now:number,end=start+DAY,includeFailures=false) {
  const owners=JSON.stringify(ownerIds);
  return db.prepare(`
    SELECT v.user_id owner,p.video_id,p.repeat_id,p.account_id,p.result,p.scheduled_at,NULL published_at
    FROM publish_items p INDEXED BY publish_items_scheduled_boundary
    JOIN videos v ON v.id=p.video_id
    WHERE p.result IN ('pending','scheduled'${includeFailures?",'failed'":""}) AND p.scheduled_at>=? AND p.scheduled_at<?
      AND v.user_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL
    UNION ALL
    SELECT v.user_id owner,p.video_id,i.repeat_id,p.account_id,p.result,NULL scheduled_at,p.published_at
    FROM publications p INDEXED BY publications_published_boundary JOIN videos v ON v.id=p.video_id
    LEFT JOIN publish_items i ON i.publication_id=p.client_publication_id
    WHERE p.result='published' AND p.published_at>=? AND p.published_at<=?
      AND v.user_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL
    ${includeFailures?standaloneFailures:''}
  `).all(start,end,owners,start,now,owners,...(includeFailures?[start,end,owners]:[])) as (SeatRow&{owner:string})[];
}

export function dashboardPublishDay(db:LedgerDatabase,users:Person[],byGroup:boolean,start:number,now:number) {
  const facts=publishFacts(db,users.map(u=>u.id),start,now);
  const byOwner=new Map<string,SeatRow[]>();
  for(const fact of facts){
    if(!byOwner.has(fact.owner))byOwner.set(fact.owner,[]);
    byOwner.get(fact.owner)!.push(fact);
  }
  const rows=new Map<string,PublishStanding>();
  const people:PublishStanding[]=[];
  for(const user of users){
    const count=publishSeats(byOwner.get(user.id)??[],start,now);
    people.push({id:user.id,name:user.name,...count});
    const id=byGroup?user.group_id:user.id;
    if(!id)continue;
    const current=rows.get(id)||{id,name:(byGroup?user.group_name:user.name)||'',planned:0,published:0};
    current.planned+=count.planned;current.published+=count.published;
    rows.set(id,current);
  }
  const list=[...rows.values()];
  return {rows:list,...(byGroup?{people}:{}),planned:people.reduce((sum,row)=>sum+row.planned,0),published:people.reduce((sum,row)=>sum+row.published,0)};
}
