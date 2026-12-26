import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../../src/server/app';
import { COOKIE, createSession } from '../../src/server/auth/auth';
import { readConfig } from '../../src/server/infra/config';
import { openDatabase } from '../../src/server/db';
import { signLiteTicket } from '../../src/server/auth/lite-sso';

// Public test vector shared with the external administration app.
const fixtureSecret = 'sso-test-secret-0123456789abcdef0123456789';
const fixtureTime = 1764900000000;
const fixtureTicket = 'eyJ2IjoxLCJhdWQiOiJhaWxpdGUtYWRtaW4iLCJzdWIiOiJobS1hZG1pbi0xIiwiaWF0IjoxNzY0OTAwMDAwMDAwLCJleHAiOjE3NjQ5MDAwNjAwMDAsImp0aSI6IkFBRUNBd1FGQmdjSUNRb0xEQTBPRHcifQ.bLR-XR1aGekbv3gcMhWimphxdNE_LaSXWLP3jPtogwY';
const haomaiOrigin = 'https://haomai.fixture.invalid';
const adminId = 'hm-admin-1';
const otherAdminId = 'hm-admin-2';
const endpoint = '/api/sso/lite';
const productionEnv = {
  NODE_ENV: 'production',
  PUBLIC_ORIGIN: haomaiOrigin,
  SESSION_SECRET: randomBytes(32).toString('hex'),
};

