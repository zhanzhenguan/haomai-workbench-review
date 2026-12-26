import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApiError,DAY} from '../../auth/auth.js';
import {chargeEditingBudget} from './editing-dist-budget.js';
import {editingGroupAlerts,editingHelpIsBlock,humanEditingQuestion,type editingServerStatus,type OfflineTaskWindow} from './editing-dist-alerts.js';
import {editingHeartbeatTimeout,readControl,readGroupConfig,targetVersions,type EditingGroup,type TargetVersions} from './editing-dist-config.js';
import type {LedgerDatabase} from '../../db.js';
import {editingResourcePacks,editingSteps,stepForStage,type EditingHelpRequest} from '../../../shared/editing/editing-dist-ui.js';
import {editingMachines,editingPackStatus,recordEditingAppVersion} from './editing-dist-machines.js';
import {queueRootKey,queueSnapshotInput,readQueueSummary,saveQueueSnapshot,type QueueSnapshot} from './editing-dist-snapshots.js';
import {editingOutcomeDays,editingTaskCompletion,reconcileEditingTaskIssues} from './editing-dist-outcomes.js';
import {patrolInput,readHubPatrol,saveHubPatrol,type PatrolExtra} from './editing-dist-patrol.js';
import {readEditingAgentOverview} from './editing-agent.js';

import {editingEventRetention} from './editing-dist-retention.js';
export {editingEventRetention,pruneEditingEvents} from './editing-dist-retention.js';

const MINUTE=60_000;
const CHINA_OFFSET=8*60*MINUTE;
export const editingEventLimit=16*1024;
export const editingBatchLimit=500;
const short=z.string().max(200);
const stage=z.enum(['claim','prep','sheets','build','publish','window']);
const eventInput=z.object({
  schemaVersion:z.literal(1),eventId:z.uuid().transform(id=>id.toLowerCase()),at:z.iso.datetime({offset:true}),
  group:short.nullish(),groupId:short.nullish(),window:short.trim().min(1),worker:short.nullish(),
  event:z.enum(['claim','stage_start','stage_end','stage_fail','mp4_fallback','review_ok','done','return','question','rotate','heartbeat','queue_snapshot','hub_patrol']),
  stage:stage.nullish(),taskId:short.nullish(),
  appVersion:short.nullish(),resVersions:z.object({v5:short.nullish(),render:short.nullish(),ocr:short.nullish(),asr:short.nullish()}).nullish(),
  quotaPercent:z.number().min(0).max(100).nullish(),errorCode:short.nullish(),errorText:z.string().nullish(),
  extra:z.object({busy:z.boolean().nullish(),paused:z.boolean().nullish(),success:z.boolean().nullish(),
    recoveredErrorCode:short.nullish(),step:z.number().int().min(1).max(7).nullish(),stepName:short.nullish()}).passthrough().nullish(),
}).passthrough();

type EditingEvent=z.infer<typeof eventInput>;
type AcceptedEvent={input:EditingEvent; json:string; at:number};
type WindowRow={
  window_key:string; name:string; worker:string|null; seen_at:number; heartbeat_at:number|null;
  heartbeat_received_at:number|null; heartbeat_watch_from:number|null; heartbeat_event_id:string|null;
  busy:number; busy_since:number|null; paused:number; task_id:string|null; stage:string|null;
  activity_at:number|null; progress_at:number|null; state_at:number; versions_json:string;
  title:string|null;step:number|null;step_name:string|null;step_at:number|null;
};
type IssueRow={
  id:string; error_code:string; stage:string; first_line:string; first_at:number; last_at:number;
  count:number; closed_at:number|null; closed_by:string|null;
  step_name:string|null;closed_window:string|null;closed_title:string|null;
};
export const isoAt=(at:number|null)=>at===null?null:new Date(at).toISOString();
const eventStep=(e:EditingEvent)=>e.extra?.step??stepForStage(e.stage);
const eventStepName=(e:EditingEvent)=>e.extra?.stepName??editingSteps[(eventStep(e)??0)-1]??null;
const eventTitle=(e:EditingEvent)=>typeof e.title==='string'?e.title.slice(0,500):null;
const publishEnded=(e:EditingEvent)=>e.event==='stage_end'&&e.stage==='publish'&&!!e.taskId&&e.extra?.success!==false;

