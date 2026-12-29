import { test, mock } from 'node:test';
import {seedPerfScale} from '../helpers/perf-scale-fixture.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PERF_BOUNDS, addHistogram, percentile, unionMs, splitTime, serverTiming, perfMethod, type PerfRow, type PerfBatch } from '../../src/shared/core/perf';
import { PERF_ROUTES, perfRoute } from '../../src/shared/core/perf-routes';
import { PerfBuffer, timedBridge, perfBuffer, perfPageBegin, perfReady, configurePerf, stopPerf } from '../../src/web/lib/perf';
import { openDatabase } from '../../src/server/db';
import { PerfStore, perfBatchSchema, readBackupStatus, perfEnabled, setPerfEnabled } from '../../src/server/modules/perf/perf-service';
import { unpackPerfStats, compareClientVersions, latestReleaseVersion } from '../../src/server/modules/perf/perf-store';
import { PERF_PENDING_KEY, restoreBatch } from '../../src/web/lib/perf-pending';
import { PERF_BRIDGE_LABELS, bridgeLabel } from '../../src/shared/core/perf-labels';
import { PERF_BRIDGES, PERF_QUERY_BRIDGES } from '../../src/shared/core/perf';
import {ingestHostPerf} from '../../src/web/lib/host-perf';
import { buildApp } from '../../src/server/app';
import { readConfig } from '../../src/server/infra/config';
import { createSession } from '../../src/server/auth/auth';
const at = Date.parse('2026-11-06T12:00:00+08:00'), DAY = 86400000;
const identity = { deviceId: 'fixture-computer', clientVersion: '1.2.23', webVersion: 'index-abcdefgh.js', connection: { rtt: 35, downlink: 10, effectiveType: '4g' } };
function row(extra: Partial<PerfRow> = {}): PerfRow { return { minute: Math.floor(at / 60000) * 60000, kind: 'page', name: 'data', page: 'data', status: 'ok', method: '', count: 2, total: 3000, max: 2000, hist: [[6, 1], [8, 1]], bytes: 0, last: at, server: 1000, road: 1500, local: 500, ...extra }; }
function batch(rows = [row()]): PerfBatch { return { id: randomUUID(), ...identity, rows, details: [] }; }

test('宿主计时的桶上限估值不能超过真实最大值，小时/周汇总一致',()=>{
  const db=openDatabase(':memory:'),store=new PerfStore(db,()=>at);
  try{
    const buffer=new PerfBuffer(()=>at);buffer.enabled=true;
    for(const [name,samples] of [['startup.page_frame',[580,600]],['startup.did_finish_load',[360,400]],['startup.page_ready',[0,50,100,750,1000,300001,600000]]] as const){
      ingestHostPerf(buffer,samples.map(ms=>({kind:'host',name,ms,ok:true,at})),'workbench');
    }
    const payload=batch([...buffer.rows.values()]);assert.equal(perfBatchSchema.safeParse(payload).success,true);
    assert.equal(store.ingest('fixture',payload),true);
    for(const range of ['today','week'] as const)for(const host of store.report(range).hosts){
      assert.ok(host.p50<=host.p90&&host.p90<=host.max,JSON.stringify(host));
      if(host.name==='startup.page_frame')assert.equal(host.p50,600);
      if(host.name==='startup.did_finish_load')assert.equal(host.p50,400);
    }
  }finally{db.close();}
});
test('histogram boundaries and p50/p90 use weighted counts including overflow', () => { const h: PerfRow['hist'] = []; for (const b of PERF_BOUNDS)
    addHistogram(h, b); addHistogram(h, 300001); assert.deepEqual(h.map(x => x[0]), Array.from({ length: 19 }, (_, i) => i)); const repeated: PerfRow['hist'] = [[0, 5], [6, 4], [18, 1]]; assert.equal(percentile(repeated, .5), 50); assert.equal(percentile(repeated, .9), 1000); assert.equal(percentile(repeated, 1), 300000); });
