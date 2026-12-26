import {useCallback,useEffect,useId,useRef,useState} from 'react';
import type {EditingGroupAlert} from '../../../server/modules/editing/editing-dist-alerts';
import {
  EDITING_AGENT_PACK_DISK_LOW_BYTES,
  type EditingAgentCommandItem,
  type EditingAgentCommandKind,
  type EditingAgentGroupOverview,
  type EditingAgentKeyCreated,
  type EditingAgentKeyItem,
  type EditingAgentMachineOverview,
} from '../../../shared/editing/editing-agent';
import {api,copyText,downloadPostFile} from '../../utils/api';
import {shanghaiDate,shanghaiTime} from '../../utils/editing-dist-health';

const base='/editing/dist';

const commandLabels:Record<EditingAgentCommandKind,string>={
  fetch_diag:'拉取现场诊断',
  reply_hub:'给中枢发回复',
  repair_codex_approval:'一键修审批',
  clear_outbox_deadletter:'清理死信',
  unlock_upgrade:'解锁换版',
};

const statusLabels:Record<EditingAgentCommandItem['status'],string>={
  pending:'等待机台拉取',
  delivered:'机台执行中',
  done:'已完成',
  failed:'执行失败',
  expired:'已过期',
};

const automationLabels:Record<string,string>={
  ACTIVE:'正常',
  PAUSED:'暂停',
  MISSING:'缺失',
  UNKNOWN:'未知',
};

const formatDateTime=(at:string|null)=>{
  if(!at)return '—';
  const d=new Date(at);
  if(Number.isNaN(d.getTime()))return at;
  return shanghaiDate.format(d).slice(5)+' '+shanghaiTime.format(d);
};

const formatTime=(at:string|null)=>{
  if(!at)return '—';
  const d=new Date(at);
  if(Number.isNaN(d.getTime()))return at;
  return shanghaiTime.format(d);
};

const formatGiB=(bytes:number|null|undefined)=>
  typeof bytes==='number'&&Number.isFinite(bytes)?(bytes/1024**3).toFixed(1)+' G':'未读到';

const psSingleQuote=(value:string)=>value.replaceAll("'","''");
const buildInstallCommand=(created:EditingAgentKeyCreated)=>
  `powershell -NoProfile -ExecutionPolicy Bypass -File '.\\scripts\\install-agent.ps1' -ServerOrigin '${psSingleQuote(created.serverOrigin)}' -Token '${psSingleQuote(created.token)}'`;

const errorMessage=(error:unknown)=>error instanceof Error?error.message:'操作没完成，请再试一次。';

function formatBlockValue(value:unknown){
  if(value===null||value===undefined)return '';
  if(typeof value==='string')return value;
  if(Array.isArray(value)){
    if(!value.length)return '';
    if(value.every(item=>typeof item==='string'))return value.join('\n');
  }
  try{return JSON.stringify(value,null,2);}catch{return String(value);}
}

