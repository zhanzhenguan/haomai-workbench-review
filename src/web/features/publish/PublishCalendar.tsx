
import * as Dialog from '@radix-ui/react-dialog';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {CalendarCounts, PublishCalendarDay, PublishCalendarMonth} from '../../../shared/publish/publish-calendar';
import type {CurrentUser} from '../../../shared/schema';
import {api} from '../../utils/api';
import {FestivalPanel} from '../data/BenchmarkUI';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import '../../styles/company/company-gemini-2.css';

const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(Date.now());
const weekdayLabels = ['周一','周二','周三','周四','周五','周六','周日'];
const dayMs=86_400_000;
const monthNumber = (month: string) => new Date(month+'-01T00:00:00Z').getTime();
function changeMonth(month: string, delta: number) {
  const at = new Date(monthNumber(month));
  at.setUTCMonth(at.getUTCMonth()+delta);
  return at.toISOString().slice(0,7);
}
function displayedDays(month: string) {
  const start=monthNumber(month), end=monthNumber(changeMonth(month,1));
  const offset=(new Date(start).getUTCDay()+6)%7;
  const first=start-offset*dayMs, length=Math.ceil(((end-first)/dayMs)/7)*7;
  return Array.from({length},(_,index)=>new Date(first+index*dayMs).toISOString().slice(0,10));
}
const unknownCounts = {planned:0,published:0,failed:0};
const hasCounts = (c: CalendarCounts) => c.planned>0||c.published>0||c.failed>0;
type Group = {id:string;name:string};

