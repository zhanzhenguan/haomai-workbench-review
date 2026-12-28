import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { ApiError, type UserRow } from '../../auth/auth.js';
import type { LedgerDatabase } from '../../db.js';
import { beijingDay } from '../../utils/video-data-time.js';
import { batchInput, change, checkGroup, paramInput, readSettings, resolveTarget } from './ads-ad-plan-input.js';
import { enqueue, type Reader } from './ads-ad-plan-queue.js';
import { HOUR, parsePlanPackageName, planKey, suggestAdjustments, type PlanRead, type ProductParams, type RuleHistory } from './ads-ad-plan-rules.js';

type Param = z.infer<typeof paramInput>;
type Package = PlanRead & {account_id:string|null; talent_id:string|null; name:string};
type Suggestion = {id:number; demo:number; group_id:string; created_at:number; state:string};
const suggestion = (db:LedgerDatabase,id:number) => db.prepare('SELECT * FROM ad_suggestions WHERE id=?').get(id) as Suggestion;

export function upload(db:LedgerDatabase,reader:Reader,input:z.infer<typeof batchInput>,now:number) {
  if (input.readAt > now+300_000) throw new ApiError(400,'FUTURE_TIME','读数时间不能晚于服务器五分钟');
  // Batch identity is immutable. Raw JSON member order is irrelevant to a retry.
  const hash = createHash('sha256').update(JSON.stringify(input,(_k,v) => {
    if (v && typeof v === 'object' && !Array.isArray(v))
      return Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]]));
    return v;
  })).digest('hex');
  return db.transaction(() => {
    checkGroup(db,reader.demo,input.groupId);
    const old = db.prepare('SELECT id,payload_hash FROM ad_plan_batches WHERE demo=? AND reader_id=? AND batch_key=?')
      .get(reader.demo,reader.id,input.batchId) as {id:number;payload_hash:string}|undefined;
    if (old) {
      if (old.payload_hash !== hash) throw new ApiError(409,'BATCH_CONFLICT','同一批号已经上传了不同的内容');
      return { batch:old.id, accepted:0, duplicates:input.rows.length };
    }
    const batch = Number(db.prepare(`INSERT INTO ad_plan_batches(demo,reader_id,batch_key,payload_hash,group_id,read_at)
      VALUES(?,?,?,?,?,?)`).run(reader.demo,reader.id,input.batchId,hash,input.groupId,input.readAt).lastInsertRowid);
    const insert = db.prepare(`INSERT INTO ad_plan_packages(demo,batch_id,group_id,read_at,reader_id,account_id,talent_id,
      account_kind,product,name,prefix,bid,roi,hours,clock,budget,suffix,parse_error,mode,created_at,cost_fen,idle_cost_fen,amount_fen,orders,status,raw)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of input.rows) {
      const target = resolveTarget(db,reader.demo,input.groupId,r);
      if (r.createdAt != null && r.createdAt > input.readAt) throw new ApiError(400,'BAD_TIME','建包时间晚于读数');
      const parsed = parsePlanPackageName(r.name), p = parsed.ok ? parsed : null;
      insert.run(reader.demo,batch,input.groupId,input.readAt,reader.id,target.accountId,target.talentId,r.accountKind,r.product,r.name,
        p?.prefix??null,p?.bid??null,p?.roi??null,p?.hours??null,p?.clock??null,p?.budget??null,p?.suffix??null,
        parsed.ok ? null : parsed.reason,r.mode??null,r.createdAt??null,r.costFen,r.idleCostFen??null,
        r.amountFen??null,r.orders??null,r.status??null,JSON.stringify(r.raw));
    }
    return { batch, accepted:input.rows.length, duplicates:0 };
  }).immediate();
}

export function listParams(db:LedgerDatabase,demo:number,group:string|null) {
  const filter = group ? ` AND EXISTS(SELECT 1 FROM ad_plan_packages r WHERE r.demo=p.demo AND r.group_id=?
    AND (r.product=p.product OR r.prefix=p.prefix))` : '';
  return db.prepare('SELECT * FROM ad_product_params p WHERE p.demo=?'+filter+' ORDER BY p.id')
    .all(demo,...(group?[group]:[]));
}

export function putParams(db:LedgerDatabase,actor:UserRow,id:string,p:Param,now:number) {
  return db.transaction(() => {
    const lookup = db.prepare('SELECT * FROM ad_product_params WHERE demo=? AND id=?');
    const before = lookup.get(actor.demo,id) as Param|undefined;
    if (db.prepare('SELECT 1 FROM ad_product_params WHERE demo=? AND id<>? AND (product=? OR prefix=?)')
      .get(actor.demo,id,p.product,p.prefix)) throw new ApiError(409,'PARAM_CONFLICT','商品或前缀已有参数');
    db.prepare(`INSERT INTO ad_product_params(demo,id,product,prefix,commission,refund,refund_source,min_profit,max_profit,
      step,daily_limit,bid_cap,updated_by,updated_at) VALUES(@demo,@id,@product,@prefix,@commission,@refund,@refund_source,
      @min_profit,@max_profit,@step,@daily_limit,@bid_cap,@updated_by,@updated_at)
      ON CONFLICT(demo,id) DO UPDATE SET product=excluded.product,prefix=excluded.prefix,commission=excluded.commission,
      refund=excluded.refund,refund_source=excluded.refund_source,min_profit=excluded.min_profit,max_profit=excluded.max_profit,
      step=excluded.step,daily_limit=excluded.daily_limit,bid_cap=excluded.bid_cap,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
      .run({...p,id,demo:actor.demo,updated_by:actor.id,updated_at:now});
    const after = lookup.get(actor.demo,id);
    const groups = db.prepare('SELECT DISTINCT group_id FROM ad_plan_packages WHERE demo=? AND (product=? OR prefix=?)')
      .pluck().all(actor.demo,p.product,p.prefix) as string[];
    change(db,actor.demo,null,now,actor.id,'params',before,after,null,groups);
    return after;
  }).immediate();
}

