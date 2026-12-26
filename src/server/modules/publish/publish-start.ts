import type {LedgerDatabase} from '../../db.js';
import {ApiError, audit, type UserRow} from '../../auth/auth.js';
import {publishNeedsReimport} from '../../../shared/publish-failure.js';
import {findIntro} from '../intro/intros.js';
import {introTalentError,introTalentResolver} from '../intro/intro-talent.js';
import {publishScheduleProblem} from '../../../shared/publish-schedule.js';
import {verifyIntroObject,type IntroObject} from '../intro/intro-object.js';
import type {VideoStorage} from '../../infra/config.js';
import {qihaoAutoAllowed} from '../qihao/qihao.js';
import {qihaoBeijingDay} from '../../../shared/core/qihao.js';
import {INTRO_ERRORS,supportsIntro} from '../../../shared/intro.js';

const UNSTARTED_WAIT_MS=10*60_000,RECOVERY_CHECK_MS=60_000;
const recoveryChecks=new WeakMap<LedgerDatabase,Map<string,number>>();
const UNSTARTED_MESSAGE='上次没发完，已经可以重新发了';
type RecoveryRow={id:string;job_id:string;publication_id:string;video_id:string;job_created_at:number;external_id:string|null;result:string;repeat_id:string|null};
type PublishAttempt={attemptId:string;deviceId:string};

function jobAttempt(db:LedgerDatabase,jobId:string):PublishAttempt|undefined{
  const row=db.prepare("SELECT changes_json FROM audit_logs WHERE target_id=? AND action='publish_attempt_started' LIMIT 1").get(jobId) as {changes_json:string}|undefined;
  return row&&JSON.parse(row.changes_json) as PublishAttempt;
}

function claimAttempt(db:LedgerDatabase,user:UserRow,jobId:string,attempt:PublishAttempt,at:number){
  if(!db.prepare('SELECT 1 FROM publish_jobs WHERE id=? AND user_id=?').get(jobId,user.id))
    throw new ApiError(404,'NOT_FOUND','发布单没找到');
  const current=jobAttempt(db,jobId);
  const busy=()=>new ApiError(409,'PUBLISHER_RUNNING','正在处理一单，请等这单结束');
  if(current){
    if(current.attemptId!==attempt.attemptId||current.deviceId!==attempt.deviceId)throw busy();
    return;
  }
  // A 1.2.39 host can still be between prepare and its final click.
  if(db.prepare(`SELECT 1 FROM publish_items p JOIN audit_logs a ON a.target_id=p.publication_id
      WHERE p.job_id=? AND p.result='pending' AND a.action='publish_prepared' LIMIT 1`).get(jobId))throw busy();
  audit(db,user,'publish_attempt_started',jobId,attempt,at);
}

export function hasQihaoPublishSession(db:LedgerDatabase,jobId:string,sessionId?:string){
  return !!sessionId&&!!db.prepare(`SELECT 1 FROM audit_logs WHERE target_id=? AND action='qihao_publish_session'
    AND json_extract(changes_json,'$.sessionId')=?`).get(jobId,sessionId);
}

export function beginPublishAttempt(db:LedgerDatabase,user:UserRow,jobId:string,attempt:PublishAttempt,at:number){
  db.transaction(()=>claimAttempt(db,user,jobId,attempt,at)).immediate();
  return {ok:true};
}

