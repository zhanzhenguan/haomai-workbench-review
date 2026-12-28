import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import type {Dashboard, Member} from '../../../shared/core/dashboard';
import {editingQueueBadge,type EditingQueueState} from '../../../shared/editing/editing-queue';
import {managePlays} from '../../../shared/core/manage';
import type {CaptureAccountRead} from '../../../server/modules/publish/publication-review';
import {api, copyText, HttpError} from '../../utils/api';
import {CoverImage} from '../../components/CoverImage';

export const dashboardPath = '/dashboard?period=day';
const hour = 3_600_000;
const day = 24 * hour;
const beijingDay = (at: number) => Math.floor((at + 8 * hour) / day);
const clock = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const date = new Intl.DateTimeFormat('en-US', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit'});

export const timeOf = (at: number) => clock.format(at);
export const isToday = (at: number | null | undefined, now: number) => at != null && beijingDay(at) === beijingDay(now);
export function relativeTime(at: number, now: number, activity = false) {
  if (isToday(at, now)) return timeOf(at);
  if (beijingDay(at) === beijingDay(now) - 1) return activity ? '昨天' : '昨天 ' + timeOf(at);
  return date.format(at).replace('/', '-');
}
function datedTime(at: number | null | undefined, now: number) {
  if (at == null) return '—';
  return (isToday(at, now) ? '' : date.format(at).replace('/', '-') + ' ') + timeOf(at);
}
export const staffText = (value: string | null | undefined) =>
  (value || '').replace(/(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d[-\s]?(?:\d{4}|\*{4})[-\s]?\d{4}(?!\d)/gu, '（已隐藏）');
export const lastOnline = (m: Member, now: number) => m.lastSeenAt == null ? '没上线过' : relativeTime(m.lastSeenAt, now);
export const online = (m: Member, now: number) => m.lastSeenAt != null && m.lastSeenAt >= now - hour;
export const needsNudge = (m: Member) => m.sub === 0 || (m.stuck ?? 0) > 0 || (m.returned ?? 0) > 0 || m.kind === 'bad';
export const staffRole = (member: Member) => member.teamLead ? '小组长' : member.role === 'leader' ? '组长' : '组员';
export function StaffIdentity({member}: {member: Member}) {
  return <span className="staff-tag">{staffText(member.groupName)} · {staffRole(member)}
    {member.teamLeadName && ' · 跟 ' + staffText(member.teamLeadName)}</span>;
}
export function StaffStatus({member: m, now}: {member: Member; now: number}) {
  let tone = 'quiet', label = '今天没上线';
  if ((m.stuck ?? 0) > 0) { tone = 'warn'; label = '待核对 ' + m.stuck + ' 条'; }
  else if ((m.returned ?? 0) > 0) { tone = 'warn'; label = '被退回 ' + m.returned + ' 条'; }
  else if (m.sub === 0) { tone = 'warn'; label = '今天还没交'; }
  else if (m.kind === 'bad') { tone = 'warn'; label = staffText(m.tag); }
  else if (online(m, now)) { tone = 'ok'; label = '在线'; }
  else if (m.lastSeenAt != null && isToday(m.lastSeenAt, now)) label = Math.floor((now - m.lastSeenAt) / hour) + ' 小时没上线';
  return <span className="staff-status" data-tone={tone}>{label}</span>;
}
export function StaffAvatar({name}: {name: string}) {
  return <span aria-hidden="true" className="staff-avatar">{Array.from(staffText(name)).at(-1) || '人'}</span>;
}

type ReadState<T> = {data?: T; readAt?: number; error?: Error; unavailable?: HttpError; loading: boolean};
export function useStaffRead<T>(path: string, {employeeSnapshot = false} = {}) {
  const [state, setState] = useState<ReadState<T>>({loading: true});
  const current = useRef<AbortController>();
  const cancel = useCallback(() => current.current?.abort(), []);
  useEffect(() => cancel, [cancel, path]);
  const read = useCallback(async () => {
    cancel();
    const controller = new AbortController();
    current.current = controller;
    setState(previous => ({...previous, loading: true}));
    try {
      const data = await api<T>(path, {signal: controller.signal, timeoutMs: 20_000});
      if (!controller.signal.aborted) setState({data, readAt: Date.now(), loading: false});
    } catch (e) {
      if (controller.signal.aborted) return;
      const error = e instanceof Error ? e : new Error('读取失败');
      // A temporary failure after an explicit denial must not reveal a cached workspace.
      const unavailable = e instanceof HttpError && (e.status === 401 || e.status === 403 || (employeeSnapshot && e.status === 404)) ? e : undefined;
      setState(previous => ({...previous, error, unavailable: unavailable ?? previous.unavailable, loading: false}));
    }
  }, [path, cancel, employeeSnapshot]);
  return {...state, read, cancel};
}

export function useStaffNudge(reloadDashboard: () => Promise<void>) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 5_000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), []);
  async function send(m: Member) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage('');
    try {
      await copyText(m.msg);
      if (controller.signal.aborted) return;
      await api('/dashboard/nudges', {method: 'POST', body: {messages: [{targetId: m.id, text: m.msg}]}, signal: controller.signal});
      if (controller.signal.aborted) return;
      setMessage('已复制，去微信发给 ' + staffText(m.name));
      await reloadDashboard();
    } catch (e) {
      if (!controller.signal.aborted) setMessage(staffText(e instanceof Error ? e.message : '催的记录没保存'));
    } finally {
      pending.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return {busy, message, send};
}

