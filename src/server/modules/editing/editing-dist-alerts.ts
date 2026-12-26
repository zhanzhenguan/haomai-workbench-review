import fs from 'node:fs/promises';
import {editingPatrolAlertAfterMs} from '../../../shared/editing/editing-dist-ui.js';
import {
  EDITING_AGENT_PACK_DISK_LOW_BYTES,
  type AgentHeartbeatSnapshot,
  type EditingAgentAlertKind,
  type EditingAgentGroupOverview,
  type EditingAgentMachineOverview,
} from '../../../shared/editing/editing-agent.js';
import type {LedgerDatabase} from '../../db.js';
import type {EditingGroup} from './editing-dist-config.js';
import {readEditingRejections} from './editing-dist-budget.js';
import type {readHubPatrol} from './editing-dist-patrol.js';

const MINUTE=60_000;
const HOUR=60*MINUTE;
const ASK_AGE=48*HOUR;
export const humanEditingQuestion="e.event='question' AND e.window<>'好麦'";
export const editingHelpIsBlock="json_extract(e.json,'$.extra.severity') IS 'block'";

type HelpKind='help_block'|'help_ask'|'help_stale';
export type EditingGroupAlert={
  kind:'idle_with_work'|'window_offline_with_task'|'hub_silent'|'window_waiting_answer'|HelpKind|'no_delivery_today'|'pack_not_applied'|EditingAgentAlertKind;
  tone:'red'|'amber'|'gray';count:number;since:string|null;text:string;
};
export type OfflineTaskWindow={name:string;task:string|null;since:number};
type GroupStatus={
  windows:{code:string;online:boolean;lastHeartbeatAt:string|null;lastSeenAt:string|null}[];
  offlineTasks:OfflineTaskWindow[];
  waitingWindows:{code:string;name:string;worker:string|null;busySince:number;lastProgress:number}[];
  hub:ReturnType<typeof readHubPatrol>;
  agent?:EditingAgentGroupOverview|null;
  snapshotAt:string|null;dayStart:number;done:number;target?:string;version:string|null;
  reportsMayBeMissing:boolean;
};
const iso=(at:number)=>new Date(at).toISOString();
const waited=(ms:number)=>ms>=HOUR?Math.floor(ms/HOUR)+' 小时':Math.floor(ms/MINUTE)+' 分钟';
const firstLine=(value:unknown)=>typeof value==='string'?value.split(/[\r\n\u2028\u2029]/u,1)[0].trim():'';
const earliestReceived=(machines:EditingAgentMachineOverview[])=>
  machines.length?iso(Math.min(...machines.map(m=>Date.parse(m.receivedAt)))):null;

function hasCodexHeartbeatAnomaly(codex:NonNullable<AgentHeartbeatSnapshot['codex']>){
  if(codex.hubAutomation!=null&&codex.hubAutomation.status!=='ACTIVE')return true;
  if((codex.windows??[]).some(w=>w.automationStatus!=='ACTIVE'||!!w.lastIssue))return true;
  if(codex.hubAutomation==null&&(codex.windows?.length??0)===0)return true;
  return false;
}

function waitingForAnswer(db:LedgerDatabase,groupId:string,windows:GroupStatus['waitingWindows'],now:number){
  const eligible=windows.filter(w=>now-w.busySince>editingPatrolAlertAfterMs);
  if(!eligible.length)return {alert:null as EditingGroupAlert|null,covered:new Set<string>(),details:[] as string[],since:undefined as number|undefined};
  const questions=db.prepare<[string,number],{at:number;window:string;worker:string|null;question:string|null;error:string|null}>(`
    SELECT e.at,e.window,json_extract(e.json,'$.worker') worker,json_extract(e.json,'$.extra.question') question,
      json_extract(e.json,'$.errorText') error FROM editing_dist_events e
    LEFT JOIN editing_dist_help_closures c USING(demo,group_id,event_id)
    WHERE e.group_id=? AND ${humanEditingQuestion} AND e.at<? AND c.event_id IS NULL
      AND NOT (${editingHelpIsBlock}) AND json_extract(e.json,'$.extra.from') IS NOT 'hub'
    ORDER BY e.at,e.event_id`).all(groupId,now-editingPatrolAlertAfterMs);
  const seen=new Set<string>(),covered=new Set<string>(),details:string[]=[];
  let since:number|undefined;
  for(const q of questions){
    const window=eligible.find(w=>q.worker&&w.worker===q.worker)??eligible.find(w=>w.code===q.window||w.name===q.window);
    if(!window||seen.has(window.code)||window.lastProgress>=q.at)continue;
    seen.add(window.code);
    covered.add(window.code);
    covered.add(window.name);
    since??=q.at;
    const chars=Array.from(firstLine(q.question)||firstLine(q.error));
    const excerpt=chars.slice(0,30).join('')+(chars.length>30?'…':'');
    details.push(window.name+'问了 '+Math.round((now-q.at)/HOUR)+' 小时没人回'+(excerpt?'：'+excerpt:''));
  }
  return {
    alert:since===undefined?null:{kind:'window_waiting_answer' as const,tone:'red' as const,count:seen.size,since:iso(since),text:details.join('；')},
    covered,
    details,
    since,
  };
}

