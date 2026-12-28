import {useCallback,useEffect,useRef,useState,useSyncExternalStore,type CSSProperties} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {editingHelpReasonLimit,editingPatrolAlertAfterMs,editingSteps,stepForStage,type EditingHelpRequest} from '../../../shared/editing/editing-dist-ui';
import type {EditingGroupAlert} from '../../../server/modules/editing/editing-dist-alerts';
import {cutTotals,type EditingOverview as Overview} from '../../utils/company-snapshots';
import {CloseEditingHelpButton,CloseStaleEditingHelp} from '../workspace/CloseStaleEditingHelp';
import {api} from '../../utils/api';
import {useCompanySnapshots} from '../../hooks/company-header-context';
import {editingNavigation,goEditing,goPage} from '../../utils/navigation';
import {companyPaths as p,cutGroupPath,type CutPath} from '../../utils/company-navigation';
import {useBuildNavigation} from '../../utils/build-refresh';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {EditingDialog,type EditingConfirmation} from './EditingDialog';
import {EditingDeliverySettings} from './EditingDeliverySettings';
import {EditingAgentPanel} from './EditingAgentPanel';
import {shanghaiDate,shanghaiTime} from '../../utils/editing-dist-health';
import '../../styles/workspace/editing-dist.css';
import '../../styles/admin/manage.css';

type PageProps={user:CurrentUser;initialGroup:string|null};
export function EditingManagePage({user,theme,path,initialGroup}:PageProps & {theme:string;path:CutPath}){
  return <div className={'hb manage-page manage-cut'+(theme==='dark'?' theme-dark':'')}>
    <div className="gridbg" aria-hidden="true"/>
    <main className="wrap">
      {path===p.cutDelivery?<DeliveryPage user={user} initialGroup={initialGroup}/>:
        path===p.cutIssues?<IssuesPage key={initialGroup} user={user} initialGroup={initialGroup}/>:
        path===p.cutHelp?<HelpPage key={initialGroup} user={user} initialGroup={initialGroup}/>:
        <EditingManage key={initialGroup} user={user} initialGroup={initialGroup}/>}
    </main>
  </div>;
}

type GroupOverview=Overview['groups'][number];
type Group=GroupOverview['group'];
type Window=GroupOverview['windows'][number];
type Issue={
  id:string;group:{id:string;name:string};errorCode:string;stage:string;stepName:string|null;firstLine:string;
  firstAt:string;lastAt:string;count:number;status:'open'|'closed';closedAt:string|null;closedBy:string|null;
  closedWindow:string|null;closedTitle:string|null;
  recent:{taskId:string|null;window:string|null;title:string|null;log:{url:string|null}|null}[];
};
const base='/editing/dist';
const friendlyErrors:Record<string,string>={STUCK:'30 分钟没进展',RENDER_OOM:'出成片时内存不够',
  NO_PRODUCT_DIR:'产品文件夹对不上（编号命名）',ASR_TIMEOUT:'听写超时'};
const time=(at:string)=>shanghaiTime.format(new Date(at));
const words=['零','一','两','三','四','五','六','七','八','九','十'];
const atVersion=(at:string|null)=>at?'（'+shanghaiDate.format(new Date(at)).slice(5)+' 换上）':'';
const windowState=(window:Window)=>window.offlineWithTask?'offline-task':window.stuck?'stuck':window.offline?'off':window.busy?'run':'idle';
const windowStep=(w:Window)=>w.stepName??editingSteps[(w.step??0)-1]??null;
const clip=(w:Window)=>w.title||w.taskId||'';
const errorMessage=(error:unknown)=>error instanceof Error?error.message:'操作没完成，请再试一次。';
const stagger=(i:number)=>({'--i':i,'--s':i} as CSSProperties);
const queueFreshness=70*60_000;
const rootCausePriority:EditingGroupAlert['kind'][]=[
  'agent_offline','share_unreachable','rogue_pack_detected','codex_quota_exhausted',
  'codex_approval_blocked','codex_http_error','pack_disk_low','upgrade_stuck',
  'window_offline_with_task','hub_silent','idle_with_work','window_waiting_answer','help_block','outbox_dead_letter',
];
function primaryGroupAlerts(alerts?:EditingGroupAlert[]){
  if(!alerts?.length)return [];
  const ranked=alerts
    .filter(a=>a.tone==='red'||a.kind==='outbox_dead_letter')
    .sort((a,b)=>{
      const ia=rootCausePriority.indexOf(a.kind),ib=rootCausePriority.indexOf(b.kind);
      return (ia===-1?99:ia)-(ib===-1?99:ib);
    });
  const reds=ranked.filter(a=>a.tone==='red');
  return reds.length?reds.slice(0,2):ranked.slice(0,1);
}

