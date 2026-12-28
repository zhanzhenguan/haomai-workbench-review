import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { ApiError } from "../auth/auth.js";

/** 统一错误出口：校验错误、业务错误、唯一约束、其余 5xx。 */
export function registerErrorHandler(app: FastifyInstance) {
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
}