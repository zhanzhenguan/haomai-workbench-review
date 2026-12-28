import { createHash } from "node:crypto";
import { z } from "zod";
import { permissionFlags } from "../../../auth/permission-flags.js";
import { groupHotRanking, hotRanking, hotThreshold, requestHotPreviews } from "../../hot/hot-ranking.js";
import { registerHotRemovals } from "../../hot/hot-removals-routes.js";
import type { WorkspaceContext } from "./context.js";

export function registerHotRoutes(ctx: WorkspaceContext) {
  const { app, db, config, now, auth } = ctx;
  app.get("/api/workspace/hot", {preHandler:auth}, async(req,reply)=>{
    const scope=z.enum(['group','company']).default('group').parse((req.query as any).scope);
    const user=req.auth!.user, at=now(), hot=permissionFlags.isolateDemo&&user.demo?[]:scope==='company'?hotRanking(db,at,undefined,undefined,user.id):groupHotRanking(db,user,at);
    requestHotPreviews(db,hot,at,user,config);
    const dto={hot,sharesThreshold:hotThreshold(db),scope};
    const tag='W/"'+createHash('sha1').update(JSON.stringify(dto)).digest('base64url')+'"';
    reply.header('etag',tag).header('cache-control','private, no-cache');
    if(req.headers['if-none-match']===tag)return reply.code(304).send();
    return dto;
  });
  registerHotRemovals(app,db,now,auth);
}