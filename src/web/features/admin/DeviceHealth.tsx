import {CompanyPageHead} from '../../components/CompanyPageHead';
import * as Dialog from '@radix-ui/react-dialog';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {reasons,type Diagnostic,type DeviceHealth} from '../../../shared/core/device-diagnostics';
import type {HealthList,HealthRow,HealthTimeline} from '../../../shared/workspace/device-health-view';
import {logPullVersion,type DeviceLogPull} from '../../../shared/core/device-log-pull';
import {api,downloadPrivateFile} from '../../utils/api';
import {RightDrawer} from '../../components/RightDrawer';
import {useCompanySnapshots} from '../../hooks/company-header-context';
import '../../styles/admin/manage.css';
import '../../styles/admin/manage-issues.css';
import '../../styles/admin/device-health.css';
import '../../styles/company/company-gemini-4.css';

const kinds={receipt:'收件与交剪辑',a2e:'A2E',hifly:'飞影',publish:'发布',update:'更新'} as const;
const outcomes={failure:'失败',timeout:'超时',problem:'异常',retry:'重试',success:'完成',summary:'当日汇总'};
const outcomeTone={failure:'bad',timeout:'bad',problem:'warn',retry:'warn',success:'ok',summary:'calm'} as const;
const updates:Record<DeviceHealth['updater'],string>={idle:'空闲',checking:'检查中',available:'有新版待下载',downloading:'下载中',ready:'已下载待安装',installing:'安装中','check-failed':'检查失败','download-failed':'下载失败','install-failed':'安装失败'};
const connections={connected:'已连接',disconnected:'未连接',unknown:'未检测'};
// 版本落后是提醒，其余几种是要马上看的。
const issueOrder=['交件超半小时未收','A2E 连续失败','本机任务卡住','更新失败','版本落后'];
const softIssue=(issue:string)=>issue==='版本落后';
const stamp=(at:number|null|undefined)=>at==null?'—':new Date(at).toLocaleString('zh-CN',{hour12:false});
const shortStamp=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const logPullPath=(id:string)=>'/manage/device-health/'+id+'/log-pull';
const isOnline=(device:HealthRow)=>device.heartbeatAt!==null&&Date.now()-device.heartbeatAt<7*60_000;
// 超过 7 天没心跳的多半是重装前的旧登记或不用的电脑，收到最下面，不算进“要看的电脑”。
const dormantDays=7;
const isDormant=(device:HealthRow)=>device.heartbeatAt!==null&&Date.now()-device.heartbeatAt>dormantDays*86_400_000;
const columns=['同事 / 电脑','好麦版本','最后在线','A2E / 飞影','最近收件用时','卡住 / 未收','24 小时 A2E 失败','自动更新','问题','日志'];
const companyColumns=[columns[0],columns[1],columns[3],columns[2],...columns.slice(4,8),'健康度',columns[9]];
function ago(at:number){
  const minutes=Math.max(0,Math.floor((Date.now()-at)/60_000));
  if(minutes<1)return '刚刚';
  if(minutes<60)return minutes+' 分钟前';
  if(minutes<48*60)return Math.floor(minutes/60)+' 小时前';
  return Math.floor(minutes/1440)+' 天前';
}
function LogPullCell({device,pull,changed}:{device:HealthRow;pull?:DeviceLogPull;changed:(pull:DeviceLogPull)=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const state=pull?.state;
  const archive=pull?.state==='received'?pull:pull?.archive;
  const waiting=state==='waiting'||state==='uploading';
  const action=async(run:()=>Promise<void>)=>{
    setError('');setBusy(true);
    try{await run();}catch(e){setError(e instanceof Error?e.message:'这一步没完成，请再试一次');}finally{setBusy(false);}
  };
  const message=state==='unsupported'?'这台好麦版本太老，要 '+logPullVersion+' 才能取'
    :state==='waiting'?(isOnline(device)?'等这台好麦接单':'等这台好麦上线')
    :state==='uploading'?'正在传'
    :state==='expired'?'超过 24 小时没接单'
    :state==='failed'?'这次没传上来，请再取一次':'';
  return <td className="dh-log-pull" data-label="日志">
    <span className="dh-log-actions">
      <button type="button" className="dh-btn" disabled={busy||!pull||waiting||state==='unsupported'} onClick={()=>void action(async()=>{
        changed(await api<DeviceLogPull>(logPullPath(device.clientId),{method:'POST',timeoutMs:10_000}));
      })}>取日志</button>
      {archive&&<button type="button" className="dh-btn dh-btn-strong" disabled={busy} onClick={()=>void action(()=>downloadPrivateFile(logPullPath(device.clientId)+'/'+archive.id+'/download','haomai-logs-'+archive.id+'.zip'))}>下载</button>}
    </span>
    {message&&<small role="status" className={state==='waiting'||state==='uploading'?'dh-pending':state==='failed'||state==='expired'?'dh-warn-text':''}>{message}</small>}
    {archive&&<small role="status">{state==='received'?'已收到':'上次收到'} · {stamp(archive.receivedAt)} · {archive.bytes/1024<1?archive.bytes+' B':archive.bytes<1024*1024?(archive.bytes/1024).toFixed(1)+' KB':(archive.bytes/1024/1024).toFixed(1)+' MB'}</small>}
    {error&&<small role="alert" className="dh-bad-text">{error}</small>}
  </td>;
}
function duration(ms:number|null|undefined){
  if(ms==null)return '—';
  if(ms<1000)return Math.round(ms)+' 毫秒';
  const sec=Math.floor(ms/1000);
  if(sec<60)return sec+' 秒';
  if(sec<3600)return Math.floor(sec/60)+' 分 '+sec%60+' 秒';
  return Math.floor(sec/3600)+' 小时 '+Math.floor(sec%3600/60)+' 分';
}
function Link({state,name}:{state:keyof typeof connections;name:string}){
  return <span className={'dh-link dh-link-'+state}><i aria-hidden="true"/>{name} {connections[state]}</span>;
}
function Timeline({device,refresh}:{device:HealthRow;refresh:number}){
  const [kind,setKind]=useState(''),[pages,setPages]=useState<Diagnostic[]>([]),[cursor,setCursor]=useState(''),[more,setMore]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    setLoading(true);setError('');
    if(!cursor){setPages([]);setMore(false);}
    const query=new URLSearchParams(cursor);
    if(kind)query.set('kind',kind);
    api<HealthTimeline>('/manage/device-health/'+device.clientId+'?'+query).then(result=>{
      if(active){setPages(previous=>cursor?[...previous,...result.records]:result.records);setMore(result.more);}
    }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[device.clientId,kind,cursor,refresh]);
  const last=pages.at(-1);
  return <section className="dh-timeline" aria-label="诊断时间线">
    <div className="dh-timeline-bar"><h3>诊断时间线</h3>
      <label>诊断类型 <select value={kind} onChange={e=>{setCursor('');setKind(e.target.value);}}><option value="">全部</option>{Object.entries(kinds).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label></div>
    {error&&<p role="alert" className="dh-bad-text">{error}</p>}
    <ol className="mg-issue-events">{pages.map((r,i)=><li key={r.id} className="mg-issue-event dh-event" style={{'--mg-issue-delay':Math.min(i,8)*40+'ms'} as CSSProperties}>
      <div className="mg-issue-event-head"><span className={'dh-kind dh-tone-'+outcomeTone[r.outcome]}>{kinds[r.kind]} · {outcomes[r.outcome]}</span><time>{stamp(r.lastAt??r.at)}</time></div>
      <b className="dh-event-msg">{r.message}</b>
      {r.outcome==='summary'?<p>共 {r.occurrences??1} 次，其中失败 {r.failureCount??0} 次</p>:
        (r.occurrences??1)>1&&<p>同样的错误又出现了 {(r.occurrences??1)-1} 次</p>}
      <p className="dh-event-meta">{[r.stage,r.code,r.causeCode&&r.causeCode+' '+reasons[r.causeCode],r.errorClass,r.ms!=null?'耗时 '+duration(r.ms):null,r.attempt!=null?'第 '+r.attempt+' 次':null,r.nextAt?'最早重试 '+stamp(r.nextAt):null].filter(Boolean).join(' · ')}</p>
      {(r.taskId||r.videoId||r.fileKey8||r.shareRoot)&&<p className="dh-event-ids">{[r.taskId&&'任务 '+r.taskId,r.videoId&&'视频 '+r.videoId,r.fileKey8&&'文件 '+r.fileKey8,r.shareRoot&&'共享根 '+(r.shareName?r.shareName+' · ':'')+r.shareRoot].filter(Boolean).join('　')}</p>}</li>)}
      {loading&&<li className="dh-event-state" role="status">正在读取诊断…</li>}{!loading&&!error&&!pages.length&&<li className="dh-event-state">最近 14 天没有这类诊断。</li>}
      {more&&last&&!loading&&<li className="dh-event-state"><button type="button" className="dh-btn" onClick={()=>setCursor(new URLSearchParams({before:String(last.lastAt??last.at),eventId:last.id}).toString())}>查看更早记录</button></li>}
    </ol>
  </section>;
}
function DeviceDrawer({container,device,trigger,refresh,open,onClose}:{container:HTMLElement;device:HealthRow;trigger:HTMLElement;refresh:number;open:boolean;onClose:()=>void}){
  const closeButton=useRef<HTMLButtonElement>(null);
  return <RightDrawer container={container} overlayClass="mg-issue-overlay" contentClass="mg-issue-drawer dh-drawer" open={open} onClose={onClose} trigger={trigger} initialFocus={closeButton}>
    <header className="mg-issue-drawer-head">
      <span className="mg-no-photo dh-initial" aria-hidden="true">{Array.from(device.userName.trim()).at(-1)}</span>
      <div><Dialog.Title>{device.deviceName||'未命名电脑'}</Dialog.Title><Dialog.Description>{device.userName} · 好麦 {device.version??'—'}</Dialog.Description></div>
      <Dialog.Close ref={closeButton} type="button" aria-label="关闭诊断">×</Dialog.Close>
    </header>
    <div className="dh-drawer-links"><Link state={device.health?.a2e??'unknown'} name="A2E"/><Link state={device.health?.hifly??'unknown'} name="飞影"/>
      {device.issues.map(issue=><i key={issue} className={'dh-tag'+(softIssue(issue)?' dh-tag-soft':'')}>{issue}</i>)}</div>
    <Timeline key={device.clientId+'-'+refresh} device={device} refresh={refresh}/>
    <footer className="mg-issue-drawer-foot">好麦自己报上来的诊断 · 近 14 天 · 同样的错误合在一起数</footer>
  </RightDrawer>;
}
export function DeviceHealthPage({user,theme}:{user:CurrentUser;theme:string}){
  const snapshots=useCompanySnapshots();
  const [userName,setUserName]=useState(()=>new URLSearchParams(location.search).get('user'));
  useEffect(()=>{
    const readUser=()=>setUserName(new URLSearchParams(location.search).get('user'));
    window.addEventListener('popstate',readUser);
    return()=>window.removeEventListener('popstate',readUser);
  },[]);
  const clearUser=()=>{
    const url=new URL(location.href);
    url.searchParams.delete('user');
    history.replaceState(history.state,'',url);
    setUserName(null);
  };
  const [refresh,setRefresh]=useState(0),[data,setData]=useState<HealthList>(),[selected,setSelected]=useState<{id:string;trigger:HTMLElement}>(),[drawerOpen,setDrawerOpen]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(true);
  const [pulls,setPulls]=useState<Record<string,DeviceLogPull>>({}),[pullError,setPullError]=useState(''),[onlyIssues,setOnlyIssues]=useState(false),[showDormant,setShowDormant]=useState(false);
  const root=useRef<HTMLDivElement>(null),pullRevision=useRef(0);
  const pending=Object.values(pulls).some(p=>p.state==='waiting'||p.state==='uploading');
  useEffect(()=>{
    let active=true;setBusy(true);setError('');
    api<HealthList>('/manage/device-health').then(d=>{
      if(active)setData(d);
      if(active)snapshots?.devices(d);
    }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[refresh]);
  useEffect(()=>{
    const controller=new AbortController();
    let reading=false;
    const read=async()=>{
      if(reading||document.hidden)return;
      const revision=pullRevision.current;
      reading=true;
      try{
        const current=await api<Record<string,DeviceLogPull>>('/manage/device-health/log-pulls',{signal:controller.signal,timeoutMs:8_000});
        if(!controller.signal.aborted&&revision===pullRevision.current){setPulls(current);setPullError('');}
      }catch{if(!controller.signal.aborted)setPullError('暂时读不到取日志的状态，可以刷新再试');}
      finally{reading=false;}
    };
    void read();
    const timer=pending?setInterval(read,15_000):undefined;
    document.addEventListener('visibilitychange',read);
    return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',read);};
  },[refresh,pending]);
  const allDevices=data?.devices??[];
  const devices=userName===null?allDevices:allDevices.filter(device=>device.userName===userName);
  const active=devices.filter(d=>!isDormant(d)),dormant=devices.filter(isDormant);
  const flagged=active.filter(d=>d.issues.length);
  const filtering=onlyIssues&&(flagged.length>0||userName!==null);
  const shown=filtering?flagged:active;
  const counts=issueOrder.map(issue=>[issue,flagged.filter(d=>d.issues.includes(issue)).length] as const).filter(([,n])=>n>0);
  const device=devices.find(d=>d.clientId===selected?.id);
  const openDevice=(id:string,trigger:HTMLElement)=>{setSelected({id,trigger});setDrawerOpen(true);};
  const row=(d:HealthRow)=>{
    const hard=d.issues.some(issue=>!softIssue(issue)),open=drawerOpen&&selected?.id===d.clientId,online=isOnline(d);
    const lastOnline=<td data-label="最后在线">{d.heartbeatAt==null?'—':<><span className={'dh-online'+(online?' on':'')}><i aria-hidden="true"/>{online?'在线':ago(d.heartbeatAt)}</span><small className="dh-num">{shortStamp(d.heartbeatAt)}</small></>}</td>;
    const connections=<td data-label="A2E / 飞影">{d.health?<span className="dh-links"><Link state={d.health.a2e} name="A2E"/><Link state={d.health.hifly} name="飞影"/></span>:<span className="dh-quiet">未上报</span>}</td>;
    return <tr key={d.clientId} className={(hard?'dh-hard':d.issues.length?'dh-soft':'')+(open?' dh-open':'')} aria-selected={open}>
    <td className="dh-who"><button type="button" className="dh-device" aria-haspopup="dialog" aria-expanded={open} onClick={e=>openDevice(d.clientId,e.currentTarget)}><b>{d.userName}</b><small>{d.deviceName||'未命名电脑'}</small></button></td>
    <td data-label="好麦版本" className="dh-num">{snapshots&&d.version?<span className={'tag '+(d.old?'red':'green')}>{d.version}{d.old?' · 旧版':''}</span>:<>{d.version??'—'}{d.old&&<i className="dh-tag dh-tag-soft">旧版</i>}</>}</td>
    {snapshots?<>{connections}{lastOnline}</>:<>{lastOnline}{connections}</>}
    <td data-label="最近收件用时" className="dh-num">{duration(d.receiptMs)}</td>
    <td data-label="卡住 / 未收" className="dh-num"><span className={d.health?.stuck?'dh-hot':''}>{d.health?.stuck??'—'}</span> / <span className={d.overdue?'dh-hot':''}>{d.overdue}</span></td>
    <td data-label="24 小时 A2E 失败" className="dh-num"><span className={d.a2eFailures?'dh-strong':'dh-quiet'}>{d.a2eFailures}</span></td>
    <td data-label="自动更新" className="dh-nowrap"><span className={d.health?.updater.endsWith('-failed')?'dh-hot':d.health?'':'dh-quiet'}>{d.health?updates[d.health.updater]:'未上报'}</span>{d.health?.updater==='ready'&&<small>重启好麦就装上</small>}</td>
    <td data-label={snapshots?'健康度':'问题'} className="dh-issues">
      {snapshots&&<span className={'tag '+(hard?'red':d.issues.length?'amber':'green')}>{hard?'异常':d.issues.length?'需升级':'健康'}</span>}
      {d.issues.length?d.issues.map(issue=><i key={issue} className={'dh-tag'+(softIssue(issue)?' dh-tag-soft':'')}>{issue}</i>):!snapshots&&<span className="dh-quiet">—</span>}</td>
    <LogPullCell device={d} pull={pulls[d.clientId]} changed={pull=>{
      pullRevision.current++;
      setPulls(previous=>({...previous,[d.clientId]:pull}));
    }}/>
  </tr>;};
  const table=(list:HealthRow[],label?:string)=><div className={'dh-card'+(snapshots?' panel table-wrap':'')+(label?' dh-dormant':'')}><table className={'dh-table'+(snapshots?' data-table':'')} aria-label={label}><thead><tr>{(snapshots?companyColumns:columns).map(t=><th key={t} scope="col">{t}</th>)}</tr></thead><tbody>{list.map(row)}</tbody></table></div>;
  return <div ref={root} className={'hb manage-page dh-page'+(snapshots?' g4-health':'')+(theme==='dark'?' theme-dark':'')} aria-busy={!data&&busy}><div className="gridbg" aria-hidden="true"/>
    <main className="wrap">
      {snapshots?<CompanyPageHead title="同事电脑健康" section="资产与系统" description={data?devices.length+' 台电脑'+(data.latest?' · 最新版 '+data.latest:'')+' · '+stamp(data.at)+' 刷新':'读取设备心跳和诊断'}
        metric={data&&<>要看的电脑 <b>{flagged.length}</b> 台</>}>
        <button type="button" className="dh-btn dh-refresh" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>{busy?'读取中…':'刷新'}</button>
      </CompanyPageHead>:<div className="ph"><h1>同事电脑健康</h1><span className="who">{data?devices.length+' 台电脑'+(data.latest?' · 最新版 '+data.latest:'')+' · '+stamp(data.at)+' 刷新':'读取设备心跳和诊断'}</span>
        <button type="button" className="dh-btn dh-refresh" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>{busy?'读取中…':'刷新'}</button></div>}
      {error&&<p role="alert" className="dh-bad-text">{error}</p>}{pullError&&!error&&<p role="alert" className="dh-bad-text">{pullError}</p>}
      {userName!==null&&<span className="tag dh-tag">只看 {userName} · <button className="dh-btn" type="button" onClick={clearUser}>清除</button></span>}
      {data&&!devices.length&&<div className="ph-grp">{userName===null?'还没有登记好麦电脑。':'这位同事还没有登记好麦电脑。'}</div>}
      {!!flagged.length&&<div className="mg-issue-summary dh-summary">
        <strong>要看的电脑</strong><b className="mg-issue-count">{flagged.length}</b>
        {counts.map(([issue,n])=><span key={issue}><i className={'dh-tag'+(softIssue(issue)?' dh-tag-soft':'')}>{issue}</i>{n}</span>)}
        <button type="button" aria-pressed={filtering} onClick={()=>setOnlyIssues(value=>!value)}>{filtering?'看全部电脑':`只看这 ${flagged.length} 台`}</button>
      </div>}
      {!!shown.length&&table(shown)}
      {!!dormant.length&&<button type="button" className="dh-fold" aria-expanded={showDormant} onClick={()=>setShowDormant(value=>!value)}>
        <b>超过 {dormantDays} 天没上线的 {dormant.length} 台</b><span>多半是重装前的旧登记或不用的电脑，不算进上面</span><i aria-hidden="true">{showDormant?'收起':'展开'}</i></button>}
      {showDormant&&!!dormant.length&&table(dormant,'超过 '+dormantDays+' 天没上线的电脑')}
      {!!devices.length&&<p className="dh-note">点同事名字看这台电脑的诊断记录。收件用时从剪辑交件算到服务器收到好麦回执；未收统计已交件满 30 分钟的片子。</p>}
    </main>
    {device&&selected&&root.current&&<DeviceDrawer key={device.clientId} container={root.current} device={device} trigger={selected.trigger} refresh={refresh} open={drawerOpen} onClose={()=>setDrawerOpen(false)}/>}
  </div>;
}
