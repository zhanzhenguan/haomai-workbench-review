import {testOutput} from '../helpers/test-output';
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { openDatabase } from "../../src/server/db";
import {
  appLock,
  createBackup,
  restoreBackup,
  verifyBackup,
  cleanOrphanMedia,
  nextBackupTime,
  runNightlyBackup,
  maintenanceLock,
} from "../../src/server/maintenance";
import { seedDemo, wipeDemo } from "../../scripts/demo-data";
import { backupLooksComplete, sha } from "../../src/server/modules/ops/ops-backup-files";
import { createHash } from "node:crypto";
import { readdirSync, truncateSync } from "node:fs";
const DAY = 86400000,
  now = Date.parse("2026-10-24T15:00:00+08:00");
function setup() {
  mkdirSync(testOutput, { recursive: true });
  const dir = mkdtempSync(resolve(testOutput,"ops-test-"));
  const db = openDatabase(resolve(dir, "ledger.sqlite"));
  return {
    dir,
    db,
    close() {
      db.close();
      assert.ok(dir.startsWith(resolve(testOutput,"ops-test-")));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('nightly backup exists and verifies even when retention cannot acquire its lock',async()=>{
  const t=setup(),errors:string[]=[],events:string[]=[];
  let release:(()=>void)|undefined,backup='';
  try{
    await runNightlyBackup(t.db,t.dir,{
      info:(o,m)=>{events.push(m||'');if(m==='nightly backup complete')backup=o.directory;if(m==='nightly backup complete')release=maintenanceLock(t.dir);},
      error:(_o,m)=>{errors.push(m||'');if(m==='video data retention failed'){release?.();release=undefined;}},
    });
    assert.ok(backup);assert.ok(existsSync(resolve(backup,'ledger.sqlite')));
    assert.equal(verifyBackup(backup).files.length,1);
    assert.deepEqual(errors,['video data retention failed']);
    assert.ok(events.includes('orphan cleanup complete'));
    assert.ok(events.includes('nightly backup complete'));
  }finally{release?.();t.close();}
});
test("WAL在线快照+媒体SHA256：恢复真实数据、清单、只留最近3份及损坏拒绝", async () => {
  const t = setup();
  try {
    await seedDemo(t.db, { now, testPassword: "BackupTest123" });
    const user = t.db.prepare("SELECT id FROM users LIMIT 1").get() as any;
    const media = randomUUID() + ".jpg";
    mkdirSync(resolve(t.dir, "media"));
    writeFileSync(resolve(t.dir, "media", media), "fixture bytes");
    t.db
      .prepare("INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,1)")
      .run(
        randomUUID(),
        user.id,
        "备份产品",
        "参数.jpg",
        media,
        "image/jpeg",
        13,
        now,
      );
    // Retention keeps the newest three verified backups by time (11-13), however old they are.
    const oldest = await createBackup(t.db, t.dir, now - 40 * DAY),
      old = await createBackup(t.db, t.dir, now - 3 * DAY),
      recent = await createBackup(t.db, t.dir, now - 2 * DAY),
      lastYear = await createBackup(t.db, t.dir, now - 400 * DAY);
    assert.equal(existsSync(oldest.directory), true);
    assert.equal(existsSync(lastYear.directory), false);
    const current = await createBackup(t.db, t.dir, now);
    assert.equal(existsSync(oldest.directory), false);
    assert.equal(existsSync(old.directory), true);
    assert.equal(existsSync(recent.directory), true);
    assert.equal(current.files, 2);
    assert.equal(verifyBackup(current.directory).files.length, 2);
    const lock = appLock(t.dir);
    assert.throws(() => restoreBackup(current.directory, t.dir), /停止服务/);
    lock();
    t.db.close();
    const same = restoreBackup(current.directory, t.dir);
    assert.equal(existsSync(resolve(same.previousData, "ledger.sqlite")), true);
    const destination = resolve(t.dir, "restored");
    const restored = restoreBackup(current.directory, destination);
    assert.equal(restored.files, 2);
    const check = openDatabase(resolve(destination, "ledger.sqlite"));
    assert.equal(
      (check.prepare("SELECT COUNT(*) n FROM users").get() as any).n,
      41,
    );
    assert.equal(
      (check.prepare("SELECT product FROM product_shots").get() as any).product,
      "备份产品",
    );
    check.close();
    assert.equal(
      readFileSync(resolve(destination, "media", media), "utf8"),
      "fixture bytes",
    );
    writeFileSync(resolve(current.directory, "media", media), "tampered");
    assert.throws(() => verifyBackup(current.directory), /校验失败/);
  } finally {
    if (t.db.open) t.db.close();
    rmSync(t.dir, { recursive: true, force: true });
  }
});
test("清理只删一天前无引用的UUID媒体；保留新文件、未知文件和有效引用", async () => {
  const t = setup();
  try {
    await seedDemo(t.db, { now, testPassword: "BackupTest123" });
    const user = t.db.prepare("SELECT id FROM users LIMIT 1").get() as any;
    const mediaDir = resolve(t.dir, "media");
    mkdirSync(mediaDir);
    const keep = randomUUID() + ".png",
      orphan = randomUUID() + ".jpg",
      fresh = randomUUID() + ".mp4";
    for (const n of [keep, orphan, fresh, "不要删除.txt"]) {
      writeFileSync(resolve(mediaDir, n), "x");
      utimesSync(
        resolve(mediaDir, n),
        new Date(now - 2 * DAY),
        new Date(now - 2 * DAY),
      );
    }
    utimesSync(resolve(mediaDir, fresh), new Date(now), new Date(now));
    t.db
      .prepare("INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,1)")
      .run(
        randomUUID(),
        user.id,
        "保留",
        "保留.png",
        keep,
        "image/png",
        1,
        now,
      );
    assert.deepEqual(cleanOrphanMedia(t.db, t.dir, now), [orphan]);
    assert.equal(existsSync(resolve(mediaDir, keep)), true);
    assert.equal(existsSync(resolve(mediaDir, fresh)), true);
    assert.equal(existsSync(resolve(mediaDir, "不要删除.txt")), true);
    assert.equal(wipeDemo(t.db, t.dir), 41);
    assert.equal(existsSync(resolve(mediaDir, keep)), false);
    assert.equal(
      (t.db.prepare("SELECT COUNT(*) n FROM users").get() as any).n,
      0,
    );
  } finally {
    t.close();
  }
});
test("备份时刻按北京时间03:10；跨月/跨年不依赖主机时区", () => {
  for (const [input, expected] of [
    ["2026-10-24T03:09:59+08:00", "2026-10-24T03:10:00+08:00"],
    ["2026-10-24T03:10:00+08:00", "2026-10-25T03:10:00+08:00"],
    ["2026-12-31T23:59:00+08:00", "2027-01-01T03:10:00+08:00"],
  ])
    assert.equal(nextBackupTime(Date.parse(input)), Date.parse(expected));
});


// 11-29：夜间备份在主线程里复制 2 万张图、算校验、查 8 亿字节库的完整性，网站每晚 03:10 整整 6 分 40 秒不回请求。
function addShots(t: ReturnType<typeof setup>, count: number, bytes: number) {
  const user = t.db.prepare("SELECT id FROM users LIMIT 1").get() as any;
  mkdirSync(resolve(t.dir, "media"), { recursive: true });
  const insert = t.db.prepare("INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,1)");
  const body = Buffer.alloc(bytes, 7);
  t.db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const name = randomUUID() + ".jpg";
      writeFileSync(resolve(t.dir, "media", name), body);
      insert.run(randomUUID(), user.id, "备份压测" + i, "图.jpg", name, "image/jpeg", bytes, now);
    }
  })();
}
test("备份的复制和校验在子线程做：备份期间主线程没有长时间卡住", async () => {
  const t = setup();
  try {
    await seedDemo(t.db, { now, testPassword: "BackupTest123" });
    addShots(t, 600, 64 * 1024);
    let last = performance.now(), longest = 0;
    const timer = setInterval(() => {
      const at = performance.now();
      longest = Math.max(longest, at - last);
      last = at;
    }, 5);
    const started = performance.now();
    let result;
    try {
      result = await createBackup(t.db, t.dir, now);
    } finally {
      clearInterval(timer);
    }
    const elapsed = performance.now() - started;
    longest = Math.max(longest, performance.now() - last);
    assert.equal(result.files, 601);
    assert.equal(verifyBackup(result.directory).files.length, 601);
    // 原来复制、算校验、完整性检查全在主线程同步跑，整段时间计时器一次都走不了。
    assert.ok(longest < elapsed / 2, `主线程最长卡了 ${Math.round(longest)} 毫秒，整次备份 ${Math.round(elapsed)} 毫秒`);
  } finally {
    t.close();
  }
});
test("子线程里出错会报回来，半成品文件夹清掉", async () => {
  const t = setup();
  try {
    await seedDemo(t.db, { now, testPassword: "BackupTest123" });
    const user = t.db.prepare("SELECT id FROM users LIMIT 1").get() as any;
    mkdirSync(resolve(t.dir, "media"));
    // 库里记了图，盘上没有这张图。
    t.db.prepare("INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,1)")
      .run(randomUUID(), user.id, "丢图", "丢.jpg", randomUUID() + ".jpg", "image/jpeg", 1, now);
    await assert.rejects(createBackup(t.db, t.dir, now), /ENOENT|no such file/);
    assert.deepEqual(readdirSync(resolve(t.dir, "backups")), []);
    assert.equal(existsSync(resolve(t.dir, ".maintenance.lock")), false);
  } finally {
    t.close();
  }
});
test("清理旧备份只做快速核对，不再把每份旧备份整个重算；清单或库大小不对的仍留给人看", async () => {
  const t = setup();
  try {
    await seedDemo(t.db, { now, testPassword: "BackupTest123" });
    addShots(t, 2, 16);
    const first = await createBackup(t.db, t.dir, now - 5 * DAY),
      broken = await createBackup(t.db, t.dir, now - 4 * DAY),
      second = await createBackup(t.db, t.dir, now - 3 * DAY);
    // 同样大小、内容被改：完整校验能查出来，清理时的快速核对不读内容，照常按时间算进“最近 3 份”。
    const media = readdirSync(resolve(first.directory, "media"))[0];
    writeFileSync(resolve(first.directory, "media", media), Buffer.alloc(16, 9));
    assert.throws(() => verifyBackup(first.directory), /校验失败/);
    // 库文件被截短：快速核对就能看出来，不算数，也不删。
    truncateSync(resolve(broken.directory, "ledger.sqlite"), 4096);
    const third = await createBackup(t.db, t.dir, now - 2 * DAY);
    assert.equal(existsSync(first.directory), true, "有效的只有 3 份时不删");
    const fourth = await createBackup(t.db, t.dir, now - DAY);
    assert.equal(existsSync(first.directory), false, "最旧的那份按时间清掉");
    assert.equal(existsSync(broken.directory), true, "库大小不对的留给人看");
    for (const kept of [second, third, fourth]) assert.equal(existsSync(kept.directory), true);
  } finally {
    t.close();
  }
});
test("清理旧备份的快速核对逐个核文件：少了媒体的备份不占名额，不把更老的完整备份挤掉", async () => {
  const t = setup();
  try {
    await seedDemo(t.db, { now, testPassword: "BackupTest123" });
    addShots(t, 2, 16);
    const first = await createBackup(t.db, t.dir, now - 5 * DAY),
      missing = await createBackup(t.db, t.dir, now - 4 * DAY),
      second = await createBackup(t.db, t.dir, now - 3 * DAY);
    // 11-30 审查：备份建好以后被人删了媒体（比如磁盘满时腾地方），以前清理只核库文件，它照样算“好的”。
    const media = readdirSync(resolve(missing.directory, "media"))[0];
    rmSync(resolve(missing.directory, "media", media));
    assert.throws(() => backupLooksComplete(missing.directory), /ENOENT/);
    assert.doesNotThrow(() => backupLooksComplete(second.directory));
    const third = await createBackup(t.db, t.dir, now - 2 * DAY);
    assert.equal(existsSync(first.directory), true, "完整的只有 first、second、third 三份时，first 不能被挤掉");
    const fourth = await createBackup(t.db, t.dir, now - DAY);
    assert.equal(existsSync(first.directory), false, "第 4 份完整的建好后，最旧的 first 才清掉");
    assert.equal(existsSync(missing.directory), true, "少了媒体的留给人看，不删");
    for (const kept of [second, third, fourth]) assert.equal(existsSync(kept.directory), true);
    // 媒体还在但大小不对，也不算数。
    const sized = readdirSync(resolve(second.directory, "media"))[0];
    writeFileSync(resolve(second.directory, "media", sized), Buffer.alloc(3, 1));
    assert.throws(() => backupLooksComplete(second.directory), /校验失败：media\//);
  } finally {
    t.close();
  }
});
test("分块算校验和一次读完算的一样（库超过 2GB 时整读会直接报错）", () => {
  mkdirSync(testOutput, { recursive: true });
  const dir = mkdtempSync(resolve(testOutput, "sha-test-"));
  try {
    const file = resolve(dir, "big.bin"), body = Buffer.alloc(3 * 1024 * 1024 + 123);
    for (let i = 0; i < body.length; i++) body[i] = (i * 31) & 255;
    writeFileSync(file, body);
    assert.equal(sha(file), createHash("sha256").update(body).digest("hex"));
    writeFileSync(file, "");
    assert.equal(sha(file), createHash("sha256").digest("hex"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('orphan cleanup failure is isolated after backup and successful video retention',async()=>{
 const t=setup(),events:string[]=[],errors:string[]=[];let backup='';
 try{await runNightlyBackup(t.db,t.dir,{info:(o,m)=>{events.push(m||'');if(m==='nightly backup complete'){backup=o.directory;mkdirSync(resolve(t.dir,'media'));t.db.prepare("INSERT INTO users(id,name,phone,role,password_hash,created_at,updated_at) VALUES ('nobody','x','13987654321','admin','hash',?,?)").run(now,now);t.db.prepare("INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,0)").run(randomUUID(),'nobody','x','x','../bad.png','image/png',1,now);}},error:(_o,m)=>errors.push(m||'')});
 assert.ok(backup);assert.ok(events.includes('video data retention complete'));assert.equal(verifyBackup(backup).files.length,1);assert.deepEqual(errors,['orphan cleanup failed']);
 }finally{t.close();}
});
