import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {QUEUE_MAX_AGE} from '../review/review-backlog.js';
import {DAY} from '../../auth/auth.js';
import {dayStart} from '../dashboard/dashboard-service.js';
import {recoverNeverPrepared} from '../publish/publish-service.js';
import {workspaceDependencies,workspaceIntroKeys,workspaceQihaoSlotRef,workspaceRevisionReader} from './workspace-revisions.js';

// Predicate boundaries, not a refresh interval. At an inclusive endpoint we
// conservatively recompute at equality too (possibly yielding the same ETag).
// Keeping next=at at equality also handles fractional clocks: no one-ms gap.
export function nextWorkspaceBoundary(db:LedgerDatabase,at:number):number {
  let next=dayStart(at)+DAY;
  const consider=(value:number|null|undefined)=>{if(value!=null&&value>at)next=Math.min(next,value);};
  const min=(sql:string,...args:unknown[])=>consider((db.prepare(sql).get(...args) as {t:number|null}).t);
  const strictMin=(sql:string,...args:unknown[])=>{
    const value=(db.prepare(sql).get(...args) as {t:number|null}).t;
    if(value!=null&&value>=at)next=Math.min(next,value);
  };
  min(`SELECT MIN(t) t FROM (
    SELECT MIN(captured_at) t FROM account_stats WHERE captured_at>?
    UNION ALL SELECT MIN(published_at) FROM account_stats WHERE published_at>?
  )`,at,at);
  strictMin('SELECT MIN(published_at)+? t FROM account_stats WHERE published_at>=?',7*DAY,at-7*DAY);
  strictMin('SELECT MIN(published_at)+? t FROM account_stats WHERE published_at>=?',30*DAY,at-30*DAY);
  min('SELECT MIN(captured_at) t FROM account_reads WHERE captured_at>?',at);
  min('SELECT MIN(published_at) t FROM publications WHERE published_at>?',at);
  min('SELECT MIN(scheduled_at) t FROM publish_items WHERE scheduled_at>?',at);
  strictMin('SELECT MIN(updated_at)+1800000 t FROM publish_items WHERE updated_at>=?',at-1800000);
  strictMin("SELECT MIN(received_at)+1800000 t FROM video_events WHERE received_at>=? AND type IN ('queued','publishing','scan_required','publication_result')",at-1800000);
  // reviewSentAt is either the job creation or an event's occurred_at. Taking
  // both sets is conservative and avoids duplicating its choice of first event.
  for(const offset of [3600000,7*DAY]) {
    strictMin('SELECT MIN(created_at)+? t FROM publish_jobs WHERE created_at>=?',offset,at-offset);
    strictMin("SELECT MIN(occurred_at)+? t FROM video_events WHERE type='publishing' AND occurred_at>=?",offset,at-offset);
  }
  strictMin('SELECT MIN(created_at)+600000 t FROM publish_jobs WHERE created_at>=?',at-600000);
  min('SELECT MIN(created_at)+? t FROM benchmark_assignments WHERE created_at>?',14*DAY,at-14*DAY);
  strictMin('SELECT MIN(created_at)+? t FROM conversations WHERE benchmark_id IS NOT NULL AND created_at>=?',30*DAY,at-30*DAY);
  strictMin('SELECT MIN(updated_at)+? t FROM videos WHERE updated_at>=?',30*DAY,at-30*DAY);
  strictMin('SELECT MIN(submitted_at)+? t FROM videos WHERE submitted_at>=?',90*DAY,at-90*DAY);
  for (const column of ['observed_at','received_at']) {
    min('SELECT MIN('+column+') t FROM editing_queue_snapshots WHERE '+column+'>?',at);
    strictMin('SELECT MIN('+column+')+? t FROM editing_queue_snapshots WHERE '+column+'>=?',QUEUE_MAX_AGE,at-QUEUE_MAX_AGE);
  }
  return next;
}

function nextBackgroundBoundary(db:LedgerDatabase,at:number):number {
  const row=db.prepare(`SELECT MIN(until) AS next FROM (
    SELECT json_extract(value_json,'$.until') AS until FROM settings
    WHERE key IN ('benchmark-background-lease-v1','benchmark-background-failed-v1')
  ) WHERE typeof(until) IN ('integer','real') AND until>?`).get(at) as {next:number|null};
  return row.next??Infinity;
}

