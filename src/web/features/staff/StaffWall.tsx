
import {useCallback, useEffect, useMemo, useState} from 'react';
import type {Dashboard, Member} from '../../../shared/core/dashboard';
import type {CurrentUser} from '../../../shared/schema';
import {api} from '../../utils/api';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyDashboardSnapshot} from '../../hooks/company-header-context';
import {companyPaths} from '../../utils/company-navigation';
import {StaffDrawer, StaffNumbers, StaffTimeline, type StaffActivity} from './StaffDrawer';
import {dashboardPath, isToday, needsNudge, online, StaffAvatar, staffRole, staffText, timeOf, useStaffNudge, useStaffRead} from './StaffWorkspace';
import '../../styles/shell/staff-wall.css';
import '../../styles/company/company-gemini-2.css';

type Activities = {items: {userId: string; recent: StaffActivity[]}[]};
type Version = {clientVersion: string | null; old: boolean};
type Filters = {group: string; role: string; nudge: boolean; sort: string; name: string};
const initialFilters: Filters = {group: '', role: '', nudge: false, sort: 'nudge', name: ''};
const sortLabels = {nudge: '要催的在前', sub: '今天交片多→少', rate: '发布率低→高', seen: '最后在线近→远'};
const staleNote = (at: number) => '最新一轮没读到，显示的是 ' + timeOf(at) + ' 的数';
const status = (member: Member, now: number) => needsNudge(member) ? '需盯紧' : online(member, now) ? '在线' : '离线';
const staffPath = (id: string) => companyPaths.staff + '?' + new URLSearchParams({who: id});
const notifyAddress = () => window.dispatchEvent(new PopStateEvent('popstate'));
function openStaff(id: string) {
  history.pushState({staffDrawer: true}, '', staffPath(id));
  notifyAddress();
}
function closeStaff() {
  if (history.state?.staffDrawer) history.back();
  else {
    const url = new URL(location.href);
    url.searchParams.delete('who');
    history.replaceState(history.state, '', url);
    notifyAddress();
  }
}

function MemberCard({member: m, now, version, recent, activityStatus, busy, onNudge}: {
  member: Member; now: number; version?: Version; recent?: StaffActivity[];
  activityStatus: string; busy: boolean; onNudge: (m: Member) => void;
}) {
  const nudge = needsNudge(m), name = staffText(m.name);
  return <article className={'staff-card emp-card' + (nudge ? ' stuck' : '')} data-needs-nudge={nudge} aria-label={name}>
    <header className="staff-card-head emp-head"><StaffAvatar name={name}/><div className="staff-card-name">
      <div><h3>{name}</h3><span className="tag">{staffText(m.groupName)} · {staffRole(m)}</span>
        {version?.clientVersion && <span className={'tag ' + (version.old ? 'red' : 'green')}>{staffText(version.clientVersion)}{version.old ? ' · 旧版' : ''}</span>}</div>
      <small>管 {m.accounts.length} 个号 · 最后在线 {m.lastSeenAt == null ? '没上线过' : timeOf(m.lastSeenAt)}</small>
    </div><span className={'live-dot ' + (nudge ? 'warn' : online(m, now) ? 'green' : 'muted')}>{status(m, now)}</span></header>
    <StaffNumbers member={m}/>
    <StaffTimeline activity={recent?.slice(0, 3)} now={now} message={activityStatus}/>
    <footer className="emp-foot">{isToday(m.lastNudgeAt, now) && <small>上次催 {timeOf(m.lastNudgeAt!)}</small>}
      <div className="staff-card-actions">
        {nudge && <button type="button" className="staff-link" disabled={busy} onClick={() => onNudge(m)}>一键催办</button>}
        <a className="staff-button" href={staffPath(m.id)} onClick={e => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault(); openStaff(m.id);
        }}>进入员工工作台</a>
      </div></footer>
  </article>;
}

