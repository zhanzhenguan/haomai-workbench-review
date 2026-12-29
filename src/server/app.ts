import Fastify, { type FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { webBuildFromHtml } from "../shared/web-build.js";
import { hashPassword } from "./auth/auth.js";
import { createAuthenticate } from "./auth/session-guard.js";
import { createServerContext } from "./context.js";
import { openDatabase, type LedgerDatabase } from "./db.js";
import { type Config } from "./infra/config.js";
import { type RelayFetch } from "./modules/ai/ai-client.js";
import { DashboardWorkers } from "./modules/dashboard/dashboard-workers.js";
import { createServerModules } from "./modules/index.js";
import { installPerfHooks, registerPerf } from "./modules/perf/perf-service.js";
import { workflowMediaOrigins } from "./modules/review/review-workflow-cos.js";
import { primeVideoHistory } from "./modules/video/video-data-history.js";
import { signStableImage } from "./modules/video/video-preview-storage.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { registerRequestGuard } from "./plugins/request-guard.js";
import { registerSecurity } from "./plugins/security.js";
import { registerStaticWeb } from "./plugins/static-web.js";
import { registerRoutes } from "./routes/index.js";
import { installCooperativeReads } from "./utils/cooperative-reads.js";

interface AppOptions {
  config: Config;
  db?: LedgerDatabase;
  now?: () => number;
  logger?: boolean | { stream: { write(line: string): void } };
  staticFiles?: boolean;
  relayFetch?: RelayFetch;
  relayTimeoutMs?: number;
  /** Built page folder; defaults to dist/web under the working directory. */
  webRoot?: string;
  /** The live page build. Defaults to the entry script named in webRoot/index.html, read once at start. */
  build?: string | (() => string);
}
function readWebHtml(webRoot: string): string {
  try {
    return readFileSync(join(webRoot, "index.html"), "utf8");
  } catch {
    return "";
  }
}
/** 1.2.21: "" when there is no built page (tests, a server started before `vite build`). */
export function readWebBuild(webRoot: string): string {
  return webBuildFromHtml(readWebHtml(webRoot));
}
/** 只做装配：进程级组件（数据库、看板 workers）、插件、横切钩子、路由与应用上下文。 */
export async function buildApp(options: AppOptions) {
  const { config } = options;
  const now = options.now || Date.now;
  const webRoot = options.webRoot || resolve("dist/web");
  const webHtml = readWebHtml(webRoot);
  const startupBuild = typeof options.build === "string" ? options.build : webBuildFromHtml(webHtml);
  const webBuild = typeof options.build === "function" ? options.build : () => startupBuild;
  const loginUrl = (req: FastifyRequest) =>
    config.publicOrigin || `${req.protocol}://${req.headers.host}`;
  const db =
    options.db || openDatabase(resolve(config.dataDir, "ledger.sqlite"));
  primeVideoHistory(db,now());
  const app = Fastify({
    logger: options.logger
      ? {
          ...(typeof options.logger === "object" ? options.logger : {}),
          redact: [
            "req.headers.authorization",
            "req.headers.cookie",
            "res.headers.set-cookie",
            "res.headers.location",
          ],
          serializers: {
            req(req) {
              const path = req.url.split("?", 1)[0];
              const version = req.headers["accept-version"];
              return {
                method: req.method,
                url: path==='/api/editing/dist/delivery'||/^\/api\/library\/intros\/[^/]+\/preview$/.test(path) ? path : req.url,
                version: Array.isArray(version) ? version.join(", ") : version,
                host: req.host,
                remoteAddress: req.ip,
                remotePort: req.socket?.remotePort,
              };
            },
          },
        }
      : false,
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
  });
  app.decorateRequest("auth", null);
  const dashboardWorkers=await DashboardWorkers.start(db,{
    stuckHours:config.stuckHours,idleDays:config.idleDays,minClientVersion:config.minClientVersion,readyHours:config.readyHours,
  });
  installCooperativeReads(app,route=>!!dashboardWorkers?.available&&(route==='/api/dashboard'||route==='/api/team'));
  const perf=installPerfHooks(app,db,now,webBuild);
  app.addHook("onClose", async () => {
    await dashboardWorkers?.close();
    if (!options.db) db.close();
  });
  await registerSecurity(app, config, workflowMediaOrigins(config));
  const dummyHash = await hashPassword(randomBytes(32).toString("hex"));
  registerErrorHandler(app);
  if (config.workflowStorageProblem) app.log.warn(config.workflowStorageProblem);
  await registerRequestGuard(app, { config, loginUrl, webBuild });

  const authenticate = createAuthenticate({ db, config, now });
  const auth = authenticate();
  const admin = authenticate(false, true);
  registerPerf(app,perf,config.dataDir,auth,admin);

  app.get("/api/health", async () => {
    db.prepare("SELECT 1").get();
    return { status: "ok", build: webBuild() };
  });
  app.get("/api/web-build", (_req, reply) => reply.code(204).send());
  registerRoutes(app, { config, db, now, authenticate, auth, admin, dummyHash, loginUrl });

  const ctx = createServerContext({
    db, config, now, auth, admin, dashboardWorkers,
    systemAuth: authenticate(false, false, false),
    signImage: key => key && config.videoStorage ? signStableImage(config.videoStorage, key, now()) : null,
  });
  for (const module of createServerModules(options)) await module.register(app, ctx);

  if (options.staticFiles !== false && existsSync(webRoot))
    await registerStaticWeb(app, { config, webRoot, webHtml });
  return app;
}