import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import serveStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { WEB_CSP_NONCE_PLACEHOLDER } from "../../shared/web-build.js";
import type { Config } from "../infra/config.js";
import { CSP_REPORT_HEADER, webCspReportPolicy } from "../web-csp.js";

// Vite names hashed files "<name>-<8 chars>.<ext>"; only those may be cached for good.
const HASHED_ASSET = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;

/** 前端静态页：首页 nonce 注入、哈希资源长缓存、SPA 兜底 404。 */
export async function registerStaticWeb(
  app: FastifyInstance,
  options: { config: Config; webRoot: string; webHtml: string },
) {
  const { config, webRoot, webHtml } = options;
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