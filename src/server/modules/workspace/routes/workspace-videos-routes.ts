import { ApiError } from "../../../auth/auth.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { importedBody, reportBody, videoNamesBody, videoPatchBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerVideoRoutes(ctx: WorkspaceContext) {
  const { app, config, auth, service } = ctx;
  app.post('/api/workspace/video-names', {preHandler: auth}, async req =>
    service.renameVideos(req.auth!.user, videoNamesBody.parse(req.body)));
  app.patch("/api/workspace/videos/:id", { preHandler: auth }, async (req) => {
    const id = uuid.parse((req.params as any).id);
    return service.patchVideo(req.auth!.user, id, () => videoPatchBody.parse(req.body));
  });
  app.post("/api/workspace/imported", { preHandler: auth }, async (req) =>
    service.markImported(req.auth!.user, importedBody.parse(req.body)));
  app.post("/api/workspace/report", { preHandler: auth }, async (req) => {
    if (!config.enableVideoReport)
      throw new ApiError(403, "DISABLED", "这个入口已关闭");
    return service.reportVideo(req.auth!.user, reportBody.parse(req.body));
  });
}