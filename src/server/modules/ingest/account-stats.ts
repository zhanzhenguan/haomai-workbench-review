import {permissionFlags} from '../../auth/permission-flags.js';
import {captureCandidates,preparedOnDevice} from '../publish/publication-capture.js';
import {publicationMatcher} from '../publish/publication-match.js';
import {createHash,randomUUID} from 'node:crypto';
import type {Statement} from 'better-sqlite3';
import {accountOwnerDevice,type StatsAccount as Account} from '../publish/publish-accounts.js';
import {recordAccountFinder} from '../../auth/account-identity.js';
import {oldVersion} from '../dashboard/dashboard.js';
import {statsCarry,comparableStatsExtra} from '../account/account-stats-carry.js';
import { ApiError, audit, getUser, type AuthContext, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import { type AccountReading, type AccountStats } from "../../../shared/workspace/ingest.js";
import {future,statsExtra} from './scope.js';
import {projectVideo} from './projection.js';

/** 视频号读数与作品快照的写入：重复按同一编号幂等，冲突原样抛错。 */
export function recordRead(db: LedgerDatabase, actor: UserRow, a: Account, r: AccountReading) {
  if(r.result==='ok'&&r.finderId)recordAccountFinder(db,actor,a.id,r.finderId,r.capturedAt);
  if(db.prepare('SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=?').get(a.id,r.capturedAt))return false;
  db.prepare('INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),a.id,actor.id,r.capturedAt,r.result,r.works,r.fans??null,r.source,a.demo);
  return true;
}
export function applyStats(db: LedgerDatabase, now: () => number, a: Account, auth: AuthContext, input: AccountStats, legacy: boolean) {
    const actor=auth.user;
    let accepted = 0,
      duplicates = 0;
    const matches: {
      externalId: string;
      videoId: string | null;
      method: string;
    }[] = [];
    let candidates=legacy&&input.allowCapture!==false?captureCandidates(db,a.id,a.demo,input.items,input.capturedAt):[];
    if(candidates.some(({item})=>item.scheduled_at!==null&&item.result!=='published')){
      // Legacy hosts announce the total before sending batches without an index.
      // A partial list cannot confirm that a scheduled work is unique.
      const receipt=db.prepare(`SELECT r.works,c.version FROM account_reads r JOIN clients c ON c.user_id=? AND c.device_id=?
        WHERE r.account_id=? AND r.captured_at=? AND r.result='ok'`)
        .get(actor.id,auth.session.device_id,a.id,input.capturedAt) as {works:number;version:string|null}|undefined;
      // 1.2.41 was a hotfix on the 1.2.39 branch and uses the same uploader.
      const release=receipt?.version?.match(/^(\d+\.\d+\.\d+)(?:[-+]\S+)?$/)?.[1];
      if(receipt&&release&&(release==='1.2.41'||oldVersion(release,'1.2.40'))
        &&receipt.works>new Set(input.items.map(work=>work.externalId)).size)
        candidates=candidates.filter(({item})=>item.scheduled_at===null||item.result==='published');
    }
    const source=permissionFlags.trustedReports&&candidates.some(({item})=>item.user_id!==actor.id)?accountOwnerDevice(db,auth,a):null;
    const prepared=source?preparedOnDevice(db):undefined;
    const captured=permissionFlags.trustedReports?candidates.filter(({item,work})=>item.user_id===actor.id||item.result==='published'&&item.external_id===work.externalId||
      !!(source&&prepared?.(item,source.deviceId,input.capturedAt))):candidates;
    const capturedById=new Map(captured.map(match=>[match.work.externalId,match.item]));
    const carry=statsCarry(db,a.id,input.capturedAt);
    const findSnapshot=db.prepare("SELECT description,duration,published_at,plays,likes,shares,comments,extra_json,raw_flags_json,yesterday_plays,yesterday_plays_origin FROM account_stats WHERE account_id=? AND external_id=? AND captured_at=?");
    const insertSnapshot=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo,extra_json,raw_flags_json,yesterday_plays,yesterday_plays_origin) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const confirmLegacy=db.prepare("UPDATE account_stats SET yesterday_plays_origin='explicit' WHERE account_id=? AND external_id=? AND captured_at=?");
    let matchExplicit:ReturnType<typeof publicationMatcher>|undefined;
    for (const s of input.items) {
      future(s.publishedAt, now());
      const match=capturedById.get(s.externalId)??(s.publicationId?(matchExplicit??=publicationMatcher(db,a.id,a.demo))(s):undefined);
      const method = match ? "publication" : "unmatched";
      const old = findSnapshot.get(a.id, s.externalId, input.capturedAt) as any;
      if (old) {
        const {yesterday_plays_origin:origin,...previous}=old;
        const comparable={...previous,extra_json:comparableStatsExtra(old.extra_json,s)};
        if (
          JSON.stringify(Object.values(comparable)) !==
          JSON.stringify([
            s.description,
            s.duration,
            s.publishedAt,
            s.plays,
            s.likes,
            s.shares,
            s.comments,
            statsExtra(s),
            JSON.stringify(s.rawFlags||{}),
            s.yesterdayPlays??old.yesterday_plays,
          ])
        )
          throw new ApiError(
            409,
            "STATS_CONFLICT",
            "同一快照编号的数字不能更改",
          );
        if(origin==='legacy'&&s.yesterdayPlays!==undefined){
          confirmLegacy.run(a.id,s.externalId,input.capturedAt);
          carry.fillLater(s.externalId);
        }
        duplicates++;
      } else {
        const enriched=carry.values(s.externalId,s.yesterdayPlays??null,JSON.parse(statsExtra(s)));
        insertSnapshot.run(
          randomUUID(),
          a.id,
          match?.video_id || null,
          s.externalId,
          s.description,
          s.duration,
          s.publishedAt,
          s.plays,
          s.likes,
          s.shares,
          s.comments,
          input.capturedAt,
          method,
          a.demo,
          enriched.extra,
          JSON.stringify(s.rawFlags||{}),
          enriched.yesterday,
          enriched.origin,
        );
        if(enriched.origin==='explicit')carry.fillLater(s.externalId);
        accepted++;
      }
      matches.push({
        externalId: s.externalId,
        videoId: match?.video_id || null,
        method,
      });
    }
    let eventExists:Statement<[string]>|undefined,lastEvent:Statement<[string],{at:number|null}>|undefined;
    let insertEvent:Statement<(string|number)[]>|undefined;
    const owners=new Map<string,UserRow|undefined>();
    for(const {item:p,work} of captured){
      const publishedAt=p.scheduled_at!==null?Math.max(p.scheduled_at,work.publishedAt):work.publishedAt;
      if(p.result==='published'&&p.external_id===work.externalId&&((permissionFlags.trustedReports&&p.user_id!==actor.id)||p.published_at===publishedAt))continue;
      if(!owners.has(p.user_id))owners.set(p.user_id,getUser(db,p.user_id));
      const owner=owners.get(p.user_id);if(!owner)continue;
      const key=createHash('sha256').update('capture:'+p.publication_id+':'+work.externalId+':'+publishedAt).digest('hex');
      const eventId=key.slice(0,8)+'-'+key.slice(8,12)+'-4'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
      eventExists??=db.prepare('SELECT 1 FROM video_events WHERE client_event_id=?');
      if(eventExists.get(eventId))continue;
      lastEvent??=db.prepare<[string],{at:number|null}>('SELECT MAX(occurred_at) at FROM video_events WHERE video_id=?');
      const latest=lastEvent.get(p.video_id)!;
      const at=Math.max(now(),(latest.at??0)+1);
      const event={client_event_id:eventId,occurred_at:at,video_id:p.video_id,type:'publication_result',data:{publicationId:p.publication_id,accountId:p.account_id,result:'published',publishedAt,externalId:work.externalId,scheduledAt:p.scheduled_at,productLink:p.product_link,productName:p.product_name,isOriginal:!!p.is_original,description:p.description,shortTitle:p.short_title,aiLabel:p.ai_label,message:'已在作品列表核对，已发'}};
      insertEvent??=db.prepare('INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,?,?,?,?,?)');
      insertEvent.run(randomUUID(),eventId,p.video_id,owner.id,'publication_result',at,now(),JSON.stringify(event),owner.demo);
      projectVideo(db,p.video_id,owner,now());
      if(owner.id!==actor.id&&source)audit(db,actor,'publish_capture_confirmed',p.publication_id,{accountId:a.id,clientId:source.id},at);
    }
    if(input.observations?.length){
      const getFlags=db.prepare('SELECT raw_flags_json FROM account_work_flags WHERE account_id=? AND external_id=? AND captured_at=?');
      const insertFlags=db.prepare('INSERT OR IGNORE INTO account_work_flags(account_id,external_id,captured_at,raw_flags_json,demo) VALUES(?,?,?,?,?)');
      for(const item of input.observations){
        const raw=JSON.stringify(item.rawFlags),old=getFlags.get(a.id,item.externalId,input.capturedAt) as {raw_flags_json:string}|undefined;
        if(old&&old.raw_flags_json!==raw)throw new ApiError(409,'FLAGS_CONFLICT','同一作品快照的原始字段不能更改');
        insertFlags.run(a.id,item.externalId,input.capturedAt,raw,a.demo);
      }
    }
    // A legacy host has no account-reads endpoint; accepted stats imply a read.
    if(legacy&&input.items.every(s=>s.yesterdayPlays===undefined&&s.follows===undefined&&s.sharesChat===undefined&&s.sharesSns===undefined)&&!db.prepare('SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=?').get(a.id,input.capturedAt))
      db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,'ok',?,NULL,'publish',?)").run(randomUUID(),a.id,actor.id,input.capturedAt,input.items.length,a.demo);
    if (actor.role === "admin" && accepted)
      audit(db, actor, "ingest_stats", a.id, { accepted }, now());
    return {accepted,duplicates,matches};
}