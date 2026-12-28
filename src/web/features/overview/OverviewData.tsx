
import {useContext,useEffect,useRef,useState,type RefCallback} from 'react';
import type {Dashboard, Metrics} from '../../../shared/core/dashboard';
import type {CurrentUser} from '../../../shared/schema';
import {AliveTicker,TodayBattle} from '../data/AliveMotion';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {CompanyHeaderContext} from '../../hooks/company-header-context';
import {CompanyHomeAlerts} from '../accounts/CompanyStatus';
import type {useDashboard} from '../../hooks/dashboard';
import {MakeSourceCounts} from '../make/MakeSourceCounts';
import {accountAlerts,amount,OverviewGroupBars,OverviewGroupPicker,OverviewGroupTable,overviewPeriodFor,OverviewReadTags,OverviewTrend,selectedManage,useOverviewManage} from './OverviewGroupsPanel';
import '../../styles/company/company-board.css';

type Board=ReturnType<typeof useDashboard>;
type Reminder={key:string;title:string;products:string;open:()=>void};
const currentGroup=()=>new URLSearchParams(location.search).get('group')??'';

function LeaderProgress({row}:{row:Board['v']['rows'][number]}){
  const label='正在做 '+row.make+' · 可以发 '+row.ready+' · 剪映里 '+row.jy+' · 已发 '+row.pub;
  return <div className="g2-progress" role="img" aria-label={label} title={label}>
    {([['make',row.w1],['ready',row.w2],['jy',row.w3],['pub',row.w4]] as const).map(([stage,width])=>
      <span key={stage} data-stage={stage} style={{width:width+'%'}}/>)}
  </div>;
}

function LeaderOutput({v,waveRef}:{v:Board['v'];waveRef?:RefCallback<HTMLDivElement>}){
  return <section className="panel g2-leader-output">
    <header className="panel-head"><h2>组员</h2><small>{v.tableCap}</small>
      <div className="seg" role="group" aria-label="按状态筛选">{v.tabs.map(tab=>
        <button type="button" key={tab.label} aria-pressed={tab.sel} onClick={tab.pick}>{tab.label} {tab.n} 人</button>)}</div>
      {v.hasTeams&&<div className="seg" role="group" aria-label="组员分组">{v.views.map(view=>
        <button type="button" key={view.id} aria-pressed={view.sel} onClick={view.pick}>{view.label}</button>)}</div>}
    </header>
    <div className="g2-wave" ref={waveRef}>
      <div className="alive-dash-wave" role="group" aria-label="每个组员交了多少、发了多少">
        {v.wave.map(w=><button className={w.cls} type="button" key={w.id} onClick={w.open} onMouseEnter={w.enter} onMouseLeave={w.leave} aria-label={w.aria}>
          <span className="alive-dash-count" data-count-text={w.countText} data-count-selected={w.countSelected||undefined}>{w.countText}</span>
          <i className="g2-wave-bar" data-kind={w.mk} style={{height:Math.ceil(w.h/2)+'px'}}/><b>{w.name}</b>
        </button>)}
      </div>
    </div>
    <div className="table-wrap"><table className="data-table"><thead><tr><th>组员</th><th>状态</th>
      {v.cols.map(column=><th key={column.label} scope="col"><button type="button" aria-pressed={column.sel} title={column.title||undefined} onClick={column.pick}>{column.label}</button></th>)}
      <th><button type="button" aria-pressed={v.yesterdaySorted} onClick={v.sortYesterday}>昨天播放</button></th>
    </tr></thead><tbody>{v.rows.map(row=>row.isHead&&'title' in row?
      <tr key={row.id} className="g2-team-head"><th scope="row">{row.title}<small>{row.line2}</small></th><td>—</td>
        <td>{row.sub}<LeaderProgress row={row}/></td><td>{row.make}</td><td>{row.ready}</td><td>{row.jy}</td><td>{row.pub}</td><td>{row.rate}</td><td>{row.yesterdayPlays}</td></tr>:
      'open' in row?<tr key={row.id}><th scope="row"><button className="g2-link" type="button" aria-label={'看'+row.name+'的详情'} onClick={row.open}>
        <span className={row.pmOnline?'live-dot green':undefined}>{row.name}</span></button><small>{row.line2}</small></th>
        <td><span className={'tag '+(row.kind==='bad'?'red':row.kind==='warn'?'amber':'green')}>{row.tag}</span></td>
        <td>{row.sub}<LeaderProgress row={row}/></td><td>{row.make}</td><td>{row.ready}</td><td>{row.jy}</td><td>{row.pub}</td><td>{row.rate}</td>
        <td title={row.dataReadTime}>{row.yesterdayPlays}</td></tr>:null)}</tbody></table></div>
  </section>;
}