test('time splits use clipped unions for nested and parallel requests', () => { assert.equal(unionMs([[0, 100], [20, 80], [90, 200], [400, 450]], 50, 420), 170); const s = splitTime(0, 1000, [{ start: 100, end: 700, headersAt: 600, server: 300 }, { start: 200, end: 900, headersAt: 800, server: 400 }]); assert.deepEqual(s, { server: 500, road: 300, local: 200 }); assert.equal(s.server + s.road + s.local, 1000); assert.deepEqual(splitTime(450, 650, [{ start: 0, end: 1000, server: 2000, headersAt: 900 }]), { server: 200, road: 0, local: 0 }); assert.equal(serverTiming('cache;desc="hit", app;dur=20.25'), 20.25);assert.equal(perfMethod('get'),'GET');assert.equal(perfMethod('秘密片名13800138000'),''); });
test('route templates discard UUIDs, long numbers, phones, encoded text, queries and foreign URLs', () => { for (const id of [randomUUID(), '12345678901234567890', '13800138000', '秘密片名文案', '%E6%96%87%E6%A1%88']) {
    assert.equal(perfRoute('/api/media/' + id + '?title=片名&phone=13800138000'), '/api/media/:id');
    assert.equal(perfRoute('/api/admin/users/' + id), '/api/admin/users/:id');
} for (const raw of ['/api/秘密片名文案/13800138000', 'https://secret.invalid/api/media/13800138000', '/api/media/1/片名'])
    assert.equal(perfRoute(raw), '/api/:other'); for (let n = 0; n < 1000; n++) {
    const secret = '片名-' + randomUUID() + '-13800138000';
    const result = perfRoute('/api/media/' + secret + '?copy=' + secret);
    assert.ok(PERF_ROUTES.includes(result));
    assert.ok(!result.includes(secret));
} });
test('minute aggregation, 304 no details, 50-detail cap, 5-minute throttle and three retained batches', async () => { let now = at, calls = 0; const b = new PerfBuffer(() => now); b.enabled = true; for (let n = 0; n < 60; n++)
    b.record({ kind: 'api', name: '/api/workspace', page: 'workbench', status: '304', method: 'GET' }, 4000); assert.equal(b.rows.size, 1); assert.equal(b.details.length, 0); for (let n = 0; n < 60; n++)
    b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 4000); assert.equal(b.details.length, 50); const send = async () => { calls++; return false; }; await b.flush(identity, send); await Promise.all(Array.from({ length: 8 }, () => b.flush(identity, send))); assert.equal(calls, 1); for (let n = 0; n < 5; n++) {
    now += 300000;
    b.record({ kind: 'action', name: 'save', page: 'data', status: 'ok' }, 50);
    await b.flush(identity, send);
} assert.equal(b.queue.length, 3); assert.equal(calls, 6); b.enabled = false; b.clear(); assert.equal(b.queue.length, 0); });
test('typical fixture batch is under 8KB and recording overhead is below 1ms', async () => { let now = at; const b = new PerfBuffer(() => now); b.enabled = true; for (const page of ['workbench', 'data', 'hot', 'extract', 'admin-overview', 'admin-settings']) {
    b.record({ kind: 'page', name: page, page, status: 'ok', server: 70, road: 100, local: 130 }, 300);
    b.record({ kind: 'action', name: 'save', page, status: 'ok' }, 110);
} let bytes = 0; await b.flush(identity, async (v) => { bytes = Buffer.byteLength(JSON.stringify(v)); return true; }); assert.ok(bytes < 8192, `${bytes} bytes`); const start = performance.now(); for (let n = 0; n < 20000; n++)
    b.record({ kind: 'api', name: '/api/workspace', page: 'workbench', status: '304', method: 'GET' }, 25); const perRecord = (performance.now() - start) / 20000; assert.ok(perRecord < 1, `${perRecord} ms`); console.log(JSON.stringify({ typicalBatchBytes: bytes, perRecordMs: perRecord, records: 20000 })); });
test('bridge facade handles frozen nested objects, preserves this, sync value, original promise and callbacks', async () => { perfBuffer.enabled = true; perfBuffer.clear(); const callback = () => { }; let called = false; const result = Promise.resolve({ ok: true }); const host = Object.freeze({ getDevice() { assert.equal(this, host); return result; }, onEvent(fn: unknown) { assert.equal(fn, callback); called = true; return 17; }, videoData: Object.freeze({ read(fn: unknown) { assert.equal(this, host.videoData); assert.equal(fn, callback); return 42; }, getState() { throw new Error('秘密片名13800138000'); }, openLogin() { return Promise.resolve({ success: false, error: '秘密文案' }); } }) }); const p = timedBridge(host); assert.equal(p.getDevice(), result); assert.equal(p.onEvent(callback), 17); assert.ok(called); assert.equal(p.videoData.read(callback), 42); assert.throws(() => p.videoData.getState()); await p.videoData.openLogin(); await result; assert.ok([...perfBuffer.rows.values()].some(r => r.kind === 'error' && r.name === 'videoData.getState')); assert.equal([...perfBuffer.rows.values()].some(r => r.name === 'onEvent'), false); assert.ok(!JSON.stringify([...perfBuffer.rows.values()]).includes('秘密')); perfBuffer.clear(); perfBuffer.enabled = false; });
test('strict upload validation refuses free text, extra fields, spoofed server rows and bad histograms', () => { assert.ok(perfBatchSchema.safeParse(batch()).success); for (const value of [batch([row({ name: '片名13800138000' })]), { ...batch(), title: '文案' }, batch([row({ kind: 'server' })]), batch([row({ hist: [[0, 3]] })]), batch([row({ status: 'api-5xx' })]), batch([row({ file: 'C:\\secret\\片名.js' })])])
    assert.equal(perfBatchSchema.safeParse(value).success, false); });
