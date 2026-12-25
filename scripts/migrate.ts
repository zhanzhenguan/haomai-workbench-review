import "dotenv/config";
import { resolve } from "node:path";
import { openDatabase } from "../src/server/db.js";
const db = openDatabase(
  resolve(process.env.DATA_DIR || "./data", "ledger.sqlite"),
);
console.log(
  db
    .prepare(
      "SELECT version,name,applied_at FROM schema_migrations ORDER BY version",
    )
    .all(),
);
console.log("journal_mode:", db.pragma("journal_mode", { simple: true }));
db.close();
