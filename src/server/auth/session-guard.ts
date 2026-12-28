import type { FastifyRequest } from "fastify";
import type { LedgerDatabase } from "../db.js";
import type { Config } from "../infra/config.js";
import {
  ApiError,
  COOKIE,
  digest,
  equalDigest,
  getUser,
  type SessionRow,
} from "./auth.js";

export type Authenticate = (
  allowFirst?: boolean,
  admin?: boolean,
  touchSession?: boolean,
) => (req: FastifyRequest) => Promise<void>;

/** 会话鉴权工厂：cookie / Bearer 两种来源，含设备绑定、CSRF 与首登改密校验。 */
export function createAuthenticate(deps: {
  db: LedgerDatabase;
  config: Config;
  now: () => number;
}): Authenticate {
  const { db, config, now } = deps;
  return (allowFirst = false, admin = false, touchSession = true) =>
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
      if (touchSession)
        db.prepare(
          "UPDATE sessions SET last_seen_at=? WHERE id=? AND last_seen_at<?",
        ).run(now(), session.id, now() - 60000);
    };
}