import type { FastifyInstance, FastifyRequest } from "fastify";
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import {
  cancelMobilePublishSheet,
  confirmMobilePublishSheet,
  mobilePublishData,
  saveMobilePublishDraft,
} from "./publish-service.js";
import { mobilePublishQuery, publishSheetRef, publishSheetSave } from "./publish-schema.js";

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
    const q = mobilePublishQuery.parse(req.query);
    return mobilePublishData(db, config, now, req.auth!.user, q);
  });

  app.post(base + "/draft", guard, async (req) =>
    saveMobilePublishDraft(db, config, now, req.auth!.user, publishSheetSave.parse(req.body)),
  );

  app.post(base + "/confirm", guard, async (req) =>
    confirmMobilePublishSheet(db, config, now, req.auth!.user, publishSheetRef.parse(req.body)),
  );

  app.post(base + "/cancel", guard, async (req) =>
    cancelMobilePublishSheet(
      db,
      config,
      now,
      req.auth!.user,
      publishSheetRef.omit({ version: true }).parse(req.body),
    ),
  );
}