import { before, beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../../src/server/db";
import { buildApp } from "../../src/server/app";
import { readConfig } from "../../src/server/infra/config";
import { DAY, hashPassword } from "../../src/server/auth/auth";
import {
  dayStart,
  periodStart,
  shiftPeriod,
  getDashboard,
  elapsedWork,
} from "../../src/server/modules/dashboard/dashboard-service";
import { getUser } from "../../src/server/auth/auth";
import { hotRanking } from "../../src/server/modules/hot/hot-ranking";
import type { Dashboard } from "../../src/shared/core/dashboard";
const fixed = Date.parse("2026-10-24T14:30:12+08:00"),
  password = "DashboardTest2026";
let now = fixed,
  hash = "",
  db: ReturnType<typeof openDatabase>,
  app: Awaited<ReturnType<typeof buildApp>>;
const ids = {
  admin: randomUUID(),
  leader: randomUUID(),
  a: randomUUID(),
  c: randomUUID(),
  b: randomUUID(),
  leaderB: randomUUID(),
  aa: randomUUID(),
  ab: randomUUID(),
  ac: randomUUID(),
};
let tokens: Record<string, Record<string, string>>;
before(async () => {
  hash = await hashPassword(password);
});
beforeEach(async () => {
  now = fixed;
  db = openDatabase(":memory:");
  tokens = {};
  for (const [i, [key, role, group]] of [
    ["admin", "admin", null],
    ["leader", "leader", "g1"],
    ["a", "member", "g1"],
    ["c", "member", "g1"],
    ["b", "member", "g2"],
    ["leaderB", "leader", "g2"],
  ].entries()) {
    db.prepare(
      "INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?)",
    ).run(
      ids[key as keyof typeof ids],
      key === "c" ? "=测试公式" : key,
      "1380000000" + i,
      role,
      group,
      hash,
      now - 30 * DAY,
      now,
    );
  }
  for (const [key, name, owner, group] of [
    ["aa", "甲号", "a", "g1"],
    ["ac", "丙号", "c", "g1"],
    ["ab", "乙号", "b", "g2"],
  ])
    db.prepare(
      "INSERT INTO accounts(id,name,user_id,group_id,last_published_at) VALUES (?,?,?,?,?)",
    ).run(
      ids[key as keyof typeof ids],
      name,
      ids[owner as keyof typeof ids],
      group,
      now,
    );
  const config = readConfig({
    SESSION_SECRET: randomUUID() + randomUUID(),
    COOKIE_SECURE: "true",
  });
  app = await buildApp({ config, db, now: () => now, staticFiles: false });
  for (const [key, phone] of [
    ["admin", "13800000000"],
    ["leader", "13800000001"],
    ["a", "13800000002"],
    ["leaderB", "13800000005"],
  ]) {
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/token/login",
      headers: { "x-haomai-request": "web" },
      payload: {
        phone,
        password,
        deviceId: "dashboard-" + key,
        clientVersion: "0.2.24",
      },
    });
    assert.equal(r.statusCode, 200);
    tokens[key] = {
      authorization: "Bearer " + r.json().token,
      "x-device-id": "dashboard-" + key,
    };
  }
});
afterEach(async () => {
  await app.close();
  db.close();
});
function video({
  owner = ids.a,
  account = ids.aa,
  at = now - 3600000,
  status = "making",
  readyAt = null,
  reason = null,
  product = "产品甲",
}: {
  owner?: string;
  account?: string;
  at?: number;
  status?: string;
  readyAt?: number | null;
  reason?: string | null;
  product?: string;
} = {}) {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,status,stuck_reason,submitted_at,ready_at,updated_at) VALUES (?,'talk',?,?,?,'文案第一句。第二句',58,?,?,?,?,?)",
  ).run(id, owner, account, product, status, reason, at, readyAt, at);
  return id;
}
function publish(id: string, at: number, accountId = ids.aa) {
  db.prepare(
    "UPDATE videos SET status='published',published_at=? WHERE id=?",
  ).run(at, id);
  db.prepare(
    "INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,created_at) VALUES (?,?,?,?,'published',1,?)",
  ).run(randomUUID(), id, accountId, at, at);
}
test('最近片子：组长和管理员共用服务器命名及数字人达人',async()=>{
  const id=video({status:'ready',product:'秋梨膏'});
  db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo) VALUES(?,?,?,?,?,'','submit',1,?,?,0)").run(randomUUID(),id,ids.a,'digital:test','IMG_0001.mp4',JSON.stringify({talent:'安然'}),now);
  for(const who of ['leader','admin']){
    const film=(await get(who)).members.find(m=>m.id===ids.a)!.films.find(f=>f.id===id)!;
    assert.equal(film.displayName,'安然-秋梨膏-文案第一句');
  }
});
function stat(
  id: string | null,
  shares: number,
  {
    at = now - 3600000,
    captured = now,
    external = randomUUID(),
    account = ids.aa,
    plays = 1000,
  }: { at?: number; captured?: number; external?: string; account?: string; plays?: number } = {},
) {
  db.prepare(
    "INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method) VALUES (?,?,?,?,'产品甲',58,?,?,10,?,2,?,?)",
  ).run(
    randomUUID(),
    account,
    id,
    external,
    at,
    plays,
    shares,
    captured,
    id ? "publication" : "unmatched",
  );
  return external;
}
async function get(who = "leader", period = "day") {
  const r = await app.inject({
    url: "/api/dashboard?period=" + period,
    headers: tokens[who],
  });
  assert.equal(r.statusCode, 200, r.payload);
  return r.json() as Dashboard;
}
const post = (path: string, body: Record<string, unknown>, who = "leader") =>
  app.inject({
    method: "POST",
    url: "/api/dashboard/" + path,
    headers: tokens[who],
    payload: body,
  });
