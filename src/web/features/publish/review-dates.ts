import {dateKey,dateLabel,groupByDraftDate,type DraftDate} from './draft-dates';
import {groupPublishDates,type PublishDateItem} from '../../lib/publish-dates';

export function publishReviewDates(items: PublishDateItem[], reviewed: ReadonlySet<string>, now: number, run?: Parameters<typeof groupPublishDates>[2]) {
  const byId=new Map(items.map(item=>[item.id,item]));
  return groupPublishDates(items,now,run).flatMap(day=>{
    const pendingIds = day.pendingIds.filter(id=>!reviewed.has(id));
    if (!pendingIds.length && day.pendingIds.length) return [];
    if (day.done) return [day];
    return [{...day,ids:pendingIds,pendingIds,covers:pendingIds.slice(0,3).map(id=>({id,img:byId.get(id)?.img})),
      status:{tone:'review-status',text:pendingIds.length+' 条没审'},summary:pendingIds.length+' 条没审'}];
  });
}

const yesterday = 86400000;

export function reviewedDates(items: PublishDateItem[], now: number, groupAt: (id: string) => number | undefined, listed: (id: string) => boolean): DraftDate[] {
  const today = dateKey.format(now), previous = dateKey.format(now-yesterday);
  return groupByDraftDate(items,item=>groupAt(item.id)).map(([key,rows])=>{
    const date = dateLabel(key,'审的');
    const type = key===today?'今天':key===previous?'昨天':date.week;
    const week = key===today||key===previous?type+'审的':date.week;
    const pendingIds = rows.filter(row=>!listed(row.id)).map(row=>row.id);
    const remaining = pendingIds.length;
    return {key,...date,week,heading:key==='unknown'?date.heading:
      (key===today||key===previous?type+' · ':'')+date.heading.replace(/ 周.审的$/,'审的'),
      ids:rows.map(row=>row.id),pendingIds,covers:rows.slice(0,3).map(({id,img})=>({id,img})),urgent:false,
      status:{tone:'review-status',text:remaining?remaining+' 条没加':'都加进发布单了'},
      summary:rows.length+' 条 · '+(remaining?'还有 '+remaining+' 条没加进发布单':'都加进发布单了')};
  });
}

export function deliveryLabel(at?: number) {
  if (!Number.isFinite(at)) return '';
  const day = dateKey.format(at);
  return Number(day.slice(5,7))+'.'+Number(day.slice(8))+' 交的';
}
