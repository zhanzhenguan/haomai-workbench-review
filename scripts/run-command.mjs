import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
if (!["create-admin", "migrate", "demo","maintenance","merge-video-accounts","backfill-outfit-avatars"].includes(command))
  throw new Error("未知命令");
const compiled = "ops/scripts/" + command + ".js";
const useCompiled =
  process.env.NODE_ENV === "production" || !existsSync("node_modules/tsx");
const result = spawnSync(
  process.execPath,
  useCompiled
    ? [compiled, ...args]
    : ["node_modules/tsx/dist/cli.mjs", "scripts/" + command + ".ts", ...args],
  { stdio: "inherit", env: process.env },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
