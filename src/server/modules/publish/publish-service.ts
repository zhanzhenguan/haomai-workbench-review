import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../db.js';
import {ApiError, DAY, audit, type AuthContext, type UserRow} from '../../auth/auth.js';
import type {Config, VideoStorage} from '../../infra/config.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {mergedAccountIds, resolveAccountId} from '../../auth/account-identity.js';
import {accountWorkCounts} from '../account/account-stats-cache.js';
import {workflowGroupEnabled, workflowReviewEnabled} from '../review/review-workflow-cos.js';
import {festivalDate} from '../benchmark/benchmark-service.js';
import {dayStart} from '../dashboard/dashboard-service.js';
import {findIntro} from '../intro/intro-service.js';
import {introTalentError, introTalentResolver} from '../intro/intro-talent.js';
import {verifyIntroObject, type IntroObject} from '../intro/intro-object.js';
import {qihaoAutoAllowed} from '../qihao/qihao-domain.js';
import {isProductLink} from '../../../shared/workspace/product-link.js';
import {publishNeedsReimport} from '../../../shared/publish-failure.js';
import {legacyFailureClass} from '../../utils/publish-failure-evidence.js';
import {publishScheduleProblem} from '../../../shared/publish-schedule.js';
import {qihaoBeijingDay} from '../../../shared/core/qihao.js';
import {INTRO_ERRORS, supportsIntro} from '../../../shared/intro.js';
import type {CalendarCounts, PublishCalendarDay, PublishCalendarMonth} from '../../../shared/publish/publish-calendar.js';
import type {PublishStanding} from '../../../shared/core/dashboard.js';
import {
  checkSheet, minute, timestamp, beijing, placeholderLink,
  type Clip, type Account, type Entry, type MobileData, type MobilePlan,
} from '../../../shared/publish/mobile-publish-sheet.js';
import {
  createPublishRepository,
  type CaptureAccountRead, type CaptureCheck, type CaptureItem, type CaptureWork,
  type PersonalAccountRow, type PublishRepository, type SeatRow, type StatsAccount,
} from './publish-repository.js';
import {publishEntryRow, repeatMetadata, type SheetInput, type SheetRef} from './publish-schema.js';

export type {CaptureAccountRead, CaptureCheck, CaptureItem, CaptureWork, StatsAccount} from './publish-repository.js';
export type {SheetEntry, SheetInput, SheetRef} from './publish-schema.js';
export type {SeatRow} from './publish-repository.js';

const repositories = new WeakMap<LedgerDatabase, PublishRepository>();
function repository(db: LedgerDatabase) {
  let repo = repositories.get(db);
  if (!repo) {
    repo = createPublishRepository(db);
    repositories.set(db, repo);
  }
  return repo;
}

/* ── 视频号归属与统计范围 ───────────────────────────────────────── */

/** Current ownership and explicit sharing, without historical reads or jobs. */
export function currentStatsAccountIds(db: LedgerDatabase, actor: UserRow) {
  return repository(db).accounts.currentIds(actor.demo, actor.id).map(account => account.id);
}

export function personalStatsAccounts(db: LedgerDatabase, actor: UserRow, includeRetired = false): PersonalAccountRow[] {
  // Historical totals can include a retired registration still attributed to this person.
  return repository(db).accounts.personal(actor.demo, actor.id, includeRetired);
}

export function publishingAccounts(db: LedgerDatabase, user: UserRow) {
  const workCount = accountWorkCounts(db);
  return repository(db).accounts.publishing(user.demo, user.id, user.group_id)
    .map(row => ({...row, workCount: workCount(row.id, user.demo), mergedIds: mergedAccountIds(db, row.id)}));
}

export function publishingAccount(db: LedgerDatabase, user: UserRow, id: string) {
  const found = repository(db).accounts.publishingOne(resolveAccountId(db, id), user.demo, user.id, user.group_id);
  if (!found) throw new ApiError(403, 'ACCOUNT_SCOPE', '只能选择自己或本组同事的视频号');
}

export function requireStatsAccount(db: LedgerDatabase, actor: UserRow, accountId: string): StatsAccount {
  const row = repository(db).accounts.statsAccount(resolveAccountId(db, accountId), actor.demo, actor.id);
  if (!row) throw new ApiError(403, 'ACCOUNT_SCOPE', '只能回报本人负责或共用的在用视频号');
  return row;
}

export function accountOwnerDevice(db: LedgerDatabase, auth: AuthContext, account: StatsAccount) {
  const {session, user} = auth;
  if (account.demo !== user.demo || account.user_id !== user.id || account.retired_at !== null || session.kind !== 'token' || !session.device_id) return null;
  const client = repository(db).accounts.ownerClient(user.id, session.device_id, user.demo);
  return client ? {id: client.id, deviceId: session.device_id} : null;
}

export function requireSalesSource(db: LedgerDatabase, auth: AuthContext, id: string) {
  const account = repository(db).accounts.salesAccount(resolveAccountId(db, id), auth.user.demo);
  const source = account && accountOwnerDevice(db, auth, account);
  if (!account || !source) throw new ApiError(403, 'ACCOUNT_SALES_SOURCE', '成交请由这个号的登记负责人在好麦设备上报');
  return {account, source};
}

/* ── 发布认回：候选作品与证据 ───────────────────────────────────── */

// Comparing the full description avoids the old twelve-character-prefix collision.
export const captureDescription = (value: string) => value.replace(/\r\n?/gu, '\n').trim();

export function preparedOnDevice(db: LedgerDatabase) {
  return (item: Pick<CaptureItem, 'id' | 'job_id' | 'publication_id' | 'user_id' | 'demo'>, deviceId: string, at: number) =>
    repository(db).capture.preparedOnDevice(item, deviceId, at);
}

