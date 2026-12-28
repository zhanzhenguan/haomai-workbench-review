import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Solar, Lunar } from "lunar-javascript";
import sharp from "sharp";
import { z } from "zod";
import type { LedgerDatabase } from "../../db.js";
import { ApiError, DAY, audit, type UserRow } from "../../auth/auth.js";
import type { Config } from "../../infra/config.js";
import type { RelayClient } from "../ai/ai-client.js";
import type { AiActor } from "../ai/ai-native-ai.js";
import { beijingDay } from "../../utils/video-data-time.js";
import { hotThreshold } from "../hot/hot-ranking.js";
import { namedVideos } from "../video/video-names.js";
import { workspaceRevisionReader } from "../workspace/workspace-revisions.js";
import { newVideoPreviewKey, signCos, signPreviewTicket, signVideoPlay, validPreviewTicket } from "../video/video-preview-storage.js";
import { permissionFlags } from "../../auth/permission-flags.js";
import { putVerified, stagingKey, uploadedBytes, validMp4 } from "../media/media-verified-upload.js";
import { videoPreviewEnabled } from "../../infra/config.js";
import { createBenchmarkRepository, type BenchmarkRepository } from "./benchmark-repository.js";
import type {
  BenchmarkCheckInput, BenchmarkCollectInput, BenchmarkListQuery, BenchmarkStatsInput, FestivalInput, PreviewTicket,
} from "./benchmark-schema.js";
import { previewTicketSchema } from "./benchmark-schema.js";

const repositories = new WeakMap<LedgerDatabase, BenchmarkRepository>();
function repository(db: LedgerDatabase) {
  let repo = repositories.get(db);
  if (!repo) { repo = createBenchmarkRepository(db); repositories.set(db, repo); }
  return repo;
}

export const normalizedCopy = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\p{S}\s]/gu, "");
export function copyDice(a: string, b: string) {
  a = normalizedCopy(a); b = normalizedCopy(b); if (!a || !b) return 0; if (a === b) return 1; if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map<string, number>(); for (let i = 0; i < a.length - 1; i++) { const p = a.slice(i, i + 2); pairs.set(p, (pairs.get(p) || 0) + 1); }
  let hits = 0; for (let i = 0; i < b.length - 1; i++) { const p = b.slice(i, i + 2), n = pairs.get(p) || 0; if (n) { hits++; pairs.set(p, n - 1); } }
  return 2 * hits / (a.length + b.length - 2);
}
function copyProfile(text: string) {
  const value = normalizedCopy(text), pairs = new Map<string, number>();
  for (let i = 0; i < value.length - 1; i++) { const p = value.slice(i, i + 2); pairs.set(p, (pairs.get(p) || 0) + 1); }
  return { value, pairs };
}
function profileDice(a: ReturnType<typeof copyProfile>, b: ReturnType<typeof copyProfile>) {
  if (!a.value || !b.value) return 0; if (a.value === b.value) return 1; if (a.value.length < 2 || b.value.length < 2) return 0;
  let hits = 0; for (const [pair, n] of a.pairs) hits += Math.min(n, b.pairs.get(pair) || 0);
  return 2 * hits / (a.value.length + b.value.length - 2);
}
export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function normalizedStats(value: BenchmarkStatsInput) {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null).map(([k, raw]) => {
    const text = String(raw).replaceAll(",", ""), n = Number.parseFloat(text);
    if (!Number.isFinite(n) || n < 0) throw new ApiError(400, "COUNT_INVALID", "点赞转发的数不对");
    const value = Math.round(n * (text.includes("亿") ? 1e8 : text.includes("万") ? 1e4 : 1));
    if (!Number.isSafeInteger(value)) throw new ApiError(400, "COUNT_INVALID", "点赞转发的数太大了");
    return [k, { raw: String(raw), value }];
  }));
}

export function readSetting(db: LedgerDatabase, key: string, fallback: any = null) {
  const row = repository(db).setting.get(key); return row ? JSON.parse(row.value_json) : fallback;
}
export function writeSetting(db: LedgerDatabase, key: string, value: unknown, at: number) {
  repository(db).setting.set(key, JSON.stringify(value), at);
}
export function productCatalog(db: LedgerDatabase, at: number) {
  return repository(db).productCatalog(at - 90 * DAY);
}
export function categories(db: LedgerDatabase) {
  return readSetting(db, "product-categories-v1", { categories: [] }).categories as { name: string; products: string[] }[];
}
export function benchmarkRow(db: LedgerDatabase, id: string, user?: UserRow) {
  const row = repository(db).benchmark.byId(id);
  if (!row || user && row.demo !== user.demo) throw new ApiError(404, "BENCHMARK_NOT_FOUND", "这条对标已经删掉了");
  return row;
}
export function mayEdit(db: LedgerDatabase, user: UserRow, row: any) {
  return user.role === "admin" || user.role === "leader" || repository(db).benchmark.collectedByUser(row.id, user.id);
}
export function findDuplicate(db: LedgerDatabase, input: { dedupKey?: string | null; shareUrl?: string; text?: string }, demo = 0) {
  const repo = repository(db).benchmark;
  let row: any;
  if (input.dedupKey) row = repo.duplicateByDedupKey(input.dedupKey, demo);
  if (!row && input.shareUrl) row = repo.duplicateByShareUrl(input.shareUrl, demo);
  if (!row && input.text) {
    let best = .9;
    for (const candidate of repo.liveUnsorted(demo)) { const score = copyDice(input.text, candidate.text); if (score >= best) { row = candidate; best = score; } }
  }
  return row;
}

