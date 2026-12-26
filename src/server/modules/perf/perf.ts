import { PerfStore } from './perf-store.js';
import {HOST_PERF_NAMES} from '../../../shared/core/host-perf-names.js';
export { PerfStore } from './perf-store.js';
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { LedgerDatabase } from '../../db.js';
import { PERF_ACTIONS, PERF_BRIDGES, PERF_PAGES, addHistogram, safeDevice, safeVersion, perfMethod, type PerfRow, type PerfBatch } from '../../../shared/core/perf.js';
import { PERF_ROUTES, perfRoute } from '../../../shared/core/perf-routes.js';
const HOUR = 3600000, DAY = 24 * HOUR;
const number = z.number().finite().nonnegative().max(86400000), stamp = z.number().int().nonnegative();
const status = z.enum(['200', '304', '4xx', '5xx', 'network', 'timeout', 'ok', 'fail', 'event', 'longtask', 'api-5xx', 'api-network', 'api-timeout', 'bridge-fail', 'script', 'not-ready']);
const scriptNames = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'DOMException', 'UnknownError'];
const common = { name: z.string().max(160), page: z.enum(PERF_PAGES), status, method: z.enum(['', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']), server: number, road: number, local: number };
function allowedName(kind: string, name: string, s: string) {
    if(kind==='host'||kind==='stall')return (HOST_PERF_NAMES as readonly string[]).includes(name);
    if (kind === 'page')
        return (PERF_PAGES as readonly string[]).includes(name);
    if (kind === 'action')
        return (PERF_ACTIONS as readonly string[]).includes(name);
    if (kind === 'bridge')
        return (PERF_BRIDGES as readonly string[]).includes(name);
    if (kind === 'api' || kind === 'server')
        return (PERF_ROUTES as readonly string[]).includes(name);
    if (kind === 'jank')
        return name === '' || (PERF_ACTIONS as readonly string[]).includes(name);
    return s === 'script' ? scriptNames.includes(name) : s === 'not-ready' ? (PERF_PAGES as readonly string[]).includes(name) : s === 'bridge-fail' ? (PERF_BRIDGES as readonly string[]).includes(name) : ['api-5xx', 'api-network', 'api-timeout'].includes(s) && (PERF_ROUTES as readonly string[]).includes(name);
}
export const perfBatchSchema = z.object({
    id: z.string().uuid(), deviceId: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/), clientVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), webVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
    connection: z.object({ rtt: z.number().finite().min(0).max(600000).nullable(), downlink: z.number().finite().min(0).max(100000).nullable(), effectiveType: z.enum(['', 'slow-2g', '2g', '3g', '4g']) }).strict(),
    rows: z.array(z.object({ ...common, minute: stamp, kind: z.enum(['page', 'action', 'jank', 'api', 'bridge', 'error', 'host', 'stall']), count: z.number().int().min(1).max(1000000), total: z.number().finite().nonnegative().max(1e12), max: number, hist: z.array(z.tuple([z.number().int().min(0).max(18), z.number().int().min(1).max(1000000)])).max(19), bytes: z.number().int().nonnegative().max(1e12), last: stamp, file: z.string().regex(/^(?:index|vendor|chunk)-[A-Za-z0-9_-]{8}\.js$/).optional(), line: z.number().int().min(1).max(10000000).optional() }).strict().superRefine((r, c) => {
        if (!allowedName(r.kind, r.name, r.status))
            c.addIssue({ code: 'custom', message: 'Unknown performance name' });
        const expected = r.kind === 'error' ? ['api-5xx', 'api-network', 'api-timeout', 'bridge-fail', 'script', 'not-ready'] : r.kind === 'api' ? ['200', '304', '4xx', '5xx', 'network', 'timeout'] : r.kind === 'jank' ? ['event', 'longtask'] : ['ok', 'fail'];
        if (!expected.includes(r.status) || r.hist.reduce((n, x) => n + x[1], 0) !== r.count || new Set(r.hist.map(x => x[0])).size !== r.hist.length || r.max > r.total || r.kind !== 'error' && (r.file !== undefined || r.line !== undefined) || r.status !== 'script' && (r.file !== undefined || r.line !== undefined))
            c.addIssue({ code: 'custom', message: 'Invalid performance aggregate' });
    })).max(160),
    details: z.array(z.object({ ...common, at: stamp, kind: z.enum(['page', 'action', 'api']), ms: number }).strict().refine(r => r.ms > 3000 && r.status !== '304' && allowedName(r.kind, r.name, r.status), 'Invalid performance detail')).max(50),
}).strict();
const enabledCache = new WeakMap<LedgerDatabase, {revision:number;enabled:boolean}>();
export function perfEnabled(db: LedgerDatabase) {
    const revision=(db.prepare('SELECT revision FROM workspace_input_revision WHERE id=1').get() as {revision:number}).revision;
    const cached=enabledCache.get(db);
    if(!db.inTransaction&&cached?.revision===revision)return cached.enabled;
    const enabled=(db.prepare("SELECT value_json FROM settings WHERE key='perf_enabled'").get() as any)?.value_json !== 'false';
    // Keep the revision read BEFORE the setting: never absorb a concurrent write.
    // Uncommitted reads must not survive a rollback that reuses the revision.
    if(!db.inTransaction)enabledCache.set(db,{revision,enabled});
    return enabled;
}
export function setPerfEnabled(db: LedgerDatabase, enabled: boolean, at: number) {
    db.prepare("INSERT INTO settings VALUES('perf_enabled',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(JSON.stringify(enabled), at);
    enabledCache.delete(db);
}
const emptyConnection = { rtt: null, downlink: null, effectiveType: '' };
export function installPerfHooks(app: FastifyInstance, db: LedgerDatabase, now: () => number, webBuild: () => string) {
    const store = new PerfStore(db, now), starts = new WeakMap<FastifyRequest, number>();
    let closing = false;
    app.addHook('onRequest', async (req) => { if (req.url.startsWith('/api/'))
        starts.set(req, performance.now()); });
    app.addHook('onSend', async (req, reply, payload) => {
        const start = starts.get(req);
        if (start === undefined)
            return payload;
        const ms = Math.max(0, performance.now() - start);
        reply.header('Server-Timing', 'app;dur=' + ms.toFixed(2));
        const enabled = perfEnabled(db);
        reply.header('x-haomai-perf-enabled', enabled ? '1' : '0');
        if (req.routeOptions.url !== '/api/perf' && enabled) {
            const at = now(), s = reply.statusCode >= 500 ? '5xx' : reply.statusCode >= 400 ? '4xx' : reply.statusCode === 304 ? '304' : '200';
            const hist: PerfRow['hist'] = [];
            addHistogram(hist, ms);
            const page = String(req.headers['x-haomai-perf-page'] || '');
            store.enqueue({ userId: req.auth?.user.id || '', deviceId: safeDevice(req.auth?.session.device_id || req.headers['x-haomai-perf-device']), clientVersion: safeVersion(req.headers['x-haomai-client-version']), webVersion: safeVersion(webBuild()), connection: emptyConnection }, { minute: Math.floor(at / 60000) * 60000, kind: 'server', name: perfRoute(req.routeOptions.url || ''), page: (PERF_PAGES as readonly string[]).includes(page) ? page : 'other-page', status: s, method: perfMethod(req.method), count: 1, total: ms, max: ms, hist, bytes: 0, last: at, server: ms, road: 0, local: 0 });
            if (closing)
                store.flush();
        }
        return payload;
    });
    const timer = setInterval(() => store.flush(), 60000);
    timer.unref();
    // onClose owners may close SQLite before earlier registered hooks run.
    // Flush before shutdown, then flush draining replies while SQLite is open.
    app.addHook('preClose', async () => { closing = true; clearInterval(timer); store.flush(); });
    return store;
}
type Guard = (req: FastifyRequest) => Promise<void>;
export function registerPerf(app: FastifyInstance, store: PerfStore, dataDir: string, auth: Guard, admin: Guard) {
    app.post('/api/perf', { preHandler: auth, bodyLimit: 65536 }, async (req, reply) => { if (!perfEnabled(store.db))
        return reply.code(204).send(); const batch = perfBatchSchema.parse(req.body); if (!store.ingest(req.auth!.user.id, batch))
        return reply.code(400).send({ code: 'PERF_TIME', message: '记录时间不合适' }); return reply.code(204).send(); });
    app.get('/api/admin/perf', { preHandler: admin }, async (req) => store.report(z.enum(['today', 'week']).parse((req.query as any)?.range || 'today')));
    app.get('/api/admin/perf-settings', { preHandler: admin }, async () => ({ enabled: perfEnabled(store.db) }));
    app.put('/api/admin/perf-settings', { preHandler: admin }, async (req) => { const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body); setPerfEnabled(store.db, enabled, store.now()); if (!enabled)
        store.pending = []; return { enabled }; });
    app.get('/api/admin/backup-status', { preHandler: admin }, async () => readBackupStatus(dataDir, store.now()));
}
function timestamp(v: unknown) { if (typeof v !== 'string' && typeof v !== 'number')
    return null; const n = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(n) && n > 0 && n < 4102444800000 ? n : null; }
function count(v: unknown) { return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 1e15 ? v : null; }
export async function readBackupStatus(dataDir: string, now: number) {
    try {
        const text = await readFile(join(dataDir, 'offsite-backup-status.json'), 'utf8');
        if (text.length > 65536)
            return { state: 'missing' };
        const d = JSON.parse(text);
        if (!d || typeof d !== 'object' || typeof d.ok !== 'boolean' || !timestamp(d.at) || (d.ok && !timestamp(d.finishedAt)))
            return { state: 'missing' };
        // Only booleans, bounded counts and parsed timestamps leave this boundary.
        // Raw error, backup/sqlite paths, object keys and arbitrary metadata never do.
        const finishedAt = timestamp(d.finishedAt) || timestamp(d.at)!, at = timestamp(d.at)!, createdAt = timestamp(d.createdAt);
        const error = typeof d.error === 'string' ? d.error : '';
        const reason = /timeout|network|connect|bucket|cos|s3|dns|socket|ECONN/i.test(error) ? '存储桶连不上' : /space|ENOSPC|disk/i.test(error) ? '备份空间不够' : /sqlite|database|integrity/i.test(error) ? '数据库没备好' : /permission|denied|auth|credential|403/i.test(error) ? '备份权限没通过' : '备份没完成';
        return { state: !d.ok ? 'error' : now - finishedAt > 26 * HOUR ? 'stale' : 'ok', at, finishedAt, createdAt, previousSuccessAt: !d.ok && createdAt && createdAt < at ? createdAt : null, gzBytes: count(d.gzBytes), mediaUploaded: count(d.mediaUploaded), mediaTotal: count(d.mediaTotal), keptSets: count(d.keptSets), days: Math.max(1, Math.floor((now - finishedAt) / DAY)), reason: !d.ok ? reason : null };
    }
    catch {
        return { state: 'missing' };
    }
}
