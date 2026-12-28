import { PERF_ACTIONS, PERF_BRIDGES, PERF_PAGES, PERF_QUERY_BRIDGES, PERF_MAX_MS, perfWait, perfLong, addHistogram, safeDevice, safeVersion, perfMethod, serverTiming, splitTime, type PerfRow, type PerfDetail, type PerfBatch, type RequestInterval } from '../../shared/core/perf';
import { perfRoute } from '../../shared/core/perf-routes';
import { entryName } from '../../shared/web-build';
import { PERF_PENDING_KEY, restoreBatch, type PerfStorage } from './perf-pending';
import {ingestHostPerf} from './host-perf';
import {companyPaths} from '../app/company-navigation';
const FIVE_MINUTES = 300000;
type Input = Partial<PerfRow> & Pick<PerfRow, 'kind' | 'name' | 'page' | 'status'>;
type Identity = Omit<PerfBatch, 'id' | 'rows' | 'details'>;
const rowKey = (r: Partial<PerfRow>) => JSON.stringify([r.minute, r.kind, r.name, r.page, r.status, r.method || '', r.file, r.line]);
export class PerfBuffer {
    enabled = false;
    rows = new Map<string, PerfRow>();
    details: PerfDetail[] = [];
    queue: PerfBatch[] = [];
    lastUpload = -Infinity;
    private storage?: PerfStorage;
    private owner = '';
    private identity?: Identity;
    private pendingId?: string;
    private restoredPending = false;
    constructor(readonly now = Date.now) { }
    get needsReplay() { return this.queue.length > 0 || this.restoredPending; }
    clear() { this.rows.clear(); this.details = []; this.queue = []; this.pendingId = undefined; this.restoredPending = false; this.persist(); }
    attach(owner: string, storage?: PerfStorage) {
        if (owner === this.owner) return;
        this.rows.clear(); this.details = []; this.queue = []; this.lastUpload = -Infinity;
        this.identity = undefined; this.pendingId = undefined; this.restoredPending = false;
        this.owner = owner; this.storage = storage;
        try {
            const raw = storage?.getItem(PERF_PENDING_KEY);
            if (!raw || raw.length > 260000) return;
            const saved = JSON.parse(raw);
            if (saved.owner !== owner) { storage?.removeItem(PERF_PENDING_KEY); return; }
            if (Array.isArray(saved.batches)) this.queue = saved.batches.slice(-3).map(restoreBatch).filter((b: PerfBatch | undefined): b is PerfBatch => !!b);
            const pending = restoreBatch(saved.pending);
            if (pending) {
                for (const row of pending.rows) this.rows.set(rowKey(row), row);
                this.details = pending.details; this.pendingId = pending.id;
                this.identity = { deviceId: pending.deviceId, clientVersion: pending.clientVersion, webVersion: pending.webVersion, connection: pending.connection };
                this.restoredPending = this.rows.size > 0;
            }
            if (Number.isFinite(saved.lastUpload) && saved.lastUpload <= this.now()) this.lastUpload = saved.lastUpload;
        } catch { /* Private mode, quota and corrupt storage are all optional. */ }
    }
    private persist() {
        try { this.storage?.setItem(PERF_PENDING_KEY, JSON.stringify({ owner: this.owner, lastUpload: Number.isFinite(this.lastUpload) ? this.lastUpload : null, batches: this.queue, pending: this.identity && this.snapshot(this.identity) })); } catch { }
    }
    private snapshot(identity: Identity) {
        if (!this.rows.size) return;
        const batch = { id: this.pendingId ??= crypto.randomUUID(), ...identity, rows: [...this.rows.values()], details: this.details.slice() };
        while (new TextEncoder().encode(JSON.stringify(batch)).length > 60000) {
            if (batch.details.length) batch.details.pop(); else batch.rows.shift();
        }
        return batch;
    }
    private seal(identity: Identity) {
        const batch = this.snapshot(identity);
        if (!batch) return;
        this.rows.clear(); this.details = []; this.pendingId = undefined; this.restoredPending = false;
        this.queue.push(batch);
    }
    record(input: Input, ms: number) {
        if (!this.enabled || !Number.isFinite(ms) || ms < 0)
            return;
        if (ms > PERF_MAX_MS && ['api','page','action'].includes(input.kind) && !perfLong(input.kind,input.name)) {
            if (input.kind === 'api') this.record({kind:'error',name:perfRoute(input.name),page:input.page,status:'api-timeout'},0);
            return;
        }
        if (perfWait(input.kind,input.name)) { ms=0; input={...input,server:0,road:0,local:0}; }
        ms = Math.min(ms, 86400000);
        const at = input.last ?? this.now(), minute = Math.floor(at / 60000) * 60000;
        const key = rowKey({ ...input, minute });
        let row = this.rows.get(key);
        if (!row) {
            if (this.rows.size >= 160)
                return;
            row = { minute, kind: input.kind, name: input.name, page: input.page, status: input.status, method: input.method || '', count: 0, total: 0, max: 0, hist: [], bytes: 0, last: at, server: 0, road: 0, local: 0, ...(input.file ? { file: input.file, line: input.line } : {}) };
            this.rows.set(key, row);
        }
        row.count++;
        row.total += ms;
        row.max = Math.max(row.max, ms);
        row.last = at;
        row.server += input.server || 0;
        row.road += input.road || 0;
        row.local += input.local || 0;
        row.bytes += Number.isFinite(input.bytes)?Math.max(0,Math.min(1e12,Math.round(input.bytes!))):0;
        addHistogram(row.hist, ms);
        if (ms > 3000 && ['page', 'action', 'api'].includes(input.kind) && input.status !== '304' && this.details.length < 50)
            this.details.push({ at, kind: input.kind as PerfDetail['kind'], name: input.name, page: input.page, status: input.status, method: input.method || '', ms, server: input.server || 0, road: input.road || 0, local: input.local || 0 });
    }
    async flush(identity: Identity, send: (batch: PerfBatch) => Promise<boolean>) {
        if (!this.enabled) return;
        this.identity = identity;
        // Repeated hides update one unsealed snapshot, retaining minute
        // aggregation in memory. Persist synchronously before any await.
        if (this.now() - this.lastUpload < FIVE_MINUTES) { this.persist(); return; }
        // Drain an already-full retry queue before sealing more data. Its three
        // batches and the bounded live aggregate must not evict one another.
        if (this.queue.length < 3) this.seal(identity);
        this.persist();
        if (!this.queue.length)
            return;
        this.lastUpload = this.now();
        this.persist();
        const batch = this.queue[0];
        batch.connection = identity.connection;
        try {
            if (await send(batch) && this.enabled && this.queue[0] === batch)
                this.queue.shift();
        }
        catch { /* Background telemetry never changes the product UI. */ }
        this.persist();
    }
}
export const perfBuffer = new PerfBuffer();
const clock = () => performance.now();
let userId = '', deviceId = 'unknown', clientVersion = 'unknown', webVersion = 'unknown', currentPage = 'other-page';
let transport: ((batch: PerfBatch) => Promise<boolean>) | undefined;
let installed = false, firstReady = false, pageStart = 0, pageReady = false, pageSerial = 0, notReadyTimer: ReturnType<typeof setTimeout> | undefined;
let replayTimer: ReturnType<typeof setTimeout> | undefined;
let firstPaint: {
    end: number;
    page: string;
    at: number;
    split: ReturnType<typeof splitTime>;
} | undefined;
let requests: RequestInterval[] = [];
type Action = {
    name: string;
    page: string;
    start: number;
    pending: number;
    closed: boolean;
    done: boolean;
};
const actions = new Set<Action>();
const paint = (fn: () => void) => { let done = false; const run = () => { if (done)
    return; done = true; fn(); }; requestAnimationFrame(() => requestAnimationFrame(run)); setTimeout(run, document.hidden ? 50 : 1000); };