function DataCards({total,active,stuck,online,people,alerts,periodLabel,sorts}:{
  total?:Metrics;active:ReturnType<typeof selectedManage>;stuck?:number;online?:number;people?:number;alerts?:number;periodLabel:string;sorts?:Board['v']['metas'];
}){
  const anomaly=(stuck??0)+(alerts??0);
  return <>
    <div className="kpi-grid" aria-label="经营指标">
      <article className="kpi-card accent"><span>全口径成交 GMV</span><strong>{amount(active?.salesFen)}</strong><small>真读成交 · 带货号汇总</small></article>
      <article className="kpi-card"><span>{periodLabel}发片 / 交了</span><strong>{total?total.pub:'—'} <em>/ {total?total.sub:'—'} 条</em></strong><small>发布率 {total?total.rate+'%':'—'}</small></article>
      <article className="kpi-card"><span>异常卡住 / 违规号</span><strong className="g2-red">{stuck!=null&&alerts!=null?anomaly:'—'}</strong><small>卡住 {stuck??'—'} 条 · 掉线/违规 {alerts??'—'} 个</small></article>
      <article className="kpi-card"><span>在线员工</span><strong>{online??'—'} <em>/ {people??'—'} 人</em></strong></article>
    </div>
    {total&&<div className="g2-tags g2-secondary-metrics">
      {sorts?sorts.map(sort=><button key={sort.label} className="tag g2-sort-tag" type="button" aria-pressed={sort.cls==='on'} onClick={sort.go}>
        {sort.label} {sort.n} 条</button>):<>
        <span className="tag">正在做 {total.make} 条</span><span className="tag">可以发 {total.ready} 条</span>
        <span className="tag">剪映里 {total.jy} 条</span>
      </>}
      <span className="tag">卡住 {stuck??'—'} 条</span>
    </div>}
  </>;
}

