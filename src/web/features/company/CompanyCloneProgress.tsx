import {useEffect,useState} from 'react';
import {api} from '../../utils/api';
import {cloneStatus,canRetry,useClone} from '../clone/CloneEntry';
import {blockedNote,cloneBlocked} from '../../utils/clone-blocked';
import '../../styles/company/company-gemini-3.css';

type Status={settings:{concurrency:number;confirmLines:boolean};queue:{status:string;count:number}[];
  needsAttention:{key:string;title:string;sub:string}[];workers:{id:string;name:string;revoked_at:number|null;online:boolean;activeJobs:number}[]};
type Summary={id:string;name:string;count:number;estimatedPoints:number;elapsedMs:number;reusedByOtherGroups:number};
type Monthly={byPerson:Summary[];byGroup:Summary[]};
const time=(ms:number)=>`${Math.floor(ms/60000)} 分 ${String(Math.floor(ms/1000)%60).padStart(2,'0')} 秒`;
const num=(n:number)=>n.toLocaleString('en-US');
const isTodo=(job:{status:string})=>job.status==='failed'||job.status==='awaiting_confirmation';

export function CompanyCloneProgress({admin,settings}:{admin:boolean;settings:boolean}) {
  const c=useClone();
  const [status,setStatus]=useState<Status>(),[monthly,setMonthly]=useState<Monthly>();
  const [jobs,setJobs]=useState<typeof c.group>(),[error,setError]=useState(''),[revision,refresh]=useState(0);
  const [group,setGroup]=useState(''),[name,setName]=useState('中枢出片员'),[issued,setIssued]=useState('');
  const groupId=admin?group:c.user?.groupId??'';
  const available=c.enabled;
  const loadStatus=async()=>{
    const [data,rollup]=await Promise.all([api<Status>('/admin/producer/status'),api<Monthly>('/admin/producer/monthly')]);
    setStatus(data);setMonthly(rollup);
  };
  useEffect(()=>{
    if(!available||!admin)return;
    let live=true;
    void Promise.all([api<Status>('/admin/producer/status'),api<Monthly>('/admin/producer/monthly')]).then(([data,rollup])=>{
      if(live){setStatus(data);setMonthly(rollup);}
    }).catch(e=>{if(live)setError(e.message);});
    return()=>{live=false;};
  },[available,admin,revision]);
  useEffect(()=>{
    if(!available||settings)return;
    let live=true,last=-Infinity,serial=0;
    setJobs(undefined);
    const read=(force=false)=>{
      if(document.hidden||!force&&Date.now()-last<120_000)return;
      last=Date.now();const current=++serial;
      const query=new URLSearchParams({scope:groupId?'group':'all',limit:'100',...(groupId?{groupId}:{})});
      void api<{items:typeof c.group}>('/make/jobs?'+query).then(data=>{if(live&&current===serial)setJobs(data.items);}).catch(e=>{if(live&&current===serial)setError(e.message);});
    };
    const onVisible=()=>read();
    read(true);document.addEventListener('visibilitychange',onVisible);window.addEventListener('haomai:workspace-refresh',onVisible);
    return()=>{live=false;document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('haomai:workspace-refresh',onVisible);};
  },[available,settings,groupId,revision,c]);

  if(!available)return <div className="company-nav-width g3"><p className="g3-empty">复刻出片暂未开放</p></div>;
  const queue=status?.queue.find(row=>row.status==='queued')?.count??0;
  const blocked=status?.needsAttention.filter(row=>row.key.startsWith('producer-blocked:')).length??0;
  const companyWide=admin&&!groupId;
  const overviewCount=companyWide&&status?[queue,blocked,status.queue.find(row=>row.status==='awaiting_confirmation')?.count??0]:
    jobs?[jobs.filter(job=>job.status==='queued').length,jobs.filter(cloneBlocked).length,jobs.filter(job=>job.status==='awaiting_confirmation').length]:undefined;
  const visibleJobs=new Map([...c.group,...(jobs??[])].filter(job=>!groupId||job.groupId===groupId).map(job=>[job.id,job]));
  const todo=[...visibleJobs.values()].filter(isTodo);
  const refreshNow=()=>{setError('');refresh(value=>value+1);};
  const update=(patch:Partial<Status['settings']>)=>void c.run(async()=>{
    if(!status)return;
    await api('/admin/producer/settings',{method:'PUT',body:{...status.settings,...patch}});await loadStatus();
  });
  const tag=(job:typeof c.group[number])=><span className="tag" data-status={cloneBlocked(job)?'blocked':job.status}>{cloneStatus(job)}</span>;
  return <main className="company-nav-width g3 g3-clone">
    <div className="g3-toolbar">
      {admin&&!settings&&<select aria-label="筛选组" value={group} onChange={event=>setGroup(event.target.value)}><option value="">全部组</option>{c.info.groups.map((g:{id:string;name:string})=><option key={g.id} value={g.id}>{g.name}</option>)}</select>}
      {admin&&<button className="g3-button" onClick={refreshNow}>刷新</button>}
    </div>
    {(error||c.error)&&<p role="alert" className="notice-banner">{error||c.error}</p>}
    {settings&&admin?<>
      {!status&&!error&&<p role="status">正在读出片员设置</p>}
      {status&&<div className="g3-producer-panels">
        <section className="panel" aria-label="复刻出片"><div className="panel-head"><h2>复刻出片</h2></div><div className="g3-settings">
          <label>同时做几条 <select aria-label="同时做几条" disabled={c.busy} value={status.settings.concurrency} onChange={event=>update({concurrency:Number(event.target.value)})}>{Array.from({length:10},(_,i)=><option key={i+1}>{i+1}</option>)}</select></label>
          <label>台词先确认 <button className="g3-switch" role="switch" aria-label="台词先确认" aria-checked={status.settings.confirmLines} disabled={c.busy} onClick={()=>update({confirmLines:!status.settings.confirmLines})}><i/></button></label>
          <div>队列里 <b>{queue} 条</b></div>
          {status.needsAttention.map(row=><div key={row.key} className="notice-banner g3-danger"><div><b>{row.title}</b><small>{row.sub}</small></div>{row.key.startsWith('producer-blocked:')&&<button className="g3-button" disabled={c.busy} onClick={()=>void c.run(async()=>{await api('/admin/producer/jobs/'+row.key.split(':')[1]+'/unblock',{method:'POST',body:{}});await loadStatus();})}>解除</button>}</div>)}
        </div></section>
        <section className="panel"><div className="panel-head"><h2>出片员</h2></div><div className="table-wrap"><table className="data-table"><thead><tr><th>名字</th><th>状态</th><th>同时在做</th><th>操作</th></tr></thead><tbody>
          {status.workers.map(worker=><tr key={worker.id}><td><b>{worker.name}</b></td><td><span className="tag" data-status={worker.online?'completed':undefined}>{worker.revoked_at?'已收回':worker.online?'在线':'离线'}</span></td><td>{worker.activeJobs} 条</td><td>{!worker.revoked_at&&<button className="g3-button" disabled={c.busy} onClick={()=>void c.run(async()=>{await api('/admin/producer/workers/'+worker.id,{method:'DELETE'});await loadStatus();})}>收回钥匙</button>}</td></tr>)}
        </tbody></table></div><div className="g3-toolbar g3-settings">
          <input aria-label="出片员名称" value={name} onChange={event=>setName(event.target.value)}/><button className="g3-button" disabled={c.busy||!name.trim()} onClick={()=>void c.run(async()=>{const worker=await api<{key:string}>('/admin/producer/workers',{method:'POST',body:{name}});setIssued(worker.key);await loadStatus();})}>发出片员钥匙</button>
          {issued&&<div className="notice-banner"><b>只显示这一次</b><input readOnly type="password" value={issued} aria-label="一次性出片员钥匙"/><button className="g3-button" onClick={()=>void navigator.clipboard.writeText(issued).then(()=>setIssued('')).catch(e=>setError(e.message))}>复制并收起</button></div>}
        </div></section>
        <section className="panel g3-producer-monthly"><div className="panel-head"><h2>本月按人 / 按组</h2></div><div className="table-wrap"><table className="data-table"><thead><tr><th>谁</th><th>条数</th><th>估算积分</th><th>用时</th><th>被别组拿用</th></tr></thead><tbody>
          {([['本月按人',monthly?.byPerson],['本月按组',monthly?.byGroup]] as const).map(([label,rows])=><ReportRows key={label} label={label} rows={rows??[]}/>)}
        </tbody></table></div></section>
      </div>}
    </>:<>
      {overviewCount&&<div className="notice-banner"><b>队列里 {overviewCount[0]} 条 · 卡住 {overviewCount[1]} 条 · 等台词确认 {overviewCount[2]} 条</b>{!companyWide&&jobs?.length===100&&<small>按最近 100 条复刻单统计</small>}</div>}
      <section className="panel" aria-label="要处理"><div className="panel-head"><h2>要处理</h2><small>{todo.length} 条</small></div><div className="table-wrap"><table className="data-table"><thead><tr><th>谁发的</th><th>原片</th><th>状态</th><th>说明</th><th>操作</th></tr></thead><tbody>
        {todo.map(job=><tr key={job.id} data-clone-job={job.id}><td>{job.userName}</td><td>{job.sourceTitle||'原片'}</td><td>{tag(job)}</td><td>{cloneBlocked(job)?blockedNote(job,c.user):job.failureReason||'—'}</td><td><div className="g3-toolbar"><button className="g3-button" onClick={()=>void c.run(()=>c.originalSource(job))}>看原片</button><button className="g3-button" onClick={()=>void c.run(()=>c.openDesk(job.id))}>{job.status==='completed'?'看成片':'看过程'}</button>{canRetry(job,c.user)&&<button className="g3-button" onClick={()=>void c.action(job,'retry').then(refreshNow)}>再做一次</button>}{job.groupId!==c.user.groupId&&job.status==='completed'&&<button className="g3-button" onClick={()=>void c.open({type:'job',id:job.id},job)}>拿来用</button>}</div></td></tr>)}
      </tbody></table></div>{!todo.length&&<p className="g3-empty">这会儿没有要处理的复刻</p>}</section>
      {admin&&<section className="panel" aria-label="全部复刻单"><div className="panel-head"><h2>全部复刻单</h2>{jobs&&<small>{jobs.length} 条</small>}</div><div className="table-wrap"><table className="data-table"><thead><tr><th>谁发的 · 组</th><th>原片</th><th>状态</th><th>积分</th><th>用时</th></tr></thead><tbody>
        {jobs?.map(job=><tr key={job.id}><td>{job.userName}{c.info.groups.find((group:{id:string;name:string})=>group.id===job.groupId)?.name&&<small>{c.info.groups.find((group:{id:string;name:string})=>group.id===job.groupId).name}</small>}</td><td><button className="g3-text-button" onClick={()=>void c.run(()=>c.openDesk(job.id))}>{job.sourceTitle||'原片'}</button></td><td>{tag(job)}</td><td>{job.estimatedPoints==null?'待记':num(job.estimatedPoints)}</td><td>{job.elapsedMs==null?'—':time(job.elapsedMs)}</td></tr>)}
      </tbody></table></div>{!jobs&&!error&&<p role="status" className="g3-empty">正在读复刻单</p>}{jobs?.length===0&&<p className="g3-empty">还没有复刻出片</p>}</section>}
    </>}
  </main>;
}

function ReportRows({label,rows}:{label:string;rows:Summary[]}) {
  return <><tr><th colSpan={5} scope="rowgroup">{label}</th></tr>{rows.map(row=><tr key={row.id}><td>{row.name}</td><td>{row.count}</td><td>{num(row.estimatedPoints)}</td><td>{time(row.elapsedMs)}</td><td>{row.reusedByOtherGroups} 次</td></tr>)}</>;
}
