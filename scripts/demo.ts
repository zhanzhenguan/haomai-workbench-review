import "dotenv/config";
import { resolve } from "node:path";
import { openDatabase } from "../src/server/db.js";
import { seedDemo, wipeDemo } from "./demo-data.js";
const db = openDatabase(
  resolve(process.env.DATA_DIR || "./data", "ledger.sqlite"),
);
try {
  if (process.argv[2] === "wipe") {
    console.log(
      `已删除 ${wipeDemo(db, resolve(process.env.DATA_DIR || "./data"))} 个演示账号及带演示标记的记录和媒体。`,
    );
  } else {
    const users = await seedDemo(db, {
      prototype: process.argv.includes("--prototype"),
    });
    console.log("演示账号（初始密码只在这里显示一次，第一次登录必须改密码）：");
    for (const u of users)
      console.log(
        `${u.name}\t${u.phone}\t${u.role}\t${u.initialPassword.slice(0, 3)} ${u.initialPassword.slice(3)}`,
      );
    console.log(
      `已创建 ${users.length} 人；演示数据均已标记，可用 npm run wipe:demo 清理。`,
    );
  }
} finally {
  db.close();
}