type Version=ReturnType<typeof workspaceDependencies>&{fingerprint:string;profile:string;at:number;next:number};
type Entry=Version&{tag:string;fields?:string};
// The serialized UTF-16 fields use at most 32 MiB across authenticated viewers.
const maxFieldChars=16*1024*1024;
export function workspacePoll(app:FastifyInstance,db:LedgerDatabase,config:Config) {
  const entries=new Map<string,Entry>();
  let retainedChars=0;
  const forget=(key:string)=>{
    retainedChars-=entries.get(key)?.fields?.length??0;
    entries.delete(key);
  };
  const pending=new WeakMap<FastifyRequest,{key:string;version:Version;finish:()=>void}>();
  const building=new Map<string,Promise<void>>();
  let boundary:{revision:number;at:number;next:number}|undefined;
  const revision=()=> (db.prepare('SELECT revision FROM workspace_input_revision WHERE id=1').get() as {revision:number}).revision;
  const readRevisions=workspaceRevisionReader(db);
  // Only today's planned slots referenced by this member's ready cards affect visibility.
  // The existing member/slot index also covers writes from another connection.
  const readQihaoSlots=db.prepare(`SELECT q.id FROM source_files s INDEXED BY qihao_registered_slot
    CROSS JOIN videos v ON v.id=s.video_id AND v.user_id=s.user_id AND v.status='ready'
    CROSS JOIN qihao_slots q ON q.id=${workspaceQihaoSlotRef}
    WHERE s.user_id=? AND ${workspaceQihaoSlotRef} IS NOT NULL AND q.day=? AND q.status='planned' ORDER BY q.id`).pluck();
  // Recut links and delivery receipts can change independently of the video row.
  const recuts=db.prepare(`SELECT r.old_video_id,r.new_video_id FROM editing_recuts r
    JOIN videos v ON v.id=r.old_video_id WHERE v.user_id=? AND r.replaced_at IS NULL ORDER BY r.old_video_id`).raw();
  const completions=db.prepare(`SELECT c.video_id,c.task_id,c.batch_id,c.user_id,c.making_since,c.kind,c.requested_at
    FROM editing_queue_completions c JOIN videos v ON v.id=c.video_id
    WHERE v.user_id=? AND v.status='making' ORDER BY c.video_id`).raw();
  const fingerprintFor=(dependencies:ReturnType<typeof workspaceDependencies>,userId:string,at:number)=>
    JSON.stringify([readRevisions(dependencies.keys,dependencies.companyAssignments),readQihaoSlots.all(userId,dayStart(at)),
      recuts.all(userId),completions.all(userId)]);
  const profileOf=(req:FastifyRequest,intros:boolean)=>{
    const u=req.auth!.user;
    return JSON.stringify([u.id,u.name,u.role,u.group_id,u.demo,u.phone,u.team_lead,u.team_lead_id,
      req.auth!.session.kind,config.enableVideoDownload,config.enableVideoReport,
      config.modelProvider,config.digitalHumanUsers,intros]);
  };
  app.addHook('onSend',async(req,reply,payload)=>{
    const context=pending.get(req);
    if(!context)return payload;
    // No await below: waiters resume only after the tagged payload is available.
    context.finish();
    if(reply.statusCode!==200||typeof payload!=='string')return payload;
    // Run after ALL preSerialization hooks, including benchmark reconciliation.
    // Keep the legacy weak SHA1 ETag over the final object minus top-level now.
    // The response starts with its numeric clock. Hash the already serialized
    // fields directly and keep the old calculation for any other serializer.
    const hash=createHash('sha1');
    const comma=payload.indexOf(',');
    const fields=payload.startsWith('{"now":')&&comma>7?payload.slice(comma):undefined;
    if(fields)hash.update('{').update(fields.slice(1));
    else {
      const {now:_clock,...stable}=JSON.parse(payload);
      hash.update(JSON.stringify(stable));
    }
    const tag='W/"'+hash.digest('base64url')+'"';
    forget(context.key);
    const kept=fields&&fields.length<=maxFieldChars?fields:undefined;
    entries.set(context.key,{...context.version,tag,fields:kept});
    retainedChars+=kept?.length??0;
    while(entries.size>512||retainedChars>maxFieldChars)forget(entries.keys().next().value!);
    reply.header('etag',tag).header('cache-control','private, no-cache');
    if(req.headers['if-none-match']===tag){reply.code(304);return '';}
    return payload;
  });
  return (req:FastifyRequest,reply:FastifyReply,at:number,intros=false)=>{
    const {user,session}=req.auth!,key=JSON.stringify([user.id,session.kind,intros]);
    const active=building.get(key);
    if(active)return active;
    // This maintenance is allowed to mutate publish state even on a fast poll.
    // Session/client activity matters to recovery, so run it BEFORE the fence.
    recoverNeverPrepared(db,user,at);
    const profile=profileOf(req,intros);
    const old=entries.get(key);
    if(old&&old.profile===profile&&at>=old.at&&at<old.next){
      const matched=req.headers['if-none-match']===old.tag;
      (app as typeof app & {reconcileWorkspaceBenchmarks?:(at:number)=>void}).reconcileWorkspaceBenchmarks?.(at);
      if((matched||old.fields)&&old.fingerprint===fingerprintFor(old,user.id,at)){
        entries.delete(key);
        entries.set(key,old);
        reply.header('etag',old.tag).header('cache-control','private, no-cache');
        if(matched)reply.code(304).send();
        else reply.type('application/json; charset=utf-8').send('{"now":'+at+old.fields);
        return true;
      }
    }
    const rev=revision();
    if(!boundary||boundary.revision!==rev||at<boundary.at||at>=boundary.next)
      boundary={revision:rev,at,next:nextWorkspaceBoundary(db,at)};
    // Workspace filter portraits use the library's hourly image signatures.
    const imageBoundary=config.videoStorage?(Math.floor(at/3600000)+1)*3600000:Infinity;
    const background=user.role==='member'&&session.kind==='token';
    const backgroundBoundary=background?nextBackgroundBoundary(db,at):Infinity;
    const dependencies=workspaceDependencies(db,user,background,at);
    if(intros)dependencies.keys=JSON.stringify([...JSON.parse(dependencies.keys),...workspaceIntroKeys(user)]);
    const fingerprint=fingerprintFor(dependencies,user.id,at);
    const version={profile,...dependencies,fingerprint,at,next:Math.min(boundary.next,imageBoundary,backgroundBoundary)};
    building.set(key,new Promise<void>(resolve=>{
      const finish=()=>{
        if(!pending.delete(req))return;
        building.delete(key);
        reply.raw.off('close',finish);
        resolve();
      };
      pending.set(req,{key,version,finish});
      reply.raw.once('close',finish);
    }));
    return false;
  };
}
