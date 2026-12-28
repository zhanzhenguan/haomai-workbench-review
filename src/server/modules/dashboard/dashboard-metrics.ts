import {withAccountUsers,isActiveAccount} from '../../auth/account-identity.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import type { LedgerDatabase } from '../../db.js';
import type { Metrics } from '../../../shared/core/dashboard.js';
import {dashboardInputs} from './dashboard-inputs.js';
import {namedVideos} from '../video/video-names.js';
import {publishPair} from '../publish/publish-service.js';

/** Copy is only needed for the few displayed names, never the numeric cohorts. */
export function dashboardNamedVideos(db:LedgerDatabase,videos:any[]){
  const copies=new Map<string,string>();
  for(let offset=0;offset<videos.length;offset+=500){
    const ids=videos.slice(offset,offset+500).map(v=>v.id);
    for(const row of db.prepare('SELECT id,copy FROM videos WHERE id IN ('+ids.map(()=>'?').join(',')+')').all(...ids) as {id:string;copy:string}[])copies.set(row.id,row.copy);
  }
  return namedVideos(db,videos.map(v=>({...v,copy:copies.get(v.id)||''})));
}
const roundRate = (n:number,d:number) => d ? Math.round(n/d*100) : 0;
export function dashboardMetrics(db: LedgerDatabase, now: number, ids: Set<string>, stuckHours=24) {
  const {videos,publications:pubs}=dashboardInputs(db,ids,now,stuckHours);
  const videosByOwner=new Map<string,any[]>();
  for(const video of videos){
    let owned=videosByOwner.get(video.user_id);
    if(!owned){owned=[];videosByOwner.set(video.user_id,owned);}
    owned.push(video);
  }
  const historyAccounts = withAccountUsers(db,db.prepare("SELECT * FROM accounts").all() as any[]).filter(
    (a) => a.userIds.some((id:string)=>ids.has(id)),
  );
  const accounts=historyAccounts.filter(isActiveAccount);
  const confirmed=pubs.filter((p):p is typeof p&{published_at:number}=>p.published_at!==null&&p.published_at<=now);
  // 发布率看素材是否成功过，发帖量按素材和账号计。
  const success = new Set(confirmed.map(p=>p.video_id));
  const publishedByWindow = new Map<string,Map<string,number>>();
  const accountIds=historyAccounts.map(a=>a.id);
  const stats: any[] = latestAccountStats(db,now,accountIds);
  // All subsets live only for this calculation. Reuse the owner partition across
  // the dashboard's periods instead of scanning every account's rows each time.
  const byAccount=new Map<string,any[]>(),byVideo=new Map<string,any[]>();
  for(const row of stats){if(!byAccount.has(row.account_id))byAccount.set(row.account_id,[]);byAccount.get(row.account_id)!.push(row);if(row.video_id){if(!byVideo.has(row.video_id))byVideo.set(row.video_id,[]);byVideo.get(row.video_id)!.push(row);}}
  const lines=['autoedit','talk','remix','dedup'] as const;
  const cohorts=new Map<string,{videos:any[];stats:any[]}>();
  const metricCache=new Map<string,Metrics>();
  function metric(ownerIds: Set<string>, a: number, b: number): Metrics {
    const ownerKey=[...ownerIds].sort().join(','),cacheKey=ownerKey+':'+a+':'+b,cached=metricCache.get(cacheKey);if(cached)return cached;
    let cohort=cohorts.get(ownerKey);
    if(!cohort){
      const own=ownerIds.size===1?videosByOwner.get(ownerIds.values().next().value!)??[]:videos.filter(v=>ownerIds.has(v.user_id));
      cohort={videos:own,stats:historyAccounts.filter(x=>x.userIds.some((id:string)=>ownerIds.has(id))).flatMap(x=>byAccount.get(x.id)||[])};
      cohorts.set(ownerKey,cohort);
    }
    const windowKey = a + ':' + b;
    const cachedWindow = publishedByWindow.get(windowKey);
    const published = cachedWindow ?? new Map<string,number>();
    if(!cachedWindow){
      const pairs=new Set<string>();
      for(const post of confirmed){
        if(post.published_at<a||post.published_at>=b)continue;
        const key=publishPair(post.video_id,post.account_id);
        if(pairs.has(key))continue;
        pairs.add(key);
        published.set(post.video_id,(published.get(post.video_id)??0)+1);
      }
      publishedByWindow.set(windowKey,published);
    }
    const sources=Object.fromEntries(lines.map(line=>[line,{submitted:0,made:0,ready:0,published:0,discarded:0,plays:0}])) as NonNullable<Metrics['sources']>;
    const result={sub:0,publishedCohort:0,eligibleCohort:0,discarded:0,sources,pub:0,make:0,ready:0,jy:0,
      queued:0,returned:0,awaitingImport:0,awaitingReconcile:0,stuck:0,expired:0,rate:0,plays:0};
    for(const video of cohort.videos){
      const submitted=video.submitted_at>=a&&video.submitted_at<b,discarded=video.status==='discarded';
      const ready=video.status==='ready'&&!video.expired,posted=published.get(video.id)??0;
      result.sub+=Number(submitted);
      result.publishedCohort+=Number(submitted&&success.has(video.id));
      result.eligibleCohort+=Number(submitted&&!discarded&&!video.expired);
      result.discarded+=Number(submitted&&discarded);
      result.pub+=posted;
      result.make+=Number(video.status==='making');
      result.ready+=Number(ready);
      result.jy+=Number(video.status==='in_jianying'&&!video.expired);
      result.expired+=Number(video.expired);
      switch(video.backlog?.state){
        case 'queued': result.queued++; break;
        case 'returned': result.returned++; break;
        case 'awaiting_import': result.awaitingImport++; break;
        case 'awaiting_reconcile': result.awaitingReconcile++; break;
        case 'stuck': case 'failed': result.stuck++; break;
      }
      if(!Object.hasOwn(sources,video.line))continue;
      const source=sources[video.line as keyof typeof sources];
      source.submitted+=Number(submitted);
      source.discarded+=Number(submitted&&discarded);
      source.made+=Number(video.ready_at!==null&&video.ready_at>=a&&video.ready_at<b);
      source.ready+=Number(ready);
      source.published+=posted;
      for(const stat of byVideo.get(video.id)??[])
        if(stat.published_at>=a&&stat.published_at<b&&stat.published_at<=now)source.plays+=stat.plays;
    }
    result.rate=roundRate(result.publishedCohort,result.eligibleCohort);
    for(const stat of cohort.stats)if(stat.published_at>=a&&stat.published_at<b&&stat.published_at<=now)result.plays+=stat.plays;
    metricCache.set(cacheKey,result);return result;
  }
  return { videos, videosByOwner, accounts, metric, stats };
}