export function captureCandidates(
  db: LedgerDatabase, accountId: string, demo: number, works: CaptureWork[], observedAt = Date.now(), relatedIds: string[] = [],
): {item:CaptureItem;work:CaptureWork}[] {
  // Offline merge planning includes registrations not yet in account_merges.
  const canonical = resolveAccountId(db, accountId);
  const ids = [...new Set([canonical, ...mergedAccountIds(db, canonical), ...relatedIds])];
  const descriptions = new Set(works.map(w => captureDescription(w.description)).filter(Boolean));
  if (!descriptions.size) return [];
  const publications = repository(db).capture.publications(ids, demo);
  const candidates = publications.filter(p => descriptions.has(captureDescription(p.description)));
  if (!candidates.length) return [];
  // Only inspect immutable send events for publications a batch can match.
  // Other publications still participate in the external-ID ownership check.
  const rows = repository(db).capture.evidence(JSON.stringify(candidates.map(p => p.id)));
  // Include previously read works as well as this batch. Otherwise two matching
  // works split across batches could each appear unique and steal the same row.
  const historical = repository(db).capture.historical(ids, demo);
  const byId = new Map(historical.map(w => [w.externalId, w]));
  for (const w of works) byId.set(w.externalId, w);
  const byDescription = new Map<string, CaptureItem[]>(), owners = new Map<string, Set<string>>();
  for (const p of rows) {
    const description = captureDescription(p.description), items = byDescription.get(description) || [];
    items.push(p);
    byDescription.set(description, items);
  }
  for (const p of publications) {
    if (p.external_id !== null) {
      const owned = owners.get(p.external_id) || new Set<string>();
      owned.add(p.publication_id);
      owners.set(p.external_id, owned);
    }
  }
  const allWorks = [...byId.values()].flatMap(work => {
    const items = byDescription.get(captureDescription(work.description));
    return items ? [{work, items}] : [];
  });
  // Fetch conflicts for this whole batch/history once, retaining evidence from
  // every capture within this environment, just like the former per-pair EXISTS query.
  const conflicts = new Map<string, Set<string>>();
  for (const s of repository(db).capture.conflicts(ids, demo, JSON.stringify(allWorks.map(({work}) => work.externalId)))) {
    const videos = conflicts.get(s.external_id) || new Set<string>();
    videos.add(s.video_id);
    conflicts.set(s.external_id, videos);
  }
  const fits = (p: CaptureItem, w: CaptureWork) => {
    if (!w.externalId || !Number.isFinite(w.publishedAt) || w.publishedAt <= 0) return false;
    // A platform identifier belongs to exactly one local publication in a scope.
    if ([...owners.get(w.externalId) || []].some(id => id !== p.publication_id)) return false;
    if ([...conflicts.get(w.externalId) || []].some(id => id !== p.video_id)) return false;
    const inWindow = (at: number | null) => at !== null && w.publishedAt >= at - 60000 && w.publishedAt <= at + 300000;
    // Released scheduled works may retain their original upload clock. Both
    // clocks still use the same narrow window; scheduled-only rows never enter stats.
    if (p.scheduled_at !== null) return observedAt >= p.scheduled_at && (inWindow(p.scheduled_at) || inWindow(p.sent_at));
    return inWindow(p.published_at ?? p.sent_at);
  };
  const links = new Map<string, CaptureItem>(), claims = new Map<string, number>();
  for (const {work, items} of allWorks) {
    const matching = items.filter(item => fits(item, work));
    if (matching.length === 1) links.set(work.externalId, matching[0]);
    for (const item of matching) claims.set(item.id, (claims.get(item.id) || 0) + 1);
  }
  return works.flatMap(work => {
    const item = links.get(work.externalId);
    return item && claims.get(item.id) === 1 ? [{item, work}] : [];
  });
}

export function platformIdentityAvailable(db: LedgerDatabase, accountId: string, publicationId: string, externalId: string) {
  const canonical = resolveAccountId(db, accountId);
  const ids = [...new Set([canonical, ...mergedAccountIds(db, canonical)])];
  return !repository(db).capture.platformIdentityTaken(ids, externalId, publicationId);
}

export function failedNeedsReview(db: LedgerDatabase, publicationId: string, notStarted?: boolean, message = '', at = Date.now()) {
  const repo = repository(db).capture;
  const p = repo.item(publicationId);
  if (!p) return !notStarted;
  if (p.result === 'published' || p.result === 'scheduled' || p.result === 'uncertain' || p.external_id) return true;
  if (repo.publishedReceipt(publicationId)) return true;
  if (repo.absentConfirmed(publicationId)) return false;
  if (!(notStarted === true || legacyFailureClass(message))) return true;
  // The older bridge reports the video ID on generic stages. A repeat's own
  // prepare audit bounds which stages could have come from this publication.
  return repo.noSendEvidence(publicationId, at);
}

/* ── 发布认回：作品与本地记录匹配 ───────────────────────────────── */

