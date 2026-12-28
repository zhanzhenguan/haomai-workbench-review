import type {AdCoverage,AdFreshness} from '../../shared/ad';

const clockFormat=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Shanghai'});
export const adDayFormat=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'});
const beijingDate=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'});
export const adTime=(n:number|null|undefined)=>n?clockFormat.format(n):'—';

export function adFreshnessTime(lastSuccessAt:number,now:number){
  const time=adTime(lastSuccessAt);
  return beijingDate.format(lastSuccessAt)===beijingDate.format(now)?time:adDayFormat.format(lastSuccessAt).replace('/','-')+' '+time;
}

export const isAdCoverageStale=(coverage:AdCoverage,now:number)=>
  coverage.incomplete>0||coverage.staleAt!==null&&now>coverage.staleAt;

export const isAdStale=(freshness:AdFreshness,now:number)=>freshness.needLogin||!freshness.lastSuccessAt||
  (freshness.coverage?isAdCoverageStale(freshness.coverage,now):now-freshness.lastSuccessAt>2*3600000);

export function adTentative(coverage:AdCoverage|undefined,now:number,needLogin=false){
  if(!coverage?.expected||!needLogin&&!isAdCoverageStale(coverage,now))return '';
  return coverage.through===null?'暂计':'暂计 · 截至 '+adFreshnessTime(coverage.through,now);
}
