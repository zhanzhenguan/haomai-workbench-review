import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { LedgerDatabase } from '../../db.js';
import { ApiError } from '../../auth/auth.js';
import { assertAdViewer } from './ads-ad-data.js';
import { analyze, decide, expire, listParams, putParams, upload } from './ads-ad-plan-analysis.js';
import { enqueue, finish, lease, listRequests, type Reader } from './ads-ad-plan-queue.js';
import { HOUR } from './ads-ad-plan-rules.js';
import { batchInput, change, groupScope, id, label, paramInput, readSettings, recordId, requestInput,
  requiredGroup, scopeInput, settingsInput, settingsKey } from './ads-ad-plan-input.js';

type Guard = (req: FastifyRequest) => Promise<void>;
const paging = {page:z.coerce.number().int().min(1).max(1e6).default(1),pageSize:z.coerce.number().int().min(1).max(100).default(50)};
const logQuery = z.strictObject({...scopeInput.shape,...paging,from:z.iso.date().optional(),to:z.iso.date().optional()})
  .refine(q => !q.from || !q.to || q.from <= q.to,'开始日期不能晚于结束日期');
const suggestionQuery = z.strictObject({...scopeInput.shape,...paging,state:z.enum(['pending','confirmed','rejected','expired','executed']).optional()});
const finishInput = z.discriminatedUnion('ok',[
  z.strictObject({attempt:z.number().int().min(1).max(2),ok:z.literal(true)}),
  z.strictObject({attempt:z.number().int().min(1).max(2),ok:z.literal(false),reason:label(256)})
]);

