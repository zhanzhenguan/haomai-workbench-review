import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../infra/config.js";
import type { LedgerDatabase } from "../db.js";
import type { Authenticate } from "../auth/session-guard.js";
import { registerAdminUsers } from "./admin-users.js";
import { registerAuthRoutes } from "./auth.js";

interface RoutesDeps {
  config: Config;
  db: LedgerDatabase;
  now: () => number;
  authenticate: Authenticate;
  auth: (req: FastifyRequest) => Promise<void>;
  admin: (req: FastifyRequest) => Promise<void>;
  dummyHash: string;
  loginUrl: (req: FastifyRequest) => string;
}

/** 顶层路由注册表：登录鉴权与人员/组管理，装配层只调用这里一次。 */
export function registerRoutes(app: FastifyInstance, deps: RoutesDeps) {
  const { config, db, now, authenticate, auth, admin, dummyHash, loginUrl } = deps;
  registerAuthRoutes(app, { config, db, now, authenticate, dummyHash });
  registerAdminUsers(app, { db, config, now, auth, admin, loginUrl });
}