const glyphs = {
  people: 'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M21 20v-1a4 4 0 0 0-3-4M16.5 3.5a4 4 0 0 1 0 7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  alert: 'M12 3 2 20h20zM12 9v4m0 3v.5',
  send: 'm3 10 18-7-7 18-3-8zM11 13 21 3',
  cut: 'M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 9l12 11M8 14 20 3',
  play: 'M7 4v16l13-8z',
  list: 'M8 6h12M8 12h12M8 18h12M3 6h1M3 12h1M3 18h1',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0z',
};
function Glyph({kind}: {kind: keyof typeof glyphs}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[kind]}/></svg>;
}
export function StaffMetric({label, value, unit, hint, icon, accent}: {
  label: string; value: number; unit: string; hint?: ReactNode; icon: keyof typeof glyphs; accent?: boolean;
}) {
  return <div className="staff-metric" data-accent={accent || undefined}>
    <span className="staff-metric-label">{label}<Glyph kind={icon}/></span>
    <span className="staff-metric-value"><b>{value}</b> {unit}</span>{hint && <small>{hint}</small>}
  </div>;
}

type WorkItem = {
  id: string; st: 'make' | 'pub' | 'jy' | 'done'; img?: string; title?: string; displayName?: string;
  product?: string; account?: string; editingQueueState?: EditingQueueState; editingQueueReason?: string;
  publishStalled: boolean; submittedAt?: number; completedAt?: number | null; importedAt?: number | null;
  when?: string; repeatSourceOnly?: boolean;
};
type Assignment = {id: string; createdAt: number; note?: string; source?: Pick<WorkItem, 'displayName' | 'title' | 'img' | 'product' | 'account'> | null};
type Snapshot = {
  now: number; items: WorkItem[]; accounts: {id: string; name?: string; accountRead: CaptureAccountRead}[];
  todayPublished: number; publishDay: {planned: number; published: number; nextAt: number | null};
  stats: {plays: number; likes: number; shares: number; series: {pub: number}[]}; assignments: Assignment[];
};
const tabNames = {pub: '可以发', make: '正在做', jy: '剪映里', returned: '被退回', done: '今天发了', assignments: '组长派的'} as const;
type Tab = keyof typeof tabNames;
const tabs = Object.keys(tabNames) as Tab[];

function itemStatus(item: WorkItem) {
  if (item.editingQueueState === 'returned') return {label: '被退回', tone: 'bad', reason: staffText(item.editingQueueReason)};
  if (item.st === 'make') {
    const badge=editingQueueBadge(item);
    return {label:badge.label,title:badge.title,tone:item.editingQueueState==='stuck'?'bad':undefined};
  }
  if (item.st === 'pub') return item.publishStalled ? {label: '发布没成', tone: 'bad'} : {label: '可以发', tone: 'ok'};
  return {label: item.st === 'jy' ? '剪映里' : '已发', tone: item.st === 'done' ? 'ok' : undefined};
}
function itemTime(item: WorkItem, now: number) {
  if (item.st === 'done') return staffText(item.when).replace(date.format(now) + ' ', '') || '—';
  if (item.st === 'jy' && item.importedAt != null) return datedTime(item.importedAt, now) + ' 导入';
  if (item.st !== 'make' && item.completedAt != null) return datedTime(item.completedAt, now) + ' 做好';
  return item.submittedAt == null ? '—' : datedTime(item.submittedAt, now) + ' 交';
}