// 1.2.1-1.2.6 only queued their fence locally. Their outbox can arrive arbitrarily
// late, so elapsed time alone cannot make those devices safe. Unknown versions
// also fail closed; only the inspected 1.2.7+ host line has the remote prepare fence.
export function hasRemotePrepare(version:string|null){
  const match=/^1\.2\.(\d+)(?:$|[-.])/u.exec(version||'');
  return !!match&&Number(match[1])>=7;
}
function recoveryEvidence(db:LedgerDatabase,user:UserRow){
  const prepared=db.prepare("SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_prepared' LIMIT 1");
  // Server receipt time catches slow clocks and delayed events, including events
  // from a later job for the same video. scan_required is not a send fence.
  const started=db.prepare("SELECT 1 FROM video_events WHERE video_id=? AND received_at>=? AND type IN ('queued','publishing','publication_result') LIMIT 1");
  const receipt=db.prepare(`SELECT 1 FROM publications WHERE client_publication_id=? AND (result IN ('published','scheduled') OR external_id IS NOT NULL)
    UNION ALL SELECT 1 FROM video_events WHERE video_id=? AND type='publication_result' AND json_extract(payload_json,'$.data.publicationId')=? LIMIT 1`);
  let works:{video_id:string;client_publication_id:string|null}[]|undefined;
  const legacyChecks=new Map<number,boolean>();
  return {
    started(row:RecoveryRow,includePrepare=true){
      const hasPrepared=!!prepared.get(row.publication_id);
      if(row.external_id!==null||(includePrepare&&hasPrepared))return true;
      // Repeats require the remote prepare fence. A legacy stage from the
      // same video and a receipt for a different publication prove nothing here.
      if(row.repeat_id)return (hasPrepared&&!!started.get(row.video_id,row.job_created_at))||!!receipt.get(row.publication_id,row.video_id,row.publication_id);
      if(started.get(row.video_id,row.job_created_at))return true;
      // No video_id index exists on publications. Read this user's job scope once
      // per recovery transaction instead of scanning publications for every item.
      works??=db.prepare(`SELECT video_id,client_publication_id FROM publications WHERE
        (result IN ('published','scheduled') OR external_id IS NOT NULL) AND video_id IN
        (SELECT p.video_id FROM publish_jobs j CROSS JOIN publish_items p ON p.job_id=j.id WHERE j.user_id=?)`).all(user.id) as {video_id:string;client_publication_id:string|null}[];
      return works!.some(work=>work.video_id===row.video_id||work.client_publication_id===row.publication_id);
    },
    legacyActive(row:RecoveryRow){
      const since=row.job_created_at;
      if(legacyChecks.has(since))return legacyChecks.get(since)!;
      // Attribute device activity only to this run: 5 min before through 60 min
      // after creation. This is not a lease on the permanent send evidence.
      const from=since-5*60_000,until=since+60*60_000;
      const clients=db.prepare('SELECT id,version,last_seen_at FROM clients WHERE user_id=? AND last_seen_at>=? AND last_seen_at<=?').all(user.id,from,until) as {id:string;version:string|null;last_seen_at:number}[];
      const sessions=db.prepare(`SELECT c.id client_id,c.version,c.last_seen_at FROM sessions s LEFT JOIN clients c ON c.user_id=s.user_id AND c.device_id=s.device_id
        WHERE s.user_id=? AND s.kind='token' AND s.last_seen_at>=? AND s.last_seen_at<=?`).all(user.id,from,until) as {client_id:string|null;version:string|null;last_seen_at:number|null}[];
      // A late heartbeat must not erase a usable pre-job snapshot. Read a fixed
      // 24 h lookback and choose the latest receipt per device, including ties.
      const heartbeats=db.prepare("SELECT client_id,received_at,json_extract(payload_json,'$.data.clientVersion') version FROM video_events WHERE user_id=? AND type='heartbeat' AND received_at>=? AND received_at<=? ORDER BY received_at DESC,rowid DESC").all(user.id,since-24*60*60_000,until) as {client_id:string|null;received_at:number;version:string|null}[];
      const snapshots=new Map<string,string|null>();
      for(const beat of heartbeats)if(beat.client_id&&beat.received_at<=since&&!snapshots.has(beat.client_id))snapshots.set(beat.client_id,beat.version);
      const unsafe=[...clients,...heartbeats.filter(beat=>beat.received_at>=from)].some(client=>!hasRemotePrepare(client.version))||
        // An in-window session must not inherit a version written after the run.
        sessions.some(session=>!hasRemotePrepare((session.last_seen_at??0)>until?snapshots.get(session.client_id||'')??null:session.version))||
        // clients.version is mutable. A later login/upgrade can overwrite a
        // legacy version before its outbox arrives. Require a pre-job heartbeat
        // snapshot when this device's current metadata was written after the job.
        clients.some(client=>client.last_seen_at>since&&!hasRemotePrepare(snapshots.get(client.id)??null));
      legacyChecks.set(since,unsafe);return unsafe;
    },
  };
}