export function perfPage() { return currentPage; }
export function perfMetadata() { return { 'x-haomai-perf-device': deviceId, 'x-haomai-client-version': clientVersion, 'x-haomai-perf-page': currentPage }; }
export function configurePerf(value: {
    userId?: string;
    enabled?: boolean;
    deviceId?: string;
    clientVersion?: string;
}, send?: typeof transport) {
    if (value.userId && value.userId !== userId) {
        userId = value.userId;
        let storage: PerfStorage | undefined;
        try { storage = localStorage; } catch { }
        perfBuffer.attach(userId, storage);
    }
    if (value.deviceId)
        deviceId = safeDevice(value.deviceId);
    if (value.clientVersion)
        clientVersion = safeVersion(value.clientVersion);
    if (send)
        transport = send;
    if (value.enabled !== undefined) {
        // Every no-store API reply re-confirms "enabled"; only a real off→on switch may arm the page timer.
        const wasEnabled = perfBuffer.enabled;
        perfBuffer.enabled = !!value.enabled && !!userId;
        if (!perfBuffer.enabled) {
            perfBuffer.clear();
            requests = [];
            actions.clear();
            jankPending.length = 0;
            clearTimeout(jankTimer);
            clearTimeout(notReadyTimer);
            clearTimeout(replayTimer);
        }
        else if (!wasEnabled && !pageReady)
            armNotReady();
    }
    if (perfBuffer.enabled && perfBuffer.needsReplay && transport) {
        clearTimeout(replayTimer);
        replayTimer = setTimeout(() => void flushPerf(), Math.max(0, FIVE_MINUTES - (Date.now() - perfBuffer.lastUpload)));
    }
    recordAppOpen();
}
function recordAppOpen() { if (firstReady || !firstPaint || !perfBuffer.enabled)
    return; firstReady = true; perfBuffer.record({ kind: 'page', name: 'app-open', page: firstPaint.page, status: 'ok', last: firstPaint.at, ...firstPaint.split }, firstPaint.end); }
