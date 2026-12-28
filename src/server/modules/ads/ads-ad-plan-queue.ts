import type { LedgerDatabase } from '../../db.js';
import { ApiError, type UserRow } from '../../auth/auth.js';
import { readSettings, resolveTarget } from './ads-ad-plan-input.js';

export type Reader = {id:string; demo:number};
type Request = { id:number; demo:number; group_id:string; account_id:string|null; talent_id:string|null;
  requested_by:string; requested_at:number; state:'queued'|'reading'|'done'|'failed'; queue_order:number;
  reader_id:string|null; attempt:number; started_at:number|null; ended_at:number|null; failure:string|null };

const leaseLifetime = 15 * 60_000;
const nextOrder = (db:LedgerDatabase,demo:number) => db.prepare(
  "SELECT COALESCE(MAX(queue_order),0)+1 FROM ad_read_requests WHERE demo=? AND state='queued'").pluck().get(demo) as number;
const byId = (db:LedgerDatabase,id:number) => db.prepare('SELECT * FROM ad_read_requests WHERE id=?').get(id) as Request;

function reap(db:LedgerDatabase,demo:number,now:number) {
  const expired = db.prepare(`SELECT id,started_at,attempt FROM ad_read_requests WHERE demo=? AND state='reading'
    AND started_at<=? ORDER BY started_at,id`).all(demo,now-leaseLifetime) as Request[];
  for (const r of expired) {
    db.prepare(`UPDATE ad_read_requests SET state=?,queue_order=?,ended_at=?,failure='读数超时' WHERE id=?`)
      .run(r.attempt === 1 ? 'queued' : 'failed',nextOrder(db,demo),r.started_at!+leaseLifetime,r.id);
  }
}

function position(db:LedgerDatabase,r:Request) {
  const ahead = r.state === 'queued' ? db.prepare(`SELECT COUNT(*) FROM ad_read_requests WHERE demo=? AND
    (state='reading' OR (state='queued' AND queue_order<?))`).pluck().get(r.demo,r.queue_order) as number : 0;
  return { ...r, ahead, position: r.state === 'queued' ? ahead+1 : r.state === 'reading' ? 1 : null };
}

export function enqueue(db:LedgerDatabase,actor:UserRow,group:string,now:number,target:{accountId?:string;talentId?:string}) {
  return db.transaction(() => {
    reap(db,actor.demo,now);
    const {accountId,talentId} = resolveTarget(db,actor.demo,group,target);
    const active = db.prepare("SELECT * FROM ad_read_requests WHERE demo=? AND group_id=? AND state IN ('queued','reading')")
      .get(actor.demo,group) as Request|undefined;
    if (active) return position(db,active);
    const ins = db.prepare(`INSERT INTO ad_read_requests(demo,group_id,account_id,talent_id,requested_by,requested_at,state,queue_order)
      VALUES(?,?,?,?,?,?,'queued',?)`).run(actor.demo,group,accountId,talentId,actor.id,now,nextOrder(db,actor.demo));
    return position(db,byId(db,Number(ins.lastInsertRowid)));
  }).immediate();
}

export function listRequests(db:LedgerDatabase,demo:number,group:string|null,now:number) {
  return db.transaction(() => {
    reap(db,demo,now);
    const args = group ? [demo,group] : [demo];
    const rows = db.prepare('SELECT * FROM ad_read_requests WHERE demo=?' + (group ? ' AND group_id=?' : '') +
      " ORDER BY (state IN ('queued','reading')) DESC,id DESC LIMIT 100").all(...args) as Request[];
    return rows.map(r => position(db,r));
  }).immediate();
}

export function lease(db:LedgerDatabase,reader:Reader,now:number) {
  return db.transaction(() => {
    const {demo} = reader;
    reap(db,demo,now);
    const settings = readSettings(db,demo);
    const reading = db.prepare("SELECT COUNT(*) FROM ad_read_requests WHERE demo=? AND state='reading'").pluck().get(demo) as number;
    const last = db.prepare('SELECT MAX(ended_at) FROM ad_read_requests WHERE demo=?').pluck().get(demo) as number|null;
    if (reading >= settings.maxConcurrent || (last !== null && now-last < settings.intervalSeconds*1000)) return null;
    const id = db.prepare("SELECT id FROM ad_read_requests WHERE demo=? AND state='queued' ORDER BY queue_order,id LIMIT 1")
      .pluck().get(demo) as number|undefined;
    if (!id) return null;
    db.prepare("UPDATE ad_read_requests SET state='reading',reader_id=?,started_at=?,attempt=attempt+1 WHERE id=?")
      .run(reader.id,now,id);
    return position(db,byId(db,id));
  }).immediate();
}

export function finish(db:LedgerDatabase,reader:Reader,id:number,now:number,result:{attempt:number;ok:boolean;reason?:string}) {
  const row = db.transaction(() => {
    reap(db,reader.demo,now);
    const r = db.prepare('SELECT * FROM ad_read_requests WHERE id=? AND demo=? AND reader_id=? AND attempt=?')
      .get(id,reader.demo,reader.id,result.attempt) as Request|undefined;
    if (!r) return null;
    const state = result.ok ? 'done' : 'failed', failure = result.ok ? null : result.reason!;
    if (r.state === 'reading') {
      db.prepare('UPDATE ad_read_requests SET state=?,ended_at=?,failure=? WHERE id=?').run(state,now,failure,id);
      return byId(db,id);
    }
    return r.state === state && r.failure === failure ? r : null;
  }).immediate();
  if (!row) throw new ApiError(409,'STALE_LEASE','这次领活已失效');
  return position(db,row);
}
