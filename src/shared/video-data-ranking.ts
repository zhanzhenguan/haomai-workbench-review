type Period = 'day' | 'week' | 'month';
type Range = {plays:number; coverage?:{hasValues:boolean}};
type Plays = {yesterdayPlays:number|null; week:Range; month:Range};

export function compareVideoPlays(a:number|null|undefined,b:number|null|undefined){
  if(a==null)return b==null?0:1;
  if(b==null)return -1;
  return b-a;
}

export function videoPeriodPlays(row:Plays,period:Period){
  if(period==='day')return row.yesterdayPlays;
  return row[period].coverage?.hasValues===false?null:row[period].plays;
}

export function rankVideoRows<T extends Plays & {id:string}>(rows:readonly T[],period:Period){
  return [...rows].sort((a,b)=>compareVideoPlays(videoPeriodPlays(a,period),videoPeriodPlays(b,period))||a.id.localeCompare(b.id));
}