test("北京时间日界线、周一和月份窗口（包括跨年）", () => {
  assert.equal(
    new Date(dayStart(fixed)).toISOString(),
    "2026-10-23T16:00:00.000Z",
  );
  assert.equal(
    new Date(periodStart(fixed, "week")).toISOString(),
    "2026-10-18T16:00:00.000Z",
  );
  assert.equal(
    new Date(periodStart(fixed, "month")).toISOString(),
    "2026-09-30T16:00:00.000Z",
  );
  assert.equal(
    new Date(
      shiftPeriod(Date.parse("2026-12-31T16:00:00Z"), "month", -1),
    ).toISOString(),
    "2026-11-30T16:00:00.000Z",
  );
});
test("服务端过滤：组长只见本组；成员被拒绝；停用人员的历史仍计入", async () => {
  const a = video(),
    b = video({ owner: ids.b, account: ids.ab });
  publish(a, now - 1000);
  publish(b, now - 1000, ids.ab);
  stat(a, 30);
  stat(b, 100, { account: ids.ab });
  const leader = await get();
  assert.equal(leader.groups.length, 1);
  assert.ok(leader.members.every((m) => m.groupId === "g1"));
  assert.equal(leader.hot.length, 1);
  assert.equal(leader.total.pub, 1);
  assert.ok(!JSON.stringify(leader).includes("password_hash"));
  assert.equal(
    (await app.inject({ url: "/api/dashboard", headers: tokens.a })).statusCode,
    403,
  );
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(ids.a);
  assert.equal((await get("admin")).total.pub, 2);
  assert.equal(
    (await get()).members.find((m) => m.id === ids.a)!.tag,
    "已停用",
  );
});
test('看板只给爆款查询传符合门槛的最新读数，保留七天边界和组权限', async () => {
  const a = video(), b = video({ owner: ids.b, account: ids.ab });
  stat(a, 30, { external: 'edge', at: now - 7 * DAY });
  stat(a, 5, { external: 'threshold' });
  stat(a, 20, { external: 'old', at: now - 7 * DAY - 1 });
  stat(a, 20, { external: 'future', at: now + 1 });
  stat(a, 30, { external: 'cooled', captured: now - 1 });
  stat(a, 1, { external: 'cooled' });
  stat(null, 30, { external: 'unmatched' });
  stat(b, 20, { external: 'other-group', account: ids.ab });
  const expected = (group?: string) => hotRanking(db, now, group, (db.prepare(
    "SELECT id FROM account_stats WHERE external_id!='cooled' OR captured_at=? ORDER BY account_id,external_id",
  ).all(now) as {id:string}[]).map(row => row.id));
  const leader = expected('g1'), admin = expected();
  const prepare = db.prepare.bind(db), sizes:number[] = [];
  db.prepare = ((sql:string) => {
    const stmt = prepare(sql);
    if (sql.includes('FROM json_each(?) l JOIN account_stats s')) {
      const all = stmt.all.bind(stmt);
      stmt.all = (idsJson:string,...args:unknown[]) => {
        sizes.push(JSON.parse(idsJson).length);
        return all(idsJson,...args);
      };
    }
    return stmt;
  }) as typeof db.prepare;
  try {
    assert.deepEqual((await get()).hot, JSON.parse(JSON.stringify(leader)));
    assert.deepEqual((await get('admin')).hot, JSON.parse(JSON.stringify(admin)));
    assert.deepEqual(sizes,[1,2]);
  } finally { db.prepare = prepare; }
});
test("提交窗口与成功发布时间分别统计；旧片跨期发布不把同批发布率冲过100%", async () => {
  const old = video({ at: dayStart(now) - DAY }),
    current = video(),
    ready = video({ status: "ready", readyAt: now - 1000 });
  publish(old, now - 1000);
  publish(current, now - 1000);
  publish(current, now - 500);
  stat(old, 20);
  const ext = stat(current, 10);
  stat(current, 12, { external: ext, captured: now - 1000, plays: 400 });
  stat(null, 0, { plays: 1500 });
  const today = await get();
  assert.equal(today.total.sub, 2);
  assert.equal(today.total.pub, 2);
  assert.equal(today.total.rate, 50);
  assert.equal(today.total.ready, 1);
  assert.equal(today.total.plays, 3500);
  const week = await get("leader", "week");
  assert.equal(week.total.sub, 3);
  assert.equal(week.total.make, today.total.make);
  assert.equal(week.total.ready, today.total.ready);
  assert.equal(week.series.labels.length, 8);
  const other = video({ owner:ids.b, account:ids.ab, at:dayStart(now) - DAY });
  publish(other, dayStart(now) - 1, ids.ab);
  const admin = await get('admin');
  assert.equal(admin.total.pub, 2);
  assert.equal(admin.members.find(m => m.id === ids.b)!.pub, 0);
  assert.equal(admin.series.groups[admin.groups.findIndex(g => g.id === 'g2')].at(-2), 1);
  assert.equal(admin.series.groups[admin.groups.findIndex(g => g.id === 'g2')].at(-1), 0);
  const month = await get("leader", "month");
  assert.equal(month.series.labels.length, 6);
  assert.equal(
    month.members
      .find((m) => m.id === ids.a)!
      .films.some((f) => f.id === ready),
    true,
  );
});
test("缺快照严格超过4小时才显示等对账，不计真卡住", async () => {
  video({ at: now - 4 * 3600000 });
  video({ status: "ready", at: now - 2 * DAY, readyAt: now - DAY });
  video({ owner: ids.c, account: ids.ac, at: now - 1000, reason: "缺产品图" });
  db.prepare("UPDATE accounts SET last_published_at=? WHERE id=?").run(
    now - 3 * DAY,
    ids.ac,
  );
  db.prepare(
    "INSERT INTO clients(id,user_id,device_id,version,last_seen_at,is_editor) VALUES (?,?,?,'0.2.19',?,1)",
  ).run(randomUUID(), ids.b, "editor", now - 3600000);
  let leader = await get(),
    admin = await get("admin");
  assert.ok(
    !leader.issues.some(
      (i) => i.key.startsWith("long:") || i.key.startsWith("ready:"),
    ),
  );
  assert.deepEqual(leader.issues,[]);
  assert.deepEqual(admin.issues,[]);
  now++;
  leader = await get();
  admin = await get("admin");
  assert.ok(leader.issues.some((i) => i.action==='awaiting_reconcile'));
  assert.ok(leader.issues.every((i) => i.action==='awaiting_reconcile'));
  assert.ok(admin.issues.every((i) => i.action==='awaiting_reconcile'));
  assert.equal(admin.issues[0].kind, "warn");
  assert.equal(admin.stuck,0);assert.equal(leader.stuck,0);
});
test("处理过跨刷新保持；相同情况不重复出现，新的一条或原因变化重新出现", async () => {
  const failed=(at:number)=>{
    const id=video({at});db.prepare('INSERT INTO editing_queue_snapshots VALUES(?,NULL,NULL,?,?,?,?,?)').run(id,'failed','剪辑没做成',now,now,at);
  };
  failed(now - 5 * 3600000);
  let data = await get(),
    issue = data.issues.find((i) => i.key.startsWith("backlog-stuck:" + ids.a))!;
  assert.equal(
    (
      await post("resolutions", {
        key: issue.key,
        fingerprint: issue.fingerprint,
      })
    ).statusCode,
    200,
  );
  data = await get();
  assert.equal(data.issues.find((i) => i.key === issue.key)!.resolved, true);
  assert.equal(
    (await get("leader", "month")).issues.find((i) => i.key === issue.key)!
      .resolved,
    true,
  );
  failed(now - 6 * 3600000);
  data = await get();
  assert.equal(data.issues.find((i) => i.key === issue.key)!.resolved, false);
  assert.notEqual(
    data.issues.find((i) => i.key === issue.key)!.fingerprint,
    issue.fingerprint,
  );
  assert.equal(
    (
      await post("resolutions", {
        key: issue.key,
        fingerprint: issue.fingerprint,
      })
    ).statusCode,
    409,
  );
});
test("发布率偏低保留统计，提醒只给卡住与等导入；跨周期催发名单一致", async () => {
  for (const days of [1, 2])
    for (const [owner, account] of [
      [ids.a, ids.aa],
      [ids.b, ids.ab],
    ]) {
      const id = video({
        owner,
        account,
        at: dayStart(now) - days * DAY + 3600000,
      });
      if (owner === ids.b)
        publish(id, dayStart(now) - days * DAY + 7200000, account);
    }
  assert.ok(!(await get("admin")).issues.some((i) => i.key === "low-rate:g1"));
  const twoDays = readConfig({
    SESSION_SECRET: randomUUID() + randomUUID(),
    LOW_RATE_DAYS: "2",
  });
  assert.ok(!getDashboard(db, twoDays, getUser(db, ids.admin)!, now, "day").issues.some(i=>i.key.startsWith('low-rate:')));
  assert.throws(
    () =>
      readConfig({
        SESSION_SECRET: randomUUID() + randomUUID(),
        LOW_RATE_DAYS: "2.5",
      }),
    /LOW_RATE_DAYS/,
  );
  for (const [owner, account] of [
    [ids.a, ids.aa],
    [ids.b, ids.ab],
  ]) {
    const id = video({ owner, account, at: dayStart(now) - 3 * DAY + 3600000 });
    if (owner === ids.b)
      publish(id, dayStart(now) - 3 * DAY + 7200000, account);
  }
  video({ status: "ready", readyAt: now - 1000 });
  const day = await get("admin"),
    month = await get("admin", "month");
  assert.ok(!day.issues.some((i) => i.key === "low-rate:g1"));
  const firstRate=month.groups.find(g=>g.id==='g1')!.rate,secondRate=month.groups.find(g=>g.id==='g2')!.rate;
  assert.equal(firstRate<secondRate,true);
  assert.deepEqual(day.issues, month.issues);
  assert.deepEqual(day.remindIds, month.remindIds);
});
test("缺快照只等对账；不计卡住，时长工具保留48小时边界", async () => {
  const id = video({ at: now - 48 * 3600000 });
  for (const role of ["leader", "admin"])
    assert.ok(
      (await get(role)).issues.some((i) => i.action==='awaiting_reconcile'&&i.title.includes('还没有对账数据')),
    );
  db.prepare("UPDATE videos SET submitted_at=? WHERE id=?").run(
    now - 48 * 3600000 - 1,
    id,
  );
  for (const role of ["leader", "admin"])
    assert.ok(
      (await get(role)).stuck===0&&(await get(role)).total.awaitingReconcile===1,
    );
  db.prepare("UPDATE videos SET submitted_at=? WHERE id=?").run(
    now - 73 * 3600000,
    id,
  );
  for (const role of ["leader", "admin"])
    assert.ok(
      (await get(role)).stuck===0&&(await get(role)).total.awaitingReconcile===1,
    );
  assert.equal(elapsedWork(48*3600000),'48 小时');
  assert.equal(elapsedWork(48*3600000+1),'2 天');
  assert.equal(elapsedWork(73*3600000),'3 天');
});
test("近7天按最新快照的转发排；未匹配仍计播放；榜单前30请求预览", async () => {
  const all: string[] = [];
  for (let i = 0; i < 8; i++) {
    const id = video();
    publish(id, now - 1000);
    stat(id, 100 - i);
    all.push(id);
  }
  const old = video({ at: now - 8 * DAY });
  publish(old, now - 8 * DAY);
  stat(old, 10000, { at: now - 8 * DAY });
  const data = await get("admin");
  assert.deepEqual(
    data.hot.map((h) => h.id),
    all,
  );
  assert.ok(data.hot.every((h) => !h.video));
  const requests = db
    .prepare("SELECT id FROM videos WHERE preview_requested_at IS NOT NULL")
    .all() as { id: string }[];
  assert.equal(requests.length, 8);
  assert.ok(requests.every((v) => all.includes(v.id)));
  const n = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action='request_preview'",
      )
      .get() as any
  ).n;
  await get("admin");
  assert.equal(
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_logs WHERE action='request_preview'",
        )
        .get() as any
    ).n,
    n,
  );
});
test("催发复制记录可回读；仿写必须选本组另一位组员；管理员分享落记录及日志", async () => {
  const id = video();
  publish(id, now - 1000);
  stat(id, 99);
  assert.equal(
    (await post("assignments", { videoId: id, assigneeId: ids.a })).statusCode,
    400,
  );
  assert.equal(
    (await post("assignments", { videoId: id, assigneeId: ids.b })).statusCode,
    403,
  );
  assert.equal(
    (await post("assignments", { videoId: id, assigneeId: ids.leader }))
      .statusCode,
    400,
  );
  assert.equal(
    (
      await post("assignments", {
        videoId: id,
        assigneeId: ids.c,
        note: "照这个开头写",
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM assignments").get() as any).n,
    1,
  );
  const msg = "甲，今天有片子可以发。";
  assert.equal(
    (await post("nudges", { messages: [{ targetId: ids.a, text: msg }] }))
      .statusCode,
    200,
  );
  assert.equal(
    (await get()).members.find((m) => m.id === ids.a)!.lastNudgeAt,
    now,
  );
  assert.equal(
    (await post("nudges", { messages: [{ targetId: ids.b, text: msg }] }))
      .statusCode,
    403,
  );
  assert.equal((await post("shares", { videoId: id })).statusCode, 403);
  assert.equal(
    (await post("shares", { videoId: id }, "admin")).statusCode,
    200,
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM hot_shares").get() as any).n,
    1,
  );
  assert.ok(
    db.prepare("SELECT 1 FROM audit_logs WHERE action='copy_hot_share'").get(),
  );
});
test("真实CSV导出按身份与时间窗，中文BOM、公式转义和非法时间参数", async () => {
  video({ owner: ids.c, account: ids.ac });
  video({ owner: ids.b, account: ids.ab });
  const r = await app.inject({
    url: "/api/dashboard/export?period=month",
    headers: tokens.leader,
  });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers["content-disposition"]), /month\.csv/);
  assert.ok(r.payload.startsWith("\ufeff"));
  assert.ok(r.payload.includes("'=测试公式"));
  assert.ok(!r.payload.includes('"乙号"'));
  assert.ok(!r.payload.includes('"b"'));
  assert.equal(
    (
      await app.inject({
        url: "/api/dashboard?period=bad",
        headers: tokens.leader,
      })
    ).statusCode,
    400,
  );
});
test("无记录、零提交、全零走势没有NaN；人员权限变化立刻收窄既有登录", async () => {
  const data = await get("admin");
  assert.equal(data.total.pub, 0);
  assert.equal(data.total.rate, 0);
  assert.equal(data.hot.length, 0);
  assert.ok(!JSON.stringify(data).includes("NaN"));
  db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(ids.leader);
  const moved = await get();
  assert.ok(moved.members.every((m) => m.groupId === "g2"));
  assert.equal(moved.groupName, "二组");
});
test('动效第三轮：看板发布单按组长范围汇总，管理员按组，组员无权读取',async()=>{
  const planned=(owner:string,id:string,account:string,at:number)=>{
    const job=randomUUID();
    db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,?,0,?)").run(job,owner,job,'fixture',now);
    db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_name,is_original,description,short_title,ai_label,updated_at) VALUES (?,?,?,?,?,?,'产品甲',1,'','','',?)")
      .run(randomUUID(),job,id,account,randomUUID(),at,now);
  };
  const a=video(),b=video({owner:ids.b,account:ids.ab}),c=video({owner:ids.c,account:ids.ac});
  planned(ids.a,a,ids.aa,now+60_000);
  planned(ids.a,a,ids.aa,now+120_000);
  planned(ids.b,b,ids.ab,now+60_000);
  planned(ids.c,c,ids.ac,dayStart(now)+DAY);
  publish(a,now-1000);
  publish(b,now-2000,ids.ab);
  const leader=(await get('leader','week')).publishDay!;
  assert.deepEqual({planned:leader.planned,published:leader.published},{planned:1,published:1});
  assert.deepEqual(leader.rows.find(r=>r.id===ids.a),{id:ids.a,name:'a',planned:1,published:1});
  assert.ok(!leader.rows.some(r=>r.id===ids.b));
  const admin=(await get('admin')).publishDay!;
  assert.deepEqual(admin.people?.find(r=>r.id===ids.b),{id:ids.b,name:'b',planned:1,published:1});
  assert.deepEqual(admin.rows.filter(r=>r.published).sort((a,b)=>a.id.localeCompare(b.id)).map(({id,planned,published})=>({id,planned,published})),[
    {id:'g1',planned:1,published:1},{id:'g2',planned:1,published:1}
  ]);
  assert.equal((await app.inject({url:'/api/dashboard',headers:tokens.a})).statusCode,403);
});
