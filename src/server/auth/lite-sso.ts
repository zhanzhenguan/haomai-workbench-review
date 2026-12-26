import { createHmac, randomBytes } from "node:crypto";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { ApiError, audit } from "./auth.js";
import { DEFAULT_LITE_ADMIN_ORIGIN, type Config } from "../infra/config.js";
import type { LedgerDatabase } from "../db.js";

const TICKET_TTL_MS = 60_000;
const TICKET_LIMIT = 10;

export interface LiteTicketPayload {
  v: 1;
  aud: "ailite-admin";
  sub: string;
  iat: number;
  exp: number;
  jti: string;
}

export function signLiteTicket(secret: string, { v, aud, sub, iat, exp, jti }: LiteTicketPayload) {
  const body = Buffer.from(JSON.stringify({ v, aud, sub, iat, exp, jti }), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

interface LiteSsoOptions {
  db: LedgerDatabase;
  config: Pick<Config, "liteSsoSecret" | "liteAdminOrigin">;
  now: () => number;
  auth: (request: FastifyRequest) => Promise<void>;
}

const registerLiteSso: FastifyPluginAsync<LiteSsoOptions> = async (app, { db, config, now, auth }) => {
  const { liteSsoSecret, liteAdminOrigin = DEFAULT_LITE_ADMIN_ORIGIN } = config;
  const issuedByAdmin = new Map<string, number[]>();
  let sweepAt = 0;

  app.post("/api/sso/lite", { preHandler: auth }, async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    if (!liteSsoSecret) throw new ApiError(404, "SSO_DISABLED", "对外产品一次登录未开通");

    const actor = request.auth!.user;
    const iat = now();
    const cutoff = iat - TICKET_TTL_MS;
    if (iat >= sweepAt) {
      for (const [adminId, issued] of issuedByAdmin) {
        if (issued.every(at => at <= cutoff)) issuedByAdmin.delete(adminId);
      }
      sweepAt = iat + TICKET_TTL_MS;
    }
    const recent = (issuedByAdmin.get(actor.id) ?? []).filter(at => at > cutoff);
    if (recent.length >= TICKET_LIMIT) {
      const retryAfter = Math.ceil((Math.min(...recent) - cutoff) / 1000);
      reply.header("Retry-After", retryAfter);
      throw new ApiError(429, "LITE_SSO_RATE_LIMIT", "进门票发得太频繁，稍后再试", { retryAfter });
    }

    const exp = iat + TICKET_TTL_MS;
    const jti = randomBytes(16).toString("base64url");
    const token = signLiteTicket(liteSsoSecret, { v: 1, aud: "ailite-admin", sub: actor.id, iat, exp, jti });
    audit(db, actor, "lite_sso_ticket", null, { jti, exp }, iat);
    recent.push(iat);
    issuedByAdmin.set(actor.id, recent);
    return { url: `${liteAdminOrigin}/admin/sso#t=${token}` };
  });
};

export default registerLiteSso;
