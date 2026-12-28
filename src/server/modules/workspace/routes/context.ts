import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError, audit, getUser, type UserRow } from "../../../auth/auth.js";
import type { LedgerDatabase } from "../../../db.js";
import type { Config } from "../../../infra/config.js";
import { RelayClient } from "../../ai/ai-client.js";
import { AiSettingsStore } from "../../ai/ai-settings.js";
import { introEnabled, introPayload } from "../../intro/intros.js";
import { introTalentResolver } from "../../intro/intro-talent.js";
import { publishingAccount } from "../../publish/publish-accounts.js";
import { canConfirmAbsent, legacyCaptureDevice, publicationAutoCheck } from "../../publish/publication-review.js";
import { introDeviceSupports, publishIntroMismatch } from "../../publish/publish-start.js";
import type { Guard } from "../domain.js";
import { getWorkspace } from "../queries.js";
import { workspacePoll } from "../workspace-poll.js";
import { workspaceIntroKeys, workspaceRevisionReader } from "../workspace-revisions.js";

export type WorkspaceJobDto = {
  id: string; publishAttempt: number; qihaoAuto?: number; introCheck: number;
  renameAfter: boolean; items: any[];
};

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
  function workspaceFor(req:FastifyRequest,at:number,enabled=introEnabled(db,req)){
    const user=req.auth!.user,dto={...getWorkspace(db,config,user,at),publishDrafts:1,publishRepeat:1};
    if(!enabled)return dto;
    const introVersion=workspaceRevisionReader(db)(JSON.stringify(workspaceIntroKeys(user)));
    return {...dto,introVersion:JSON.stringify([introVersion,Math.floor((at+8*3600000)/86400000)])};
  }
  const serveCached=workspacePoll(app,db,config);
  function jobDto(id: string, userId: string,deviceId:string|null=null,checkAccounts=true) {
    const j = db
      .prepare("SELECT * FROM publish_jobs WHERE id=? AND user_id=?")
      .get(id, userId) as any;
    if (!j) throw new ApiError(404, "NOT_FOUND", "发布单没找到");
    const items=db.prepare('SELECT p.*,a.name account,v.product,s.filename,s.folder_ref,s.file_key,q.day qihao_day FROM publish_items p JOIN accounts a ON a.id=p.account_id JOIN videos v ON v.id=p.video_id LEFT JOIN source_files s ON s.video_id=p.video_id LEFT JOIN qihao_slots q ON q.id=p.qihao_slot_id WHERE p.job_id=? ORDER BY p.rowid').all(id) as any[];
    const actor=getUser(db,userId)!;
    if(checkAccounts)for(const item of items)if(item.result==='pending')publishingAccount(db,actor,item.account_id);
    const withIntros=!!deviceId&&introDeviceSupports(db,userId,deviceId);
    let talentResolver:ReturnType<typeof introTalentResolver>|undefined;
    return {
      id: j.id,
      publishAttempt: 1,
      ...(items.some(item=>item.qihao_auto===1)?{qihaoAuto:1}:{}),
      introCheck: 1,
      renameAfter: !!j.rename_after,
      items:items.map(item=>{
        let intro=null;
        if(withIntros&&item.intro_id&&item.intro_error_code!=='intro_talent_mismatch'){
          talentResolver??=introTalentResolver(db,actor.demo);
          if(!publishIntroMismatch(db,actor.demo,item,talentResolver))intro=introPayload(db,config,item.intro_id,now());
        }
        return {...item,...(withIntros?{intro}:{}),can_retry:item.result==='failed'&&item.not_started===1,
          can_confirm_absent:canConfirmAbsent(db,item,now()),legacy_capture_device:legacyCaptureDevice(db,userId,deviceId),
          ...publicationAutoCheck(db,item,now())};
      }),
    };
  }
  return { app, db, config, now, auth, ai, log, workspaceFor, serveCached, jobDto };
}