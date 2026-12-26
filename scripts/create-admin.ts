import "dotenv/config";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../src/server/db.js";
import { hashPassword, initialPassword } from "../src/server/auth/auth.js";
import { phoneSchema } from "../src/shared/schema.js";
const arg = (name: string) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const phone = phoneSchema.parse(arg("phone"));
const name = arg("name")?.trim();
if (!name || name.length > 40)
  throw new Error(
    "用法：npm run create-admin -- --phone <手机号> --name <名字>",
  );
const db = openDatabase(
  resolve(process.env.DATA_DIR || "./data", "ledger.sqlite"),
);
try {
  if (db.prepare("SELECT 1 FROM users WHERE phone=?").get(phone))
    throw new Error("这个手机号已经有账号了");
  const password = initialPassword();
  const hash = await hashPassword(password);
  const id = randomUUID();
  const now = Date.now();
  db.transaction(() => {
    db.prepare(
      "INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES (?,?,?,NULL,'admin',?,?,?)",
    ).run(id, name, phone, hash, now, now);
    db.prepare("INSERT INTO audit_logs VALUES (?,?,?,?,?,?,?,0)").run(
      randomUUID(),
      id,
      name,
      "bootstrap_admin",
      id,
      JSON.stringify({
        name,
        phone: phone.slice(0, 3) + "****" + phone.slice(7),
      }),
      now,
    );
  })();
  console.log(
    `管理员已建好：${name}\n登录账号：${phone}\n初始密码（只显示一次）：${password.slice(0, 3)} ${password.slice(3)}\n第一次登录必须改成自己的密码。`,
  );
} finally {
  db.close();
}