test('hourly merge and replay idempotency, daily rollup, percentile report and exact retention', () => { const db = openDatabase(':memory:'); let now = at; const store = new PerfStore(db, () => now), b = batch(); assert.equal(store.ingest('u1', b), true); store.ingest('u1', b); store.ingest('u1', batch([row({ status: 'fail', count: 1, total: 8000, max: 8000, hist: [[11, 1]], server: 0, road: 0, local: 8000 })])); assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_hours').get() as any).n, 1); let report = store.report('today'); assert.equal(report.page.count, 3); assert.equal(report.page.p50, 2000); assert.equal(report.page.p90, 8000); assert.equal(report.days.at(-1)!.count, 3); assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_days').get() as any).n, 1); now += 4 * DAY; store.cleanup(); assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_hours').get() as any).n, 0); assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_days').get() as any).n, 1); now += 27 * DAY; store.cleanup(); assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_days').get() as any).n, 0); db.close(); });
test('admin-only APIs, persisted switch, timing on errors/304 and authenticated upload identity', async () => { const db = openDatabase(':memory:'), dir = join(process.env.HAOMAI_TASK_ARTIFACTS || '.local/perf-test', 'api'); mkdirSync(dir, { recursive: true }); const config = readConfig({ SESSION_SECRET: randomUUID() + randomUUID(), DATA_DIR: dir, COOKIE_SECURE: 'false' }); for (const [id, phone, role] of [['admin', '13800000000', 'admin'], ['member', '13800000001', 'member'], ['leader', '13800000002', 'leader']])
    db.prepare('INSERT INTO users(id,name,phone,role,password_hash,created_at,updated_at,group_id,must_change_password) VALUES(?,?,?,?,?,?,?,?,0)').run(id, id, phone, role, 'hash', at, at, 'g1'); const headers = (id: string) => { const s = createSession(db, config, id, 'token', at, 'test-computer'); return { authorization: 'Bearer ' + s.token, 'x-device-id': 'test-computer' }; }; const a = headers('admin'), m = headers('member'), l = headers('leader'); const app = await buildApp({ db, config, now: () => at, staticFiles: false, build: 'index-abcdefgh.js' }); app.get('/api/__perf-304', async (_r, reply) => reply.code(304).send()); app.get('/api/__perf-500', async () => { throw Error('private'); }); try {
    for (const h of [m, l])
        for (const path of ['/api/admin/perf', '/api/admin/perf-settings', '/api/admin/backup-status'])
            assert.equal((await app.inject({ url: path, headers: h })).statusCode, 403);
    for (const url of ['/api/health', '/api/__perf-304', '/api/__perf-500', '/api/auth/me']) {
        const r = await app.inject({ url, headers: m });
        assert.match(String(r.headers['server-timing']), /^app;dur=\d+\.\d+$/);
    }
    assert.equal((await app.inject({ method: 'POST', url: '/api/perf', headers: m, payload: batch() })).statusCode, 204);
    const report = (await app.inject({ url: '/api/admin/perf', headers: a })).json();
    assert.equal(report.page.count, 2);
    assert.equal((db.prepare("SELECT user_id FROM perf_hours WHERE kind='page'").get() as any).user_id, 'member');
    assert.equal((await app.inject({ method: 'POST', url: '/api/perf', headers: m, payload: { ...batch(), userId: 'admin' } })).statusCode, 400);
    await app.inject({ method: 'PUT', url: '/api/admin/perf-settings', headers: a, payload: { enabled: false } });
    assert.equal((await app.inject({ url: '/api/auth/me', headers: m })).json().perfEnabled, false);
    const before = (db.prepare('SELECT COUNT(*) n FROM perf_batches').get() as any).n;
    assert.equal((await app.inject({ method: 'POST', url: '/api/perf', headers: m, payload: batch() })).statusCode, 204);
    assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_batches').get() as any).n, before);
    assert.equal((await app.inject({ method: 'POST', url: '/api/perf', headers: { ...m, 'content-type': 'application/json' }, payload: JSON.stringify('x'.repeat(66000)) })).statusCode, 413);
}
finally {
    await app.close();
    db.close();
} });
test('backup reader covers good/error/stale/missing/corrupt and never exposes secrets', async () => { const dir = join(process.env.HAOMAI_TASK_ARTIFACTS || '.local/perf-test', randomUUID()); mkdirSync(dir, { recursive: true }); const path = join(dir, 'offsite-backup-status.json'), good = { at: new Date(at).toISOString(), finishedAt: new Date(at).toISOString(), ok: true, backup: 'secret/path/key', createdAt: at - DAY, sqlite: { path: 'C:/private' }, gzBytes: 13212058, mediaTotal: 4349, keptSets: 7 }; assert.deepEqual(await readBackupStatus(dir, at), { state: 'missing' }); writeFileSync(path, 'broken secret'); assert.deepEqual(await readBackupStatus(dir, at), { state: 'missing' }); writeFileSync(path, JSON.stringify(good)); assert.equal((await readBackupStatus(dir, at)).state, 'ok'); assert.equal((await readBackupStatus(dir, at + 27 * 3600000)).state, 'stale'); writeFileSync(path, JSON.stringify({ ...good, ok: false, error: 'ECONNRESET secret/path/key password=SECRET' })); const value = await readBackupStatus(dir, at); assert.equal(value.state, 'error'); assert.equal((value as any).reason, '存储桶连不上'); assert.ok(!JSON.stringify(value).includes('secret')); });
test('insights honor all split thresholds and prioritize visible script/not-ready errors', () => {
    for (const [split, template] of [[{ server: 600, road: 1800, local: 600 }, 'road'], [{ server: 1200, road: 900, local: 900 }, 'server'], [{ server: 600, road: 900, local: 1500 }, 'local']] as const) {
        const db = openDatabase(':memory:');
        try {
            const store = new PerfStore(db, () => at);
            store.ingest('u', batch([row(split)]));
            assert.equal(store.report('today').insight.template, template);
            store.ingest('u', batch([row({ kind: 'error', name: 'data', status: 'not-ready', count: 1, total: 15000, max: 15000, hist: [[14, 1]], server: 0, road: 0, local: 0 })]));
            assert.equal(store.report('today').insight.template, 'not-ready');
            store.ingest('u', batch([row({ kind: 'error', name: 'TypeError', status: 'script', count: 3, total: 0, max: 0, hist: [[0, 3]], server: 0, road: 0, local: 0, file: 'index-abcdefgh.js', line: 17 })]));
            assert.equal(store.report('today').insight.template, 'script');
        }
        finally {
            db.close();
        }
    }
});
test('late uploads after hourly pruning preserve the complete daily total; detail retention is 30 days', () => {
    const db = openDatabase(':memory:');
    let now = at - 4 * DAY - 4 * 3600000;
    const store = new PerfStore(db, () => now);
    const early = row({ minute: Math.floor(now / 60000) * 60000, last: now });
    store.ingest('u', batch([early]));
    now = at;
    store.cleanup();
    assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_hours').get() as any).n, 0);
    const late = now - 4 * DAY + 3600000;
    assert.ok(store.ingest('u', batch([row({ minute: late, last: late })])));
    const daily = unpackPerfStats((db.prepare('SELECT stats_json FROM perf_days').get() as any).stats_json, early);
    assert.equal(daily[0].count, 4);
    db.prepare('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)').run(now - 31 * DAY, 'u', 'd', 'v', 'w', '{}');
    db.prepare('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)').run(now - 30 * DAY, 'u', 'd', 'v', 'w', '{}');
    store.cleanup();
    assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_details').get() as any).n, 1);
    const detail = { kind: 'page', name: 'data', page: 'data', status: 'ok', method: '', ms: 6000, server: 0, road: 0, local: 6000 };
    const insert = db.prepare('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)');
    insert.run(now - 1000, 'u', 'd', 'v', 'w', JSON.stringify({ ...detail, at: now - 1000 }));
    for (let n = 0; n < 205; n++)
        insert.run(now - n, 'u', 'd', 'v', 'w', JSON.stringify({ ...detail, at: now - n, ms: 4000 }));
    assert.equal(store.report('today').details[0]?.ms, 6000, 'recent 3–5s records must not hide the latest >5s detail');
    db.close();
});
test('newer semantic client version wins even when an old version is first seen later', () => {
    const db = openDatabase(':memory:');
    try {
        const store = new PerfStore(db, () => at);
        store.ingest('u', { ...batch(), clientVersion: '1.2.23' });
        store.ingest('u', { ...batch([row({ last: at + 10 })]), deviceId: 'old-computer', clientVersion: '1.2.9' });
        const devices = store.report('today').devices;
        assert.equal(devices.find(d => d.deviceId === 'old-computer')!.old, true);
        assert.equal(devices.find(d => d.deviceId === identity.deviceId)!.old, false);
    }
    finally {
        db.close();
    }
});

