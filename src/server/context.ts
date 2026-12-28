import type { FastifyInstance, FastifyRequest } from "fastify";
import type { LedgerDatabase } from "./db.js";
import type { Config } from "./infra/config.js";
import type { RelayClient } from "./modules/ai/ai-client.js";
import type { DeviceDiagnosticQueue } from "./modules/ops/ops-device-diagnostic-queue.js";
import type { DashboardWorkers } from "./modules/dashboard/dashboard-workers.js";
import type { registerCopyLibrary } from "./modules/library/library-copy-library-routes.js";

type Uninitialized<T> = T;
export type AuthHook = (req: FastifyRequest) => Promise<void>;

export interface ServerContext {
  db: LedgerDatabase;
  config: Config;
  now: () => number;
  /** authenticate() —— 普通登录态 */
  auth: AuthHook;
  /** authenticate(false, true) —— 仅管理员 */
  admin: AuthHook;
  /** authenticate(false, false, false) —— 设备/外部系统免会话刷新 */
  systemAuth: AuthHook;
  /** key && config.videoStorage ? signStableImage(config.videoStorage, key, now()) : null */
  signImage: (key: string | null) => string | null;
  dashboardWorkers: DashboardWorkers | undefined;
  /** 按原装配顺序由对应模块赋值，供后续模块使用 */
  diagnostics: Uninitialized<DeviceDiagnosticQueue>;
  relayClient: Uninitialized<RelayClient>;
  copyLibrary: Uninitialized<ReturnType<typeof registerCopyLibrary>>;
}

export interface ServerModule {
  name: string;
  register(app: FastifyInstance, ctx: ServerContext): void | Promise<void>;
}

export function createServerContext(params: {
  db: LedgerDatabase;
  config: Config;
  now: () => number;
  auth: AuthHook;
  admin: AuthHook;
  systemAuth: AuthHook;
  signImage: (key: string | null) => string | null;
  dashboardWorkers: DashboardWorkers | undefined;
}): ServerContext {
  return {
    ...params,
    diagnostics: undefined as unknown as DeviceDiagnosticQueue,
    relayClient: undefined as unknown as RelayClient,
    copyLibrary: undefined as unknown as ReturnType<typeof registerCopyLibrary>,
  };
}