function HubLine({hub,now}:{hub:NonNullable<GroupOverview['hub']>;now:number}){
  const age=Math.max(0,now-Date.parse(hub.receivedAt));
  const reason=hub.pauseSource==='upgrade'?'换版本':hub.pauseReason||(hub.pauseSource==='server'?'网站暂停':'');
  const parts=['中枢 '+Math.floor(age/60_000)+' 分钟前巡检',hub.working?'开工中':'已收工'];
  if(hub.intakePaused)parts.push('领活暂停'+(reason?'（'+reason+'）':''));
  if(hub.queuedOldestMinutes!==null)parts.push('待领最久 '+hub.queuedOldestMinutes+' 分钟');
  const text=parts.join(' · ');
  return <span className={'gc-hub'+(age>editingPatrolAlertAfterMs?' bad-t':'')} title={text}>{text}</span>;
}

function queueLine(queue:GroupOverview['queue']){
  if(!queue)return '窗口还没报过';
  return ['排队 '+queue.queued,'在剪 '+queue.held,
    queue.delivered&&'24 小时交了 '+queue.delivered,queue.returned&&'退回 '+queue.returned,
    queue.withdrawn&&'撤回 '+queue.withdrawn,queue.overdue&&'超过 1 小时没剪完 '+queue.overdue+' 条',
    time(queue.snapshotAt)+' 的'].filter(Boolean).join(' · ');
}

// 12-03：额度是剪辑包从 Codex 会话读的已用比例，只有真剪了条才报；只放百分比加进度条会被当成剩余。
function quotaLine({quotaPercent,quotaAt}:GroupOverview,now:number){
  if(quotaPercent===null||!quotaAt)return <span className="gc-quota">Codex 额度：剪第一条后才有</span>;
  const stale=now-Date.parse(quotaAt)>24*3600_000;
  return <span className={'gc-quota'+(stale?' old':'')} title={stale?'超过 24 小时没更新':undefined}>
    Codex 已用 {quotaPercent}% · {stale?shanghaiDate.format(new Date(quotaAt)).slice(5)+' ':''}{time(quotaAt)} 的</span>;
}

function queueStatus({queue,windows}:GroupOverview,now:number){
  if(!queue)return null;
  const age=now-Date.parse(queue.snapshotAt);
  if(age>queueFreshness)return {text:'中枢 '+Math.floor(age/60_000)+' 分钟没报',className:'gc-warn'};
  if(!windows.length)return null;
  if(queue.queued>0&&windows.every(w=>!w.lastHeartbeatAt||now-Date.parse(w.lastHeartbeatAt)>queueFreshness))
    return {text:'有活没人领',className:'bad-t'};
  if(queue.queued===0&&queue.held===0&&windows.every(w=>w.offline))return {text:'没活 · 停着',className:''};
  return null;
}

async function allIssues(status:Issue['status'],signal:AbortSignal,today:string){
  let next:number|null=0;
  const list:Issue[]=[];
  while(next!==null){
    const query=new URLSearchParams({status,offset:String(next),limit:'200'});
    if(status==='closed')query.set('closedSince',today+'T00:00:00+08:00');
    const result:{nextOffset:number|null;issues:Issue[]}=await api(base+'/issues?'+query,{signal});
    list.push(...result.issues);
    next=result.nextOffset;
  }
  return list;
}

function IssueList({group,issues,today,ready}:{group?:Group;issues:Issue[];today:string;ready:boolean}){
  const rows=group?issues.filter(issue=>issue.group.id===group.id):issues;
  const open=rows.filter(issue=>issue.status==='open').length;
  const closed=rows.filter(issue=>issue.closedAt&&shanghaiDate.format(new Date(issue.closedAt))===today).length;
  return <section className="tks" aria-label={group?group.name+'的问题单':'全部问题单'}>
    <div className="tkt"><b>问题单</b><small>{group?group.name+' · ':''}{ready?
      open+' 张没关'+(closed?' · 今天关了 '+closed+' 张':'')+' · 同一个错只算一张，修好跑通一条自动关':'正在读问题单…'}</small></div>
    <div className="tk tk-head"><span>状态</span><span>组 · 窗口</span><span>哪一条</span><span>哪一步</span>
      <span>出了什么错</span><span>次数</span><span>时间</span><span/></div>
    {rows.map(issue=>{
      const sample=issue.recent[0];
      const names=[...new Set(issue.recent.map(item=>item.window).filter(Boolean))].reverse().join('、');
      const title=sample?.title||sample?.taskId||'—';
      const when=time(issue.firstAt)+(issue.count>1?'～'+time(issue.lastAt):issue.errorCode==='STUCK'&&issue.status==='open'?' 起':'');
      const log=issue.recent.find(item=>item.log?.url)?.log?.url;
      return <div className={'tk '+issue.status} key={issue.id}>
        <span><i className="s">{issue.status==='open'?'没关':'已关'}</i></span>
        <span className="w"><b>{issue.group.name}</b>{names?' · '+names:''}</span>
        <span className="it" title={title}>{title}{issue.count>1?' 等 '+issue.count+' 条':''}</span>
        <span className="step">{issue.stepName??editingSteps[(stepForStage(issue.stage)??0)-1]??'—'}</span>
        <span className="issue-text">{friendlyErrors[issue.errorCode]||issue.firstLine||'剪辑出了问题'} <code>{issue.errorCode}</code></span>
        <span className="n"><b>{issue.count}</b> 次</span><span className="mut issue-time">{when}</span>
        {log?<a className="lnk log" href={log} download>日志</a>:<span className="mut log" title="这张问题单还没有日志包">日志</span>}
        {issue.closedAt&&<span className="cl">{time(issue.closedAt)} {issue.closedBy==='auto'?
          '修好以后，'+(issue.closedWindow||sample?.window||'窗口')+'跑通了一条'+(issue.closedTitle?'（'+issue.closedTitle+'）':'')+'，自动关':
          (issue.closedBy?issue.closedBy+'手动关闭':'已关')}</span>}
      </div>;
    })}
  </section>;
}