export function stopPerf() { configurePerf({ enabled: false }); perfBuffer.attach(''); userId = ''; }
// One page open yields at most one not-ready record.
let notReadySerial = -1;
function armNotReady() { clearTimeout(notReadyTimer); const serial = pageSerial; if (notReadySerial === serial)
    return; notReadyTimer = setTimeout(() => { if (perfBuffer.enabled && !pageReady && serial === pageSerial && notReadySerial !== serial) {
    notReadySerial = serial; perfBuffer.record({ kind: 'error', name: currentPage, page: currentPage, status: 'not-ready' }, clock() - pageStart);
} }, Math.max(0, 15000 - (clock() - pageStart))); }
// Clicking the nav item of the page already shown is not a new page open: no effect
// re-runs to call perfReady, so restarting here would only produce a false not-ready.
export function perfPageBegin(name: string) { if (!(PERF_PAGES as readonly string[]).includes(name))
    name = 'other-page'; if (name === currentPage)
    return; currentPage = name; pageStart = clock(); pageReady = false; pageSerial++; if (perfBuffer.enabled)
    armNotReady(); }
export function perfReady(name: string) {
    if (!(PERF_PAGES as readonly string[]).includes(name))
        return;
    if (currentPage !== name)
        perfPageBegin(name);
    if (pageReady)
        return;
    const serial = pageSerial;
    paint(() => {
        if (serial !== pageSerial || pageReady)
            return;
        pageReady = true;
        clearTimeout(notReadyTimer);
        const end = clock();
        perfBuffer.record({ kind: 'page', name, page: name, status: 'ok', ...splitTime(pageStart, end, requests) }, end - pageStart);
        // Capture the first actual page paint even before authentication. Only fixed
        // timing data is held; user typing time on the login form is not app-open.
        firstPaint ??= { end, page: name, at: Date.now(), split: splitTime(0, end, requests) };
        recordAppOpen();
    });
}
export function perfFramePage(page: string, v: Record<string, any>) {
    if (v.perfPageId === 'admin-perf')
        return 'admin-perf';
    if (page === 'Main' && ['submit', 'publish', 'remix', 'dedup'].includes(String(v.pmPageTab).split(':')[0]))
        return String(v.pmPageTab).split(':')[0];
    // The 复刻出片 tab is not a timed page; keep it out of the overview numbers.
    if ((page === 'Admin' || page === 'Leader' || page === 'Team') && v.pmPageTab === 'clone')
        return 'other-page';
    if (page === 'Admin')
        return v.pmPageTab === 'people' || location.pathname === companyPaths.people ? 'admin-people' : v.adminShowHot || v.pmPageTab === 'hot' ? 'admin-hot' : 'admin-overview';
    if (page === 'Leader')
        return v.pmPageTab === 'hot' ? 'leader-hot' : 'leader-overview';
    return ({ Main: 'workbench', Hot: 'hot', Data: 'data', Extract: 'extract', Team: 'team', Login: 'login', AdminSettings: 'admin-settings', Digital: 'digital', Make: 'remix' } as Record<string, string>)[page] || 'other-page';
}
function finishAction(a: Action) { if (!a.closed || a.pending || a.done)
    return; a.done = true; paint(() => { const end = clock(); perfBuffer.record({ kind: 'action', name: a.name, page: a.page, status: 'ok', ...splitTime(a.start, end, requests) }, end - a.start); actions.delete(a); }); }
