import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { loginSchema, passwordSchema } from "../../shared/schema.js";
import {
  ApiError,
  COOKIE,
  audit,
  createSession,
  digest,
  getUser,
  hashPassword,
  publicUser,
  verifyPassword,
  type UserRow,
} from "../auth/auth.js";
import { loginBackoff } from "../auth/login-backoff.js";
import { isolatedParams, isolatedSql } from "../auth/permission-flags.js";
import type { Authenticate } from "../auth/session-guard.js";
import type { LedgerDatabase } from "../db.js";
import type { Config } from "../infra/config.js";
import { perfEnabled } from "../modules/perf/perf-perf.js";
import { workflowReviewEnabled } from "../modules/review/review-workflow-cos.js";

/** 登录、登出、当前会话与改密。 */
export function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    config: Config;
    db: LedgerDatabase;
    now: () => number;
    authenticate: Authenticate;
    dummyHash: string;
  },
) {
  const { config, db, now, authenticate, dummyHash } = deps;
  // 云审片没对这个人开放时不带这个字段，登录回应和以前一字不差。
  const signedInUser = (user: UserRow) => ({
    ...publicUser(user, config.dataDir),
    ...(workflowReviewEnabled(config, user) ? { workflowCloudReviewEnabled: true } : {}),
  });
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
}