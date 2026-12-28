import type {Dashboard} from '../../shared/core/dashboard';
import type {HealthList} from '../../shared/workspace/device-health-view';
import type {ManageData} from '../../shared/core/manage';
import type {editingOverview} from '../../server/modules/editing/editing-dist-events';
import type {editingServerStatus} from '../../server/modules/editing/editing-dist-alerts';
import {api} from './api';

export type EditingOverview={at:string;groups:ReturnType<typeof editingOverview>[];server:Awaited<ReturnType<typeof editingServerStatus>>};
type Readings={dashboard:Dashboard;manage:ManageData;editing:EditingOverview;devices:HealthList};
export type Source=keyof Readings;
export const sources=['dashboard','manage','editing','devices'] as const;
const paths:Record<Source,string>={
  dashboard:'/dashboard?period=day',manage:'/manage?period=today',
  editing:'/editing/dist/overview',devices:'/manage/device-health',
};
const minute=60_000,dayMs=1440*minute;
const refreshInterval=5*minute;
export const snapshotDay=(at=Date.now())=>Math.floor((at+480*minute)/dayMs);

function dashboardSummary(data:Dashboard){
  return {stuck:data.stuck,idle:data.idle.length,online:data.online,
    enabled:data.members.filter(member=>member.status==='active').length};
}
function manageSummary(data:ManageData){
  const lost=new Set<string>(),violations=new Set<string>();
  for(const group of data.groups)for(const talent of group.talents)for(const account of talent.accounts){
    if(account.login.state==='lost')lost.add(account.id);
    if(account.violation)violations.add(account.id);
  }
  return {lost:lost.size,violations:violations.size,salesReadAt:data.total.salesReadAt,adPaused:data.total.adPaused};
}
type GroupReading=EditingOverview['groups'][number];
type CutCounts={day:number;names?:Record<string,string>;issues?:Record<string,number>;
  agentGroups?:Record<string,boolean>;
  alerts?:{group:GroupReading['group'];alert:GroupReading['groupAlerts'][number]}[];server?:EditingOverview['server']};

function soleGroup(ids:string[]){return ids.length===1?ids[0]:undefined;}

export function cutTotals(counts?:CutCounts,groupId?:string|null){
  if(counts?.day!==snapshotDay())return {};
  const issues=Object.entries(counts.issues??{}).filter(([id,n])=>n>0&&(!groupId||id===groupId));
  const alerts=groupId?counts.alerts?.filter(({group})=>group.id===groupId):counts.alerts;
  const blocks=alerts?.reduce((sum,{alert})=>sum+(alert.kind==='help_block'?alert.count:0),0);
  const asks=alerts?.reduce((sum,{alert})=>sum+(alert.kind==='help_ask'?alert.count:0),0);
  return {
    issues:counts.issues&&issues.reduce((sum,[,n])=>sum+n,0),
    issueGroup:soleGroup(issues.map(([id])=>id)),
    help:asks===undefined?undefined:asks+(blocks??0),blocks,alerts,server:counts.server,
  };
}

function editingSummary(data:EditingOverview){
  let pending=false;
  const versions=new Set<string>();
  for(const group of data.groups){
    if(group.pack?.appliedAt&&group.pack.version)versions.add(group.pack.version);
    else if(group.targets?.app||group.pack?.version)pending=true;
  }
  const [version]=versions;
  const pack=versions.size>1?'各组不同':version?(pending?version+' · 部分待上报':version):pending?'待上报':'还没上报';
  return {pack};
}
function deviceSummary(data:HealthList){
  const offline=data.devices.filter(device=>device.heartbeatAt!==null&&
    data.at-device.heartbeatAt>=7*minute&&data.at-device.heartbeatAt<=7*dayMs).length;
  return {offline};
}

type Values={
  dashboard:ReturnType<typeof dashboardSummary>;manage:ReturnType<typeof manageSummary>;
  editing:ReturnType<typeof editingSummary>;devices:ReturnType<typeof deviceSummary>;
};
type Entry<T>={at:number;day:number;scope:string}&(
  {status:'ready';value:T}|{status:'loading'|'failed';value?:undefined}
);
export type ShellReadings={ [K in Source]?:Entry<Values[K]> } & {cut?:CutCounts;helpRevision?:number};

