import type {LedgerDatabase} from '../../db.js';

export const workspaceDeliveryEventsSql=`SELECT json_extract(payload_json,'$.video_id') videoId,type,
  occurred_at occurredAt,client_event_id eventId,
  json_extract(payload_json,'$.data.draft') draft,json_extract(payload_json,'$.data.line') line
  FROM video_events INDEXED BY events_workspace_delivery WHERE user_id=? AND type IN ('ready','imported')`;

export function isVideoDelivery(ready:{draft?:unknown;line?:unknown}|undefined,imported:boolean){
  return !!ready&&!ready.draft&&!ready.line&&!imported;
}

export function workspaceDeliveries(db:LedgerDatabase,userId:string){
  const events=db.prepare(workspaceDeliveryEventsSql).all(userId) as {
    videoId:string|null;type:string;occurredAt:number;eventId:string;draft:unknown;line:unknown;
  }[];
  const ready=new Map<string,typeof events[number]>(),imported=new Set<string>();
  for(const event of events){
    if(!event.videoId)continue;
    if(event.type==='imported'){imported.add(event.videoId);continue;}
    const previous=ready.get(event.videoId);
    if(!previous||event.occurredAt>previous.occurredAt||
      event.occurredAt===previous.occurredAt&&event.eventId>previous.eventId)ready.set(event.videoId,event);
  }
  return new Map([...ready].map(([id,event])=>[id,isVideoDelivery(event,imported.has(id))?'video':'draft'] as const));
}
