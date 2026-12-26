import type {LedgerDatabase} from '../../db.js';
import {mergedAccountIds,resolveAccountId} from '../../auth/account-identity.js';
import {captureCandidates} from './publication-capture.js';
import type {Statement} from 'better-sqlite3';

export const publicationDescription=(text:string)=>Array.from(text.replace(/#[^\s#]+/gu,'').replace(/\s/gu,'')).slice(0,12).join('');
type Work={externalId:string;description:string;publishedAt:number;publicationId?:string};
/** The first immutable result event is the actual-send clock. Never use the
 * mutable publish_items.updated_at. Legacy publications.created_at is the
 * first received result; event_at/published_at can move on reconciliation. */
export function matchPublication(db:LedgerDatabase,accountId:string,demo:number,work:Work,relatedIds:string[]=[]){
  return publicationMatcher(db,accountId,demo,relatedIds)(work);
}

export function publicationMatcher(db:LedgerDatabase,accountId:string,demo:number,relatedIds:string[]=[]){
  const canonical=resolveAccountId(db,accountId),ids=[...new Set([canonical,...mergedAccountIds(db,canonical),...relatedIds])],marks=ids.map(()=>'?').join(',');
  type Match={video_id:string};
  type Finder=Statement<(string|number)[],Match>;
  let claim:Statement<string[]>|undefined,direct:Finder|undefined,byWork:Finder|undefined,byItem:Finder|undefined;
  return (work:Work)=>{
    const accept=(rows:Match[])=>{
      if(rows.length!==1)return undefined;
      claim??=db.prepare(`SELECT 1 FROM account_stats WHERE account_id IN (${marks}) AND video_id=? AND external_id<>? LIMIT 1`);
      return claim.get(...ids,rows[0].video_id,work.externalId)?undefined:rows[0];
    };
    if(work.publicationId){
      direct??=db.prepare<(string|number)[],Match>(`SELECT DISTINCT video_id FROM publications WHERE account_id IN (${marks}) AND demo=? AND (client_publication_id=? OR id=?)`);
      const row=accept(direct.all(...ids,demo,work.publicationId,work.publicationId));
      if(row)return row;
    }
    byWork??=db.prepare<(string|number)[],Match>(`SELECT DISTINCT video_id FROM publications WHERE account_id IN (${marks}) AND demo=? AND external_id=?`);
    const identified=accept(byWork.all(...ids,demo,work.externalId));
    if(identified)return identified;
    if(work.publicationId){
      byItem??=db.prepare<(string|number)[],Match>(`SELECT DISTINCT video_id FROM publish_items WHERE account_id IN (${marks}) AND demo=? AND publication_id=?`);
      const row=accept(byItem.all(...ids,demo,work.publicationId));
      if(row)return row;
    }
    const matches=captureCandidates(db,canonical,demo,[work],Date.now(),ids);
    // Strict captions must retain the legacy guard against claiming a second work.
    return accept(matches.map(match=>({video_id:match.item.video_id})));
  };
}