// Workspace polling runs every 15 s. Check each user's own jobs at most once a
// minute; CROSS JOIN keeps the existing user -> job indexes as the starting path.
export function recoverNeverPrepared(db:LedgerDatabase,user:UserRow,at:number){
  let checks=recoveryChecks.get(db);
  if(!checks){checks=new Map();recoveryChecks.set(db,checks);}
  const last=checks.get(user.id);
  if(last!==undefined&&at>=last&&at-last<RECOVERY_CHECK_MS)return;
  db.transaction(()=>{
    const rows=db.prepare(`
      SELECT p.id,p.job_id,p.publication_id,p.video_id,p.external_id,p.result,p.repeat_id,j.created_at job_created_at
      FROM publish_jobs j CROSS JOIN publish_items p ON p.job_id=j.id
      WHERE j.user_id=? AND ((j.created_at<? AND p.result='pending') OR (p.result='uncertain' AND p.not_started=0)) AND p.external_id IS NULL
    `).all(user.id,at-UNSTARTED_WAIT_MS) as RecoveryRow[];
    const evidence=recoveryEvidence(db,user);
    const guarded=db.prepare("SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_recovery_needs_review' LIMIT 1");
    const release=db.prepare("UPDATE publish_items SET result='failed',not_started=1,message=?,updated_at=? WHERE id=? AND result=? AND external_id IS NULL");
    const message=UNSTARTED_MESSAGE;
    const ownedJobs=new Map<string,boolean>();
    for(const row of rows){
      if(!ownedJobs.has(row.job_id))ownedJobs.set(row.job_id,!!jobAttempt(db,row.job_id));
      if(ownedJobs.get(row.job_id))continue;
      if(row.result==='uncertain'&&!guarded.get(row.publication_id))continue;
      if(evidence.started(row)||evidence.legacyActive(row))continue;
      if(!release.run(message,at,row.id,row.result).changes)continue;
      audit(db,user,'publish_unstarted_recovered',row.publication_id,{jobId:row.job_id,message,
        reason:row.result==='uncertain'?'recovery_guard_never_prepared':'server_never_prepared'},at);
    }
  }).immediate();
  checks.set(user.id,at);
}


export function introDeviceSupports(db:LedgerDatabase,userId:string,deviceId:string){
  return supportsIntro(db.prepare('SELECT version FROM clients WHERE user_id=? AND device_id=?').pluck().get(userId,deviceId));
}

export async function missingPublishIntroObject(db:LedgerDatabase,storage:VideoStorage|undefined,user:UserRow,jobId:string,itemId:string,deviceId:string,at:number,recheckId?:string){
  const object=db.prepare(`SELECT i.* FROM publish_items p
    JOIN publish_jobs j ON j.id=p.job_id JOIN intros i ON i.id=p.intro_id AND i.demo=j.demo
    WHERE j.user_id=? AND p.job_id=? AND p.id=? AND p.result='pending'
      AND i.ready_at IS NOT NULL AND i.deleted_at IS NULL AND i.purged_at IS NULL
      AND (? IS NULL OR (i.id=? AND EXISTS (SELECT 1 FROM audit_logs a
        WHERE a.target_id=p.publication_id AND a.action='publish_prepared' AND json_extract(a.changes_json,'$.deviceId')=?)))`)
    .get(user.id,jobId,itemId,recheckId??null,recheckId??null,deviceId) as IntroObject|undefined;
  if(object&&introDeviceSupports(db,user.id,deviceId)&&!await verifyIntroObject(db,storage,object,at))return object.id;
}

type IntroPublication={id:string;video_id:string;account_id:string;intro_id:string|null};
export const introUnavailable=(intro:ReturnType<typeof findIntro>)=>!intro||intro.deleted_at!==null||intro.purged_at!==null;

function checkIntroAvailability(db:LedgerDatabase,user:UserRow,row:IntroPublication,at:number,missingObject?:string){
  if(!row.intro_id||row.intro_id!==missingObject&&!introUnavailable(findIntro(db,row.intro_id,user.demo)))return null;
  const message=INTRO_ERRORS.intro_missing;
  failPublishIntro(db,row.id,message,at,'intro_missing');
  return {code:'INTRO_MISSING',message};
}

export function publishIntroMismatch(db:LedgerDatabase,demo:number,row:IntroPublication,resolveTalent?:ReturnType<typeof introTalentResolver>){
  const intro=row.intro_id?findIntro(db,row.intro_id,demo):undefined;
  if(intro?.kind!=='talent')return null;
  const resolver=resolveTalent??introTalentResolver(db,demo);
  return introTalentError(intro,resolver.forVideo(row.video_id,row.account_id));
}