export function OverviewData({user,dashboard,waveRef,festivalReminders=[]}:{
  user:CurrentUser;dashboard:Board;waveRef?:RefCallback<HTMLDivElement>;festivalReminders?:Reminder[];
}){
  const shell=useContext(CompanyHeaderContext);
  const metrics=useRef<HTMLDivElement>(null);
  const [selection,setGroup]=useState(currentGroup);
  useEffect(()=>{
    const read=()=>setGroup(currentGroup());
    window.addEventListener('popstate',read);
    return ()=>window.removeEventListener('popstate',read);
  },[]);
  const choose=(name:string)=>{
    const url=new URL(location.href);
    if(name)url.searchParams.set('group',name); else url.searchParams.delete('group');
    history.replaceState(history.state,'',url); setGroup(name);
  };
  const admin=user.role==='admin';
  const group=admin?selection:'';
  const {v,data,loaded,reload,readFailed}=dashboard;
  const money=useOverviewManage(overviewPeriodFor(data.period));
  const active=selectedManage(money?.value,group);
  const scope=data.groups.find(g=>g.id===group);
  const total=loaded?(group?scope:data.total):undefined;
  const online=loaded?(group?scope?.online:data.online):undefined;
  const people=loaded?(group?scope?.ppl:data.people):undefined;
  const stuck=loaded?(group?scope?.stuck:data.stuck):undefined;
  const sources=scope?{...data,total:scope,members:scope.members,groups:[scope],
    expiredVideos:data.expiredVideos?.filter(video=>scope.members.some(m=>m.id===video.userId))}:data;
  const periodLabel=data.period==='day'?'今日':v.plabel;
  const options=data.groups.length?data.groups:money?.value?.groups??[];
  const battle=v.aliveBattle&&scope?{
    ...v.aliveBattle,
    total:data.publishDay?.rows.find(row=>row.id===group)?.published??scope.pub,
    planned:data.publishDay?.rows.find(row=>row.id===group)?.planned,
    rank:v.aliveBattle.rank?.filter(row=>row.id===group),
  }:v.aliveBattle;
  return <main className="gemini-2 g2-overview-data">
    <CompanyPageHead title="实时经营总览" section="经营总览" description={(admin?'全公司':user.groupName)+' · '+v.dateText}>
      {admin&&<button type="button" className="g2-button primary" data-perf="download" onClick={v.exportIt}>导出日报</button>}
    </CompanyPageHead>
    <div className="toolbar">
      {admin&&<OverviewGroupPicker groups={options} group={group} onSelect={choose}/>}
      <div className="seg" role="group" aria-label="看哪段时间">{v.periods.map(p=><button type="button" key={p.label} aria-pressed={p.sel} onClick={p.pick}>{p.label}</button>)}</div>
      <OverviewReadTags data={money?.value} group={group}/>
    </div>
    {money?.error&&<p role="status">{money.error}</p>}
    <div className="g2-kpi-host" ref={metrics}>
      <DataCards {...{total,active,stuck,online,people,periodLabel}} alerts={accountAlerts(money?.value,group)} sorts={admin?undefined:v.metas}/>
    </div>
    {admin&&<OverviewGroupTable dashboard={loaded?data:undefined} manage={money?.value} group={group} periodLabel={periodLabel}
      read={{status:readFailed?'failed':loaded?'ready':'loading',retry:()=>void reload()}}/>}
    {!admin&&loaded&&<LeaderOutput v={v} waveRef={waveRef}/>}
    {shell&&<CompanyHomeAlerts store={shell.snapshots} onOpen={shell.openAlerts}/>}
    {loaded&&<>
      {admin&&<OverviewGroupBars groups={data.groups} group={group} onSelect={id=>choose(id===group?'':id)}/>}
      <div className="g2-overview-columns">
        <section className="panel g2-battle"><TodayBattle data={battle}/></section>
        <section className="panel g2-needs hb g2-overview-legacy"><div className="look-needs-host">
          {v.needYouLook}
          {festivalReminders.map(t=><div className="g2-festival-reminder" key={t.key}><span>{t.title}<small>{t.products}</small></span>
            <button type="button" className="g2-button" onClick={t.open}>看对标</button></div>)}
          <div className="g2-tags">
            {v.needYouFirst&&<button className="g2-button" type="button" onClick={v.needYouFirst.go}>{v.needYouFirst.act}</button>}
            {!admin&&<button type="button" data-perf="copy" className="g2-button" onClick={v.copyRemind}>{v.remindText}</button>}
          </div>
        </div></section>
      </div>
      {admin&&<OverviewTrend data={data} group={group}/>}
      {!admin&&<section className="panel"><header className="panel-head"><h2>全组数据</h2><small>{v.statsCap}</small></header>
        <div className="g2-tags g2-secondary-metrics">{v.stats.map(s=><span className="tag" title={s.title} key={s.label}>{s.label} {s.value} · {s.delta}</span>)}</div></section>}
      <section className="panel g2-sources hb g2-overview-legacy"><MakeSourceCounts data={sources} onRestored={dashboard.reload}/></section>
    </>}
    <AliveTicker root={metrics} anchor=".kpi-grid" label={scope?scope.name+'已发':v.aliveTickerLabel}
      value={loaded?(group?total?.pub:v.aliveTickerValue):undefined} series={group?undefined:v.aliveSeries}/>
    {!loaded&&<p className="g2-state" role="status">正在读取经营数据…</p>}
  </main>;
}
