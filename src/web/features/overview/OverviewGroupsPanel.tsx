
import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {Dashboard, Group, Period} from '../../../shared/core/dashboard';
import {manageMoney, type ManageData, type ManagePeriod, type ManageTotals} from '../../../shared/core/manage';
import {api} from '../../utils/api';
import {adTime} from '../../utils/ad-freshness';
import {useCompanySnapshots} from '../../hooks/company-header-context';
import {goPage} from '../../utils/navigation';
import {companyPaths} from '../../utils/company-navigation';
import {PageLineChart} from '../motion/PageMotion';
import {values} from '../../utils/overview-data';
import '../../styles/company/company-gemini-2.css';

const refreshMs=5*60_000;
const noSubscribe=()=>()=>{};
const noSnapshot=()=>undefined;
export function useOverviewSnapshots(){
  const store=useCompanySnapshots();
  return useSyncExternalStore(store?.subscribe??noSubscribe,store?.getSnapshot??noSnapshot);
}
export const amount=(fen:number|null|undefined)=>manageMoney(fen??null);
export const roi=(n:number|null)=>n===null?'—':n.toFixed(2);
export const selectedManage=(data:ManageData|undefined,group:string):ManageTotals|undefined=>
  group ? data?.groups.find(g=>g.id===group) : data?.total;

export function accountAlerts(data:ManageData|undefined,group:string){
  if(!data)return undefined;
  const affected=new Set<string>();
  for(const row of data.groups){
    if(group&&row.id!==group)continue;
    for(const talent of row.talents)for(const account of talent.accounts)
      if(account.login.state==='lost'||account.violation)affected.add(account.id);
  }
  return affected.size;
}

type OverviewReadStatus={status:'loading'|'failed'|'ready';retry:()=>void};

export function useOverviewRead<T>(path:string, interval?:number, onData?: (data:T)=>void){
  const [state,setState]=useState<{path:string;value?:T;readAt?:number;error?:string}>();
  const manualRead=useRef<()=>void>();
  useEffect(()=>{
    let stopped=false;
    let current:AbortController|undefined;
    let timer:number|undefined;
    const stop=()=>{current?.abort();window.clearInterval(timer);};
    const read=(manual=false)=>{
      if(current&&!current.signal.aborted)return;
      const ongoing=new AbortController();
      current=ongoing;
      if(manual)setState(previous=>previous?.path===path&&previous.value===undefined?{path}:previous);
      api<T>(path,{signal:ongoing.signal,timeoutMs:20_000}).then(value=>{
        if(stopped||ongoing.signal.aborted)return;
        setState({path,value,readAt:Date.now()});onData?.(value);
      }).catch(e=>{
        if(!stopped&&!ongoing.signal.aborted)setState(previous=>({
          ...(previous?.path===path?previous:{path}),error:e.message,
        }));
      }).finally(()=>{if(current===ongoing)current=undefined;});
    };
    manualRead.current=()=>read(true);
    const dispose=()=>{stopped=true;manualRead.current=undefined;stop();};
    if(!interval){
      read();
      return dispose;
    }
    const visible=()=>{
      stop();
      if(document.hidden)return;
      read();timer=window.setInterval(()=>read(),interval);
    };
    visible();document.addEventListener('visibilitychange',visible);
    return ()=>{dispose();document.removeEventListener('visibilitychange',visible);};
  },[path,interval,onData]);
  const result=state?.path===path?state:undefined;
  const status:OverviewReadStatus['status']=result?.error!==undefined?'failed':result?.value!==undefined?'ready':'loading';
  return {...result,status,retry:()=>manualRead.current?.()};
}

export function useOverviewManage(period:ManagePeriod){
  const store=useCompanySnapshots();
  return useOverviewRead<ManageData>('/manage?'+new URLSearchParams({period}),refreshMs,store?.manage);
}
export function useOverviewBoard(period:Period){
  const store=useCompanySnapshots();
  return useOverviewRead<Dashboard>('/dashboard?'+new URLSearchParams({period}),refreshMs,store?.dashboard);
}

