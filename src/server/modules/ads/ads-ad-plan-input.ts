import { z } from 'zod';
import type { LedgerDatabase } from '../../db.js';
import { ApiError, type UserRow } from '../../auth/auth.js';
import { assertAdViewer } from './ads-ad-data.js';
import { resolveAccountId } from '../../auth/account-identity.js';
import { permissionFlags } from '../../auth/permission-flags.js';
import { planDefaults } from './ads-ad-plan-rules.js';

export const label = (max: number) => z.string().trim().min(1).max(max);
export const id = label(128);
const timestamp = z.number().int().min(1).max(8_640_000_000_000_000);
const money = z.number().int().min(0).max(1e13);
const target = { accountId: id.optional(), talentId: id.optional() };
export const requestInput = z.strictObject({ groupId: id.optional(), ...target });
export const scopeInput = z.strictObject({ groupId: id.optional() });
export const recordId = z.strictObject({ id: z.coerce.number().int().positive() });
const raw = z.record(z.string(),z.unknown()).refine(value => {
  try { return Buffer.byteLength(JSON.stringify(value)) <= 4096; } catch { return false; }
}, '原始列超过4KB');
export const batchInput = z.strictObject({
  batchId: id, groupId: id, readAt: timestamp,
  rows: z.array(z.strictObject({
    ...target, product: label(256), name: z.string().min(1).max(512), accountKind: z.enum(['talent','ai']).default('talent'),
    mode: z.enum(['bid','roi']).nullish(), createdAt: timestamp.nullish(), costFen: money, amountFen: money.nullish(),
    // Omission and null both mean unavailable and keep the pre-90 batch hash.
    idleCostFen: money.nullish().transform(value => value ?? undefined),
    orders: z.number().int().min(0).max(1e9).nullish(), status: label(80).nullish(), raw: raw.default({})
  }).refine(r => r.accountId || r.talentId, '缺少账户或达人')
    .refine(r => r.idleCostFen === undefined || r.idleCostFen <= r.costFen,
      { path: ['idleCostFen'], message: '空耗金额不能超过累计消耗' })).max(500)
});
export const paramInput = z.strictObject({
  product: label(256).nullable().default(null), prefix: label(512).nullable().default(null),
  commission: z.number().positive().max(1), refund: z.number().min(0).max(1).default(.15),
  refund_source: z.enum(['手填','团长后台']).default('手填'), min_profit: z.number().min(0).max(1).nullable().default(null),
  max_profit: z.number().min(0).max(1).default(.30), step: z.number().min(.05).max(.10).default(.10),
  daily_limit: z.number().int().min(1).max(100).default(3), bid_cap: z.number().positive().max(1e9).nullable().default(null)
}).refine(p => p.product || p.prefix, '需要商品或前缀')
  .refine(p => p.min_profit === null || p.min_profit <= p.max_profit, '利润点下限超过上限');
export const settingsInput = z.strictObject({
  maxConcurrent: z.number().int().min(1).max(50), intervalSeconds: z.number().int().min(0).max(86400),
  idleHours: z.number().positive().max(720), idleCostFen: money
});
export const settingsKey = (demo: number) => demo ? 'ad_plan_settings_demo' : 'ad_plan_settings';
export function readSettings(db: LedgerDatabase, demo: number) {
  const json = db.prepare('SELECT value_json FROM settings WHERE key=?').pluck().get(settingsKey(demo)) as string|undefined;
  return json ? settingsInput.parse(JSON.parse(json)) : planDefaults;
}

export function checkGroup(db: LedgerDatabase, demo: number, groupId: string) {
  // Before migration 70, demo users may belong to the same group IDs as real users.
  const legacy = demo === 1 && !permissionFlags.isolateDemo;
  if (!db.prepare(`SELECT 1 FROM groups g WHERE g.id=? AND (g.demo=? OR
    (? AND EXISTS(SELECT 1 FROM users u WHERE u.group_id=g.id AND u.demo=1)))`).get(groupId,demo,+legacy))
    throw new ApiError(404,'NOT_FOUND','找不到这个组');
}
export function groupScope(db: LedgerDatabase, actor: UserRow, requested?: string) {
  assertAdViewer(actor);
  if (actor.role === 'leader' && (!actor.group_id || (requested && requested !== actor.group_id)))
    throw new ApiError(403,'FORBIDDEN','只能操作自己组');
  const scope = actor.role === 'admin' ? requested ?? null : actor.group_id;
  if (scope) checkGroup(db,actor.demo,scope);
  return scope;
}
export function requiredGroup(db: LedgerDatabase, actor: UserRow, requested?: string) {
  const group = groupScope(db,actor,requested);
  if (!group) throw new ApiError(400,'GROUP_REQUIRED','请选择组');
  return group;
}

type Target = { accountId?: string; talentId?: string };
export function resolveTarget(db: LedgerDatabase, demo: number, group: string, input: Target) {
  if (input.accountId) {
    const accountId = resolveAccountId(db,input.accountId);
    const row = db.prepare('SELECT talent_id FROM accounts WHERE id=? AND demo=? AND group_id=?')
      .get(accountId,demo,group) as {talent_id:string|null}|undefined;
    if (!row || (input.talentId && row.talent_id !== input.talentId)) throw new ApiError(400,'BAD_TARGET','账号或达人和组对不上');
    return { accountId, talentId: row.talent_id };
  }
  if (input.talentId && !db.prepare('SELECT 1 FROM accounts WHERE demo=? AND group_id=? AND talent_id=? LIMIT 1').get(demo,group,input.talentId))
    throw new ApiError(400,'BAD_TARGET','达人和组对不上');
  return { accountId: null, talentId: input.talentId ?? null };
}

export function change(db: LedgerDatabase, demo: number, group: string|null, at: number, actor: string,
  action: string, before: unknown, after: unknown, suggestionId: number|null = null, paramGroups: string[]|null = null) {
  db.prepare(`INSERT INTO ad_change_log(demo,group_id,param_groups,suggestion_id,actor,action,at,before_json,after_json)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(demo,group,paramGroups && JSON.stringify(paramGroups),suggestionId,actor,action,at,
      before == null ? null : JSON.stringify(before),after == null ? null : JSON.stringify(after));
}
