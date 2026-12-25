import "dotenv/config";
import { resolve } from "node:path";
import { openDatabase } from "../src/server/db.js";
import {
  createBackup,
  restoreBackup,
  verifyBackup,
  cleanOrphanMedia,
} from "../src/server/maintenance.js";
const [command, input] = process.argv.slice(2),
  dataDir = resolve(process.env.DATA_DIR || "./data");
if (command === "restore") {
  if (!input) throw new Error("请指定备份目录");
  console.log(restoreBackup(resolve(input), dataDir));
} else if (command === "verify") {
  if (!input) throw new Error("请指定备份目录");
  const m = verifyBackup(resolve(input));
  console.log({
    verified: true,
    createdAt: m.createdAt,
    files: m.files.length,
  });
} else {
  const db = openDatabase(resolve(dataDir, "ledger.sqlite"));
  try {
    if (command === "backup") console.log(await createBackup(db, dataDir));
    else if (command === "cleanup")
      console.log({ removed: cleanOrphanMedia(db, dataDir) });
    else
      throw new Error(
        "命令：backup / verify <目录> / restore <目录> / cleanup",
      );
  } finally {
    db.close();
  }
}
