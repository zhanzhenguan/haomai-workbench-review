import type {LedgerDatabase} from '../db.js';
import {ApiError,DAY,type UserRow} from './auth.js';
import {resolveAccountId} from './account-identity.js';

/** The same inclusive publication window as calculateVideoData.publicFilms.
 * A grant is derived from the current database roster and latest capture only.
 * It never grants account access, uploads, original media or paid metrics.
 */
export function isTalentBoardFilm(db:LedgerDatabase,actor:Pick<UserRow,'demo'>,now:number,accountId:string,externalId:string){
  return !!db.prepare(`SELECT 1 FROM accounts a
    JOIN library_talents t ON t.id=a.talent_id AND t.demo=a.demo AND t.deleted_at IS NULL
    JOIN account_stats s ON s.rowid=(SELECT rowid FROM account_stats
      WHERE account_id=a.id AND external_id=? AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)
    WHERE a.id=? AND a.demo=? AND s.demo=a.demo AND s.published_at BETWEEN ? AND ?
    AND (s.video_id IS NULL OR EXISTS(SELECT 1 FROM videos v WHERE v.id=s.video_id AND v.demo=a.demo))`)
    .get(externalId,now,resolveAccountId(db,accountId),actor.demo,now-30*DAY,now);
}

/** Request-local batch of exactly the same source grants as isTalentBoardFilm.
 * No actor grants are stored in the shared company calculation/cache.
 */
export function talentBoardFilmLookup(db:LedgerDatabase,actor:Pick<UserRow,'demo'>,now:number,works:{accountId:string;externalId:string}[]){
  const key=(accountId:string,externalId:string)=>accountId+'\0'+externalId,allowed=new Set<string>();
  if(!works.length)return (_accountId:string,_externalId:string)=>false;
  const merges=new Map((db.prepare('SELECT old_id,new_id FROM account_merges').all() as {old_id:string;new_id:string}[]).map(r=>[r.old_id,r.new_id]));
  const canonical=new Map<string,string>();
  for(const {accountId}of works)if(!canonical.has(accountId)){
    let current=accountId;const seen=new Set<string>();
    while(merges.has(current)){if(seen.has(current))throw new ApiError(409,'ACCOUNT_MERGE_CYCLE','视频号合并映射有循环，请联系管理员');seen.add(current);current=merges.get(current)!;}
    canonical.set(accountId,current);
  }
  const selected=[...new Map(works.map(w=>[key(w.accountId,w.externalId),w])).values()];
  for(let offset=0;offset<selected.length;offset+=300){
    const batch=selected.slice(offset,offset+300);
    const rows=db.prepare(`WITH chosen(original_id,account_id,external_id) AS (VALUES ${batch.map(()=>'(?,?,?)').join(',')})
      SELECT c.original_id,c.external_id FROM chosen c JOIN accounts a ON a.id=c.account_id
      JOIN library_talents t ON t.id=a.talent_id AND t.demo=a.demo AND t.deleted_at IS NULL
      JOIN account_stats s ON s.rowid=(SELECT rowid FROM account_stats WHERE account_id=a.id AND external_id=c.external_id AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)
      WHERE a.demo=? AND s.demo=a.demo AND s.published_at BETWEEN ? AND ?
      AND (s.video_id IS NULL OR EXISTS(SELECT 1 FROM videos v WHERE v.id=s.video_id AND v.demo=a.demo))`)
      .all(...batch.flatMap(w=>[w.accountId,canonical.get(w.accountId)!,w.externalId]),now,actor.demo,now-30*DAY,now) as {original_id:string;external_id:string}[];
    for(const row of rows)allowed.add(key(row.original_id,row.external_id));
  }
  return (accountId:string,externalId:string)=>allowed.has(key(accountId,externalId));
}

export function isTalentBoardVideo(db:LedgerDatabase,actor:Pick<UserRow,'demo'>,now:number,videoId:string,coverPath?:string){
  const rows=db.prepare(`SELECT s.account_id,s.external_id FROM account_stats s JOIN videos v ON v.id=s.video_id
    WHERE v.id=? AND v.demo=? AND s.demo=? AND s.captured_at<=? ${coverPath?'AND v.cover_path=?':''}
    AND s.rowid=(SELECT rowid FROM account_stats WHERE account_id=s.account_id AND external_id=s.external_id AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)`)
    .all(videoId,actor.demo,actor.demo,now,...(coverPath?[coverPath]:[]),now) as {account_id:string;external_id:string}[];
  return rows.some(s=>isTalentBoardFilm(db,actor,now,s.account_id,s.external_id));
}
