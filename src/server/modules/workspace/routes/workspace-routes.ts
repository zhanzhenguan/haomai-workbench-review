import type { FastifyInstance } from "fastify";
import type { LedgerDatabase } from "../../../db.js";
import type { Config } from "../../../infra/config.js";
import type { RelayClient } from "../../ai/ai-client.js";
import type { Guard } from "../workspace-domain.js";
import { createWorkspaceContext } from "./workspace-context.js";
import { registerHotRoutes } from "./workspace-hot-routes.js";
import { registerIntroRoutes } from "./workspace-intros-routes.js";
import { registerReadRoutes } from "./workspace-read-routes.js";
import { registerRepeatRoutes } from "./workspace-repeats-routes.js";
import { registerDraftRoutes } from "./workspace-drafts-routes.js";
import { registerDiscardedRoutes } from "./workspace-discarded-routes.js";
import { registerVideoRoutes } from "./workspace-videos-routes.js";
import { registerSubmissionRoutes } from "./workspace-submissions-routes.js";
import { registerPreviewRoutes } from "./workspace-preview-routes.js";
import { registerChatRoutes } from "./workspace-chats-routes.js";
import { registerPublishJobRoutes } from "./workspace-publish-jobs-routes.js";
import { registerPublishRecordRoutes } from "./workspace-publish-records-routes.js";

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