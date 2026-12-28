import {draftKeep} from '../../../shared/publish/draft-storage';

type DraftDateItem = {
  id: string;
  submittedAt?: number;
  completedAt?: number | null;
  draft?: boolean;
  img?: string;
};

type DraftDateRow = Pick<DraftDateItem, 'id' | 'img' | 'completedAt'> & {
  rank: number;
  days?: number;
};

export const dateKey = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const weekday = new Intl.DateTimeFormat('zh-CN', {timeZone: 'UTC', weekday: 'short'});
const unknown = 'unknown';

export function dateLabel(key: string, suffix = '交的') {
  if (key === unknown) return {short: '—', week: '日期不详', heading: suffix === '交的' ? '交件日期不详' : '日期不详'};
  const [, month, day] = key.split('-');
  const week = weekday.format(Date.parse(key + 'T00:00:00Z')) + suffix;
  return {short: month + '.' + day, week, heading: Number(month) + '月' + Number(day) + '日 ' + week};
}

function dateStatus(urgent: boolean, pending: DraftDateRow[], cleared: number, total: number) {
  if (urgent) return {tone: 'soon', text: '今天内要导入'};
  if (pending.length) {
    const days = pending.reduce((min, row) => Math.min(min, row.days ?? Infinity), Infinity);
    return {tone: 'days', text: pending.length + ' 条待导入' + (Number.isFinite(days) ? ' · 还剩 ' + days + ' 天' : '')};
  }
  if (cleared === total) return {tone: 'gone', text: '已清掉，要的话重新交'};
  return {tone: 'imported', text: '都导进剪映了' + (cleared ? ' · 清掉 ' + cleared + ' 条' : '')};
}

export function groupByDraftDate<T>(items: T[], time: (item: T) => number|undefined) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const at = time(item);
    const key = typeof at === 'number' && Number.isFinite(at) ? dateKey.format(at) : unknown;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].sort(([a], [b]) => a === unknown ? 1 : b === unknown ? -1 : b.localeCompare(a));
}

export function groupDraftDates(items: DraftDateItem[], now: number, cleaned: ReadonlySet<string>) {
  return groupByDraftDate(items, item => item.submittedAt).map(([key, items]) => {
    const rows = items.map(item => {
      const keep = item.draft ? draftKeep(item.completedAt, now) : null;
      const rank = !item.draft ? 2 : cleaned.has(item.id) ? 3 : keep?.state === 'today' ? 0 : 1;
      return {id: item.id, img: item.img, completedAt: item.completedAt, rank, days: keep?.state === 'days' ? keep.days : undefined};
    });
    rows.sort((a, b) => a.rank - b.rank || (b.completedAt ?? 0) - (a.completedAt ?? 0));
    const pending = rows.filter(row => row.rank < 2);
    const urgent = rows[0].rank === 0;
    const imported = rows.filter(row => row.rank === 2).length;
    const cleared = rows.length - pending.length - imported;
    return {
      key,
      ...dateLabel(key),
      ids: rows.map(row => row.id),
      pendingIds: pending.map(row => row.id),
      covers: rows.slice(0, 3).map(({id, img}) => ({id, img})),
      urgent,
      status: dateStatus(urgent, pending, cleared, rows.length),
      summary: [
        rows.length + ' 条',
        pending.length && pending.length + ' 条草稿待导入',
        imported && imported + ' 条在剪映里等导出',
        cleared && cleared + ' 条已清掉',
      ].filter(Boolean).join(' · '),
    };
  });
}

export type DraftDate = ReturnType<typeof groupDraftDates>[number] & {
  done?:boolean;sending?:boolean;today?:boolean;filtered?:boolean;
  pills?: {tone:string;text:string}[];
};

export function defaultDraftDate(dates: DraftDate[]) {
  return [...dates].reverse().find(date => date.urgent && date.key !== unknown)
    ?? dates.find(date => date.urgent)
    ?? dates.find(date => date.pendingIds.length)
    ?? dates[0];
}