function CommandResultDialog({command,onClose}:{command:EditingAgentCommandItem;onClose:()=>void}){
  const dialogRef=useRef<HTMLDialogElement>(null),titleId=useId();
  const [copied,setCopied]=useState(false);
  useEffect(()=>{
    const el=dialogRef.current;
    el?.showModal();
    return ()=>el?.close();
  },[]);

  const result=command.result;
  const files=result&&typeof result.files==='object'&&result.files!==null
    ?(result.files as Record<string,unknown>):null;
  const isDiag=command.kind==='fetch_diag'&&files!==null;
  const sections=isDiag?[
    {key:'hubTodo',title:'中枢待办',text:formatBlockValue(files.hubTodo)},
    {key:'hubFeedbackTail',title:'最近中枢反馈',text:formatBlockValue(files.hubFeedbackTail)},
    {key:'checkpoints',title:'各窗口断点',text:formatBlockValue(files.checkpoints)},
    {key:'automations',title:'Codex 心跳配置',text:formatBlockValue(files.automations)},
    {key:'codexErrors',title:'Codex 近期错误',text:formatBlockValue(files.codexErrors)},
    {key:'outboxDeadLetterTail',title:'好麦死信原文（已脱敏）',text:formatBlockValue(files.outboxDeadLetterTail)},
    {key:'outboxReportErrorsTail',title:'好麦上报错误日志',text:formatBlockValue(files.outboxReportErrorsTail)},
    {key:'controlJson',title:'控制与组配置',text:formatBlockValue({controlJson:files.controlJson??null,groupJsonSummary:files.groupJsonSummary??null})},
  ]:[];

  async function copyAll(){
    try{
      await copyText(JSON.stringify(result??{status:command.status,errorText:command.errorText},null,2));
      setCopied(true);
      window.setTimeout(()=>setCopied(false),2200);
    }catch{/* Ignore clipboard denial */}
  }

  return <dialog ref={dialogRef} className="dlg ag-diag-dlg" aria-labelledby={titleId}
    onCancel={e=>{e.preventDefault();onClose();}}
    onClick={e=>{if(e.target===e.currentTarget){
      const {left,right,top,bottom}=e.currentTarget.getBoundingClientRect();
      if(e.clientX<left||e.clientX>right||e.clientY<top||e.clientY>bottom)onClose();
    }}}>
    <div className="ag-dlg-head">
      <div>
        <h3 id={titleId}>{commandLabels[command.kind]} · 执行结果</h3>
        <small className="ag-sub">{statusLabels[command.status]} · {formatDateTime(command.completedAt??command.createdAt)}
          {command.machineId?` · ${command.machineId}`:''}</small>
      </div>
      <div className="ag-dlg-tools">
        <button type="button" className="btn sm" onClick={()=>void copyAll()}>{copied?'已复制 JSON':'复制结果'}</button>
        <button type="button" className="btn sm" onClick={onClose}>关闭</button>
      </div>
    </div>
    {command.errorText&&<p className="ag-err" role="alert">错误信息：{command.errorText}</p>}
    {isDiag&&result&&typeof result.summary==='string'&&result.summary&&<div className="ag-diag-summary">
      <b>现场汇总：</b><span>{result.summary}</span>
      {typeof result.collectedAt==='string'&&<small>采集于 {formatDateTime(result.collectedAt)}</small>}
    </div>}
    <div className="ag-diag-body">
      {isDiag?sections.map(sec=><details key={sec.key} className="ag-diag-sec" open={sec.key==='hubTodo'||sec.key==='codexErrors'||sec.key==='outboxDeadLetterTail'}>
        <summary>{sec.title}{sec.text?'':'（空）'}</summary>
        <pre className="ag-pre">{sec.text||'暂无内容'}</pre>
      </details>):<pre className="ag-pre">{formatBlockValue(result) || '无返回详情'}</pre>}
    </div>
  </dialog>;
}

