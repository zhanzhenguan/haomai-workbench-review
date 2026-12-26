import test from "node:test";
import assert from "node:assert/strict";
import {
  checkSheet,
  shift,
  timestamp,
  type Account,
  type Clip,
  type Entry,
} from "../src/shared/publish/mobile-publish-sheet.js";

const now = Date.parse("2026-12-24T02:00:00Z");
const clips: Clip[] = ["a", "b", "c"].map((id) => ({
  id,
  title: id,
  talent: "禾",
  groupName: "一组",
  durationSec: 60,
  revision: 1,
  decidedAt: now,
  status: "approved",
  superseded: false,
  hasFinal: true,
  batch: 1,
  cover: "",
  copy: "",
}));
const accounts: Account[] = ["1", "2", "3"].map((id) => ({
  id,
  name: id,
  online: id !== "3",
  group: "一组",
  talent: "禾",
  today: 0,
}));
const row = (id = "a", patch: Partial<Entry> = {}): Entry => ({
  id,
  account: "1",
  description: "早餐搭配",
  link: "weixinstorehs/123",
  scheduled: true,
  time: "2026-12-24T10:10",
  original: true,
  label: "无需标注",
  ...patch,
});
const check = (...rows: Entry[]) => checkSheet(rows, clips, accounts, now);
const fields = (patch: Partial<Entry>) =>
  check(row("a", patch)).map((e) => e.field);

test("空单禁止生成", () =>
  assert.deepEqual(
    check().map((e) => e.field),
    ["selection"],
  ));
test("缺账号、已掉线或未知账号", () => {
  for (const account of ["", "3", "unknown"])
    assert.deepEqual(fields({ account }), ["account"]);
});
test("拦截高清未齐、已被替代、未通过的版本", () => {
  for (const patch of [
    { hasFinal: false },
    { superseded: true },
    { status: "pending_review" as const },
  ]) {
    assert.deepEqual(
      checkSheet([row()], [{ ...clips[0], ...patch }], accounts, now).map(
        (e) => e.field,
      ),
      ["clip"],
    );
  }
});
test("商品链接与旧发布单规则一致", () => {
  for (const link of [" ", "abc", "ftp://example.invalid", "weixinstorehs/abc"])
    assert.deepEqual(fields({ link }), ["link"]);
  for (const link of ["https://example.invalid/demo", "weixinstoresubhs/456"])
    assert.deepEqual(fields({ link }), []);
});
test("描述去空白并按字符计数", () => {
  assert.deepEqual(fields({ description: "  " }), ["description"]);
  assert.deepEqual(fields({ description: "🍎".repeat(500) }), []);
  assert.deepEqual(fields({ description: "字".repeat(501) }), ["description"]);
});
test("北京时间提前满十分钟有效，非法日期、过去和不足十分钟均拒绝", () => {
  assert.equal(timestamp("2026-12-24T10:00"), now);
  assert.deepEqual(check(row()), []);
  for (const time of [
    "",
    "2026-02-30T12:00",
    "2026-12-24T09:00",
    "2026-12-24T10:09",
  ])
    assert.deepEqual(fields({ time }), ["time"]);
  assert.deepEqual(fields({ scheduled: false, time: "" }), []);
});
test("同号不足十五分钟同时定位双方，顺延后解除，跨年正确", () => {
  const time = "2026-12-24T10:24";
  assert.deepEqual(
    check(row(), row("b", { time }))
      .map((e) => [e.id, e.field])
      .sort(),
    [
      ["a", "conflict"],
      ["b", "conflict"],
    ],
  );
  assert.deepEqual(check(row(), row("b", { time: shift(time) })), []);
  assert.equal(shift("2026-12-31T23:45"), "2027-01-01T00:15");
  assert.deepEqual(check(row(), row("b", { time, account: "2" })), []);
  assert.deepEqual(check(row(), row("b", { time, scheduled: false })), []);
  assert.deepEqual(check(row(), row("b", { time: "2026-12-24T10:25" })), []);
});
test("顺延仍与第三条冲突时继续拦截", () => {
  const errors = check(
    row(),
    row("b", { time: shift(row().time) }),
    row("c", { time: "2026-12-24T10:45" }),
  );
  assert.deepEqual(errors.map((e) => e.id).sort(), ["b", "c"]);
});
