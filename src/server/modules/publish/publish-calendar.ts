
import type {FastifyPluginAsync, FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {CalendarCounts, PublishCalendarDay, PublishCalendarMonth} from '../../../shared/publish/publish-calendar.js';
import {ApiError, DAY, getUser, type UserRow} from '../../auth/auth.js';
import {festivalDate} from '../benchmark/benchmark-domain.js';
import {dayStart} from '../dashboard/dashboard.js';
import type {LedgerDatabase} from '../../db.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {plannedSeat, publishedSeat, publishFacts, publishSeat} from './publish-day.js';
import {openStaffReader} from '../staff/staff.js';

const monthQuery = z.object({month: z.string().regex(/^(?!0000-01|9999-12)\d{4}-(0[1-9]|1[0-2])$/), group: z.string().min(1).max(100).optional()});
const dayQuery = z.object({day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), group: monthQuery.shape.group});
const shanghaiDay = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
const monday = (time: number) => time - ((new Date(time + 8 * 3600_000).getUTCDay() + 6) % 7) * DAY;
const empty = (): CalendarCounts => ({planned: 0, published: 0, failed: 0});
type CalendarGroup = PublishCalendarDay['groups'][number];
type CalendarTalent = CalendarGroup['talents'][number];
type CalendarAccount = CalendarTalent['accounts'][number];
type AccountLabel = {id: string; name: string; talentId: string | null; talentName: string | null};
type Seat = {groupId: string; groupName: string; accountId: string; status: number};
const failed = 4;

function calendarSeats(db: LedgerDatabase, viewer: UserRow, group: string | undefined, start: number, end: number, now: number) {
  if (viewer.role === 'leader' && group && group !== viewer.group_id)
    throw new ApiError(403, 'FORBIDDEN', '只能查看本组排片');
  const legacyDemoGroups = !!viewer.demo && !permissionFlags.isolateDemo;
  // Keep the same video owners as the dashboard, including disabled users with historical output.
  const users = (db.prepare(`SELECT u.id,u.group_id,g.name group_name FROM users u JOIN groups g ON g.id=u.group_id
    ${legacyDemoGroups ? '' : 'AND g.demo=u.demo'} WHERE u.demo=? ORDER BY u.created_at,u.id`)
    .all(viewer.demo) as {id: string; group_id: string; group_name: string}[])
    .filter(user => (viewer.role === 'admin' || user.group_id === viewer.group_id) && (!group || user.group_id === group));
  const owners = new Map(users.map(user => [user.id, user]));
  const days = new Map<number, Map<string, Seat>>();
  if (!users.length) return days;
  for (const fact of publishFacts(db, [...owners.keys()], start, Math.min(now,end-1), end, true)) {
    const at = fact.published_at ?? fact.scheduled_at;
    if (at === null) continue;
    const day = dayStart(at);
    const status = fact.result === 'failed' ? failed : publishSeat(fact,day,now);
    if (!status) continue;
    let seats = days.get(day);
    if (!seats) days.set(day, seats = new Map());
    const key = JSON.stringify([fact.owner, fact.repeat_id || fact.video_id, fact.account_id]);
    const seat = seats.get(key);
    if (seat) seat.status |= status;
    else {
      const owner = owners.get(fact.owner)!;
      seats.set(key, {groupId: owner.group_id, groupName: owner.group_name, accountId: fact.account_id, status});
    }
  }
  return days;
}

function addSeat(counts: CalendarCounts, status: number) {
  if (status & plannedSeat) counts.planned++;
  if (status & publishedSeat) counts.published++;
  else if (status & failed) counts.failed++;
}

export function readCalendarMonth(db: LedgerDatabase, viewer: UserRow, month: string, group: string | undefined, now: number): PublishCalendarMonth {
  const start = Date.parse(month + '-01T00:00:00+08:00');
  const next = new Date(start + 8 * 3600_000);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const first = monday(start), end = monday(dayStart(next.getTime()) + 6 * DAY);
  const seats = calendarSeats(db, viewer, group, first, end, now);
  const days: PublishCalendarMonth['days'] = [];
  for (let at = first; at < end; at += DAY) {
    const total = empty(), groups = new Map<string, CalendarCounts>();
    for (const seat of seats.get(at)?.values() ?? []) {
      let groupCounts = groups.get(seat.groupId);
      if (!groupCounts) groups.set(seat.groupId, groupCounts = empty());
      addSeat(total, seat.status);
      addSeat(groupCounts, seat.status);
    }
    days.push({day: shanghaiDay(at), ...total, groups: [...groups].map(([groupId, counts]) => ({groupId, ...counts}))});
  }
  const lower = days[0].day, upper = shanghaiDay(end);
  const festivals: PublishCalendarMonth['festivals'] = [];
  const rules = db.prepare('SELECT name, kind, rule FROM festivals ORDER BY name, id').all() as {name: string; kind: string; rule: string}[];
  for (const {name, kind, rule} of rules) {
    const seen = new Set<string>();
    for (let year = Number(lower.slice(0, 4)) - 1; year <= Number(upper.slice(0, 4)); year++) {
      try {
        const day: string = festivalDate(rule, year).toYmd();
        if (day >= lower && day < upper && !seen.has(day)) {
          festivals.push({day, name, kind});
          seen.add(day);
        }
      } catch {
        // Some rules have no occurrence in a particular year.
      }
    }
  }
  festivals.sort((a,b) => a.day.localeCompare(b.day));
  return {month, days, festivals};
}