export function failPublishIntro(db:LedgerDatabase,itemId:string,message:string,at:number,code:'intro_talent_mismatch'|'intro_missing'='intro_talent_mismatch'){
  db.prepare("UPDATE publish_items SET result='failed',not_started=1,intro_error_code=?,message=?,updated_at=? WHERE id=? AND result='pending'")
    .run(code,message,at,itemId);
}

// A permanent fence, written synchronously before the local send permit. No lease expires.
// Use the existing audit table so this release needs no database migration.
export function preparePublish(db:LedgerDatabase,user:UserRow,jobId:string,itemId:string,deviceId:string,at:number,attemptId?:string,missingObject?:string,sessionId?:string){
  const failure=db.transaction(()=>{
    const row=db.prepare('SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.job_id=? AND p.id=?').get(user.id,jobId,itemId) as any;
    if(!row||row.result!=='pending')throw new ApiError(409,'PUBLISH_NOT_PENDING','这条已经结束，不能再发');
    if(row.qihao_slot_id&&(!attemptId||!hasQihaoPublishSession(db,jobId,sessionId)))throw new ApiError(409,'QIHAO_HOST_OLD','请用支持起号排片的好麦发布这条片子');
    if(row.qihao_auto===1){
      const day=qihaoBeijingDay(at);
      const enabled=db.prepare(`SELECT 1 FROM qihao_slots s JOIN qihao_accounts q ON q.account_id=s.account_id
        JOIN accounts a ON a.id=s.account_id AND a.retired_at IS NULL
        WHERE s.id=? AND s.day=? AND s.status='planned' AND q.enabled=1 AND q.auto_publish=1
          AND q.group_id=s.group_id AND q.talent_id=s.talent_id AND a.group_id=s.group_id AND a.talent_id=s.talent_id AND a.user_id=?`)
        .get(row.qihao_slot_id,day,user.id);
      if(!enabled||!qihaoAutoAllowed(db,row.account_id,day))
        throw new ApiError(409,'QIHAO_AUTO_OFF','这条起号片本轮不自动发');
    }
    if(row.intro_id&&!introDeviceSupports(db,user.id,deviceId))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    if(attemptId)claimAttempt(db,user,jobId,{attemptId,deviceId},at);
    else if(jobAttempt(db,jobId))throw new ApiError(409,'PUBLISHER_RUNNING','正在处理一单，请等这单结束');
    const prepared=db.prepare("SELECT changes_json FROM audit_logs WHERE action='publish_prepared' AND target_id=? LIMIT 1").get(row.publication_id) as {changes_json:string}|undefined;
    if(prepared){
      const saved=JSON.parse(prepared.changes_json);
      if(attemptId&&saved.attemptId===attemptId&&saved.deviceId===deviceId&&saved.jobId===jobId&&saved.itemId===itemId)
        return checkIntroAvailability(db,user,row,at,missingObject);
      throw new ApiError(409,'PUBLISH_PREPARED','这条已经开始过，请先到视频号看一下有没有发出');
    }
    const unavailable=checkIntroAvailability(db,user,row,at,missingObject);
    if(unavailable)return unavailable;
    const mismatch=publishIntroMismatch(db,user.demo,row);
    if(mismatch){failPublishIntro(db,row.id,mismatch,at);return {code:'INTRO_TALENT_MISMATCH',message:mismatch};}
    const schedule=attemptId&&publishScheduleProblem(row.scheduled_at,at);
    if(schedule){
      failPublishPreflight(db,row.id,schedule.message,at);
      return schedule;
    }
    audit(db,user,'publish_prepared',row.publication_id,{jobId,itemId,deviceId,...(attemptId?{attemptId}:{})},at);
    return null;
  }).immediate();
  if(failure)throw new ApiError(409,failure.code,failure.message);
  return {ok:true};
}