function WorkList({snapshot, member}: {snapshot: Snapshot; member: Member}) {
  const [tab, setTab] = useState<Tab>('pub');
  const {items, assignments, now, publishDay} = snapshot;
  // The snapshot marks scheduled items "done" too. Only "MM/DD HH:mm 已发" is a publication.
  const dayPrefix = date.format(now) + ' ';
  const lists = {
    pub: items.filter(row => row.st === 'pub'),
    make: items.filter(row => row.st === 'make'),
    jy: items.filter(row => row.st === 'jy'),
    returned: items.filter(row => row.editingQueueState === 'returned'),
    done: items.filter(row => row.st === 'done' && !row.repeatSourceOnly && row.when?.startsWith(dayPrefix) && row.when.endsWith(' 已发')),
  };
  const count = (t: Tab) => t === 'assignments' ? assignments.length : lists[t].length;
  const stalled = lists.pub.filter(row => row.publishStalled).length;
  return <>
    <div className="staff-metrics staff-work-metrics">
      <StaffMetric label="正在做" icon="clock" value={lists.make.length} unit="条" hint={member.stuck ? '待核对 ' + member.stuck : undefined}/>
      <StaffMetric label="可以发" icon="play" value={lists.pub.length} unit="条" hint={'发布没成 ' + stalled} accent/>
      <StaffMetric label="剪映里" icon="cut" value={lists.jy.length} unit="条"/>
      <StaffMetric label="今天已发" icon="send" value={snapshot.todayPublished} unit="条"/>
      <StaffMetric label="发布单" icon="list" value={publishDay.published} unit={'/ ' + publishDay.planned + ' 条'}
        hint={publishDay.nextAt == null ? undefined : '下一条 ' + timeOf(publishDay.nextAt)}/>
    </div>
    <div className="staff-columns">
      <section className="staff-panel staff-work-list">
        <div role="tablist" aria-label="工作台片子" className="staff-tabs">
          {tabs.map(t => <button key={t} type="button" role="tab" id={'staff-tab-' + t} aria-selected={tab === t} aria-controls="staff-work-rows" onClick={() => setTab(t)}>
            {tabNames[t]} <small data-returned={t === 'returned' && count(t) > 0 || undefined}>{count(t)}</small>
          </button>)}
        </div>
        <div role="tabpanel" id="staff-work-rows" aria-labelledby={'staff-tab-' + tab}>
          {!count(tab) ? <p className="staff-empty">没有</p> : tab === 'assignments' ?
            <ul className="staff-assignments">{assignments.map(a => <li key={a.id}><b>{staffText(a.source?.displayName || a.source?.title) || '来源片名未提供'}</b>
              <span>派单备注 · {staffText(a.note) || '无'}</span><time>{datedTime(a.createdAt, now)}</time></li>)}</ul> :
            <table className="staff-items"><thead><tr><th>片子</th><th>号</th><th>状态</th><th>时间</th></tr></thead>
              <tbody>{lists[tab].map(item => {
                const status = itemStatus(item);
                return <tr key={item.id}>
                  <td><div className="staff-film"><CoverImage src={item.img} alt=""/><div><b>{staffText(item.displayName || item.title) || '未命名片子'}</b><small>{staffText(item.product) || '—'}</small></div></div></td>
                  <td data-label="号">{staffText(item.account) || '—'}</td>
                  <td data-label="状态"><span className="staff-tag" data-tone={status.tone} title={status.title}>{status.label}</span>{status.reason && <small className="staff-reason">{status.reason}</small>}</td>
                  <td data-label="时间">{itemTime(item, now)}</td>
                </tr>;
              })}</tbody></table>}
        </div>
      </section>
      <aside className="staff-side">
        <section className="staff-panel"><h2>他的号</h2>{snapshot.accounts.length ?
          <ul className="staff-accounts">{snapshot.accounts.map(a => {
            const read = a.accountRead;
            let label = '还没读过', tone = 'quiet';
            if (read.result != null) {
              if (read.loginRequiredAt != null) { label = '要扫码 · 从 ' + datedTime(read.loginRequiredAt, now) + ' 起'; tone = 'bad'; }
              else if (read.lastOkAt != null) { label = '读数正常 · ' + datedTime(read.lastOkAt, now); tone = 'ok'; }
              else label = '没读到 · ' + datedTime(read.capturedAt, now);
            }
            return <li key={a.id}><b>{staffText(a.name) || '未命名的号'}</b><span className="staff-status" data-tone={tone}>{label}</span></li>;
          })}</ul> : <p className="staff-empty">没有</p>}</section>
        <section className="staff-panel"><h2>近 7 天</h2><dl className="staff-stats">
          {([['播放', snapshot.stats.plays], ['点赞', snapshot.stats.likes], ['转发', snapshot.stats.shares],
            ['发了', snapshot.stats.series.reduce((sum, d) => sum + d.pub, 0)]] as const).map(([name, n]) =>
              <div key={name}><dt>{name}</dt><dd>{name === '发了' ? n.toLocaleString('zh-CN') + ' 条' : managePlays(n).replace('万', ' 万')}</dd></div>)}
        </dl></section>
      </aside>
    </div>
  </>;
}


