import {z} from 'zod';
import {uuid, fileReference} from '../../../shared/workspace/workspace.js';
import {publishDraftPatch} from '../../../shared/publish/publish-draft.js';
import {productLink} from '../../../shared/publish/publication.js';
import {WORKSPACE_INTRO_BATCH_SIZE} from '../../../shared/intro.js';

/* ---------- 工作台 / 榜单 ---------- */
export const hotScopeQuery = z.enum(['group','company']).default('group');

/* ---------- 发布重发安排 ---------- */
export const repeatSourceQuery = z.object({name:z.string().trim().max(255).default('')}).strict();
export const repeatRemovalBody = z.object({confirmInterrupted:z.literal(true).optional()}).strict();

/* ---------- 发布草稿 ---------- */
export const draftPatchBody = z.object({
  paste:z.literal(true).optional(),
  rows:z.array(z.object({
    videoId:uuid,
    repeat:z.literal(true).optional(),
    changes:publishDraftPatch.nullable(),
  }).strict()).min(1).max(200),
}).strict();

/* ---------- 弃用与恢复 ---------- */
export const discardBody = z.object({
  videoIds: z.array(uuid).min(1).max(2000),
  reason: z.enum(['manual', 'unwanted']),
}).strict();
export const restoreBody = z.object({
  items: z.array(z.object({videoId: uuid, eventId: uuid}).strict()).min(1).max(2000),
}).strict();

/* ---------- 片子资料 ---------- */
export const videoNamesBody = z.object({
  items: z.array(z.object({
    videoId: uuid,
    taskId: z.string().regex(/^[a-f0-9-]{36}(?:\.\d+)?$/iu),
    talent: z.string().trim().max(80).optional(),
  }).strict()).max(200),
}).strict();
export const videoPatchBody = z.object({
  traffic: z.boolean().optional(),
  // 11-04: "" puts the video back to “没填产品” (undo of 同名的一起填).
  product: z.string().trim().min(1).max(200).or(z.literal("")).optional(),
  accountId: uuid.nullable().optional(),
  copy: z.string().max(100000).optional(),
  publishDescription: z.string().max(2000).optional(),
}).strict();
export const importedBody = z.object({
  videoIds: z.array(uuid).min(1).max(20),
  operationId: uuid,
}).strict();
export const reportBody = z.object({
  videoId: uuid,
  reason: z.enum(["字幕有错字", "读错字", "画面不对", "产品不对", "其他"]),
  detail: z.string().max(2000).default(""),
}).strict();

/* ---------- 开头（intros） ---------- */
export const introContextBody = (hasMode: boolean) => z.object({
  mode: z.enum(['summary','picker']).optional(),
  items: z.array(z.object({
    videoId: uuid,
    repeat: z.literal(true).optional(),
    accountId: uuid.nullable().optional(),
    overrideId: uuid.optional(),
  }).strict()).max(hasMode ? WORKSPACE_INTRO_BATCH_SIZE : 2000),
}).strict();
export const introSelectionBody = z.object({
  items: z.array(z.object({
    videoId: uuid,
    introId: uuid.nullable(),
    accountId: uuid.nullable().optional(),
  }).strict()).min(1).max(2000),
}).strict();
export const recordIntroBody = z.object({introId: uuid.nullable()}).strict();

/* ---------- 发布记录 ---------- */
export const captureChecksBody = z.object({
  checks: z.array(z.object({
    publicationId: uuid,
    complete: z.literal(true),
    windowFrom: z.number().int().positive(),
    windowTo: z.number().int().positive(),
    checkedAt: z.number().int().positive(),
  }).strict()).min(1).max(200),
}).strict();
export const confirmAbsentBody = z.object({
  confirmed: z.literal(true),
  legacyHost: z.boolean().optional(),
}).strict();
export const reconcileBody = z.object({
  items: z.array(z.object({
    publicationId: uuid,
    externalId: z.string().min(1).max(200),
    publishedAt: z.number().int().min(1),
  }).strict()).min(1).max(200),
}).strict();

/* ---------- 剪辑提交 ---------- */
export const submissionHashesBody = z.object({
  files: z.array(z.object({
    fileKey: z.string().min(1).max(200),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict()).max(20),
}).strict();
export const submissionDuplicatesBody = z.object({
  hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(200),
}).strict();
export const filesBody = z.object({
  origin: z.enum(["submit", "folder", "clone", "ai-write"]),
  files: z.array(fileReference).min(1).max(200),
  requirements: z.string().max(2000).default(""),
  recut: z.object({
    videoId: uuid,
    sourceTaskId: z.string().min(1).max(100),
    taskId: z.string().regex(/^[a-f0-9-]{36}\.1$/i),
  }).strict().optional(),
  trafficRepost: z.boolean().optional(),
  folderExportMatch: z.boolean().optional(),
}).strict();

/* ---------- 预览、别名、挂车、截图 ---------- */
export const previewBody = z.object({videoId: uuid}).strict();
export const aliasBody = z.object({
  alias: z.string().trim().min(1).max(200),
  product: z.string().trim().min(1).max(200),
}).strict();
export const productLinkBody = z.object({
  product: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  url: productLink,
}).strict();
export const productShotQuery = z.string().trim().min(1).max(200);

/* ---------- 仿写对话 ---------- */
export const chatOpenBody = z.object({
  benchmarkId: uuid.optional(),
  videoId: uuid.optional(),
  videoData: z.boolean().optional(),
  sourceKey: z.string().max(200).optional(),
  text: z.string().trim().max(12000).optional(),
  sourceProduct: z.string().max(200).optional(),
  product: z.string().max(200).optional(),
  from: z.enum(["link","video","shots","text"]).optional(),
  platform: z.enum(["douyin","wechat"]).optional(),
  author: z.string().max(200).optional(),
  title: z.string().max(2000).optional(),
  coverUrl: z.string().max(4096).refine(s=>!s || /^https:\/\//.test(s)).optional(),
  coverId: uuid.optional(),
}).strict();

/* ---------- 发布单 ---------- */
export const recoverUnstartedBody = z.object({
  publicationIds: z.array(uuid).max(200),
  message: z.string().min(1).max(200),
  notStarted: z.boolean().optional(),
}).strict();
export const prepareBody = z.object({itemId: uuid}).strict();
export const introCheckBody = z.object({itemId: uuid, introId: uuid}).strict();
export const attemptBody = z.discriminatedUnion('action',[
  z.object({action:z.literal('begin'),attemptId:uuid}).strict(),
  z.object({action:z.literal('prepare'),attemptId:uuid,itemId:uuid}).strict(),
  z.object({action:z.literal('recover'),attemptId:uuid,publicationIds:z.array(uuid).min(1).max(200),message:z.string().min(1).max(200)}).strict(),
]);
export const publishResultsBody = z.object({
  results: z.array(z.object({
    itemId: uuid,
    eventId: uuid,
    result: z.enum(["scheduled","published","failed","uncertain"]).optional(),
    publishedAt: z.number().int().optional(),
    externalId: z.string().min(1).max(200).optional(),
    notStarted: z.boolean().optional(),
    status: z.enum(['scheduled','published','failed','uncertain']).optional(),
    code: z.enum(['intro_missing','disk_full','intro_splice_failed']).optional(),
    introId: uuid.nullable().optional(),
    message: z.string().max(200).default(""),
  }).strict().refine(r=>!!(r.result||r.status)&&(!r.result||!r.status||r.result===r.status),'发布结果不一致')
    .transform(({status,...r})=>({...r,result:r.result||status!})),
  ).min(1).max(200),
}).strict();