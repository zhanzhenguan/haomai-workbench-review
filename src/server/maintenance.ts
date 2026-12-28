import {adTables} from './modules/ads/ads-ad-tables.js';
import {cleanupIntros} from './modules/intro/intro-service.js';
import {pruneReviewMarks} from './modules/review/review-marks.js';
import {pruneEditingEvents} from './modules/editing/editing-dist-retention.js';
import {pruneEditingUploads} from './modules/editing/editing-dist-storage.js';
import type {VideoStorage} from './infra/config.js';
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import type { LedgerDatabase } from "./db.js";
import {
  backupLooksComplete,
  fillBackupStaging,
  inside,
  mediaName,
  referencedMedia,
  regular,
  verifyBackup,
} from "./modules/ops/ops-backup-files.js";
export { referencedMedia, verifyBackup };
const DAY = 86400000;
function directory(path: string) {
  if (existsSync(path) && lstatSync(path).isSymbolicLink())
    throw new Error("维护目录不能是链接");
  mkdirSync(path, { recursive: true });
}
export function maintenanceLock(dataDir: string) {
  directory(dataDir);
  const path = resolve(dataDir, ".maintenance.lock");
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch {
    throw new Error(
      "另一项备份、恢复或清理正在运行；异常中断后先核对进程再删除 .maintenance.lock",
    );
  }
  writeFileSync(
    fd,
    JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
  );
  return () => {
    closeSync(fd);
    unlinkSync(path);
  };
}
export function appLock(dataDir: string) {
  directory(dataDir);
  const path = resolve(dataDir, ".server.lock");
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch {
    throw new Error(
      "已有服务或遗留 .server.lock；核对服务已停止后再处理，不会自动覆盖",
    );
  }
  writeFileSync(
    fd,
    JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
  );
  return () => {
    closeSync(fd);
    if (existsSync(path)) unlinkSync(path);
  };
}
// 复制媒体、算校验、查库完整性放到子线程：主线程这段时间照常接请求（11-29 前每晚卡 6 分 40 秒）。
// 编译出的运维命令（ops/）不带子线程文件，那本来就是单独的进程，就地做。
function fillStagingOffThread(dataDir: string, staging: string, createdAt: string): Promise<number> {
  const url = new URL(import.meta.url.endsWith(".ts") ? "./modules/ops/ops-backup-worker.ts" : "./modules/ops/ops-backup-worker.js", import.meta.url);
  if (!existsSync(fileURLToPath(url)))
    return Promise.resolve().then(() => fillBackupStaging(dataDir, staging, createdAt));
  const options = { workerData: { dataDir, staging, createdAt }, execArgv: [] };
  const worker = url.pathname.endsWith(".ts")
    ? new Worker(`require(${JSON.stringify(createRequire(import.meta.url).resolve("tsx/cjs"))});require(${JSON.stringify(fileURLToPath(url))});`, { ...options, eval: true })
    : new Worker(url, options);
  return new Promise((done, fail) => {
    let settled = false;
    worker.once("message", (reply: { files?: number; error?: string }) => {
      settled = true;
      if (typeof reply.files === "number") done(reply.files);
      else fail(new Error(reply.error || "备份子线程没有说明结果"));
    });
    worker.once("error", (error) => {
      if (!settled) { settled = true; fail(error); }
    });
    worker.once("exit", (code) => {
      if (!settled) { settled = true; fail(new Error("备份子线程提前退出：" + code)); }
    });
  });
}
export async function createBackup(
  db: LedgerDatabase,
  dataDir: string,
  now = Date.now(),
) {
  const release = maintenanceLock(dataDir);
  try {
    const root = resolve(dataDir, "backups");
    directory(root);
    const key =
      new Date(now)
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "Z") +
      "-" +
      randomUUID().slice(0, 8);
    if (
      existsSync(resolve(dataDir, "media")) &&
      lstatSync(resolve(dataDir, "media")).isSymbolicLink()
    )
      throw new Error("媒体目录不能是链接");
    const staging = inside(root, resolve(root, ".partial-" + key)),
      destination = inside(root, resolve(root, key));
    directory(staging);
    directory(resolve(staging, "media"));
    try {
      // 在线快照本身是分步做的，不卡请求。
      await db.backup(resolve(staging, "ledger.sqlite"));
      const createdAt = new Date(now).toISOString();
      const files = await fillStagingOffThread(dataDir, staging, createdAt);
      renameSync(staging, destination);
      pruneBackups(root, now);
      return {
        directory: destination,
        files,
        createdAt,
      };
    } catch (e) {
      if (existsSync(staging))
        rmSync(inside(root, staging), { recursive: true, force: true });
      throw e;
    }
  } finally {
    release();
  }
}
// 11-13: one backup is about 600 MB and several are made a day (nightly + every deploy), so the old
// 14-day window filled the server disk. Keep the newest few verified backups by time, however old:
// if backups stop, the last good ones are never aged out. Older restore points live in the offsite bucket.
export const BACKUP_KEEP = 3;
export function pruneBackups(root: string, _now = Date.now(), keep = BACKUP_KEEP) {
  const removed: string[] = [], valid: { folder: string; name: string; createdAt: number }[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      !/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(entry.name)
    )
      continue;
    const folder = inside(root, resolve(root, entry.name));
    let createdAt: string;
    try {
      // Only fully verified backups are ever renamed to this name (createBackup), so a quick check is
      // enough here. 11-29: re-verifying every old backup (8 亿字节的库做完整性检查) took ~6 minutes each night.
      createdAt = backupLooksComplete(folder).createdAt;
    } catch {
      // A backup that does not verify is left for a person to look at; it does not count toward `keep`.
      continue;
    }
    valid.push({ folder, name: entry.name, createdAt: Date.parse(createdAt) });
  }
  valid.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name));
  for (const backup of valid.slice(Math.max(1, keep))) {
    rmSync(backup.folder, { recursive: true });
    removed.push(backup.name);
  }
  return removed;
}
export function restoreBackup(folder: string, dataDir: string) {
  const manifest = verifyBackup(folder);
  directory(dataDir);
  if (existsSync(resolve(dataDir, ".server.lock")))
    throw new Error("恢复前必须停止服务；.server.lock 仍存在");
  const release = maintenanceLock(dataDir);
  try {
    const key = randomUUID(),
      staging = inside(dataDir, resolve(dataDir, ".restore-" + key)),
      saved = inside(dataDir, resolve(dataDir, "before-restore-" + key));
    directory(staging);
    directory(resolve(staging, "media"));
    for (const file of manifest.files)
      copyFileSync(
        resolve(folder, ...file.path.split("/")),
        resolve(staging, ...file.path.split("/")),
      );
    directory(saved);
    const moved: [string, string][] = [];
    try {
      for (const name of [
        "ledger.sqlite",
        "ledger.sqlite-wal",
        "ledger.sqlite-shm",
        "media",
      ]) {
        const live = inside(dataDir, resolve(dataDir, name));
        if (existsSync(live)) {
          if (lstatSync(live).isSymbolicLink())
            throw new Error("数据文件不能是链接");
          renameSync(live, resolve(saved, name));
          moved.push([live, resolve(saved, name)]);
        }
      }
      renameSync(
        resolve(staging, "ledger.sqlite"),
        resolve(dataDir, "ledger.sqlite"),
      );
      renameSync(resolve(staging, "media"), resolve(dataDir, "media"));
    } catch (e) {
      for (const name of ["ledger.sqlite", "media"]) {
        const live = resolve(dataDir, name);
        if (existsSync(live) && !moved.some(([p]) => p === live))
          rmSync(inside(dataDir, live), { recursive: true, force: true });
      }
      for (const [live, old] of moved.reverse()) {
        if (existsSync(live))
          rmSync(inside(dataDir, live), { recursive: true, force: true });
        renameSync(old, live);
      }
      throw e;
    } finally {
      if (existsSync(staging))
        rmSync(staging, { recursive: true, force: true });
    }
    return {
      restoredAt: manifest.createdAt,
      files: manifest.files.length,
      previousData: saved,
    };
  } finally {
    release();
  }
}
export function cleanOrphanMedia(
  db: LedgerDatabase,
  dataDir: string,
  now = Date.now(),
  minimumAge = DAY,
) {
  const release = maintenanceLock(dataDir);
  try {
    const root = resolve(dataDir, "media");
    if (!existsSync(root)) return [];
    if (lstatSync(root).isSymbolicLink()) throw new Error("媒体目录不能是链接");
    const keep = referencedMedia(db),
      removed: string[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        entry.isSymbolicLink() ||
        !mediaName.test(entry.name) ||
        keep.has(entry.name)
      )
        continue;
      const path = inside(root, resolve(root, entry.name));
      if (statSync(path).mtimeMs <= now - minimumAge) {
        unlinkSync(path);
        removed.push(entry.name);
      }
    }
    return removed;
  } finally {
    release();
  }
}
export function discardDemoMedia(
  db: LedgerDatabase,
  dataDir: string,
  names: string[],
) {
  const release = maintenanceLock(dataDir);
  try {
    const root = resolve(dataDir, "media");
    if (!existsSync(root)) return;
    directory(root);
    const keep = referencedMedia(db);
    for (const name of new Set(names)) {
      if (!mediaName.test(name) || keep.has(name)) continue;
      const path = inside(root, resolve(root, name));
      if (existsSync(path)) {
        regular(path);
        unlinkSync(path);
      }
    }
  } finally {
    release();
  }
}
export function nextBackupTime(now: number) {
  const day = Math.floor((now + 8 * 3600000) / DAY) * DAY - 8 * 3600000;
  const at = day + (3 * 60 + 10) * 60000;
  return at > now ? at : at + DAY;
}
export function maintainVideoData(db:LedgerDatabase,dataDir:string,now=Date.now()) {
  const release=maintenanceLock(dataDir);
  try {
    const expired=db.prepare('SELECT filename FROM stats_covers WHERE created_at<?').all(now-90*DAY) as {filename:string}[];
    const result=db.transaction(()=>{
      const stats=db.prepare(`DELETE FROM account_stats WHERE id IN (
        SELECT id FROM (SELECT id,ROW_NUMBER() OVER(PARTITION BY account_id,external_id,CAST((captured_at+28800000)/86400000 AS INTEGER) ORDER BY captured_at DESC,id DESC) rn FROM account_stats WHERE captured_at<?) WHERE rn>1
      )`).run(now-30*DAY).changes;
      // Beyond 60 days keep the publication-next-day anchor and the latest
      // archived read per work. Newer reads remain untouched by this tier.
      const archived=db.prepare(`DELETE FROM account_stats WHERE id IN (
        SELECT id FROM (
          SELECT id,captured_at,published_at,
            ROW_NUMBER() OVER(PARTITION BY account_id,external_id ORDER BY captured_at DESC,id DESC) latest,
            ROW_NUMBER() OVER(PARTITION BY account_id,external_id,
              CASE WHEN CAST((captured_at+28800000)/86400000 AS INTEGER)=CAST((published_at+28800000)/86400000 AS INTEGER)+1 THEN 1 ELSE 0 END
              ORDER BY captured_at DESC,id DESC) anchor
          FROM account_stats WHERE captured_at<?
        ) WHERE latest>1 AND NOT (
          CAST((captured_at+28800000)/86400000 AS INTEGER)=CAST((published_at+28800000)/86400000 AS INTEGER)+1 AND anchor=1)
      )`).run(now-60*DAY).changes;
      const reads=db.prepare('DELETE FROM account_reads WHERE captured_at<?').run(now-90*DAY).changes;
      db.prepare('DELETE FROM video_read_uploads WHERE captured_at<?').run(now-90*DAY);
      const covers=db.prepare('DELETE FROM stats_covers WHERE created_at<?').run(now-90*DAY).changes;
      const adSnaps=db.prepare(`DELETE FROM ${adTables.snapshots} WHERE read_at<?`).run(now-30*DAY).changes;
      return {stats:stats+archived,reads,covers,adSnaps};
    })();
    for(const row of expired){if(!mediaName.test(row.filename))throw new Error('数据库含异常封面文件名');const file=inside(resolve(dataDir,'media'),resolve(dataDir,'media',row.filename));if(existsSync(file)){regular(file);unlinkSync(file);}}
    return result;
  } finally {release();}
}
export async function runNightlyBackup(
  db: LedgerDatabase,
  dataDir: string,
  logger: {info:(o:any,m?:string)=>void;error:(o:any,m?:string)=>void},
  introStorage?:VideoStorage,
) {
  try {
    const result=await createBackup(db,dataDir);
    logger.info(result,'nightly backup complete');
  } catch(err) {logger.error({err},'nightly backup failed');}
  // Retention is optional housekeeping; its failure must never skip backup.
  try {logger.info(maintainVideoData(db,dataDir),'video data retention complete');}
  catch(err) {logger.error({err},'video data retention failed');}
  try {logger.info({removed:cleanOrphanMedia(db,dataDir).length},'orphan cleanup complete');}
  catch(err) {logger.error({err},'orphan cleanup failed');}
  try {logger.info(await cleanupIntros(db,introStorage,Date.now()),'intro retention complete');}
  catch(err) {logger.error({err},'intro retention failed');}
  await runEditingCleanup(db,dataDir,logger,introStorage);
}

