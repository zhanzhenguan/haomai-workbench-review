import "dotenv/config";
import { buildApp } from "./app.js";
import { readConfig } from "./infra/config.js";
import { appLock, scheduleBackups } from "./maintenance.js";
import {scheduleQihao} from './modules/qihao/qihao-domain.js';
import { openDatabase } from "./db.js";
import { resolve } from "node:path";
const config = readConfig();
const release = appLock(config.dataDir),
  db = openDatabase(resolve(config.dataDir, "ledger.sqlite"));
const app = await buildApp({ config, db, logger: true });
const stopBackup = scheduleBackups(db, config.dataDir, app.log,config.videoStorage,config.backupEnabled);
const stopQihao=scheduleQihao(db,app.log);
app.addHook("onClose", async () => {
  stopQihao();
  await stopBackup();
  db.close();
  release();
});
try {
  await app.listen({ host: config.host, port: config.port });
} catch (e) {
  await app.close();
  throw e;
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