export function StaffWallPage({user, who}: {user: CurrentUser; who: string | null}) {
  const [filters, setFilters] = useState(initialFilters);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [versions, setVersions] = useState<Map<string, Version>>();
  const board = useStaffRead<Dashboard>(dashboardPath);
  const activity = useStaffRead<Activities>('/staff/activity?period=day');
  useCompanyDashboardSnapshot(board.data);
  const reload = useCallback(() => {void board.read(); void activity.read();}, [board.read, activity.read]);
  useEffect(() => {
    let interval: number | undefined;
    const stop = () => {window.clearInterval(interval); board.cancel(); activity.cancel();};
    const visibility = () => {
      stop();
      if (document.visibilityState !== 'visible') return;
      reload();
      interval = window.setInterval(reload, 60_000);
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {document.removeEventListener('visibilitychange', visibility); stop();};
  }, [reload, board.cancel, activity.cancel]);
  useEffect(() => {
    if (user.role !== 'admin') return;
    const controller = new AbortController();
    void api<{people: ({id: string} & Version)[]}>('/admin/users', {signal: controller.signal})
      .then(result => {
        if (!controller.signal.aborted) setVersions(new Map(result.people.map(({id, clientVersion, old}) => [id,{clientVersion,old}])));
      }).catch(() => {});
    return () => controller.abort();
  }, [user.id, user.role]);
  const nudge = useStaffNudge(board.read);
  const recent = useMemo(() => new Map(activity.data?.items.map(row => [row.userId, row.recent])), [activity.data]);
  const activityStatus = activity.error ? (activity.readAt == null ? '最近操作没读到' : staleNote(activity.readAt))
    : !activity.data ? '正在读…' : '';
  const data = board.data;
  const members = (data?.members || []).filter(m => m.status === 'active' && (user.role === 'admin' || m.groupId === user.groupId));
  const now = data?.now ?? 0;
  const connected = members.filter(m => online(m, now)).length;
  const urgent = members.filter(needsNudge).length;
  const search = filters.name.trim().toLocaleLowerCase();
  const shown = members.filter(m => (!filters.group || m.groupId === filters.group) &&
    (!filters.role || (filters.role === 'lead' ? m.teamLead : m.role === 'member' && !m.teamLead)) &&
    (!filters.nudge || needsNudge(m)) && staffText(m.name).toLocaleLowerCase().includes(search));
  shown.sort((a, b) => {
    if (filters.sort === 'sub') return b.sub - a.sub;
    if (filters.sort === 'rate') return a.rate - b.rate;
    if (filters.sort === 'seen') return (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0);
    return Number(needsNudge(b)) - Number(needsNudge(a));
  });
  const groups = new Map<string, Member[]>();
  for (const member of shown) {
    const group = groups.get(member.groupId);
    if (group) group.push(member);
    else groups.set(member.groupId, [member]);
  }
  const groupOrder = (data?.groups ?? []).map(g=>g.id);
  const listed = [...groupOrder, ...[...groups.keys()].filter(id=>!groupOrder.includes(id))];
  const change = (patch: Partial<Filters>) => setFilters(previous => ({...previous, ...patch}));
  const member = data?.members.find(row => row.id === who);
  const version = (id: string) => user.role === 'admin' ? versions?.get(id) : undefined;
  return <main ref={setHost} className="staff-page staff-wall gemini-2">
    <CompanyPageHead title="员工实时状态墙" section="账号与人员"
      metric={data && <><b>{connected} / {members.length}</b><small>人在线</small></>}/>
    {!data && board.error ? <div className="staff-panel staff-empty" role="alert">员工状态没读到，{staffText(board.error.message)} <button type="button" className="staff-button" onClick={reload} disabled={board.loading}>重试</button></div> :
      !data ? <p role="status" className="staff-empty">正在读…</p> : <>
        {board.error && <p role="status"><small>{staleNote(data.now)}</small></p>}
        <div className="toolbar">
          {user.role === 'admin' && <div className="seg" aria-label="筛选员工组">
            {[{id:'',name:'全部组'}, ...data.groups].map(g => <button type="button" key={g.id} aria-pressed={filters.group === g.id} onClick={()=>change({group:g.id})}>{staffText(g.name)}</button>)}
          </div>}
          <div className="seg" aria-label="按身份筛选">
            {[['','全部身份'],['member','组员'],['lead','小组长']].map(([role,label]) => <button type="button" key={role} aria-pressed={filters.role === role} onClick={()=>change({role})}>{label}</button>)}
          </div>
          <button className={'g2-button ' + (filters.nudge ? 'danger' : '')} type="button" aria-pressed={filters.nudge} onClick={()=>change({nudge:!filters.nudge})}>只看要催的（{urgent}）</button>
          <div className="staff-search-tools"><input type="search" aria-label="搜名字" placeholder="搜名字" value={filters.name} onChange={e => change({name:e.target.value})}/>
            <label>排序 <select value={filters.sort} onChange={e => change({sort:e.target.value})}>
              {Object.entries(sortLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label></div>
        </div>
        <div className="g2-tags">
          <span className="tag green">在线 {connected} / {members.length} 人</span>
          <button type="button" className="tag amber" onClick={()=>change({group:'',role:'',nudge:true,name:''})}>今天还没交片 {members.filter(m=>m.sub===0).length} 人 · 看是谁</button>
          <span className="tag red">有待核对任务 {members.filter(m=>(m.stuck??0)>0).length} 人 · {members.reduce((sum,m)=>sum+(m.stuck??0),0)} 条</span>
          <span className="tag">今天零发布 {members.filter(m=>m.pub===0).length} 人</span>
        </div>
        {listed.map(id => {
          const group = groups.get(id);
          if (!group?.length) return null;
          return <section className="emp-group" key={id}><h2>{staffText(group[0].groupName)} <small>· {group.length} 人 · 在线 {group.filter(m=>online(m,now)).length}</small></h2>
            <div className="staff-grid emp-grid">{group.map(m => <MemberCard key={m.id} member={m} now={now} version={version(m.id)} recent={activity.data ? recent.get(m.id) ?? [] : undefined}
              activityStatus={activityStatus} busy={nudge.busy} onNudge={nudge.send}/>)}</div></section>;
        })}
        {!shown.length && <p className="staff-empty">{search ? '没有叫这个名字的人' : filters.nudge ? '没有要催的人' : '这里还没有人'}</p>}
      </>}
    {nudge.message && <p className="staff-toast" role="status">{nudge.message}</p>}
    {who && host && <StaffDrawer key={who} id={who} host={host} member={member} now={now} version={version(who)?.clientVersion}
      recent={activity.data ? recent.get(who) ?? [] : undefined} activityStatus={activityStatus} board={board} nudge={nudge} onClose={closeStaff}/>}
  </main>;
}
