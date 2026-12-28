import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import {
  cancelMobilePublishSheet,
  confirmMobilePublishSheet,
  mobilePublishData,
  saveMobilePublishDraft,
  sheetRef,
  sheetSave,
} from "./mobile-publish-scope.js";

/** 手机发布单的 HTTP 边界：鉴权、入参校验与命令/查询调用。 */
export function registerMobilePublish(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: (req: FastifyRequest) => Promise<void>,
) {
  const base = "/api/mobile-publish";
  const guard = { preHandler: auth };
  app.get(base, guard, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const q = z
      .object({
        group: z.string().min(1).max(128).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(50),
      })
      .strict()
      .parse(req.query);
    return mobilePublishData(db, config, now, req.auth!.user, q);
  });

  app.post(base + "/draft", guard, async (req) =>
    saveMobilePublishDraft(db, config, now, req.auth!.user, sheetSave.parse(req.body)),
  );

  app.post(base + "/confirm", guard, async (req) =>
    confirmMobilePublishSheet(db, config, now, req.auth!.user, sheetRef.parse(req.body)),
  );

  app.post(base + "/cancel", guard, async (req) =>
    cancelMobilePublishSheet(
      db,
      config,
      now,
      req.auth!.user,
      sheetRef.omit({ version: true }).parse(req.body),
    ),
  );
}