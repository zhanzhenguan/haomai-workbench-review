import { ApiError } from "../../../auth/auth.js";
import { introEnabled } from "../../intro/intro-service.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerReadRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth, workspaceFor, serveCached, service } = ctx;
  app.get("/api/workspace", { preHandler: auth }, async (req, reply) => {
    while(!reply.raw.destroyed){
      const at=now(),enabled=introEnabled(db,req);
      const cached=serveCached(req,reply,at,enabled);
      if(cached===true)return reply;
      if(cached===false)return workspaceFor(req,at,enabled);
      // Another response is in serialization. Recheck this viewer and the clock after it finishes.
      await cached;
    }
    return reply;
  });
  app.get('/api/workspace/publish-day',{preHandler:auth},async req=>
    service.publishDay(req.auth!.user));
  app.post('/api/workspace/review-marks', {preHandler:auth}, async req =>
    service.reviewMarks(req.auth!.user,req.body));
  app.post("/api/workspace/mock-events", { preHandler: auth }, async (req) => {
    const u = req.auth!.user;
    if (!u.demo) throw new ApiError(403, "DEMO_ONLY", "请用演示账号验收");
    return service.mockEvents(u,req.body);
  });
}