export const publicationDescription = (text: string) => Array.from(text.replace(/#[^\s#]+/gu, '').replace(/\s/gu, '')).slice(0, 12).join('');
type Work = {externalId:string;description:string;publishedAt:number;publicationId?:string};
/** The first immutable result event is the actual-send clock. Never use the
 * mutable publish_items.updated_at. Legacy publications.created_at is the
 * first received result; event_at/published_at can move on reconciliation. */
export function matchPublication(db: LedgerDatabase, accountId: string, demo: number, work: Work, relatedIds: string[] = []) {
  return publicationMatcher(db, accountId, demo, relatedIds)(work);
}

export function publicationMatcher(db: LedgerDatabase, accountId: string, demo: number, relatedIds: string[] = []) {
  const canonical = resolveAccountId(db, accountId);
  const ids = [...new Set([canonical, ...mergedAccountIds(db, canonical), ...relatedIds])];
  const repo = repository(db).match;
  type Match = {video_id:string};
  return (work: Work) => {
    const accept = (rows: Match[]) => {
      if (rows.length !== 1) return undefined;
      return repo.claim(ids, rows[0].video_id, work.externalId) ? undefined : rows[0];
    };
    if (work.publicationId) {
      const row = accept(repo.direct(ids, demo, work.publicationId));
      if (row) return row;
    }
    const identified = accept(repo.byWork(ids, demo, work.externalId));
    if (identified) return identified;
    if (work.publicationId) {
      const row = accept(repo.byItem(ids, demo, work.publicationId));
      if (row) return row;
    }
    const matches = captureCandidates(db, canonical, demo, [work], Date.now(), ids);
    // Strict captions must retain the legacy guard against claiming a second work.
    return accept(matches.map(match => ({video_id: match.item.video_id})));
  };
}

/* ── 发布核对与「确认没发出去」 ─────────────────────────────────── */

export const CAPTURE_DAYS = 7 * 86400000;
// 11-10 (沈一鸣、程野): a row cut off mid-publish waited for 好麦's own 作品列表 check (1, 10 and 40 minutes after,
// and at restart). When none of them cleared it, it stayed locked for 7 days. After an hour the colleague may look
// at 视频号 and say it is not there; who said so is kept.
export const MANUAL_CONFIRM_AFTER = 3600000;
// Office computers' clocks drift from the server's; a check a few minutes off still covers the time it was sent.
const CLOCK_SLACK = 5 * 60000;
// A later generic read failure does not prove that a previous login problem was fixed.
export function captureAccountRead(db: LedgerDatabase, accountId: string, at: number): CaptureAccountRead {
  const repo = repository(db).review;
  const latest = repo.latestRead(accountId, at);
  const auth = repo.authRead(accountId, at);
  const ok = repo.lastOkAt(accountId, at);
  return {
    result: latest?.result ?? null, capturedAt: latest?.captured_at ?? null, lastOkAt: ok?.at ?? null,
    loginRequiredAt: auth && auth.result !== 'ok' ? auth.captured_at : null,
  };
}
export function captureChecked(db: LedgerDatabase, p: any) {
  return repository(db).review.captureChecked(p.publication_id, p.updated_at);
}
export function publicationAutoCheck(db: LedgerDatabase, p: any, at: number, accountRead = captureAccountRead(db, p.account_id, at)) {
  let autoCheckReason = '';
  const needs = ['pending', 'uncertain'].includes(p.result) || p.result === 'published' && !p.external_id || p.result === 'failed' && p.not_started === 0 || p.result === 'scheduled' && p.scheduled_at <= at;
  if (!needs) return {autoCheck: false, autoCheckReason, accountRead};
  const sentAt = reviewSentAt(db, p), captureAt = Math.max(sentAt, p.scheduled_at ?? sentAt);
  const checkStart = p.scheduled_at > at ? sentAt : captureAt;
  if (captureAt < at - CAPTURE_DAYS) autoCheckReason = '超过 7 天，去视频号看一眼';
  else if (captureChecked(db, p)) autoCheckReason = '已核对，去视频号看一眼';
  else if (accountRead.loginRequiredAt !== null) autoCheckReason = '号要先扫码';
  else if (['uncertain', 'failed'].includes(p.result) && checkStart < at - MANUAL_CONFIRM_AFTER) autoCheckReason = '自动核对没做成，去视频号看一眼';
  return {autoCheck: !autoCheckReason, autoCheckReason, accountRead};
}
// Same sentAt as reviewWindow, without its payload scan: getWorkspace runs this for every unresolved row on every 15 s poll.
function reviewSentAt(db: LedgerDatabase, p: any): number {
  const repo = repository(db).review;
  const job = repo.jobCreatedAt(p.job_id);
  const event = repo.publishingAt(p.video_id, job.created_at, p.updated_at);
  return event?.at ?? job.created_at;
}
export function reviewWindow(db: LedgerDatabase, p: any, at: number) {
  const repo = repository(db).review;
  const job = repo.jobCreatedAt(p.job_id);
  const event = repo.publishingAt(p.video_id, job.created_at, p.updated_at);
  const first = repo.firstResultAt(p.publication_id);
  const sent = event?.at ?? first?.at ?? job.created_at;
  return {windowFrom: Math.min(sent, p.scheduled_at ?? sent) - 60000, windowTo: Math.min(at, Math.max(sent, p.scheduled_at ?? sent) + 300000), sentAt: event?.at ?? job.created_at};
}
export function canConfirmAbsent(db: LedgerDatabase, p: any, at: number) {
  if (p.scheduled_at > at || !['uncertain', 'failed'].includes(p.result) || p.not_started === 1 || p.external_id) return false;
  // Only sentAt is needed here. reviewWindow also scans publication_result JSON
  // for windowFrom/windowTo; that full event scan used to run for every poll row.
  if (reviewSentAt(db, p) < at - MANUAL_CONFIRM_AFTER) return true;
  return captureChecked(db, p);
}
export function legacyCaptureDevice(db: LedgerDatabase, userId: string, deviceId: string | null) {
  if (!deviceId) return false;
  const client = repository(db).review.clientVersion(userId, deviceId);
  return /^1\.2\.(?:[0-9]|1[0-9]|2[0-3])(?:$|[-.])/u.test(client?.version || '');
}
/** Why a reported check does not cover this row, or null when it does. */
export function captureCheckProblem(db: LedgerDatabase, p: any, check: CaptureCheck, at: number): string | null {
  const expected = reviewWindow(db, p, check.checkedAt), s = (ms: number) => Math.round(ms / 1000) + 's';
  if (check.checkedAt > at + CLOCK_SLACK) return 'checked ' + s(check.checkedAt - at) + ' ahead of the server';
  if (check.checkedAt < p.updated_at - CLOCK_SLACK) return 'checked ' + s(p.updated_at - check.checkedAt) + ' before the row last changed';
  if (check.windowFrom > expected.windowFrom + CLOCK_SLACK) return 'window starts ' + s(check.windowFrom - expected.windowFrom) + ' after the send';
  if (check.windowTo < expected.windowTo - CLOCK_SLACK) return 'window ends ' + s(expected.windowTo - check.windowTo) + ' early';
  if (check.windowTo > check.checkedAt) return 'window ends after the check';
  return null;
}
export function recordCaptureCheck(db: LedgerDatabase, user: UserRow, p: any, check: CaptureCheck, at: number) {
  if (captureCheckProblem(db, p, check, at)) throw new ApiError(400, 'CAPTURE_WINDOW', '还没有完整核对这条的时间窗');
  audit(db, user, 'publish_capture_checked', p.publication_id, {...check, itemUpdatedAt: p.updated_at}, at);
}
export function confirmAbsent(db: LedgerDatabase, user: UserRow, p: any, at: number, legacy = false) {
  const repo = repository(db).review;
  const prior = repo.priorAbsent(p.publication_id);
  if (prior && p.result === 'failed' && p.not_started === 1) return;
  if (!canConfirmAbsent(db, p, at) && !(legacy && !(p.scheduled_at > at) && ['uncertain', 'failed'].includes(p.result) && !p.external_id && p.not_started === 0))
    throw new ApiError(409, 'CAPTURE_REQUIRED', '正在核对，完整核对后才能确认重发');
  if (repo.publicationFound(p.publication_id))
    throw new ApiError(409, 'PUBLICATION_FOUND', '已经认回作品，请刷新发布单');
  audit(db, user, 'publish_absent_confirmed', p.publication_id, {jobId: p.job_id, itemId: p.id, videoId: p.video_id, accountId: p.account_id, confirmedBy: user.id, confirmedName: user.name, confirmedAt: at, legacyHost: legacy}, at);
  repo.markAbsent(at, p.id);
  repo.failUncertainPublication(p.publication_id);
}

/* ── 发布占位（排片/看板） ──────────────────────────────────────── */

type Person = {id:string;name:string;group_id:string|null;group_name:string|null};
export const publishPair = (videoId: string, accountId: string) => JSON.stringify([videoId, accountId]);
export const plannedSeat = 1, publishedSeat = 2;
export function publishSeat(item: SeatRow, start: number, now: number) {
  const end = start + DAY, at = item.published_at;
  if (item.result === 'published' && at !== null && at >= start && at < end && at <= now) return plannedSeat | publishedSeat;
  const scheduled = item.scheduled_at;
  return (item.result === 'scheduled' || item.result === 'pending') && scheduled !== null && scheduled >= start && scheduled < end ? plannedSeat : 0;
}
export function publishSeats(items: Iterable<SeatRow>, start: number, now: number) {
  const planned = new Set<string>(), published = new Set<string>();
  for (const item of items) {
    const key = publishPair(item.repeat_id || item.video_id, item.account_id);
    const seat = publishSeat(item, start, now);
    if (seat & plannedSeat) planned.add(key);
    if (seat & publishedSeat) published.add(key);
  }
  return {planned: planned.size, published: published.size};
}
export function publishedSeatsByAccount(db: LedgerDatabase, accounts: string[], start: number, now: number) {
  const rows = repository(db).day.publishedSeats(accounts, start, now);
  const byAccount = new Map<string, SeatRow[]>();
  for (const row of rows) {
    if (!byAccount.has(row.account_id)) byAccount.set(row.account_id, []);
    byAccount.get(row.account_id)!.push(row);
  }
  return byAccount;
}

export function workspacePublishDay(db: LedgerDatabase, owner: string, start: number, now: number, nextAt: number | null) {
  const previousAt = repository(db).day.previousPublishedAt(owner, now);
  return {...publishSeats(publishFacts(db, [owner], start, now), start, now), previousAt, nextAt};
}

export function publishFacts(db: LedgerDatabase, ownerIds: string[], start: number, now: number, end = start + DAY, includeFailures = false) {
  return repository(db).day.facts(ownerIds, start, now, end, includeFailures);
}

export function dashboardPublishDay(db: LedgerDatabase, users: Person[], byGroup: boolean, start: number, now: number) {
  const facts = publishFacts(db, users.map(u => u.id), start, now);
  const byOwner = new Map<string, SeatRow[]>();
  for (const fact of facts) {
    if (!byOwner.has(fact.owner)) byOwner.set(fact.owner, []);
    byOwner.get(fact.owner)!.push(fact);
  }
  const rows = new Map<string, PublishStanding>();
  const people: PublishStanding[] = [];
  for (const user of users) {
    const count = publishSeats(byOwner.get(user.id) ?? [], start, now);
    people.push({id: user.id, name: user.name, ...count});
    const id = byGroup ? user.group_id : user.id;
    if (!id) continue;
    const current = rows.get(id) || {id, name: (byGroup ? user.group_name : user.name) || '', planned: 0, published: 0};
    current.planned += count.planned; current.published += count.published;
    rows.set(id, current);
  }
  const list = [...rows.values()];
  return {rows: list, ...(byGroup ? {people} : {}), planned: people.reduce((sum, row) => sum + row.planned, 0), published: people.reduce((sum, row) => sum + row.published, 0)};
}

/* ── 排片日历 ──────────────────────────────────────────────────── */

const shanghaiDay = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
const monday = (time: number) => time - ((new Date(time + 8 * 3600_000).getUTCDay() + 6) % 7) * DAY;
const empty = (): CalendarCounts => ({planned: 0, published: 0, failed: 0});
type CalendarGroup = PublishCalendarDay['groups'][number];
type CalendarTalent = CalendarGroup['talents'][number];
type CalendarAccount = CalendarTalent['accounts'][number];
type Seat = {groupId:string;groupName:string;accountId:string;status:number};
const failed = 4;

function calendarSeats(db: LedgerDatabase, viewer: UserRow, group: string | undefined, start: number, end: number, now: number) {
  if (viewer.role === 'leader' && group && group !== viewer.group_id)
    throw new ApiError(403, 'FORBIDDEN', '只能查看本组排片');
  const legacyDemoGroups = !!viewer.demo && !permissionFlags.isolateDemo;
  // Keep the same video owners as the dashboard, including disabled users with historical output.
  const users = repository(db).calendar.users(viewer.demo, legacyDemoGroups)
    .filter(user => (viewer.role === 'admin' || user.group_id === viewer.group_id) && (!group || user.group_id === group));
  const owners = new Map(users.map(user => [user.id, user]));
  const days = new Map<number, Map<string, Seat>>();
  if (!users.length) return days;
  for (const fact of publishFacts(db, [...owners.keys()], start, Math.min(now, end - 1), end, true)) {
    const at = fact.published_at ?? fact.scheduled_at;
    if (at === null) continue;
    const day = dayStart(at);
    const status = fact.result === 'failed' ? failed : publishSeat(fact, day, now);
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
  const rules = repository(db).calendar.festivals();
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
  festivals.sort((a, b) => a.day.localeCompare(b.day));
  return {month, days, festivals};
}

export function readCalendarDay(db: LedgerDatabase, viewer: UserRow, day: string, group: string | undefined, now: number): PublishCalendarDay {
  const start = Date.parse(day + 'T00:00:00+08:00');
  if (!Number.isFinite(start) || shanghaiDay(start) !== day)
    throw new ApiError(400, 'INVALID_DAY', '请输入有效日期');
  const seats = [...(calendarSeats(db, viewer, group, start, start + DAY, now).get(start)?.values() ?? [])];
  const ids = [...new Set(seats.map(seat => seat.accountId))];
  const labels = repository(db).calendar.accountLabels(viewer.demo, JSON.stringify(ids));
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
  const byName = (a: {name:string}, b: {name:string}) => a.name.localeCompare(b.name, 'zh-CN');
  const result = [...groups.values()].sort(byName);
  for (const group of result) {
    group.talents.sort(byName);
    for (const talent of group.talents) talent.accounts.sort(byName);
  }
  return {day, groups: result};
}

/* ── 发布重复安排 ──────────────────────────────────────────────── */

export function hasPublishRepeats(db: LedgerDatabase) {
  return repository(db).repeats.tableExists();
}

export function ownedRepeat(db: LedgerDatabase, user: UserRow, id: string, allowRemoved = false) {
  const row = repository(db).repeats.owned(id, user.id);
  if (!row || row.removed && !allowRemoved) throw new ApiError(404, 'NOT_FOUND', '这条发布安排没找到');
  return row;
}

export function repeatPublishLock(row: {result:string|null;not_started:number|null}) {
  if (row.result === 'failed') return row.not_started === 1 ? null : 'uncertain';
  return row.result;
}

export function editableRepeat(db: LedgerDatabase, user: UserRow, id: string, allowRemoved = false) {
  const row = ownedRepeat(db, user, id, allowRemoved);
  if (repeatPublishLock(row)) {
    throw new ApiError(409, 'PUBLISH_ROW_LOCKED', '这条发布安排已锁定，无法修改', {publishLock: repeatPublishLock(row)});
  }
  return row;
}

export function updateRepeatMetadata(db: LedgerDatabase, user: UserRow, id: string, input: unknown) {
  const changes = repeatMetadata.parse(input);
  db.transaction(() => {
    const row = editableRepeat(db, user, id);
    if (changes.accountId) {
      changes.accountId = resolveAccountId(db, changes.accountId);
      publishingAccount(db, user, changes.accountId);
    }
    const next = {...JSON.parse(row.metadata_json), ...changes};
    repository(db).repeats.saveMetadata(id, JSON.stringify(next));
  }).immediate();
  return {ok: true};
}

export function workspaceRepeats(db: LedgerDatabase, user: UserRow, dayStart: number) {
  return repository(db).repeats.list(user.id, dayStart);
}

/* ── 发布开始/恢复（客户端围栏） ───────────────────────────────── */

const UNSTARTED_WAIT_MS = 10 * 60_000, RECOVERY_CHECK_MS = 60_000;
const recoveryChecks = new WeakMap<LedgerDatabase, Map<string, number>>();
const UNSTARTED_MESSAGE = '上次没发完，已经可以重新发了';
type RecoveryRow = {
  id:string;job_id:string;publication_id:string;video_id:string;job_created_at:number;
  external_id:string|null;result:string;repeat_id:string|null;
};
type PublishAttempt = {attemptId:string;deviceId:string};

function jobAttempt(db: LedgerDatabase, jobId: string): PublishAttempt | undefined {
  const row = repository(db).start.attemptAudit(jobId);
  return row && JSON.parse(row.changes_json) as PublishAttempt;
}

function claimAttempt(db: LedgerDatabase, user: UserRow, jobId: string, attempt: PublishAttempt, at: number) {
  const repo = repository(db).start;
  if (!repo.jobOwned(jobId, user.id))
    throw new ApiError(404, 'NOT_FOUND', '发布单没找到');
  const current = jobAttempt(db, jobId);
  const busy = () => new ApiError(409, 'PUBLISHER_RUNNING', '正在处理一单，请等这单结束');
  if (current) {
    if (current.attemptId !== attempt.attemptId || current.deviceId !== attempt.deviceId) throw busy();
    return;
  }
  // A 1.2.39 host can still be between prepare and its final click.
  if (repo.pendingPrepared(jobId)) throw busy();
  audit(db, user, 'publish_attempt_started', jobId, attempt, at);
}

export function hasQihaoPublishSession(db: LedgerDatabase, jobId: string, sessionId?: string) {
  return !!sessionId && repository(db).start.qihaoSession(jobId, sessionId);
}

export function beginPublishAttempt(db: LedgerDatabase, user: UserRow, jobId: string, attempt: PublishAttempt, at: number) {
  db.transaction(() => claimAttempt(db, user, jobId, attempt, at)).immediate();
  return {ok: true};
}

// 1.2.1-1.2.6 only queued their fence locally. Their outbox can arrive arbitrarily
// late, so elapsed time alone cannot make those devices safe. Unknown versions
// also fail closed; only the inspected 1.2.7+ host line has the remote prepare fence.
export function hasRemotePrepare(version: string | null) {
  const match = /^1\.2\.(\d+)(?:$|[-.])/u.exec(version || '');
  return !!match && Number(match[1]) >= 7;
}
function recoveryEvidence(db: LedgerDatabase, user: UserRow) {
  const repo = repository(db).start;
  // Server receipt time catches slow clocks and delayed events, including events
  // from a later job for the same video. scan_required is not a send fence.
  let works: {video_id:string;client_publication_id:string|null}[] | undefined;
  const legacyChecks = new Map<number, boolean>();
  return {
    started(row: RecoveryRow, includePrepare = true) {
      const hasPrepared = repo.prepared(row.publication_id);
      if (row.external_id !== null || (includePrepare && hasPrepared)) return true;
      // Repeats require the remote prepare fence. A legacy stage from the
      // same video and a receipt for a different publication prove nothing here.
      if (row.repeat_id) return (hasPrepared && !!repo.startedEvent(row.video_id, row.job_created_at)) || !!repo.receipt(row.publication_id, row.video_id);
      if (repo.startedEvent(row.video_id, row.job_created_at)) return true;
      // No video_id index exists on publications. Read this user's job scope once
      // per recovery transaction instead of scanning publications for every item.
      works ??= repo.userWorks(user.id);
      return works!.some(work => work.video_id === row.video_id || work.client_publication_id === row.publication_id);
    },
    legacyActive(row: RecoveryRow) {
      const since = row.job_created_at;
      if (legacyChecks.has(since)) return legacyChecks.get(since)!;
      // Attribute device activity only to this run: 5 min before through 60 min
      // after creation. This is not a lease on the permanent send evidence.
      const from = since - 5 * 60_000, until = since + 60 * 60_000;
      const clients = repo.legacyClients(user.id, from, until);
      const sessions = repo.legacySessions(user.id, from, until);
      // A late heartbeat must not erase a usable pre-job snapshot. Read a fixed
      // 24 h lookback and choose the latest receipt per device, including ties.
      const heartbeats = repo.heartbeats(user.id, since - 24 * 60 * 60_000, until);
      const snapshots = new Map<string, string | null>();
      for (const beat of heartbeats) if (beat.client_id && beat.received_at <= since && !snapshots.has(beat.client_id)) snapshots.set(beat.client_id, beat.version);
      const unsafe = [...clients, ...heartbeats.filter(beat => beat.received_at >= from)].some(client => !hasRemotePrepare(client.version)) ||
        // An in-window session must not inherit a version written after the run.
        sessions.some(session => !hasRemotePrepare((session.last_seen_at ?? 0) > until ? snapshots.get(session.client_id || '') ?? null : session.version)) ||
        // clients.version is mutable. A later login/upgrade can overwrite a
        // legacy version before its outbox arrives. Require a pre-job heartbeat
        // snapshot when this device's current metadata was written after the job.
        clients.some(client => client.last_seen_at > since && !hasRemotePrepare(snapshots.get(client.id) ?? null));
      legacyChecks.set(since, unsafe);
      return unsafe;
    },
  };
}

// Workspace polling runs every 15 s. Check each user's own jobs at most once a
// minute; CROSS JOIN keeps the existing user -> job indexes as the starting path.
export function recoverNeverPrepared(db: LedgerDatabase, user: UserRow, at: number) {
  let checks = recoveryChecks.get(db);
  if (!checks) { checks = new Map(); recoveryChecks.set(db, checks); }
  const last = checks.get(user.id);
  if (last !== undefined && at >= last && at - last < RECOVERY_CHECK_MS) return;
  const repo = repository(db).start;
  db.transaction(() => {
    const rows = repo.recoveryCandidates(user.id, at - UNSTARTED_WAIT_MS);
    const evidence = recoveryEvidence(db, user);
    const message = UNSTARTED_MESSAGE;
    const ownedJobs = new Map<string, boolean>();
    for (const row of rows) {
      if (!ownedJobs.has(row.job_id)) ownedJobs.set(row.job_id, !!jobAttempt(db, row.job_id));
      if (ownedJobs.get(row.job_id)) continue;
      if (row.result === 'uncertain' && !repo.recoveryGuarded(row.publication_id)) continue;
      if (evidence.started(row) || evidence.legacyActive(row)) continue;
      if (!repo.releaseItem(message, at, row.id, row.result).changes) continue;
      audit(db, user, 'publish_unstarted_recovered', row.publication_id, {
        jobId: row.job_id, message,
        reason: row.result === 'uncertain' ? 'recovery_guard_never_prepared' : 'server_never_prepared',
      }, at);
    }
  }).immediate();
  checks.set(user.id, at);
}

export function introDeviceSupports(db: LedgerDatabase, userId: string, deviceId: string) {
  return supportsIntro(repository(db).start.clientVersion(userId, deviceId));
}

export async function missingPublishIntroObject(
  db: LedgerDatabase, storage: VideoStorage | undefined, user: UserRow, jobId: string, itemId: string, deviceId: string, at: number, recheckId?: string,
) {
  const object = repository(db).start.introObject(user.id, jobId, itemId, recheckId ?? null, deviceId) as IntroObject | undefined;
  if (object && introDeviceSupports(db, user.id, deviceId) && !await verifyIntroObject(db, storage, object, at)) return object.id;
}

type IntroPublication = {id:string;video_id:string;account_id:string;intro_id:string|null};
export const introUnavailable = (intro: ReturnType<typeof findIntro>) => !intro || intro.deleted_at !== null || intro.purged_at !== null;

function checkIntroAvailability(db: LedgerDatabase, user: UserRow, row: IntroPublication, at: number, missingObject?: string) {
  if (!row.intro_id || row.intro_id !== missingObject && !introUnavailable(findIntro(db, row.intro_id, user.demo))) return null;
  const message = INTRO_ERRORS.intro_missing;
  failPublishIntro(db, row.id, message, at, 'intro_missing');
  return {code: 'INTRO_MISSING', message};
}

export function publishIntroMismatch(db: LedgerDatabase, demo: number, row: IntroPublication, resolveTalent?: ReturnType<typeof introTalentResolver>) {
  const intro = row.intro_id ? findIntro(db, row.intro_id, demo) : undefined;
  if (intro?.kind !== 'talent') return null;
  const resolver = resolveTalent ?? introTalentResolver(db, demo);
  return introTalentError(intro, resolver.forVideo(row.video_id, row.account_id));
}

export function failPublishIntro(db: LedgerDatabase, itemId: string, message: string, at: number, code: 'intro_talent_mismatch' | 'intro_missing' = 'intro_talent_mismatch') {
  repository(db).start.failIntro(code, message, at, itemId);
}

// A permanent fence, written synchronously before the local send permit. No lease expires.
// Use the existing audit table so this release needs no database migration.
export function preparePublish(
  db: LedgerDatabase, user: UserRow, jobId: string, itemId: string, deviceId: string, at: number,
  attemptId?: string, missingObject?: string, sessionId?: string,
) {
  const repo = repository(db).start;
  const failure = db.transaction(() => {
    const row = repo.publishItem(user.id, jobId, itemId);
    if (!row || row.result !== 'pending') throw new ApiError(409, 'PUBLISH_NOT_PENDING', '这条已经结束，不能再发');
    if (row.qihao_slot_id && (!attemptId || !hasQihaoPublishSession(db, jobId, sessionId))) throw new ApiError(409, 'QIHAO_HOST_OLD', '请用支持起号排片的好麦发布这条片子');
    if (row.qihao_auto === 1) {
      const day = qihaoBeijingDay(at);
      const enabled = repo.qihaoEnabled(row.qihao_slot_id, day, user.id);
      if (!enabled || !qihaoAutoAllowed(db, row.account_id, day))
        throw new ApiError(409, 'QIHAO_AUTO_OFF', '这条起号片本轮不自动发');
    }
    if (row.intro_id && !introDeviceSupports(db, user.id, deviceId)) throw new ApiError(409, 'INTRO_HOST_OLD', '请更新好麦');
    if (attemptId) claimAttempt(db, user, jobId, {attemptId, deviceId}, at);
    else if (jobAttempt(db, jobId)) throw new ApiError(409, 'PUBLISHER_RUNNING', '正在处理一单，请等这单结束');
    const prepared = repo.preparedRecord(row.publication_id);
    if (prepared) {
      const saved = JSON.parse(prepared.changes_json);
      if (attemptId && saved.attemptId === attemptId && saved.deviceId === deviceId && saved.jobId === jobId && saved.itemId === itemId)
        return checkIntroAvailability(db, user, row, at, missingObject);
      throw new ApiError(409, 'PUBLISH_PREPARED', '这条已经开始过，请先到视频号看一下有没有发出');
    }
    const unavailable = checkIntroAvailability(db, user, row, at, missingObject);
    if (unavailable) return unavailable;
    const mismatch = publishIntroMismatch(db, user.demo, row);
    if (mismatch) { failPublishIntro(db, row.id, mismatch, at); return {code: 'INTRO_TALENT_MISMATCH', message: mismatch}; }
    const schedule = attemptId && publishScheduleProblem(row.scheduled_at, at);
    if (schedule) {
      failPublishPreflight(db, row.id, schedule.message, at);
      return schedule;
    }
    audit(db, user, 'publish_prepared', row.publication_id, {jobId, itemId, deviceId, ...(attemptId ? {attemptId} : {})}, at);
    return null;
  }).immediate();
  if (failure) throw new ApiError(409, failure.code, failure.message);
  return {ok: true};
}

export function recheckPublishIntro(
  db: LedgerDatabase, user: UserRow, jobId: string, itemId: string, introId: string, deviceId: string, at: number, missingObject?: string,
) {
  const repo = repository(db).start;
  const failure = db.transaction(() => {
    const row = repo.recheckItem(user.id, jobId, itemId, deviceId);
    if (!row || row.intro_id !== introId) throw new ApiError(409, 'PUBLISH_NOT_PENDING', '这条发布信息已变化，请重新核对');
    // Preserve the result when retrying a request whose deletion reply was lost.
    if (row.result !== 'pending') {
      if (row.result === 'failed' && row.not_started === 1 && row.intro_error_code === 'intro_missing')
        return {code: 'INTRO_MISSING', message: row.message};
      throw new ApiError(409, 'PUBLISH_NOT_PENDING', '这条已经结束，不能再发');
    }
    return checkIntroAvailability(db, user, row, at, missingObject);
  }).immediate();
  if (failure) throw new ApiError(409, failure.code, failure.message);
  return {ok: true};
}

export function failPublishPreflight(db: LedgerDatabase, itemId: string, message: string, at: number) {
  repository(db).start.failItem(message, at, itemId);
}

export function recoverPublishAttempt(
  db: LedgerDatabase, user: UserRow, jobId: string, attempt: PublishAttempt, ids: string[], message: string, at: number,
) {
  const repo = repository(db).start;
  return db.transaction(() => {
    // Also fences an original begin/prepare request that is still on its way.
    claimAttempt(db, user, jobId, attempt, at);
    const evidence = recoveryEvidence(db, user);
    const failed: {publicationId:string;videoId:string;message:string}[] = [];
    for (const id of new Set(ids)) {
      const row = repo.recoveryItem(jobId, id) as (RecoveryRow & {message:string;not_started:number}) | undefined;
      if (!row) continue;
      if (row.result === 'failed' && row.not_started === 1 && repo.priorRecovery(id, attempt.attemptId)) {
        failed.push({publicationId: id, videoId: row.video_id, message: row.message});
        continue;
      }
      if (row.result !== 'pending' || evidence.started(row, false)) continue;
      failPublishPreflight(db, row.id, message, at);
      audit(db, user, 'publish_unstarted_recovered', id, {jobId, attemptId: attempt.attemptId, message, reason: 'own_attempt_without_local_permit'}, at);
      failed.push({publicationId: id, videoId: row.video_id, message});
    }
    return {failed, uncertain: []};
  }).immediate();
}

export function failUnstarted(db: LedgerDatabase, user: UserRow, ids: string[], message: string, at: number, notStarted = false) {
  // The legacy host fetches the job before checking its local busy flag. Its
  // second call has no send results and cannot speak for the first one.
  if (!notStarted && message === '正在处理一单，请等这单结束') return {failed: [], uncertain: []};
  const repo = repository(db).start;
  return db.transaction(() => {
    const failed: any[] = [], uncertain: any[] = [];
    const evidence = recoveryEvidence(db, user);
    for (const id of ids) {
      const row = repo.pendingItem(user.id, id);
      if (!row || jobAttempt(db, row.job_id)) continue;
      if (evidence.started(row) || (!notStarted && evidence.legacyActive(row))) {
        const reason = '正在去作品列表核对；未确认前不会重复发布';
        repo.markUncertain(reason, at, id);
        audit(db, user, 'publish_recovery_needs_review', id, {jobId: row.job_id}, at);
        uncertain.push({publicationId: id, videoId: row.video_id, message: reason});
        continue;
      }
      const recoveredMessage = notStarted || publishNeedsReimport(message) ? message : UNSTARTED_MESSAGE;
      repo.markFailed(recoveredMessage, at, id);
      audit(db, user, 'publish_unstarted_recovered', id, {
        jobId: row.job_id, message: recoveredMessage,
        reason: notStarted ? 'host_confirmed_unstarted' : 'server_never_prepared',
      }, at);
      failed.push({publicationId: id, videoId: row.video_id, message: recoveredMessage});
    }
    return {failed, uncertain};
  })();
}

/* ── 手机发布单 ───────────────────────────────────────────────── */

const deny = () => new ApiError(403, 'MOBILE_SCOPE', '没有权限使用这条记录，请刷新');
const stale = () => new ApiError(409, 'MOBILE_STALE', '单据已在其他页面更新，请重新加载');

/** 手机发布单的请求期作用域：组、单据、成片、号与排期槽位的读取都在这里。 */
export function mobilePublishScope(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  requested?: string,
) {
  const repo = repository(db).mobile;
  // Recheck the current role and realm inside the same transaction as the write.
  const u = repo.user(actor.id, actor.demo) as UserRow | undefined;
  if (!u) throw deny();
  if (!workflowReviewEnabled(config, u))
    throw new ApiError(403, 'MOBILE_DISABLED', '当前组未开通云审片或尚未配置存储');
  const groups = (repo.groups(u.demo) as MobileData['groups']).filter(
    g => (u.role === 'admin' || g.id === u.group_id) && workflowGroupEnabled(config, g.id),
  );
  const group = requested ?? groups[0]?.id;
  if (!group || !groups.some(g => g.id === group)) throw deny();
  const at = now();
  const staff = Number(u.role !== 'member');
  const sheet = (key: string) => repo.sheet(u.demo, u.id, group, key);
  const items = (key: string) => repo.items(u.demo, key);

  // Scope is deliberately narrower than review visibility: members cannot claim unassigned or team clips.
  type Source = Pick<Clip, 'id' | 'title' | 'talent' | 'durationSec' | 'revision' | 'decidedAt'> & {task:string};
  const asClip = ({task, ...r}: Source): Clip => {
    const seen = new Set<string>();
    while (!seen.has(task)) {
      seen.add(task);
      const before = repo.previousTask(u.demo, group, task);
      if (!before) break;
      r.revision += before.n;
      task = before.task;
    }
    return {
      ...r,
      groupName: groups.find(g => g.id === group)!.name,
      status: 'approved',
      hasFinal: true,
      superseded: false,
      copy: r.title,
      cover: '',
      batch: Number(beijing(r.decidedAt!).slice(0, 10) === beijing(at).slice(0, 10)),
    };
  };
  const clip = (id: string) => {
    const r = repo.clip(u.demo, group, staff, u.id, id) as Source | undefined;
    return r && asClip(r);
  };
  const accounts = repo.accounts(u.demo, group) as Account[];
  const account = (value: string) => {
    const canonical = resolveAccountId(db, value);
    return accounts.find(a => a.id === canonical);
  };
  function validated(rows: Entry[]) {
    const clips: Clip[] = [];
    if (new Set(rows.map(r => r.id)).size !== rows.length)
      throw new ApiError(400, 'MOBILE_DUP', '同一成片只能选择一次');
    for (const r of rows) {
      const c = clip(r.id);
      if (!c)
        throw new ApiError(409, 'MOBILE_CLIP', '成片不可用，请重新选择', {reviewId: r.id});
      clips.push(c);
      if (r.account) {
        const a = account(r.account);
        if (!a) throw deny();
        r.account = a.id;
      }
      r.link = r.link.trim();
      if (placeholderLink(r.link))
        throw new ApiError(400, 'MOBILE_DEMO_LINK', '请移除演示商品链接');
    }
    return clips;
  }
  // No creator restriction here. An account can be used by several colleagues.
  const aliases = (key: string) => [key, ...mergedAccountIds(db, key)];
  const countSlots = (key: string, from: number, to: number) =>
    aliases(key).reduce((n, k) => n + Number(repo.mobileSlots(u.demo, k, from, to)) + Number(repo.desktopSlots(u.demo, k, from, to)), 0);
  const duplicate = (key: string, task: string) => repo.duplicateItem(u.demo, key, task);
  function plan(s: {id:string;confirmed_at:number}): MobilePlan {
    return {
      id: s.id,
      confirmedAt: s.confirmed_at,
      items: items(s.id).map(i => {
        const c = clip(i.review_id), a = i.account_id && account(i.account_id);
        if (i.invalidated_at !== null || !c || !a)
          return {title: '成片或账号已失效', account: '', link: '', scheduledAt: null, invalid: true};
        const data = JSON.parse(i.fields_json);
        return {title: data.title, account: data.name, link: data.link, scheduledAt: i.scheduled_at, invalid: false};
      }),
    };
  }
  return {
    u, at, group, groups,
    sheet, items, clip, asClip, accounts, account, validated, plan,
    countSlots, aliases, duplicate,
    draft: () => repo.draftSheet(u.demo, u.id, group),
    pending: () => repo.pendingSheets(u.demo, u.id, group),
    clips: (limit: number) => repo.clips(u.demo, group, staff, u.id, limit) as Source[],
  };
}

/** 手机发布单首页：可选成片、号、产品与最近待发单。 */
export function mobilePublishData(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  q: {group?:string;limit:number},
): MobileData {
  const repo = repository(db).mobile;
  return db.transaction((): MobileData => {
    const s = mobilePublishScope(db, config, now, actor, q.group);
    const {u, group, groups, accounts, at} = s;
    const draft = s.draft();
    const clips = s.clips(q.limit + 1).map(s.asClip);
    const more = clips.length > q.limit;
    if (more) clips.pop();
    const rows: Entry[] = [];
    let removed = 0;
    for (const i of draft ? s.items(draft.id) : []) {
      const c = s.clip(i.review_id);
      if (!c || i.invalidated_at !== null) {
        removed++;
        continue;
      }
      if (!clips.some(x => x.id === c.id)) clips.push(c);
      const {description, link, time, original, scheduled, label} = JSON.parse(i.fields_json);
      const account = i.account_id ? s.account(i.account_id)?.id : '';
      if (account === undefined) removed++;
      rows.push({id: c.id, account: account ?? '', description, link, time, original, scheduled, label});
    }
    const start = timestamp(beijing(at).slice(0, 10) + 'T00:00');
    for (const a of accounts) a.today = s.countSlots(a.id, start, start + 86400000);
    const products = repo.products(u.demo, u.id).filter(p => isProductLink(p.link) && !placeholderLink(p.link));
    const plans = s.pending().map(s.plan);
    return {
      groups,
      group,
      demo: !!u.demo,
      now: at,
      clips,
      accounts,
      products,
      plans,
      more,
      draft: {id: draft?.id ?? randomUUID(), version: draft?.version ?? 0, rows, removed},
    };
  })();
}

/** 保存草稿：版本号不匹配即拒绝，条目按位置整体重写。 */
export function saveMobilePublishDraft(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  input: SheetInput,
) {
  const repo = repository(db).mobile;
  return db.transaction(() => {
    const s = mobilePublishScope(db, config, now, actor, input.group);
    const {at, u, group} = s;
    const current = s.sheet(input.id);
    if (input.version === 0) {
      if (current || s.draft())
        throw stale();
      repo.insertSheet(input.id, u.demo, u.id, group, at);
    } else {
      if (!current || current.status !== 'draft' || current.version !== input.version)
        throw stale();
      repo.bumpSheet(at, input.id);
    }
    const clips = s.validated(input.rows);
    repo.clearItems(input.id, u.demo);
    input.rows.forEach(({id, account, ...fields}, pos) => {
      const ms = fields.scheduled ? timestamp(fields.time) : NaN;
      repo.insertItem([
        input.id,
        u.demo,
        pos,
        id,
        account || null,
        Number.isFinite(ms) ? ms : null,
        JSON.stringify({...fields, title: clips[pos].title, name: account ? s.account(account)?.name : ''}),
      ]);
    });
    return {version: input.version + 1};
  }).immediate();
}

// Confirm the exact saved revision. A retry has no mutable payload and returns the same sheet.
export function confirmMobilePublishSheet(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  input: SheetRef,
) {
  const repo = repository(db).mobile;
  return db.transaction(() => {
    const s = mobilePublishScope(db, config, now, actor, input.group);
    const current = s.sheet(input.id);
    if (!current) throw deny();
    if (current.version !== input.version || current.status === 'cancelled')
      throw stale();
    if (current.status === 'pending') return s.plan(current);
    const items = s.items(input.id);
    if (items.some(i => i.invalidated_at !== null))
      throw new ApiError(409, 'MOBILE_CLIP', '审批已变化，请刷新并重选');
    const rows = items.map(i => {
      const {title, name, ...fields} = JSON.parse(i.fields_json);
      return publishEntryRow.parse({...fields, id: i.review_id, account: i.account_id ?? ''});
    });
    const clips = s.validated(rows);
    const issues = checkSheet(rows, clips, s.accounts, s.at, true);
    if (!issues.length) {
      for (const r of rows) {
        if (s.aliases(r.account).some(k => s.duplicate(k, r.id))) {
          issues.push({id: r.id, field: 'clip', message: '该成片在这个号已有待发单，请先核对'});
        }
        const when = timestamp(r.time);
        if (r.scheduled && s.countSlots(r.account, when - 15 * minute + 1, when + 15 * minute)) {
          issues.push({id: r.id, field: 'conflict', message: '与已有排期相隔不足 15 分钟，请调整时间'});
        }
      }
    }
    if (issues.length)
      throw new ApiError(409, 'MOBILE_CHECK', '请修正发布单', {issues});
    repo.confirmSheet(s.at, current.id);
    audit(db, s.u, 'mobile_plan_confirmed', current.id, {count: rows.length}, s.at);
    return s.plan({...current, confirmed_at: s.at});
  }).immediate();
}

/** 取消待发单：只有已经确认的单据需要落库。 */
export function cancelMobilePublishSheet(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  input: Omit<SheetRef, 'version'>,
) {
  const repo = repository(db).mobile;
  return db.transaction(() => {
    const s = mobilePublishScope(db, config, now, actor, input.group);
    const current = s.sheet(input.id);
    if (!current) throw deny();
    if (current.status === 'draft') throw stale();
    if (current.status === 'pending') {
      repo.cancelSheet(s.at, current.id);
      audit(db, s.u, 'mobile_plan_cancelled', current.id, {}, s.at);
    }
    return {cancelled: true};
  }).immediate();
}

export {publishSheetRef as sheetRef, publishSheetSave as sheetSave, publishEntryRow as entryRow} from './publish-schema.js';