async function readHelp(groupId:string|null,status:EditingHelpRequest['status'],signal:AbortSignal){
  let next:number|null=0;
  const list:EditingHelpRequest[]=[];
  while(next!==null){
    const query=new URLSearchParams({status,offset:String(next),limit:'200'});
    if(groupId)query.set('groupId',groupId);
    const result:{nextOffset:number|null;requests:EditingHelpRequest[]}=await api(base+'/help?'+query,{signal});
    list.push(...result.requests);
    next=result.nextOffset;
  }
  return list;
}

type HelpStatus=EditingHelpRequest['status'];

function ReplyHelpToHubButton({request,hasAgent,onReplyHub,onCloseOnly}:{
  request:EditingHelpRequest;
  hasAgent:boolean;
  onReplyHub:(request:EditingHelpRequest,text:string)=>Promise<void>;
  onCloseOnly:(request:EditingHelpRequest,reason:string)=>Promise<void>;
}){
  const [open,setOpen]=useState(false),[text,setText]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const maxLen=hasAgent?1000:editingHelpReasonLimit;
  const trimmed=text.trim();
  const len=[...trimmed].length;
  const invalid=len>maxLen||(hasAgent&&len===0);
  function reset(){setOpen(false);setText('');setError('');}
  async function submit(){
    if(busy||invalid)return;
    setBusy(true);setError('');
    try{
      if(hasAgent)await onReplyHub(request,trimmed);
      else await onCloseOnly(request,trimmed);
      reset();
    }catch(err){setError(errorMessage(err));}
    finally{setBusy(false);}
  }
  if(!open)return <button type="button" className="lnk help-action help-reply-btn" onClick={()=>setOpen(true)}>回复并下发中枢</button>;
  return <span className="editing-help-confirm" role="group" aria-label={`回复 ${request.group.name} 求助`}>
    <b>{hasAgent
      ?`回复 ${request.group.name}（${request.source==='hub'?'中枢':request.window+'窗口'}）并同步关单`
      :`关掉 ${request.group.name} 的这条求助（暂未接入监工）`}</b>
    <small className={hasAgent?'ag-sub':'ag-warn'}>
      {hasAgent
        ?'回复将自动下发写入剪辑电脑中枢反馈，并把前 200 字记为关闭原因。'
        :'该组暂未接入剪辑监工，本次仅按“处理好了”关单，不会自动写入剪辑电脑，请按原方式回复剪辑电脑。'}
    </small>
    <label>{hasAgent?`回复内容（必填，最多 ${maxLen} 字）`:`关闭原因（选填，最多 ${maxLen} 字）`}
      <textarea rows={3} autoFocus value={text} disabled={busy} aria-invalid={len>maxLen}
        placeholder={hasAgent?'写清处理结果或指示，监工会直接追加到中枢反馈…':'选填关闭原因…'}
        onChange={e=>setText(e.target.value)}/>
    </label>
    {len>maxLen&&<small role="alert">已填 {len} 字，请缩到 {maxLen} 字以内</small>}
    {error&&<small role="alert">{error}</small>}
    <span>
      <button type="button" className="btn sm" disabled={busy} onClick={reset}>取消</button>{' '}
      <button type="button" className="btn pri sm" disabled={busy||invalid} onClick={()=>void submit()}>
        {busy?'提交中…':hasAgent?'发送并关单':'确认仅关单'}
      </button>
    </span>
  </span>;
}

