import { z } from "../core/zod.js";
import { productLink, aiLabel } from "../publish/publication.js";
export type WorkspaceFilterData = {
  accounts: {id: string; name: string; talentId?: string | null; talentName?: string | null; avatar?: string}[];
  talents?: {id: string; name: string; avatar?: string}[];
  categories: {name: string; products: string[]}[];
};
export { makePrefs, makeInfo } from "../editing/make.js";
export const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
export const fileReference = z
  .object({
    fileKey: z.string().min(1).max(200),
    videoId: uuid.optional(),
    contentSha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    filename: z.string().min(1).max(300),
    folderRef: z.string().max(1000).default(""),
    folderName: z.string().max(100).optional(),
    traffic: z.boolean().optional(),
    qihao:z.union([z.object({slotId:uuid,sourceId:uuid}).strict(),z.object({made:z.object({talentId:uuid,fromText:z.string().max(12000).optional()}).strict()}).strict()]).optional(),
    makeJobId: uuid.optional(),
    subtitleBurned:z.boolean().optional(),
    clean:z.object({fileKey:z.string().min(1).max(200),filename:z.string().min(1).max(300),contentSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
    subtitles: z.object({fileKey:z.string().min(1).max(200),filename:z.string().min(1).max(300),contentSha256:z.string().regex(/^[a-f0-9]{64}$/),format:z.literal('haomai.word-subtitles@1')}).strict().optional(),
    duration: z.number().positive().max(86400).optional(),
    product: z.string().max(200).default(""),
    accountId: uuid.nullable().optional(),
    copy: z.string().max(100000).default(""),
    draftThumbnail: z.string().max(409600).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/).optional(),
  })
  .strict();
export type FileReference = z.infer<typeof fileReference>;
export type FolderSkipStatus = "in_jianying" | "published" | "making" | "discarded" | "scheduled";
export type FolderRegistrationSkip = { videoId: string; status: FolderSkipStatus };
export const editorialCard = z.object({
  n: z.number().int().min(1).max(3),
  label: z.string().max(100),
  versions: z.array(z.string().max(12000)).min(1).max(30),
  v: z.number().int().nonnegative(),
});
export const chatAction = z
  .object({
    cloneRequestId:uuid.optional(),
    sourceLines:z.array(z.object({sourceLine:z.number().int().positive(),text:z.string().trim().min(1).max(2000),start:z.number().nonnegative(),end:z.number().positive()}).strict()).min(1).max(300).optional(),
    targetLines:z.array(z.object({sourceLine:z.number().int().positive(),original:z.string().max(2000),text:z.string().trim().min(1).max(2000)}).strict()).max(300).optional(),
    productImages:z.array(z.string().max(300000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)).max(3).optional(),lineAction:z.enum(['all','replace','continue']).optional(),sourceLine:z.number().int().positive().optional(),facts:z.array(z.string().max(1000)).max(100).optional(),
    expectedVersion: z.number().int().nonnegative(),
    action: z.enum(["generate", "revise", "undo", "talent", "source", "product", "clone-lines"]),
    mode: z.enum(["imitate", "rewrite"]).optional(),
    product: z.string().trim().min(1).max(200).optional(),
    productRole: z.enum(["source", "target"]).optional(),
    talent: z.string().trim().min(1).max(80).optional(),
    instruction: z.string().max(2000).default(""),
    kind: z.enum(["hook", "oral", "short", "sent"]).optional(),
    card: z.number().int().min(0).max(2).optional(),
    sentence: z.number().int().min(0).max(200).optional(),
    text: z.string().trim().min(1).max(12000).optional(),
    supplement: z.string().max(4000).optional(),
  })
  .strict();
export const modelResultAction = z.object({
  action:z.literal('modelResult'),jobId:uuid,raw:z.unknown().optional(),
  error:z.object({code:z.string().max(80)}).strict().optional(),
}).strict().refine(v=>(v.raw!==undefined)!==!!v.error,'需要模型结果或失败原因');
export const publishingPlan = z
  .object({
    requestId: uuid,
    renameAfter: z.boolean().default(true),
    qihaoPreparation: z.literal(1).optional(),
    qihaoAuto: z.literal(1).optional(),
    items: z
      .array(
        z
          .object({
            videoId: uuid,
            repeatId: uuid.optional(),
            accountId: uuid,
              introId: uuid.nullable().optional(),
            scheduledAt: z.number().nullable(),
            productLink: productLink.nullable(),
            productName: z.string().max(200),
            isOriginal: z.boolean(),
            commentSelection: z.boolean().optional(),
            description: z.string().trim().min(1).max(2000),
            shortTitle: z.string().max(100).default(""),
            aiLabel: aiLabel.default("无需标注"),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
