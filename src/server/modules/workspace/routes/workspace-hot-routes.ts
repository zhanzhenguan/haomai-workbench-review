import { createHash } from "node:crypto";
import { registerHotRemovals } from "../../hot/hot-removals-routes.js";
import { hotScopeQuery } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerHotRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth, service } = ctx;
  app.get("/api/workspace/hot", {preHandler:auth}, async(req,reply)=>{
    const scope=hotScopeQuery.parse((req.query as any).scope);
    const dto=service.hotScope(req.auth!.user, scope);
    const tag='W/"'+createHash('sha1').update(JSON.stringify(dto)).digest('base64url')+'"';
    reply.header('etag',tag).header('cache-control','private, no-cache');
    if(req.headers['if-none-match']===tag)return reply.code(304).send();
    return dto;
  });
  registerHotRemovals(app,db,now,auth);
}