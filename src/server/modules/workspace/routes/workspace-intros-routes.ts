import { ApiError } from "../../../auth/auth.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { introEnabled } from "../../intro/intro-service.js";
import { introContextBody, introSelectionBody, recordIntroBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerIntroRoutes(ctx: WorkspaceContext) {
  const { app, db, auth, service } = ctx;
  app.post('/api/workspace/intros/context',{preHandler:auth},async (req,reply)=>{
    const enabled=introEnabled(db,req);
    if(!enabled)return {enabled:false,items:[]};
    const hasMode=req.body!==null&&typeof req.body==='object'&&Object.hasOwn(req.body,'mode');
    const input=introContextBody(hasMode).parse(req.body);
    reply.header('cache-control','private, no-store');
    return service.introContext(req.auth!.user,input);
  });
  app.patch('/api/workspace/intros/selection',{preHandler:auth},async req=>{
    if(!introEnabled(db,req))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    return service.saveIntroSelection(req.auth!.user,introSelectionBody.parse(req.body).items);
  });
  app.patch('/api/workspace/publish-records/:publicationId/intro',{preHandler:auth},async req=>{
    if(!introEnabled(db,req))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    const input=recordIntroBody.parse(req.body),publicationId=uuid.parse((req.params as any).publicationId);
    return service.patchRecordIntro(req.auth!.user,publicationId,input.introId);
  });
}