test('a prerelease is older than its release and never becomes "latest"; the current release is not flagged old', () => {
    assert.ok(compareClientVersions('1.2.22-rc.4', '1.2.22') < 0);
    assert.ok(compareClientVersions('1.2.22-rc.10', '1.2.22-rc.4') > 0);
    assert.ok(compareClientVersions('1.2.10', '1.2.9') > 0);
    assert.equal(compareClientVersions('dev', '1.2.22'), 0);
    assert.equal(latestReleaseVersion(['1.2.22-rc.4', '1.2.22', '1.2.21', '1.2.23-rc.1', 'dev']), '1.2.22');
    assert.equal(latestReleaseVersion(['1.2.23-rc.1']), undefined);
    const db = openDatabase(':memory:');
    try {
        const store = new PerfStore(db, () => at);
        const versions: Record<string, string> = { 'rc-tester-earlier': '1.2.22-rc.4', 'current-release': '1.2.22', 'one-behind': '1.2.21', 'next-rc': '1.2.23-rc.1', 'odd-build': 'dev' };
        let n = 0;
        for (const [deviceId, clientVersion] of Object.entries(versions)) store.ingest('u' + n, { ...batch([row({ last: at + ++n })]), deviceId, clientVersion });
        const old = Object.fromEntries(store.report('today').devices.map(d => [d.deviceId, d.old]));
        assert.deepEqual(old, { 'rc-tester-earlier': true, 'current-release': false, 'one-behind': true, 'next-rc': false, 'odd-build': false });
    }
    finally {
        db.close();
    }
});