const reconciledInputs = new WeakMap<LedgerDatabase, { revision: string; at: number; next: number }>();
const reconcileKeys = JSON.stringify([["benchmark-reconcile", ""]]);
export function reconcileBenchmarkVideos(db: LedgerDatabase, at: number) {
  const cacheable = !db.inTransaction;
  const revision = () => workspaceRevisionReader(db)(reconcileKeys);
  const current = revision(), last = reconciledInputs.get(db);
  if (cacheable && last && last.revision === current && at >= last.at && at < last.next) return;
  const reconciled = db.transaction(() => {
    const statements = repository(db).reconcile.statements();
    // Preserve the legacy rowid tie order when a time index supplies candidates.
    const chats = statements.chats.all(at - 30 * DAY) as any[];
    const scriptsByUser = new Map<string, any[]>();
    for (const c of chats) {
      const texts = (JSON.parse(c.state_json).cards || []).flatMap((d: any) => d.versions || []);
      if (!texts.length) continue;
      const scripts = scriptsByUser.get(c.user_id) || [];
      scripts.push({ ...c, texts }); scriptsByUser.set(c.user_id, scripts);
    }
    // Invocation-local profiles: no stale drafts survive a revision/rollback.
    // The same script/version is normalized and counted once for every video.
    const profiles = new Map<string, ReturnType<typeof copyProfile>>();
    const profile = (text: string) => { let p = profiles.get(text); if (!p) { p = copyProfile(text); profiles.set(text, p); } return p; };
    // Remember an observed qualifying snapshot, so falling out of the seven-day
    // ranking later does not erase credit for a previously successful imitation.
    // hotThreshold is nonnegative. The redundant shares>0 predicate permits the
    // partial covering index to skip zero-share history before any roster joins.
    // Credit is permanent: skip credited video IDs before joining the roster
    // and grouping the remaining snapshots for their first qualifying capture.
    statements.hot.run(7 * DAY, at, hotThreshold(db));
    // Seek the two small candidate sets first. Sorting the row IDs preserves
    // the legacy video order without scanning and sorting the whole company.
    const earliest = at - 30 * DAY;
    const candidates = statements.candidates.all(JSON.stringify([...scriptsByUser.keys()]), earliest, earliest) as any[];
    for (const video of candidates) {
      let match: any, score = .8, videoProfile: ReturnType<typeof copyProfile> | undefined;
      for (const c of scriptsByUser.get(video.user_id) || []) for (const text of c.texts) { const n = profileDice(videoProfile ??= copyProfile(video.copy), profile(text)); if (n >= score) { score = n; match = c; } }
      if (match) statements.save.run(video.id, match.benchmark_id, match.id, score, at);
      else statements.remove.run(video.id);
    }
    // Capture the fence in the same snapshot as every input and projection write.
    // A different writer can commit as soon as this transaction releases its lock.
    const expires = (statements.expiresAt.get(30 * DAY, earliest) as { at: number | null }).at;
    const future = (statements.nextHotAt.get(at) as { at: number | null }).at;
    return { revision: revision(), at, next: Math.min(beijingDay(at) + DAY, expires ?? Infinity, future ?? Infinity) };
  }).immediate();
  // Keep the fence after our projection writes. Time can add hot evidence
  // or leave a still-recent video without its matching conversation.
  if (cacheable) reconciledInputs.set(db, reconciled);
  else reconciledInputs.delete(db); // Never retain an uncommitted revision that a rollback can reuse.
}
export function benchmarkMetrics(db: LedgerDatabase, id: string, at: number) {
  // Start from this benchmark's links. SQLite could otherwise walk every video
  // even for a benchmark with no imitations. Keep the attribution insertion order.
  const videos = repository(db).metrics.videos(id, at);
  // This attribution is company-wide. It needs names and progress, never the
  // private drafts, messages and product facts stored in conversation state.
  const chats = repository(db).metrics.chats(id);
  const publicVideos = namedVideos(db, videos).map(v => ({ id: v.id, status: v.status, published_at: v.published_at, product: v.product, name: v.name, account: v.account, plays: v.plays, title: v.title, displayName: v.displayName, hot: !!v.hot }));
  return {
    imitations: chats.length,
    hits: videos.filter(v => v.status === "published" && v.hot).length,
    bestPlays: Math.max(0, ...videos.filter(v => v.status === "published").map(v => v.plays)),
    videos: publicVideos,
    unpublished: chats.filter(c => !repository(db).metrics.hasLinkedConversation(c.id)),
  };
}
export function benchmarkDto(db: LedgerDatabase, row: any, user: UserRow, at: number, detail = false) {
  const repo = repository(db).benchmark;
  const collectors = repo.collectorsOf(row.id);
  const metrics = benchmarkMetrics(db, row.id, at), first = repo.firstAccount(row.first_group_id, row.first_user_id);
  return {
    id: row.id, platform: row.platform, dedupKey: row.dedup_key, shareUrl: row.share_url, shortUri: row.short_uri, title: row.title, author: row.author, duration: row.duration, coverUrl: row.cover_id ? "/api/benchmark-covers/" + row.cover_id : "", text: row.text, category: row.category, categorySource: row.category_source, why: row.why, initialStats: JSON.parse(row.initial_stats), currentStats: JSON.parse(row.current_stats), statsAt: row.stats_at, refreshAt: row.refresh_at, refreshStatus: row.refresh_status, firstUserId: row.first_user_id, firstUser: first?.name || "", firstGroup: first?.groupName || "", createdAt: row.created_at, collectorCount: collectors.length, collected: collectors.some(c => c.id === user.id), canEdit: mayEdit(db, user, row), canDelete: user.role !== "member" || collectors.some(c => c.id === user.id), deleteLabel: user.role === "member" && collectors.length > 1 ? "不收了" : "删掉", imitations: metrics.imitations, hits: metrics.hits, bestPlays: metrics.bestPlays, ...(detail ? { collectors, videos: metrics.videos, unpublished: metrics.unpublished } : {}),
  };
}

