import { randomUUID } from "node:crypto";
import { z } from "zod";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { activePendingJobs, appendWorkspaceEvent, discardBlock, ownVideo, publishWorkResult, recentDiscards } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerDiscardedRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth } = ctx;
  app.get('/api/workspace/discarded', {preHandler: auth}, async req => ({
    items: recentDiscards(db, req.auth!.user, now()),
  }));
  app.post('/api/workspace/discarded', {preHandler: auth}, async req => {
    const input = z.object({
      videoIds: z.array(uuid).min(1).max(2000),
      reason: z.enum(['manual', 'unwanted']),
    }).strict().parse(req.body);
    const user = req.auth!.user;
    const resultsFor = db.prepare("SELECT result,job_id jobId FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled')");
    return db.transaction(() => {
      const at = now();
      const activeJobs = activePendingJobs(db, user.id, at);
      const discarded: {videoId: string; eventId: string}[] = [];
      const blocked: {videoId: string; reason: string}[] = [];
      for (const videoId of new Set(input.videoIds)) {
        const video = ownVideo(db, user, videoId);
        const results = resultsFor.all(videoId) as {result: string; jobId: string}[];
        const reason = discardBlock(results.map(row => publishWorkResult(row, activeJobs))) ||
          (video.status === 'ready' ? '' : '这条已不在“可以发”里');
        if (reason) {
          blocked.push({videoId, reason});
          continue;
        }
        const eventId = randomUUID();
        appendWorkspaceEvent(db, user, videoId, 'discarded', {reason: input.reason}, at, eventId);
        discarded.push({videoId, eventId});
      }
      return {discarded, blocked};
    })();
  });
  app.post('/api/workspace/discarded/restore', {preHandler: auth}, async req => {
    const {items} = z.object({
      items: z.array(z.object({videoId: uuid, eventId: uuid}).strict()).min(1).max(2000),
    }).strict().parse(req.body);
    const user = req.auth!.user;
    return db.transaction(() => {
      const recent = new Map(recentDiscards(db, user, now()).filter(item=>item.reason!=='editing_replaced').map(item => [item.videoId, item.eventId]));
      const restored: string[] = [];
      for (const {videoId, eventId} of items) {
        ownVideo(db, user, videoId);
        if (recent.get(videoId) !== eventId) continue;
        appendWorkspaceEvent(db, user, videoId, 'restored', {}, now());
        recent.delete(videoId);
        restored.push(videoId);
      }
      return {restored};
    })();
  });
}