test('shutdown flushes server records before database owners close SQLite', async () => {
    const dir = join(process.env.HAOMAI_TASK_ARTIFACTS || '.local/perf-test', randomUUID());
    mkdirSync(dir, { recursive: true });
    const app = await buildApp({ config: readConfig({ SESSION_SECRET: randomUUID() + randomUUID(), DATA_DIR: dir }), staticFiles: false });
    await app.inject('/api/health');
    await app.close();
    const db = openDatabase(join(dir, 'ledger.sqlite'));
    try {
        assert.ok((db.prepare("SELECT COUNT(*) n FROM perf_hours WHERE kind='server'").get() as any).n > 0);
    }
    finally {
        db.close();
    }
});

test('hidden-window batches survive reload, replay first, keep throttle and never cross users', async () => {
    let now = at, saved = '', calls = 0;
    const storage = { getItem: () => saved, setItem: (key: string, text: string) => { assert.equal(key, PERF_PENDING_KEY); saved = text; }, removeItem: () => { saved = ''; } };
    const b = new PerfBuffer(() => now); b.attach('u1', storage); b.enabled = true;
    b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500);
    await b.flush(identity, async () => { calls++; return true; });
    now += 1000;
    b.record({ kind: 'error', name: 'extract', page: 'extract', status: 'not-ready' }, 15000);
    const blocked = b.flush(identity, async () => { calls++; return true; });
    assert.equal(JSON.parse(saved).batches.length, 0, 'throttled flush must not seal a batch');
    assert.equal(JSON.parse(saved).pending.rows[0].status, 'not-ready', 'saved before the first await');
    await blocked; assert.equal(calls, 1);
    const reopened = new PerfBuffer(() => now); reopened.attach('u1', storage); reopened.enabled = true;
    reopened.record({ kind: 'page', name: 'hot', page: 'hot', status: 'ok' }, 500);
    await reopened.flush(identity, async () => { calls++; return true; }); assert.equal(calls, 1);
    now = at + 300000;
    await reopened.flush(identity, async batch => { calls++; assert.equal(batch.rows[0].status, 'not-ready'); assert.equal(batch.rows[1].name, 'hot'); assert.ok(perfBatchSchema.safeParse(batch).success); return true; });
    assert.equal(calls, 2); assert.equal(reopened.queue.length, 0); assert.equal(reopened.rows.size, 0);
    reopened.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500);
    await reopened.flush(identity, async () => false);
    reopened.attach('u2', storage); assert.equal(reopened.queue.length, 0); assert.equal(reopened.rows.size, 0); assert.equal(saved, '');
    const broken = new PerfBuffer(() => now); broken.attach('u', { getItem() { throw Error(); }, setItem() { throw Error(); }, removeItem() { throw Error(); } }); broken.enabled = true;
    broken.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500); await broken.flush(identity, async () => false); broken.clear();
});

test('restored local batches enforce vocabulary and strip arbitrary fields; retained queue is capped at three', async () => {
    const good = batch();
    assert.ok(perfBatchSchema.safeParse(restoreBatch({ ...good, secret: '秘密', rows: good.rows.map(r => ({ ...r, text: '秘密' })) })).success);
    assert.ok(!JSON.stringify(restoreBatch({ ...good, secret: '秘密' })).includes('秘密'));
    for (const bad of [batch([row({ name: '秘密片名13800138000' })]), batch([row({ kind: 'server' })]), batch([row({ hist: [[0, 100]] })]), batch([row({ file: 'secret.js' })])]) assert.equal(restoreBatch(bad), undefined);
    let now = at, saved = '';
    const b = new PerfBuffer(() => now); b.attach('u', { getItem: () => saved, setItem: (_k, s) => { saved = s; }, removeItem() {} }); b.enabled = true;
    await b.flush(identity, async () => true);
    for (let i = 0; i < 6; i++) { now += 300000; b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500); await b.flush(identity, async () => false); }
    assert.equal(JSON.parse(saved).batches.length, 3);
});

test('review hide probe: 30 minutes, hide every 40s, all 181 records delivered with no loss', async () => {
    let now = 1000000, recorded = 0, delivered = 0;
    const b = new PerfBuffer(() => now); b.enabled = true; b.attach('u1');
    const uploads: number[] = [];
    const send = async (batch: PerfBatch) => { uploads.push(now); delivered += batch.rows.reduce((n, r) => n + r.count, 0); return true; };
    for (let seconds = 0; seconds <= 1800; seconds += 10) {
        now = 1000000 + seconds * 1000;
        b.record({ kind: 'page', name: 'workbench', page: 'workbench', status: 'ok' }, 500); recorded++;
        if (seconds % 40 === 0) await b.flush(identity, send);
        if (seconds % 300 === 0) await b.flush(identity, send);
    }
    for (let k = 1; k <= 6; k++) { now += 300000; await b.flush(identity, send); }
    assert.equal(recorded, 181); assert.equal(delivered, recorded); assert.equal(b.rows.size, 0); assert.equal(b.queue.length, 0);
    assert.ok(uploads.every((t, i) => !i || t - uploads[i - 1] >= 300000));
    console.log(JSON.stringify({ hideEverySeconds: 40, minutes: 30, recorded, delivered, lost: recorded - delivered, uploads: uploads.length }));
});