export function expire(db:LedgerDatabase,demo:number,now:number) {
  // Called inside the same transaction as every analysis, decision and history read.
  const rows = db.prepare("SELECT * FROM ad_suggestions WHERE demo=? AND state='pending' AND created_at<=?").all(demo,now-12*HOUR) as Suggestion[];
  for (const row of rows) {
    const at = row.created_at+12*HOUR;
    db.prepare("UPDATE ad_suggestions SET state='expired',decided_by='系统',decided_at=? WHERE id=?").run(at,row.id);
    change(db,demo,row.group_id,at,'系统','expire',row,suggestion(db,row.id),row.id);
  }
}

export function analyze(db:LedgerDatabase,actor:UserRow,group:string,now:number) {
  return db.transaction(() => {
    const demo = actor.demo;
    expire(db,demo,now);
    const batch = db.prepare('SELECT id,read_at FROM ad_plan_batches WHERE demo=? AND group_id=? ORDER BY read_at DESC,id DESC LIMIT 1')
      .get(demo,group) as {id:number;read_at:number}|undefined;
    if (!batch || now-batch.read_at > 3*HOUR) {
      const request = enqueue(db,actor,group,now,{});
      return {state:request.state,request,message:request.state === 'reading' ? '正在读数' : '在排队读数，第'+request.position+'个',suggestions:[]};
    }
    const rows = db.prepare('SELECT * FROM ad_plan_packages WHERE batch_id=? ORDER BY id').all(batch.id) as Package[];
    const params = db.prepare('SELECT * FROM ad_product_params WHERE demo=?').all(demo) as ProductParams[];
    const today = db.prepare('SELECT COUNT(*) FROM ad_suggestions WHERE demo=? AND limit_key=? AND created_at>=? AND created_at<=?').pluck();
    const last = db.prepare("SELECT MAX(decided_at) FROM ad_suggestions WHERE demo=? AND limit_key=? AND state IN ('confirmed','executed')").pluck();
    const existing = db.prepare('SELECT 1 FROM ad_suggestions WHERE batch_id=? AND limit_key=?');
    const history = new Map<string,RuleHistory>();
    for (const key of new Set(rows.map(planKey))) history.set(key,{
      todayCount:today.get(demo,key,beijingDay(now),now) as number,lastConfirmedAt:last.get(demo,key) as number|null,
      alreadyAnalyzed:!!existing.get(batch.id,key)
    });
    const decisions = suggestAdjustments(rows,params,readSettings(db,demo),now,history);
    const byId = new Map(rows.map(r => [r.id,r]));
    const suggestions = decisions.suggestions.map(d => {
      const r = byId.get(d.rowId)!;
      const row = db.prepare(`INSERT INTO ad_suggestions(demo,group_id,batch_id,package_id,prefix,limit_key,product,
        account_id,talent_id,bid,roi,next_bid,next_roi,reason,created_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending')`)
        .run(demo,group,batch.id,r.id,r.prefix,d.key,r.product,r.account_id,r.talent_id,r.bid,r.roi,d.nextBid,d.nextRoi,d.reason,now);
      const after = suggestion(db,Number(row.lastInsertRowid));
      change(db,demo,group,now,'系统','suggest',null,after,after.id);
      return after;
    });
    return { state:'analyzed',batch:batch.id,suggestions,notes:decisions.notes.map(n => ({...n,name:byId.get(n.rowId)!.name})) };
  }).immediate();
}

export function decide(db:LedgerDatabase,actor:UserRow,group:string|null,id:number,action:'confirm'|'reject',now:number) {
  const updated = db.transaction(() => {
    expire(db,actor.demo,now);
    const row = db.prepare('SELECT * FROM ad_suggestions WHERE id=? AND demo=?'+(group?' AND group_id=?':''))
      .get(id,actor.demo,...(group?[group]:[])) as Suggestion|undefined;
    if (!row) throw new ApiError(404,'NOT_FOUND','找不到建议');
    const state = action === 'confirm' ? 'confirmed' : 'rejected';
    if (row.state === state) return row;
    if (row.state !== 'pending') return null;
    db.prepare('UPDATE ad_suggestions SET state=?,decided_by=?,decided_at=? WHERE id=?').run(state,actor.id,now,id);
    const after = suggestion(db,id);
    change(db,actor.demo,row.group_id,now,actor.id,action,row,after,id);
    return after;
  }).immediate();
  if (!updated) throw new ApiError(409,'ALREADY_DECIDED','建议已经处理或过期');
  return updated;
}
