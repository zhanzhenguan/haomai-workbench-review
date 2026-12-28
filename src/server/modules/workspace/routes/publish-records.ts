import { createHash } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../../../auth/auth.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { platformIdentityAvailable } from "../../publish/publication-capture.js";
import { captureCheckProblem, confirmAbsent, legacyCaptureDevice, recordCaptureCheck } from "../../publish/publication-review.js";
import { appendWorkspaceEvent } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerPublishRecordRoutes(ctx: WorkspaceContext) {
  const { app, db, now, auth } = ctx;
  const reviewItem=(publicationId:string,userId:string)=>{
    const p=db.prepare('SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=? AND j.user_id=?').get(publicationId,userId) as any;
    if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');return p;
  };
  app.post('/api/workspace/publish-records/capture-checks',{preHandler:auth},async req=>{
    if(req.auth!.session.kind!=='token'&&!req.auth!.user.demo)throw new ApiError(403,'TOKEN_REQUIRED','作品核对请由好麦设备报数');
    const input=z.object({checks:z.array(z.object({publicationId:uuid,complete:z.literal(true),windowFrom:z.number().int().positive(),windowTo:z.number().int().positive(),checkedAt:z.number().int().positive()}).strict()).min(1).max(200)}).strict().parse(req.body);
    // 11-10: one check that did not cover its row used to refuse the whole batch, and with it every other row's check
    // and the reconcile after it. Keep the ones that cover their row; name the rest in the log (ids and times only).
    const u=req.auth!.user,at=now(),skipped:{publicationId:string;reason:string}[]=[];let recorded=0;
    db.transaction(()=>{for(const check of input.checks){
      let p:any;try{p=reviewItem(check.publicationId,u.id);}catch(e){if(!(e instanceof ApiError))throw e;skipped.push({publicationId:check.publicationId,reason:'not this user’s'});continue;}
      const problem=captureCheckProblem(db,p,check,at);if(problem){skipped.push({publicationId:check.publicationId,reason:problem});continue;}
      recordCaptureCheck(db,u,p,check,at);recorded++;
    }})();
    if(skipped.length)console.warn(JSON.stringify({msg:'publish capture checks skipped',userId:u.id,recorded,skipped}));
    return {ok:true,recorded,skipped:skipped.length};
  });
  app.post('/api/workspace/publish-records/:publicationId/confirm-absent',{preHandler:auth},async req=>{
    const publicationId=uuid.parse((req.params as any).publicationId);
    const input=z.object({confirmed:z.literal(true),legacyHost:z.boolean().optional()}).strict().parse(req.body);
    const u=req.auth!.user;
    db.transaction(()=>{
      const legacy=input.legacyHost===true&&(!!u.demo||legacyCaptureDevice(db,u.id,req.auth!.session.device_id));
      confirmAbsent(db,u,reviewItem(publicationId,u.id),now(),legacy);
    })();return {ok:true};
  });
  app.post(
    "/api/workspace/publish-records/reconcile",
    { preHandler: auth },
    async (req) => {
      const u = req.auth!.user;
      if (req.auth!.session.kind !== "token" && !u.demo)
        throw new ApiError(
          403,
          "TOKEN_REQUIRED",
          "正式作品核对请由好麦设备报数",
        );
      const input = z
        .object({
          items: z
            .array(
              z
                .object({
                  publicationId: uuid,
                  externalId: z.string().min(1).max(200),
                  publishedAt: z.number().int().min(1),
                })
                .strict(),
            )
            .min(1)
            .max(200),
        })
        .strict()
        .parse(req.body);
      db.transaction(() => {
        for (const r of input.items) {
          const p = db
            .prepare(
              "SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.publication_id=?",
            )
            .get(u.id, r.publicationId) as any;
          if (!p)
            throw new ApiError(403, "PUBLICATION_SCOPE", "发布记录不属于你");
          if (r.publishedAt > now() + 300000)
            throw new ApiError(400, "FUTURE_TIME", "实际发布时间不能在未来");
          if(!platformIdentityAvailable(db,p.account_id,p.publication_id,r.externalId))throw new ApiError(409,'PLATFORM_WORK_CLAIMED','这个作品编号已经属于另一条发布记录，正在核对');
          const hex = createHash("sha256")
            .update(p.publication_id + ":" + r.externalId + ":" + r.publishedAt)
            .digest("hex");
          const key =
            hex.slice(0, 8) +
            "-" +
            hex.slice(8, 12) +
            "-4" +
            hex.slice(13, 16) +
            "-a" +
            hex.slice(17, 20) +
            "-" +
            hex.slice(20, 32);
          appendWorkspaceEvent(
            db,
            u,
            p.video_id,
            "publication_result",
            {
              publicationId: p.publication_id,
              externalId: r.externalId,
              accountId: p.account_id,
              result: "published",
              publishedAt: r.publishedAt,
              scheduledAt: p.scheduled_at,
              productLink: p.product_link,
              productName: p.product_name,
              isOriginal: !!p.is_original,
              description: p.description,
              shortTitle: p.short_title,
              aiLabel: p.ai_label,
            },
            now(),
            key,
          );
        }
      })();
      return { ok: true };
    },
  );
}