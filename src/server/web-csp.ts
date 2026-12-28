import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "./infra/config.js";
import { workflowMediaOrigins } from "./modules/review/review-workflow-cos.js";

export const CSP_REPORT_PATH = "/api/security/csp-report";
export const CSP_REPORT_HEADER = "Content-Security-Policy-Report-Only";
const REPORT_MIME = "application/csp-report";

export function webCspReportPolicy(config: Config, nonce?: string) {
  // Some previews always use COS, even when VIDEO_PLAY_VIA sends other videos to the CDN.
  const storage = config.videoStorage ? [config.videoStorage.cosOrigin, config.videoStorage.cdnOrigin] : [];
  const selfWithNonce = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
  return [
    "default-src 'none'",
    "base-uri 'none'",
    `script-src ${selfWithNonce}`,
    "script-src-attr 'none'",
    `style-src ${selfWithNonce}`,
    // The ranking and sprite markup includes generated, per-element animation styles.
    "style-src-attr 'unsafe-inline'",
    "font-src 'self'",
    // Previously saved hot-source covers may be HTTPS links from outside storage.
    ["img-src 'self' data: blob: https: haomai-extract: haomai-make:", ...storage].join(" "),
    ["media-src 'self' blob: haomai-extract: haomai-video: haomai-make:", ...storage, ...workflowMediaOrigins(config)].join(" "),
    "connect-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self'",
    `report-uri ${CSP_REPORT_PATH}`,
  ].join("; ");
}

const reportTypes = new Set([
  "default-src", "base-uri", "script-src", "script-src-elem", "script-src-attr",
  "style-src", "style-src-elem", "style-src-attr", "font-src", "img-src", "media-src",
  "connect-src", "worker-src", "object-src", "manifest-src", "frame-src", "frame-ancestors", "form-action",
]);
const sourceKinds = new Set(["inline", "eval", "wasm-eval", "data", "blob", "about", "haomai-video", "haomai-extract", "haomai-make"]);

function webOrigin(value: unknown) {
  if (typeof value !== "string") return undefined;
  const url = URL.parse(value);
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url.origin : undefined;
}

function reportedSource(value: unknown) {
  if (typeof value !== "string") return "unknown";
  const kind = value.split(":", 1)[0];
  if (sourceKinds.has(kind)) return kind;
  if (kind === "chrome-extension" || kind === "moz-extension") return "extension";
  return webOrigin(value) || "unknown";
}

export function registerCspReports(app: FastifyInstance, expectedOrigin: (req: FastifyRequest) => string) {
  return app.register(async scope => {
    // Only this route accepts the browser's report MIME. Never pass raw reports to a logger.
    scope.addContentTypeParser(REPORT_MIME, { parseAs: "string" }, (_req, body, done) => done(null, body));
    const limitAll = app.createRateLimit({ max: 240, timeWindow: "1 minute", keyGenerator: () => "csp-report" });
    scope.post<{ Body: string }>(CSP_REPORT_PATH, {
      bodyLimit: 8 * 1024,
      logLevel: "silent",
      config: { rateLimit: { max: 30, timeWindow: "1 minute", errorResponseBuilder: () => Object.assign(new Error("CSP 报告太频繁"), { statusCode: 429 }) } },
      onRequest: async (req, reply) => {
        const limited = await limitAll(req);
        if (!limited.isAllowed && limited.isExceeded)
          return reply.header("Retry-After", limited.ttlInSeconds).code(429).send();
        if (req.headers.origin && req.headers.origin !== expectedOrigin(req)) return reply.code(403).send();
        if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== REPORT_MIME)
          return reply.code(415).send();
      },
    }, (req, reply) => {
      let report: Record<string, unknown> | undefined;
      try { report = JSON.parse(req.body)?.["csp-report"]; } catch { return reply.code(400).send(); }
      const type = report?.["effective-directive"];
      if (typeof type === "string" && reportTypes.has(type) && webOrigin(report?.["document-uri"]) === expectedOrigin(req))
        app.log.info({ source: reportedSource(report?.["blocked-uri"]), type }, "CSP violation");
      return reply.code(204).send();
    });
  });
}
