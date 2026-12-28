import { ApiError } from "../../../auth/auth.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { captureChecksBody, confirmAbsentBody, reconcileBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerPublishRecordRoutes(ctx: WorkspaceContext) {
  const { app, auth, service } = ctx;
  app.post('/api/workspace/publish-records/capture-checks',{preHandler:auth},async req=>{
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','作品核对请由好麦设备报数');
    return service.captureChecks(req.auth!.user, captureChecksBody.parse(req.body));
  });
  app.post('/api/workspace/publish-records/:publicationId/confirm-absent',{preHandler:auth},async req=>{
    const publicationId=uuid.parse((req.params as any).publicationId);
    const input=confirmAbsentBody.parse(req.body);
    return service.confirmAbsent(req.auth!.user,publicationId,input.legacyHost===true,req.auth!.session.device_id??null);
  });
  app.post(
    "/api/workspace/publish-records/reconcile",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user;
      if (req.auth!.session.kind !== "token" && !u.demo)
        throw new ApiError(403, "TOKEN_REQUIRED", "正式作品核对请由好麦设备报数");
      return service.reconcile(u, reconcileBody.parse(req.body).items);
    },
  );
}