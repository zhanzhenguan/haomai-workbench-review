import {dateKey,dateLabel,type DraftDate} from '../features/publish/draft-dates';

export type PublishDateItem={id:string;st:string;submittedAt?:number;img?:string;source?:string;result?:string;publishLock?:string|null;publishStalled?:boolean};
export function groupPublishDates(items:PublishDateItem[],now:number,run?:{st:Record<string,string>;phase:string}|null):DraftDate[]{
  const groups=new Map<string,PublishDateItem[]>();
  for(const item of items){
    if(!['pub','done'].includes(item.st))continue;
    const key=Number.isFinite(item.submittedAt)?dateKey.format(item.submittedAt):'unknown';
    const rows=groups.get(key)||[];rows.push(item);groups.set(key,rows);
  }
  return [...groups].sort(([a],[b])=>a==='unknown'?1:b==='unknown'?-1:b.localeCompare(a)).map(([key,rows])=>{
    const pending=rows.filter(row=>row.st==='pub');
    const sending=pending.some(row=>row.publishLock==='pending'&&!row.publishStalled)||!!run&&['sending','scan','running'].includes(run.phase)&&pending.some(row=>['sending','scan','held','queued','wait'].includes(run.st[row.id]));
    const done=pending.length===0;
    return {key,...dateLabel(key),ids:rows.map(row=>row.id),pendingIds:pending.map(row=>row.id),
      covers:rows.slice(0,3).map(({id,img})=>({id,img})),urgent:false,done,sending,today:key===dateKey.format(now),
      status:{tone:done?'published':sending?'sending':'days',text:done?'✓ 都发了':sending?'正在发 · 还剩 '+pending.length:pending.length+' 条没发'},
      summary:rows.length+' 条 · '+(done?'都发了':pending.length+' 条没发')};
  });
}

export type DateCompletionRecord=Record<string,{ids:string[];pending:boolean;celebrated:string}>;
export function advanceDateCompletions(previous:DateCompletionRecord,dates:DraftDate[]){
  const record:DateCompletionRecord={},completed:string[]=[];
  for(const date of dates){
    const ids=[...date.ids].sort(),signature=ids.join(','),before=previous[date.key];
    // An initial already-complete folder is history. A deletion/disappearance is
    // never evidence of publication: every member of the observed batch remains.
    const hit=!!date.done&&!!before?.pending&&before.ids.every(id=>ids.includes(id))&&before.celebrated!==signature;
    if(hit)completed.push(date.key);
    record[date.key]={ids,pending:!date.done,celebrated:date.done?signature:before?.celebrated||''};
  }
  return {record,completed:completed.sort()};
}
export const completedDateLabel=(days:string[])=>days.map(day=>day==='unknown'?'日期不详':Number(day.slice(-2))).join('、')+' 号交的都发完了';