function MachineDetailCard({machine}:{machine:EditingAgentMachineOverview}){
  const {snapshot:s}=machine;
  const disks=s.disks;
  const packFree=disks?.packFreeBytes;
  const diskLow=typeof packFree==='number'&&packFree<EDITING_AGENT_PACK_DISK_LOW_BYTES;
  const queueRoots=s.share?.queueRoots??[];
  const hubDir=s.share?.hubDir??null;
  const codex=s.codex;
  const host=s.haomaiHost;
  const rogues=s.roguePacks??[];
  const quotaPct=codex?.quotaUsedPercent;
  const quotaBad=codex?.quotaExhausted===true||(typeof quotaPct==='number'&&quotaPct>=99);
  const approvalBad=(codex?.recentApprovalDenied??0)>0||codex?.approvalConfigured===false;
  const httpBad=(codex?.recentHttpErrors??0)>=2;
  const deadLines=host?.outboxDeadLetterLines??0;
  const upgradeStuck=host?.controlSource==='upgrade'&&host?.controlPaused===true&&(host?.upgradeStuckMinutes??0)>=30;
  const resSummary=s.resVersions?Object.entries(s.resVersions).filter(([,v])=>v).map(([k,v])=>`${k} ${v}`).join(' · '):'';
  const unanswered=s.hub?.unansweredQuestions??[];
  const todos=s.hub?.recentTodos??[];

  return <div className={'ag-machine'+(machine.online?'':' off')}>
    <div className="ag-m-head">
      <span className={'ag-pill '+(machine.online?'ok':'bad')}>
        {machine.online?'监工在线':`失联 ${Math.max(1,machine.offlineMinutes)} 分钟`}
      </span>
      <b>{machine.hostName}</b>
      <small className="ag-sub">{machine.machineId} · HmAgent v{machine.agentVersion}</small>
      <span className="sp"/>
      <small className="ag-sub" title={`机台时间 ${formatDateTime(machine.reportedAt)}`}>
        最近心跳 {formatDateTime(machine.receivedAt)}
      </small>
    </div>

    <div className="ag-grid">
      <div className="ag-box">
        <div className="ag-box-t">剪辑包与磁盘</div>
        <div className="ag-kv"><span>包版本</span><b>{s.appVersion??'未读到'}</b></div>
        {resSummary&&<div className="ag-small">{resSummary}</div>}
        <div className="ag-kv"><span>剪辑盘余量</span><b className={diskLow?'bad-t':''}>{formatGiB(packFree)}</b></div>
        <div className="ag-kv"><span>系统盘余量</span><span>{formatGiB(disks?.systemFreeBytes)}</span></div>
        {s.packRoot&&<div className="ag-small ag-path" title={s.packRoot}>{s.packRoot}</div>}
      </div>

      <div className="ag-box">
        <div className="ag-box-t">共享盘连通</div>
        {queueRoots.length===0&&!hubDir&&<div className="ag-small">未探测到共享盘配置</div>}
        {queueRoots.map((q,idx)=><div key={idx} className="ag-share-row">
          <b className={q.reachable?'':'bad-t'}>{q.reachable?'队列正常':'队列断联'}</b>
          <span className="ag-small">{q.reachable?(q.latencyMs!=null?`${Math.round(q.latencyMs)} ms`:'连通'):(q.error||'无法访问')}</span>
          <div className="ag-small ag-path" title={q.path}>{q.path}</div>
        </div>)}
        {hubDir&&<div className="ag-share-row">
          <b className={hubDir.reachable?'':'bad-t'}>{hubDir.reachable?'中枢正常':'中枢断联'}</b>
          <span className="ag-small">{hubDir.reachable?(hubDir.latencyMs!=null?`${Math.round(hubDir.latencyMs)} ms`:'连通'):(hubDir.error||'无法访问')}</span>
          <div className="ag-small ag-path" title={hubDir.path}>{hubDir.path}</div>
        </div>}
      </div>

      <div className="ag-box">
        <div className="ag-box-t">Codex 与心跳</div>
        {!codex?<div className="ag-small">未读到 Codex 状态</div>:<>
          <div className="ag-kv"><span>Codex 进程</span><b className={codex.processRunning===false?'bad-t':''}>
            {codex.processRunning===true?'运行中':codex.processRunning===false?'未运行':'未知'}
          </b></div>
          <div className="ag-kv"><span>心跳审批</span><b className={approvalBad?'bad-t':''}>
            {codex.approvalConfigured===false?'未完整放行':(codex.recentApprovalDenied>0?`近 2h 拒 ${codex.recentApprovalDenied} 次`:'正常')}
          </b></div>
          {codex.missingApprovalTools.length>0&&<div className="ag-small bad-t">缺审批：{codex.missingApprovalTools.join('、')}</div>}
          <div className="ag-kv"><span>Codex 额度</span><b className={quotaBad?'bad-t':''}>
            {quotaPct!=null?`已用 ${Math.round(quotaPct)}%`:'未知'}
          </b></div>
          <div className="ag-kv"><span>近 2h HTTP 异常</span><b className={httpBad?'bad-t':''}>
            {codex.recentHttpErrors} 次
          </b></div>
          {(codex.hubAutomation||codex.windows.length>0)&&<div className="ag-chips">
            {codex.hubAutomation&&<i className={'ag-chip '+(codex.hubAutomation.status==='ACTIVE'?'ok':'bad')}
              title={`中枢心跳：${codex.hubAutomation.status}${codex.hubAutomation.lastActivityAt?' · '+formatTime(codex.hubAutomation.lastActivityAt):''}`}>
              中枢:{automationLabels[codex.hubAutomation.status]??codex.hubAutomation.status}
            </i>}
            {codex.windows.map(w=><i key={w.name}
              className={'ag-chip '+(w.automationStatus==='ACTIVE'&&!w.lastIssue?'ok':'bad')}
              title={[w.name+'窗口',automationLabels[w.automationStatus]??w.automationStatus,
                w.checkpointBusy?`在剪 ${w.checkpointTaskId??''} ${w.checkpointStage??''}`.trim():'空闲',
                w.lastIssue??''].filter(Boolean).join(' · ')}>
              {w.name}:{automationLabels[w.automationStatus]??w.automationStatus}
            </i>)}
          </div>}
          {codex.lastErrorSnippet&&<div className="ag-small bad-t" title={codex.lastErrorSnippet}>最近报错：{codex.lastErrorSnippet}</div>}
        </>}
      </div>

      <div className="ag-box">
        <div className="ag-box-t">好麦上报与旧包</div>
        {!host?<div className="ag-small">未读到好麦宿主状态</div>:<>
          <div className="ag-kv"><span>好麦客户端</span><b className={host.running===false?'ag-warn':''}>
            {host.running===true?'运行中':host.running===false?'未运行':'未知'}
          </b></div>
          <div className="ag-kv"><span>Outbox 上报</span><b className={deadLines>0?'ag-warn':''}>
            待发 {host.outboxPendingLines??0} · 死信 {deadLines}
          </b></div>
          {host.lastDeadLetterReason&&<div className="ag-small ag-warn">死信原因：{host.lastDeadLetterReason}</div>}
          <div className="ag-kv"><span>领活控制</span><b className={upgradeStuck?'bad-t':host.controlPaused?'ag-warn':''}>
            {host.controlPaused?`暂停（${host.controlSource==='upgrade'?'换版':host.controlSource||'手动'}${host.upgradeStuckMinutes!=null?` · ${Math.floor(host.upgradeStuckMinutes)} 分钟`:''}）`:'正常'}
          </b></div>
        </>}
        {rogues.length>0?<div className="ag-rogue">
          <b className="bad-t">检测到 {rogues.length} 处旧包混跑：</b>
          {rogues.map((r,idx)=><div key={idx} className="ag-small bad-t">
            {r.path}{r.version?` (${r.version})`:''}{r.reason?` · ${r.reason}`:''}
          </div>)}
        </div>:<div className="ag-small">未发现旧包混跑</div>}
      </div>
    </div>

    {(unanswered.length>0||todos.length>0)&&<div className="ag-hub-strip">
      {unanswered.length>0&&<div>
        <b className="bad-t">中枢未答提问（{unanswered.length}）：</b>
        {unanswered.slice(0,4).map((q,idx)=><span key={idx} className="ag-hub-item">
          {q.window}（{formatTime(q.since??null)}）{q.excerpt?`：${q.excerpt}`:''}
        </span>)}
      </div>}
      {todos.length>0&&<div>
        <b>中枢待办（近 {todos.length} 条）：</b>
        {todos.slice(0,3).map((t,idx)=><span key={idx} className="ag-hub-item">
          {t.tag?`[${t.tag}] `:''}{t.line}
        </span>)}
      </div>}
    </div>}
  </div>;
}

