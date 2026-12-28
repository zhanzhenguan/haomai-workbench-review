import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import { ApiError } from "../auth/auth.js";
import type { Config } from "../infra/config.js";

/**
 * 安全与请求体基础插件：cookie、helmet/CSP、限流、multipart。
 * mediaOrigins 由装配层传入（来自审片/云存的存储配置），让 plugins 不反向依赖 modules。
 */
export async function registerSecurity(
  app: FastifyInstance,
  config: Config,
  mediaOrigins: string[],
) {
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:", "https:", "haomai-extract:", "haomai-make:"],
        mediaSrc: ["'self'", "blob:", "haomai-extract:", "haomai-video:", "haomai-make:", ...(config.videoStorage ? [config.videoStorage.cosOrigin, config.videoStorage.cdnOrigin] : []), ...mediaOrigins],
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
}