import type { LedgerDatabase } from '../../db.js';
import type { Statement } from 'better-sqlite3';
import { PERF_MAX_MS, PERF_WAIT_OPERATIONS, perfWait, perfLong, percentile, type PerfRow, type PerfBatch } from '../../../shared/core/perf.js';
import { PERF_BRIDGE_LABELS } from '../../../shared/core/perf-labels.js';

const HOUR = 3600000, DAY = 24 * HOUR;
export type PerfIdentity = { userId: string; deviceId: string; clientVersion: string; webVersion: string; connection: PerfBatch['connection'] };
const emptyConnection = { rtt: null, downlink: null, effectiveType: '' };

// The table key already owns kind/name/page/time/identity. Store only statistics:
// [status, method, count, total, max, hist, bytes, last, server, road, local, file?, line?].
// Read the first delivery's object format too; migration 22 stays unchanged.
export function unpackPerfStats(text: string, key: { minute: number; kind: string; name: string; page: string }): PerfRow[] {
    return JSON.parse(text).map((s: any) => Array.isArray(s) ? {
        ...key, status: s[0], method: s[1], count: s[2], total: s[3], max: s[4], hist: s[5], bytes: s[6], last: s[7], server: s[8], road: s[9], local: s[10],
        ...(s[11] ? { file: s[11], line: s[12] } : {}),
    } : s);
}
function pack(rows: PerfRow[]) {
    return JSON.stringify(rows.map(s => [s.status, s.method, s.count, s.total, s.max, s.hist, s.bytes, s.last, s.server, s.road, s.local, ...(s.file ? [s.file, s.line] : [])]));
}
function merge(rows: PerfRow[], row: PerfRow) {
    const old = rows.find(s => s.status === row.status && s.method === row.method && s.file === row.file && s.line === row.line);
    if (!old) { rows.push({ ...row, hist: row.hist.map(([i, n]) => [i, n]) }); return rows; }
    old.count += row.count; old.total += row.total; old.max = Math.max(old.max, row.max);
    old.server += row.server; old.road += row.road; old.local += row.local; old.bytes += row.bytes; old.last = Math.max(old.last, row.last);
    for (const [i, n] of row.hist) { const b = old.hist.find(b => b[0] === i); if (b) b[1] += n; else old.hist.push([i, n]); }
    return rows;
}
function accumulator() { return { count: 0, total: 0, max: 0, server: 0, road: 0, local: 0, last: 0, hist: Array<number>(19).fill(0) }; }
type Accumulator = ReturnType<typeof accumulator>;
function add(a: Accumulator, r: PerfRow) {
    a.count += r.count; a.total += r.total; a.max = Math.max(a.max, r.max); a.last = Math.max(a.last, r.last);
    a.server += r.server; a.road += r.road; a.local += r.local;
    for (const [i, n] of r.hist) a.hist[i] += n;
}
function summary(a: Accumulator) {
    const hist: PerfRow['hist'] = [];
    a.hist.forEach((n, i) => { if (n) hist.push([i, n]); });
    // Histogram percentiles are bucket upper bounds, whereas max is an exact
    // sample. A 600ms sample lands in the 750ms bucket; cap that estimate at
    // the observed maximum (for hourly and daily rollups alike).
    return { count: a.count, total: a.total, max: a.max, server: a.server, road: a.road, local: a.local, last: a.last, p50: a.count ? Math.min(a.max,percentile(hist, .5)) : 0, p90: a.count ? Math.min(a.max,percentile(hist, .9)) : 0 };
}
type Group = { row: PerfRow; stats: Accumulator; devices: Set<string> };
function group(map: Map<string, Group>, key: string, row: PerfRow, device: string) {
    let g = map.get(key);
    if (!g) { g = { row, stats: accumulator(), devices: new Set() }; map.set(key, g); }
    add(g.stats, row); g.devices.add(device);
}
const grouped = (map: Map<string, Group>) => Array.from(map.values(), g => ({ ...g.row, ...summary(g.stats), devices: g.devices.size }));
const CLIENT_VERSION = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z.-]{1,40}))?$/;
/** Semantic order with prereleases before their release: 1.2.22-rc.4 < 1.2.22 < 1.2.23. Unparseable versions compare equal. */
export function compareClientVersions(a: string, b: string) {
    const x = CLIENT_VERSION.exec(a), y = CLIENT_VERSION.exec(b);
    if (!x || !y) return 0;
    for (let i = 1; i <= 3; i++) { const d = Number(x[i]) - Number(y[i]); if (d) return Math.sign(d); }
    if (!x[4] !== !y[4]) return x[4] ? -1 : 1;
    return x[4] ? Math.sign(x[4].localeCompare(y[4], 'en', { numeric: true })) : 0;
}
/** "Up to date" means the newest release in use; a tester on a prerelease never makes everyone else look old. */
export function latestReleaseVersion(versions: Iterable<string>) {
    let latest: string | undefined;
    for (const v of versions) { const m = CLIENT_VERSION.exec(v); if (m && !m[4] && (!latest || compareClientVersions(v, latest) > 0)) latest = v; }
    return latest;
}