async function runEditingCleanup(db:LedgerDatabase,dataDir:string,logger:{info:(o:any,m?:string)=>void;error:(o:any,m?:string)=>void},
  storage?:VideoStorage){
  try {logger.info({removed:pruneEditingEvents(db,Date.now())},'editing event retention complete');}
  catch(err) {logger.error({err},'editing event retention failed');}
  try {logger.info({removed:await pruneEditingUploads(db,storage,Date.now())},'editing upload retention complete');}
  catch(err) {logger.error({err},'editing upload retention failed');}
  try{
    for(const entry of readdirSync(dataDir,{withFileTypes:true})){
      if(!entry.isDirectory()||!/^\.editing-dist-verify-[A-Za-z\d]{6}$/.test(entry.name))continue;
      const dir=inside(dataDir,resolve(dataDir,entry.name));
      const zip=resolve(dir,'package.zip');
      const stat=lstatSync(dir);
      if(!stat.isDirectory()||stat.isSymbolicLink()||Date.now()-stat.mtimeMs<DAY)continue;
      if(existsSync(zip)&&lstatSync(zip).isFile())unlinkSync(zip);
      if(!readdirSync(dir).length)rmSync(dir,{recursive:true});
    }
  }catch(err) {logger.error({err},'editing verification scratch retention failed');}
}
export function scheduleBackups(
  db: LedgerDatabase,
  dataDir: string,
  logger: {
    info: (o: any, m?: string) => void;
    error: (o: any, m?: string) => void;
  },
  introStorage?:VideoStorage,
  backupEnabled=true,
) {
  let timer: ReturnType<typeof setTimeout>,
    stopped = false,
    inflight: Promise<void> | undefined;
  let editingInflight: Promise<void>|undefined;
  const sweep=()=>{
    try {logger.info({removed:pruneReviewMarks(db)},'review mark retention complete');}
    catch(err) {logger.error({err},'review mark retention failed');}
    if(!editingInflight)editingInflight=runEditingCleanup(db,dataDir,logger,introStorage)
      .finally(()=>{editingInflight=undefined;});
  };
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(
      () => {
        inflight = run();
      },
      Math.max(1000, nextBackupTime(Date.now()) - Date.now()),
    );
    timer.unref();
  };
  const run = async () => {
    try {
      if(backupEnabled)await runNightlyBackup(db,dataDir,logger,introStorage);
    } finally {
      schedule();
    }
  };
  if(backupEnabled)schedule();
  const editingTimer=setInterval(sweep,60*60_000);
  editingTimer.unref();
  sweep();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(editingTimer);
    await Promise.all([inflight,editingInflight]);
  };
}
