import { ApiError } from "../../../auth/auth.js";
import { eventBatch } from "../../../../shared/workspace/ingest.js";
import { introEnabled } from "../../intro/intros.js";
import { dayStart } from "../../dashboard/dashboard.js";
import { workspacePublishDay } from "../../publish/publish-day.js";
import { saveReviewMarks } from "../../review/review-marks.js";
import { appendWorkspaceEvent, ownVideo } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerReadRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth, workspaceFor, serveCached } = ctx;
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
  app.get('/api/workspace/publish-day',{preHandler:auth},async req=>{
    const user=req.auth!.user,at=now();
    const {planned,published}=workspacePublishDay(db,user.id,dayStart(at),at,null);
    return {now:at,planned,published};
  });
  app.post('/api/workspace/review-marks', {preHandler:auth}, async req =>
    saveReviewMarks(db,req.auth!.user,req.body,now()));
  app.post("/api/workspace/mock-events", { preHandler: auth }, async (req) => {
    const u = req.auth!.user;
    if (!u.demo) throw new ApiError(403, "DEMO_ONLY", "请用演示账号验收");
    const input = eventBatch.parse(req.body);
    db.transaction(() => {
      for (const e of input.events) {
        if (e.type === "heartbeat" || !e.video_id)
          throw new ApiError(400, "MOCK_VIDEO_REQUIRED", "演示需要指定片子");
        if (e.user_id && e.user_id !== u.id)
          throw new ApiError(403, "VIDEO_SCOPE", "演示只能改自己的片子");
        ownVideo(db, u, e.video_id);
        if (e.type === "publication_result" || e.type === "submitted")
          throw new ApiError(400, "USE_WORKSPACE", "提交和发布请走发布单");
        appendWorkspaceEvent(
          db,
          u,
          e.video_id,
          e.type,
          e.data,
          now(),
          e.client_event_id,
        );
      }
    })();
    return { ok: true };
  });
}