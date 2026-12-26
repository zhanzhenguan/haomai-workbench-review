import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { buildApp } from "../../src/server/app";
import { openDatabase, migrations } from "../../src/server/db";
import { hashPassword, DAY } from "../../src/server/auth/auth";
import { readConfig } from "../../src/server/infra/config";
import { seedDemo, wipeDemo } from "../../scripts/demo-data";
const dir = mkdtempSync(join(tmpdir(), "haomai-round1-"));
const db = openDatabase(join(dir, "test.sqlite"));
let current = Date.parse("2026-10-24T14:30:12+08:00");
const config = readConfig({
  SESSION_SECRET: randomUUID() + randomUUID(),
  DATA_DIR: dir,
  COOKIE_SECURE: "true",
  PUBLIC_ORIGIN: "https://workbench.example.com",
});
let app: Awaited<ReturnType<typeof buildApp>>;
const password = "TestPassword2026";
const ids: Record<string, string> = {};
const webHeaders = { "x-haomai-request": "web" };
type Session = { cookie: string; csrf: string };
let loginIp = 1;
async function login(
  phone: string,
  pw = password,
  remember = true,
  remoteAddress = "203.0.113." + loginIp++,
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: webHeaders,
    payload: { phone, password: pw, remember },
    remoteAddress,
  });
  return {
    res,
    session: {
      cookie: String(res.headers["set-cookie"] || "").split(";")[0],
      csrf: res.json().csrfToken || "",
    },
  };
}
function headers(s: Session) {
  return { ...webHeaders, cookie: s.cookie, "x-haomai-csrf": s.csrf };
}
async function create(
  name: string,
  phone: string,
  role = "member",
  groupId: string | null = "g1",
  mustChange = false,
) {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    id,
    name,
    phone,
    groupId,
    role,
    await hashPassword(password),
    mustChange ? 1 : 0,
    current,
    current,
  );
  ids[name] = id;
  return id;
}
before(async () => {
  await create("管理员", "13800000000", "admin", null);
  await create("组长甲", "13800000001", "leader", "g1");
  await create("组员甲", "13800000002");
  await create("组员乙", "13800000003");
  await create("二组人员", "13800000004", "member", "g2");
  await create("新同事", "13800000005", "member", "g1", true);
  app = await buildApp({ config, db, now: () => current, staticFiles: false });
  for (const name of ["组员甲", "组员乙", "二组人员"]) {
    const user = db
      .prepare("SELECT group_id FROM users WHERE id=?")
      .get(ids[name]) as { group_id: string };
    const a = randomUUID();
    db.prepare(
      "INSERT INTO accounts(id,name,group_id,user_id) VALUES (?,?,?,?)",
    ).run(a, name + "号", user.group_id, ids[name]);
    db.prepare(
      "INSERT INTO videos(id,line,user_id,account_id,product,status,stuck_reason,submitted_at,updated_at) VALUES (?,'talk',?,?,?,'making','缺产品图',?,?)",
    ).run(randomUUID(), ids[name], a, "演示产品", current, current);
  }
});
after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
test("数据库迁移幂等、WAL、外键与追加事件约束", () => {
  assert.equal(db.pragma("journal_mode", { simple: true }), "wal");
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  assert.equal(migrations.length, process.env.HAOMAI_ISOLATE_DEMO_DATA === "1" ? 99 : 98);
  const second = openDatabase(join(dir, "test.sqlite"));
  assert.equal(
    (
      second.prepare("SELECT count(*) AS n FROM schema_migrations").get() as {
        n: number;
      }
    ).n,
    migrations.length,
  );
  second.close();
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO accounts VALUES ('bad','x','missing','missing',NULL,0)",
      )
      .run(),
  );
  const event = randomUUID();
  db.prepare(
    "INSERT INTO video_events(id,client_event_id,user_id,type,occurred_at,received_at,payload_json) VALUES (?,?,?,?,?,?,?)",
  ).run(
    event,
    randomUUID(),
    ids["组员甲"],
    "submitted",
    current,
    current,
    "{}",
  );
  assert.throws(
    () =>
      db
        .prepare("UPDATE video_events SET type=? WHERE id=?")
        .run("changed", event),
    /append-only/,
  );
});
test("cookie: HttpOnly/Secure/Lax，记住30天与不记住的会话cookie", async () => {
  const a = await login("13800000000");
  assert.equal(a.res.statusCode, 200);
  assert.match(String(a.res.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(a.res.headers["set-cookie"]), /Secure/);
  assert.match(String(a.res.headers["set-cookie"]), /SameSite=Lax/);
  assert.match(String(a.res.headers["set-cookie"]), /Max-Age=2592000/);
  const b = await login("13800000000", password, false);
  assert.doesNotMatch(String(b.res.headers["set-cookie"]), /Max-Age|Expires/);
  const me = await app.inject({
    url: "/api/auth/me",
    headers: headers(a.session),
  });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().csrfToken, a.session.csrf);
  const me2 = await app.inject({
    url: "/api/auth/me",
    headers: headers(a.session),
  });
  assert.equal(
    me2.json().csrfToken,
    a.session.csrf,
    "刷新和多个标签页不会相互作废 CSRF",
  );
});
test("登录失败统一回包，按来源渐进退避，其他网络可继续登录", async () => {
  const ip="192.0.2.20", phone="13800000003", unknown="13999999998";
  const same=await login(unknown,"wrong",true,ip);
  assert.equal(same.res.statusCode,401);
  for(let i=0;i<3;i++)assert.deepEqual((await login(phone,"wrong",true,ip)).res.json(),same.res.json());
  assert.deepEqual((await login(phone,password,true,ip)).res.json(),same.res.json());
  current+=499;
  assert.equal((await login(phone,password,true,ip)).res.statusCode,401);
  current+=1;
  assert.equal((await login(phone,"wrong",true,ip)).res.statusCode,401);
  current+=500;
  assert.equal((await login(phone,password,true,ip)).res.statusCode,401);
  db.prepare('UPDATE users SET locked_until=?,failed_attempts=5 WHERE phone=?').run(current+900000,phone);
  assert.equal((await login(phone)).res.statusCode,200);
  current+=500;
  assert.equal((await login(phone,password,true,ip)).res.statusCode,200);
});
test("按IP限速独立于账号锁定", async () => {
  let limited = false;
  for (let i = 0; i < 122; i++) {
    const res = await login("13999999999", "no", true, "192.0.2.22");
    if (res.res.statusCode === 429) {
      limited = true;
      assert.equal(res.res.json().code, "IP_RATE_LIMIT");
      break;
    }
  }
  assert.equal(limited, true);
});
test("首次登录必须改密，8位、两次一致、不能等于原密码；改密轮换会话", async () => {
  const { res, session } = await login("13800000005");
  assert.equal(res.json().mustChangePassword, true);
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: headers(session) })).json()
      .code,
    "PASSWORD_CHANGE_REQUIRED",
  );
  for (const [next, confirm] of [
    ["abc", "abc"],
    ["LongPassword", "different"],
    [password, password],
  ]) {
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/password",
      headers: headers(session),
      payload: {
        currentPassword: password,
        newPassword: next,
        confirmPassword: confirm,
      },
    });
    assert.equal(r.statusCode, 400);
  }
  const changed = await app.inject({
    method: "POST",
    url: "/api/auth/password",
    headers: headers(session),
    payload: {
      currentPassword: password,
      newPassword: "PersonalPassword2026",
      confirmPassword: "PersonalPassword2026",
    },
  });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().user.mustChangePassword, false);
  assert.match(String(changed.headers["set-cookie"]), /Max-Age=2592000/);
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers: headers(session) }))
      .statusCode,
    401,
  );
  assert.equal((await login("13800000005", password)).res.statusCode, 401);
  assert.equal(
    (await login("13800000005", "PersonalPassword2026")).res.statusCode,
    200,
  );
  const row = db
    .prepare("SELECT password_hash FROM users WHERE id=?")
    .get(ids["新同事"]) as { password_hash: string };
  assert.match(row.password_hash, /^\$argon2id\$/);
  assert.doesNotMatch(row.password_hash, /PersonalPassword/);
});
test("未勾记住的首次改密后仍为会话cookie，服务端12小时", async () => {
  const id = await create("会话同事", "13800000006", "member", "g1", true);
  const { session } = await login("13800000006", password, false);
  const result = await app.inject({
    method: "POST",
    url: "/api/auth/password",
    headers: headers(session),
    payload: {
      currentPassword: password,
      newPassword: "SessionOnlyPassword",
      confirmPassword: "SessionOnlyPassword",
    },
  });
  assert.equal(result.statusCode, 200);
  assert.doesNotMatch(String(result.headers["set-cookie"]), /Max-Age|Expires/);
  const active = db
    .prepare(
      "SELECT expires_at-created_at AS ttl FROM sessions WHERE user_id=? AND revoked_at IS NULL",
    )
    .all(id) as { ttl: number }[];
  assert.deepEqual(active, [{ ttl: DAY / 2 }]);
});
test("角色数据隔离：组长只看本组，组员只看自己且看不到卡住原因", async () => {
  const leader = (await login("13800000001")).session,
    member = (await login("13800000002")).session;
  const lv = (
    await app.inject({ url: "/api/videos", headers: headers(leader) })
  ).json().videos;
  assert.equal(lv.length, 2);
  assert.ok(lv.every((v: { userId: string }) => v.userId !== ids["二组人员"]));
  const mv = (
    await app.inject({ url: "/api/videos", headers: headers(member) })
  ).json().videos;
  assert.equal(mv.length, 1);
  assert.equal(mv[0].userId, ids["组员甲"]);
  assert.equal("stuckReason" in mv[0], false);
  assert.equal(
    (await app.inject({ url: "/api/admin/users", headers: headers(leader) }))
      .statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/admin/users/" + ids["组员乙"],
        headers: headers(member),
      })
    ).statusCode,
    403,
  );
  const la = (
    await app.inject({ url: "/api/accounts", headers: headers(leader) })
  ).json().accounts;
  assert.ok(la.every((a: { groupId: string }) => a.groupId === "g1"));
  const mg = (
    await app.inject({ url: "/api/groups", headers: headers(member) })
  ).json();
  assert.deepEqual(
    mg.map((g: { id: string }) => g.id),
    ["g1"],
  );
});
test("CSRF、跨站Origin、未认证写请求与管理员权限拦截", async () => {
  const s = (await login("13800000000")).session;
  const input = {
    name: "CSRF测试",
    phone: "13800000009",
    groupId: "g1",
    role: "member",
  };
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/admin/users",
        headers: { ...webHeaders, cookie: s.cookie },
        payload: input,
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/admin/users",
        headers: { ...headers(s), origin: "https://attacker.example" },
        payload: input,
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { phone: "13800000000", password },
      })
    ).statusCode,
    403,
  );
});
test("建号、脱敏、唯一手机号、管理员编辑全号、改组即生效、日志不含密码", async () => {
  const s = (await login("13800000000")).session;
  const body = {
    name: "李娜",
    phone: "138 0013 8888",
    groupId: "g2",
    role: "leader",
    accounts: ["新视频号"],
  };
  const made = await app.inject({
    method: "POST",
    url: "/api/admin/users",
    headers: headers(s),
    payload: body,
  });
  assert.equal(made.statusCode, 201);
  assert.match(made.json().initialPassword, /^\d{6}$/);
  assert.equal(made.json().loginUrl, config.publicOrigin);
  assert.equal(made.json().phone, "13800138888");
  const id = made.json().user.id;
  const list = (
    await app.inject({ url: "/api/admin/users", headers: headers(s) })
  ).json();
  const p = list.people.find((u: { id: string }) => u.id === id);
  assert.equal(p.phone, "138****8888");
  assert.equal("initialPassword" in p, false);
  assert.equal("password_hash" in p, false);
  const detail = (
    await app.inject({ url: "/api/admin/users/" + id, headers: headers(s) })
  ).json();
  assert.equal(detail.phone, "13800138888");
  const searched = (
    await app.inject({
      url: "/api/admin/users?q=13800138888",
      headers: headers(s),
    })
  ).json().people;
  assert.equal(searched.length, 1);
  assert.equal(searched[0].id, id);
  assert.equal(searched[0].phone, "138****8888");
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/admin/users",
        headers: headers(s),
        payload: body,
      })
    ).statusCode,
    409,
  );
  const edited = await app.inject({
    method: "PATCH",
    url: "/api/admin/users/" + id,
    headers: headers(s),
    payload: { ...body, phone: "13800138888", groupId: "g4", role: "member" },
  });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().user.groupId, "g4");
  assert.equal(
    (
      db.prepare("SELECT group_id FROM accounts WHERE user_id=?").get(id) as {
        group_id: string;
      }
    ).group_id,
    "g4",
  );
  const logs = (
    await app.inject({ url: "/api/admin/audit", headers: headers(s) })
  ).json().logs;
  assert.ok(logs.some((l: { action: string }) => l.action === "create_user"));
  assert.doesNotMatch(
    JSON.stringify(logs),
    new RegExp(made.json().initialPassword),
  );
  assert.doesNotMatch(JSON.stringify(logs), /password_hash|\$argon2id/);
});
test("好麦Bearer 30天、设备绑定、换账号作废、管理员作废、重置解锁并撤销所有会话", async () => {
  const tokenLogin = async () =>
    app.inject({
      method: "POST",
      url: "/api/auth/token/login",
      payload: {
        phone: "13800000002",
        password,
        deviceId: "pc-test",
        clientVersion: "0.2.24",
        remember: false,
      },
      headers: webHeaders,
    });
  const t = await tokenLogin();
  assert.equal(t.statusCode, 200);
  assert.equal(t.json().expiresAt - current, 30 * DAY);
  const th = {
    authorization: "Bearer " + t.json().token,
    "x-device-id": "pc-test",
  };
  const unicode = await app.inject({
    method: "POST",
    url: "/api/auth/token/login",
    payload: { phone: "13800000002", password, deviceId: "中文设备" },
    headers: webHeaders,
  });
  assert.equal(unicode.statusCode, 400);
  assert.equal(
    (
      await app.inject({
        url: "/api/videos",
        headers: { ...th, "x-device-id": "wrong" },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: th })).statusCode,
    200,
  );
  const admin = (await login("13800000000")).session;
  const tokens = (
    await app.inject({
      url: "/api/admin/users/" + ids["组员甲"] + "/tokens",
      headers: headers(admin),
    })
  ).json().tokens;
  assert.equal("token_hash" in tokens[0], false);
  assert.equal(
    (
      await app.inject({
        method: "DELETE",
        url: "/api/admin/tokens/" + tokens[0].id,
        headers: headers(admin),
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: th })).statusCode,
    401,
  );
  const t2 = await tokenLogin();
  const h2 = {
    authorization: "Bearer " + t2.json().token,
    "x-device-id": "pc-test",
  };
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/auth/logout", headers: h2 }))
      .statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: h2 })).statusCode,
    401,
  );
  const web = (await login("13800000002")).session;
  db.prepare(
    "UPDATE users SET failed_attempts=5,locked_until=? WHERE id=?",
  ).run(current + 900000, ids["组员甲"]);
  const reset = await app.inject({
    method: "POST",
    url: "/api/admin/users/" + ids["组员甲"] + "/reset-password",
    headers: headers(admin),
    payload: {},
  });
  assert.equal(reset.statusCode, 200);
  assert.match(reset.json().initialPassword, /^\d{6}$/);
  assert.equal(reset.json().loginUrl, config.publicOrigin);
  assert.equal(reset.json().phone, "13800000002");
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: headers(web) }))
      .statusCode,
    401,
  );
  assert.equal(
    (await login("13800000002", reset.json().initialPassword)).res.json()
      .mustChangePassword,
    true,
  );
  const record = db
    .prepare("SELECT failed_attempts,locked_until FROM users WHERE id=?")
    .get(ids["组员甲"]);
  assert.deepEqual(record, { failed_attempts: 0, locked_until: null });
});
test("角色变动立即收窄已登录会话；停用撤销会话；保护最后一个管理员", async () => {
  const admin = (await login("13800000000")).session;
  const leader = (await login("13800000001")).session;
  const update = {
    name: "组长甲",
    phone: "13800000001",
    groupId: "g2",
    role: "member",
    status: "active",
    accounts: [],
  };
  assert.equal(
    (
      await app.inject({
        method: "PATCH",
        url: "/api/admin/users/" + ids["组长甲"],
        headers: headers(admin),
        payload: update,
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: headers(leader) })).json()
      .videos.length,
    0,
  );
  assert.equal(
    (
      await app.inject({
        method: "PATCH",
        url: "/api/admin/users/" + ids["组长甲"],
        headers: headers(admin),
        payload: { ...update, status: "disabled" },
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/videos", headers: headers(leader) }))
      .statusCode,
    401,
  );
  const bad = await app.inject({
    method: "PATCH",
    url: "/api/admin/users/" + ids["管理员"],
    headers: headers(admin),
    payload: {
      name: "管理员",
      phone: "13800000000",
      groupId: "g1",
      role: "member",
      accounts: [],
    },
  });
  assert.equal(bad.json().code, "LAST_ADMIN");
});
function multipartBody(filename: string, content: Buffer) {
  const boundary = "test-" + randomUUID();
  return {
    headers: { "content-type": "multipart/form-data; boundary=" + boundary },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}
test("CSV/XLSX批量导入：坏行整批回滚、重复校验、密码只返回一次", async () => {
  const admin = (await login("13800000000", password, true, "192.0.2.55"))
    .session;
  const bad = multipartBody(
    "bad.csv",
    Buffer.from(
      "名字,手机号,组,身份\n导入甲,13800000101,爆发组,组员\n导入乙,123,二组,组员",
    ),
  );
  const invalid = await app.inject({
    method: "POST",
    url: "/api/admin/users/import",
    headers: { ...headers(admin), ...bad.headers },
    payload: bad.payload,
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().errors[0].row, 3);
  assert.equal(
    db.prepare("SELECT 1 FROM users WHERE phone=?").get("13800000101"),
    undefined,
  );
  const good = multipartBody(
    "good.csv",
    Buffer.from(
      "\uFEFF名字,手机号,组,身份\n导入甲,13800000101,爆发组,组员\n导入乙,13800000102,二组,组长",
    ),
  );
  const result = await app.inject({
    method: "POST",
    url: "/api/admin/users/import",
    headers: { ...headers(admin), ...good.headers },
    payload: good.payload,
  });
  assert.equal(result.statusCode, 201);
  assert.equal(result.json().created.length, 2);
  assert.equal(result.json().created[0].phone, "13800000101");
  assert.equal(result.json().created[0].loginUrl, config.publicOrigin);
  const duplicate = await app.inject({
    method: "POST",
    url: "/api/admin/users/import",
    headers: { ...headers(admin), ...good.headers },
    payload: good.payload,
  });
  assert.equal(duplicate.statusCode, 400);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("名单");
  sheet.addRow(["名字", "手机号", "组", "身份"]);
  sheet.addRow(["表格同事", "13800000103", "三组", "组员"]);
  const xlsx = multipartBody(
    "people.xlsx",
    Buffer.from(await book.xlsx.writeBuffer()),
  );
  const x = await app.inject({
    method: "POST",
    url: "/api/admin/users/import",
    headers: { ...headers(admin), ...xlsx.headers },
    payload: xlsx.payload,
  });
  assert.equal(x.statusCode, 201);
  assert.match(x.json().created[0].initialPassword, /^\d{6}$/);
});
test("未记住网页12小时、记住网页和Bearer30天：到期边界即时失效", async () => {
  const start = current;
  const short = (await login("13800000000", password, false)).session;
  const long = (await login("13800000000", password, true)).session;
  const token = await app.inject({
    method: "POST",
    url: "/api/auth/token/login",
    headers: webHeaders,
    payload: {
      phone: "13800000000",
      password,
      deviceId: "ttl-test",
      remember: false,
    },
  });
  assert.equal(token.statusCode, 200);
  assert.equal(token.json().expiresAt - start, 30 * DAY);
  const bearer = {
    authorization: "Bearer " + token.json().token,
    "x-device-id": "ttl-test",
  };
  const status = async (h: Record<string, string>) =>
    (await app.inject({ url: "/api/auth/me", headers: h })).statusCode;
  current = start + DAY / 2 - 1;
  assert.equal(await status(headers(short)), 200);
  current++;
  assert.equal(await status(headers(short)), 401);
  assert.equal(await status(headers(long)), 200);
  assert.equal(await status(bearer), 200);
  current = start + 30 * DAY - 1;
  assert.equal(await status(headers(long)), 200);
  assert.equal(await status(bearer), 200);
  current++;
  assert.equal(await status(headers(long)), 401);
  assert.equal(await status(bearer), 401);
  assert.equal(config.trustProxy, false);
});
test("演示数据约41人、数百条片子；wipe只清带标记数据，保护真实关联", async () => {
  const other = openDatabase(":memory:");
  try {
    const demoNow = Date.now();
    const credentials = await seedDemo(other, { now: demoNow });
    assert.equal(credentials.length, 41);
    assert.ok(
      (other.prepare("SELECT COUNT(*) AS n FROM videos").get() as { n: number })
        .n >= 200,
    );
    assert.ok(credentials.every((c) => /^\d{6}$/.test(c.initialPassword)));
    const mix = other
      .prepare(
        "SELECT COUNT(*) AS total,SUM(status='published') AS published,MIN(CASE WHEN status='making' THEN submitted_at END) AS oldestMaking FROM videos",
      )
      .get() as any;
    assert.ok(mix.published / mix.total > 0.7, "老片多数已发");
    assert.ok(
      mix.oldestMaking >= demoNow - 4 * DAY,
      "不再有几个月前仍正在做的片子",
    );
    assert.ok(
      (
        other
          .prepare(
            "SELECT COUNT(DISTINCT n) AS n FROM (SELECT user_id,COUNT(*) AS n FROM videos GROUP BY user_id)",
          )
          .get() as any
      ).n >= 10,
      "每人的作品数有明显差异",
    );
    const stuck = other
      .prepare(
        "SELECT u.group_id,COUNT(*) AS n FROM videos v JOIN users u ON u.id=v.user_id WHERE v.status='making' AND v.submitted_at<? GROUP BY u.group_id",
      )
      .all(demoNow - 4 * 3600000) as any[];
    assert.equal(stuck.length, 4);
    assert.ok(
      stuck.every((g) => g.n >= 2 && g.n <= 3),
      "每组只有两三条真卡住",
    );
    assert.equal(
      (
        other
          .prepare(
            "SELECT COUNT(*) AS n FROM accounts WHERE last_published_at<=?",
          )
          .get(demoNow - 3 * DAY) as any
      ).n,
      2,
      "只留两个停更号",
    );
    assert.ok(
      (
        other
          .prepare(
            "SELECT COUNT(*) AS n FROM videos WHERE status='ready' AND ready_at<?",
          )
          .get(demoNow - DAY) as any
      ).n > 0,
    );
    assert.ok(
      (
        other
          .prepare(
            "SELECT COUNT(DISTINCT shares) AS shares,COUNT(DISTINCT plays) AS plays FROM account_stats",
          )
          .get() as any
      ).shares > 5,
    );
    const real = randomUUID();
    other
      .prepare(
        "INSERT INTO users(id,name,phone,role,password_hash,created_at,updated_at,must_change_password) VALUES (?,'真实管理员','18800000000','admin','hash',0,0,0)",
      )
      .run(real);
    const owner = credentials.find((c) => c.role === "member")!;
    other
      .prepare(
        "INSERT INTO accounts(id,name,group_id,user_id,demo) VALUES ('real-account','真实号','g1',?,0)",
      )
      .run(owner.id);
    assert.throws(() => wipeDemo(other), /真实/);
    other.prepare("DELETE FROM accounts WHERE id='real-account'").run();
    assert.equal(wipeDemo(other), 41);
    assert.ok(other.prepare("SELECT 1 FROM users WHERE id=?").get(real));
    assert.equal(
      (other.prepare("SELECT COUNT(*) AS n FROM videos").get() as { n: number })
        .n,
      0,
    );
  } finally {
    other.close();
  }
});
test("网页入口源码中不包含外网CDN", () => {
  const html = readFileSync("src/web/index.html", "utf8");
  assert.doesNotMatch(html, /https?:\/\//);
});
