// ops 构建不含 multipart 插件文件，这里显式引入请求扩展的类型声明。
import type {} from "@fastify/multipart";
import { createReadStream } from "node:fs";
import { ApiError } from "../../../auth/auth.js";
import { modelResultAction, uuid } from "../../../../shared/workspace/workspace.js";
import { requireAiBridge } from "../../ai/ai-native-ai.js";
import { aliasBody, previewBody, productLinkBody, productShotQuery } from "../workspace-schema.js";
import type { WorkspaceContext } from "./workspace-context.js";

export function registerPreviewRoutes(ctx: WorkspaceContext) {
  const { app, auth, service } = ctx;
  app.post("/api/workspace/preview", { preHandler: auth }, async (req) => {
    const { videoId } = previewBody.parse(req.body);
    return service.videoPreview(req.auth!.user, videoId);
  });
  app.post("/api/workspace/hot-preview", { preHandler: auth }, async (req) => {
    const { videoId } = previewBody.parse(req.body);
    return service.hotPreview(req.auth!.user, videoId);
  });
  app.post("/api/workspace/aliases", { preHandler: auth }, async (req) => {
    const i = aliasBody.parse(req.body);
    return service.saveAlias(req.auth!.user, i);
  });
  app.post(
    "/api/workspace/product-links",
    { preHandler: auth },
    async (req) => {
      const i = productLinkBody.parse(req.body);
      return service.saveProductLink(req.auth!.user, i);
    },
  );
  app.post('/api/workspace/product-shots/model-result',{preHandler:auth,bodyLimit:3*1024*1024},async req=>{
    const actor=requireAiBridge(req),result=modelResultAction.parse(req.body);
    return service.productShotModelResult(actor,result);
  });
  app.post(
    "/api/workspace/product-shots",
    { preHandler: auth, bodyLimit:4*1024*1024 },
    async (req) => {
      const product = productShotQuery.parse((req.query as any).product);
      return service.uploadProductShot(req.auth!.user, product, async () => {
        let part, buffer: Buffer;
        try {
          part = await req.file({
            limits: { files: 1, fields: 0, fileSize: 3 * 1024 * 1024 },
          });
          if (!part) throw new ApiError(400, "FILE_REQUIRED", "请选择截图");
          buffer = await part.toBuffer();
        } catch (e: any) {
          if (e.code === "FST_REQ_FILE_TOO_LARGE")
            throw new ApiError(413, "FILE_TOO_LARGE", "每张截图不能超过3MB");
          throw e;
        }
        return { filename: part.filename, mimetype: part.mimetype, buffer };
      }, () => requireAiBridge(req));
    },
  );
  app.get(
    "/api/product-shots/:id",
    { preHandler: auth },
    async (req, reply) => {
      const { mime, file } = service.productShotFile(req.auth!.user, uuid.parse((req.params as any).id));
      return reply
        .type(mime)
        .header("Cache-Control", "private, no-store")
        .send(createReadStream(file));
    },
  );
  app.delete(
    "/api/workspace/product-shots/:id",
    { preHandler: auth },
    async (req) => service.deleteProductShot(req.auth!.user, uuid.parse((req.params as any).id)),
  );
}