test('throttled hides update one unsealed snapshot; reload preserves minute counts, histograms and details', async () => {
    let now = at, saved = '', calls = 0;
    const storage = { getItem: () => saved, setItem: (_k: string, text: string) => { saved = text; }, removeItem: () => { saved = ''; } };
    const b = new PerfBuffer(() => now); b.attach('u', storage); b.enabled = true;
    b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500);
    await b.flush(identity, async () => { calls++; return true; });
    let id = '';
    for (let i = 0; i < 20; i++) {
        now += 1000; b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok', server: 1000, road: 1000, local: 2000 }, 4000);
        await b.flush(identity, async () => { calls++; return true; });
        const snapshot = JSON.parse(saved); id ||= snapshot.pending.id;
        assert.equal(snapshot.pending.id, id); assert.equal(snapshot.batches.length, 0); assert.equal(b.rows.size, 1);
        assert.equal(snapshot.pending.rows[0].count, i + 1);
    }
    assert.equal(calls, 1);
    const restored = new PerfBuffer(() => now); restored.attach('u', storage); restored.enabled = true;
    assert.equal(restored.rows.size, 1); assert.equal(restored.details.length, 20);
    restored.record({ kind: 'page', name: 'data', page: 'data', status: 'ok', server: 1000, road: 1000, local: 2000 }, 4000);
    assert.equal([...restored.rows.values()][0].count, 21);
    now = at + 300000;
    await restored.flush(identity, async batch => {
        calls++; assert.equal(batch.id, id); assert.equal(batch.rows[0].count, 21); assert.equal(batch.rows[0].total, 84000);
        assert.deepEqual(batch.rows[0].hist, [[10, 21]]); assert.equal(batch.details.length, 21); assert.ok(perfBatchSchema.safeParse(batch).success); return true;
    });
    assert.equal(calls, 2);
    const untrusted = JSON.parse(saved); untrusted.pending = batch([row({ name: '秘密片名13800138000' })]); saved = JSON.stringify(untrusted);
    const rejected = new PerfBuffer(() => now); rejected.attach('u', storage); assert.equal(rejected.rows.size, 0);
});

test('full retry queue preserves its oldest batch and keeps bounded live data until it can drain', async () => {
    let now = at, saved = '';
    const storage = { getItem: () => saved, setItem: (_k: string, text: string) => { saved = text; }, removeItem() {} };
    const b = new PerfBuffer(() => now); b.attach('u', storage); b.enabled = true;
    for (let i = 0; i < 4; i++) { b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500); await b.flush(identity, async () => false); now += 300000; }
    assert.equal(b.queue.length, 3); assert.equal(b.rows.size, 1);
    const oldest = b.queue[0].id, persisted = JSON.parse(saved);
    assert.equal(persisted.batches[0].id, oldest); assert.equal(persisted.pending.rows[0].count, 1);
    const restored = new PerfBuffer(() => now); restored.attach('u', storage); restored.enabled = true;
    let delivered = 0;
    for (let i = 0; i < 5; i++) {
        await restored.flush(identity, async batch => { if (!delivered) assert.equal(batch.id, oldest); delivered += batch.rows.reduce((n, r) => n + r.count, 0); return true; });
        now += 300000;
    }
    assert.equal(delivered, 4); assert.equal(restored.rows.size, 0); assert.equal(restored.queue.length, 0);
});

test('unsealed storage snapshots keep the 160-key/50-detail/60KB limits without trimming live memory', async () => {
    let now = at, saved = '';
    const b = new PerfBuffer(() => now); b.attach('u', { getItem: () => saved, setItem: (_k, s) => { saved = s; }, removeItem() {} }); b.enabled = true;
    b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 500); await b.flush(identity, async () => true);
    for (let i = 0; i < 60; i++) { now++; b.record({ kind: 'page', name: 'data', page: 'data', status: 'ok' }, 4000); }
    for (let i = 0; i < 180; i++) for (const ms of [...PERF_BOUNDS, 300001]) { now++; b.record({ kind: 'error', name: 'TypeError', page: 'data', status: 'script', file: 'index-abcdefgh.js', line: i + 1 }, ms); }
    await b.flush(identity, async () => true);
    const snapshot = JSON.parse(saved).pending;
    assert.equal(b.rows.size, 160); assert.equal(b.details.length, 50); assert.equal(b.queue.length, 0);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 60000); assert.ok(snapshot.rows.length <= 160); assert.ok(snapshot.details.length <= 50);
    assert.ok(perfBatchSchema.safeParse(snapshot).success);
    assert.ok(snapshot.rows.length < 160 || snapshot.details.length < 50, 'exercise actual byte-limit trimming');
});