export class PerfStore {
    pending: { identity: PerfIdentity; row: PerfRow }[] = [];
    lastCleanup = 0;
    private statements = new Map<string, Statement>();
    constructor(readonly db: LedgerDatabase, readonly now: () => number) { }
    private sql(text: string) { let s = this.statements.get(text); if (!s) { s = this.db.prepare(text); this.statements.set(text, s); } return s; }
    enqueue(identity: PerfIdentity, row: PerfRow) { if (this.pending.length < 10000) this.pending.push({ identity, row }); }
    ingest(userId: string, batch: PerfBatch) {
        const now = this.now();
        if (batch.rows.some(r => r.minute < now - 30 * DAY || r.minute > now + 300000 || r.minute % 60000 !== 0 || r.last < r.minute || r.last > r.minute + 60000) || batch.details.some(d => d.at < now - 30 * DAY || d.at > now + 300000)) return false;
        this.db.transaction(() => {
            const inserted = this.sql('INSERT OR IGNORE INTO perf_batches(id,user_id,at) VALUES(?,?,?)').run(batch.id, userId, now);
            if (!inserted.changes) return;
            const identity = { ...batch, userId };
            for (const row of batch.rows) this.write(identity, row);
            for (const detail of batch.details.filter(d=>d.ms<=PERF_MAX_MS || perfLong(d.kind,d.name))) this.sql('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)').run(detail.at, userId, batch.deviceId, batch.clientVersion, batch.webVersion, JSON.stringify(detail));
        })();
        return true;
    }
    write(identity: PerfIdentity, row: PerfRow) {
        const now = this.now();
        if (row.minute < now - 30 * DAY) return;
        // API has no per-person/device report; server has no client dimensions at all.
        const server = row.kind === 'server', anonymous = server || row.kind === 'api';
        const i = anonymous ? { ...identity, userId: '', deviceId: '', ...(server ? { clientVersion: '', webVersion: '' } : {}), connection: emptyConnection } : identity;
        const r = server ? { ...row, page: 'other-page' } : row;
        const hour = Math.floor(r.minute / HOUR) * HOUR, key = [hour, i.userId, i.deviceId, i.clientVersion, i.webVersion, r.kind, r.name, r.page];
        if (r.minute >= now - 3 * DAY) {
            const old = this.sql('SELECT stats_json,connection_json FROM perf_hours WHERE hour=? AND user_id=? AND device_id=? AND client_version=? AND web_version=? AND kind=? AND name=? AND page=?').get(...key) as any;
            const rows = old ? unpackPerfStats(old.stats_json, r) : [];
            let latest = 0; for (const s of rows) latest = Math.max(latest, s.last);
            this.sql('INSERT INTO perf_hours VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(hour,user_id,device_id,client_version,web_version,kind,name,page) DO UPDATE SET stats_json=excluded.stats_json,connection_json=excluded.connection_json').run(...key, pack(merge(rows, r)), old && latest > r.last ? old.connection_json : JSON.stringify(i.connection));
        }
        const day = Math.floor((r.minute + 8 * HOUR) / DAY) * DAY - 8 * HOUR, dayKey = [day, ...key.slice(1)];
        const daily = this.sql('SELECT stats_json FROM perf_days WHERE day=? AND user_id=? AND device_id=? AND client_version=? AND web_version=? AND kind=? AND name=? AND page=?').get(...dayKey) as any;
        // Admit late records directly into daily totals, without recreating expired hours.
        this.sql('INSERT INTO perf_days VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(day,user_id,device_id,client_version,web_version,kind,name,page) DO UPDATE SET stats_json=excluded.stats_json').run(...dayKey, pack(merge(daily ? unpackPerfStats(daily.stats_json, r) : [], r)));
    }
    flush() {
        const rows = this.pending.splice(0);
        if (rows.length) this.db.transaction(() => { for (const { identity, row } of rows) this.write(identity, row); })();
        if (this.now() - this.lastCleanup >= DAY) this.cleanup();
    }
    cleanup() {
        this.lastCleanup = this.now();
        this.db.transaction(() => {
            this.sql('DELETE FROM perf_hours WHERE hour<?').run(this.now() - 3 * DAY);
            this.sql('DELETE FROM perf_days WHERE day<?').run(this.now() - 30 * DAY);
            this.sql('DELETE FROM perf_details WHERE at<?').run(this.now() - 30 * DAY);
            this.sql('DELETE FROM perf_batches WHERE at<?').run(this.now() - 3 * DAY);
        })();
    }
    report(range: 'today' | 'week') {
        this.flush();
        const now = this.now(), today = Math.floor((now + 8 * HOUR) / DAY) * DAY - 8 * HOUR, start = range === 'today' ? today : today - 6 * DAY;
        const page = accumulator(), action = accumulator(), jank = accumulator();
        let waitingCount=0;
        const longBridges=new Map<string, Group>();
        const hosts=new Map<string,Group>(),stalls=new Map<string,Group>();
        const top = new Map<string, Group>(), errors = new Map<string, Group>(), bridges = new Map<string, Group>(), issues = new Map<string, Group>();
        const pcs = new Map<string, { userId: string; deviceId: string; stats: Accumulator; last: number; clientVersion: string; webVersion: string; rtt: number | null }>();
        let last: number | null = null;
        // Stream only reportable kinds once. No flattened array, array copies per
        // group, repeated per-device scans, or unbounded spread arguments.
        const table = range === 'week' ? 'perf_days' : 'perf_hours', time = range === 'week' ? 'day' : 'hour';
        for (const record of this.sql(`SELECT ${time} t,user_id,device_id,client_version,web_version,kind,name,page,stats_json FROM ${table} WHERE ${time}>=? AND ${time}<=? AND kind NOT IN ('api','server')`).iterate(start, now) as Iterable<any>) {
            const device = JSON.stringify([record.user_id, record.device_id]);
            let pc = pcs.get(device);
            if (!pc) { pc = { userId: record.user_id, deviceId: record.device_id, stats: accumulator(), last: 0, clientVersion: record.client_version, webVersion: record.web_version, rtt: null }; pcs.set(device, pc); }
            for (const r of unpackPerfStats(record.stats_json, { minute: record.t, kind: record.kind, name: record.name, page: record.page })) {
                last = Math.max(last || 0, r.last);
                if (r.last >= pc.last) { pc.last = r.last; pc.clientVersion = record.client_version; pc.webVersion = record.web_version; }
                if (r.kind === 'page') { if (r.name !== 'app-open') { add(page, r); add(pc.stats, r); } }
                if (r.kind === 'action' && !perfWait(r.kind,r.name) && !perfLong(r.kind,r.name)) add(action, r);
                if (r.kind === 'jank') add(jank, r);
                if(r.kind==='host')group(hosts,r.name,r,device);
                if(r.kind==='stall')group(stalls,r.name,r,device);
                if ((r.kind === 'page' || r.kind === 'action') && !perfWait(r.kind,r.name) && !perfLong(r.kind,r.name)) group(top, JSON.stringify([r.kind, r.name, r.page]), r, device);
                if (r.kind === 'error') {
                    group(errors, JSON.stringify([r.status, r.name, r.page, r.file, r.line]), r, device);
                    if (r.status === 'script' || r.status === 'not-ready') group(issues, JSON.stringify([r.status, r.page]), r, device);
                }
                if (r.kind === 'bridge' && perfWait(r.kind,r.name)) { waitingCount+=r.count; continue; }
                if (r.kind === 'bridge') {
                    const name = PERF_BRIDGE_LABELS[r.name] ? r.name : 'other-bridge';
                    group(perfLong(r.kind,r.name)?longBridges:bridges, name, name === r.name ? r : { ...r, name }, device);
                }
            }
        }
        // Only the most recent retained hour per computer is needed for network
        // metadata. Weekly page percentiles still include all seven daily totals.
        const latest = this.sql(`WITH latest AS (SELECT user_id,device_id,MAX(hour) hour FROM perf_hours WHERE hour>=? AND hour<=? AND kind NOT IN ('api','server') GROUP BY user_id,device_id)
            SELECT h.* FROM perf_hours h JOIN latest l ON h.hour=l.hour AND h.user_id=l.user_id AND h.device_id=l.device_id WHERE h.kind NOT IN ('api','server')`);
        const metaTimes = new Map<string, number>();
        for (const r of latest.iterate(Math.max(start, now - 3 * DAY), now) as Iterable<any>) {
            const id = JSON.stringify([r.user_id, r.device_id]), pc = pcs.get(id);
            if (!pc) continue;
            let at = 0; for (const s of unpackPerfStats(r.stats_json, { minute: r.hour, kind: r.kind, name: r.name, page: r.page })) at = Math.max(at, s.last);
            if (at >= (metaTimes.get(id) || 0)) { metaTimes.set(id, at); pc.rtt = JSON.parse(r.connection_json).rtt; }
        }
        const versions = this.sql("SELECT client_version,web_version,MIN(day) first FROM perf_days WHERE kind='page' GROUP BY client_version,web_version").all() as any[];
        const clientFirst = new Map<string, number>(), webFirst = new Map<string, number>();
        for (const v of versions) {
            if (v.client_version && v.client_version !== 'unknown') clientFirst.set(v.client_version, Math.min(clientFirst.get(v.client_version) ?? Infinity, v.first));
            if (v.web_version && v.web_version !== 'unknown') webFirst.set(v.web_version, Math.min(webFirst.get(v.web_version) ?? Infinity, v.first));
        }
        const latestClient = latestReleaseVersion(clientFirst.keys());
        let firstWebDay = Infinity; for (const first of webFirst.values()) firstWebDay = Math.min(firstWebDay, first);
        const days = Array.from({ length: 7 }, (_, i) => ({ day: today - (6 - i) * DAY, stats: accumulator() }));
        const byDay = new Map(days.map(d => [d.day, d.stats]));
        for (const r of this.sql("SELECT day,kind,name,page,stats_json FROM perf_days WHERE day>=? AND day<=? AND kind='page' AND name<>'app-open'").iterate(today - 6 * DAY, now) as Iterable<any>) {
            const stats = byDay.get(r.day); if (stats) for (const s of unpackPerfStats(r.stats_json, { minute: r.day, kind: r.kind, name: r.name, page: r.page })) add(stats, s);
        }
        const users = new Map((this.sql('SELECT id,name FROM users').all() as any[]).map(u => [u.id, u.name]));
        const overall = summary(page);
        const devices = Array.from(pcs.values(), pc => {
            const stats = summary(pc.stats), ratio = overall.p90 ? stats.p90 / overall.p90 : 0;
            return { deviceId: pc.deviceId, userId: pc.userId, userName: users.get(pc.userId) || '未登录', ...stats, rtt: pc.rtt, clientVersion: pc.clientVersion, slow: ratio > 1.5, ratio, old: !!latestClient && CLIENT_VERSION.test(pc.clientVersion) && compareClientVersions(pc.clientVersion, latestClient) < 0 };
        }).sort((a, b) => Number(b.slow || b.old) - Number(a.slow || a.old) || b.p90 - a.p90 || a.userId.localeCompare(b.userId) || a.deviceId.localeCompare(b.deviceId));
        const numberByUser = new Map<string, number>();
        for (const d of devices) { const n = (numberByUser.get(d.userId) || 0) + 1; numberByUser.set(d.userId, n); Object.assign(d, { computerName: d.userName + '的电脑' + (n > 1 ? ' ' + n : '') }); }
        const ranked = grouped(top).sort((a, b) => b.total - a.total).slice(0, 5), issue = grouped(issues).sort((a, b) => b.count - a.count)[0];
        const first = ranked[0], base = first?.total || 1;
        const insight = issue ? { template: issue.status, page: issue.page, count: issue.count, name: issue.name } : first ? { template: first.road / base >= .6 ? 'road' : first.server / base >= .4 ? 'server' : first.local / base >= .5 ? 'local' : 'mixed', name: first.name, page: first.page, count: first.count } : { template: 'empty', name: '', page: '', count: 0 };
        const details = (this.sql(`SELECT * FROM perf_details WHERE at>=? AND at<=? AND json_extract(data_json,'$.ms')>5000 AND json_extract(data_json,'$.ms')<=600000
            AND NOT (json_extract(data_json,'$.kind')='action' AND json_extract(data_json,'$.name') IN (${PERF_WAIT_OPERATIONS.map(()=>'?').join(',')}))
            ORDER BY at DESC LIMIT 8`).all(start, now, ...PERF_WAIT_OPERATIONS) as any[]).map(r => ({ ...JSON.parse(r.data_json), deviceId: r.device_id }));
        return {
            hosts:grouped(hosts).sort((a,b)=>b.total-a.total),stalls:grouped(stalls).sort((a,b)=>b.max-a.max),
            range, now, waitingCount, longBridges: grouped(longBridges).sort((a,b)=>b.total-a.total), devicesInUse: pcs.size, last, page: overall, action: summary(action), jank: summary(jank), insight, top: ranked,
            errors: grouped(errors).sort((a, b) => b.count - a.count).slice(0, 8), bridges: grouped(bridges).sort((a, b) => b.total - a.total),
            days: days.map(d => ({ day: d.day, ...summary(d.stats), versions: [
                ...Array.from(clientFirst, ([v, first]) => first === d.day ? '换了 ' + v : '').filter(Boolean),
                ...(d.day > firstWebDay && Array.from(webFirst.values()).includes(d.day) ? ['网页更新'] : []),
            ] })), devices, details,
        };
    }
}