async function setup(t: TestContext, env: { LITE_SSO_SECRET?: string; LITE_ADMIN_ORIGIN?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lite-sso-'));
  const db = openDatabase(':memory:');
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  t.after(async () => {
    try { await app?.close(); }
    finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  let at = fixtureTime;
  const config = readConfig({
    ...productionEnv,
    DATA_DIR: dir,
    LITE_SSO_SECRET: fixtureSecret,
    ...env,
  });
  const insertUser = db.prepare(`INSERT INTO users
    (id,name,phone,group_id,role,team_lead,password_hash,must_change_password,created_at,updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '', 0, ?, ?)`);
  const headersByUser = new Map<string, Record<string, string>>();
  const people = [
    [adminId, 'admin', null, 0],
    [otherAdminId, 'admin', null, 0],
    ['leader', 'leader', 'g1', 0],
    ['member', 'member', 'g1', 0],
    ['team-lead', 'member', 'g1', 1],
  ] as const;
  for (const [index, [id, role, groupId, teamLead]] of people.entries()) {
    insertUser.run(id, id, String(13900000000 + index), groupId, role, teamLead, at, at);
    const session = createSession(db, config, id, 'web', at);
    headersByUser.set(id, {
      cookie: COOKIE + '=' + session.token,
      'x-haomai-csrf': session.csrfToken,
    });
  }
  const logs: string[] = [];
  const service = await buildApp({
    db, config, now: () => at, staticFiles: false,
    logger: { stream: { write(line) { logs.push(line); } } },
  });
  app = service;
  function request(id?: string, options: { origin?: string; csrf?: boolean } = {}) {
    const headers: Record<string, string> = {
      origin: options.origin ?? haomaiOrigin,
      'x-haomai-request': 'web',
      ...(id ? headersByUser.get(id) : {}),
    };
    if (options.csrf === false) delete headers['x-haomai-csrf'];
    return service.inject({
      method: 'POST',
      url: endpoint,
      headers,
    });
  }
  return { db, logs, request, advance: (ms: number) => { at += ms; } };
}

test('签名与双方约定的固定样例逐字相同', () => {
  const bytes = Buffer.from(Array.from({ length: 16 }, (_, index) => index));
  const signed = signLiteTicket(fixtureSecret, {
    v: 1, aud: 'ailite-admin', sub: adminId,
    iat: fixtureTime, exp: fixtureTime + 60_000, jti: bytes.toString('base64url'),
  });
  assert.ok(signed === fixtureTicket, '签发结果应与公开样例逐字相同');
});

test('管理员拿到本人 60 秒票，响应不缓存，审计和日志无原票', async (t) => {
  const { db, logs, request } = await setup(t);
  const response = await request(adminId);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  const { url } = response.json<{ url: string }>();
  const prefix = 'https://lite.example.com/admin/sso#t=';
  assert.ok(typeof url === 'string' && url.startsWith(prefix), '应跳转到对外版并使用 URL 片段传票');
  const ticket = url.slice(prefix.length);
  assert.ok(/^[\w-]+\.[\w-]+$/.test(ticket), '票由两段无填充 base64url 组成');
  const [encoded, signature] = ticket.split('.');
  const expectedSignature = createHmac('sha256', fixtureSecret).update(encoded).digest('base64url');
  assert.ok(signature === expectedSignature, '用约定密钥应验签成功');
  const claims = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  assert.deepEqual(Object.keys(claims), ['v', 'aud', 'sub', 'iat', 'exp', 'jti']);
  assert.equal(claims.v, 1);
  assert.equal(claims.aud, 'ailite-admin');
  assert.equal(claims.sub, adminId);
  assert.equal(claims.iat, fixtureTime);
  assert.equal(claims.exp - claims.iat, 60_000);
  assert.match(claims.jti, /^[\w-]{22}$/);
  assert.equal(Buffer.from(claims.jti, 'base64url').length, 16);

  const audit = db.prepare(`SELECT actor_id, target_id, changes_json, created_at
    FROM audit_logs WHERE action='lite_sso_ticket'`).all() as {
    actor_id: string; target_id: string | null; changes_json: string; created_at: number;
  }[];
  assert.equal(audit.length, 1);
  const [entry] = audit;
  assert.ok(!entry.changes_json.includes(ticket), '审计内容不能包含原票');
  assert.equal(entry.actor_id, adminId);
  assert.equal(entry.target_id, null);
  assert.equal(entry.created_at, fixtureTime);
  assert.deepEqual(JSON.parse(entry.changes_json), { jti: claims.jti, exp: claims.exp });
  assert.ok(logs.length > 0, '应捕获到应用请求日志');
  assert.ok(!logs.some((line) => line.includes(ticket)), '应用日志不能包含原票');
});

test('仅管理员可拿票，并保留现有登录、CSRF 和 Origin 校验', async (t) => {
  const { db, request } = await setup(t);
  for (const id of ['leader', 'member', 'team-lead']) {
    const response = await request(id);
    assert.equal(response.statusCode, 403, id);
    assert.equal(response.json().code, 'FORBIDDEN');
  }
  assert.equal((await request()).statusCode, 401);
  const withoutCsrf = await request(adminId, { csrf: false });
  assert.equal(withoutCsrf.statusCode, 403);
  assert.equal(withoutCsrf.json().code, 'CSRF');
  const wrongOrigin = await request(adminId, { origin: 'https://other.fixture.invalid' });
  assert.equal(wrongOrigin.statusCode, 403);
  assert.equal(wrongOrigin.json().code, 'BAD_ORIGIN');
  assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action='lite_sso_ticket'").pluck().get(), 0);
});

test('没有配置一次登录密钥时返回 SSO_DISABLED', async (t) => {
  const { request } = await setup(t, { LITE_SSO_SECRET: undefined });
  const response = await request(adminId);
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().code, 'SSO_DISABLED');
});

test('一次登录密钥为空时可启动，接口返回 SSO_DISABLED', async (t) => {
  const { request } = await setup(t, { LITE_SSO_SECRET: '' });
  const response = await request(adminId);
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().code, 'SSO_DISABLED');
});

test('启动时拒绝过短的密钥和生产环境 HTTP 地址', () => {
  assert.throws(() => readConfig({ ...productionEnv, LITE_SSO_SECRET: 'x'.repeat(31) }), /LITE_SSO_SECRET/);
  assert.throws(() => readConfig({ ...productionEnv, LITE_ADMIN_ORIGIN: 'http://lite.fixture.invalid' }), /LITE_ADMIN_ORIGIN/);
});

test('可以指定对外版源', async (t) => {
  const liteOrigin = 'https://lite.fixture.invalid';
  const { request } = await setup(t, { LITE_ADMIN_ORIGIN: liteOrigin });
  const response = await request(adminId);
  assert.equal(response.statusCode, 200);
  const { url } = response.json<{ url: string }>();
  assert.ok(url.startsWith(liteOrigin + '/admin/sso#t='), '应使用配置中指定的对外版源');
});

test('对外版源为空时使用默认地址', async (t) => {
  const { request } = await setup(t, { LITE_ADMIN_ORIGIN: '' });
  const response = await request(adminId);
  assert.equal(response.statusCode, 200);
  const { url } = response.json<{ url: string }>();
  assert.ok(url.startsWith('https://lite.example.com/admin/sso#t='), '应使用默认的对外版源');
});

test('同一管理员一分钟内第 11 次返回 429，其他管理员额度独立', async (t) => {
  const { db, request, advance } = await setup(t);
  const issuedIds = new Set<string>();
  for (let count = 0; count < 10; count++) {
    const response = await request(adminId);
    assert.equal(response.statusCode, 200);
    const { url } = response.json<{ url: string }>();
    const encoded = url.split('#t=')[1].split('.')[0];
    issuedIds.add(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')).jti);
  }
  assert.equal(issuedIds.size, 10);
  assert.equal((await request(adminId)).statusCode, 429);
  assert.equal((await request(otherAdminId)).statusCode, 200);
  assert.equal((await request(adminId)).statusCode, 429);
  advance(60_001);
  assert.equal((await request(adminId)).statusCode, 200);
  assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action='lite_sso_ticket' AND actor_id=?")
    .pluck().get(adminId), 11);
});