function pendingAction(start: number) { const owners = [...actions].filter(a => !a.done && start - a.start <= 100); for (const a of owners)
    a.pending++; return () => { for (const a of owners) {
    a.pending--;
    finishAction(a);
} }; }
export function perfClick(name: string) { if (!perfBuffer.enabled)
    return; const a: Action = { name: (PERF_ACTIONS as readonly string[]).includes(name) ? name : 'other-button', page: currentPage, start: clock(), pending: 0, closed: false, done: false }; actions.add(a); setTimeout(() => { a.closed = true; finishAction(a); }, 100); }
export function beginPerfApi(raw: string, method = 'GET') {
    method=perfMethod(method);
    const name = perfRoute(raw), start = clock(), page = currentPage, doneAction = pendingAction(start);
    let done = false;
    // In-flight requests also participate in a paint's union. Finishing a page
    // while a background request is pending must not misclassify that wait as local.
    const interval = { start, end: Infinity, server: 0, headersAt: start };
    if (perfBuffer.enabled || !userId)
        requests.push(interval);
    requests = requests.filter(r => r.end > start - 3600000).slice(-5000);
    const complete = (response?: Response, bytes = 0, headersAt = clock(), responseEnd?: number, timeout = false) => {
        if (done)
            return;
        done = true;
        const end = clock(), networkEnd = Math.max(start, Math.min(end, responseEnd || end)), server = Math.min(networkEnd - start, serverTiming(response?.headers.get('Server-Timing') || null)), s = timeout ? 'timeout' : !response ? 'network' : response.status === 304 ? '304' : response.status >= 500 ? '5xx' : response.status >= 400 ? '4xx' : '200';
        Object.assign(interval, { end: networkEnd, server, headersAt });
        perfBuffer.record({ kind: 'api', name, page, status: s, method, server, road: Math.max(0, networkEnd - start - server), local: end - networkEnd, bytes }, end - start);
        if (end-start <= PERF_MAX_MS && (s === '5xx' || s === 'network' || s === 'timeout'))
            perfBuffer.record({ kind: 'error', name, page, status: s === 'timeout' ? 'api-timeout' : s === '5xx' ? 'api-5xx' : 'api-network' }, 0);
        doneAction();
    };
    return Object.assign(complete, { headers(response: Response, at: number) { interval.headersAt = at; interval.server = Math.min(at - start, serverTiming(response.headers.get('Server-Timing'))); } });
}
/** Only the three HTTP entry points call this; the upload uses raw fetch. */
export async function measuredFetch(url: string, init: RequestInit = {}) {
    const started = clock(), finish = beginPerfApi(url, init.method || 'GET');
    let response: Response;
    try {
        response = await fetch(url, { ...init, headers: { ...perfMetadata(), ...(init.headers as Record<string, string> || {}) } });
    }
    catch (e) {
        finish(undefined,0,clock(),undefined,init.signal?.aborted && init.signal.reason?.name === "TimeoutError");
        throw e;
    }
    const headersAt = clock(), length = Number(response.headers.get('content-length')) || 0;
    finish.headers(response, headersAt);
    const flag = response.headers.get('Cache-Control')?.includes('no-store') ? response.headers.get('x-haomai-perf-enabled') : null;
    if (flag === '0')
        configurePerf({ enabled: false });
    else if (flag === '1' && userId)
        configurePerf({ enabled: true });
    if (response.status === 304 || !response.ok)
        finish(response, length, headersAt);
    return new Proxy(response, { get(target, key) {
            const value = Reflect.get(target, key, target);
            if (['json', 'blob', 'arrayBuffer', 'text'].includes(String(key)))
                return async () => {
                    try {
                        const result = await Reflect.apply(value, target, []);
                        // Resource Timing separates body transfer from local JSON/blob processing.
                        // The URL is used only for this in-memory lookup; it never enters a record.
                        let networkEnd: number | undefined;
                        try {
                            const entry = performance.getEntriesByName(new URL(url, location.href).href, 'resource').at(-1) as PerformanceResourceTiming | undefined;
                            networkEnd = entry && entry.startTime >= started - 2 && entry.responseEnd >= headersAt ? entry.responseEnd : undefined;
                        }
                        catch { /* Timing support must not affect the HTTP result. */ }
                        finish(response, result instanceof Blob ? result.size : result instanceof ArrayBuffer ? result.byteLength : length, headersAt, networkEnd);
                        return result;
                    }
                    catch (e) {
                        const timeout=init.signal?.aborted && init.signal.reason?.name === "TimeoutError";
                        finish(timeout?undefined:response, length, headersAt,undefined,timeout);
                        throw e;
                    }
                };
            return typeof value === 'function' ? value.bind(target) : value;
        } });
}
const facades = new WeakMap<object, any>();
export function timedBridge<T extends object | undefined>(host: T): T {
    if (!host)
        return host;
    if (facades.has(host))
        return facades.get(host);
    const wrap = (object: any, prefix = ''): any => {
        // Reuse a wrapper only while the underlying member is the same one; if the
        // host member is swapped, wrap the new one so behaviour matches the host.
        const values = new Map<PropertyKey, { source: any; out: any }>();
        const cached = (key: PropertyKey, source: any) => { const hit = values.get(key); return hit && hit.source === source ? hit : undefined; };
        return new Proxy({}, { get(_target, key) {
                const value = Reflect.get(object, key, object);
                if (typeof key !== 'string')
                    return value;
                const path = prefix ? prefix + '.' + key : key;
                if (typeof value === 'function') {
                    if (!(PERF_BRIDGES as readonly string[]).includes(path))
                        return value.bind(object);
                    const hit = cached(key, value);
                    if (hit)
                        return hit.out;
                    const fn = (...args: any[]) => {
                        const start = clock(), page = currentPage, doneAction = pendingAction(start);
                        let ended = false;
                        const finish = (ok: boolean) => { if (ended)
                            return; ended = true; const ms = clock() - start; perfBuffer.record({ kind: 'bridge', name: path, page, status: ok ? 'ok' : 'fail' }, ms); if (!ok)
                            perfBuffer.record({ kind: 'error', name: path, page, status: 'bridge-fail' }, ms); doneAction(); };
                        const query = (PERF_QUERY_BRIDGES as readonly string[]).includes(path);
                        const failed = (v: any) => { if (query)
                            return false; try {
                            return v === false || v != null && typeof v === 'object' && (v.ok === false || v.success === false || !!v.error || ['failed', 'fail', 'error'].includes(v.status) || v.failed === true || Array.isArray(v.failed) && v.failed.length > 0);
                        }
                        catch {
                            return false;
                        } };
                        try {
                            const result: any = Reflect.apply(value, object, args);
                            if (result && typeof result.then === 'function') { // Observe the original promise, retaining its identity and rejection behavior.
                                result.then((v: any) => finish(!failed(v)), () => finish(false));
                                return result;
                            }
                            finish(!failed(result));
                            return result;
                        }
                        catch (error) {
                            finish(false);
                            throw error;
                        }
                    };
                    values.set(key, { source: value, out: fn });
                    return fn;
                }
                if (value && typeof value === 'object' && (PERF_BRIDGES as readonly string[]).some(n => n.startsWith(path + '.'))) {
                    const hit = cached(key, value);
                    if (hit)
                        return hit.out;
                    const out = wrap(value, path);
                    values.set(key, { source: value, out });
                    return out;
                }
                return value;
            }, has(_t, key) { return key in object; }, ownKeys() { return Reflect.ownKeys(object); }, getOwnPropertyDescriptor(_t, key) { const d = Reflect.getOwnPropertyDescriptor(object, key); return d ? { ...d, configurable: true } : undefined; } });
    };
    const proxy = wrap(host);
    facades.set(host, proxy);
    return proxy;
}
function connection(): PerfBatch['connection'] { const c = (navigator as any).connection; return { rtt: typeof c?.rtt === 'number' && Number.isFinite(c.rtt) ? Math.min(600000, Math.max(0, c.rtt)) : null, downlink: typeof c?.downlink === 'number' && Number.isFinite(c.downlink) ? Math.min(100000, Math.max(0, c.downlink)) : null, effectiveType: ['slow-2g', '2g', '3g', '4g'].includes(c?.effectiveType) ? c.effectiveType : '' }; }
let drainingHost:Promise<void>|undefined;
export function drainHostPerf():Promise<void>{
    if(drainingHost)return drainingHost;
    const host=typeof window==='undefined'?undefined:window.haomaiBridge?.perf,owner=userId;
    if(!perfBuffer.enabled||!owner||!host?.take)return Promise.resolve();
    return drainingHost=(async()=>{try{const records=await host.take();if(perfBuffer.enabled&&owner===userId)ingestHostPerf(perfBuffer,records,currentPage);}catch{/* Optional telemetry must not affect work. */}})().finally(()=>{drainingHost=undefined;});
}
export async function flushPerf() { flushJank(); await drainHostPerf(); if (!transport || !userId)
    return; await perfBuffer.flush({ deviceId, clientVersion, webVersion, connection: connection() }, transport); }