function HelpList({group,requests,status,select,close,replyHub,hasAgent}:{group?:Group;requests?:EditingHelpRequest[];status:HelpStatus;
  select:(value:HelpStatus)=>void;close:(request:EditingHelpRequest,reason:string)=>Promise<void>;
  replyHub:(request:EditingHelpRequest,text:string)=>Promise<void>;
  hasAgent:(groupId:string)=>boolean;}){
  return <section className="tks help-list" aria-label={group?group.name+'的求助':'各组求助'}>
    <div className="tkt"><b>各组求助</b><small>{group?group.name+' · ':''}{requests?
      requests.length+(status==='open'?' 条未关闭':' 条已关'):'正在读求助…'}</small>
      <span className="help-status-filter" role="group" aria-label="求助状态">
        <button type="button" aria-pressed={status==='open'} onClick={()=>select('open')}>未关闭</button>
        <button type="button" aria-pressed={status==='closed'} onClick={()=>select('closed')}>已关</button>
      </span></div>
    {!!requests?.length&&<div className="tk tk-head"><span>状态</span><span>组 · 来源</span><span>内容</span>
      <span>标题 · 任务号</span><span>时间</span><span/></div>}
    {requests?.map(request=><div className="tk" key={request.group.id+':'+request.eventId}>
      <span><i className={'s'+(status==='open'&&request.severity==='block'?' bad-t':'')}>{request.severity==='block'?'挡活':'求助'}</i></span>
      <span className="w"><b>{request.group.name}</b> · {request.source==='hub'?'中枢':request.window+'窗口'}</span>
      <span className="issue-text">{request.question||'—'}</span>
      <span className="help-task">{request.title}{request.taskId&&<small>{request.taskId}</small>}</span>
      <span className="mut issue-time">{shanghaiDate.format(new Date(request.at)).slice(5)} {time(request.at)}</span>
      {status==='open'?<span className="help-actions">
        <ReplyHelpToHubButton request={request} hasAgent={hasAgent(request.group.id)}
          onReplyHub={replyHub} onCloseOnly={close}/>
        <CloseEditingHelpButton className="lnk help-action" label="处理好了"
          message={'关掉'+request.group.name+'的这条求助？'} submit={reason=>close(request,reason)}/>
      </span>:
        <span className="cl help-closure"><b>{request.closedBy} 关闭</b>{request.closedAt&&
          ' · '+shanghaiDate.format(new Date(request.closedAt)).slice(5)+' '+time(request.closedAt)}
          <span>{request.reason||'未填写关闭原因'}</span></span>}
    </div>)}
  </section>;
}