export function OverviewReadRetry({retry}:{retry:()=>void}){
  return <>没读到 · <button className="g2-read-retry" type="button" onClick={retry}>重试</button></>;
}

export function OverviewReadTags({data,group='',lastRead,paused,salesLastRead}:{
  data?:ManageData;group?:string;lastRead?:number|null;paused?:boolean;salesLastRead?:number|null;
}){
  const totals=selectedManage(data,group);
  const through=lastRead??totals?.adCoverage.through??data?.adFreshness.lastSuccessAt;
  const adPaused=paused??totals?.adPaused;
  const stamp=(at:number)=>new Date(at+8*3600_000).toISOString().slice(5,10)+' '+adTime(at);
  const sale=totals?.salesReadAt;
  return <div className="g2-tags g2-read-tags">
    <span className={'tag '+(adPaused?'amber':totals?.adNeedLogin?'red':adPaused===false?'green':'')}>
      {adPaused?'海豚读数暂停'+(through?'（停在 '+stamp(through)+'）':''):totals?.adNeedLogin?'海豚要重新登录':adPaused===false?'海豚在跑':'海豚读数 · 等待读取'}</span>
    <span className={'tag '+(sale?'green':'')}>{sale?'真 GMV 读成交 '+stamp(sale):'还没读到成交'+(salesLastRead?' · 上次 '+stamp(salesLastRead):'')}</span>
  </div>;
}
export function OverviewGroupPicker({groups,group,onSelect}:{groups:readonly {id:string;name:string}[];group:string;onSelect:(id:string)=>void}){
  return <div className="seg" role="group" aria-label="经营组别">
    {[{id:'',name:'全公司'},...groups].map(row=><button key={row.id} type="button" aria-pressed={group===row.id} onClick={()=>onSelect(row.id)}>{row.name}</button>)}
  </div>;
}

const metrics=['make','ready','jy','pub'] as const;
function GroupProgress({group,scale}:{group:Group;scale:number}){
  const label='正在做 '+group.make+' · 可以发 '+group.ready+' · 剪映里 '+group.jy+' · 已发 '+group.pub;
  return <div className="g2-progress" title={label} role="img" aria-label={label}>
    {metrics.map(key=><span key={key} data-stage={key} style={{width:100*group[key]/scale+'%'}}/>)}
  </div>;
}
export function OverviewGroupTable({dashboard,manage,group='',periodLabel='今日',read}:{
  dashboard?:Dashboard;manage?:ManageData;group?:string;periodLabel?:string;read:OverviewReadStatus;
}){
  const rows=dashboard?.groups.filter(g=>!group||g.id===group)??[];
  const manageGroups=new Map(manage?.groups.map(g=>[g.id,g]));
  const max=Math.max(1,...rows.map(row=>metrics.reduce((sum,key)=>sum+row[key],0)));
  return <section className="panel g2-groups" aria-label="四组核心产出对照">
    <header className="panel-head"><h2>四组核心产出对照</h2>
      <a className="g2-button" href={companyPaths.staff} onClick={e=>{
        if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
        e.preventDefault();goPage(companyPaths.staff);
      }}>切到员工实时监控</a>
    </header>
    <div className="table-wrap"><table className="data-table"><thead><tr>
      <th>组别 / 组长</th><th>状态</th><th>{periodLabel} GMV</th><th>佣金 ROI</th><th>交了 / 已发</th><th>在剪 / 剪映里</th><th>发布率</th><th>在线</th>
    </tr></thead><tbody>{rows.map(row=>{
      const money=manageGroups.get(row.id);
      const commission=money?values(money,[]).commission:null;
      const nudge=row.members.filter(m=>m.kind!=='ok').length;
      return <tr key={row.id}><th scope="row">{row.name}
        <small>组长 {row.lead||money?.leader||'—'}{money&&' · '+money.count+' 个带货号'}</small></th>
        <td><span className={'tag '+(row.kind==='ok'?'green':row.kind==='bad'?'red':'amber')}>
          {row.stuck?row.stuck+' 条卡住':row.kind==='ok'?'正常':nudge?nudge+' 件需看':row.tag}</span></td>
        <td className="g2-money">{amount(money?.salesFen)}</td><td>{roi(commission)}</td>
        <td>{row.sub} / <b>{row.pub}</b><GroupProgress group={row} scale={max}/></td>
        <td>{row.make} / {row.jy}</td><td className={row.rate<25?'g2-red':undefined}>{row.rate}%</td><td>{row.online} / {row.ppl}</td>
      </tr>;
    })}</tbody></table></div>
    {(read.status==='failed'||!rows.length)&&<p className="g2-state" role="status">
      {read.status==='failed'?<OverviewReadRetry retry={read.retry}/>:read.status==='loading'?'正在读取各组产出…':'这里还没有组'}
    </p>}
  </section>;
}

