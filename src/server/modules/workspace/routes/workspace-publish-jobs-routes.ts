import { ApiError } from "../../../auth/auth.js";
import { publishingPlan, uuid } from "../../../../shared/workspace/workspace.js";
import { requireNativeAiRequest } from "../../ai/ai-native-ai.js";
import { introClientVersion, introEnabled } from "../../intro/intro-service.js";
import { attemptBody, introCheckBody, prepareBody, publishResultsBody, recoverUnstartedBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerPublishJobRoutes(ctx: WorkspaceContext) {
  const { app, db, auth, service } = ctx;
  app.post('/api/workspace/publish-jobs/recover-unstarted',{preHandler:auth},async req=>{
    const input=recoverUnstartedBody.parse(req.body);
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    return service.recoverUnstarted(req.auth!.user,input);
  });
  app.post('/api/workspace/publish-jobs/:id/prepare',{preHandler:auth},async req=>{
    const input=prepareBody.parse(req.body);
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    const {user,session}=req.auth!,jobId=uuid.parse((req.params as any).id),deviceId=session.device_id||'demo';
    return service.preparePublishJob(user,jobId,input.itemId,deviceId);
  });
  app.post('/api/workspace/publish-jobs/:id/intro-check',{preHandler:auth},async req=>{
    const {session,user}=req.auth!;
    if(session.kind!=='token'&&!user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    const input=introCheckBody.parse(req.body);
    const jobId=uuid.parse((req.params as any).id),deviceId=session.device_id||'demo';
    return service.recheckPublishIntroJob(user,jobId,input.itemId,input.introId,deviceId);
  });
  app.post('/api/workspace/publish-jobs/:id/attempt',{preHandler:auth},async req=>{
    const {session,user}=req.auth!;
    if(session.kind!=='token'&&!user.demo)throw new ApiError(403,'TOKEN_REQUIRED','请在好麦里打开');
    const jobId=uuid.parse((req.params as any).id),deviceId=session.device_id||'demo';
    return service.publishAttempt(user,jobId,attemptBody.parse(req.body),deviceId,session.id);
  });
  app.post("/api/workspace/publish-jobs", { preHandler: auth }, async (req) => {
    const plan = publishingPlan.parse(req.body),
      {user,session}=req.auth!;
    return service.createPublishJobs(user, plan, {
      session:{id:session.id,kind:session.kind,deviceId:session.device_id},
      requireBridge:()=>requireNativeAiRequest(req),
      withIntros:()=>introEnabled(db,req),
    });
  });
  app.get(
    "/api/workspace/publish-jobs/:id",
    { preHandler: auth },
    async (req) => {
      const {user,session}=req.auth!;
      const native=session.kind==='token'&&req.headers['x-haomai-request']!=='web';
      return service.publishJob(user, uuid.parse((req.params as any).id), {
        deviceId:session.device_id??null,
        sessionId:session.id,
        native,
        legacy:native&&req.headers['x-haomai-publish-attempt']!=='1',
        introVersion:()=>introClientVersion(db,req)??null,
      });
    },
  );
  app.post(
    "/api/workspace/publish-jobs/:id/results",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user;
      if (req.auth!.session.kind !== "token" && !u.demo)
        throw new ApiError(
          403,
          "TOKEN_REQUIRED",
          "正式发布结果请由好麦设备报数",
        );
      const id = uuid.parse((req.params as any).id);
      return service.publishResults(u, id, () => publishResultsBody.parse(req.body), req.auth!.session.device_id);
    },
  );
}