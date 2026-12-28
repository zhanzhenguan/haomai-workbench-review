import { PERF_ACTIONS, PERF_BRIDGES, PERF_PAGES, safeDevice, safeVersion, type PerfBatch, type PerfRow, type PerfDetail } from '../../shared/core/perf';
import { PERF_ROUTES } from '../../shared/core/perf-routes';
import {HOST_PERF_NAMES} from '../../shared/core/host-perf-names';

export const PERF_PENDING_KEY = 'haomai.perf-pending';
export type PerfStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const scripts = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'DOMException', 'UnknownError'];
const includes = (list: readonly string[], value: unknown) => typeof value === 'string' && list.includes(value);
const number = (n: unknown, max = 86400000): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max;
const stamp = (n: unknown): n is number => number(n, Number.MAX_SAFE_INTEGER) && Number.isInteger(n);

// Storage is an untrusted boundary too. Rebuild records from the same fixed
// vocabulary; never replay arbitrary properties or text from localStorage.
function common(v: any) {
    if (!v || !includes(PERF_PAGES, v.page) || !includes(['', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], v.method)) return;
    const statuses: Record<string, string[]> = { page: ['ok', 'fail'], action: ['ok', 'fail'], bridge: ['ok', 'fail'], api: ['200', '304', '4xx', '5xx', 'network', 'timeout'], jank: ['event', 'longtask'], error: ['api-5xx', 'api-network', 'api-timeout', 'bridge-fail', 'script', 'not-ready'] };
    statuses.host=['ok','fail'];statuses.stall=['ok','fail'];
    if (!statuses[v.kind]?.includes(v.status) || ![v.server, v.road, v.local].every(n => number(n))) return;
    const names = v.kind==='host'||v.kind==='stall'?HOST_PERF_NAMES:v.kind === 'page' ? PERF_PAGES : v.kind === 'action' ? PERF_ACTIONS : v.kind === 'bridge' ? PERF_BRIDGES : v.kind === 'api' ? PERF_ROUTES : v.kind === 'jank' ? ['', ...PERF_ACTIONS] : v.status === 'script' ? scripts : v.status === 'not-ready' ? PERF_PAGES : v.status === 'bridge-fail' ? PERF_BRIDGES : PERF_ROUTES;
    if (!includes(names, v.name)) return;
    return { kind: v.kind, name: v.name as string, page: v.page as string, status: v.status as string, method: v.method as string, server: v.server as number, road: v.road as number, local: v.local as number };
}
function row(v: any): PerfRow | undefined {
    const c = common(v);
    if (!c || !stamp(v.minute) || !stamp(v.last) || !Number.isInteger(v.count) || v.count < 1 || v.count > 1e6 || !number(v.total, 1e12) || !number(v.max) || v.max > v.total || !stamp(v.bytes) || v.bytes > 1e12 || !Array.isArray(v.hist) || v.hist.length > 19) return;
    const hist: PerfRow['hist'] = []; let count = 0;
    for (const h of v.hist) {
        if (!Array.isArray(h) || h.length !== 2 || !Number.isInteger(h[0]) || h[0] < 0 || h[0] > 18 || !Number.isInteger(h[1]) || h[1] < 1 || h[1] > 1e6 || hist.some(p => p[0] === h[0])) return;
        hist.push([h[0], h[1]]); count += h[1];
    }
    if (count !== v.count) return;
    const result: PerfRow = { ...c, minute: v.minute, last: v.last, count: v.count, total: v.total, max: v.max, bytes: v.bytes, hist };
    if (v.file !== undefined || v.line !== undefined) {
        if (v.kind !== 'error' || v.status !== 'script' || typeof v.file !== 'string' || !/^(?:index|vendor|chunk)-[A-Za-z0-9_-]{8}\.js$/.test(v.file) || !Number.isInteger(v.line) || v.line < 1 || v.line > 1e7) return;
        result.file = v.file; result.line = v.line;
    }
    return result;
}
function detail(v: any): PerfDetail | undefined {
    const c = common(v);
    if (!c || !['page', 'action', 'api'].includes(v.kind) || !stamp(v.at) || !number(v.ms) || v.ms <= 3000 || v.status === '304') return;
    return { ...c, at: v.at, ms: v.ms };
}
export function restoreBatch(v: any): PerfBatch | undefined {
    if (!v || typeof v.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.id) || safeDevice(v.deviceId) !== v.deviceId || safeVersion(v.clientVersion) !== v.clientVersion || safeVersion(v.webVersion) !== v.webVersion || !Array.isArray(v.rows) || v.rows.length > 160 || !Array.isArray(v.details) || v.details.length > 50) return;
    const rows = v.rows.map(row), details = v.details.map(detail), c = v.connection;
    if (rows.some((r: unknown) => !r) || details.some((r: unknown) => !r) || !c || !(c.rtt === null || number(c.rtt, 600000)) || !(c.downlink === null || number(c.downlink, 100000)) || !includes(['', 'slow-2g', '2g', '3g', '4g'], c.effectiveType)) return;
    const batch: PerfBatch = { id: v.id, deviceId: v.deviceId, clientVersion: v.clientVersion, webVersion: v.webVersion, rows, details, connection: { rtt: c.rtt, downlink: c.downlink, effectiveType: c.effectiveType } };
    return new TextEncoder().encode(JSON.stringify(batch)).length <= 60000 ? batch : undefined;
}
