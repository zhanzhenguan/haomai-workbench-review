import {permissionFlags} from '../../src/server/auth/permission-flags';
import {testOutput} from '../helpers/test-output';
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../../src/server/db";
import { buildApp } from "../../src/server/app";
import { readConfig } from "../../src/server/infra/config";
import { seedDemo } from "../../scripts/demo-data";
test("默认41人演示库的原有片子可改元数据、反馈、重做和真实发布，沿用原有提交编号不重复建片", async () => {
  const now = Date.parse("2026-10-24T14:30:12+08:00"),
    db = openDatabase(":memory:");
  await seedDemo(db, { now, testPassword: "abc12345" });
  const app = await buildApp({
    db,
    config: readConfig({
      SESSION_SECRET: randomUUID() + randomUUID(),
      DATA_DIR: testOutput,
    }),
    staticFiles: false,
    now: () => now,
  });
  try {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/token/login",
      headers: { "x-haomai-request": "web" },
      payload: {
        phone: "13800138003",
        password: "abc12345",
        deviceId: "seed-round3",
        clientVersion: "0.2.24",
      },
    });
    assert.equal(login.statusCode, 200, login.body);
    assert.equal(login.json().user.groupId, permissionFlags.isolateDemo?'demo-g1':'g1');
    const headers = {
      authorization: "Bearer " + login.json().token,
      "x-device-id": "seed-round3",
    };
    const groups = (await app.inject({url:'/api/groups',headers})).json();
    assert.deepEqual(groups.map((group:{id:string})=>group.id), [permissionFlags.isolateDemo?'demo-g1':'g1']);
    const get = async () => {
      const r = await app.inject({ url: "/api/workspace", headers });
      assert.equal(r.statusCode, 200, r.body);
      return r.json();
    };
    const post = async (path: string, payload: any, method = "POST") =>
      app.inject({
        method: method as any,
        url: "/api/workspace" + path,
        headers,
        payload,
      });
    const original = await get(),
      v = original.items.find((i: any) => i.st === "pub");
    assert.ok(v);
    let r = await post("/videos/" + v.id, { product: "演示更新产品" }, "PATCH");
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(
      (await get()).items.find((i: any) => i.id === v.id).product,
      "演示更新产品",
    );
    r = await post("/report", { videoId: v.id, reason: "字幕有错字" });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(
      (await get()).items.find((i: any) => i.id === v.id).st,
      "make",
    );
    r = await post("/mock-events", {
      events: [
        {
          client_event_id: randomUUID(),
          video_id: v.id,
          occurred_at: now,
          type: "ready",
          data: {},
        },
      ],
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await get()).items.find((i: any) => i.id === v.id).st, "pub");
    r = await post("/publish-jobs", {
      requestId: randomUUID(),
      renameAfter: false,
      items: [
        {
          videoId: v.id,
          accountId: v.accountId,
          scheduledAt: null,
          productLink: "https://weixinstorehs/seed-round3",
          productName: "演示更新产品",
          isOriginal: true,
          description: "演示更新产品这条的描述",
          shortTitle: "",
          aiLabel: "无需标注",
        },
      ],
    });
    assert.equal(r.statusCode, 200, r.body);
    const job = r.json();
    r = await post("/publish-jobs/" + job.id + "/results", {
      results: [
        {
          itemId: job.items[0].id,
          eventId: randomUUID(),
          result: "published",
          publishedAt: now,
        },
      ],
    });
    assert.equal(r.statusCode, 200, r.body);
    const final = await get();
    assert.equal(final.todayPublished, original.todayPublished + 1);
    assert.equal(final.items.find((i: any) => i.id === v.id).st, "done");
    assert.equal(
      (
        db
          .prepare(
            "SELECT COUNT(*) n FROM video_events WHERE video_id=? AND type='submitted'",
          )
          .get(v.id) as any
      ).n,
      1,
    );
  } finally {
    await app.close();
    db.close();
  }
});