const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'DOMException']);
let jankTimer: ReturnType<typeof setTimeout> | undefined;
const jankPending: {
    start: number;
    end: number;
    page: string;
    name: string;
    status: string;
}[] = [];
function recordJank(entry: PerformanceEntry, type: string, name: string) {
    if (!perfBuffer.enabled)
        return;
    const start = entry.startTime, end = start + entry.duration;
    const same = jankPending.find(r => r.page === currentPage && r.start <= end && start <= r.end);
    if (same) {
        same.start = Math.min(start, same.start);
        same.end = Math.max(end, same.end);
        if (name)
            same.name = name;
        if (type === 'event')
            same.status = type;
    }
    else if (jankPending.length < 100)
        jankPending.push({ start, end, page: currentPage, name, status: type });
    clearTimeout(jankTimer);
    jankTimer = setTimeout(flushJank, 100);
}
function flushJank() { clearTimeout(jankTimer); for (const r of jankPending.splice(0))
    perfBuffer.record({ kind: 'jank', name: r.name, page: r.page, status: r.status }, r.end - r.start); }
export function recordScript(error: unknown, source?: string, line?: number) {
    // Error.name is filtered. Only our bundle location is extracted from stack
    // frames for rejected promises; neither message nor raw stack is retained.
    let name = 'UnknownError';
    try {
        if (error && typeof error === 'object' && errorNames.has((error as any).name))
            name = (error as any).name;
    }
    catch { }
    if (!source)
        try {
            const stack = typeof (error as any)?.stack === 'string' ? (error as any).stack : '';
            for (const frame of stack.split('\n').slice(1)) {
                const match = /(https?:\/\/[^\s)]+\/assets\/[A-Za-z][A-Za-z-]{0,30}-[A-Za-z0-9_-]{8}\.js):(\d+):\d+/.exec(frame);
                if (match && new URL(match[1]).origin === location.origin) {
                    source = match[1];
                    line = Number(match[2]);
                    break;
                }
            }
        }
        catch { }
    let file: string | undefined;
    try {
        const url = new URL(source || '', location.href);
        if (url.origin === location.origin && url.pathname.startsWith('/assets/')) {
            const n = url.pathname.split('/').pop()!;
            const known = [...document.scripts].some(s => s.src === url.href) || performance.getEntriesByName(url.href, 'resource').some(e => (e as PerformanceResourceTiming).initiatorType === 'script');
            if (known && /^(?:index|vendor|chunk)-[A-Za-z0-9_-]{8}\.js$/.test(n))
                file = n;
        }
    }
    catch { }
    perfBuffer.record({ kind: 'error', name, page: currentPage, status: 'script', ...(file ? { file, line: Number.isInteger(line) && line! > 0 ? Math.min(line!, 10000000) : 1 } : {}) }, 0);
}
export function installPerf() {
    if (installed)
        return;
    installed = true;
    try {
        deviceId = safeDevice(localStorage.getItem('haomai.perf-device'));
        if (deviceId === 'unknown') {
            deviceId = crypto.randomUUID();
            localStorage.setItem('haomai.perf-device', deviceId);
        }
    }
    catch {
        deviceId = crypto.randomUUID();
    }
    webVersion = safeVersion([...document.querySelectorAll<HTMLScriptElement>('script[type=module][src]')].map(s => entryName(s.src)).find(Boolean));
    document.addEventListener('click', e => { const target = e.target instanceof Element ? e.target.closest('button,[role=button],input[type=submit]') : null; if (target)
        perfClick(target.getAttribute('data-perf') || 'other-button'); }, true);
    // Both APIs keep normal browser error reporting intact.
    const previous = window.onerror;
    window.onerror = function (message, source, line, column, error) { recordScript(error, source, line); return previous?.call(this, message, source, line, column, error) ?? false; };
    window.addEventListener('unhandledrejection', e => recordScript(e.reason));
    for (const type of ['event', 'longtask'])
        try {
            const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) {
                if (entry.duration < 200)
                    continue;
                const target = (entry as any).target;
                const attr = target instanceof Element ? target.closest('[data-perf]')?.getAttribute('data-perf') : '';
                const name = (PERF_ACTIONS as readonly unknown[]).includes(attr) ? attr as string : '';
                recordJank(entry, type, name);
            } });
            observer.observe(type === 'event' ? { type, durationThreshold: 200, buffered: true } as PerformanceObserverInit : { type, buffered: true });
        }
        catch { /* Older webviews can still measure the other five classes. */ }
    setInterval(() => void drainHostPerf(), 30000);
    setInterval(() => void flushPerf(), FIVE_MINUTES);
    document.addEventListener('visibilitychange', () => { if (document.hidden)
        void flushPerf(); });
    window.addEventListener('pagehide', () => void flushPerf());
}
