import {permissionFlags,isolatedSql,isolatedParams} from './permission-flags.js';
import {loginBackoff} from './login-backoff.js';
import {installPerfHooks,registerPerf,perfEnabled} from './perf.js';
import {installCooperativeReads} from './cooperative-reads.js';
import {DashboardWorkers} from './dashboard-workers.js';
import {accountDisplay,accountUserSql,addAccountUser,syncUserAccounts,userAccounts} from './account-identity.js';
import {saveTeam, teamState, teamAssignments, teamAssignmentChanges} from "./team-users.js";
import {registerTeam} from "./team.js";
import Fastify, { type FastifyRequest, type FastifyReply } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import serveStatic from "@fastify/static";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { WEB_BUILD_HEADER, WEB_CSP_NONCE_PLACEHOLDER, webBuildFromHtml } from "../shared/web-build.js";
import { CSP_REPORT_HEADER, CSP_REPORT_PATH, registerCspReports, webCspReportPolicy } from "./web-csp.js";
import { workflowMediaOrigins, workflowReviewEnabled } from "./workflow-cos.js";
import { z, ZodError } from "zod";
import ExcelJS from "exceljs";
import { parse } from "csv-parse/sync";
import { openDatabase, type LedgerDatabase } from "./db.js";
import { registerAvatars } from "./avatars.js";
import { registerIngest } from "./ingest.js";
import { registerDashboard } from "./dashboard.js";
import {registerBacklog} from './backlog.js';
import { registerHotSettings } from "./hot-ranking.js";
import {registerVideoData,registerRiseSettings} from './video-data.js';
import {primeVideoHistory} from './video-data-history.js';
import { registerMobilePublish } from "./mobile-publish.js";
import { registerWorkspace } from "./workspace.js";
import { AiSettingsStore } from "./ai-settings.js";
import { RelayClient, type RelayFetch } from "./ai-client.js";
import { registerAiRoutes } from "./ai-routes.js";
import { registerCoverRoutes } from "./cover-routes.js";
import {registerMake} from "./make.js";
import {registerBenchmarks} from './benchmark-routes.js';
import {registerCopyLibrary} from './copy-library-routes.js';
import {registerProducerJobs} from './producer-jobs.js';
import {registerAd} from './modules/ads/ad-routes.js';
import {registerQihao} from './qihao-routes.js';
import {registerDeviceDiagnostics} from './device-diagnostics.js';
import {registerDeviceLogPulls} from './device-log-pulls.js';
import {DeviceDiagnosticQueue} from './device-diagnostic-queue.js';
import {registerManage} from './manage.js';
import {registerLauncher} from './launcher.js';
import {registerLibrary} from './library-routes.js';
import {renameEditingGroupConfig} from './editing-dist-config.js';
import {registerIntros} from './modules/intro/intros.js';
import {videoPreviewEnabled, type Config} from "./config.js";
import {signStableImage,signVideoPlay} from "./video-preview-storage.js";
import {
  ApiError,
  audit,
  COOKIE,
  createSession,
  DAY,
  digest,
  equalDigest,
  getUser,
  hashPassword,
  initialPassword,
  maskPhone,
  publicUser,
  scope,
  verifyPassword,
  type SessionRow,
  type UserRow,
} from "./auth.js";
import {
  loginSchema,
  passwordSchema,
  userSchema,
  type Person,
  type UserInput,
} from "../shared/schema.js";
import { checkLibraryRoot } from "../shared/library-root.js";
import { groupLibraryRootsOverlap } from "./group-library-roots.js";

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
// Vite names hashed files "<name>-<8 chars>.<ext>"; only those may be cached for good.
const HASHED_ASSET = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
/** Polled reads that answer 304 when unchanged (see the preSerialization hook). */
const CONDITIONAL_READS = new Set([
  "/api/dashboard", "/api/team", "/api/video-data", "/api/ad/overview", "/api/ad/film", "/api/benchmarks", "/api/benchmarks/ranking",
  "/api/admin/festivals", "/api/admin/ai-settings", "/api/admin/hot-settings", "/api/admin/backup-status",
]);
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
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:", "https:", "haomai-extract:", "haomai-make:"],
        mediaSrc: ["'self'", "blob:", "haomai-extract:", "haomai-video:", "haomai-make:", ...(config.videoStorage ? [config.videoStorage.cosOrigin, config.videoStorage.cdnOrigin] : []), ...workflowMediaOrigins(config)],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
    referrerPolicy: { policy: "no-referrer" },
    hsts: config.production
      ? { maxAge: 15552000, includeSubDomains: false }
      : false,
  });
  await app.register(rateLimit, {
    global: false,
    max: 20,
    timeWindow: "1 minute",
    errorResponseBuilder: (_request, context) =>
      new ApiError(429, "IP_RATE_LIMIT", "这台网络登录太频繁，稍后再试", {
        retryAfter: Math.ceil(context.ttl / 1000),
      }),
  });
  await app.register(multipart, {
    limits: { files: 1, fields: 0, fileSize: 1_048_576, parts: 1 },
  });
  const dummyHash = await hashPassword(randomBytes(32).toString("hex"));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      reply.code(400).send({
        code: "VALIDATION",
        message: error.issues[0]?.message || "填写的内容不对",
        fields: error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      });
      return;
    }
    if (error instanceof ApiError) {
      reply
        .code(error.status)
        .send({ code: error.code, message: error.message, ...error.details });
      return;
    }
    const err = error as Error & { statusCode?: number; code?: string };
    if (err.code === "SQLITE_CONSTRAINT_UNIQUE") {
      reply
        .code(409)
        .send({ code: "DUPLICATE", message: "这个手机号或视频号已经存在了" });
      return;
    }
    if (err.statusCode && err.statusCode < 500) {
      reply.code(err.statusCode).send({
        code: err.code || "BAD_REQUEST",
        message: err.statusCode === 413 ? "文件太大，最多 1MB" : "请求格式不对",
      });
      return;
    }
    request.log.error({ err }, "request failed");
    reply
      .code(500)
      .send({ code: "INTERNAL", message: "暂时没办好，请稍后再试" });
  });
  // 云审片没对这个人开放时不带这个字段，登录回应和以前一字不差。
  const signedInUser = (user: UserRow) => ({
    ...publicUser(user, config.dataDir),
    ...(workflowReviewEnabled(config, user) ? { workflowCloudReviewEnabled: true } : {}),
  });
  if (config.workflowStorageProblem) app.log.warn(config.workflowStorageProblem);
  const defaultCsp = webCspReportPolicy(config);
  app.addHook("onRequest", async (req, reply) => {
    reply.header(CSP_REPORT_HEADER, defaultCsp);
    if (!req.url.startsWith("/api/")) return;
    reply.header("Cache-Control", "no-store");
    const build = webBuild();
    if (build) reply.header(WEB_BUILD_HEADER, build);
    // CSP beacons are browser-generated. The isolated endpoint checks its own origin and MIME.
    if (req.method === "POST" && req.routeOptions.url === CSP_REPORT_PATH) return;
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    // Launcher pairing and editing agent worker routes have no web login and use only their own key;
    // leave all management routes under the existing origin/CSRF checks.
    const apiPath = req.url.split('?')[0];
    if (['/api/launcher/pair','/api/launcher/heartbeat','/api/launcher/lease','/api/launcher/reserve','/api/launcher/result','/api/editing/agent/heartbeat'].includes(apiPath) ||
        /^\/api\/editing\/agent\/commands\/[^/]+\/result$/.test(apiPath)) return;
    const origin = req.headers.origin;
    const expected = loginUrl(req);
    if (origin && origin !== expected)
      throw new ApiError(403, "BAD_ORIGIN", "请从好麦页面操作");
    if (!req.headers.authorization && req.headers["x-haomai-request"] !== "web")
      throw new ApiError(403, "REQUEST_HEADER_REQUIRED", "请从好麦页面操作");
  });
  await registerCspReports(app, loginUrl);
  // 11-09: the pages poll these reads every 15 s to 5 min. Like /api/workspace, answer 304 with no body when
  // nothing but the clock (top-level "now") changed; api.ts keeps answers that carry an ETag and reuses them.
  app.addHook("preSerialization", async (req, reply, payload) => {
    if (req.method !== "GET" || reply.statusCode !== 200 || !payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
    const route = req.url.split("?")[0];
    if (!CONDITIONAL_READS.has(route) || route === "/api/video-data" || reply.getHeader("etag")) return payload;
    const { now: _clock, ...stable } = payload as Record<string, unknown>;
    const tag = 'W/"' + createHash("sha1").update(JSON.stringify(stable)).digest("base64url") + '"';
    reply.header("etag", tag);
    if (req.headers["if-none-match"] !== tag) return payload;
    reply.code(304);
    return {};
  });
  app.addHook("onSend", async (req, reply, payload) => {
    const route = req.url.split("?")[0];
    if (route === "/api/video-data" && req.method === "GET" && reply.statusCode === 200 &&
        !reply.getHeader("etag") && typeof payload === "string") {
      // The transport starts with its numeric clock. Hash the remaining bytes
      // directly so a large data response needs only one serialization.
      const hash = createHash("sha1");
      const firstComma = payload.indexOf(",");
      if (payload.startsWith('{"now":') && firstComma > 7) {
        hash.update("{").update(payload.slice(firstComma + 1));
      } else {
        const {now: _clock, ...stable} = JSON.parse(payload);
        hash.update(JSON.stringify(stable));
      }
      const tag = 'W/"' + hash.digest("base64url") + '"';
      reply.header("etag", tag);
      if (req.headers["if-none-match"] === tag) reply.code(304);
    }
    return reply.statusCode === 304 && CONDITIONAL_READS.has(route) ? "" : payload;
  });

  const authenticate =
    (allowFirst = false, admin = false, touchSession = true) =>
    async (req: FastifyRequest) => {
      const bearer = req.headers.authorization;
      if (bearer && !/^Bearer [A-Za-z0-9_-]{40,100}$/.test(bearer))
        throw new ApiError(401, "UNAUTHENTICATED", "请重新登录");
      const token = bearer ? bearer.slice(7) : req.cookies[COOKIE];
      if (!token || token.length > 200)
        throw new ApiError(401, "UNAUTHENTICATED", "请先登录");
      const session = db
        .prepare(
          "SELECT * FROM sessions WHERE token_hash=? AND kind=? AND revoked_at IS NULL AND expires_at>?",
        )
        .get(digest(config, token), bearer ? "token" : "web", now()) as
        | SessionRow
        | undefined;
      if (!session)
        throw new ApiError(401, "UNAUTHENTICATED", "登录过期了，请重新登录");
      const user = getUser(db, session.user_id);
      if (!user || user.status !== "active" || (config.production && !!user.demo))
        throw new ApiError(401, "UNAUTHENTICATED", "请重新登录");
      if (bearer && session.device_id !== req.headers["x-device-id"])
        throw new ApiError(403, "DEVICE_MISMATCH", "设备编号不对");
      if (!bearer && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        const csrf = req.headers["x-haomai-csrf"];
        if (
          typeof csrf !== "string" ||
          !equalDigest(session.csrf_hash, digest(config, csrf))
        )
          throw new ApiError(403, "CSRF", "页面过期了，刷新后再试");
      }
      if (user.must_change_password && !allowFirst)
        throw new ApiError(
          403,
          "PASSWORD_CHANGE_REQUIRED",
          "第一次登录，请先改成自己的密码",
        );
      if (admin && user.role !== "admin")
        throw new ApiError(403, "FORBIDDEN", "只有管理员能操作");
      req.auth = { user, session };
      if(touchSession)db.prepare(
        "UPDATE sessions SET last_seen_at=? WHERE id=? AND last_seen_at<?",
      ).run(now(), session.id, now() - 60000);
    };
  const auth = authenticate();
  const admin = authenticate(false, true);
  registerPerf(app,perf,config.dataDir,auth,admin);
  const setSessionCookie = (
    reply: FastifyReply,
    token: string,
    remember: boolean,
  ) =>
    reply.setCookie(COOKIE, token, {
      path: "/",
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: "lax",
      ...(remember ? { maxAge: 30 * 24 * 3600 } : {}),
    });

  const backoff = loginBackoff();
  const loginFailure = () => new ApiError(401, "INVALID_CREDENTIALS", "登录失败，请核对手机号和密码，稍后再试");
  const login =
    (kind: "web" | "token") =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const input = loginSchema.parse(req.body);
      if (kind === "token" && !input.deviceId)
        throw new ApiError(400, "DEVICE_REQUIRED", "好麦登录需要设备编号");
      const source = JSON.stringify([input.phone, req.ip, kind === "token" ? input.deviceId : null]);
      if (backoff.waiting(source, now())) throw loginFailure();
      const user = db
        .prepare(
          "SELECT u.*,g.name AS group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id"+isolatedSql(" AND g.demo=u.demo")+" WHERE phone=?",
        )
        .get(input.phone) as UserRow | undefined;
      const allowed = user?.status === "active" && !(config.production && user.demo);
      const valid = await verifyPassword(allowed ? user.password_hash : dummyHash, input.password);
      const session = db.transaction(() => {
        const fresh = allowed && user ? getUser(db, user.id) : undefined;
        const eligible = fresh?.status === "active" && !(config.production && fresh.demo) &&
          fresh.password_hash === user?.password_hash && fresh.phone === input.phone;
        if (!valid || !fresh || !eligible) {
          backoff.fail(source, now());
          req.log.info({ reason: !user ? "unknown" : !allowed ? "disabled_or_demo" : !eligible ? "changed" : "mismatch" }, "login rejected");
          throw loginFailure();
        }
        db.prepare(
          "UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?",
        ).run(fresh.id);
        if (kind === "token")
          db.prepare(
            "INSERT INTO clients(id,user_id,device_id,name,version,last_seen_at,demo) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id,device_id) DO UPDATE SET name=excluded.name,version=excluded.version,last_seen_at=excluded.last_seen_at",
          ).run(
            randomUUID(),
            fresh.id,
            input.deviceId,
            input.deviceName || input.deviceId,
            input.clientVersion || null,
            now(),
            fresh.demo,
          );
        return {fresh, ...createSession(
          db,
          config,
          fresh.id,
          kind,
          now(),
          input.deviceId,
          input.remember,
        )};
      }).immediate();
      backoff.clear(source);
      const {fresh} = session;
      if (kind === "web")
        setSessionCookie(reply, session.token, input.remember);
      return {
        user: signedInUser(fresh),
        perfEnabled: perfEnabled(db),
        mustChangePassword: !!fresh.must_change_password,
        ...(kind === "token"
          ? { token: session.token, expiresAt: session.expiresAt }
          : { csrfToken: session.csrfToken }),
      };
    };
  app.get("/api/health", async () => {
    db.prepare("SELECT 1").get();
    return { status: "ok", build: webBuild() };
  });
  app.get("/api/web-build", (_req, reply) => reply.code(204).send());
  app.post(
    "/api/auth/login",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    login("web"),
  );
  app.post(
    "/api/auth/token/login",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    login("token"),
  );
  app.get("/api/auth/me", { preHandler: authenticate(true) }, async (req) => {
    const { user, session } = req.auth!;
    // 同一会话的多个标签页共享稳定的 CSRF 值；数据库只保存摘要。
    const csrfToken = digest(config, "csrf:" + req.cookies[COOKIE]);
    return {
      user: signedInUser(user),
        perfEnabled: perfEnabled(db),
      ...(session.kind === "web" ? { csrfToken } : {}),
    };
  });
  app.post(
    "/api/auth/logout",
    { preHandler: authenticate(true) },
    async (req, reply) => {
      db.prepare("UPDATE sessions SET revoked_at=? WHERE id=?").run(
        now(),
        req.auth!.session.id,
      );
      reply.clearCookie(COOKIE, {
        path: "/",
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: "lax",
      });
      return { ok: true };
    },
  );
  app.post(
    "/api/auth/password",
    {
      preHandler: authenticate(true),
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const input = passwordSchema.parse(req.body);
      const { user, session } = req.auth!;
      if (!(await verifyPassword(user.password_hash, input.currentPassword)))
        throw new ApiError(400, "WRONG_PASSWORD", "原密码不对");
      const passwordHash = await hashPassword(input.newPassword);
      const replacement = db.transaction(() => {
        const at = now(), current = getUser(db, user.id, user.demo);
        if (!db.prepare("SELECT 1 FROM sessions WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>?").get(session.id, user.id, at))
          throw new ApiError(401, "UNAUTHENTICATED", "登录过期了，请重新登录");
        if (!current || current.password_hash !== user.password_hash || current.status !== "active")
          throw new ApiError(409, "CHANGED", "密码已经变了，请重新登录");
        db.prepare(
          "UPDATE users SET password_hash=?,must_change_password=0,failed_attempts=0,locked_until=NULL,password_changed_at=?,updated_at=? WHERE id=?",
        ).run(passwordHash, now(), now(), user.id);
        db.prepare(
          "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        ).run(now(), user.id);
        if (current.role === "admin")
          audit(
            db,
            current,
            "change_own_password",
            user.id,
            { passwordChanged: true },
            now(),
          );
        return createSession(
          db,
          config,
          user.id,
          session.kind,
          now(),
          session.device_id || undefined,
          !!session.remember,
        );
      }).immediate();
      if (session.kind === "web") {
        setSessionCookie(reply, replacement.token, !!session.remember);
      }
      return {
        user: signedInUser(getUser(db, user.id)!),
        ...(session.kind === "token"
          ? { token: replacement.token, expiresAt: replacement.expiresAt }
          : { csrfToken: replacement.csrfToken }),
      };
    },
  );

  function person(user: UserRow, accountNotices:string[]=[]): Person {
    const client = db
      .prepare(
        "SELECT version,last_seen_at FROM clients WHERE user_id=?"+isolatedSql(" AND demo=?")+" ORDER BY last_seen_at DESC LIMIT 1",
      )
      .get(user.id,...isolatedParams(user.demo)) as
      | { version: string | null; last_seen_at: number }
      | undefined;
    const accountDetails=accountDisplay(db,user.id);
    const accounts=accountDetails.map(a=>({name:a.name}));
    const versionLess = (a: string, b: string) => {
      const x = a.split(".").map(Number),
        y = b.split(".").map(Number);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
      }
      return false;
    };
    return {
      ...publicUser(user, config.dataDir),
      accountDetails,accountNotices,
      teamLead: !!user.team_lead,
      teamLeadId: user.team_lead_id,
      teamLeadName: user.team_lead_id ? getUser(db,user.team_lead_id,user.demo)?.name ?? null : null,
      teamSize: (db.prepare("SELECT COUNT(*) AS n FROM users WHERE team_lead_id=? AND group_id=?"+isolatedSql(' AND demo=?')+" AND role='member' AND team_lead=0").get(user.id,user.group_id,...isolatedParams(user.demo)) as {n:number}).n,
      accounts: accounts.map((a) => a.name),
      clientVersion: client?.version || null,
      lastSeenAt: client?.last_seen_at || null,
      createdAt: user.created_at,
      old:
        !!client?.version &&
        versionLess(client.version, config.minClientVersion),
      online: !!client && client.last_seen_at > now() - 60 * 60000,
    };
  }
  function validateGroup(input: UserInput, demo: number) {
    if (
      input.groupId &&
      !db.prepare("SELECT 1 FROM groups WHERE id=?"+isolatedSql(" AND demo=?")).get(input.groupId,...isolatedParams(demo))
    )
      throw new ApiError(400, "UNKNOWN_GROUP", "这个组不存在");
    if (input.accounts.length && !input.groupId)
      throw new ApiError(400, "GROUP_REQUIRED", "登记视频号需要先选组");
  }
  function insertUser(input: UserInput, hash: string, actor: UserRow) {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO users(id,name,phone,group_id,role,status,password_hash,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      input.name,
      input.phone,
      input.groupId,
      input.role,
      input.status,
      hash,
      now(),
      now(),
      permissionFlags.isolateDemo?actor.demo:0,
    );
    const accountNotices=[...new Set(input.accounts)].map(name=>addAccountUser(db,getUser(db,id)!,name,now())).flatMap(r=>r.shared?[r.shared]:[]);
    const teamBefore = teamAssignments(db,actor.demo);
    saveTeam(db, id, input);
    audit(
      db,
      actor,
      "create_user",
      id,
      {
        name: input.name,
        phone: maskPhone(input.phone),
        groupId: input.groupId,
        role: input.role,
        status: input.status,
        accounts: input.accounts,
        ...teamState(db,id),
        before:null,after:teamState(db,id),
        assignments: teamAssignmentChanges(teamBefore,teamAssignments(db,actor.demo)),
      },
      now(),
    );
    return person(getUser(db, id)!,accountNotices);
  }
  app.get("/api/groups", { preHandler: auth }, async (req) =>
    db
      .prepare(
        req.auth!.user.role === "admin"
          ? "SELECT id,name,library_root AS libraryRoot FROM groups"+isolatedSql(" WHERE demo=?")+" ORDER BY rowid"
          : "SELECT id,name,library_root AS libraryRoot FROM groups WHERE "+isolatedSql("demo=? AND ")+"id=?",
      )
      .all(
        ...isolatedParams(req.auth!.user.demo),
        ...(req.auth!.user.role === "admin" ? [] : [req.auth!.user.group_id]),
      ),
  );
  // 11-04: the group's shared folder (holds 「剪辑协作」). Admin: any group; 组长: only their own group.
  app.patch("/api/groups/:id/library", { preHandler: auth }, async (req) => {
    const actor = req.auth!.user;
    const { id } = req.params as { id: string };
    if (actor.role !== "admin" && !(actor.role === "leader" && actor.group_id === id))
      throw new ApiError(
        403,
        "FORBIDDEN",
        actor.role === "leader" ? "只能设自己组的共享素材库" : "只有管理员和组长能设共享素材库",
      );
    const input = z
      .object({ libraryRoot: z.string().max(4000) })
      .strict()
      .parse(req.body);
    const { value, problem } = checkLibraryRoot(input.libraryRoot.replaceAll("/", "\\"));
    if (problem) throw new ApiError(400, "BAD_LIBRARY_ROOT", problem);
    return db.transaction(() => {
      const groups = db
        .prepare("SELECT id,name,library_root FROM groups"+isolatedSql(" WHERE demo=?")+" ORDER BY rowid")
        .all(...isolatedParams(actor.demo)) as { id: string; name: string; library_root: string }[];
      const group = groups.find((row) => row.id === id);
      if (!group) throw new ApiError(404, "NOT_FOUND", "没找到这个组");
      const conflict = groups.find(
        (row) => row.id !== id && groupLibraryRootsOverlap(value, row.library_root),
      );
      if (conflict)
        throw new ApiError(409, "LIBRARY_ROOT_CONFLICT", `这个路径和${conflict.name}用的共享素材库有重叠，请换一个文件夹`);
      if (group.library_root !== value) {
        db.prepare("UPDATE groups SET library_root=? WHERE id=?"+isolatedSql(" AND demo=?")).run(value, id, ...isolatedParams(actor.demo));
        audit(
          db,
          actor,
          "set_group_library",
          id,
          { group: group.name, before: group.library_root, after: value },
          now(),
        );
      }
      return { id, name: group.name, libraryRoot: value };
    }).immediate();
  });
  app.patch("/api/admin/groups/:id", { preHandler: admin }, async (req) => {
    const { id } = req.params as { id: string };
    const { name } = z
      .object({ name: z.string().trim().min(1).max(30) })
      .strict()
      .parse(req.body);
    const {demo} = req.auth!.user;
    if (!db.prepare("SELECT 1 FROM groups WHERE id=?"+isolatedSql(" AND demo=?")).get(id,...isolatedParams(demo)))
      throw new ApiError(404, "NOT_FOUND", "没找到这个组");
    db.transaction(() => {
      db.prepare("UPDATE groups SET name=? WHERE id=?"+isolatedSql(" AND demo=?")).run(name, id, ...isolatedParams(demo));
      renameEditingGroupConfig(db,id,name);
      audit(db, req.auth!.user, "rename_group", id, { name }, now());
    })();
    return { ok: true };
  });
  app.get("/api/admin/users", { preHandler: admin }, async (req) => {
    const query = z
      .object({ q: z.string().trim().max(100).default("") })
      .parse(req.query);
    const q = /^[\d\s]+$/.test(query.q) ? query.q.replace(/\s/g, "") : query.q;
    const where = q
      ? `${permissionFlags.isolateDemo?" AND ":" WHERE "}(instr(u.name,?)>0 OR instr(u.phone,?)>0 OR EXISTS(SELECT 1 FROM accounts a WHERE ${isolatedSql("a.demo=u.demo AND ")}${accountUserSql('a','u.id')} AND instr(a.name,?)>0))`
      : "";
    const users = db
      .prepare(
        "SELECT u.*,g.name AS group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id"+isolatedSql(" AND g.demo=u.demo WHERE u.demo=?") +
          where +
          " ORDER BY u.created_at DESC,u.rowid DESC",
      )
      .all(...isolatedParams(req.auth!.user.demo),...(q ? [q, q, q] : [])) as UserRow[];
    return {
      people: users.map(user=>person(user)),
      minClientVersion: config.minClientVersion,
    };
  });
  app.get("/api/admin/users/:id", { preHandler: admin }, async (req) => {
    const user = getUser(db, (req.params as { id: string }).id, req.auth!.user.demo);
    if (!user) throw new ApiError(404, "NOT_FOUND", "没找到这个人");
    return { ...person(user), phone: user.phone };
  });
  app.post("/api/admin/users", { preHandler: admin }, async (req, reply) => {
    const input = userSchema.parse(req.body);
    validateGroup(input, req.auth!.user.demo);
    if (db.prepare("SELECT 1 FROM users WHERE phone=?").get(input.phone))
      throw new ApiError(409, "PHONE_EXISTS", "这个手机号已经有账号了");
    const password = initialPassword();
    const hash = await hashPassword(password);
    const user = db.transaction(() =>
      insertUser(input, hash, req.auth!.user),
    )();
    reply.code(201);
    return {
      user,
      phone: input.phone,
      initialPassword: password,
      loginUrl: loginUrl(req),
    };
  });
  app.patch("/api/admin/users/:id", { preHandler: admin }, async (req) => {
    const input = userSchema.parse(req.body);
    validateGroup(input, req.auth!.user.demo);
    const { id } = req.params as { id: string };
    const target = getUser(db, id, req.auth!.user.demo);
    if (!target) throw new ApiError(404, "NOT_FOUND", "没找到这个人");
    if (
      db
        .prepare("SELECT 1 FROM users WHERE phone=? AND id<>?")
        .get(input.phone, id)
    )
      throw new ApiError(409, "PHONE_EXISTS", "这个手机号已经有账号了");
    if (
      target.role === "admin" &&
      target.status === "active" &&
      (input.role !== "admin" || input.status !== "active") &&
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM users WHERE role='admin' AND status='active'"+isolatedSql(' AND demo=?'),
          )
          .get(...isolatedParams(target.demo)) as { n: number }
      ).n <= 1
    )
      throw new ApiError(400, "LAST_ADMIN", "至少要留一个正常使用的管理员");
    const accountNotices:string[]=[];
    db.transaction(() => {
      const beforeTeam = teamState(db,id), beforeAssignments = teamAssignments(db,target.demo);
      db.prepare(
        "UPDATE users SET name=?,phone=?,group_id=?,role=?,status=?,updated_at=? WHERE id=?",
      ).run(
        input.name,
        input.phone,
        input.groupId,
        input.role,
        input.status,
        now(),
        id,
      );
      saveTeam(db,id,input,target);
      const existing=userAccounts(db,id);
      accountNotices.push(...syncUserAccounts(db,target,getUser(db,id)!,input.accounts,now(),req.auth!.user));
      const accessOrder = {member: 0, leader: 1, admin: 2};
      const afterTeam = teamState(db,id);
      const grantsTeam = afterTeam.teamLead && (!beforeTeam.teamLead || afterTeam.teamMemberIds.some(member => !beforeTeam.teamMemberIds.includes(member)));
      const elevated = accessOrder[input.role] > accessOrder[target.role] || grantsTeam ||
        (input.role === "leader" && !!input.groupId && input.groupId !== target.group_id);
      if (input.status === "disabled" || input.phone !== target.phone || elevated)
        db.prepare(
          "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        ).run(now(), id);
      audit(
        db,
        req.auth!.user,
        "edit_user",
        id,
        {
          before: {
            name: target.name,
            phone: maskPhone(target.phone),
            groupId: target.group_id,
            role: target.role,
            status: target.status,
            accounts: existing.map((a) => a.name),
            ...beforeTeam,
          },
          after: { ...input, phone: maskPhone(input.phone), ...afterTeam },
          ...(elevated ? { sessionsRevoked: true } : {}),
          assignments: teamAssignmentChanges(beforeAssignments,teamAssignments(db,target.demo)),
        },
        now(),
      );
    })();
    return { user: person(getUser(db, id)!,accountNotices) };
  });
  app.post(
    "/api/admin/users/:id/reset-password",
    { preHandler: admin },
    async (req) => {
      const { id } = req.params as { id: string };
      const target = getUser(db, id, req.auth!.user.demo);
      if (!target) throw new ApiError(404, "NOT_FOUND", "没找到这个人");
      const password = initialPassword();
      const hash = await hashPassword(password);
      db.transaction(() => {
        db.prepare(
          "UPDATE users SET password_hash=?,must_change_password=1,failed_attempts=0,locked_until=NULL,updated_at=? WHERE id=?",
        ).run(hash, now(), id);
        db.prepare(
          "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        ).run(now(), id);
        audit(
          db,
          req.auth!.user,
          "reset_password",
          id,
          { mustChangePassword: true, sessionsRevoked: true },
          now(),
        );
      })();
      return {
        initialPassword: password,
        phone: target.phone,
        loginUrl: loginUrl(req),
      };
    },
  );
  app.get(
    "/api/admin/users/:id/tokens",
    { preHandler: admin },
    async (req) => ({
      tokens: db
        .prepare(
          "SELECT id,device_id AS deviceId,created_at AS createdAt,expires_at AS expiresAt,last_seen_at AS lastSeenAt,revoked_at AS revokedAt FROM sessions WHERE user_id="+(permissionFlags.isolateDemo?"(SELECT id FROM users WHERE id=? AND demo=?)":"?")+" AND kind='token' ORDER BY created_at DESC",
        )
        .all((req.params as { id: string }).id,...isolatedParams(req.auth!.user.demo)),
    }),
  );
  app.delete("/api/admin/tokens/:id", { preHandler: admin }, async (req) => {
    const { id } = req.params as { id: string };
    const session = db
      .prepare(permissionFlags.isolateDemo?"SELECT s.user_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.kind='token' AND u.demo=?":"SELECT user_id FROM sessions WHERE id=? AND kind='token'")
      .get(id,...isolatedParams(req.auth!.user.demo)) as { user_id: string } | undefined;
    if (!session) throw new ApiError(404, "NOT_FOUND", "没找到这次好麦登录");
    db.transaction(() => {
      db.prepare("UPDATE sessions SET revoked_at=? WHERE id=?").run(now(), id);
      audit(
        db,
        req.auth!.user,
        "revoke_token",
        session.user_id,
        { sessionId: id },
        now(),
      );
    })();
    return { ok: true };
  });
  app.get("/api/admin/audit", { preHandler: admin }, async (req) => {
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(100) })
      .parse(req.query);
    return {
      logs: db
        .prepare(
          "SELECT id,actor_id AS actorId,actor_name AS actorName,action,target_id AS targetId,changes_json AS changes,created_at AS createdAt FROM audit_logs"+isolatedSql(" WHERE demo=?")+" ORDER BY created_at DESC,rowid DESC LIMIT ?",
        )
        .all(...isolatedParams(req.auth!.user.demo),q.limit),
    };
  });

  app.post(
    "/api/admin/users/import",
    { preHandler: admin },
    async (req, reply) => {
      const file = await req.file();
      if (!file) throw new ApiError(400, "FILE_REQUIRED", "请选择一个名单表格");
      const buffer = await file.toBuffer();
      if (file.file.truncated)
        throw new ApiError(413, "FILE_TOO_LARGE", "文件最多 1MB");
      let rows: Record<string, unknown>[];
      try {
        if (/\.xlsx$/i.test(file.filename)) {
          const book = new ExcelJS.Workbook();
          await book.xlsx.load(buffer as never);
          const sheet = book.worksheets[0];
          if (!sheet || sheet.rowCount > 501)
            throw new ApiError(400, "IMPORT_ROWS", "一个表格最多 500 人");
          const headers: string[] = [];
          sheet.getRow(1).eachCell((cell, i) => {
            headers[i] = cell.text.trim();
          });
          rows = [];
          sheet.eachRow((row, n) => {
            if (n === 1) return;
            const record: Record<string, string> = {};
            headers.forEach((h, i) => {
              if (h) record[h] = row.getCell(i).text.trim();
            });
            if (Object.values(record).some(Boolean)) rows.push(record);
          });
        } else if (/\.(csv|tsv)$/i.test(file.filename))
          rows = parse(buffer.toString("utf8"), {
            bom: true,
            columns: true,
            skip_empty_lines: true,
            trim: true,
            delimiter: /\.tsv$/i.test(file.filename) ? "\t" : ",",
            max_record_size: 4096,
          });
        else throw new ApiError(400, "FILE_TYPE", "请用 xlsx、csv 或 tsv 表格");
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(
          400,
          "IMPORT_FORMAT",
          "表格没读出来，请检查表头和文件格式",
        );
      }
      if (!rows.length || rows.length > 500)
        throw new ApiError(400, "IMPORT_ROWS", "一个表格要有 1 到 500 人");
      const groups = db.prepare("SELECT id,name FROM groups"+isolatedSql(" WHERE demo=?")).all(...isolatedParams(req.auth!.user.demo)) as {
        id: string;
        name: string;
      }[];
      const roles: Record<string, string> = {
        组员: "member",
        小组长: "member",
        组长: "leader",
        管理员: "admin",
        member: "member",
        leader: "leader",
        admin: "admin",
      };
      const errors: { row: number; message: string }[] = [];
      const seen = new Set<string>();
      const inputs: UserInput[] = [];
      rows.forEach((row, i) => {
        const group = groups.find(
          (g) => g.name === String(row["组"] || "").trim(),
        );
        const parsed = userSchema.safeParse({
          name: String(row["名字"] || ""),
          phone: String(row["手机号"] || ""),
          groupId: group?.id || null,
          role: roles[String(row["身份"] || "").trim()] || "unknown",
          status: "active",
          teamLead: String(row["身份"] || "").trim() === "小组长",
          accounts: String(row["视频号"] || "")
            .split(/[、,，]/)
            .map((v) => v.trim())
            .filter(Boolean),
        });
        if (!parsed.success) {
          errors.push({ row: i + 2, message: parsed.error.issues[0].message });
          return;
        }
        if (
          !group &&
          String(row["组"] || "").trim() &&
          !["—", "无"].includes(String(row["组"]).trim())
        ) {
          errors.push({ row: i + 2, message: "这个组不存在" });
          return;
        }
        if (
          seen.has(parsed.data.phone) ||
          db.prepare("SELECT 1 FROM users WHERE phone=?").get(parsed.data.phone)
        ) {
          errors.push({
            row: i + 2,
            message: "这个手机号已经有账号了，或在表里重复了",
          });
          return;
        }
        seen.add(parsed.data.phone);
        inputs.push(parsed.data);
      });
      if (errors.length)
        throw new ApiError(
          400,
          "IMPORT_INVALID",
          "名单里有几行需要改，整批还没导入",
          { errors },
        );
      const credentials: {
        input: UserInput;
        password: string;
        hash: string;
      }[] = [];
      for (const input of inputs) {
        const password = initialPassword();
        credentials.push({
          input,
          password,
          hash: await hashPassword(password),
        });
      }
      const created = db.transaction(() => {
        const list = credentials.map((c) => ({
          user: insertUser(c.input, c.hash, req.auth!.user),
          initialPassword: c.password,
          phone: c.input.phone,
          loginUrl: loginUrl(req),
        }));
        audit(
          db,
          req.auth!.user,
          "import_users",
          null,
          { count: list.length, userIds: list.map((c) => c.user.id) },
          now(),
        );
        return list;
      })();
      reply.code(201);
      return { created };
    },
  );

  // 第 1 轮提供最小只读接口，以验证服务端数据范围；报数接口在第 2 轮交。
  app.get("/api/accounts", { preHandler: auth }, async (req) => {
    const actor=req.auth!.user;
    const where = actor.role==='member'?{sql:`a.demo=? AND ${accountUserSql()}`,params:[actor.demo,actor.id,actor.id]}:scope(actor, "a.user_id", "a.group_id", "a.demo");
    return {
      accounts: db
        .prepare(
          `SELECT a.id,a.name,a.user_id AS userId,a.group_id AS groupId FROM accounts a ${isolatedSql("JOIN users u ON u.id=a.user_id AND u.demo=a.demo")} WHERE a.retired_at IS NULL AND ${where.sql}`,
        )
        .all(...where.params),
    };
  });
  app.get("/api/videos", { preHandler: auth }, async (req) => {
    const where = scope(req.auth!.user, "v.user_id", "u.group_id", "v.demo");
    const detail =
      req.auth!.user.role === "member" ? "" : ",v.stuck_reason AS stuckReason";
    return {
      videos: db
        .prepare(
          `SELECT v.id,v.user_id AS userId,v.product,v.status,v.submitted_at AS submittedAt${detail} FROM videos v JOIN users u ON u.id=v.user_id ${isolatedSql("AND u.demo=v.demo")} WHERE v.merged_into_video_id IS NULL AND ${where.sql} ORDER BY v.submitted_at DESC LIMIT 500`,
        )
        .all(...where.params),
    };
  });
  app.get("/api/config", { preHandler: auth }, async () => ({
    enableVideoDownload: config.enableVideoDownload,
    enableVideoReport: config.enableVideoReport,
  }));
  // ── 账户 / 头像 ──
  registerAvatars(app, db, config, auth);
  // ── 设备诊断 / 数据接入 ──
  const diagnostics=new DeviceDiagnosticQueue(db.memory?':memory:':resolve(config.dataDir,'device-diagnostics.sqlite'));
  registerIngest(app, db, config, now, auth,diagnostics);
  // ── 看板 / 待办 / 团队 / 热点 / 视频数据 ──
  registerDashboard(app, db, config, now, auth,dashboardWorkers);
  registerBacklog(app,db,now,auth,admin,config);
  registerTeam(app, db, config, now, auth,dashboardWorkers);
  registerHotSettings(app, db, now, admin);
  registerVideoData(app,db,now,auth,actor=>videoPreviewEnabled(config,actor.phone),key=>key&&config.videoStorage?signStableImage(config.videoStorage,key,now()):null);
  // ── 设备诊断与日志回传 ──
  registerDeviceDiagnostics(app,db,diagnostics,now,authenticate(false,false,false),config.minClientVersion);
  registerDeviceLogPulls(app,db,resolve(config.dataDir,'device-log-pulls'),now,authenticate(false,false,false),config);
  // ── 管理 / 启动器 / 曝光设置 / AI 与封面 ──
  registerManage(app,db,now,auth,key=>key&&config.videoStorage?signStableImage(config.videoStorage,key,now()):null);
  registerLauncher(app,db,config,now,auth);
  registerRiseSettings(app,db,now,admin);
  const aiSettings = new AiSettingsStore(db, config, now);
  const relayClient = new RelayClient(aiSettings, options.relayFetch, options.relayTimeoutMs);
  registerAiRoutes(app, aiSettings, relayClient, auth, admin);
  registerCoverRoutes(app,db,config,now,auth);
  // ── 发布 / 工作台 / 制作 / 投放 / 素材库 ──
  registerMobilePublish(app, db, config, now, auth);
  registerWorkspace(app, db, config, now, auth, relayClient);
  registerMake(app,db,now,auth,relayClient);
  registerProducerJobs(app,db,config,now,auth,admin);
  registerAd(app,db,config,now,auth,admin);
  registerLibrary(app,db,config,now,auth);
  // ── 检索 / 人员 / 发布日历 / 单点登录 ──
  await app.register(import("./search.js"), { db, auth });
  await app.register(import("./staff.js"), { db, config, now, auth: authenticate(false, false, false) });
  await app.register(import("./publish-calendar.js"), { db, now, auth: authenticate(false, false, false) });
  await app.register(import("./lite-sso.js"), { db, config, now, auth: admin });
  // ── 片头 / 对标 / 复刻 ──
  registerIntros(app,db,config,now,auth);
  registerBenchmarks(app,db,config,now,auth,admin,relayClient);
  const copyLibrary=registerCopyLibrary(app,db,config,now,auth,relayClient);
  registerQihao(app,db,now,auth,key=>key&&config.videoStorage?signStableImage(config.videoStorage,key,now()):null,
    config.videoStorage,copyLibrary,config.qihaoDouyin);

  if (options.staticFiles !== false && existsSync(webRoot)) {
    const sendPage = (_req: FastifyRequest, reply: FastifyReply) => {
      const nonce = randomBytes(18).toString("base64");
      return reply
        .type("text/html; charset=utf-8")
        .header(CSP_REPORT_HEADER, webCspReportPolicy(config, nonce))
        .header("Cache-Control", "no-store")
        .send(webHtml.replaceAll(WEB_CSP_NONCE_PLACEHOLDER, nonce));
    };
    if (webHtml) {
      app.get("/", sendPage);
      app.get("/index.html", sendPage);
    }
    await app.register(serveStatic, {
      root: webRoot,
      prefix: "/",
      index: false,
      // Always pair the document body and header with a fresh nonce. Hashed assets keep their long cache.
      allowedPath: (path) => basename(path).replace(/[. ]+$/, "").toLowerCase() !== "index.html",
      setHeaders: (reply, path) => {
        if (/[\\/]assets[\\/]/.test(path) && HASHED_ASSET.test(basename(path)))
          reply.header("Cache-Control", "public, max-age=31536000, immutable");
      },
    });
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith("/api/") || !["GET", "HEAD"].includes(req.method))
        return reply
          .code(404)
          .send({ code: "NOT_FOUND", message: "没有这个接口" });
      // 11-09: a file missing under /assets/ is a page file from an older release. Answer a plain 404 instead of
      // the page itself, so an old open tab fails fast and reloads (lazy-page.tsx) rather than getting HTML as a
      // script — which the edge used to cache for a year under that name.
      if (req.url.startsWith("/assets/"))
        return reply.code(404).header("Cache-Control", "no-store").type("text/plain; charset=utf-8").send("not found");
      return webHtml ? sendPage(req, reply) : reply.code(404).send();
    });
  }
  return app;
}
