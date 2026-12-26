// The review probe's exact 122 aggregates per device/hour. Visual mode changes
// only timing/version values and names synthetic colleagues for screenshots.
import { randomUUID } from 'node:crypto';
import { PerfStore, type PerfIdentity } from '../../src/server/modules/perf/perf-store';
import { PERF_PAGES, PERF_ACTIONS, PERF_BRIDGES, addHistogram, type PerfRow } from '../../src/shared/core/perf';
import { PERF_ROUTES } from '../../src/shared/core/perf-routes';
const DAY = 86400000, HOUR = 3600000;
export const SCALE_NOW = Date.UTC(2026, 10, 6, 4);
export function seedPerfScale(store: PerfStore, devices = 30, hours = 12, days = 7, visual = false, retainedExtras = false) {
    const now = store.now(), db = store.db, pages = PERF_PAGES.filter(p => p !== 'app-open').slice(0, 10), routes = PERF_ROUTES.slice(1, 16), actions = PERF_ACTIONS.slice(0, 10), bridges = PERF_BRIDGES.slice(0, 10);
    const detail = db.prepare('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)');
    const batch = db.prepare('INSERT INTO perf_batches(id,user_id,at) VALUES(?,?,?)');
    let writes = 0;
    db.transaction(() => {
        if (visual) db.prepare('INSERT OR IGNORE INTO groups(id,name,created_at) VALUES(?,?,?)').run('scale-group', '规模夹具组', now);
        for (let k = 0; k < devices; k++) if (visual) {
            const user = k < 2 ? 0 : k;
            db.prepare('INSERT OR IGNORE INTO users(id,name,phone,role,password_hash,created_at,updated_at,group_id,must_change_password) VALUES(?,?,?,?,?,?,?,?,0)').run('scale-u' + user, '同事' + (user + 1), '139' + String(user).padStart(8, '0'), 'member', 'fixture-only', now, now, 'scale-group');
        }
        for (let d = 0; d < days; d++) for (let h = 0; h < hours; h++) for (let k = 0; k < devices; k++) {
            // UI checks default to today: include this hour even just after midnight.
            // Keep the completed-hour layout used by non-visual scale benchmarks.
            const minute = Math.floor(now / 60000) * 60000 - d * DAY - h * HOUR - (visual ? 0 : HOUR);
            const last = Math.min(minute + 1000, now);
            const identity: PerfIdentity = { userId: (visual ? 'scale-u' : 'u') + (visual && k === 1 ? 0 : k), deviceId: 'dev' + k, clientVersion: visual && (d > 3 || k === 3) ? '1.2.21' : '1.2.22', webVersion: visual && d < 3 ? 'index-newnew12.js' : 'index-oldold12.js', connection: { rtt: visual && k === 3 ? 410 : 50, downlink: 10, effectiveType: '4g' } };
            function write(kind: PerfRow['kind'], name: string, page: string, status: string) {
                const r: PerfRow = { minute, kind, name, page, status, method: kind === 'api' || kind === 'server' ? 'GET' : '', count: 3, total: 900, max: 500, hist: [[3, 2], [4, 1]], bytes: 1000, last, server: 100, road: 200, local: 600 };
                if (visual) {
                    const ms = kind === 'page' ? k === 3 ? 13000 : [2000, 3000, 5000, 8000, 5000, 3000, 3000][d % 7] : kind === 'error' ? 15000 : kind === 'bridge' ? 1500 : 800;
                    r.total = ms * r.count; r.max = ms; r.hist = []; addHistogram(r.hist, ms, r.count); r.server = r.total * .2; r.road = r.total * .65; r.local = r.total * .15;
                }
                store.write(identity, r); writes++;
            }
            for (const p of pages.slice(0, 3)) for (const r of routes) { write('api', r, p, '200'); write('server', r, p, '200'); }
            for (const p of pages) write('page', p, p, 'ok');
            for (const a of actions) write('action', a, 'workbench', 'ok');
            for (const b of bridges) write('bridge', b, 'workbench', 'ok');
            write('jank', '', 'workbench', 'event'); write('error', pages[1], pages[1], 'not-ready');
            if (retainedExtras || visual) detail.run(last, identity.userId, identity.deviceId, identity.clientVersion, identity.webVersion, JSON.stringify({ at: last, kind: 'page', name: 'data', page: 'data', status: 'ok', method: '', ms: 6000, server: 1200, road: 3900, local: 900 }));
            // Twelve uploads/hour/device, even though hourly aggregates merge.
            if (retainedExtras && minute >= now - 3 * DAY) for (let b = 0; b < 12; b++) batch.run(randomUUID(), identity.userId, minute + b * 300000);
        }
    })();
    return writes;
}