export function readCalendarDay(db: LedgerDatabase, viewer: UserRow, day: string, group: string | undefined, now: number): PublishCalendarDay {
  const start = Date.parse(day + 'T00:00:00+08:00');
  if (!Number.isFinite(start) || shanghaiDay(start) !== day)
    throw new ApiError(400, 'INVALID_DAY', '请输入有效日期');
  const seats = [...(calendarSeats(db, viewer, group, start, start + DAY, now).get(start)?.values() ?? [])];
  const ids = [...new Set(seats.map(seat => seat.accountId))];
  const labels = db.prepare(`SELECT a.id,a.name,t.id talentId,t.name talentName FROM accounts a
    LEFT JOIN library_talents t ON t.id=a.talent_id AND t.demo=a.demo
    WHERE a.demo=? AND a.id IN (SELECT value FROM json_each(?))`).all(viewer.demo, JSON.stringify(ids)) as AccountLabel[];
  const accounts = new Map(labels.map(label => [label.id, label]));
  const groups = new Map<string, CalendarGroup>();
  const talents = new Map<string, CalendarTalent>();
  const rows = new Map<string, CalendarAccount>();
  for (const seat of seats) {
    const label = accounts.get(seat.accountId);
    const groupKey = seat.groupId;
    const talentKey = JSON.stringify([groupKey, label?.talentId ?? null]);
    const accountKey = JSON.stringify([talentKey, seat.accountId]);
    let groupRow = groups.get(groupKey);
    let talent = talents.get(talentKey);
    let account = rows.get(accountKey);
    if (!groupRow) {
      groupRow = {groupId: groupKey, name: seat.groupName, ...empty(), talents: []};
      groups.set(groupKey, groupRow);
    }
    if (!talent) {
      talent = {talentId: label?.talentId ?? null, name: label?.talentName ?? '未绑定达人', ...empty(), accounts: []};
      talents.set(talentKey, talent);
      groupRow.talents.push(talent);
    }
    if (!account) {
      account = {accountId: seat.accountId, name: label?.name ?? '账号已移除', ...empty()};
      rows.set(accountKey, account);
      talent.accounts.push(account);
    }
    for (const counts of [groupRow, talent, account]) addSeat(counts, seat.status);
  }
  const byName = (a: {name: string}, b: {name: string}) => a.name.localeCompare(b.name, 'zh-CN');
  const result = [...groups.values()].sort(byName);
  for (const group of result) {
    group.talents.sort(byName);
    for (const talent of group.talents) talent.accounts.sort(byName);
  }
  return {day, groups: result};
}

const registerPublishCalendar: FastifyPluginAsync<{
  db: LedgerDatabase; now: () => number; auth: (request: FastifyRequest) => Promise<void>;
}> = async (app, {db, now, auth}) => {
  let fileReader: LedgerDatabase | undefined;
  app.addHook('onClose', async () => { fileReader?.close(); });
  function read<T>(request: FastifyRequest, work: (reader: LedgerDatabase, viewer: UserRow) => T) {
    const reader = db.memory ? openStaffReader(db) : (fileReader ??= openStaffReader(db));
    try {
      return reader.transaction(() => {
        const user = getUser(reader, request.auth!.user.id);
        if (!user || user.status !== 'active' || user.demo !== request.auth!.user.demo)
          throw new ApiError(401, 'UNAUTHENTICATED', '请重新登录');
        if (user.role !== 'admin' && user.role !== 'leader')
          throw new ApiError(403, 'FORBIDDEN', '只有管理员和组长能查看排片');
        return work(reader, user);
      }).deferred();
    } finally {
      if (db.memory) reader.close();
    }
  }

  const options = {preHandler: auth, exposeHeadRoute: false};
  app.get('/api/manage/publish-calendar', options, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return read(request, (reader, user) => {
      const {month, group} = monthQuery.parse(request.query);
      return readCalendarMonth(reader, user, month, group, now());
    });
  });
  app.get('/api/manage/publish-calendar/day', options, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return read(request, (reader, user) => {
      const {day, group} = dayQuery.parse(request.query);
      return readCalendarDay(reader, user, day, group, now());
    });
  });
};
export default registerPublishCalendar;