// One instance belongs to one mounted login, role and group. Only compact counts live here.
export class CompanySnapshots{
  constructor(private readonly onManageRead?:(data:ManageData)=>void){}
  private entries:ShellReadings={};
  private listeners=new Set<()=>void>();
  private pending=new Map<Source,AbortController>();
  getSnapshot=()=>this.entries;
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener);
    return ()=>{this.listeners.delete(listener);};
  };
  private save<K extends Source>(source:K,entry:Entry<Values[K]>){
    this.entries={...this.entries,[source]:entry};
    this.listeners.forEach(listener=>listener());
  }
  private accept<K extends Source>(source:K,scope:string,value:Values[K],at:number){
    // A page that finishes while the drawer is reading supplies the result to both.
    this.pending.get(source)?.abort();
    this.pending.delete(source);
    this.save(source,{at,day:snapshotDay(at),scope,status:'ready',value});
  }
  dashboard=(data:Dashboard,at=Date.now())=>{
    this.accept('dashboard',data.period,dashboardSummary(data),at);
  };
  manage=(data:ManageData,at=Date.now())=>{
    const scope=data.period==='today'&&data.first===data.today&&data.last===data.today?'today':
      data.first===data.last?data.first:data.first+' 至 '+data.last;
    this.accept('manage',scope,manageSummary(data),at);
    this.onManageRead?.(data);
  };
  editing=(data:EditingOverview,at=Date.now())=>{
    const issues=Object.fromEntries(data.groups.map(g=>[g.group.id,g.openIssues]));
    const alerts=data.groups.flatMap(({group,groupAlerts})=>(groupAlerts??[]).map(alert=>({group,alert})));
    const names=Object.fromEntries(data.groups.map(g=>[g.group.id,g.group.name]));
    const agentGroups=Object.fromEntries(data.groups.map(g=>[g.group.id,!!(g.agent&&g.agent.machines.length>0)]));
    this.entries={...this.entries,cut:{day:snapshotDay(at),issues,alerts,names,agentGroups,server:data.server}};
    this.accept('editing','current',editingSummary(data),at);
  };
  // A list refresh updates its badges without making the drawer's full overview fresh.
  private currentCut(){
    const day=snapshotDay();
    return this.entries.cut?.day===day?this.entries.cut:{day};
  }
  editingGroupName=(id:string|null)=>id?this.currentCut().names?.[id]:undefined;
  private setCut(cut:CutCounts){
    this.entries={...this.entries,cut};
    this.listeners.forEach(listener=>listener());
  }
  editingIssues=(groups:{id:string}[])=>{
    const issues:Record<string,number>=Object.create(null);
    for(const {id} of groups)issues[id]=(issues[id]??0)+1;
    this.setCut({...this.currentCut(),issues});
  };
  helpClosed=()=>{
    this.entries={...this.entries,helpRevision:(this.entries.helpRevision??0)+1};
    this.refresh(['editing'],true);
  };
  devices=(data:HealthList,at=Date.now())=>this.accept('devices','current',deviceSummary(data),at);

  private async read<K extends Source>(source:K,controller:AbortController,at:number){
    const data=await api<Readings[K]>(paths[source],{signal:controller.signal,timeoutMs:20_000});
    if(controller.signal.aborted)return;
    this.pending.delete(source);
    const receivers:{[S in Source]:(value:Readings[S],at:number)=>void}=this;
    receivers[source](data,at);
  }

  refresh=(requested:readonly Source[]=sources,force=false)=>{
    const now=Date.now(),day=snapshotDay(now);
    for(const source of requested){
      const current=this.entries[source];
      if(!force&&current?.day===day&&(this.pending.has(source)||now-current.at<refreshInterval))continue;
      this.pending.get(source)?.abort();
      const controller=new AbortController();
      this.pending.set(source,controller);
      const scope=source==='manage'?'today':source==='dashboard'?'day':'current';
      this.save(source,{at:now,day,scope,status:'loading'});
      void this.read(source,controller,now).catch(()=>{
        if(controller.signal.aborted)return;
        this.save(source,{at:now,day,scope,status:'failed'});
      }).finally(()=>{if(this.pending.get(source)===controller)this.pending.delete(source);});
    }
  };
  watchEditing=()=>{
    let timer:number;
    const tick=()=>{
      this.refresh(['editing']);
      const next=(this.entries.editing?.at??Date.now())+refreshInterval;
      timer=window.setTimeout(tick,Math.max(1,next-Date.now()));
    };
    tick();
    return ()=>window.clearTimeout(timer);
  };
  dispose=()=>{
    this.pending.forEach(controller=>controller.abort());
    this.pending.clear();
  };
}
