import { uuid } from "../../../../shared/workspace/workspace.js";
import { repeatCreation } from "../../publish/publish-schema.js";
import { updateRepeatMetadata } from "../../publish/publish-service.js";
import { repeatRemovalBody, repeatSourceQuery } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerRepeatRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth, service } = ctx;
  app.get('/api/workspace/publish-repeats/sources',{preHandler:auth},async req=>{
    const {name}=repeatSourceQuery.parse(req.query);
    return service.repeatSources(req.auth!.user,name);
  });
  app.post('/api/workspace/publish-repeats',{preHandler:auth},async req=>{
    const {rows}=repeatCreation.parse(req.body);
    return service.createRepeats(req.auth!.user,rows);
  });
  app.patch('/api/workspace/publish-repeats/:id',{preHandler:auth},async req=>
    updateRepeatMetadata(db,req.auth!.user,uuid.parse((req.params as any).id),req.body));
  app.delete('/api/workspace/publish-repeats/:id',{preHandler:auth},async req=>{
    const id=uuid.parse((req.params as any).id);
    const {confirmInterrupted}=repeatRemovalBody.parse(req.body??{});
    return service.removeRepeat(req.auth!.user,id,confirmInterrupted);
  });
}