export function OverviewTrend({data,group='',recentOnly=false}:{data:Dashboard;group?:string;recentOnly?:boolean}){
  const labels=data.series.labels.slice(recentOnly?-7:0);
  const rows=data.groups.map((g,i)=>({g,counts:(data.series.groups[i]??[]).slice(recentOnly?-7:0)})).filter(({g})=>!group||g.id===group);
  const max=Math.max(1,...rows.flatMap(row=>row.counts));
  const lines=rows.map(({g,counts})=>{
    const last=counts.at(-1)??0;
    return {id:g.id,name:g.name,last:String(last),y:Math.min(88,95-last/max*82),
      d:counts.map((n,i)=>(i?'L':'M')+(i*1000/Math.max(1,counts.length-1))+' '+(185-n/max*170)).join(' ')};
  });
  const placed=[...lines].sort((a,b)=>a.y-b.y);
  for(let i=1;i<placed.length;i++)placed[i].y=Math.max(placed[i].y,placed[i-1].y+9);
  const over=(placed.at(-1)?.y??0)-88;
  if(over>0)for(const row of placed)row.y-=over;
  return <section className="panel g2-trend"><header className="panel-head"><h2>每天发了多少</h2><small>{recentOnly?'近 7 天':data.series.cap}</small></header>
    <PageLineChart lines={lines} labels={labels} values={rows.map(row=>row.counts)} names={rows.map(row=>row.g.name)} scope={data.period}/>
  </section>;
}

export function OverviewGroupBars({groups,group,onSelect}:{groups:Group[];group:string;onSelect:(id:string)=>void}){
  const max=Math.max(1,...groups.flatMap(g=>g.members.map(m=>m.sub)));
  return <section className="panel g2-group-bars" aria-label="四组柱状对比">
    <header className="panel-head"><h2>四组对比</h2><small>按组查看每位员工交了和发了多少</small></header>
    <div className="g2-group-bars-grid">{groups.map(g=><button type="button" key={g.id} aria-pressed={g.id===group} onClick={()=>onSelect(g.id)}>
      <span className="g2-bar-stack">{g.members.map(m=>
      <span key={m.id} role="img" aria-label={m.name+' · 已发 '+m.pub+' / 交了 '+m.sub} title={m.name+' · 已发 '+m.pub+' / 交了 '+m.sub}
        style={{height:Math.max(8,m.sub/max*100)+'%'}}><i style={{height:Math.min(100,m.sub?m.pub/m.sub*100:0)+'%'}}/></span>)}</span>
      <strong>{g.name}</strong><small>已发 {g.pub} / 交了 {g.sub}</small></button>)}</div>
  </section>;
}

export const overviewPeriodFor=(period:Period):ManagePeriod=>period==='day'?'today':period;