function appendAgentAlerts(groupAlerts:EditingGroupAlert[],agent:EditingAgentGroupOverview|null|undefined,now:number){
  const machines=agent?.machines??[];
  const online=machines.filter(m=>m.online);
  if(machines.length>0&&online.length===0){
    const latest=machines[0];
    const ageMs=Math.max(0,now-Date.parse(latest.receivedAt));
    const hosts=machines.map(m=>m.hostName).join('、');
    groupAlerts.push({
      kind:'agent_offline',
      tone:'red',
      count:machines.length,
      since:latest.receivedAt,
      text:`剪辑电脑失联 ${waited(ageMs)}（${hosts}）`,
    });
    return online;
  }
  if(!online.length)return online;

  const badShares:{target:'queue'|'hub';error:string;machine:EditingAgentMachineOverview}[]=[];
  for(const m of online){
    for(const q of m.snapshot.share?.queueRoots??[]){
      if(q.reachable===false)badShares.push({target:'queue',error:firstLine(q.error),machine:m});
    }
    if(m.snapshot.share?.hubDir?.reachable===false){
      badShares.push({target:'hub',error:firstLine(m.snapshot.share.hubDir.error),machine:m});
    }
  }
  if(badShares.length){
    const hasQueue=badShares.some(s=>s.target==='queue');
    const hasHub=badShares.some(s=>s.target==='hub');
    const scope=hasQueue&&hasHub?'队列/中枢目录':hasQueue?'队列目录':'中枢目录';
    const firstErr=badShares.map(s=>s.error).find(Boolean);
    groupAlerts.push({
      kind:'share_unreachable',
      tone:'red',
      count:badShares.length,
      since:earliestReceived(badShares.map(s=>s.machine)),
      text:'共享盘连不上：'+(firstErr?`${firstErr}（${scope}）`:scope),
    });
  }

  const rogueEntries:{path:string;version?:string|null;machine:EditingAgentMachineOverview}[]=[];
  for(const m of online){
    for(const r of m.snapshot.roguePacks??[]){
      rogueEntries.push({path:r.path,version:r.version,machine:m});
    }
  }
  if(rogueEntries.length){
    const summary=rogueEntries.slice(0,2)
      .map(r=>r.path+(r.version?` (${r.version})`:''))
      .join('、')+(rogueEntries.length>2?` 等 ${rogueEntries.length} 处`:'');
    groupAlerts.push({
      kind:'rogue_pack_detected',
      tone:'red',
      count:rogueEntries.length,
      since:earliestReceived(rogueEntries.map(r=>r.machine)),
      text:'检测到旧包混跑：'+summary,
    });
  }

  const quotaBad=online.filter(m=>m.snapshot.codex?.quotaExhausted===true||
    (m.snapshot.codex?.quotaUsedPercent!=null&&m.snapshot.codex.quotaUsedPercent>=99));
  if(quotaBad.length){
    const pct=Math.max(...quotaBad.map(m=>m.snapshot.codex?.quotaUsedPercent??100));
    groupAlerts.push({
      kind:'codex_quota_exhausted',
      tone:'red',
      count:quotaBad.length,
      since:earliestReceived(quotaBad),
      text:`Codex 额度已用尽（${Math.round(pct)}%）`,
    });
  }

  const approvalBad=online.filter(m=>{
    const c=m.snapshot.codex;
    if(!c)return false;
    return (c.recentApprovalDenied??0)>0||(c.approvalConfigured===false&&hasCodexHeartbeatAnomaly(c));
  });
  if(approvalBad.length){
    const denied=approvalBad.reduce((sum,m)=>sum+(m.snapshot.codex?.recentApprovalDenied??0),0);
    groupAlerts.push({
      kind:'codex_approval_blocked',
      tone:'red',
      count:Math.max(denied,approvalBad.length),
      since:earliestReceived(approvalBad),
      text:denied>0?`Codex 审批拦截心跳（近 2 小时拒绝 ${denied} 次，可在剪辑页一键修复）`:'Codex 审批拦截心跳（可在剪辑页一键修复）',
    });
  }

  const httpBad=online.filter(m=>(m.snapshot.codex?.recentHttpErrors??0)>=2);
  if(httpBad.length){
    const total=httpBad.reduce((sum,m)=>sum+(m.snapshot.codex?.recentHttpErrors??0),0);
    groupAlerts.push({
      kind:'codex_http_error',
      tone:'red',
      count:total,
      since:earliestReceived(httpBad),
      text:`Codex 近期连续出现 HTTP 异常（${total} 次）`,
    });
  }

  const diskLow=online.filter(m=>m.snapshot.disks?.packFreeBytes!=null&&m.snapshot.disks.packFreeBytes<EDITING_AGENT_PACK_DISK_LOW_BYTES);
  if(diskLow.length){
    const minBytes=Math.min(...diskLow.map(m=>m.snapshot.disks!.packFreeBytes!));
    groupAlerts.push({
      kind:'pack_disk_low',
      tone:'red',
      count:diskLow.length,
      since:earliestReceived(diskLow),
      text:`剪辑电脑磁盘空间不足（剩 ${(minBytes/1024**3).toFixed(1)} G）`,
    });
  }

  const upgradeStuck=online.filter(m=>
    m.snapshot.haomaiHost?.controlSource==='upgrade'&&
    m.snapshot.haomaiHost?.controlPaused===true&&
    (m.snapshot.haomaiHost?.upgradeStuckMinutes??0)>=30);
  if(upgradeStuck.length){
    const maxMins=Math.max(...upgradeStuck.map(m=>m.snapshot.haomaiHost?.upgradeStuckMinutes??0));
    groupAlerts.push({
      kind:'upgrade_stuck',
      tone:'red',
      count:upgradeStuck.length,
      since:iso(now-Math.round(maxMins)*MINUTE),
      text:`换版暂停卡住 ${Math.floor(maxMins)} 分钟（可一键解锁）`,
    });
  }

  const deadLetter=online.filter(m=>(m.snapshot.haomaiHost?.outboxDeadLetterLines??0)>0);
  if(deadLetter.length){
    const total=deadLetter.reduce((sum,m)=>sum+(m.snapshot.haomaiHost?.outboxDeadLetterLines??0),0);
    const reason=deadLetter.map(m=>firstLine(m.snapshot.haomaiHost?.lastDeadLetterReason)).find(Boolean);
    groupAlerts.push({
      kind:'outbox_dead_letter',
      tone:'amber',
      count:total,
      since:earliestReceived(deadLetter),
      text:`好麦上报隔离了 ${total} 条死信`+(reason?`（${reason}）`:''),
    });
  }

  return online;
}