const dateCache = new Map<string, any>();
export function festivalDate(rule: string, year: number) {
  const key = year + ":" + rule; if (dateCache.has(key)) return dateCache.get(key);
  const value = calculateFestivalDate(rule, year); if (dateCache.size > 2000) dateCache.clear(); dateCache.set(key, value); return value;
}
function calculateFestivalDate(rule: string, year: number) {
  const [type, arg] = rule.split(":"), ns = arg?.split("-").map(Number);
  if (type === "fixed") return Solar.fromYmd(year, ...ns);
  if (type === "lunar") return arg === "eve" ? Lunar.fromYmd(year, 1, 1).getSolar().next(-1) : Lunar.fromYmd(year, ...ns).getSolar();
  if (type === "nth") {
    const [m, n, w] = ns, first = Solar.fromYmd(year, m, 1), delta = (w - first.getWeek() + 7) % 7 + (n - 1) * 7, result = first.next(delta);
    if (result.getMonth() !== m) throw new ApiError(400, "FESTIVAL_RULE", "那个月没有第五个这一天"); return result;
  }
  if (type === "term" || type === "fu") {
    const terms = Solar.fromYmd(year, 7, 1).getLunar().getJieQiTable();
    // The table starts at the previous winter solstice. DONG_ZHI is this year's.
    const term = terms[type === "fu" ? "夏至" : arg === "冬至" ? "DONG_ZHI" : arg];
    if (term && typeof term.getYear === "function" && term.getYear() === year) {
      const day = Solar.fromYmd(year, term.getMonth(), term.getDay());
      if (type === "term" && day.getLunar().getJieQi() === arg) return day;
      // 初伏 starts on the third 庚 day counted from 夏至 (庚 has index 6).
      if (type === "fu") return day.next(20 + (6 - term.getLunar().getDayGanIndex() + 10) % 10);
    }
  }
  throw new ApiError(400, "FESTIVAL_RULE", "这个日子算不了，请检查月份和日期");
}
export function festivalList(db: LedgerDatabase, at: number) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(at), year = Number(today.slice(0, 4));
  return repository(db).festival.all().map(f => {
    // Lunar month 12 can extend into this Gregorian year. Stop at the first valid occurrence.
    let day;
    for (let y = year - 1; y <= year + 5; y++) {
      try { const candidate = festivalDate(f.rule, y); if (candidate.toYmd() >= today) { day = candidate; break; } }
      catch {/* Some months have no fifth occurrence of a weekday. */}
    }
    if (!day) throw new ApiError(400, "FESTIVAL_RULE", "这个日子算不了，请检查月份和日期");
    const date = day.toYmd(), left = Math.round((Date.parse(date + "T00:00:00+08:00") - Date.parse(today + "T00:00:00+08:00")) / DAY), products = JSON.parse(f.products_json);
    return { id: f.id, name: f.name, kind: f.kind, rule: f.rule, lead: f.lead, remind: !!f.remind, theme: f.theme, products, source: f.product_source, builtin: !!f.builtin, date, left, weekday: day.getWeek(), soon: !!f.remind && left > 0 && left <= f.lead };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
export function benchmarkWorkspace(db: LedgerDatabase, user: UserRow, at: number) {
  const repo = repository(db);
  const festivals = festivalList(db, at), assigned = repo.benchmark.assignedTo(user.id, at - 14 * DAY);
  return {
    festivals: festivals.filter(f => f.left <= 60).slice(0, 7),
    reminders: festivals.filter(f => f.soon && f.products.length).map(f => ({
      ...f,
      count: repo.benchmark.liveUnsorted(user.demo).filter(b => f.products.includes(b.category)).length,
    })),
    assigned: assigned.map(b => ({ ...benchmarkDto(db, b, user, at), assignmentId: b.assignmentId, assignedAt: b.assignedAt, note: b.note })),
    categories: categories(db), refreshAvailable: repo.benchmark.refreshAvailable(user.demo),
  };
}

export function backgroundTask(db: LedgerDatabase, at: number, ready: boolean) {
  if (!ready) return null;
  const products = productCatalog(db, at), old = readSetting(db, "product-categories-v1", {}), hash = fingerprint(products);
  let task = products.length && old.fingerprint !== hash ? { kind: "categories", fingerprint: hash } : null;
  const cats = categories(db), festivalHash = fingerprint({ categories: cats, revision: readSetting(db, "festival-rematch-v1", 0) });
  if (!task && cats.length && readSetting(db, "festival-category-fingerprint-v1") !== festivalHash) task = { kind: "festivals", fingerprint: festivalHash };
  const lease = readSetting(db, "benchmark-background-lease-v1", {}), failed = readSetting(db, "benchmark-background-failed-v1", {});
  if (task && failed.fingerprint === task.fingerprint && failed.until > at) return null;
  return lease.until > at ? null : task;
}
// 11-16 21:07–22:17: the model call for 后台品类 failed on one 好麦 every time, the lease was cleared at once, and that
// 好麦 took the same task again on its next poll: 139 calls in 70 minutes. The same content now waits 10 min, 1 h,
// 6 h, then a day after each failure; a change to products or categories makes a new task that starts at once.
const BACKGROUND_BACKOFF = [10 * 60000, 60 * 60000, 6 * 60 * 60000, 24 * 60 * 60000];
function noteBackgroundFailure(db: LedgerDatabase, task: any, at: number, error: unknown) {
  if (!task?.fingerprint) return;
  const old = readSetting(db, "benchmark-background-failed-v1", {}), count = old.fingerprint === task.fingerprint ? (Number(old.count) || 0) + 1 : 1;
  const wait = BACKGROUND_BACKOFF[Math.min(count, BACKGROUND_BACKOFF.length) - 1];
  writeSetting(db, "benchmark-background-failed-v1", { fingerprint: task.fingerprint, kind: task.kind, count, until: at + wait }, at);
  console.warn(JSON.stringify({ msg: "benchmark background failed", kind: task.kind, code: error instanceof ApiError ? error.code : "", count, retryMinutes: wait / 60000 }));
}

/* ---------- 路由用例：权限判断、事务编排与外部调用都留在 service ---------- */

function addCollector(db: LedgerDatabase, row: any, user: UserRow, at: number) {
  repository(db).benchmark.insertCollector(row.id, user.id, user.group_id, at);
}

export function listBenchmarks(db: LedgerDatabase, user: UserRow, query: BenchmarkListQuery, at: number) {
  const festival = query.festival ? festivalList(db, at).find(f => f.id === query.festival) : null;
  const repo = repository(db).benchmark;
  const all = repo.liveByDemo(user.demo);
  const rows = all.filter(r => (!query.days || r.created_at >= at - query.days * DAY)
    && (!query.category || r.category === query.category)
    && (!query.platform || r.platform === query.platform)
    && (!query.q || [r.title, r.author, r.text].some(v => v.toLowerCase().includes(query.q.toLowerCase())))
    && (!festival || festival.products.includes(r.category))
    && (query.scope === "company" || (query.scope === "mine" ? repo.collectedByUser(r.id, user.id) : repo.collectedByGroup(r.id, user.group_id))))
    .map(r => benchmarkDto(db, r, user, at));
  if (query.sort !== "new") rows.sort((a, b) => {
    const score = (r: any) => query.sort === "shares" ? (r.currentStats.shares?.value ?? r.initialStats.shares?.value ?? -1) : query.sort === "hits" ? r.hits : r.imitations;
    return score(b) - score(a) || b.createdAt - a.createdAt || b.id.localeCompare(a.id);
  });
  const total = rows.length, items = rows.slice(query.cursor, query.cursor + 60);
  return {
    categoryCounts: Object.fromEntries([...new Set(all.map(r => r.category))].map(name => [name, all.filter(r => r.category === name).length])),
    items, total, nextCursor: query.cursor + 60 < total ? query.cursor + 60 : null,
    summary: {
      weekHits: repo.weekHits(user.demo, at - 7 * DAY), total: all.length,
      weekNew: all.filter(r => r.created_at >= at - 7 * DAY).length,
      mine: repo.mineCount(user.id), imitated: repo.imitatedCount(user.id),
    },
    ...benchmarkWorkspace(db, user, at),
  };
}

export function benchmarkRanking(db: LedgerDatabase, user: UserRow, query: { period: "month" | "week" | "all"; sort: "imitations" | "plays" }, at: number) {
  const date = new Date(at + 8 * 3600000);
  const start = query.period === "all" ? 0 : query.period === "week" ? at - 7 * DAY : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) - 8 * 3600000;
  const rows = new Map<string, any>(), repo = repository(db).benchmark;
  for (const b of repo.allByDemo(user.demo)) {
    let r = rows.get(b.first_user_id);
    if (!r) { const who = repo.firstAccount(b.first_group_id, b.first_user_id) as any; r = { id: b.first_user_id, name: who.name, group: who.groupName || "", imitations: 0, published: 0, hits: 0, plays: 0 }; rows.set(b.first_user_id, r); }
    r.imitations += repo.imitationsSince(b.id, start);
    const details = benchmarkDto(db, b, user, at, true);
    for (const v of details.videos || []) if (v.published_at >= start && v.status === "published") { r.published++; r.plays += v.plays; if (v.hot) r.hits++; }
  }
  return { items: [...rows.values()].filter(r => r.imitations || r.published).sort((a, b) => (query.sort === "plays" ? b.plays - a.plays : b.imitations - a.imitations) || b.hits - a.hits || a.id.localeCompare(b.id)) };
}

export function checkBenchmarks(db: LedgerDatabase, user: UserRow, input: BenchmarkCheckInput, at: number) {
  const repo = repository(db).benchmark;
  if (input.keys) return { items: repo.liveUnsorted(user.demo).filter(r => input.keys!.includes(r.dedup_key) || input.keys!.includes(r.share_url)).map(r => benchmarkDto(db, r, user, at)) };
  const found = findDuplicate(db, input, user.demo);
  if (found && input.record) addCollector(db, found, user, at);
  return { duplicate: !!found, item: found ? benchmarkDto(db, found, user, at, true) : null };
}

export function collectBenchmark(db: LedgerDatabase, user: UserRow, input: BenchmarkCollectInput, now: () => number) {
  if (input.platform === "file" && (input.dedupKey || input.shareUrl || Object.keys(input.stats).length)) throw new ApiError(400, "FILE_SOURCE", "拖进来的视频只收封面和口播，不带平台数");
  const key = input.dedupKey || null;
  if (key && !new RegExp("^" + input.platform + ":[^\\s]{1,220}$").test(key)) throw new ApiError(400, "DEDUP_KEY", "作品编号和平台对不上");
  if (input.coverId && !repository(db).cover.owned(input.coverId, user.id)) throw new ApiError(403, "COVER_SCOPE", "只能使用自己提取的封面");
  return db.transaction(() => {
    const prior = findDuplicate(db, { ...input, dedupKey: key }, user.demo);
    if (prior) { addCollector(db, prior, user, now()); return { item: benchmarkDto(db, prior, user, now(), true), duplicate: true }; }
    const id = randomUUID(), at = now(), data = JSON.stringify(normalizedStats(input.stats)), auto = input.platform === "wechat" && Object.keys(normalizedStats(input.stats)).length > 0;
    repository(db).benchmark.insert([id, input.platform, key, input.shareUrl, input.shortUri, input.title || input.text.split(/[。！？\n]/)[0].slice(0, 2000), input.author, input.duration, input.coverId || null, input.text, input.category, input.categorySource, input.originalProduct, input.why, data, data, at, auto ? "auto" : "once", user.id, user.group_id, at, at, user.demo]);
    const row = benchmarkRow(db, id);
    addCollector(db, row, user, now());
    return { item: benchmarkDto(db, row, user, now(), true), duplicate: false };
  })();
}

export function getBenchmark(db: LedgerDatabase, user: UserRow, id: string, at: number) {
  return benchmarkDto(db, benchmarkRow(db, id, user), user, at, true);
}

export function updateBenchmark(db: LedgerDatabase, user: UserRow, id: string, input: { category?: string; text?: string }, now: () => number) {
  const row = benchmarkRow(db, id, user);
  if (!mayEdit(db, user, row)) throw new ApiError(403, "BENCHMARK_SCOPE", "只有收的人、组长和管理员可以改");
  repository(db).benchmark.updateText(row.id, input.category ?? row.category, input.category ? "person" : row.category_source, input.text ?? row.text, now());
  return benchmarkDto(db, benchmarkRow(db, row.id), user, now(), true);
}

export function deleteBenchmark(db: LedgerDatabase, user: UserRow, id: string, now: () => number) {
  const row = benchmarkRow(db, id, user);
  if (!mayEdit(db, user, row)) throw new ApiError(403, "BENCHMARK_SCOPE", "只能取消自己收的对标");
  return db.transaction(() => {
    const n = repository(db).benchmark.collectorCount(row.id);
    if (user.role === "member" && n > 1) {
      repository(db).benchmark.deleteCollector(row.id, user.id);
      return { removed: true, deleted: false };
    }
    repository(db).benchmark.softDelete(row.id, now(), user.id);
    audit(db, user, "delete_benchmark", row.id, {}, now());
    return { removed: true, deleted: true };
  })();
}

export function assignBenchmark(db: LedgerDatabase, user: UserRow, id: string, input: { assigneeId: string; note: string }, now: () => number) {
  const row = benchmarkRow(db, id, user), repo = repository(db).benchmark;
  if (user.role !== "leader") throw new ApiError(403, "ASSIGN_ROLE", "只有组长可以派人仿写");
  if (!repo.assigneeInGroup(input.assigneeId, user.group_id, user.demo)) throw new ApiError(403, "ASSIGN_SCOPE", "只能派给本组在用的同事");
  const old = repo.openAssignment(row.id, input.assigneeId);
  if (old) repo.touchAssignment(old.id, now(), input.note, user.id);
  else repo.insertAssignment([randomUUID(), row.id, input.assigneeId, user.id, input.note, now()]);
  return { assigned: true };
}

export async function saveBenchmarkCover(db: LedgerDatabase, config: Config, user: UserRow, bytes: Buffer, now: () => number) {
  let output: Buffer | undefined;
  try {
    for (const quality of [85, 70, 50, 30]) {
      const image = await sharp(bytes, { limitInputPixels: 24000000, failOn: "error" }).rotate().resize({ width: 480, height: 854, fit: "inside", withoutEnlargement: true }).jpeg({ quality }).toBuffer();
      if (image.length <= 150 * 1024) { output = image; break; }
    }
  } catch { throw new ApiError(400, "COVER_IMAGE", "这张封面读不了"); }
  if (!output) throw new ApiError(413, "COVER_LIMIT", "封面压缩后仍太大");
  const dir = resolve(config.dataDir, "media"); mkdirSync(dir, { recursive: true });
  if (lstatSync(dir).isSymbolicLink()) throw new ApiError(503, "MEDIA_PATH", "媒体目录暂时不可用");
  const id = randomUUID(), filename = id + ".jpg", file = resolve(dir, filename);
  writeFileSync(file, output, { flag: "wx" });
  try {
    repository(db).cover.insert(id, user.id, filename, output.length, now());
  } catch (e) { unlinkSync(file); throw e; }
  return { coverId: id, coverUrl: "/api/benchmark-covers/" + id };
}

/** 返回可读的封面文件路径；视图权限不通过时返回 null。 */
export function benchmarkCoverFile(db: LedgerDatabase, config: Config, user: UserRow, id: string) {
  const repo = repository(db).cover;
  const row = repo.row(id, user.demo);
  if (!row || row.user_id !== user.id && !repo.ofBenchmark(row.id, user.demo) && !repo.ofConversation(user.id, "/api/benchmark-covers/" + row.id)) return null;
  const file = resolve(config.dataDir, "media", row.filename);
  if (!existsSync(file) || lstatSync(file).isSymbolicLink()) return null;
  return file;
}

export function listFestivals(db: LedgerDatabase, at: number) {
  return { items: festivalList(db, at), categories: categories(db) };
}

function validateFestivalRule(rule: string, now: () => number) {
  for (let year = new Date(now()).getFullYear(); year < new Date(now()).getFullYear() + 6; year++) try { festivalDate(rule, year); return; } catch { /* 继续试下一年 */ }
  throw new ApiError(400, "FESTIVAL_RULE", "这个日子算不了，请检查月份和日期");
}

export function createFestival(db: LedgerDatabase, user: UserRow, input: FestivalInput, now: () => number) {
  validateFestivalRule(input.rule, now);
  const id = randomUUID();
  repository(db).festival.insert([id, input.name, input.kind, input.rule, input.lead, +input.remind, input.theme, JSON.stringify(input.products), "admin", user.id, now()]);
  return { id };
}

export function patchFestival(db: LedgerDatabase, user: UserRow, id: string, input: Partial<FestivalInput>, now: () => number) {
  const repo = repository(db).festival;
  const old = repo.byId(id);
  if (!old) throw new ApiError(404, "NOT_FOUND", "节日没找到");
  if (old.builtin && (input.rule || input.name || input.kind)) throw new ApiError(400, "BUILTIN_FESTIVAL", "内置节日只能改提醒和产品");
  if (input.rule) validateFestivalRule(input.rule, now);
  repo.update([input.name ?? old.name, input.kind ?? old.kind, input.rule ?? old.rule, input.lead ?? old.lead,
    input.remind === undefined ? old.remind : +input.remind, input.theme ?? old.theme,
    JSON.stringify(input.products ?? JSON.parse(old.products_json)), input.products ? "admin" : old.product_source,
    user.id, now(), id]);
  return { saved: true };
}

export function removeFestival(db: LedgerDatabase, id: string) {
  const repo = repository(db).festival;
  const row = repo.byId(id);
  if (!row) throw new ApiError(404, "NOT_FOUND", "节日没找到");
  if (row.builtin) throw new ApiError(400, "BUILTIN_FESTIVAL", "内置节日只能关提醒");
  repo.remove(id);
  return { deleted: true };
}

export function rematchFestivals(db: LedgerDatabase, now: () => number) {
  writeSetting(db, "festival-rematch-v1", randomUUID(), now());
  return { queued: true };
}

export function saveBenchmarkCapabilities(db: LedgerDatabase, input: { statistics: boolean; stableId: boolean; fields: string[] }, now: () => number) {
  const old = readSetting(db, "benchmark-cloud-capabilities-v1", {});
  writeSetting(db, "benchmark-cloud-capabilities-v1", {
    statistics: !!old.statistics || input.statistics, stableId: !!old.stableId || input.stableId,
    fields: [...new Set([...(old.fields || []), ...input.fields])].slice(0, 200),
  }, now());
  return { saved: true };
}

export function claimBenchmarkRefresh(db: LedgerDatabase, user: UserRow, deviceId: string, publishing: boolean, now: () => number) {
  if (publishing) return { items: [] };
  const key = "benchmark-refresh-device-" + fingerprint(deviceId), day = beijingDay(now()), old = readSetting(db, key, { day, count: 0 });
  let count = old.day === day ? old.count : 0;
  return db.transaction(() => {
    const rows = repository(db).benchmark.refreshCandidates(now() - 30 * DAY, now() - 3 * DAY, user.demo, now() - 5 * 60000, Math.max(0, 10 - count));
    for (const r of rows) repository(db).benchmark.claimRefresh(r.id, now(), deviceId);
    count += rows.length;
    writeSetting(db, key, { day, count }, now());
    return { items: rows.map(r => ({ id: r.id, shareUrl: r.share_url, shortUri: r.short_uri })) };
  })();
}

export function saveBenchmarkRefreshResult(db: LedgerDatabase, user: UserRow, deviceId: string, input: { id: string; stats?: BenchmarkStatsInput; failed: boolean }, now: () => number) {
  const row = benchmarkRow(db, input.id, user);
  if (row.refresh_claim_device !== deviceId || !row.refresh_claim_at || row.refresh_claim_at < now() - 5 * 60000) throw new ApiError(409, "REFRESH_CLAIM", "这次刷新已经过期");
  const key = "benchmark-refresh-last-" + fingerprint(deviceId), last = readSetting(db, key, 0);
  if (last && now() - last < 5000) throw new ApiError(429, "REFRESH_GAP", "稍等5秒再交下一条");
  const data = input.stats ? normalizedStats(input.stats) : {};
  repository(db).benchmark.saveRefresh(row.id, !input.failed && Object.keys(data).length ? JSON.stringify(data) : row.current_stats,
    input.failed || !Object.keys(data).length ? "missed" : "auto", now());
  writeSetting(db, key, now(), now());
  return { saved: true };
}

type ModelResultInput = { action: "modelResult"; jobId: string; raw?: unknown; error?: { code: string } };

export async function identifyBenchmark(db: LedgerDatabase, ai: RelayClient, actor: AiActor,
  result: ModelResultInput | undefined, input: { title: string; text: string } | null) {
  if (!result && !ai.settings.ready()) return { category: "", sure: false, product: "" };
  const op = result
    ? ai.jobs.acceptResult(actor, result.jobId, result.raw, result.error?.code, { kind: "benchmark-identify", subjectId: actor.userId })
    : ai.jobs.begin(actor, "benchmark-identify", actor.userId, fingerprint(input), input, "/workspace/benchmark-identify");
  if (op.cached !== undefined) return op.cached;
  const data = op.input, names = categories(db).map(c => c.name);
  if (!ai.settings.ready()) { ai.jobs.discard(op); return { category: "", sure: false, product: "" }; }
  try {
    const value = await ai.forOperation(op).chat(actor.userId, "认对标品类", [{ role: "user", content: `下面是一条抖音或视频号带货短视频的标题和口播文案。判断它在卖哪一类产品。\n只能从【品类表】里挑一个；都不像就写空，不要硬挑。\n【品类表】${names.join("、")}\n【标题】${data.title || "无"}\n【口播】${data.text}\n只输出 JSON：{"category":"品类名或空","sure":true或false,"product":"原片里说的产品名，没说就写空"}` }], v => z.object({ category: z.string(), sure: z.boolean(), product: z.string().max(200) }).parse(v));
    const checked = { ...value, category: names.includes(value.category) ? value.category : "", sure: names.includes(value.category) && value.sure };
    return ai.jobs.complete(op, checked);
  } catch (e) {
    if ((e as any).needModel) return { needModel: (e as any).needModel };
    ai.jobs.discard(op); throw e;
  }
}

export async function runBenchmarkBackground(db: LedgerDatabase, ai: RelayClient, actor: AiActor,
  result: ModelResultInput | undefined, now: () => number) {
  let op: any;
  if (result) op = ai.jobs.acceptResult(actor, result.jobId, result.raw, result.error?.code, { kind: "benchmark-background", subjectId: "company" });
  else {
    const task = backgroundTask(db, now(), ai.settings.ready());
    if (!task) return { done: true };
    op = ai.jobs.begin(actor, "benchmark-background", "company", task.fingerprint, task, "/workspace/benchmark-background");
    writeSetting(db, "benchmark-background-lease-v1", { until: now() + 5 * 60000, operationId: op.id }, now());
  }
  if (op.cached !== undefined) return op.cached;
  try {
    const task = op.input, cats = categories(db), products = productCatalog(db, now());
    const target = festivalList(db, now()).filter(f => f.source !== "admin");
    const prompt = task.kind === "categories"
      ? `下面是我们公司在卖的产品全名，一行一个。把它们归成品类：\n- 品类名 2 到 6 个字，不带牌子（修正、诺特兰德、诺特、药知堂、九芝堂、仁和、森林季节、牛友约这类都去掉）。\n- 同一种东西归到一起，比如“修正骨胶原维D”“诺特骨胶原”都归“骨胶原”。本来不同的东西不要合并。\n- 已经在用的品类名能用就继续用：${cats.map(c => c.name).join("、") || "无"}\n${products.join("\n")}\n只输出 JSON：{"categories":[{"name":"骨胶原","products":["修正骨胶原维D","诺特骨胶原"]}]}`
      : `下面是一年里的节日、节气，每个后面写了这一天能借什么说。再给你我们在卖的产品品类。\n给每个节日挑最适合借这一天来卖的品类，最多 4 个，按合适程度排；没有合适的就给空。只能从品类表里挑。\n按“这一天大家关心什么”来配，不要硬凑；保健食品不能往治病上靠。\n【品类表】${cats.map(c => c.name).join("、")}\n【节日】\n${target.map(f => f.id + "｜" + f.name + "｜" + f.theme).join("\n")}\n只输出 JSON：{"matches":[{"id":"lidong","products":["骨胶原","鱼油"]}]}`;
    const value: any = await ai.forOperation(op).chat(actor.userId, task.kind === "categories" ? "后台品类" : "后台节日", [{ role: "user", content: prompt }], v => {
      if (task.kind === "categories") {
        const value = z.object({ categories: z.array(z.object({ name: z.string().min(2).max(6), products: z.array(z.string()).min(1) })).max(5000) }).strict().parse(v), used = value.categories.flatMap(c => c.products);
        if (new Set(used).size !== used.length || used.some(p => !products.includes(p)) || new Set(value.categories.map(c => c.name)).size !== value.categories.length || value.categories.some(c => /修正|诺特兰德|诺特|药知堂|九芝堂|仁和|森林季节|牛友约/.test(c.name))) throw Error("category mapping");
        for (const product of products.filter(p => !used.includes(p))) {
          const base = product.replace(/修正|诺特兰德|诺特|药知堂|九芝堂|仁和|森林季节|牛友约/g, "").replace(/[\p{P}\p{Z}\p{S}\s]/gu, "").slice(0, 6) || "未分品类"; let name = base.length < 2 ? base + "类" : base, n = 2;
          while (value.categories.some(c => c.name === name)) { const suffix = String(n++); name = base.slice(0, 6 - suffix.length) + suffix; }
          value.categories.push({ name, products: [product] });
        }
        return value;
      }
      const value = z.object({ matches: z.array(z.object({ id: z.string(), products: z.array(z.string()).max(4) })).max(200) }).strict().parse(v);
      if (value.matches.length !== target.length || new Set(value.matches.map(m => m.id)).size !== target.length || value.matches.some(m => !target.some(f => f.id === m.id))) throw Error("festival mapping");
      value.matches = value.matches.map(m => ({ ...m, products: [...new Set(m.products.filter(p => cats.some(c => c.name === p)))] }));
      return value;
    });
    db.transaction(() => {
      const lease = readSetting(db, "benchmark-background-lease-v1", {});
      if (lease.operationId !== op.id) throw new ApiError(409, "BACKGROUND_STALE", "这次已由另一台好麦处理");
      if (task.kind === "categories") {
        if (task.fingerprint !== fingerprint(productCatalog(db, now()))) throw new ApiError(409, "BACKGROUND_STALE", "产品刚有变化");
        writeSetting(db, "product-categories-v1", { categories: value.categories, fingerprint: task.fingerprint }, now());
      } else {
        if (task.fingerprint !== fingerprint({ categories: cats, revision: readSetting(db, "festival-rematch-v1", 0) })) throw new ApiError(409, "BACKGROUND_STALE", "品类刚有变化");
        for (const match of value.matches) repository(db).festival.updateProducts(match.id, JSON.stringify([...new Set(match.products.filter((p: string) => cats.some(c => c.name === p)))]), now());
        writeSetting(db, "festival-category-fingerprint-v1", task.fingerprint, now());
      }
      writeSetting(db, "benchmark-background-lease-v1", {}, now()); writeSetting(db, "benchmark-background-failed-v1", {}, now());
    })();
    return ai.jobs.complete(op, { done: true });
  } catch (e) {
    if ((e as any).needModel) return { needModel: (e as any).needModel };
    const lease = readSetting(db, "benchmark-background-lease-v1", {});
    if (lease.operationId === op.id) writeSetting(db, "benchmark-background-lease-v1", {}, now());
    // 409: another 好麦 took it, the content changed, or the call is still running — not a failure of this task.
    if (!(e instanceof ApiError && e.status === 409)) noteBackgroundFailure(db, op.input, now(), e);
    ai.jobs.discard(op); throw e;
  }
}

/* ---------- 预览（视频样片） ---------- */

export function benchmarkPreviewEnabled(config: Config, user: UserRow) {
  return videoPreviewEnabled(config, user.phone);
}

function existingPreview(db: LedgerDatabase, id: string) {
  return repository(db).preview.objectKey(id);
}

function previewSourceIdentity(row: { platform: string; dedup_key: string | null; share_url: string }) {
  return JSON.stringify([row.platform, row.dedup_key, row.share_url]);
}

function verifiedPreviewSource(db: LedgerDatabase, user: UserRow, id: string) {
  const row = benchmarkRow(db, id, user), actor = user;
  if (!repository(db).benchmark.collectedByUser(id, actor.id))
    throw new ApiError(403, "BENCHMARK_PREVIEW_SCOPE", "请由收录过这条对标的同事上传");
  const proof = repository(db).preview.source(id, previewSourceIdentity(row));
  return { row, proof };
}

function savePreview(db: LedgerDatabase, ticket: PreviewTicket, key: string, at: number) {
  const repo = repository(db).preview;
  const changes = repo.insert(ticket.id, key, ticket.bytes, ticket.actor, at);
  if (changes && ticket.quality) repo.insertQuality(ticket.id, key, ticket.quality.width, ticket.quality.height, ticket.quality.videoKbps);
}

export function benchmarkPreviewState(db: LedgerDatabase, config: Config, user: UserRow, id: string, at: number) {
  const row = benchmarkRow(db, id, user), preview = existingPreview(db, id);
  if (!benchmarkPreviewEnabled(config, user)) return { capability: 1, state: "disabled", shareUrl: row.share_url };
  return preview
    ? { capability: 1, state: "ready", url: signVideoPlay(config.videoStorage!, preview.object_key, at), shareUrl: row.share_url }
    : { capability: 1, state: "missing", shareUrl: row.share_url };
}

export function prepareBenchmarkPreview(db: LedgerDatabase, config: Config, user: UserRow, id: string,
  input: { bytes: number; quality?: { width: number; height: number; videoKbps: number } }, now: () => number) {
  const row = benchmarkRow(db, id, user);
  if (!benchmarkPreviewEnabled(config, user)) return { state: "disabled" };
  if (existingPreview(db, id)) return { state: "complete" };
  const proof = permissionFlags.freezeUploads ? verifiedPreviewSource(db, user, id).proof : undefined;
  // The older preview uploader expects a URL for every state except disabled and complete.
  if (permissionFlags.freezeUploads && !proof) return { state: input.quality ? "missing" : "disabled" };
  const key = newVideoPreviewKey(row.first_group_id || "benchmark", now());
  const body = Buffer.from(JSON.stringify({
    kind: "benchmark", id, actor: user.id, key, bytes: input.bytes,
    expires: now() + 600000, ...(proof ? { sha256: proof.sha256 } : {}), ...(row.platform === "file" && input.quality ? { quality: input.quality } : {}),
  })).toString("base64url");
  return { state: "upload", ...signCos(config.videoStorage!, "PUT", permissionFlags.freezeUploads ? stagingKey(key) : key, now(), input.bytes), ticket: body + "." + signPreviewTicket(config.sessionSecret, body) };
}

export async function finishBenchmarkPreview(db: LedgerDatabase, config: Config, user: UserRow, id: string,
  input: { ticket: string }, now: () => number) {
  benchmarkRow(db, id, user);
  if (!benchmarkPreviewEnabled(config, user)) return { state: "disabled" };
  const [body, signature, ...extra] = input.ticket.split(".");
  if (!body || !signature || extra.length || !validPreviewTicket(config.sessionSecret, body, signature)) throw new ApiError(400, "PREVIEW_TICKET", "上传凭证无效");
  let ticket: PreviewTicket;
  try { ticket = previewTicketSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8"))); } catch { throw new ApiError(400, "PREVIEW_TICKET", "上传凭证无效"); }
  if (ticket.id !== id || ticket.actor !== user.id) throw new ApiError(403, "FORBIDDEN", "这不是你的上传凭证");
  if (existingPreview(db, id)) return { state: "complete" };
  if (ticket.expires <= now()) throw new ApiError(409, "PREVIEW_TICKET_EXPIRED", "请重新取上传凭证");
  if (!permissionFlags.freezeUploads) {
    const response = await fetch(signCos(config.videoStorage!, "HEAD", ticket.key, now()).url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (!response?.ok || response.headers.get("content-type") !== "video/mp4" || Number(response.headers.get("content-length")) !== ticket.bytes) throw new ApiError(409, "PREVIEW_OBJECT", "上传的片子大小或类型不符合要求");
    benchmarkRow(db, id, user);
    if (!benchmarkPreviewEnabled(config, user)) return { state: "disabled" };
    db.transaction(() => savePreview(db, ticket, ticket.key, now()))();
    return { state: "complete" };
  }
  const assertSource = () => {
    const { row, proof } = verifiedPreviewSource(db, user, id);
    if (!proof || proof.sha256 !== ticket.sha256) throw new ApiError(409, "BENCHMARK_PREVIEW_SOURCE", "对标来源要重新核对");
    return row;
  };
  const row = assertSource(), storage = config.videoStorage!;
  // This checksum comes from an independently verified copy, never from the uploader's ticket.
  const data = await uploadedBytes(storage, stagingKey(ticket.key), ticket.bytes, "video/mp4", now());
  if (!validMp4(data) || createHash("sha256").update(data).digest("hex") !== ticket.sha256)
    throw new ApiError(409, "BENCHMARK_PREVIEW_SOURCE", "上传的片子和核过的对标原片不一致");
  const finalKey = newVideoPreviewKey(row.first_group_id || "benchmark", now());
  await putVerified(storage, finalKey, data, data.length, "video/mp4", now());
  db.transaction(() => {
    assertSource();
    savePreview(db, ticket, finalKey, now());
  }).immediate();
  return { state: "complete" };
}

export function verifyBenchmarkPreviewSource(db: LedgerDatabase, user: UserRow, id: string, input: { source: string; sha256: string }, now: () => number) {
  const row = benchmarkRow(db, id, user);
  const sources = row.platform === "file" ? [id] : [row.dedup_key, row.share_url];
  if (!sources.includes(input.source)) throw new ApiError(409, "BENCHMARK_PREVIEW_SOURCE", "来源和这条对标对不上");
  db.transaction(() => {
    repository(db).preview.saveSource(id, previewSourceIdentity(row), input.sha256, user.id, now());
    audit(db, user, "verify_benchmark_preview_source", id, { sha256: input.sha256 }, now());
  })();
  return { ok: true };
}