export function recheckPublishIntro(db:LedgerDatabase,user:UserRow,jobId:string,itemId:string,introId:string,deviceId:string,at:number,missingObject?:string){
  const failure=db.transaction(()=>{
    const row=db.prepare(`SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
      JOIN audit_logs a ON a.target_id=p.publication_id AND a.action='publish_prepared'
      WHERE j.user_id=? AND p.job_id=? AND p.id=? AND json_extract(a.changes_json,'$.deviceId')=?`)
      .get(user.id,jobId,itemId,deviceId) as (IntroPublication&{result:string;intro_error_code:string|null;not_started:number;message:string})|undefined;
    if(!row||row.intro_id!==introId)throw new ApiError(409,'PUBLISH_NOT_PENDING','这条发布信息已变化，请重新核对');
    // Preserve the result when retrying a request whose deletion reply was lost.
    if(row.result!=='pending'){
      if(row.result==='failed'&&row.not_started===1&&row.intro_error_code==='intro_missing')
        return {code:'INTRO_MISSING',message:row.message};
      throw new ApiError(409,'PUBLISH_NOT_PENDING','这条已经结束，不能再发');
    }
    return checkIntroAvailability(db,user,row,at,missingObject);
  }).immediate();
  if(failure)throw new ApiError(409,failure.code,failure.message);
  return {ok:true};
}

export function failPublishPreflight(db:LedgerDatabase,itemId:string,message:string,at:number){
  db.prepare("UPDATE publish_items SET result='failed',not_started=1,message=?,updated_at=? WHERE id=? AND result='pending'")
    .run(message,at,itemId);
}

export function recoverPublishAttempt(db:LedgerDatabase,user:UserRow,jobId:string,attempt:PublishAttempt,ids:string[],message:string,at:number){
  return db.transaction(()=>{
    // Also fences an original begin/prepare request that is still on its way.
    claimAttempt(db,user,jobId,attempt,at);
    const evidence=recoveryEvidence(db,user);
    const item=db.prepare(`SELECT p.*,j.created_at job_created_at FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
      WHERE p.job_id=? AND p.publication_id=?`);
    const prior=db.prepare(`SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_unstarted_recovered'
      AND json_extract(changes_json,'$.attemptId')=? LIMIT 1`);
    const failed:{publicationId:string;videoId:string;message:string}[]=[];
    for(const id of new Set(ids)){
      const row=item.get(jobId,id) as (RecoveryRow&{message:string;not_started:number})|undefined;
      if(!row)continue;
      if(row.result==='failed'&&row.not_started===1&&prior.get(id,attempt.attemptId)){
        failed.push({publicationId:id,videoId:row.video_id,message:row.message});
        continue;
      }
      if(row.result!=='pending'||evidence.started(row,false))continue;
      failPublishPreflight(db,row.id,message,at);
      audit(db,user,'publish_unstarted_recovered',id,{jobId,attemptId:attempt.attemptId,message,reason:'own_attempt_without_local_permit'},at);
      failed.push({publicationId:id,videoId:row.video_id,message});
    }
    return {failed,uncertain:[]};
  }).immediate();
}

export function failUnstarted(db:LedgerDatabase,user:UserRow,ids:string[],message:string,at:number,notStarted=false){
  // The legacy host fetches the job before checking its local busy flag. Its
  // second call has no send results and cannot speak for the first one.
  if(!notStarted&&message==='正在处理一单，请等这单结束')return {failed:[],uncertain:[]};
  return db.transaction(()=>{
    const failed:any[]=[],uncertain:any[]=[];
    const evidence=recoveryEvidence(db,user);
    for(const id of ids){
      const row=db.prepare("SELECT p.*,j.created_at job_created_at FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.publication_id=? AND p.result='pending'").get(user.id,id) as any;
      if(!row||jobAttempt(db,row.job_id))continue;
      if(evidence.started(row)||(!notStarted&&evidence.legacyActive(row))){
        const reason='正在去作品列表核对；未确认前不会重复发布';
        db.prepare("UPDATE publish_items SET result='uncertain',message=?,not_started=0,updated_at=? WHERE publication_id=? AND result='pending'").run(reason,at,id);
        audit(db,user,'publish_recovery_needs_review',id,{jobId:row.job_id},at);
        uncertain.push({publicationId:id,videoId:row.video_id,message:reason});continue;
      }
      const recoveredMessage=notStarted||publishNeedsReimport(message)?message:UNSTARTED_MESSAGE;
      db.prepare("UPDATE publish_items SET result='failed',message=?,not_started=1,updated_at=? WHERE publication_id=? AND result='pending'").run(recoveredMessage,at,id);
      audit(db,user,'publish_unstarted_recovered',id,{jobId:row.job_id,message:recoveredMessage,
        reason:notStarted?'host_confirmed_unstarted':'server_never_prepared'},at);
      failed.push({publicationId:id,videoId:row.video_id,message:recoveredMessage});
    }
    return {failed,uncertain};
  })();
}