export function registerAdPlans(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:Guard,admin:Guard,
  adReader:Guard,reader:(req:FastifyRequest)=>Reader) {
  // Sleep until the oldest pending decision expires. Restore that deadline on restart.
  let timer: NodeJS.Timeout|undefined;
  function scheduleExpiry() {
    clearTimeout(timer);
    const first = db.prepare("SELECT MIN(created_at) FROM ad_suggestions WHERE state='pending'").pluck().get() as number|null;
    if (first === null) return;
    timer = setTimeout(expireDue, Math.max(1, first + 12*HOUR - now())).unref();
  }
  function expireDue() {
    try {
      const at = now();
      db.transaction(() => { expire(db,0,at); expire(db,1,at); }).immediate();
      scheduleExpiry();
    } catch (err) {
      app.log.error({err},'投放建议过期处理失败，将重试');
      timer = setTimeout(expireDue,60_000).unref();
    }
  }
  app.addHook('onReady',async () => { scheduleExpiry(); });
  app.addHook('onClose',async () => { clearTimeout(timer); });
  const viewer:Guard = async req => {
    await auth(req);
    assertAdViewer(req.auth!.user);
  };
  const machine = (req:FastifyRequest) => {
    const r = reader(req);
    if (r.demo !== 0 && r.demo !== 1) throw new ApiError(403,'FORBIDDEN','读数员未分配环境');
    return r;
  };
  app.post('/api/ad/reader/plan-packages',{preHandler:adReader,bodyLimit:4*1024*1024},async req =>
    upload(db,machine(req),batchInput.parse(req.body),now()));
  app.post('/api/ad/read-requests',{preHandler:viewer},async req => {
    const actor = req.auth!.user, input = requestInput.parse(req.body ?? {});
    return enqueue(db,actor,requiredGroup(db,actor,input.groupId),now(),input);
  });
  app.get('/api/ad/read-requests',{preHandler:viewer},async req => {
    const actor = req.auth!.user, {groupId} = scopeInput.parse(req.query);
    return {items:listRequests(db,actor.demo,groupScope(db,actor,groupId),now())};
  });
  app.post('/api/ad/reader/read-requests/lease',{preHandler:adReader},async req => {
    z.strictObject({}).parse(req.body ?? {});
    return {request:lease(db,machine(req),now())};
  });
  app.post('/api/ad/reader/read-requests/:id/finish',{preHandler:adReader},async req =>
    finish(db,machine(req),recordId.parse(req.params).id,now(),finishInput.parse(req.body)));

  app.get('/api/ad/params',{preHandler:viewer},async req => {
    const actor = req.auth!.user, {groupId} = scopeInput.parse(req.query);
    return {items:listParams(db,actor.demo,groupScope(db,actor,groupId))};
  });
  app.put('/api/ad/params/:id',{preHandler:admin},async req => {
    const actor = req.auth!.user;
    return putParams(db,actor,z.strictObject({id}).parse(req.params).id,paramInput.parse(req.body),now());
  });
  app.get('/api/ad/plan-settings',{preHandler:viewer},async req => readSettings(db,req.auth!.user.demo));
  app.put('/api/ad/plan-settings',{preHandler:admin},async req => {
    const actor = req.auth!.user, settings = settingsInput.parse(req.body), at = now();
    return db.transaction(() => {
      const before = readSettings(db,actor.demo);
      db.prepare(`INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key)
        DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`).run(settingsKey(actor.demo),JSON.stringify(settings),at);
      change(db,actor.demo,null,at,actor.id,'settings',before,settings);
      return settings;
    }).immediate();
  });

  app.post('/api/ad/analyze',{preHandler:viewer},async req => {
    const actor = req.auth!.user, {groupId} = scopeInput.parse(req.body ?? {});
    const result = analyze(db,actor,requiredGroup(db,actor,groupId),now());
    if (result.suggestions.length) scheduleExpiry();
    return result;
  });
  app.get('/api/ad/suggestions',{preHandler:viewer},async req => {
    const actor = req.auth!.user, q = suggestionQuery.parse(req.query), group = groupScope(db,actor,q.groupId);
    return db.transaction(() => {
      expire(db,actor.demo,now());
      const filter = 'demo=?'+(group?' AND group_id=?':'')+(q.state?' AND state=?':'');
      const args = [actor.demo,...(group?[group]:[]),...(q.state?[q.state]:[])];
      return {page:q.page,pageSize:q.pageSize,total:db.prepare('SELECT COUNT(*) FROM ad_suggestions WHERE '+filter).pluck().get(...args),
        items:db.prepare('SELECT * FROM ad_suggestions WHERE '+filter+' ORDER BY id DESC LIMIT ? OFFSET ?')
          .all(...args,q.pageSize,(q.page-1)*q.pageSize)};
    }).immediate();
  });
  for (const action of ['confirm','reject'] as const) {
    app.post('/api/ad/suggestions/:id/'+action,{preHandler:viewer},async req => {
      const actor = req.auth!.user;
      return decide(db,actor,groupScope(db,actor),recordId.parse(req.params).id,action,now());
    });
  }
  app.get('/api/ad/change-log',{preHandler:viewer},async req => {
    const actor = req.auth!.user, q = logQuery.parse(req.query), group = groupScope(db,actor,q.groupId);
    return db.transaction(() => {
      expire(db,actor.demo,now());
      let filter = 'demo=?';
      const args:(string|number)[] = [actor.demo];
      if (group) {filter += ' AND (group_id=? OR (action=\'params\' AND ? IN (SELECT value FROM json_each(param_groups))))';args.push(group,group);}
      if (q.from) {filter += ' AND at>=?';args.push(Date.parse(q.from+'T00:00:00+08:00'));}
      if (q.to) {filter += ' AND at<?';args.push(Date.parse(q.to+'T00:00:00+08:00')+86_400_000);}
      const rows = db.prepare('SELECT id,group_id,suggestion_id,actor,action,at,before_json,after_json FROM ad_change_log WHERE '+filter+
        ' ORDER BY at DESC,id DESC LIMIT ? OFFSET ?').all(...args,q.pageSize,(q.page-1)*q.pageSize) as {before_json:string|null;after_json:string|null}[];
      return {page:q.page,pageSize:q.pageSize,total:db.prepare('SELECT COUNT(*) FROM ad_change_log WHERE '+filter).pluck().get(...args),
        items:rows.map(({before_json,after_json,...row}) => ({...row,before:before_json && JSON.parse(before_json),after:after_json && JSON.parse(after_json)}))};
    }).immediate();
  });
}