export function PublishCalendarPage({user}: {user:CurrentUser}) {
  const currentDay=today();
  const [month,setMonth]=useState(()=>currentDay.slice(0,7));
  const [group,setGroup]=useState('');
  const [groups,setGroups]=useState<Group[]>([]);
  const [data,setData]=useState<PublishCalendarMonth>();
  const [day,setDay]=useState('');
  const [detail,setDetail]=useState<PublishCalendarDay>();
  const [error,setError]=useState('');
  const [dayError,setDayError]=useState('');
  const [revision,setRevision]=useState(0);
  const [host,setHost]=useState<HTMLElement|null>(null);
  const festivalsRef=useRef<HTMLElement>(null);
  const refreshFestivals=useCallback(()=>setRevision(n=>n+1),[]);
  const admin=user.role==='admin';
  useEffect(()=>{
    if (!admin) return;
    const controller=new AbortController();
    api<Group[]>('/groups',{signal:controller.signal}).then(result=>{
      if (!controller.signal.aborted) setGroups(result);
    }).catch(()=>{});
    return ()=>controller.abort();
  },[admin]);
  useEffect(()=>{
    const controller=new AbortController();
    setData(undefined); setError('');
    const q=new URLSearchParams({month});
    if (group) q.set('group',group);
    api<PublishCalendarMonth>('/manage/publish-calendar?'+q,{signal:controller.signal}).then(result=>{
      if (!controller.signal.aborted) setData(result);
    }).catch(e=>{if (!controller.signal.aborted) setError(e.message);});
    return ()=>controller.abort();
  },[month,group,revision]);
  useEffect(()=>{
    setDetail(undefined); setDayError('');
    if (!day) return;
    const controller=new AbortController();
    const q=new URLSearchParams({day});
    if (group) q.set('group',group);
    api<PublishCalendarDay>('/manage/publish-calendar/day?'+q,{signal:controller.signal}).then(result=>{
      if (!controller.signal.aborted) setDetail(result);
    }).catch(e=>{if (!controller.signal.aborted) setDayError(e.message);});
    return ()=>controller.abort();
  },[day,group]);
  useEffect(()=>{
    if (location.hash==='#festivals'&&data) festivalsRef.current?.scrollIntoView({block:'start'});
  },[data]);
  const cells=new Map(data?.month===month?data.days.map(row=>[row.day,row]):[]);
  const festivals=new Map<string,string[]>();
  for (const festival of data?.festivals??[]) {
    const entries=festivals.get(festival.day);
    if (entries) entries.push(festival.name);
    else festivals.set(festival.day,[festival.name]);
  }
  const [year,mm]=month.split('-');
  return <main ref={setHost} className="gemini-2 publish-calendar">
    <CompanyPageHead title="全组排片日历" section="经营总览" description="按天看各达人排了多少、发了多少"/>
    {admin&&<div className="toolbar"><div className="seg" aria-label="按组筛选">
      {[{id:'',name:'全公司'},...groups].map(g=><button type="button" key={g.id} aria-pressed={group===g.id} onClick={()=>setGroup(g.id)}>{g.name}</button>)}
    </div></div>}
    <section className="panel" aria-label="月历">
      <header className="panel-head">
        <div className="calendar-title"><button className="g2-button" type="button" aria-label="上个月" onClick={()=>setMonth(m=>changeMonth(m,-1))}>‹</button>
          <h2>{year} 年 {Number(mm)} 月 · 全组排片日历</h2>
          <button className="g2-button" type="button" aria-label="下个月" onClick={()=>setMonth(m=>changeMonth(m,1))}>›</button></div>
        <div className="g2-tags"><span className="tag orange">发片排期</span><span className="tag green">节日</span></div>
      </header>
      {error ? <p role="alert" className="g2-state">排片没读到 · {error} <button className="g2-button" type="button" onClick={refreshFestivals}>重试</button></p>:
        !data&&<p role="status" className="g2-state">正在读取排片…</p>}
      <div className="calendar-grid">
        {weekdayLabels.map(label=><div className="cal-weekday" key={label}>{label}</div>)}
        {displayedDays(month).map(value=>{
          const row=cells.get(value)??unknownCounts, names=festivals.get(value)??[], current=value===currentDay;
          const label=[value,hasCounts(row)&&'排 '+row.planned+' · 发 '+row.published,row.failed>0&&'没成 '+row.failed,...names].filter(Boolean).join(' · ');
          return <button className={'cal-cell'+(current?' today':'')+(!value.startsWith(month)?' other':'')} type="button" aria-label={label} aria-current={current?'date':undefined} key={value} onClick={()=>setDay(value)}>
            <span className="cal-day-num">{Number(value.slice(-2))}{current&&<small>今天</small>}</span>
            {hasCounts(row)&&<span className="cal-event orange" title={'排 '+row.planned+' · 发 '+row.published}>排 {row.planned} · 发 {row.published}</span>}
            {row.failed>0&&<span className="cal-event red">没成 {row.failed}</span>}
            {names.map((name,index)=><span className="cal-event green" title={name} key={name+index}>{name}</span>)}
          </button>;
        })}
      </div>
    </section>
    {admin&&<section className="panel calendar-festivals" id="festivals" aria-labelledby="calendar-festivals-heading" ref={festivalsRef}>
      <FestivalPanel user={user} onCalendarChanged={refreshFestivals}/>
    </section>}
    {day&&host&&<Dialog.Root open onOpenChange={open=>{if(!open) setDay('');}}>
      <Dialog.Portal container={host}>
        <Dialog.Overlay className="g2-dialog-overlay"/>
        <Dialog.Content className="g2-modal" aria-describedby={undefined}>
          <header className="drawer-head"><Dialog.Title>{day} · 排片详情</Dialog.Title><Dialog.Close aria-label="关闭排片详情">×</Dialog.Close></header>
          <div className="drawer-body">
            {dayError?<p role="alert">排片详情没读到 · {dayError}</p>:!detail?<p role="status">正在读取…</p>:
              !detail.groups.length?<p>当天没有排片记录。</p>:detail.groups.map(g=><section className="calendar-group" key={g.groupId}><h3>{g.name}</h3>
                {g.talents.map(t=><section key={t.talentId??'unassigned'}><h4>{t.name}</h4>
                  <div className="table-wrap"><table className="data-table"><thead><tr><th>视频号</th><th>排了</th><th>发了</th><th>没成</th></tr></thead>
                    <tbody>{t.accounts.map(a=><tr key={a.accountId}><th scope="row">{a.name}</th><td>{a.planned}</td><td>{a.published}</td><td>{a.failed}</td></tr>)}</tbody>
                  </table></div>
                </section>)}</section>)}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </main>;
}