function CutLink({path,groupId,className,children}:{path:CutPath;groupId?:string;className?:string;children:React.ReactNode}){
  const href=cutGroupPath(path,groupId),{press,open}=useBuildNavigation();
  return <a href={href} className={className??'lnk company-cut-link'} onPointerDown={press} onClick={e=>{
    if(e.button!==0||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
    e.preventDefault();open(e,href,()=>goPage(href));
  }}>{children}</a>;
}

function HelpEntry({group,labeled}:{group:GroupOverview;labeled?:boolean}){
  return <CutLink path={p.cutHelp} groupId={group.group.id} className={'lnk gc-help'+(group.groupAlerts?.some(a=>a.kind==='help_block')?' bad-t':'')}>
    {labeled?group.group.name+' · ':''}求助 {group.openHelp} 条未关闭</CutLink>;
}

function WindowCard({window:w,paused,flash}:{window:Window;paused:boolean;flash:boolean}){
  const state=windowState(w),busy=state==='run'||state==='stuck'||state==='offline-task',name=windowStep(w);
  const line=busy?clip(w):state==='idle'?'队列空了，有活自己领':w.lastSeenAt?'掉线了':'这台先开 1 个';
  return <div className={'wc '+state+(flash?' flash':'')} aria-label={w.name+'窗口'}>
    {state==='stuck'&&<i className="flag">卡住</i>}
    <div className="wh"><b>{w.name}</b><span>{state==='offline-task'?'拿着活掉线':state==='stuck'?'':busy?(paused||w.paused?'剪完这条就停':'在剪'):
      state==='idle'?'等活':w.lastSeenAt?'掉线':'没开'}</span></div>
    <div className="it" title={busy?line:undefined}>{line||'—'}</div>
    <div className="sbar" aria-label="剪辑进度">{editingSteps.map((step,i)=>
      <i key={step} title={step} className={busy&&w.step?(i+1<w.step?'d':i+1===w.step?'c':''):''}/>)}</div>
    {busy&&w.step&&name&&<div className="sl">第 {w.step} 步 {name} · {state==='stuck'?w.idleMinutes+' 分钟没动':
      w.stepMinutes?w.stepMinutes+' 分钟':'刚开始'}</div>}
  </div>;
}

const dismissedKey=(user:string,id:string)=>'haomai.editing.stall.'+user+'.'+id;
function isDismissed(user:string,id:string){
  try{return sessionStorage.getItem(dismissedKey(user,id))==='1';}catch{return false;}
}

function useCutPoll(read:(signal:AbortSignal)=>Promise<void>){
  const [revision,setRevision]=useState(0),[error,setError]=useState('');
  useEffect(()=>{
    let controller:AbortController|undefined;
    const load=async()=>{
      controller?.abort();
      const request=new AbortController();
      controller=request;
      try{await read(request.signal);if(!request.signal.aborted)setError('');}
      catch(err){if(!request.signal.aborted)setError(errorMessage(err));}
    };
    void load();
    const timer=window.setInterval(load,60_000);
    return ()=>{clearInterval(timer);controller?.abort();};
  },[read,revision]);
  return {error,setError,refresh:()=>setRevision(n=>n+1)};
}

async function readIssues(signal:AbortSignal,today:string){
  const [open,closed]=await Promise.all([allIssues('open',signal,today),allIssues('closed',signal,today)]);
  return [...open,...closed];
}

function IssuesPage({user,initialGroup}:PageProps){
  const snapshots=useCompanySnapshots();
  const [issues,setIssues]=useState<Issue[]>(),[today,setToday]=useState('');
  const read=useCallback(async(signal:AbortSignal)=>{
    const day=shanghaiDate.format(new Date()),rows=await readIssues(signal,day);
    if(signal.aborted)return;
    setIssues(rows);setToday(day);
    snapshots?.editingIssues(rows.filter(row=>row.status==='open').map(row=>row.group));
  },[snapshots]);
  const {error}=useCutPoll(read);
  const group=initialGroup?(issues?.find(row=>row.group.id===initialGroup)?.group??
    {id:initialGroup,name:snapshots?.editingGroupName(initialGroup)??(user.groupId===initialGroup?user.groupName:null)??'所选组'}):undefined;
  const open=issues?.filter(row=>row.status==='open'&&(!group||row.group.id===group.id)).length;
  return <>
    <CompanyPageHead title="问题单" section="剪辑" description="没关的问题单和今天关掉的问题单"
      metric={open!==undefined&&<>没关 <b>{open}</b> 张</>}/>
    <section className="ed-ui cutA" aria-label="剪辑问题单">
      {initialGroup&&<CutLink path={p.cutIssues}>查看全部问题单</CutLink>}
      {error&&<p className="ed-message" role="alert">{error}</p>}
      <IssueList group={group} issues={issues??[]} today={today} ready={!!issues}/>
    </section>
  </>;
}

function HelpPage({user,initialGroup}:PageProps){
  const snapshots=useCompanySnapshots()!;
  const state=useSyncExternalStore(snapshots.subscribe,snapshots.getSnapshot);
  const totals=cutTotals(state.cut,initialGroup);
  const stale=(totals.alerts??[]).filter(({alert})=>alert.kind==='help_stale');
  const [status,setStatus]=useState<HelpStatus>('open');
  const [result,setResult]=useState<{status:HelpStatus;rows:EditingHelpRequest[]}>();
  const [helpNotice,setHelpNotice]=useState('');
  const [groupName,setGroupName]=useState(snapshots.editingGroupName(initialGroup)??(user.groupId===initialGroup?user.groupName:null)??'所选组');
  const read=useCallback(async(signal:AbortSignal)=>{
    snapshots.refresh(['editing']);
    const rows=await readHelp(initialGroup,status,signal);
    if(signal.aborted)return;
    setResult({status,rows});
    if(initialGroup&&rows[0])setGroupName(rows[0].group.name);
  },[initialGroup,snapshots,state.helpRevision,status]);
  const {error}=useCutPoll(read);
  async function close({eventId,group}:EditingHelpRequest,reason:string){
    const query=new URLSearchParams({groupId:group.id});
    await api(base+'/help/'+encodeURIComponent(eventId)+'/close?'+query,{method:'POST',body:{reason}});
    setResult(current=>current?.status==='open'?{status:'open',rows:current.rows.filter(row=>row.eventId!==eventId||row.group.id!==group.id)}:current);
    setHelpNotice(`已关闭 ${group.name} 的求助`);
    snapshots.helpClosed();
  }
  async function replyHub(request:EditingHelpRequest,text:string){
    await api(base+'/groups/'+encodeURIComponent(request.group.id)+'/agent-commands',{
      method:'POST',
      body:{
        kind:'reply_hub',
        payload:{
          text,
          targetWindow:request.source==='window'?request.window:null,
          helpEventId:request.eventId,
        },
      },
    });
    setResult(current=>current?.status==='open'?{status:'open',rows:current.rows.filter(row=>row.eventId!==request.eventId||row.group.id!==request.group.id)}:current);
    setHelpNotice(`已将回复下发至 ${request.group.name} 剪辑中枢并关闭求助`);
    snapshots.helpClosed();
  }
  return <>
    <CompanyPageHead title="各组求助" section="剪辑" description="窗口卡住挡活、或者组里点了求助"
      metric={totals.help!==undefined&&<>没处理 <b>{totals.help}</b> 条（{totals.blocks} 条挡开工）</>}/>
    <section className="ed-ui cutA" aria-label="剪辑求助">
      {initialGroup&&<CutLink path={p.cutHelp}>查看全部求助</CutLink>}
      {error&&<p className="ed-message" role="alert">{error}</p>}
      {helpNotice&&<p className="ag-notice" role="status">{helpNotice}</p>}
      {status==='open'&&stale.map(({group,alert})=><p key={group.id} className="ed-message mut">{group.name} · {alert.text}{' '}
        <CloseStaleEditingHelp group={group} count={alert.count} store={snapshots}/></p>)}
      <HelpList group={initialGroup?{id:initialGroup,name:groupName}:undefined} requests={result?.status===status?result.rows:undefined}
        status={status} select={setStatus} close={close} replyHub={replyHub}
        hasAgent={groupId=>!!state.cut?.agentGroups?.[groupId]}/>
    </section>
  </>;
}

function DeliveryPage({user,initialGroup}:PageProps){
  const snapshots=useCompanySnapshots(),[overview,setOverview]=useState<Overview>();
  const read=useCallback(async(signal:AbortSignal)=>{
    const result=await api<Overview>(base+'/overview',{signal});
    if(signal.aborted)return;
    setOverview(result);
    snapshots?.editing(result);
  },[snapshots]);
  const {error}=useCutPoll(read);
  const groups=overview?.groups??[];
  const selected=user.role==='leader'||!initialGroup?groups[0]:groups.find(row=>row.group.id===initialGroup);
  return <>
    <CompanyPageHead title="交付设置" section="剪辑" description="各组默认交草稿还是成片，也能按人改"/>
    <section className="ed-ui cutA" aria-label="剪辑交付">
      {error&&<p className="ed-message" role="alert">{error}</p>}
      {!overview&&!error&&<p className="ed-message" role="status">正在读剪辑状态…</p>}
      {overview&&groups.length===0&&<p className="ed-message">还没有可设置的组。</p>}
      {groups.length>0&&(user.role==='leader'?<b>{selected?.group.name}</b>:
        <label className="company-cut-group">选择组 <select className="btn sm" value={selected?.group.id??''}
          onChange={e=>goPage(cutGroupPath(p.cutDelivery,e.target.value))}>
          {!selected&&<option value="">请选择可管理的组</option>}
          {groups.map(({group})=><option value={group.id} key={group.id}>{group.name}</option>)}
        </select></label>)}
      {selected&&<EditingDeliverySettings key={selected.group.id} group={selected.group}/>}
    </section>
  </>;
}

function EditingManage({user,initialGroup}:PageProps){
  const snapshots=useCompanySnapshots();
  const [overview,setOverview]=useState<Overview>(),[issues,setIssues]=useState<Issue[]>();
  const [open,setOpen]=useState<string|null>(initialGroup);
  const [dismissed,setDismissed]=useState<string[]>([]);
  const [confirmation,setConfirmation]=useState<EditingConfirmation>(),[busy,setBusy]=useState(false),[dialogError,setDialogError]=useState('');
  const read=useCallback(async(signal:AbortSignal)=>{
    const result=await api<Overview>(base+'/overview',{signal});
    if(signal.aborted)return;
    setOverview(result);
    snapshots?.editing(result);
    if(open&&result.groups.some(row=>row.group.id===open&&row.connected)){
      const rows=await readIssues(signal,shanghaiDate.format(new Date(result.at)));
      if(!signal.aborted)setIssues(rows);
    }
  },[open,snapshots]);
  const {error,setError,refresh}=useCutPoll(read);

  const available=overview?.groups.filter(group=>group.connected)??[];
  const unconnected=overview?.groups.filter(group=>!group.connected)??[];
  const selected=overview?.groups.find(group=>group.group.id===open);
  const groupDetail=useRef<HTMLDivElement>(null),scrolled=useRef(false);
  const selectedId=selected?.group.id;
  useEffect(()=>{
    if(!initialGroup||initialGroup!==selectedId||scrolled.current)return;
    scrolled.current=true;
    groupDetail.current?.scrollIntoView({block:'start',behavior:'instant'});
  },[initialGroup,selectedId]);
  const missing=unconnected.length;
  const today=overview?shanghaiDate.format(new Date(overview.at)):'';
  const overviewAt=overview?Date.parse(overview.at):0;
  const alerts=(overview?.groups.flatMap(group=>group.alerts.map(alert=>({...alert,group:group.group})))??[])
    .filter(alert=>!dismissed.includes(alert.id)&&!isDismissed(user.id,alert.id))
    .sort((a,b)=>(b.at??'').localeCompare(a.at??''));
  const alert=alerts[0];
  const dismiss=()=>{
    if(!alert)return;
    try{sessionStorage.setItem(dismissedKey(user.id,alert.id),'1');}catch{/* Keep it dismissed on this page. */}
    setDismissed(ids=>[...ids,alert.id]);
  };
  const toggle=(id:string)=>{
    setIssues(undefined);
    setOpen(old=>old===id?null:id);
  };
  const groupPath=(id:string)=>base+'/groups/'+encodeURIComponent(id);
  async function mutate(action:()=>Promise<unknown>){
    await action();
    refresh();
  }
  function action(group:GroupOverview,type:'pause'|'rollback'){
    const {name,id}=group.group,n=group.windows.length,b=group.inFlight;
    setDialogError('');
    if(type==='pause'){
      setConfirmation({title:'让'+name+'暂停？',message:
        n+' 个窗口剪完手上这条就停，不领新活。'+(b?'已经在剪的 '+b+' 条照样剪完、交件。':'')+'点“继续”就接着剪。',
        yes:'暂停',apply:()=>mutate(()=>api(groupPath(id)+'/control',{method:'PATCH',body:{paused:true}}))});
    }else{
      const previous=group.pack.previousVersion;
      if(!previous)return;
      setConfirmation({title:'让'+name+'退回 '+previous+'？',message:
        (b?'等手上 '+b+' 条剪完，':'')+n+' 个窗口一起换回 '+previous+'，换好接着剪。'+
        (group.pack.version?group.pack.version+' 出的问题单留着，修好再推。':''),
        yes:'退回',apply:()=>mutate(()=>api(groupPath(id)+'/packs',{method:'PUT',body:{rollback:'start',app:previous}}))});
    }
  }
  async function apply(task:()=>Promise<void>,inDialog=false){
    if(busy)return;
    setBusy(true);
    if(inDialog)setDialogError('');else setError('');
    try{await task();if(inDialog)setConfirmation(undefined);}
    catch(err){if(inDialog)setDialogError(errorMessage(err));else setError(errorMessage(err));}
    finally{setBusy(false);}
  }

  return <>
    <CompanyPageHead title="各组剪辑" section="剪辑" description="今天 0 点到现在 · 1 分钟一更新">
      {editingNavigation()&&<button type="button" data-perf="nav-editing" onClick={goEditing}>打开剪辑工作台</button>}
    </CompanyPageHead>
    <section className="ed-ui cutA" aria-label="剪辑">
    <div className="cA-row">{available.map((group,i)=>{
      const stuck=group.windows.filter(window=>window.stuck),paused=group.control.paused,rollback=group.pack.rollback;
      const rootAlerts=primaryGroupAlerts(group.groupAlerts);
      const hasRedAlert=rootAlerts.some(a=>a.tone==='red');
      const agent=group.agent;
      const highlighted=alert?.group.id===group.group.id;
      const status=queueStatus(group,overviewAt);
      return <div key={group.group.id} className={'gcard'+(stuck.length||hasRedAlert?' stuck':'')+
        (open===group.group.id?' on':'')+(highlighted?' flash':'')} style={stagger(i)}>
        <button type="button" className="gc-main" aria-expanded={open===group.group.id} onClick={()=>toggle(group.group.id)}>
          <span className="gc-t"><b>{group.group.name}</b>{group.pilotTarget&&<em className="tag">试点</em>}
            {agent?.machines.length
              ?<em className={'ag-tag '+(agent.onlineCount>0?'ok':'bad')}>
                {agent.onlineCount>0?(agent.machines.length>1?`监工在线 ${agent.onlineCount}/${agent.machines.length}`:'监工在线'):'监工失联'}
              </em>
              :agent&&agent.keyCount>0?<em className="ag-tag">等监工上线</em>:null}
            <span className="sp"/>
            {paused?'暂停了 · 剪完手上的就停':status?<span className={status.className}>{status.text}</span>:<>
              {group.editing>0&&<i className="ed-live" aria-hidden="true"/>}
              {group.editing} 个在剪{group.waiting?' · '+group.waiting+' 个空闲窗口':''}</>}</span>
          <span className="gc-n"><b className="big">{group.today.done}</b><span className="u">{group.pilotTarget?'/ '+group.pilotTarget+' 条剪好':'条剪好'}</span>
            <span className="kv">没剪成 <b className={group.today.failed?'bad-t':''}>{group.today.failed}</b></span>
            <span className="kv">卡住 <b className={stuck.length?'bad-t':''}>{stuck.length}</b></span></span>
          <span className="w8">{group.windows.map((w,j)=>{
            const status=windowState(w),highlight=highlighted&&alert.window===w.name;
            const title=[w.name,w.offlineWithTask?'拿着活掉线':'',clip(w),windowStep(w)].filter(Boolean).join(' · ');
            return <i key={w.code} title={title} className={(status==='run'&&(paused||w.paused)?'pause':status)+(highlight?' flash':'')}
              style={stagger(j)}>{w.name}</i>;
          })}</span>
          {rootAlerts.length>0&&<span className={'gc-al'+(hasRedAlert?'':' warn')}>
            {rootAlerts.map(item=><span key={item.kind}>{item.text}</span>)}
          </span>}
          {stuck.length>0&&<span className="gc-al">{stuck.map(w=><span key={w.code}>{w.name} {w.idleMinutes} 分钟没动{clip(w)?' · '+clip(w):''}
            {windowStep(w)?' · '+windowStep(w):''}</span>)}</span>}
          <span className="gc-f"><span className="gc-queue">{queueLine(group.queue)}</span>
            {group.hub&&<HubLine hub={group.hub} now={overviewAt}/>}
            {rollback?<><span className="ver">{rollback.from} → {rollback.to}</span><span>等剪完退回</span></>:
            group.pack.version&&<span className="ver">{group.pack.version}</span>}
            {quotaLine(group,overviewAt)}</span>
        </button>
        {group.openIssues>0&&<CutLink path={p.cutIssues} groupId={group.group.id} className="lnk gc-help">本组问题单 {group.openIssues} 张没关</CutLink>}
        {group.openHelp>0&&<HelpEntry group={group}/>}
      </div>;
    })}
      {missing>0&&<div className="gcard ed-unconnected">
        {/* 组长只看得到自己组：直接说“本组”，不说“一个组” */}
        <span>{user.role==='leader'&&!available.length&&missing===1?'本组还没接剪辑电脑':(available.length?'另外':'')+(words[missing]??missing)+'个组还没接剪辑电脑'}</span>
        {user.role==='leader'&&missing===1?<span className="ag-unconn-acts">
          <button type="button" className="btn sm" onClick={()=>toggle(unconnected[0].group.id)}>接入剪辑监工</button>
          <CutLink path={p.cutDelivery} groupId={unconnected[0].group.id}>设置交付</CutLink>
        </span>:
          <span className="ag-unconn-acts">
            <select className="btn sm" aria-label="选组接入剪辑监工" value=""
              onChange={e=>{if(e.target.value)setOpen(e.target.value);}}>
              <option value="">选组接入监工</option>
              {unconnected.map(row=><option key={row.group.id} value={row.group.id}>{row.group.name}</option>)}
            </select>
            <select className="btn sm" aria-label="未接剪辑电脑的组" value=""
              onChange={e=>goPage(cutGroupPath(p.cutDelivery,e.target.value))}>
              <option value="">选组设置交付</option>
              {unconnected.map(row=><option key={row.group.id} value={row.group.id}>{row.group.name}</option>)}
            </select>
          </span>}
        {unconnected.filter(group=>group.openIssues>0).map(({group,openIssues})=>
          <CutLink key={group.id} path={p.cutIssues} groupId={group.id} className="lnk gc-help">{group.name} · 本组问题单 {openIssues} 张没关</CutLink>)}
        {unconnected.filter(group=>group.openHelp>0).map(group=><HelpEntry key={group.group.id} group={group} labeled/>)}
      </div>}
    </div>
    {error&&<p className="ed-message" role="alert">{error}</p>}
    {!overview&&!error&&<p className="ed-message" role="status">正在读剪辑状态…</p>}
    {selected&&<div className="cdr" ref={groupDetail}>
      {selected.connected?<div className="gd-h"><b>{selected.group.name} · 剪辑电脑</b>
        <small>{[selected.windows.length+' 个窗口',selected.pack.version?'剪辑包 '+selected.pack.version+atVersion(selected.pack.appliedAt):null,
          '近 24 小时 '+selected.done24h+' 条',selected.pilotTarget?'试点 '+selected.pilotTarget+' 条':null].filter(Boolean).join(' · ')}</small>
        <span className="sp"/>
        {selected.control.paused?<button className="btn sm" disabled={busy} onClick={()=>void apply(()=>mutate(()=>
          api(groupPath(selected.group.id)+'/control',{method:'PATCH',body:{paused:false}})))}>继续</button>:
          <button className="btn sm" disabled={busy} onClick={()=>action(selected,'pause')}>暂停这个组</button>}
        {selected.pack.rollback?<span className="pend">等剪完退回 {selected.pack.rollback.to} · <button className="lnk" disabled={busy}
          onClick={()=>void apply(()=>mutate(()=>api(groupPath(selected.group.id)+'/packs',{method:'PUT',body:{rollback:'cancel'}})))}>不退了</button></span>:
          selected.pack.previousVersion&&<button className="btn sm" disabled={busy} onClick={()=>action(selected,'rollback')}>
            退回上一版 {selected.pack.previousVersion}</button>}
      </div>:<div className="gd-h"><b>{selected.group.name} · 剪辑接入与交付</b></div>}
      <CutLink path={p.cutDelivery} groupId={selected.group.id}>本组交付设置</CutLink>
      <EditingAgentPanel group={selected.group} agent={selected.agent} groupAlerts={selected.groupAlerts??[]} onMutate={refresh}/>
      {selected.connected&&<>
        <div className="wgrid">{selected.windows.map(w=><WindowCard key={w.code} window={w} paused={selected.control.paused}
          flash={alert?.group.id===selected.group.id&&alert.window===w.name}/>)}</div>
        <CutLink path={p.cutIssues} groupId={selected.group.id}>查看本组问题单</CutLink>
        <IssueList group={selected.group} issues={issues??[]} today={today} ready={!!issues}/>
      </>}
    </div>}
    {alert&&<div key={alert.id} className="wtoast" role="status">
      <div className="ap">好麦 · 剪辑提醒</div><button className="x" aria-label="收起剪辑提醒" onClick={dismiss}>×</button>
      <b>{alert.group.name} {alert.window}窗口 30 分钟没进展</b>
      <p>{[alert.title,alert.step?'第 '+alert.step+' 步 '+(alert.stepName??''):alert.stepName].filter(Boolean).join(' · ')}</p>
      <p>已提醒{alert.leaders.length?'组长'+alert.leaders.join('、')+'和':''}管理员，问题单自动开了一张。</p>
    </div>}
    {confirmation&&<EditingDialog confirmation={confirmation} busy={busy} error={dialogError} close={()=>setConfirmation(undefined)}
      confirm={()=>void apply(confirmation.apply,true)}/>}
    </section>
  </>;
}
