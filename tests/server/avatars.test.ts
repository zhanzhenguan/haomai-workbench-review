import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { buildApp } from "../../src/server/app";
import { createSession, hashPassword } from "../../src/server/auth/auth";
import { readConfig } from "../../src/server/infra/config";
import { openDatabase, migrations } from "../../src/server/db";
import { testOutput } from "../helpers/test-output";

const root = mkdtempSync(resolve(testOutput, "avatars-api-"));
const db = openDatabase(resolve(root, "test.sqlite"));
const config = readConfig({ DATA_DIR: root, SESSION_SECRET: randomUUID() + randomUUID(), COOKIE_SECURE: "false" });
const ids = [randomUUID(), randomUUID()], now = Date.now();
let app: Awaited<ReturnType<typeof buildApp>>, jpeg: Buffer;
const headers: Record<string, string>[] = [];
function multipart(bytes: Buffer, type = "image/jpeg") {
  const boundary = "avatar-fixture-boundary";
  return { headers: { "content-type": "multipart/form-data; boundary=" + boundary }, payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="photo.jpg"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}
async function upload(bytes = jpeg, type = "image/jpeg", owner = 0, url = "/api/me/avatar") {
  const body = multipart(bytes, type);
  return app.inject({ method: "PUT", url, headers: { ...headers[owner], ...body.headers }, payload: body.payload });
}
const me = async (owner = 0) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: headers[owner] })).json().user;
before(async () => {
  const password = await hashPassword("Synthetic2026");
  for (const [i, id] of ids.entries()) {
    db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,'g1','member',?,0,?,?)").run(id, i ? "小周" : " alice ", "1380000000" + i, password, now, now);
    const s = createSession(db, config, id, "token", now, "avatar-device-" + i);
    headers.push({ authorization: "Bearer " + s.token, "x-device-id": "avatar-device-" + i, "x-haomai-request": "web" });
  }
  jpeg = await sharp({ create: { width: 256, height: 256, channels: 3, background: "#507a65" } }).jpeg().toBuffer();
  app = await buildApp({ config, db, staticFiles: false });
});
after(async () => { await app?.close(); db.close(); });
test("self upload is an atomic JPEG and me/login expose the filesystem version", async () => {
  assert.equal((await me()).avatarAt, 0);
  const r = await upload(); assert.equal(r.statusCode, 200, r.body);
  assert.ok(r.json().avatarAt > 0); assert.equal((await me()).avatarAt, r.json().avatarAt);
  assert.deepEqual(readFileSync(resolve(root, "media/avatars", ids[0] + ".jpg")), jpeg);
  assert.equal(readdirSync(resolve(root, "media/avatars")).some(n => n.endsWith(".tmp")), false);
  const login = await app.inject({ method: "POST", url: "/api/auth/token/login", headers: { "x-haomai-request": "web" }, payload: { phone: "13800000000", password: "Synthetic2026", deviceId: "new-avatar-device" } });
  assert.equal(login.statusCode, 200, login.body); assert.equal(login.json().user.avatarAt, r.json().avatarAt);
});
test("another signed-in user can fetch a versioned photo; anonymous and missing are denied", async () => {
  const at = (await me()).avatarAt, url = `/api/avatars/${ids[0]}?v=${at}`;
  const r = await app.inject({ method: "GET", url, headers: headers[1] });
  assert.equal(r.statusCode, 200); assert.match(String(r.headers["content-type"]), /image\/jpeg/); assert.match(String(r.headers["cache-control"]), /private.*immutable/); assert.deepEqual(r.rawPayload, jpeg);
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: `/api/avatars/${ids[1]}`, headers: headers[0] })).statusCode, 404);
});
test("another account has no endpoint to edit or delete this user's photo", async () => {
  const before = (await me()).avatarAt;
  assert.equal((await upload(jpeg, "image/jpeg", 1, `/api/avatars/${ids[0]}`)).statusCode, 404);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/me/avatar/${ids[0]}`, headers: headers[1] })).statusCode, 404);
  assert.equal((await me()).avatarAt, before); assert.equal((await me(1)).avatarAt, 0);
});
test("oversized, non-JPEG, truncated and forged JPEG are rejected without replacing the photo", async () => {
  const before = (await me()).avatarAt;
  for (const [bytes, type, expected] of [
    [Buffer.alloc(256 * 1024 + 1, 1), "image/jpeg", 413],
    [await sharp(jpeg).png().toBuffer(), "image/png", 400],
    [jpeg.subarray(0, jpeg.length - 2), "image/jpeg", 400],
    [Buffer.from([255, 216, 255, 1, 2, 3, 255, 217]), "image/jpeg", 400],
  ] as [Buffer, string, number][]) { const r = await upload(bytes, type); assert.equal(r.statusCode, expected, r.body); }
  assert.equal((await me()).avatarAt, before);
});
test("replacement advances avatarAt and an unversioned URL is not permanently cached", async () => {
  const before = (await me()).avatarAt, r = await upload(); assert.equal(r.statusCode, 200, r.body); assert.ok(r.json().avatarAt > before);
  const fetched = await app.inject({ method: "GET", url: `/api/avatars/${ids[0]}`, headers: headers[0] }); assert.equal(fetched.headers["cache-control"], "private, no-store");
});
test("delete affects only self, is repeatable, and me returns zero without a migration", async () => {
  assert.equal((await upload(jpeg, "image/jpeg", 1)).statusCode, 200);
  for (let i = 0; i < 2; i++) { const r = await app.inject({ method: "DELETE", url: "/api/me/avatar", headers: headers[0] }); assert.equal(r.statusCode, 200); assert.equal(r.json().avatarAt, 0); }
  assert.equal((await me()).avatarAt, 0); assert.ok((await me(1)).avatarAt > 0);
  assert.equal((await app.inject({ method: "GET", url: `/api/avatars/${ids[0]}`, headers: headers[1] })).statusCode, 404);
  assert.equal(migrations.filter(m=>m.version<=9).length,9);
  // 头像功能本身不需要迁移（看前 9 个）。11-13 bc02ac7 的第 34 号 outfit_avatar 是服装库的形象图，跟用户头像无关。
  assert.ok(migrations.filter(m=>m.version<=9).every(m=>!m.name.includes('avatar')));
});
