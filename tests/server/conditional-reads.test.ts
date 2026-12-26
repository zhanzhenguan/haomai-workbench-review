// 11-09: polled reads answer 304 (no body) when nothing but the clock changed, like /api/workspace.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../../src/server/db";
import { buildApp } from "../../src/server/app";
import { readConfig } from "../../src/server/infra/config";
import { hashPassword } from "../../src/server/auth/auth";

const password = "ConditionalReads2026";
let now = Date.parse("2026-11-09T10:00:00+08:00");
const db = openDatabase(":memory:");
let app: Awaited<ReturnType<typeof buildApp>>;
const headers: Record<string, Record<string, string>> = {};

before(async () => {
  const hash = await hashPassword(password), user = db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?)");
  user.run(randomUUID(), "管理员", "13990000000", "admin", null, hash, now, now);
  user.run(randomUUID(), "组长", "13990000001", "leader", "g1", hash, now, now);
  app = await buildApp({ db, config: readConfig({ SESSION_SECRET: "conditional-reads-test-secret-2026-11-09", COOKIE_SECURE: "false", BACKUP_ENABLED: "false" }), now: () => now, staticFiles: false });
  for (const [role, phone] of [["admin", "13990000000"], ["leader", "13990000001"]]) {
    const r = await app.inject({ method: "POST", url: "/api/auth/token/login", headers: { "x-haomai-request": "web" }, payload: { phone, password, deviceId: "conditional-" + role } });
    assert.equal(r.statusCode, 200, r.body);
    headers[role] = { authorization: "Bearer " + r.json().token, "x-device-id": "conditional-" + role, "x-haomai-request": "web" };
  }
});
after(async () => { await app.close(); db.close(); });

for (const [role, url] of [["admin", "/api/dashboard?period=day"], ["leader", "/api/dashboard?period=day"], ["admin", "/api/video-data?scope=all"], ["leader", "/api/video-data"], ["admin", "/api/benchmarks"], ["admin", "/api/benchmarks/ranking"], ["admin", "/api/admin/festivals"], ["admin", "/api/admin/ai-settings"], ["admin", "/api/admin/hot-settings"]]) {
  test(`${role} ${url}: 304 with no body until something changes`, async () => {
    const first = await app.inject({ url, headers: headers[role] });
    assert.equal(first.statusCode, 200, first.body);
    const tag = first.headers.etag as string;
    assert.match(tag, /^W\/"[A-Za-z0-9_-]+"$/);
    now += 15000; // a poll later: only the clock moved
    const again = await app.inject({ url, headers: { ...headers[role], "if-none-match": tag } });
    assert.equal(again.statusCode, 304);
    assert.equal(again.rawPayload.length, 0);
    assert.equal(again.headers.etag, tag);
    const other = await app.inject({ url, headers: { ...headers[role], "if-none-match": 'W/"something-else"' } });
    assert.equal(other.statusCode, 200);
    assert.deepEqual(Object.keys(other.json()).sort(), Object.keys(first.json()).sort());
  });
}

test("a change gives a new tag and a full answer", async () => {
  const first = await app.inject({ url: "/api/admin/hot-settings", headers: headers.admin });
  const put = await app.inject({ method: "PUT", url: "/api/admin/hot-settings", headers: { ...headers.admin, "content-type": "application/json" }, payload: { sharesThreshold: first.json().sharesThreshold + 1 } });
  assert.equal(put.statusCode, 200, put.body);
  const next = await app.inject({ url: "/api/admin/hot-settings", headers: { ...headers.admin, "if-none-match": first.headers.etag as string } });
  assert.equal(next.statusCode, 200);
  assert.notEqual(next.headers.etag, first.headers.etag);
  assert.equal(next.json().sharesThreshold, first.json().sharesThreshold + 1);
});

test("other reads, writes and errors are untouched", async () => {
  assert.equal((await app.inject({ url: "/api/admin/users", headers: headers.admin })).headers.etag, undefined);
  const denied = await app.inject({ url: "/api/admin/ai-settings", headers: headers.leader });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers.etag, undefined);
});