test('week keeps all seven daily totals after hours expire; API/server dimensions merge and old objects remain readable', () => {
    const db = openDatabase(':memory:'), store = new PerfStore(db, () => at);
    try {
        for (let d = 0; d < 7; d++) store.ingest('u', batch([row({ minute: at - d * DAY, last: at - d * DAY })]));
        store.cleanup();
        assert.equal(store.report('week').page.count, 14);
        assert.equal(store.report('today').page.count, 2);
        assert.equal((db.prepare('SELECT COUNT(*) n FROM perf_hours').get() as any).n, 4);
        for (const device of ['a', 'b']) for (const page of ['data', 'hot']) for (const version of ['1.2.21', '1.2.22']) {
            const i = { userId: 'u' + device, ...identity, deviceId: device, clientVersion: version };
            store.write(i, row({ kind: 'api', name: '/api/workspace', page, status: '200', method: 'GET' }));
            store.write(i, row({ kind: 'server', name: '/api/workspace', page, status: '200', method: 'GET' }));
        }
        const server = db.prepare("SELECT * FROM perf_hours WHERE kind='server'").all() as any[];
        assert.equal(server.length, 1); assert.equal(server[0].user_id + server[0].device_id + server[0].client_version + server[0].web_version, ''); assert.equal(server[0].page, 'other-page');
        const api = db.prepare("SELECT * FROM perf_hours WHERE kind='api'").all() as any[];
        assert.equal(api.length, 4); assert.ok(api.every(r => r.user_id === '' && r.device_id === ''));
        // Existing a2ad05b object-format daily records need no migration rewrite.
        db.prepare("UPDATE perf_days SET stats_json=? WHERE kind='page' AND day=(SELECT MAX(day) FROM perf_days WHERE kind='page')").run(JSON.stringify([row()]));
        assert.equal(store.report('week').page.count, 14);
        const old = at - 31 * DAY;
        assert.equal(store.ingest('u', batch([row({ minute: old, last: old })])), false);
        db.prepare('INSERT INTO perf_batches VALUES(?,?,?)').run(randomUUID(), 'u', at - 3 * DAY - 1);
        store.cleanup(); assert.equal((db.prepare('SELECT MIN(at) n FROM perf_batches').get() as any).n, at);
    } finally { db.close(); }
});

test('bridge labels cover all 95 names and unknown methods form one weighted row', () => {
    assert.equal(Object.keys(PERF_BRIDGE_LABELS).length, 95); assert.equal(bridgeLabel('videoData.read'), '视频数据：拿数据'); assert.equal(bridgeLabel('unknown'), '其他本体操作');
    const db = openDatabase(':memory:'), store = new PerfStore(db, () => at);
    try {
        for (const name of ['old-method-a', 'old-method-b']) store.write({ userId: 'u', ...identity }, row({ kind: 'bridge', name }));
        const rows = store.report('today').bridges; assert.equal(rows.length, 1); assert.equal(rows[0].count, 4); assert.equal(rows[0].p90, 2000); assert.equal(bridgeLabel(rows[0].name), '其他本体操作');
    } finally { db.close(); }
});

test('perf switch reads its setting once per input revision and setter invalidates the cached value', () => {
    const db = openDatabase(':memory:'); let reads = 0;
    const wrapped = new Proxy(db, { get(target, key) { if (key === 'prepare') return (sql: string) => { if (sql.startsWith('SELECT value_json')) reads++; return target.prepare(sql); }; return Reflect.get(target, key, target); } });
    try { for (let i = 0; i < 100; i++) assert.equal(perfEnabled(wrapped), true); assert.equal(reads, 1); setPerfEnabled(wrapped, false, at); assert.equal(perfEnabled(wrapped), false); setPerfEnabled(wrapped, true, at); assert.equal(perfEnabled(wrapped), true); assert.equal(reads, 3); } finally { db.close(); }
});
test('bridge facade follows a host member that is swapped after first use (top-level, nested, whole nested object)', () => { perfBuffer.enabled = true; perfBuffer.clear(); const host: any = { videoData: { getState() { return 'a'; } } }; const p = timedBridge(host); assert.equal(p.videoData.getState(), 'a'); host.videoData.getState = () => 'b'; assert.equal(p.videoData.getState(), 'b'); host.videoData = { getState() { return 'c'; } }; assert.equal(p.videoData.getState(), 'c'); assert.ok([...perfBuffer.rows.values()].some(r => r.kind === 'bridge' && r.name === 'videoData.getState')); perfBuffer.clear(); perfBuffer.enabled = false; });

