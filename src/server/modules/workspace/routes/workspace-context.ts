import type { FastifyInstance, FastifyRequest } from "fastify";
import { audit, type UserRow } from "../../../auth/auth.js";
import type { LedgerDatabase } from "../../../db.js";
import type { Config } from "../../../infra/config.js";
import { RelayClient } from "../../ai/ai-client.js";
import { AiSettingsStore } from "../../ai/ai-settings.js";
import { introEnabled } from "../../intro/intro-service.js";
import { createWorkspaceService, type Guard, type WorkspaceJobDto } from "../workspace-service.js";
import { workspacePoll } from "../workspace-poll.js";
import { workspaceIntroKeys, workspaceRevisionReader } from "../workspace-revisions.js";

export type { WorkspaceJobDto };

// 跨资源复用的路由上下文：db/config/now/auth/ai/log 以及原先由各 part 回传的 helper。
export type WorkspaceContext = {
  app: FastifyInstance;
  db: LedgerDatabase;
  config: Config;
  now: () => number;
  auth: Guard;
  ai: RelayClient;
  log: (u: UserRow, action: string, target: string | null, detail?: unknown) => void;
  workspaceFor: (req: FastifyRequest, at: number, enabled?: boolean) => any;
  serveCached: ReturnType<typeof workspacePoll>;
  service: ReturnType<typeof createWorkspaceService>;
  // checkAccounts=false only for reporting results: work already sent must come back even if
  // another row's account was retired or moved meanwhile (the job owner check above still applies).
  jobDto: (id: string, userId: string, deviceId?: string | null, checkAccounts?: boolean) => WorkspaceJobDto;
};

export function createWorkspaceContext(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  relayClient?: RelayClient,
): WorkspaceContext {
  const ai = relayClient || new RelayClient(new AiSettingsStore(db,config,now));
  const log = (
    u: UserRow,
    action: string,
    target: string | null,
    detail: unknown = {},
  ) => {
    if (u.role === "admin") audit(db, u, action, target, detail, now());
  };
  const service = createWorkspaceService({db, config, now, log, ai, workspaceFor});
  function workspaceFor(req:FastifyRequest,at:number,enabled=introEnabled(db,req)){
    const user=req.auth!.user,dto={...service.getWorkspace(user,at),publishDrafts:1,publishRepeat:1};
    if(!enabled)return dto;
    const introVersion=workspaceRevisionReader(db)(JSON.stringify(workspaceIntroKeys(user)));
    return {...dto,introVersion:JSON.stringify([introVersion,Math.floor((at+8*3600000)/86400000)])};
  }
  const serveCached=workspacePoll(app,db,config);
  return { app, db, config, now, auth, ai, log, workspaceFor, serveCached, service, jobDto:service.jobDto };
}