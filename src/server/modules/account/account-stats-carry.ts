import type {LedgerDatabase} from '../../db.js';
import {beijingDay} from '../../utils/video-data-time.js';

const DAY=86400000;
export const carriedExtraKeys=['follows','sharesChat','sharesSns','fullPlayRate','avgPlayTimeSec','fastFlipRate'] as const;

// Keep the timestamp column bare so stats_latest can seek one work/day.
export const earlierStatsSql=`SELECT yesterday_plays,yesterday_plays_origin,extra_json FROM account_stats
  WHERE account_id=? AND external_id=? AND captured_at>=? AND captured_at<? ORDER BY captured_at DESC`;
export const laterYesterdaySql=`SELECT yesterday_plays,yesterday_plays_origin FROM account_stats
  WHERE account_id=? AND external_id=? AND captured_at>? AND captured_at<? AND yesterday_plays IS NOT NULL
    AND yesterday_plays_origin IN ('explicit','legacy')
  ORDER BY yesterday_plays_origin='explicit' DESC,captured_at LIMIT 1`;
export const fillLaterYesterdaySql=`WITH repairs AS MATERIALIZED (
  SELECT target.rowid,COALESCE(
    (SELECT source.yesterday_plays FROM account_stats source
      WHERE source.account_id=target.account_id AND source.external_id=target.external_id
        AND source.captured_at>=@start AND source.captured_at<target.captured_at
        AND source.yesterday_plays_origin='explicit' ORDER BY source.captured_at DESC LIMIT 1),
    (SELECT source.yesterday_plays FROM account_stats source
      WHERE source.account_id=target.account_id AND source.external_id=target.external_id
        AND source.captured_at>target.captured_at AND source.captured_at<@end
        AND source.yesterday_plays_origin='explicit' ORDER BY source.captured_at LIMIT 1)
  ) value FROM account_stats target
  WHERE target.account_id=@accountId AND target.external_id=@externalId
    AND target.captured_at>=@start AND target.captured_at<@end AND target.yesterday_plays_origin<>'explicit'
    AND (target.yesterday_plays_origin<>'legacy' OR target.yesterday_plays IS NULL)
)
UPDATE account_stats AS target SET yesterday_plays=repairs.value,yesterday_plays_origin='carried'
FROM repairs WHERE target.rowid=repairs.rowid AND repairs.value IS NOT NULL
  AND (target.yesterday_plays IS NOT repairs.value OR target.yesterday_plays_origin<>'carried')`;

/** Prepare once per batch; all reads and repairs run inside the ingest transaction. */
export function statsCarry(db:LedgerDatabase,accountId:string,capturedAt:number){
  const start=beijingDay(capturedAt),end=start+DAY;
  const earlier=db.prepare(earlierStatsSql),later=db.prepare(laterYesterdaySql),fill=db.prepare(fillLaterYesterdaySql);
  return {
    values(externalId:string,yesterday:number|null,extra:Record<string,unknown>){
      const explicit=yesterday!==null;
      const missing=new Set<string>(carriedExtraKeys.filter(key=>!Object.hasOwn(extra,key)));
      const merged={...extra};
      let legacy:number|null=null;
      if(yesterday===null||missing.size){
        for(const row of earlier.iterate(accountId,externalId,start,capturedAt) as Iterable<{yesterday_plays:number|null;yesterday_plays_origin:string;extra_json:string}>){
          if(row.yesterday_plays_origin==='explicit')yesterday??=row.yesterday_plays;
          if(row.yesterday_plays_origin==='legacy')legacy??=row.yesterday_plays;
          if(missing.size){
            const previous=JSON.parse(row.extra_json);
            for(const key of missing)if(Object.hasOwn(previous,key)){merged[key]=previous[key];missing.delete(key);}
          }
          if(yesterday!==null&&!missing.size)break;
        }
        if(yesterday===null){
          const next=later.get(accountId,externalId,capturedAt,end) as {yesterday_plays:number;yesterday_plays_origin:string}|undefined;
          yesterday=next?.yesterday_plays_origin==='explicit'?next.yesterday_plays:legacy??next?.yesterday_plays??null;
        }
      }
      return {yesterday,origin:explicit?'explicit':yesterday===null?'missing':'carried',extra:JSON.stringify(merged)};
    },
    fillLater(externalId:string){return fill.run({start,end,accountId,externalId}).changes;},
  };
}

// Enrichment is derived. Retrying the original sparse payload must stay a
// duplicate, while every explicitly supplied value must still match exactly.
export function comparableStatsExtra(stored:string,incoming:Record<string,unknown>){
  const extra=JSON.parse(stored);
  for(const key of carriedExtraKeys)if(!Object.hasOwn(incoming,key))delete extra[key];
  return JSON.stringify(extra);
}
