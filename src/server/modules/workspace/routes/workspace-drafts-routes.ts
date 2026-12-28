import { draftPatchBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerDraftRoutes(ctx: WorkspaceContext) {
  const { app, auth, service } = ctx;
  app.patch('/api/workspace/publish-drafts',{preHandler:auth},async req=>
    service.patchDrafts(req.auth!.user,draftPatchBody.parse(req.body)));
}