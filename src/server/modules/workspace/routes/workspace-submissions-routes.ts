import { requireNativeAiRequest } from "../../ai/ai-native-ai.js";
import { filesBody, submissionDuplicatesBody, submissionHashesBody } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerSubmissionRoutes(ctx: WorkspaceContext) {
  const { app, now, auth, workspaceFor, service } = ctx;
  app.post('/api/workspace/submission-hashes',{preHandler:auth},async req=>{
    const {files}=submissionHashesBody.parse(req.body);
    return service.submissionHashes(req.auth!.user,files);
  });
  app.post('/api/workspace/submission-duplicates',{preHandler:auth},async req=>{
    const {hashes}=submissionDuplicatesBody.parse(req.body);
    return service.submissionDuplicates(req.auth!.user,hashes);
  });
  app.post("/api/workspace/files", { preHandler: auth }, async (req) =>
    service.registerFiles(
      req.auth!.user,
      filesBody.parse(req.body),
      () => requireNativeAiRequest(req),
      () => workspaceFor(req,now()),
    ));
}