export function EditingAgentPanel({group,agent,groupAlerts,onMutate}:{
  group:{id:string;name:string};
  agent:EditingAgentGroupOverview|null|undefined;
  groupAlerts:EditingGroupAlert[];
  onMutate:()=>void;
}){
  const machines=agent?.machines??[];
  const hasMachines=machines.length>0;
  const [selectedMachine,setSelectedMachine]=useState<string>('');
  const [downloadedPkg,setDownloadedPkg]=useState<{filename:string;keyPrefix:string}|null>(null);
  const [createdKey,setCreatedKey]=useState<EditingAgentKeyCreated|null>(null);
  const [copiedCmd,setCopiedCmd]=useState(false);
  const [copiedToken,setCopiedToken]=useState(false);
  const [showKeys,setShowKeys]=useState(false);
  const [keys,setKeys]=useState<EditingAgentKeyItem[]|null>(null);
  const [keysLoading,setKeysLoading]=useState(false);
  const [commands,setCommands]=useState<EditingAgentCommandItem[]|null>(null);
  const [showReply,setShowReply]=useState(false);
  const [replyWindow,setReplyWindow]=useState('');
  const [replyText,setReplyText]=useState('');
  const [busyAction,setBusyAction]=useState<string>('');
  const [notice,setNotice]=useState<string>('');
  const [error,setError]=useState<string>('');
  const [pollingCmd,setPollingCmd]=useState<{id:string;kind:EditingAgentCommandKind}|null>(null);
  const [viewingCmd,setViewingCmd]=useState<EditingAgentCommandItem|null>(null);
  const [confirmKind,setConfirmKind]=useState<'repair_codex_approval'|'clear_outbox_deadletter'|'unlock_upgrade'|null>(null);

  const groupPath=base+'/groups/'+encodeURIComponent(group.id);
  const alertKinds=new Set(groupAlerts.map(a=>a.kind));
  const targetMachineId=selectedMachine&&machines.some(m=>m.machineId===selectedMachine)
    ?selectedMachine:(machines.length===1?machines[0].machineId:'');

  const loadKeys=useCallback(async()=>{
    setKeysLoading(true);
    try{
      const res=await api<{keys:EditingAgentKeyItem[]}>(groupPath+'/agent-keys');
      setKeys(res.keys);
    }catch(err){setError(errorMessage(err));}
    finally{setKeysLoading(false);}
  },[groupPath]);

  const loadCommands=useCallback(async()=>{
    try{
      const res=await api<{commands:EditingAgentCommandItem[]}>(groupPath+'/agent-commands?limit=15');
      setCommands(res.commands);
    }catch(err){setError(errorMessage(err));}
  },[groupPath]);

  useEffect(()=>{
    setDownloadedPkg(null);
    setCreatedKey(null);
    setShowKeys(false);
    setKeys(null);
    setCommands(null);
    setShowReply(false);
    setPollingCmd(null);
    setViewingCmd(null);
    setConfirmKind(null);
    setNotice('');
    setError('');
    setSelectedMachine('');
  },[group.id]);

  // Only auto-load recent commands when this group actually has bound agent machines
  // so legacy groups without HmAgent keep exact minimal overview request behavior.
  useEffect(()=>{
    if(!hasMachines)return;
    void loadCommands();
  },[hasMachines,loadCommands]);

  useEffect(()=>{
    if(!pollingCmd)return;
    let active=true;
    let ticks=0;
    const check=async()=>{
      ticks++;
      try{
        const detail=await api<EditingAgentCommandItem>(groupPath+'/agent-commands/'+encodeURIComponent(pollingCmd.id));
        if(!active)return;
        if(detail.status==='done'||detail.status==='failed'||detail.status==='expired'){
          setPollingCmd(null);
          void loadCommands();
          onMutate();
          if(detail.status==='done'){
            setNotice(`${commandLabels[detail.kind]}已完成`);
            if(detail.kind==='fetch_diag'||detail.result){
              setViewingCmd(detail);
            }
          }else{
            setError(`${commandLabels[detail.kind]}${detail.status==='expired'?'已过期':'失败'}${detail.errorText?'：'+detail.errorText:''}`);
          }
          return;
        }
        if(ticks>=30){
          setPollingCmd(null);
          setNotice(`${commandLabels[pollingCmd.kind]}已下发，剪辑电脑尚未回传，可稍后在下方指令记录点“查看结果”`);
          void loadCommands();
        }
      }catch(err){
        if(!active)return;
        setPollingCmd(null);
        setError(errorMessage(err));
      }
    };
    const timer=window.setInterval(()=>void check(),3000);
    return ()=>{active=false;clearInterval(timer);};
  },[groupPath,loadCommands,onMutate,pollingCmd]);

  async function downloadInstaller(){
    if(busyAction)return;
    setBusyAction('installer');setError('');setNotice('');
    try{
      const safeName=group.name.replace(/[\\/:*?"<>|]/g,'_')||group.id;
      const fallback=`好麦剪辑监工_${safeName}_双击安装.zip`;
      const result=await downloadPostFile(groupPath+'/agent-installer',{},fallback);
      const keyPrefix=result.headers.get('x-hm-agent-key-prefix')||'';
      setDownloadedPkg({filename:result.filename,keyPrefix});
      onMutate();
      if(showKeys)void loadKeys();
    }catch(err){setError(errorMessage(err));}
    finally{setBusyAction('');}
  }

  async function issueKey(){
    if(busyAction)return;
    setBusyAction('key');setError('');setNotice('');
    try{
      const created=await api<EditingAgentKeyCreated>(groupPath+'/agent-keys',{method:'POST',body:{}});
      setCreatedKey(created);
      setCopiedCmd(false);setCopiedToken(false);
      onMutate();
      if(showKeys)void loadKeys();
    }catch(err){setError(errorMessage(err));}
    finally{setBusyAction('');}
  }

  async function revokeKey(keyId:string){
    if(busyAction)return;
    setBusyAction('revoke:'+keyId);setError('');setNotice('');
    try{
      await api(groupPath+'/agent-keys/'+encodeURIComponent(keyId)+'/revoke',{method:'POST',body:{}});
      setNotice('密钥已吊销，使用该密钥的监工将在下次心跳失效');
      await loadKeys();
      onMutate();
    }catch(err){setError(errorMessage(err));}
    finally{setBusyAction('');}
  }

  async function dispatchCommand(kind:EditingAgentCommandKind,payload?:Record<string,unknown>){
    if(busyAction)return;
    setBusyAction(kind);setError('');setNotice('');setConfirmKind(null);
    try{
      const created=await api<{id:string;kind:EditingAgentCommandKind}>(groupPath+'/agent-commands',{
        method:'POST',
        body:{machineId:targetMachineId||null,kind,payload:payload??{}},
      });
      setPollingCmd({id:created.id,kind:created.kind});
      setNotice(`已下发“${commandLabels[kind]}”，正在等剪辑电脑回传…`);
      void loadCommands();
      onMutate();
      if(kind==='reply_hub'){
        setReplyText('');
        setReplyWindow('');
        setShowReply(false);
      }
    }catch(err){setError(errorMessage(err));}
    finally{setBusyAction('');}
  }

  async function copyInstall(){
    if(!createdKey)return;
    try{
      await copyText(buildInstallCommand(createdKey));
      setCopiedCmd(true);
      window.setTimeout(()=>setCopiedCmd(false),2500);
    }catch(err){setError(errorMessage(err));}
  }

  async function copyRawToken(){
    if(!createdKey)return;
    try{
      await copyText(createdKey.token);
      setCopiedToken(true);
      window.setTimeout(()=>setCopiedToken(false),2500);
    }catch(err){setError(errorMessage(err));}
  }

  const windowOptions=[...new Set(machines.flatMap(m=>m.snapshot.codex?.windows.map(w=>w.name)??[]))];
  const replyChars=[...replyText.trim()].length;

  return <section className="ag-panel" aria-label={group.name+'剪辑监工与远程处置'}>
    <div className="ag-head">
      <div className="ag-head-title">
        <b>剪辑监工与远程处置</b>
        <small className="ag-sub">
          {hasMachines
            ?`${agent!.onlineCount}/${machines.length} 台在线 · ${agent!.keyCount} 把有效密钥`+(agent!.pendingCommands?` · ${agent!.pendingCommands} 条指令待执行`:'')
            :agent&&agent.keyCount>0?`已发 ${agent.keyCount} 把密钥，等剪辑电脑首次上报`:'还没绑定独立监工，安装后断网重启也能直看机台真相'}
        </small>
      </div>
      <div className="ag-head-btns">
        <button type="button" className="btn pri sm" disabled={!!busyAction} onClick={()=>void downloadInstaller()}>
          {busyAction==='installer'?'正在打包下载…':'下载一键安装包（双击即装）'}
        </button>
        <button type="button" className="btn sm" disabled={!!busyAction} onClick={()=>void issueKey()}>
          {busyAction==='key'?'正在签发…':'命令行安装（备用）'}
        </button>
        <button type="button" className="btn sm" onClick={()=>{
          const next=!showKeys;
          setShowKeys(next);
          if(next&&!keys)void loadKeys();
        }}>
          {showKeys?'收起密钥':'管理密钥'+(agent?.keyCount?` (${agent.keyCount})`:'')}
        </button>
      </div>
    </div>

    {downloadedPkg&&<div className="ag-install-box" role="region" aria-label="一键安装包使用说明">
      <div className="ag-install-warn">
        <b>已下载「{downloadedPkg.filename}」</b>
        {downloadedPkg.keyPrefix&&<>（已自动绑定本组专属密钥 <code>{downloadedPkg.keyPrefix}…</code>）</>}
      </div>
      <ol className="ag-steps">
        <li>把这个压缩包发给本组剪辑电脑；</li>
        <li><b>先解压</b>，再直接双击里面的「<b>点我一键安装.bat</b>」（不用敲命令、不会关 Codex、不打断剪片）；</li>
        <li>等窗口提示安装成功即可关闭；好麦升到 1.2.64 后会自动静默托管，以后无需再手动装。</li>
      </ol>
      <div className="ag-install-actions">
        <button type="button" className="lnk" onClick={()=>setDownloadedPkg(null)}>知道了，收起</button>
      </div>
    </div>}

    {createdKey&&<div className="ag-install-box" role="region" aria-label="监工安装命令">
      <div className="ag-install-warn">
        <b>一次性密钥提醒：</b>令牌 <code>{createdKey.tokenPrefix}…</code> 仅展示这一次，关闭后无法再次查看明文。请立即复制并在剪辑电脑的 PowerShell 执行：
      </div>
      <pre className="ag-pre ag-cmd">{buildInstallCommand(createdKey)}</pre>
      <div className="ag-install-actions">
        <button type="button" className="btn pri sm" onClick={()=>void copyInstall()}>{copiedCmd?'已复制安装命令':'一键复制安装命令'}</button>
        <button type="button" className="btn sm" onClick={()=>void copyRawToken()}>{copiedToken?'已复制令牌':'只复制令牌'}</button>
        <button type="button" className="lnk" onClick={()=>setCreatedKey(null)}>我已保存，收起</button>
      </div>
    </div>}

    {showKeys&&<div className="ag-keys-box">
      <div className="ag-box-t">
        本组监工密钥
        <button type="button" className="lnk" onClick={()=>void loadKeys()} disabled={keysLoading}>刷新</button>
      </div>
      {keysLoading&&!keys&&<div className="ag-small">正在读密钥列表…</div>}
      {keys&&keys.length===0&&<div className="ag-small">还没生成过密钥，点上方“生成监工安装命令”即可创建。</div>}
      {keys&&keys.length>0&&<div className="ag-key-list">
        {keys.map(k=><div key={k.id} className={'ag-key-row'+(k.revokedAt?' revoked':'')}>
          <span><b>{k.label}</b> <code>{k.tokenPrefix}…</code></span>
          <span className="ag-small">{k.createdBy} 创建于 {formatDateTime(k.createdAt)}</span>
          <span className="ag-small">{k.lastSeenAt?'最近心跳 '+formatDateTime(k.lastSeenAt):'尚无心跳'}</span>
          {k.revokedAt
            ?<span className="ag-small">已吊销（{k.revokedBy??'—'}）</span>
            :<button type="button" className="lnk bad-t" disabled={!!busyAction} onClick={()=>void revokeKey(k.id)}>
              {busyAction==='revoke:'+k.id?'吊销中…':'吊销'}
            </button>}
        </div>)}
      </div>}
    </div>}

    {error&&<p className="ag-err" role="alert">{error}</p>}
    {notice&&<p className="ag-notice" role="status">{notice}
      {pollingCmd&&<button type="button" className="lnk" onClick={()=>setPollingCmd(null)}>停止等待</button>}
    </p>}

    {hasMachines&&<>
      <div className="ag-machines">
        {machines.map(machine=><MachineDetailCard key={machine.machineId} machine={machine}/>)}
      </div>

      <div className="ag-ops">
        <div className="ag-ops-bar">
          <b>受控远程处置</b>
          {machines.length>1&&<label className="ag-small">目标机台{' '}
            <select className="btn sm" value={selectedMachine} onChange={e=>setSelectedMachine(e.target.value)}>
              <option value="">本组任一在线机台</option>
              {machines.map(m=><option key={m.machineId} value={m.machineId}>{m.hostName} ({m.machineId})</option>)}
            </select>
          </label>}
          <button type="button" className="btn pri sm" disabled={!!busyAction}
            onClick={()=>void dispatchCommand('fetch_diag',{tailLines:200})}>
            {busyAction==='fetch_diag'?'下发中…':'拉取现场诊断'}
          </button>
          <button type="button" className={'btn sm'+(alertKinds.has('codex_approval_blocked')?' ag-btn-alert':'')}
            disabled={!!busyAction} onClick={()=>setConfirmKind('repair_codex_approval')}>
            一键修审批
          </button>
          <button type="button" className={'btn sm'+(alertKinds.has('upgrade_stuck')?' ag-btn-alert':'')}
            disabled={!!busyAction} onClick={()=>setConfirmKind('unlock_upgrade')}>
            解锁换版
          </button>
          <button type="button" className={'btn sm'+(alertKinds.has('outbox_dead_letter')?' ag-btn-warn':'')}
            disabled={!!busyAction} onClick={()=>setConfirmKind('clear_outbox_deadletter')}>
            清理死信
          </button>
          <button type="button" className="btn sm" disabled={!!busyAction} onClick={()=>setShowReply(v=>!v)}>
            {showReply?'收起回复':'给中枢发回复'}
          </button>
        </div>

        {confirmKind&&<div className="ag-confirm" role="region" aria-label="确认远程操作">
          <span>
            {confirmKind==='repair_codex_approval'
              ?'确认下发“一键修审批”？监工会先备份 config.toml 再放行 5 个心跳工具，若校验失败自动回滚。'
              :confirmKind==='unlock_upgrade'
              ?'确认下发“解锁换版”？仅在确认没有正在进行的 swap.json 换包时解除 upgrade 暂停。'
              :'确认下发“清理死信”？监工会先把 dead-letter.jsonl 归档留底，再清零当前死信计数。'}
          </span>
          <div className="ag-confirm-btns">
            <button type="button" className="btn sm" onClick={()=>setConfirmKind(null)}>取消</button>
            <button type="button" className="btn pri sm" disabled={!!busyAction}
              onClick={()=>void dispatchCommand(confirmKind,{})}>确认下发</button>
          </div>
        </div>}

        {showReply&&<div className="ag-reply-box">
          <div className="ag-reply-row">
            <label className="ag-small">目标窗口（选填）
              <input type="text" list={`ag-win-${group.id}`} placeholder="不填则发给中枢全局"
                value={replyWindow} onChange={e=>setReplyWindow(e.target.value)}/>
              <datalist id={`ag-win-${group.id}`}>
                {windowOptions.map(name=><option key={name} value={name}/>)}
              </datalist>
            </label>
          </div>
          <label className="ag-small">回复内容（自动写入剪辑电脑中枢反馈，最多 1000 字）
            <textarea rows={3} placeholder="直接写要告诉剪辑中枢或窗口的处理指令…"
              value={replyText} onChange={e=>setReplyText(e.target.value)}/>
          </label>
          <div className="ag-reply-foot">
            <small className={replyChars>1000?'bad-t':'ag-sub'}>{replyChars} / 1000 字</small>
            <button type="button" className="btn sm" onClick={()=>setShowReply(false)}>取消</button>
            <button type="button" className="btn pri sm" disabled={!!busyAction||replyChars===0||replyChars>1000}
              onClick={()=>void dispatchCommand('reply_hub',{text:replyText.trim(),targetWindow:replyWindow.trim()||null})}>
              {busyAction==='reply_hub'?'下发中…':'发送回复到中枢'}
            </button>
          </div>
        </div>}
      </div>

      {commands&&commands.length>0&&<div className="ag-cmd-list">
        <div className="ag-box-t">
          最近远程指令
          <button type="button" className="lnk" onClick={()=>void loadCommands()}>刷新</button>
        </div>
        {commands.slice(0,8).map(cmd=><div key={cmd.id} className="ag-cmd-row">
          <span className={'ag-st '+cmd.status}>{statusLabels[cmd.status]}</span>
          <b>{commandLabels[cmd.kind]}</b>
          <span className="ag-small">{cmd.createdBy} · {formatDateTime(cmd.createdAt)}</span>
          <span className="ag-small ag-cmd-note" title={cmd.errorText??undefined}>
            {cmd.errorText?cmd.errorText:cmd.kind==='reply_hub'&&typeof cmd.payload.text==='string'?cmd.payload.text.slice(0,40):''}
          </span>
          {cmd.result&&<button type="button" className="lnk" onClick={()=>setViewingCmd(cmd)}>查看结果</button>}
        </div>)}
      </div>}
    </>}

    {viewingCmd&&<CommandResultDialog command={viewingCmd} onClose={()=>setViewingCmd(null)}/>}
  </section>;
}
