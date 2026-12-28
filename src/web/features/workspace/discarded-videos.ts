import {dateKey,dateLabel,groupByDraftDate} from '../publish/draft-dates';

const dayMs = 86400000;
const keepDays = 7;
const beijingTime = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export type DiscardEvent = {videoId: string; eventId: string};
export type DiscardedVideo = DiscardEvent & {
  name: string;
  at: number;
  submittedAt?: number | null;
  reason: 'manual' | 'unwanted' | 'editing_replaced';
};

export function deliveryDay(at?: number | null) {
  return typeof at === 'number' && Number.isFinite(at) ? dateKey.format(at) : 'unknown';
}

export const discardDeadline = (item: DiscardedVideo) => item.at+keepDays*dayMs;
export const activeDiscards = (items: readonly DiscardedVideo[], now: number) => items.filter(item=>discardDeadline(item)>now);

export function nextDiscardChange(items: readonly DiscardedVideo[], now: number) {
  const midnight = Date.parse(dateKey.format(now)+'T00:00:00+08:00')+dayMs;
  return items.reduce((next,item)=>Math.min(next,discardDeadline(item)),midnight);
}

export function groupDiscardedVideos(items: readonly DiscardedVideo[], now: number) {
  const today = dateKey.format(now);
  const yesterday = dateKey.format(now-dayMs);
  return groupByDraftDate(activeDiscards(items,now),item => item.at).map(([day,rows]) => {
    const prefix = day === today ? '今天 ' : day === yesterday ? '昨天 ' : '';
    const title = prefix + dateLabel(day).short + ' 收掉的';
    const elapsed = (Date.parse(today)-Date.parse(day))/dayMs;
    const daysLeft = keepDays-elapsed;
    const earliest = rows.reduce((at,row)=>Math.min(at,discardDeadline(row)),Infinity);
    const expiry = daysLeft
      ? daysLeft+(rows.some(row=>row.reason==='editing_replaced')?' 天后移出列表':' 天后清掉')
      : '今天 '+beijingTime.format(earliest)+(rows.some(row=>discardDeadline(row)!==earliest)?' 起':' ')+'到期';
    return {day,title,rows,expiry};
  });
}

export function selectedDiscardEvents(items: readonly DiscardedVideo[], checked: ReadonlySet<string>) {
  return items.filter(item => item.reason !== 'editing_replaced' && checked.has(item.eventId)).map(({videoId,eventId}) => ({videoId,eventId}));
}