test('query bridges count only a rejection or throw as failed; their result content (failed list, status, error) is not a call failure', async () => {
    perfBuffer.enabled = true; perfBuffer.clear();
    const rows = () => [...perfBuffer.rows.values()];
    const status = (name: string) => rows().filter(r => r.kind === 'bridge' && r.name === name).map(r => r.status);
    const bridgeFail = (name: string) => rows().some(r => r.kind === 'error' && r.name === name && r.status === 'bridge-fail');
    for (const name of PERF_QUERY_BRIDGES) assert.ok((PERF_BRIDGES as readonly string[]).includes(name), name);
    let rejectState = false;
    const host: any = {
        commentSelection: { getState: () => rejectState ? Promise.reject(Error('秘密片名')) : Promise.resolve({ failed: [{ publicationId: 'p', reason: 'login', status: 'waiting' }], rows: [] }) },
        videoData: { getState: () => Promise.resolve({ status: 'failed', error: '上一轮没读完' }) },
        library: { get: () => Promise.resolve({ path: '', source: 'none', error: '共享盘没连上' }) },
        digitalHuman: { getState: () => ({ failed: true, ok: false }) },
        makeState: () => { throw Error('秘密文案'); },
        renameFolders: () => Promise.resolve({ renamed: [], failed: ['a'] }),
    };
    host.videoData.read = () => Promise.resolve({ ok: false });
    const p = timedBridge(host);
    await p.commentSelection.getState(); await p.videoData.getState(); await p.library.get(); p.digitalHuman.getState();
    assert.throws(() => p.makeState());
    await p.renameFolders(); await p.videoData.read();
    rejectState = true; await assert.rejects(p.commentSelection.getState());
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const name of ['videoData.getState', 'library.get', 'digitalHuman.getState']) { assert.deepEqual(status(name), ['ok'], name); assert.equal(bridgeFail(name), false, name); }
    assert.deepEqual(status('commentSelection.getState').sort(), ['fail', 'ok']);
    assert.ok(bridgeFail('commentSelection.getState'));
    for (const name of ['makeState', 'renameFolders', 'videoData.read']) { assert.deepEqual(status(name), ['fail'], name); assert.ok(bridgeFail(name), name); }
    assert.ok(!JSON.stringify(rows()).includes('秘密'));
    perfBuffer.clear(); perfBuffer.enabled = false;
});

test('clicking the nav item of the page already shown does not restart the page and never yields a false not-ready', () => {
    const g = globalThis as any, hadRaf = 'requestAnimationFrame' in g, hadDocument = 'document' in g;
    mock.timers.enable({ apis: ['setTimeout'] });
    if (!hadRaf) g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 16);
    if (!hadDocument) g.document = { hidden: false };
    perfBuffer.enabled = true; perfBuffer.clear();
    const notReady = (name: string) => [...perfBuffer.rows.values()].some(r => r.kind === 'error' && r.status === 'not-ready' && r.name === name);
    try {
        perfPageBegin('publish'); perfReady('publish'); mock.timers.tick(2000);
        assert.ok([...perfBuffer.rows.values()].some(r => r.kind === 'page' && r.name === 'publish' && r.status === 'ok'));
        perfPageBegin('publish'); mock.timers.tick(16000);
        assert.equal(notReady('publish'), false, 're-clicking 发布 while on 发布 is not a new page open');
        perfPageBegin('data'); mock.timers.tick(16000);
        assert.equal(notReady('data'), true, 'a real page change that never becomes ready is still reported');
    }
    finally {
        mock.timers.reset();
        if (!hadRaf) delete g.requestAnimationFrame;
        if (!hadDocument) delete g.document;
        perfBuffer.clear(); perfBuffer.enabled = false;
    }
});

test('a page that stays not ready is reported once, however many API replies re-confirm "enabled"', () => {
    const g = globalThis as any, hadRaf = 'requestAnimationFrame' in g, hadDocument = 'document' in g;
    mock.timers.enable({ apis: ['setTimeout'] });
    if (!hadRaf) g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 16);
    if (!hadDocument) g.document = { hidden: false };
    const notReady = (name: string) => [...perfBuffer.rows.values()].filter(r => r.kind === 'error' && r.status === 'not-ready' && r.name === name).reduce((n, r) => n + r.count, 0);
    try {
        configurePerf({ userId: 'perf-test-user', enabled: true });
        perfPageBegin('hot'); perfBuffer.clear();
        mock.timers.tick(16000);
        assert.equal(notReady('hot'), 1);
        // Every no-store reply (workspace poll every 15 s, etc.) calls configurePerf({enabled:true}).
        for (let i = 0; i < 6; i++) { configurePerf({ enabled: true }); mock.timers.tick(15000); }
        assert.equal(notReady('hot'), 1, 'replies while still on the stuck page add nothing');
        configurePerf({ enabled: false }); configurePerf({ enabled: true }); mock.timers.tick(16000);
        assert.equal(notReady('hot'), 0, 'switching off and on again does not report the same page open twice');
        perfPageBegin('data'); mock.timers.tick(16000);
        assert.equal(notReady('data'), 1, 'the next page open is reported on its own');
    }
    finally {
        stopPerf();
        mock.timers.reset();
        if (!hadRaf) delete g.requestAnimationFrame;
        if (!hadDocument) delete g.document;
        perfBuffer.clear(); perfBuffer.enabled = false;
    }
});


test('visual scale fixture keeps today populated across Beijing midnight without future records',()=>{
 for(const at of [Date.UTC(2026,10,13,16,0,0,500),Date.UTC(2026,10,13,16,30),Date.UTC(2026,10,14,15,30)]){
  const db=openDatabase(':memory:');
  try{
   const store=new PerfStore(db,()=>at);
   seedPerfScale(store,2,3,2,true);
   assert.equal(store.report('today').devicesInUse,2);
   assert.equal(store.report('week').devicesInUse,2);
   assert.ok(store.report('today').last!<=at);
   const detail=db.prepare('SELECT MAX(at) last FROM perf_details').get() as {last:number};
   assert.ok(detail.last<=at);
  }finally{db.close();}
 }
});
