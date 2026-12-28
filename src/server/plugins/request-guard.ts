import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { WEB_BUILD_HEADER } from "../../shared/web-build.js";
import { ApiError } from "../auth/auth.js";
import type { Config } from "../infra/config.js";
import {
  CSP_REPORT_HEADER,
  CSP_REPORT_PATH,
  registerCspReports,
  webCspReportPolicy,
} from "../web-csp.js";

/** Polled reads that answer 304 when unchanged (see the preSerialization hook). */
const CONDITIONAL_READS = new Set([
  "/api/dashboard", "/api/team", "/api/video-data", "/api/ad/overview", "/api/ad/film", "/api/benchmarks", "/api/benchmarks/ranking",
  "/api/admin/festivals", "/api/admin/ai-settings", "/api/admin/hot-settings", "/api/admin/backup-status",
]);

/**
 * 请求守卫与轮询读取：
 * - onRequest：CSP 上报头、接口 no-store、构建号、跨站来源与页面请求头校验；
 * - preSerialization/onSend：轮询读取按内容哈希回 304。
 */
export async function registerRequestGuard(
  app: FastifyInstance,
  options: {
    config: Config;
    loginUrl: (req: FastifyRequest) => string;
    webBuild: () => string;
  },
) {
  const { config, loginUrl, webBuild } = options;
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
}