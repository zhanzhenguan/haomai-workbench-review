import type { FastifyInstance } from "fastify";
import type { LedgerDatabase } from "../../../db.js";
import type { Config } from "../../../infra/config.js";
import type { RelayClient } from "../../ai/ai-client.js";
import type { Guard } from "../domain.js";
import { createWorkspaceContext } from "./context.js";
import { registerHotRoutes } from "./hot.js";
import { registerIntroRoutes } from "./intros.js";
import { registerReadRoutes } from "./read.js";
import { registerRepeatRoutes } from "./repeats.js";
import { registerDraftRoutes } from "./drafts.js";
import { registerDiscardedRoutes } from "./discarded.js";
import { registerVideoRoutes } from "./videos.js";
import { registerSubmissionRoutes } from "./submissions.js";
import { registerPreviewRoutes } from "./preview.js";
import { registerChatRoutes } from "./chats.js";
import { registerPublishJobRoutes } from "./publish-jobs.js";
import { registerPublishRecordRoutes } from "./publish-records.js";

// 工作台路由入口：上下文只构建一次，再按资源分发给各子模块注册。
export function registerWorkspaceRoutes(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  relayClient?: RelayClient,
) {
  const ctx = createWorkspaceContext(app, db, config, now, auth, relayClient);
  registerHotRoutes(ctx);
  registerIntroRoutes(ctx);
  registerReadRoutes(ctx);
  registerRepeatRoutes(ctx);
  registerDraftRoutes(ctx);
  registerDiscardedRoutes(ctx);
  registerVideoRoutes(ctx);
  registerSubmissionRoutes(ctx);
  registerPreviewRoutes(ctx);
  registerChatRoutes(ctx);
  registerPublishJobRoutes(ctx);
  registerPublishRecordRoutes(ctx);
}