export function normalizeErrorLine(line:string){
  return line.toLowerCase()
    .replace(/\u001b\[[0-9;]*m/g,'')
    .replace(/(["'`])(?:[a-z]:[\\/]|\\\\|\/|https?:\/\/)[^\r\n]*?\1/gu,' ')
    .replace(/(?:[a-z]:[\\/]|\\\\)[^"'|<>\r\n]*?\.[a-z0-9]{1,8}(?=$|[\s,;:，。；：)\]])/g,' ')
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\|\/|\.\.?[\\/])[^\s"'<>|，。；：、！？)\]}]+/gu,' ')
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g,' ')
    .replace(/(\b(?:id|taskid|traceid|number)\b|编号|序号)\s*[:=#]?\s*[a-z0-9_-]*\d[a-z0-9_.-]*/gu,'$1 ')
    .replace(/\b(?:[a-z]+[-_])?\d[\da-z]*(?:[-_.]\d[\da-z]*)*\b|\d+/g,' ')
    .replace(/\s+/g,' ').trim();
}

function saveFailure(db:LedgerDatabase,group:EditingGroup,{input,at}:AcceptedEvent){
  const firstLine=(input.errorText??'').split(/\r?\n|\r/,1)[0].slice(0,200);
  const fingerprint=createHash('sha256').update(normalizeErrorLine(firstLine)).digest('hex');
  const errorCode=input.errorCode||'UNKNOWN', step=input.stage??'window';
  const issue=db.prepare(`SELECT id FROM editing_dist_issues
    WHERE group_id=? AND error_code=? AND stage=? AND fingerprint=? AND (closed_at IS NULL OR closed_at>?)
    ORDER BY closed_at IS NULL, closed_at LIMIT 1`).get(group.id,errorCode,step,fingerprint,at) as {id:string}|undefined;
  const id=issue?.id??randomUUID();
  if(issue){
    db.prepare(`UPDATE editing_dist_issues SET first_at=min(first_at,?),last_at=max(last_at,?),
      first_line=CASE WHEN ?>=last_at THEN ? ELSE first_line END,count=count+1 WHERE id=?`)
      .run(at,at,at,firstLine,id);
  }else{
    // A later recovery may already be in the DB when a delayed outbox is replayed.
    const recovery=(errorCode==='MP4_FALLBACK'
      ?db.prepare("SELECT at FROM editing_dist_events WHERE group_id=? AND event='review_ok' AND at>? ORDER BY at LIMIT 1").get(group.id,at)
      :step==='publish'&&input.taskId?undefined
      :db.prepare(`SELECT at FROM editing_dist_events WHERE group_id=? AND stage=? AND event='stage_end' AND at>?
      AND (error_code=? OR (error_code IS NULL AND task_id=?)) AND json_extract(json,'$.extra.success') IS NOT 0
      ORDER BY at LIMIT 1`).get(group.id,step,at,errorCode,input.taskId??null)) as {at:number}|undefined;
    db.prepare(`INSERT INTO editing_dist_issues(id,group_id,error_code,stage,fingerprint,first_line,first_at,last_at,count,closed_at,closed_by,step_name)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,group.id,errorCode,step,fingerprint,firstLine,at,at,1,recovery?.at??null,recovery?'auto':null,eventStepName(input));
  }
  db.prepare('INSERT INTO editing_dist_issue_samples(issue_id,event_id,at,task_id,window,title) VALUES(?,?,?,?,?,?)')
    .run(id,input.eventId,at,input.taskId??null,input.window,eventTitle(input));
  db.prepare(`DELETE FROM editing_dist_issue_samples WHERE issue_id=? AND event_id IN
    (SELECT event_id FROM editing_dist_issue_samples WHERE issue_id=? ORDER BY at DESC,event_id DESC LIMIT -1 OFFSET 5)`).run(id,id);
  return id;
}

function recordMp4Fallback(db:LedgerDatabase,group:EditingGroup,entry:AcceptedEvent){
  const {input}=entry;
  // The render event and the final summary describe one failed delivery, in either arrival order.
  if(input.taskId){
    const previous=db.prepare(`SELECT issue_id FROM editing_dist_events
      WHERE group_id=? AND task_id=? AND event IN ('mp4_fallback','done') AND issue_id IS NOT NULL LIMIT 1`)
      .get(group.id,input.taskId) as {issue_id:string}|undefined;
    if(previous)return previous.issue_id;
  }
  const reason=input.errorText||(typeof input.extra?.reason==='string'?input.extra.reason:'');
  const details=[input.errorCode,reason].filter(Boolean).join(' · ');
  return saveFailure(db,group,{...entry,input:{...input,errorCode:'MP4_FALLBACK',stage:'build',
    errorText:'成片出错，已改交剪映草稿'+(details?' · '+details:''),extra:{...input.extra,step:6,stepName:editingSteps[5]}}});
}

function recoverIssues(db:LedgerDatabase,group:EditingGroup,{input,at}:AcceptedEvent,reportedCode:string|null){
  if(input.extra?.success===false||!input.stage)return;
  let code=reportedCode;
  if(!code){
    const failures=(task:boolean)=>db.prepare(`SELECT DISTINCT i.error_code FROM editing_dist_events e
      JOIN editing_dist_issues i ON i.id=e.issue_id WHERE e.group_id=? AND e.stage=? AND e.event='stage_fail'
      AND e.at<=? AND e.${task?'task_id':'window'}=? AND i.closed_at IS NULL LIMIT 2`)
      .all(group.id,input.stage,at,task?input.taskId:input.window) as {error_code:string}[];
    const sameTask=input.taskId?failures(true):[];
    const sameWindow=sameTask.length?[]:failures(false);
    const candidates=sameTask.length?sameTask:sameWindow.length?sameWindow:db.prepare(`SELECT DISTINCT error_code
      FROM editing_dist_issues WHERE group_id=? AND stage=? AND closed_at IS NULL AND last_at<=? AND error_code NOT IN ('STUCK','MP4_FALLBACK') LIMIT 2`)
      .all(group.id,input.stage,at) as {error_code:string}[];
    if(candidates.length===1)code=candidates[0].error_code;
  }
  if(code&&code!=='STUCK')db.prepare(`UPDATE editing_dist_issues SET closed_at=?,closed_by='auto',closed_window=?,closed_title=?
    WHERE group_id=? AND error_code=? AND stage=? AND closed_at IS NULL AND last_at<=?`)
    .run(at,input.window,eventTitle(input),group.id,code,input.stage,at);
}

function windowStatus(db:LedgerDatabase,id:string){
  return db.prepare('SELECT * FROM editing_dist_windows WHERE group_id=? ORDER BY window_key').all(id) as WindowRow[];
}

function updateWindow(db:LedgerDatabase,group:EditingGroup,{input,at}:AcceptedEvent,key:string,receivedAt:number){
  const old=db.prepare('SELECT * FROM editing_dist_windows WHERE group_id=? AND window_key=?').get(group.id,key) as WindowRow|undefined;
  const heart=input.event==='heartbeat';
  const terminal=input.event==='done'||input.event==='return'||publishEnded(input);
  const otherTask=terminal&&old?.busy&&old.task_id&&input.taskId&&input.taskId!==old.task_id;
  const nextState=!old||(at>=old.state_at&&!otherTask);
  const busy=nextState?(heart?input.extra?.busy??(input.taskId?true:!!old?.busy):!terminal&&(input.taskId?true:!!old?.busy)):!!old?.busy;
  const newTask=nextState&&!!input.taskId&&input.taskId!==old?.task_id;
  // A reporting gap breaks the observed busy interval, even if the task ID stays the same.
  const reconnected=nextState&&old&&at-old.state_at>editingHeartbeatTimeout;
  const busySince=busy?(newTask||reconnected?at:old?.busy_since??at):null;
  const paused=nextState?(input.extra?.paused??!!old?.paused):!!old?.paused;
  const stepAdvanced=nextState&&input.extra?.step!=null&&old?.step!==input.extra.step;
  const activity=otherTask||heart&&!stepAdvanced?(old?.activity_at??null):Math.max(old?.activity_at??at,at);
  const heartbeat=heart?Math.max(old?.heartbeat_at??at,at):old?.heartbeat_at??null;
  const progress=['claim','stage_start','stage_end','stage_fail','done','return'].includes(input.event)
    ?Math.max(old?.progress_at??at,at):old?.progress_at??null;
  const heartbeatReceived=heart?Math.max(old?.heartbeat_received_at??receivedAt,receivedAt):old?.heartbeat_received_at??null;
  // A window can claim work and crash before its first heartbeat.
  const watchFrom=busy&&heartbeatReceived===null?(newTask?receivedAt:old?.heartbeat_watch_from??receivedAt):null;
  const versions=JSON.parse(old?.versions_json??'{}') as TargetVersions;
  if(nextState){
    if(input.appVersion)versions.app=input.appVersion;
    for(const name of editingResourcePacks){
      const version=input.resVersions?.[name];
      if(version)versions[name]=version;
    }
  }
  const taskId=busy?(nextState?(input.taskId??old?.task_id??null):old!.task_id):null;
  const step=busy?(nextState&&input.stage&&input.stage!=='window'?input.stage:old?.stage??null):null;
  const reported=eventStep(input);
  const stepNumber=busy?(nextState?(input.extra?.step??(newTask||step!==old?.stage||old?.step==null?reported:old.step)??null):old?.step??null):null;
  const stepStarted=nextState&&input.event==='stage_start'&&input.extra?.step!=null;
  const stepAt=stepNumber===null?null:newTask||stepStarted||stepNumber!==old?.step?at:old?.step_at??at;
  const stepName=stepNumber===null?null:nextState&&input.extra?.stepName?input.extra.stepName:
    stepNumber===old?.step?old.step_name??editingSteps[stepNumber-1]:editingSteps[stepNumber-1];
  const title=busy?(nextState?(eventTitle(input)??(newTask?null:old?.title??null)):old?.title??null):null;
  db.prepare(`INSERT INTO editing_dist_windows(
    group_id,window_key,name,worker,seen_at,heartbeat_at,busy,busy_since,paused,task_id,stage,activity_at,state_at,versions_json,
    title,step,step_name,step_at,heartbeat_received_at,heartbeat_watch_from,heartbeat_event_id,progress_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(group_id,window_key) DO UPDATE SET name=excluded.name,worker=excluded.worker,seen_at=excluded.seen_at,
    heartbeat_at=excluded.heartbeat_at,busy=excluded.busy,busy_since=excluded.busy_since,paused=excluded.paused,
    task_id=excluded.task_id,stage=excluded.stage,activity_at=excluded.activity_at,state_at=excluded.state_at,versions_json=excluded.versions_json,
    title=excluded.title,step=excluded.step,step_name=excluded.step_name,step_at=excluded.step_at,
    heartbeat_received_at=excluded.heartbeat_received_at,heartbeat_watch_from=excluded.heartbeat_watch_from,heartbeat_event_id=excluded.heartbeat_event_id,
    progress_at=excluded.progress_at`)
    .run(group.id,key,nextState?input.window:old!.name,input.worker??old?.worker??null,Math.max(at,old?.seen_at??at),heartbeat,
      Number(busy),busySince,Number(paused),taskId,step,activity,nextState?at:old!.state_at,JSON.stringify(versions),title,stepNumber,stepName,stepAt,
      heartbeatReceived,watchFrom,heart?input.eventId:old?.heartbeat_event_id??null,progress);
}

const idleSince=(row:WindowRow)=>Math.max(row.busy_since??row.state_at,row.activity_at??0);
// state_at is the latest event time for this window's current task. Wall-clock silence
// after a delayed batch is not evidence that the window kept working on the same step.
const confirmsStall=(row:WindowRow,now:number)=>
  row.state_at>=now-editingHeartbeatTimeout&&row.state_at-idleSince(row)>30*MINUTE;
export function scanEditingStalls(db:LedgerDatabase,now:number){
  return db.transaction(()=>{
    const rows=db.prepare('SELECT * FROM editing_dist_windows WHERE busy=1 AND state_at>=?')
      .all(now-editingHeartbeatTimeout) as (WindowRow&{group_id:string})[];
    const previous=db.prepare(`SELECT s.started_at,i.closed_at FROM editing_dist_stalls s JOIN editing_dist_issues i ON i.id=s.issue_id
      WHERE s.group_id=? AND s.window_key=?`);
    const completedAt=editingTaskCompletion(db,now);
    let opened=0;
    for(const row of rows){
      if(!confirmsStall(row,now)||completedAt(row.group_id,row.task_id)!==null)continue;
      const start=idleSince(row),last=previous.get(row.group_id,row.window_key) as {started_at:number;closed_at:number|null}|undefined;
      if(last&&(last.started_at>=start||last.closed_at===null))continue;
      const id=randomUUID(),step=row.step??stepForStage(row.stage)??null;
      const stepName=row.step_name??editingSteps[(step??0)-1]??null;
      db.prepare(`INSERT INTO editing_dist_issues(id,group_id,error_code,stage,fingerprint,first_line,first_at,last_at,count,step_name)
        VALUES(?,?,'STUCK',?,?,'30 分钟没进展',?,?,1,?)`).run(id,row.group_id,row.stage??'window',row.window_key,row.state_at,row.state_at,stepName);
      db.prepare(`INSERT INTO editing_dist_issue_samples(issue_id,event_id,at,task_id,window,title) VALUES(?,?,?,?,?,?)`)
        .run(id,randomUUID(),row.state_at,row.task_id,row.name,row.title);
      db.prepare(`INSERT INTO editing_dist_stalls VALUES(?,?,?,?,?) ON CONFLICT(group_id,window_key)
        DO UPDATE SET started_at=excluded.started_at,issue_id=excluded.issue_id,step=excluded.step`).run(row.group_id,row.window_key,start,id,step);
      opened++;
    }
    return opened;
  }).immediate();
}

function recoverStall(db:LedgerDatabase,groupId:string,windowKey:string,{input,at}:AcceptedEvent){
  if(input.event!=='done'&&(input.event!=='stage_end'||input.extra?.success===false))return;
  const terminal=input.event==='done'||publishEnded(input);
  const step=eventStep(input);
  db.prepare(`UPDATE editing_dist_issues SET closed_at=max(first_at,?),closed_by='auto',closed_window=?,closed_title=?
    WHERE closed_at IS NULL AND id=(SELECT s.issue_id FROM editing_dist_stalls s
      JOIN editing_dist_issue_samples p ON p.issue_id=s.issue_id
      WHERE s.group_id=? AND s.window_key=? AND s.started_at<? AND (? OR s.step IS ?)
      AND (? IS NULL OR p.task_id IS ?))`)
    .run(at,input.window,eventTitle(input),groupId,windowKey,at,Number(terminal),step??null,input.taskId??null,input.taskId??null);
}

export function ingestEditingEvents(db:LedgerDatabase,group:EditingGroup,reporter:string,events:unknown[],now:number){
  return db.transaction(()=>{
    const accepted:string[]=[],duplicates:string[]=[],rejected:{eventId:string|null;reason:string}[]=[];
    const pending:(AcceptedEvent&{key:string|null})[]=[];
    const snapshots:{windowKey:string;eventId:string;snapshot:QueueSnapshot}[]=[];
    const patrols:{at:number;extra:PatrolExtra}[]=[];
    const retriedHeartbeats=new Set<string>();
    const find=db.prepare<[number,string,string],{reporter:string|null}>(
      'SELECT reporter FROM editing_dist_event_ids WHERE demo=? AND group_id=? AND event_id=?');
    const reserve=db.prepare('INSERT INTO editing_dist_event_ids(demo,group_id,event_id,received_at,reporter) VALUES(?,?,?,?,?)');
    const config=readGroupConfig(db,group.id).json;
    const windows=config?.windows??[];
    const windowKeyFor=(input:EditingEvent)=>{
      const named=windows.filter(window=>window.name===input.window);
      const configured=windows.find(window=>input.worker&&window.worker===input.worker)
        ??windows.find(window=>window.code===input.window)??(named.length===1?named[0]:undefined);
      return configured?.code??input.window;
    };
    const queueRoots=new Set(config?.paths.queueRoots.map(queueRootKey));
    const observed=windowStatus(db,group.id);
    const known=new Set(observed.map(row=>row.window_key));
    const lastHeartbeatIds=new Map(observed.map(row=>[row.window_key,row.heartbeat_event_id]));
    const configuredKeys=new Set(windows.map(window=>window.code));
    let bytes=0;
    for(const raw of events){
      const rawId=raw&&typeof raw==='object'&&'eventId' in raw?raw.eventId:null;
      const eventId=typeof rawId==='string'?rawId.slice(0,200):null;
      let json:string;
      try{json=JSON.stringify(raw);}catch{rejected.push({eventId,reason:'EVENT_INVALID'});continue;}
      const size=Buffer.byteLength(json);
      if(size>editingEventLimit){rejected.push({eventId,reason:'EVENT_TOO_LARGE'});continue;}
      const specialized=raw&&typeof raw==='object'&&'event' in raw&&(raw.event==='hub_patrol'||raw.event==='queue_snapshot');
      const parsed=eventInput.safeParse(specialized?{...raw,extra:undefined}:raw);
      if(!parsed.success){
        const isSnapshot=raw&&typeof raw==='object'&&'event' in raw&&raw.event==='queue_snapshot';
        const field=parsed.error.issues[0].path[0];
        const reason=isSnapshot&&field==='stage'?'QUEUE_SNAPSHOT_STAGE':isSnapshot&&field==='extra'?
          'QUEUE_SNAPSHOT_INVALID_EXTRA: extra':'EVENT_INVALID';
        rejected.push({eventId,reason});
        continue;
      }
      const input=parsed.data;
      if(input.groupId!=null?input.groupId!==group.id:input.group!==group.name){
        rejected.push({eventId,reason:'GROUP_MISMATCH'});continue;
      }
      const seen=find.get(group.demo,group.id,input.eventId);
      if(input.event==='queue_snapshot'){
        if(input.stage!=='window'){rejected.push({eventId,reason:'QUEUE_SNAPSHOT_STAGE'});continue;}
        const station=windows.find(window=>window.worker&&window.worker.toLowerCase()===input.worker?.toLowerCase());
        if(!station||(input.window!==station.code&&input.window!==station.name)){
          rejected.push({eventId,reason:'QUEUE_SNAPSHOT_WORKER_NOT_CONFIGURED'});
          continue;
        }
        const extra=queueSnapshotInput.safeParse((raw as {extra?:unknown}).extra);
        if(!extra.success){
          const field=['extra',...extra.error.issues[0].path].join('.');
          rejected.push({eventId,reason:`QUEUE_SNAPSHOT_INVALID_EXTRA: ${field}`});
          continue;
        }
        if(seen){duplicates.push(eventId!);continue;}
        const invalidRoot=extra.data.roots.findIndex(({root})=>!queueRoots.has(root));
        if(invalidRoot!==-1){
          rejected.push({eventId,reason:`QUEUE_SNAPSHOT_ROOT_NOT_CONFIGURED: extra.roots.${invalidRoot}.root`});
          continue;
        }
        reserve.run(group.demo,group.id,input.eventId,now,reporter);
        accepted.push(eventId!);
        snapshots.push({windowKey:station.code,eventId:input.eventId,snapshot:extra.data});
        bytes+=size;
        continue;
      }
      if(seen){
        if(!seen.reporter||seen.reporter===reporter)duplicates.push(eventId!);
        else rejected.push({eventId,reason:'EVENT_ID_CONFLICT'});
        if(seen.reporter===reporter&&input.event==='heartbeat'){
          const key=windowKeyFor(input);
          if(lastHeartbeatIds.get(key)===input.eventId)retriedHeartbeats.add(key);
        }
        continue;
      }
      if(input.event==='hub_patrol'){
        if(input.window!=='中枢'||input.worker!==null||input.stage!=='window'){
          rejected.push({eventId,reason:'HUB_PATROL_IDENTITY'});continue;
        }
        const extra=patrolInput.safeParse((raw as {extra?:unknown}).extra);
        if(!extra.success){
          rejected.push({eventId,reason:'HUB_PATROL_INVALID_EXTRA: '+['extra',...extra.error.issues[0].path].join('.')});continue;
        }
        if(!extra.data.intakePaused&&extra.data.pauseSource!==null){
          rejected.push({eventId,reason:'HUB_PATROL_INVALID_EXTRA: extra.pauseSource'});continue;
        }
        if(Buffer.byteLength(JSON.stringify({...input,extra:extra.data}))>4096){
          rejected.push({eventId,reason:'HUB_PATROL_TOO_LARGE'});continue;
        }
        reserve.run(group.demo,group.id,input.eventId,now,reporter);
        patrols.push({at:Date.parse(input.at),extra:extra.data});
        accepted.push(eventId!);bytes+=size;
        continue;
      }
      let key:string|null=null;
      if(input.event!=='question'||input.window!=='中枢'){
        key=windowKeyFor(input);
        if(key!=='好麦'&&!configuredKeys.has(key)&&!known.has(key)&&
          [...known].filter(name=>name!=='好麦'&&!configuredKeys.has(name)).length>=8-windows.length){
          rejected.push({eventId,reason:'WINDOW_NOT_CONFIGURED'});continue;
        }
        known.add(key);
      }
      reserve.run(group.demo,group.id,input.eventId,now,reporter);
      accepted.push(eventId!);
      pending.push({input,json,key,at:Math.min(Date.parse(input.at),now)});
      bytes+=size;
    }
    const count=pending.length+snapshots.length+patrols.length;
    if(count){
      const mib=1024*1024;
      chargeEditingBudget(db,'events:group:'+group.id,now,count,bytes,12000,8*mib);
      chargeEditingBudget(db,'events:all',now,count,bytes,96000,64*mib);
    }
    for(const {windowKey,eventId,snapshot} of snapshots)saveQueueSnapshot(db,group,windowKey,eventId,snapshot,now);
    for(const patrol of patrols)saveHubPatrol(db,group.id,patrol.at,now,patrol.extra);
    const insert=db.prepare('INSERT INTO editing_dist_events VALUES(?,?,?,?,?,?,?,?,?,?,?)');
    const saveQuota=db.prepare(`INSERT INTO editing_dist_quota VALUES(?,?,?) ON CONFLICT(group_id)
      DO UPDATE SET percent=excluded.percent,at=excluded.at WHERE excluded.at>=editing_dist_quota.at`);
    let checkTaskIssues=false,updatedWindow=false;
    for(const entry of pending.sort((a,b)=>a.at-b.at)){
      const {input,at,json,key:windowKey}=entry;
      if(windowKey!==null){
        updateWindow(db,group,entry,windowKey,now);
        updatedWindow=true;
      }
      if(input.event==='heartbeat')continue;
      if(input.quotaPercent!=null)saveQuota.run(group.id,input.quotaPercent,at);
      const fallback=input.event==='mp4_fallback'||input.event==='done'&&input.extra?.mp4Fallback===true;
      const code=input.errorCode||input.extra?.recoveredErrorCode||(fallback?'MP4_FALLBACK':null);
      const issueId=fallback?recordMp4Fallback(db,group,entry):
        input.event==='stage_fail'&&code!=='SERVER_FALLBACK'?saveFailure(db,group,entry):null;
      insert.run(group.demo,input.eventId,group.id,at,input.event,input.window,input.taskId??null,input.stage??null,code,issueId,json);
      if(input.event==='stage_end'&&!publishEnded(input))recoverIssues(db,group,entry,code);
      if(input.event==='review_ok')db.prepare(`UPDATE editing_dist_issues SET closed_at=?,closed_by='auto',closed_window=?,closed_title=?
        WHERE group_id=? AND error_code='MP4_FALLBACK' AND closed_at IS NULL AND last_at<=?`)
        .run(at,input.window,eventTitle(input),group.id,at);
      if(windowKey!==null)recoverStall(db,group.id,windowKey,entry);
      if(input.taskId&&(input.event==='stage_fail'||input.event==='done'||publishEnded(input)))checkTaskIssues=true;
    }
    if(retriedHeartbeats.size){
      // Redelivery proves transport contact, but it must not replay progress or task ownership.
      db.prepare(`UPDATE editing_dist_windows SET heartbeat_received_at=max(coalesce(heartbeat_received_at,?),?),heartbeat_watch_from=NULL
        WHERE group_id=? AND window_key IN (SELECT value FROM json_each(?))`).run(now,now,group.id,JSON.stringify([...retriedHeartbeats]));
    }
    if(checkTaskIssues)reconcileEditingTaskIssues(db,group.id,now);
    if(updatedWindow)recordEditingAppVersion(db,group.id,now);
    return {accepted,duplicates,rejected};
  }).immediate();
}

export function editingOverview(db:LedgerDatabase,group:EditingGroup,now:number,server?:Awaited<ReturnType<typeof editingServerStatus>>){
  const today=Math.floor((now+CHINA_OFFSET)/DAY)*DAY-CHINA_OFFSET;
  const start=today-6*DAY;
  const rows=editingOutcomeDays(db,group.id,start,now,now-editingEventRetention);
  const days=Array.from({length:7},(_,index)=>{
    const row=rows.find(r=>r.day===index);
    return {date:new Date(start+index*DAY+CHINA_OFFSET).toISOString().slice(0,10),done:row?.done??0,failed:row?.failed??0};
  });
  const targets=targetVersions(db,group.id);
  const observed=new Map(windowStatus(db,group.id).map(row=>[row.window_key,{name:row.name,worker:row.worker,row}]));
  const groupConfig=readGroupConfig(db,group.id).json;
  const configured=groupConfig?.windows??[];
  const windows=new Map<string,{name:string;worker:string|null;row?:WindowRow}>();
  for(const w of configured){
    const byWorker=[...observed.values()].find(value=>value.worker&&value.worker===w.worker);
    const byAlias=byWorker??(configured.filter(window=>window.name===w.name).length===1?observed.get(w.name):undefined);
    const row=observed.get(w.code)?.row??byAlias?.row;
    if(byAlias)observed.delete(byAlias.row.window_key);
    observed.delete(w.code);
    windows.set(w.code,{name:w.name,worker:w.worker??null,row});
  }
  for(const [key,value] of observed)windows.set(key,value);
  const quota=db.prepare('SELECT percent,at FROM editing_dist_quota WHERE group_id=?').get(group.id) as {percent:number;at:number}|undefined;
  const {n}=db.prepare('SELECT count(*) n FROM editing_dist_issues WHERE group_id=? AND closed_at IS NULL').get(group.id) as {n:number};
  const control=readControl(db,group.id);
  const machines=editingMachines(db,group.id);
  const queue=readQueueSummary(db,group.id);
  const hub=readHubPatrol(db,group.id);
  const agent=readEditingAgentOverview(db,group,now);
  const pilot=groupConfig?.features?.pilotTarget;
  const done24h=rows.reduce((total,row)=>total+row.done24h,0);
  const completedAt=editingTaskCompletion(db,now);
  const offlineTasks:OfflineTaskWindow[]=[];
  const status=[...windows].map(([code,{name,worker,row}])=>{
      const versions=JSON.parse(row?.versions_json??'{}') as TargetVersions;
      const offline=row?.heartbeat_at==null||now-row.heartbeat_at>editingHeartbeatTimeout;
      const delivered=!!row?.busy&&completedAt(group.id,row.task_id)!==null;
      const busy=!!row?.busy&&!delivered;
      const lastReceipt=row?.heartbeat_received_at??row?.heartbeat_watch_from??null;
      const offlineWithTask=busy&&lastReceipt!==null&&now-lastReceipt>30*MINUTE;
      if(offlineWithTask)offlineTasks.push({name,task:row.title||row.task_id,since:lastReceipt});
      const idleMinutes=busy?Math.floor((row.state_at-idleSince(row))/MINUTE):0;
      const stuck=busy&&confirmsStall(row,now);
      const step=delivered?null:row?.step??stepForStage(row?.stage)??null;
      const stepAt=delivered?null:row?.step_at??row?.activity_at??row?.busy_since??null;
      return {code,name,worker,lastSeenAt:isoAt(row?.seen_at??null),lastHeartbeatAt:isoAt(row?.heartbeat_at??null),
        lastActivityAt:isoAt(row?.activity_at??null),online:!offline,offline,stuck,busy,offlineWithTask,
        paused:!!row?.paused,taskId:busy?row.task_id:null,stage:busy?row.stage:null,versions,title:busy?row.title:null,
        step,stepName:delivered?null:row?.step_name??editingSteps[(step??0)-1]??null,stepAt:isoAt(stepAt),
        stepMinutes:stepAt===null?null:Math.max(0,Math.floor((now-stepAt)/MINUTE)),idleMinutes,
        versionMismatches:Object.entries(targets).filter(([key,target])=>versions[key as keyof TargetVersions]!==target)
          .map(([key,target])=>({pack:key,target,actual:versions[key as keyof TargetVersions]??null}))};
    });
  const alerts=editingStuckAlerts(db,group.id);
  const pack=editingPackStatus(db,group.id,targets.app);
  const waitingWindows=status.filter(w=>w.busy&&w.online).map(({code,name,worker})=>{
    const row=windows.get(code)!.row!;
    return {code,name,worker,busySince:row.busy_since??row.state_at,lastProgress:Math.max(row.progress_at??0,row.step_at??0)};
  });
  const helpAndAlerts=editingGroupAlerts(db,group,{windows:status,offlineTasks,waitingWindows,hub,agent,snapshotAt:queue?.snapshotAt??null,
    dayStart:today,done:days[6].done,target:targets.app,version:pack.version,
    reportsMayBeMissing:!!server&&(server.diskLow||server.rejected24h.disk>0)},now);
  return {group:{id:group.id,name:group.name},today:days[6],days,targets,openIssues:n,...helpAndAlerts,quotaPercent:quota?.percent??null,
    quotaAt:isoAt(quota?.at??null),windows:status,machines,machine:machines[0]??null,done24h,control,alerts,queue,hub,agent,
    editing:status.filter(row=>row.busy&&row.online&&!row.stuck).length,
    inFlight:status.filter(row=>row.busy&&(row.online||row.stuck||row.offlineWithTask)).length,
    waiting:status.filter(row=>row.online&&!row.busy&&!row.paused).length,
    connected:hub!==null||queue!==null||machines.length>0||status.some(row=>row.lastSeenAt!==null)||(agent!==null&&agent.machines.length>0),pilotTarget:typeof pilot==='number'&&pilot>0?pilot:null,
    pack};
}

function editingStuckAlerts(db:LedgerDatabase,groupId:string){
  const leaders=(db.prepare("SELECT name FROM users WHERE group_id=? AND role='leader' AND status='active' ORDER BY name")
    .all(groupId) as {name:string}[]).map(row=>row.name);
  return (db.prepare(`SELECT i.id,i.first_at,i.step_name,s.step,p.window,p.title FROM editing_dist_stalls s
    JOIN editing_dist_issues i ON i.id=s.issue_id JOIN editing_dist_issue_samples p ON p.issue_id=i.id
    WHERE s.group_id=? AND i.closed_at IS NULL ORDER BY i.first_at DESC,i.id`)
    .all(groupId) as {id:string;first_at:number;step_name:string|null;step:number|null;window:string;title:string|null}[])
    .map(row=>({id:row.id,at:isoAt(row.first_at),window:row.window,title:row.title,step:row.step,stepName:row.step_name,leaders}));
}

export function editingAlertGroups(db:LedgerDatabase,groups:EditingGroup[]){
  const connected=db.prepare<[string,string],{present:number}>(`SELECT EXISTS(SELECT 1 FROM editing_dist_machines WHERE group_id=?) OR
    EXISTS(SELECT 1 FROM editing_dist_windows WHERE group_id=?) AS present`);
  return groups.filter(({id})=>connected.get(id,id)?.present===1)
    .map(({id,name})=>({group:{id,name},connected:true,alerts:editingStuckAlerts(db,id)}));
}

export function editingIssues(db:LedgerDatabase,groupIds:string[],status:'open'|'closed',offset:number,limit:number,closedSince?:number){
  return db.prepare(`SELECT i.*, i.group_id, g.name group_name, g.demo FROM editing_dist_issues i JOIN groups g ON g.id=i.group_id
    WHERE i.group_id IN (SELECT value FROM json_each(?)) AND i.closed_at IS ${status==='open'?'':'NOT '}NULL
    AND (? IS NULL OR i.closed_at>=?)
    ORDER BY i.last_at DESC,i.id LIMIT ? OFFSET ?`).all(JSON.stringify(groupIds),closedSince??null,closedSince??null,limit,offset) as
    (IssueRow&{group_id:string;group_name:string;demo:number})[];
}

const helpText=(value:unknown,max:number)=>{
  if(typeof value!=='string')return null;
  const line=value.split(/\r\n|[\r\n\u2028\u2029]/u,1)[0].trim();
  return [...line].slice(0,max).join('')||null;
};

export function editingHelp(db:LedgerDatabase,groupIds:string[],status:'open'|'closed',offset:number,limit:number){
  const rows=db.prepare<[string,number,number],{
    event_id:string;at:number;group_id:string;group_name:string;window:string;task_id:string|null;
    is_block:number;json:string;closed_at:number|null;closed_by:string|null;reason:string|null;
  }>(`SELECT e.event_id,e.at,e.group_id,g.name group_name,e.window,e.task_id,${editingHelpIsBlock} AS is_block,e.json,c.closed_at,c.closed_by,c.reason
    FROM editing_dist_events e JOIN groups g ON g.id=e.group_id
    LEFT JOIN editing_dist_help_closures c ON c.demo=e.demo AND c.group_id=e.group_id AND c.event_id=e.event_id
    WHERE ${humanEditingQuestion} AND e.group_id IN (SELECT value FROM json_each(?))
      AND c.event_id IS ${status==='open'?'':'NOT '}NULL
    ORDER BY is_block DESC,e.at DESC,e.event_id,e.group_id LIMIT ? OFFSET ?`).all(JSON.stringify(groupIds),limit+1,offset);
  return {nextOffset:rows.length>limit?offset+limit:null,requests:rows.slice(0,limit).map((row):EditingHelpRequest=>{
    const {extra,title,errorText}=JSON.parse(row.json) as EditingEvent;
    return {eventId:row.event_id,at:new Date(row.at).toISOString(),group:{id:row.group_id,name:row.group_name},
      source:extra?.from==='hub'?'hub':'window',window:row.window,severity:row.is_block?'block':'ask',
      question:helpText(extra?.question,200)??helpText(errorText,200)??'',
      taskId:helpText(extra?.taskId,200)??row.task_id,title:helpText(extra?.title,500)??helpText(title,500),
      status,closedAt:isoAt(row.closed_at),closedBy:row.closed_by,reason:row.reason};
  })};
}

export function closeEditingHelp(db:LedgerDatabase,groupIds:string[],demo:number,eventId:string,by:string,now:number,reason:string|null=null){
  return db.transaction(()=>{
    const groups=db.prepare<[number,string,string],{group_id:string}>(`SELECT group_id FROM editing_dist_events
      WHERE demo=? AND event_id=? AND event='question' AND group_id IN (SELECT value FROM json_each(?)) LIMIT 2`)
      .all(demo,eventId,JSON.stringify(groupIds));
    if(!groups.length)return null;
    if(groups.length>1)throw new ApiError(409,'EDITING_HELP_GROUP_REQUIRED','多个组有这个求助编号，请指定组');
    const {group_id:groupId}=groups[0];
    db.prepare(`INSERT INTO editing_dist_help_closures(demo,group_id,event_id,closed_at,closed_by,reason)
      VALUES(?,?,?,?,?,?) ON CONFLICT(demo,group_id,event_id) DO NOTHING`).run(demo,groupId,eventId,now,by,reason);
    const row=db.prepare<[number,string,string],{closed_at:number;closed_by:string;reason:string|null}>(`SELECT closed_at,closed_by,reason
      FROM editing_dist_help_closures WHERE demo=? AND group_id=? AND event_id=?`).get(demo,groupId,eventId)!;
    return {eventId,status:'closed' as const,closedAt:new Date(row.closed_at).toISOString(),closedBy:row.closed_by,reason:row.reason};
  }).immediate();
}
