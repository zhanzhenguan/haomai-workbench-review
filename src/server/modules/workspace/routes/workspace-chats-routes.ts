import { chatAction, modelResultAction, uuid } from "../../../../shared/workspace/workspace.js";
import { requireAiBridge } from "../../ai/ai-native-ai.js";
import { chatOpenBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerChatRoutes(ctx: WorkspaceContext) {
  const { app, auth, service } = ctx;
  app.post("/api/workspace/chats/open", { preHandler: auth }, async (req) =>
    service.chatOpen(req.auth!.user, chatOpenBody.parse(req.body)));
  app.delete("/api/workspace/chats/:id", {preHandler:auth}, async(req)=>
    service.chatDelete(req.auth!.user, uuid.parse((req.params as any).id)));
  app.post(
    "/api/workspace/chats/:id/action",
    { preHandler: auth, bodyLimit:3*1024*1024 },
    async (req) => {
      const body = req.body as any;
      return service.chatAction(req.auth!.user, uuid.parse((req.params as any).id), {
        isModelResult: body?.action === 'modelResult',
        modelResult: () => modelResultAction.parse(req.body),
        action: () => chatAction.parse(req.body),
      }, () => requireAiBridge(req));
    },
  );
}