export type StaffBoardRead = ReturnType<typeof useStaffRead<Dashboard>>;
export type StaffNudge = ReturnType<typeof useStaffNudge>;

export function StaffWorkspace({id, board, header}: {
  id: string; board: StaffBoardRead; header: (member: Member | undefined, body: ReactNode) => ReactNode;
}) {
  const snapshot = useStaffRead<Snapshot>('/staff/' + encodeURIComponent(id) + '/workspace', {employeeSnapshot: true});
  useEffect(() => {void snapshot.read();}, [snapshot.read]);
  const reload = () => {void snapshot.read(); void board.read();};
  const m = board.data?.members.find(row => row.id === id);
  const unavailable = snapshot.unavailable ?? board.unavailable;
  const status = unavailable?.status;
  const error = status === 403 ? '没有权限看这个人的工作台' : status === 404 ? '找不到这个人'
    : staffText(unavailable?.message || (!snapshot.data && snapshot.error?.message) || (!board.data && board.error?.message) || '') ||
      (board.data && !m && snapshot.data ? '找不到这个人' : '');
  const visible = !error && snapshot.data ? m : undefined;
  const refreshFailed = visible && (snapshot.error || board.error);
  const name = visible ? staffText(visible.name) : '';
  return header(visible, <>
    <div className="staff-readonly"><Glyph kind="eye"/>
      <div className="staff-readonly-details">
        <span className="staff-readonly-text"><b>只能看，不能改。</b>这是服务器上看到的{name || '这位同事'}的工作台，他电脑上的剪映草稿看不到。你看过会记在操作日志里。</span>
        <div className="staff-readonly-actions">
          {refreshFailed && <small role="status">刚才没刷新成功</small>}
          {snapshot.data && !unavailable && <time>{timeOf(snapshot.data.now)} 读的</time>}
          <button type="button" className="staff-link" onClick={reload} disabled={snapshot.loading || board.loading}>刷新</button>
        </div>
      </div>
    </div>
    {error ? <p className="staff-empty staff-panel" role="alert">{error}</p> : !snapshot.data || !visible || !board.data ?
      <p role="status" className="staff-empty">正在读…</p> : <>
        <section className="staff-person staff-panel"><StaffAvatar name={name}/>
          <div className="staff-person-details">
            <div className="staff-person-tags"><StaffIdentity member={visible}/><StaffStatus member={visible} now={board.data.now}/></div>
            <small className="staff-person-meta"><span>最后在线 {lastOnline(visible, board.data.now)}</span><span>{snapshot.data.accounts.length} 个号</span>
              <span>{isToday(visible.lastNudgeAt, board.data.now) ? '上次催 ' + timeOf(visible.lastNudgeAt!) : '今天没催过'}</span></small>
          </div>
        </section>
        <WorkList snapshot={snapshot.data} member={visible}/>
      </>}
  </>);
}
