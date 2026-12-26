import { beijingDay } from '../../utils/video-data-time.js';

export const HOUR = 3_600_000;
export const planDefaults = { maxConcurrent: 1, intervalSeconds: 60, idleHours: 2, idleCostFen: 2000 };
export type PlanSettings = typeof planDefaults;
type Parsed = { ok: true; prefix: string; bid: number|null; roi: number|null; hours: number; clock: string; budget: number; suffix: string|null };
const unknown = (reason: string) => ({ ok: false as const, reason: '看不懂：' + reason });
const packagePattern = /^([^\[\]\r\n]*)\[(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?-(\d+(?:\.\d+)?)-((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)\]-(\d+(?:\.\d+)?)(?:-([^\[\]\r\n]+))?$/u;
export function parsePlanPackageName(name: string): Parsed | ReturnType<typeof unknown> {
  if (typeof name !== 'string' || name.length > 512 || name !== name.trim()) return unknown('名字格式或长度不对');
  const match = packagePattern.exec(name);
  if (!match) return unknown('缺少有效的出价/ROI、时长、时间或预算');
  const [, prefix, first, second, duration, clock, budget, suffix] = match;
  if ([first, second, duration, budget].some(n => n !== undefined && !(+n > 0 && +n <= 1e9)))
    return unknown('数值超出范围');
  if (!second && +first >= 20 && +first < 50) return unknown('单个数字在20到50之间，无法区分出价和ROI');
  const isBid = second !== undefined || +first >= 50;
  return { ok: true, prefix, bid: isBid ? +first : null, roi: second ? +second : isBid ? null : +first,
    hours: +duration, clock, budget: +budget, suffix: suffix ?? null };
}

export interface PlanRead {
  id: number; prefix: string|null; product: string; account_kind: 'talent'|'ai';
  bid: number|null; roi: number|null; clock: string|null; created_at: number|null;
  read_at: number; mode: 'bid'|'roi'|null; cost_fen: number; amount_fen: number|null; orders: number|null; parse_error: string|null;
  idle_cost_fen?: number|null;
}
export interface ProductParams {
  product: string|null; prefix: string|null; commission: number; refund: number; min_profit: number|null;
  max_profit: number; step: number; daily_limit: number; bid_cap: number|null;
}
export type RuleHistory = { todayCount: number; lastConfirmedAt: number|null; alreadyAnalyzed: boolean };
type Decision = { rowId: number; key: string; nextBid: number|null; nextRoi: number|null; reason: string };
type Candidate = Decision & { priority: number; limit: number };
export const planKey = (r: Pick<PlanRead,'prefix'|'product'>) => r.prefix ? 'prefix:' + r.prefix : 'product:' + r.product;

// With only HH:MM, the most recent occurrence is a lower bound on the age.
// If seconds were omitted, use the end of that minute to avoid rounding up.
function observedAge(r: PlanRead) {
  if (r.created_at !== null) return (r.read_at - r.created_at) / HOUR;
  const [hour, minute, second] = r.clock!.split(':').map(Number);
  const at = beijingDay(r.read_at) + hour * HOUR + minute * 60_000 + (second ?? 0) * 1000;
  const start = at > r.read_at ? at - 24 * HOUR : at;
  return Math.max(0, r.read_at - start - (second === undefined ? 59_999 : 0)) / HOUR;
}

function evaluate(r: PlanRead, p: ProductParams, settings: PlanSettings): Candidate|string {
  const net = p.commission * (1 - p.refund);
  const lowerProfit = p.min_profit ?? (r.account_kind === 'ai' ? 0.10 : 0.15);
  if (lowerProfit > p.max_profit || net <= p.max_profit || net <= lowerProfit) return '参数不对：目标投产的分母或利润点范围无效';
  // Inward rounding keeps a two-decimal target inside both exact bounds.
  const floor = Math.ceil(100 / (net - lowerProfit)) / 100;
  const ceiling = Math.floor(100 / (net - p.max_profit)) / 100;
  if (floor > ceiling) return '参数不对：区间内没有可用的两位小数ROI';
  const mode = r.mode ?? (r.bid === null ? 'roi' : r.roi === null ? 'bid' : null);
  if (!mode || r[mode] === null) return '缺少可核对的投放方式或对应数值';
  const current = r[mode]!;
  const age = observedAge(r);
  const actual = r.amount_fen !== null && r.cost_fen > 0 ? r.amount_fen / r.cost_fen : null;
  const traded = (r.amount_fen ?? 0) > 0 || (r.orders ?? 0) > 0;
  const loss = actual !== null && traded && actual < 1 / (net - lowerProfit);
  const idleCost = r.idle_cost_fen ?? 0;
  // The existing setting splits low total spend from material wasted spend (20 yuan by default).
  const wasted = !traded && idleCost > 0 && idleCost >= settings.idleCostFen;
  const idle = age >= settings.idleHours && r.cost_fen < settings.idleCostFen;
  const missing = r.amount_fen === null ? '看不到实际成交' : '';
  if (!loss && !wasted && !idle) return missing || '保持：未触发调价条件';
  const evidence = loss ? `实际ROI ${actual!.toFixed(2)}低于下限${floor}`
    : wasted ? `未见成交，空耗${idleCost / 100}元，达到${settings.idleCostFen / 100}元阈值`
      : `${missing ? missing + '，' : ''}建了至少${Math.floor(age * 10) / 10}小时只花了${r.cost_fen / 100}元`;
  const tighten = loss || wasted;
  const raise = mode === 'roi' ? tighten : !tighten;
  if (mode === 'bid' && raise && p.bid_cap === null) return evidence + '，未填出价封顶，保持';
  const stepped = Math.round(current * (1 + (raise ? p.step : -p.step)) * 100) / 100;
  const next = mode === 'roi' ? Math.max(floor, Math.min(ceiling, stepped))
    : raise ? Math.min(p.bid_cap!, stepped) : stepped;
  if (mode === 'roi' && (raise ? next > stepped : next < stepped))
    return evidence + '，现有ROI离允许区间超过一步，保持并请人工核对';
  if (next <= 0 || (raise ? next <= current : next >= current)) return evidence + '，已到边界或步长不足，保持';
  const change = mode === 'roi' ? `ROI ${current} → ${next}（下限${floor}，上限${ceiling}）`
    : `出价 ${current} → ${next}豆${p.bid_cap !== null ? '（封顶' + p.bid_cap + '豆）' : ''}`;
  return { rowId: r.id, key: planKey(r), nextBid: mode === 'bid' ? next : r.bid,
    nextRoi: mode === 'roi' ? next : r.roi, reason: evidence + '，' + change, priority: loss ? 2 : wasted ? 1 : 0, limit: p.daily_limit };
}

export function suggestAdjustments(reads: readonly PlanRead[], params: readonly ProductParams[], settings: PlanSettings,
  now: number, history: ReadonlyMap<string, RuleHistory> = new Map()) {
  const notes: { rowId: number; reason: string }[] = [];
  const suggestions: Decision[] = [];
  const products = new Map(params.filter(p => p.product).map(p => [p.product,p]));
  const prefixes = new Map(params.filter(p => p.prefix).map(p => [p.prefix,p]));
  const candidates: Candidate[] = [];
  for (const row of reads) {
    const product = products.get(row.product), prefix = prefixes.get(row.prefix);
    const params = product ?? prefix;
    const result = row.parse_error ?? (!params ? '参数不对：还没填商品参数'
      : product && prefix && product !== prefix ? '参数不对：商品和前缀对应不同参数' : evaluate(row, params, settings));
    if (typeof result === 'string') notes.push({ rowId: row.id, reason: result });
    else candidates.push(result);
  }
  // A prefix gets one decision per snapshot: measured loss, then wasted spend, then slow spend.
  const seen = new Set<string>();
  for (const { priority: _priority, limit, ...candidate } of candidates.sort((a,b) => b.priority-a.priority || a.rowId-b.rowId)) {
    const h = history.get(candidate.key);
    const reason = seen.has(candidate.key) || h?.alreadyAnalyzed ? '本轮此前缀已有建议'
      : h && h.todayCount >= limit ? '已到每天调整次数上限'
      : h?.lastConfirmedAt != null && now - h.lastConfirmedAt < 2 * HOUR ? '上次确认还不到2小时' : null;
    if (reason) notes.push({rowId:candidate.rowId,reason});
    else { suggestions.push(candidate); seen.add(candidate.key); }
  }
  return { suggestions, notes };
}
