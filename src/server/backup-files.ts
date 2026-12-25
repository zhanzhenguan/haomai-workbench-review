// 备份文件夹里的复制和校验。只用 fs / crypto / better-sqlite3，不依赖服务器其他模块：
// 夜间备份把这部分放到子线程（backup-worker.ts）里跑，主线程照常接请求。
// 11-29：原来这些全在主线程同步跑，库 8 亿字节、图 2 万张，每晚 03:10 网站整整 6 分 40 秒不回任何请求。
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

export const mediaName =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|mp4)$/;
// 分块读，不一次把整个文件读进内存：库已 8 亿多字节，整读一次占同样多内存，到 2GB 时 readFileSync 直接报错。
export function sha(path: string) {
  const hash = createHash("sha256"),
    fd = openSync(path, "r"),
    chunk = Buffer.allocUnsafe(1 << 20);
  try {
    for (let n = readSync(fd, chunk, 0, chunk.length, null); n > 0; n = readSync(fd, chunk, 0, chunk.length, null))
      hash.update(chunk.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}
export function inside(root: string, path: string) {
  const rel = relative(resolve(root), resolve(path));
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw new Error("维护路径越过数据目录");
  return resolve(path);
}
export function regular(path: string) {
  if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile())
    throw new Error("只处理普通文件：" + basename(path));
}
export function referencedMedia(db: Database.Database) {
  const names = new Set<string>();
  const covers=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hot_source_covers'").get();
  const benchmarkCovers=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='benchmark_covers'").get();
  for (const r of db
    .prepare(
      "SELECT path filename FROM media_uploads UNION SELECT filename FROM product_shots"+(covers?' UNION SELECT filename FROM hot_source_covers':'')+(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stats_covers'").get()?' UNION SELECT filename FROM stats_covers':'')+(benchmarkCovers?' UNION SELECT filename FROM benchmark_covers':'')+(db.prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name='avatar_filename'").get()?' UNION SELECT avatar_filename FROM accounts WHERE avatar_filename IS NOT NULL':''),
    )
    .all() as { filename: string }[]) {
    if (!mediaName.test(r.filename)) throw new Error("数据库含异常媒体文件名");
    names.add(r.filename);
  }
  return names;
}
export interface Manifest {
  version: 1;
  createdAt: string;
  files: { path: string; bytes: number; sha256: string }[];
  sqlite: string;
  retentionDays: 14;
}
function readManifest(root: string): Manifest {
  if (lstatSync(root).isSymbolicLink()) throw new Error("备份不能是链接");
  regular(resolve(root, "manifest.json"));
  if (
    existsSync(resolve(root, "media")) &&
    lstatSync(resolve(root, "media")).isSymbolicLink()
  )
    throw new Error("备份媒体目录不能是链接");
  const manifest = JSON.parse(
    readFileSync(resolve(root, "manifest.json"), "utf8"),
  ) as Manifest;
  if (
    manifest.version !== 1 ||
    manifest.sqlite !== "ledger.sqlite" ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > 100000
  )
    throw new Error("备份清单不对");
  return manifest;
}
export function verifyBackup(folder: string): Manifest {
  const root = resolve(folder);
  const manifest = readManifest(root);
  const seen = new Set<string>();
  for (const f of manifest.files) {
    if (
      !f ||
      typeof f.path !== "string" ||
      !(
        f.path === "ledger.sqlite" ||
        (/^media\//.test(f.path) && mediaName.test(f.path.slice(6)))
      ) ||
      seen.has(f.path)
    )
      throw new Error("备份清单包含重复或非法路径");
    seen.add(f.path);
    const path = inside(root, resolve(root, ...f.path.split("/")));
    regular(path);
    if (statSync(path).size !== f.bytes || sha(path) !== f.sha256)
      throw new Error("校验失败：" + f.path);
  }
  if (!seen.has("ledger.sqlite")) throw new Error("备份缺少数据库");
  const db = new Database(resolve(root, "ledger.sqlite"), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    if (
      db.pragma("integrity_check", { simple: true }) !== "ok" ||
      (db.pragma("foreign_key_check") as any[]).length
    )
      throw new Error("备份数据库不完整");
    for (const name of referencedMedia(db))
      if (!seen.has("media/" + name)) throw new Error("备份缺少媒体：" + name);
  } finally {
    db.close();
  }
  return manifest;
}
/**
 * 清理旧备份时用的快速核对：清单读得出、数据库文件在且大小对得上。
 * 正式名字的备份文件夹都是在 createBackup 里完整校验通过后才改名过来的，
 * 不必每晚再把每份旧备份整个重算一遍（原来一份要一两分钟，四份全在主线程里）。
 * 恢复（restoreBackup）和 `npm run backup:verify` 照旧做完整校验。
 */
/** 清理旧备份时用的快速核对：逐个核清单里的文件在不在、大小对不对，只看文件信息、不算校验。
 *  11-30 审查：以前只核库文件，少了媒体的备份也算“好的”，会占掉保留名额、把更老的完整备份挤掉。 */
export function backupLooksComplete(folder: string): Manifest {
  const root = resolve(folder);
  const manifest = readManifest(root);
  const seen = new Set<string>();
  for (const f of manifest.files) {
    if (
      !f ||
      typeof f.path !== "string" ||
      !(
        f.path === "ledger.sqlite" ||
        (/^media\//.test(f.path) && mediaName.test(f.path.slice(6)))
      ) ||
      seen.has(f.path)
    )
      throw new Error("备份清单包含重复或非法路径");
    seen.add(f.path);
    const path = inside(root, resolve(root, ...f.path.split("/")));
    regular(path);
    if (statSync(path).size !== f.bytes) throw new Error("校验失败：" + f.path);
  }
  if (!seen.has("ledger.sqlite")) throw new Error("备份缺少数据库");
  return manifest;
}
/** 数据库快照已在 staging 里：复制它引用的媒体、写清单、完整校验。返回清单里的文件数。 */
export function fillBackupStaging(dataDir: string, staging: string, createdAt: string) {
  const snapshot = new Database(resolve(staging, "ledger.sqlite"), {
    readonly: true,
    fileMustExist: true,
  });
  let names: Set<string>;
  try {
    names = referencedMedia(snapshot);
  } finally {
    snapshot.close();
  }
  const files: Manifest["files"] = [];
  for (const name of names) {
    const src = inside(dataDir, resolve(dataDir, "media", name));
    regular(src);
    const dst = resolve(staging, "media", name);
    copyFileSync(src, dst);
    files.push({
      path: "media/" + name,
      bytes: statSync(dst).size,
      sha256: sha(dst),
    });
  }
  files.unshift({
    path: "ledger.sqlite",
    bytes: statSync(resolve(staging, "ledger.sqlite")).size,
    sha256: sha(resolve(staging, "ledger.sqlite")),
  });
  const manifest: Manifest = {
    version: 1,
    createdAt,
    files,
    sqlite: "ledger.sqlite",
    retentionDays: 14,
  };
  writeFileSync(
    resolve(staging, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  verifyBackup(staging);
  return files.length;
}
