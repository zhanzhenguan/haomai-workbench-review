import { z } from "zod";
import { VIDEO_PREVIEW_LIMIT, videoPreviewKey } from "../video/video-preview-storage.js";

export const benchmarkUuid = z.string().uuid();
export const benchmarkCategory = z.string().trim().min(1).max(100);
const count = z.union([z.number().finite().nonnegative(), z.string().trim().max(40)]).nullable();
export const benchmarkStats = z.object({
  likes: count.optional(), shares: count.optional(), favorites: count.optional(), comments: count.optional(),
}).strict();
export type BenchmarkStatsInput = z.infer<typeof benchmarkStats>;

export const shareUrl = z.string().max(4096).default("")
  .refine(v => !v || /^https:\/\/(?:[a-z0-9-]+\.)*(?:douyin\.com|iesdouyin\.com|weixin\.qq\.com)\//i.test(v), "请贴抖音或视频号分享链接");

export const benchmarkCollectInput = z.object({
  platform: z.enum(["douyin", "wechat", "file"]),
  dedupKey: z.string().max(240).nullable().optional(),
  shareUrl,
  shortUri: z.string().max(160).default(""),
  title: z.string().trim().max(2000).default(""),
  author: z.string().max(200).default(""),
  duration: z.number().finite().nonnegative().max(7200).default(0),
  coverId: benchmarkUuid.optional(),
  text: z.string().trim().min(1).max(100000),
  category: benchmarkCategory,
  categorySource: z.enum(["ai", "person"]).default("person"),
  originalProduct: z.string().max(200).default(""),
  why: z.string().max(2000).default(""),
  stats: benchmarkStats.default({}),
}).strict();
export type BenchmarkCollectInput = z.infer<typeof benchmarkCollectInput>;

export const benchmarkListQuery = z.object({
  q: z.string().max(200).default(""),
  category: z.string().max(100).optional(),
  platform: z.enum(["douyin", "wechat", "file"]).optional(),
  days: z.coerce.number().int().min(0).max(36500).default(30),
  scope: z.enum(["company", "group", "mine"]).default("company"),
  sort: z.enum(["new", "shares", "imitations", "hits"]).default("new"),
  cursor: z.coerce.number().int().min(0).default(0),
  festival: z.string().max(100).optional(),
}).strict();
export type BenchmarkListQuery = z.infer<typeof benchmarkListQuery>;

export const benchmarkRankingQuery = z.object({
  period: z.enum(["month", "week", "all"]).default("month"),
  sort: z.enum(["imitations", "plays"]).default("imitations"),
});

export const benchmarkCheckInput = z.object({
  dedupKey: z.string().max(240).optional(),
  shareUrl,
  text: z.string().max(100000).optional(),
  keys: z.array(z.string().max(240)).max(100).optional(),
  record: z.boolean().default(false),
}).strict();
export type BenchmarkCheckInput = z.infer<typeof benchmarkCheckInput>;

export const benchmarkPatchInput = z.object({
  category: benchmarkCategory.optional(),
  text: z.string().trim().min(1).max(100000).optional(),
}).strict();

export const benchmarkAssignInput = z.object({
  assigneeId: benchmarkUuid,
  note: z.string().max(1000).default(""),
}).strict();

export const benchmarkIdentifyInput = z.object({
  title: z.string().max(2000),
  text: z.string().min(1).max(100000),
}).strict();

export const benchmarkCapabilitiesInput = z.object({
  statistics: z.boolean(),
  stableId: z.boolean(),
  fields: z.array(z.string().regex(/^[A-Za-z0-9_.]{1,160}$/)).max(200),
}).strict();

export const benchmarkRefreshClaimInput = z.object({ publishing: z.boolean() }).strict();
export const benchmarkRefreshResultInput = z.object({
  id: benchmarkUuid, stats: benchmarkStats.optional(), failed: z.boolean().default(false),
}).strict();

export const festivalInput = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.string().max(30),
  rule: z.string().max(100).regex(/^(?:fixed:\d{1,2}-\d{1,2}|lunar:(?:\d{1,2}-\d{1,2}|eve)|nth:\d{1,2}-[1-5]-[0-6])$/),
  lead: z.number().int().refine(n => [3, 5, 7, 10, 14].includes(n)).default(7),
  remind: z.boolean().default(true),
  theme: z.string().max(2000).default(""),
  products: z.array(benchmarkCategory).max(4).default([]),
}).strict();
export const festivalPatchInput = festivalInput.extend({
  lead: festivalInput.shape.lead.unwrap(),
  remind: festivalInput.shape.remind.unwrap(),
  theme: festivalInput.shape.theme.unwrap(),
  products: festivalInput.shape.products.unwrap(),
}).partial();
export const festivalId = z.string().max(100);
export type FestivalInput = z.infer<typeof festivalInput>;

/* 预览（视频样片）相关 */
export const previewBytes = z.number().int().positive().max(VIDEO_PREVIEW_LIMIT);
export const previewSha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const previewQuality = z.object({
  width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192),
  videoKbps: z.number().int().positive().max(100000),
}).strict();
export const previewSourceInput = z.object({ source: z.string().min(1).max(4000), sha256: previewSha256 }).strict();
export const previewPrepareInput = z.object({ bytes: previewBytes, quality: previewQuality.optional() }).strict();
export const previewFinishInput = z.object({ ticket: z.string().min(1).max(2048) }).strict();
export const previewTicketSchema = z.object({
  kind: z.literal("benchmark"), id: benchmarkUuid, actor: benchmarkUuid, key: z.string().regex(videoPreviewKey),
  bytes: previewBytes, quality: previewQuality.optional(), expires: z.number().int(), sha256: previewSha256.optional(),
}).strict();
export type PreviewTicket = z.infer<typeof previewTicketSchema>;