export function editingGroupAlerts(db:LedgerDatabase,group:EditingGroup,status:GroupStatus,now:number){
  const windows=status.windows.filter(w=>w.code!=='好麦');
  const groupAlerts:EditingGroupAlert[]=[];
  const onlineAgentMachines=appendAgentAlerts(groupAlerts,status.agent,now);
  const agentConfirmsNormalIdle=onlineAgentMachines.length>0&&onlineAgentMachines.some(m=>
    m.snapshot.hub?.working===true&&
    m.snapshot.queue!=null&&!m.snapshot.queue.scanError&&
    m.snapshot.queue.queued===0&&m.snapshot.queue.held===0);
  const reportingNote=status.reportsMayBeMissing?'。服务器近 24 小时拒收过上报，可能只是网站收不到':'';
  if(status.offlineTasks.length){
    const details=status.offlineTasks.map(({name,since,task})=>name+'拿着活掉线 '+waited(now-since)+(task?'（'+task+'）':''));
    groupAlerts.push({kind:'window_offline_with_task',tone:'red',count:status.offlineTasks.length,
      since:iso(Math.min(...status.offlineTasks.map(w=>w.since))),text:details.join('，')+reportingNote});
  }
  let waitingState:{alert:EditingGroupAlert|null;covered:Set<string>;details:string[];since:number|undefined}=
    {alert:null,covered:new Set<string>(),details:[],since:undefined};
  if(windows.length){
    // A withdrawal normally changes the video to discarded. Older queue snapshots can still
    // mark a making video cancelled. Only a cancellation for its current submission applies.
    const work=db.prepare<[string,number,number],{count:number;first:number|null}>(`
      SELECT count(*) count,min(v.submitted_at) first FROM users u JOIN videos v ON v.user_id=u.id
      WHERE u.group_id=? AND v.demo=? AND v.status='making' AND v.merged_into_video_id IS NULL
        AND v.submitted_at<=? AND NOT EXISTS (SELECT 1 FROM editing_queue_snapshots s
          WHERE s.video_id=v.id AND s.making_since=v.submitted_at AND s.observed_at>=v.updated_at AND s.state='cancelled')
    `).get(group.id,group.demo,now-HOUR)!;
    if(work.first!==null){
      if(status.hub?.working){
        const receipt=Date.parse(status.hub.receivedAt),age=now-receipt;
        if(age>editingPatrolAlertAfterMs){
          const stamp=iso(receipt+8*HOUR).slice(5,16).replace('T',' ');
          groupAlerts.push({kind:'hub_silent',tone:'red',count:work.count,since:status.hub.receivedAt,
            text:group.name+'中枢 '+Math.floor(age/MINUTE)+' 分钟没巡检（最后 '+stamp+'），'+work.count+' 条在做'+reportingNote});
        }
      }
      if(!agentConfirmsNormalIdle){
        const seen=windows.flatMap(w=>{
          const at=w.lastHeartbeatAt??w.lastSeenAt;
          return at?[Date.parse(at)]:[];
        });
        const lastWindow=seen.length?Math.max(...seen):work.first;
        const lastQueue=status.snapshotAt?Date.parse(status.snapshotAt):work.first;
        const offline=windows.every(w=>!w.online)&&now-lastWindow>HOUR;
        const stale=now-lastQueue>30*MINUTE;
        if(offline||stale){
          const reasons:string[]=[];
          const starts:number[]=[];
          if(offline){
            reasons.push(seen.length?'没有窗口在线已 '+waited(now-lastWindow):'提交以来未收到窗口心跳');
            starts.push(lastWindow);
          }
          if(stale){
            reasons.push(status.snapshotAt?'中枢快照已 '+waited(now-lastQueue)+' 没更新':'提交以来未收到中枢快照');
            starts.push(lastQueue);
          }
          groupAlerts.push({kind:'idle_with_work',tone:'red',count:work.count,since:iso(Math.max(work.first,Math.min(...starts))),
            text:`${work.count} 条在排队，${reasons.join('，')}`+reportingNote});
        }
        const afternoon=status.dayStart+15*HOUR;
        if(now>=afternoon&&status.done===0)groupAlerts.push({kind:'no_delivery_today',tone:'amber',count:1,
          since:iso(Math.max(afternoon,work.first+HOUR)),text:`今天还没交件，${work.count} 条已提交至少 1 小时`});
      }
    }

    waitingState=waitingForAnswer(db,group.id,status.waitingWindows,now);
  }
  const agentDetails=[...waitingState.details];
  const agentSeen=new Set<string>(waitingState.covered);
  let waitingSince=waitingState.since;
  let waitingCount=waitingState.alert?.count??0;
  for(const m of onlineAgentMachines){
    for(const q of m.snapshot.hub?.unansweredQuestions??[]){
      if(!q.since)continue;
      const qAt=Date.parse(q.since);
      if(!Number.isFinite(qAt)||now-qAt<editingPatrolAlertAfterMs)continue;
      if(agentSeen.has(q.window))continue;
      agentSeen.add(q.window);
      waitingCount++;
      waitingSince=waitingSince===undefined?qAt:Math.min(waitingSince,qAt);
      const chars=Array.from(firstLine(q.excerpt??''));
      const excerpt=chars.slice(0,30).join('')+(chars.length>30?'…':'');
      agentDetails.push(q.window+'问了 '+Math.max(1,Math.round((now-qAt)/HOUR))+' 小时没人回'+(excerpt?'：'+excerpt:''));
    }
  }
  if(waitingCount>0&&waitingSince!==undefined){
    groupAlerts.push({kind:'window_waiting_answer',tone:'red',count:waitingCount,since:iso(waitingSince),text:agentDetails.join('；')});
  }

  const help=db.prepare<[number,number,string],{kind:HelpKind|'recent_block';count:number;first:number}>(`
    SELECT CASE WHEN ${editingHelpIsBlock} THEN CASE WHEN e.at<? THEN 'help_block' ELSE 'recent_block' END
      WHEN e.at<? THEN 'help_stale' ELSE 'help_ask' END kind,count(*) count,min(e.at) first
    FROM editing_dist_events e LEFT JOIN editing_dist_help_closures c USING(demo,group_id,event_id)
    WHERE e.group_id=? AND ${humanEditingQuestion} AND c.event_id IS NULL GROUP BY kind
  `).all(now-30*MINUTE,now-ASK_AGE,group.id);
  let openHelp=0,openHelpBlocks=0;
  for(const {kind,count,first} of help){
    openHelp+=count;
    if(kind==='recent_block'||kind==='help_block')openHelpBlocks+=count;
    const since=iso(first);
    if(kind==='help_block')groupAlerts.push({kind,tone:'red',count,since,text:`${count} 条求助挡开工，最久已等 ${waited(now-first)}`});
    if(kind==='help_ask')groupAlerts.push({kind,tone:'amber',count,since,text:`${count} 条求助待回复`});
    if(kind==='help_stale')groupAlerts.push({kind,tone:'gray',count,since,text:`旧求助 ${count} 条`});
  }

  if(status.target&&status.target!==status.version){
    const changed=db.prepare<[string,string],{at:number}>(`SELECT at FROM editing_dist_target_history
      WHERE group_id=? AND json_extract(after_json,'$.app')=? AND json_extract(before_json,'$.app') IS NOT json_extract(after_json,'$.app')
      ORDER BY id DESC LIMIT 1`).get(group.id,status.target);
    if(changed&&now-changed.at>6*HOUR)groupAlerts.push({kind:'pack_not_applied',tone:'amber',count:1,since:iso(changed.at),
      text:`目标 ${status.target}，当前 ${status.version??'未上报'}，已等 ${waited(now-changed.at)}`});
  }
  return {groupAlerts,openHelp,openHelpBlocks};
}

export function closeStaleEditingHelp(db:LedgerDatabase,group:EditingGroup,by:string,now:number,reason:string|null=null){
  const {changes}=db.prepare(`INSERT INTO editing_dist_help_closures(demo,group_id,event_id,closed_at,closed_by,reason)
    SELECT e.demo,e.group_id,e.event_id,?,?,? FROM editing_dist_events e
    LEFT JOIN editing_dist_help_closures c USING(demo,group_id,event_id)
    WHERE e.demo=? AND e.group_id=? AND ${humanEditingQuestion} AND NOT (${editingHelpIsBlock})
      AND e.at<? AND c.event_id IS NULL`).run(now,by,reason,group.demo,group.id,now-ASK_AGE);
  return {groupId:group.id,closedCount:changes};
}

export async function editingDiskFreeBytes(dataDir:string){
  const {bavail,bsize}=await fs.statfs(dataDir);
  return bavail*bsize;
}
export async function editingServerStatus(db:LedgerDatabase,dataDir:string,now:number){
  const diskFreeBytes=await editingDiskFreeBytes(dataDir);
  return {diskFreeBytes,diskLow:diskFreeBytes<8*1024**3,rejected24h:readEditingRejections(db,now)};
}
