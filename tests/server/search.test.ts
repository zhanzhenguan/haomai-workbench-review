import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildApp } from "../../src/server/app";
import { COOKIE, createSession } from "../../src/server/auth/auth";
import { readConfig } from "../../src/server/infra/config";
import { openDatabase } from "../../src/server/db";

const now = Date.UTC(2026, 11, 5);
const dataDir = mkdtempSync(join(tmpdir(), "hm-search-"));
const config = readConfig({ DATA_DIR: dataDir, SESSION_SECRET: randomBytes(32).toString("hex") });
const db = openDatabase(":memory:");
const empty = { people: [], accounts: [], talents: [], products: [] };
let app: Awaited<ReturnType<typeof buildApp>>;

function headers(userId: string, kind: "web" | "token" = "web") {
  const deviceId = "search-fixture-device";
  const session = createSession(db, config, userId, kind, now, kind === "token" ? deviceId : undefined);
  return kind === "web"
    ? { cookie: `${COOKIE}=${session.token}` }
    : { authorization: `Bearer ${session.token}`, "x-device-id": deviceId };
}

function search(userId: string, q: string, kind: "web" | "token" = "web") {
  return app.inject({ url: "/api/search", query: { q }, headers: headers(userId, kind) });
}

before(async () => {
  const addGroup = db.prepare("INSERT INTO groups(id, name, demo, created_at) VALUES (?, ?, ?, ?)");
  const addUser = db.prepare(`INSERT INTO users
    (id, name, phone, group_id, role, demo, password_hash, must_change_password, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '', 0, ?, ?)`);
  let phone = 15000000000;
  function person(id: string, name: string, group: string | null, role = "member", demo = 0) {
    addUser.run(id, name, String(++phone), group, role, demo, now, now);
  }
  const account = db.prepare(`INSERT INTO accounts(id, name, user_id, group_id, finder_id, demo)
    SELECT ?, ?, id, group_id, ?, demo FROM users WHERE id = ?`);
  const talent = db.prepare("INSERT INTO library_talents(id, name, demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  const product = db.prepare("INSERT INTO library_products(id, name, demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  const alias = db.prepare("INSERT INTO library_product_aliases(product_id, alias) VALUES (?, ?)");

  db.transaction(() => {
    addGroup.run("east", "搜索甲组", 0, now);
    addGroup.run("west", "搜索乙组", 0, now);
    addGroup.run("demo", "搜索演示组", 1, now);
    person("admin", "正式管理员", null, "admin");
    person("leader", "甲组负责人", "east", "leader");
    person("member", "河岸一组员", "east");
    person("team-lead", "甲组带教", "east");
    person("other", "河岸二组员", "west");
    person("demo-admin", "演示管理员", null, "admin", 1);
    person("demo-member", "演示专用组员", "demo", "member", 1);
    db.prepare("UPDATE users SET team_lead = 1 WHERE id = ?").run("team-lead");

    account.run("east-channel", "河岸一号", "WxRiverEast", "member");
    account.run("west-channel", "河岸二号", "WxRiverWest", "other");
    account.run("demo-channel", "演示专用号", "WxDemo", "demo-member");
    talent.run("host", "河岸主播", 0, now, now);
    talent.run("demo-host", "演示专用主播", 1, now, now);
    product.run("tea", "清茶", 0, now, now);
    alias.run("tea", "河岸清茶");
    alias.run("tea", "河岸RiverTea");
    product.run("demo-tea", "演示专用茶", 1, now, now);
    alias.run("demo-tea", "演示别称");

    person("disabled", "已下架组员", "east");
    db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run("disabled");
    account.run("disabled-owner-channel", "已下架主人的号", null, "disabled");
    account.run("retired-channel", "已下架旧号", "RetiredFinder", "member");
    db.prepare("UPDATE accounts SET retired_at = ? WHERE id = ?").run(now, "retired-channel");
    talent.run("deleted-host", "已下架主播", 0, now, now);
    product.run("deleted-product", "已下架产品", 0, now, now);
    alias.run("deleted-product", "已下架别名");
    db.prepare("UPDATE library_talents SET deleted_at = ? WHERE id = ?").run(now, "deleted-host");
    db.prepare("UPDATE library_products SET deleted_at = ? WHERE id = ?").run(now, "deleted-product");

    const punctuation = `%_'"`;
    person("punct-person", "符号组员" + punctuation, "east");
    account.run("punct-account", "符号视频号" + punctuation, null, "member");
    talent.run("punct-talent", "符号主播" + punctuation, 0, now, now);
    product.run("punct-product", "符号产品", 0, now, now);
    alias.run("punct-product", "符号别名" + punctuation);
    for (let index = 1; index <= 10; index++) {
      const suffix = String(index).padStart(2, "0");
      person("person-" + suffix, "限额组员" + suffix, "east");
      account.run("account-" + suffix, "限额视频号" + suffix, null, "member");
      talent.run("talent-" + suffix, "限额达人" + suffix, 0, now, now);
      product.run("product-" + suffix, "限额产品" + suffix, 0, now, now);
    }
  })();
  app = await buildApp({ db, config, now: () => now, staticFiles: false });
});

after(async () => {
  await app?.close();
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test("网页和客户端都只允许管理员、组长搜索", async () => {
  for (const kind of ["web", "token"] as const) {
    for (const id of ["admin", "leader"]) assert.equal((await search(id, "河岸", kind)).statusCode, 200);
    for (const id of ["member", "team-lead"]) assert.equal((await search(id, "河岸", kind)).statusCode, 403);
  }
  assert.equal((await app.inject({ url: "/api/search?q=河岸" })).statusCode, 401);
  const wrongDevice = { ...headers("leader", "token"), "x-device-id": "different-fixture-device" };
  assert.equal((await app.inject({ url: "/api/search?q=河岸", headers: wrongDevice })).statusCode, 403);
});

const eastPerson = { id: "member", name: "河岸一组员", groupName: "搜索甲组", role: "member" };
const westPerson = { id: "other", name: "河岸二组员", groupName: "搜索乙组", role: "member" };
const eastAccount = { id: "east-channel", name: "河岸一号", ownerName: eastPerson.name, groupName: eastPerson.groupName };
const westAccount = { id: "west-channel", name: "河岸二号", ownerName: westPerson.name, groupName: westPerson.groupName };
const library = { talents: [{ id: "host", name: "河岸主播" }], products: [{ id: "tea", name: "清茶" }] };

test("管理员跨组搜，组长只搜本组的人和号，两人都能搜到本环境的资料库", async () => {
  assert.deepEqual((await search("admin", "河岸")).json(), {
    people: [eastPerson, westPerson], accounts: [eastAccount, westAccount], ...library,
  });
  assert.deepEqual((await search("leader", "河岸")).json(), { people: [eastPerson], accounts: [eastAccount], ...library });
  for (const q of [westPerson.name, westAccount.name, "wxriverwest"]) assert.deepEqual((await search("leader", q)).json(), empty);
  assert.deepEqual((await search("leader", "WxRiVeReAsT")).json(), { ...empty, accounts: [eastAccount] });
});

test("四组结果双向隔离 demo 和正式数据，别名也按产品的环境筛选", async () => {
  assert.deepEqual((await search("demo-admin", "河岸")).json(), empty);
  assert.deepEqual((await search("admin", "演示专用")).json(), empty);
  assert.deepEqual((await search("leader", "演示别称")).json(), empty);
  const demo = (await search("demo-admin", "演示专用")).json();
  for (const rows of Object.values(demo) as unknown[][]) assert.equal(rows.length, 1);
  assert.deepEqual((await search("demo-admin", "演示别称")).json().products, [{ id: "demo-tea", name: "演示专用茶" }]);
});

test("手机号可查，结果只回展示字段，小组长和组长身份各自正确", async () => {
  const phone = db.prepare("SELECT phone FROM users WHERE id = ?").pluck().get("member") as string;
  const response = await search("leader", phone);
  assert.deepEqual(response.json(), { ...empty, people: [eastPerson] });
  assert.equal(response.body.includes(phone), false);
  assert.deepEqual((await search("admin", "甲组负责人")).json().people, [
    { id: "leader", name: "甲组负责人", groupName: "搜索甲组", role: "leader" },
  ]);
  assert.deepEqual((await search("leader", "甲组带教")).json().people, [
    { id: "team-lead", name: "甲组带教", groupName: "搜索甲组", role: "teamLead" },
  ]);
  assert.deepEqual((await search("admin", "正式管理员")).json(), empty);
  assert.doesNotMatch((await search("admin", "河岸")).body, /"[^"]*(?:password|token|session|device|phone)[^"]*"\s*:/i);
});

test("停用员工、停用号、已删除的达人和产品均不显示", async () => {
  assert.deepEqual((await search("admin", "已下架")).json(), empty);
  assert.deepEqual((await search("leader", "retiredfinder")).json(), empty);
});

test("搜索词先去首尾空白，再按 1 到 50 个字符校验", async () => {
  for (const q of ["", "   ", "搜".repeat(51), "🌱".repeat(51)]) assert.equal((await search("admin", q)).statusCode, 400);
  for (const q of ["搜", "搜".repeat(50), "  " + "🌱".repeat(50) + "  "]) assert.equal((await search("leader", q)).statusCode, 200);
  assert.equal((await app.inject({ url: "/api/search", headers: headers("admin") })).statusCode, 400);
  assert.equal((await app.inject({ url: "/api/search?q=a&q=b", headers: headers("admin") })).statusCode, 400);
  assert.deepEqual((await search("leader", "  rIvErTeA  ")).json(), { ...empty, products: library.products });
});

test("百分号、下划线和引号在四组搜索里都只匹配字面值", async () => {
  for (const q of ["%", "_", "'", '"']) {
    const response = await search("admin", q);
    assert.equal(response.statusCode, 200);
    const { people, accounts, talents, products } = response.json();
    assert.deepEqual([people, accounts, talents, products].map(rows => rows.map((row: { id: string }) => row.id)),
      [["punct-person"], ["punct-account"], ["punct-talent"], ["punct-product"]]);
  }
});

test("四组各取前八条，排序稳定", async () => {
  const result = (await search("admin", "限额")).json<Record<string, { id: string }[]>>();
  for (const [group, prefix] of Object.entries({ people: "person", accounts: "account", talents: "talent", products: "product" })) {
    const expected = Array.from({ length: 8 }, (_, i) => prefix + "-" + String(i + 1).padStart(2, "0"));
    assert.deepEqual(result[group].map(row => row.id), expected);
  }
});
