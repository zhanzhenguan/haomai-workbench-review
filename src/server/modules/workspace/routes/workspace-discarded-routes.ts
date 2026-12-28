import { discardBody, restoreBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerDiscardedRoutes(ctx: WorkspaceContext) {
  const { app, auth, service } = ctx;
  app.get('/api/workspace/discarded', {preHandler: auth}, async req =>
    service.listDiscarded(req.auth!.user));
  app.post('/api/workspace/discarded', {preHandler: auth}, async req =>
    service.discardVideos(req.auth!.user, discardBody.parse(req.body)));
  app.post('/api/workspace/discarded/restore', {preHandler: auth}, async req =>
    service.restoreDiscarded(req.auth!.user, restoreBody.parse(req.body)));
}