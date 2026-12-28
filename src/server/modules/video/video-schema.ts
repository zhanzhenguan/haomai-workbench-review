import {z} from 'zod';
import {VIDEO_PREVIEW_LIMIT,videoPreviewKey} from './video-preview-storage.js';

/* ---------- 起量标准 ---------- */
export const riseSettingsBody=z.object({plays:z.number().int().min(50).max(100000),times:z.number().min(1.5).max(20)}).strict();
export type RiseSettings=z.infer<typeof riseSettingsBody>;

/* ---------- 数据页 ---------- */
export const videoDataQuery=z.object({scope:z.enum(['me','team','group','all']).optional(),groupId:z.string().min(1).max(100).optional(),userId:z.string().uuid().optional(),talent:z.string().uuid().optional(),period:z.enum(['day','week','month']).default('day')}).strict();

/* ---------- 预览 ---------- */
export const previewAccountId=z.string().uuid();
export const previewExternalId=z.string().min(1).max(200);
export const previewVideoId=z.string().uuid();
export const previewWork=z.object({accountId:previewAccountId,externalId:previewExternalId}).strict();
export const previewSubject=z.union([z.object({videoId:previewVideoId}).strict(),previewWork]);
export type PreviewWork=z.infer<typeof previewWork>;
export type PreviewSubject=z.infer<typeof previewSubject>;
export const previewDisabled={state:'disabled'} as const;
export const previewBytes=z.number().int().positive().max(VIDEO_PREVIEW_LIMIT);
export const previewTargetsBody=z.object({accountId:previewAccountId}).strict();
export const previewWantedBody=z.object({capabilities:z.object({mediaBackfill:z.literal(1)}).strict().optional(),reads:z.array(z.object({accountId:previewAccountId,capturedAt:z.number().int(),externalIds:z.array(previewExternalId).max(100)}).strict()).max(100)}).strict();
export const previewStatusBody=z.object({subject:previewSubject,kind:z.enum(['preview','share']),state:z.enum(['queued','source_missing','failed']),capturedAt:z.number().int().optional()}).strict();
export const previewPrepareBody=z.object({subject:previewSubject,bytes:previewBytes}).strict();
export const previewFinishBody=z.object({ticket:z.string().min(1).max(2048)}).strict();
export const previewTicket=z.object({actor:z.string(),subject:previewSubject,key:z.string().regex(videoPreviewKey),bytes:previewBytes,expires:z.number().int()});

/* ---------- 读回任务回传分享链接 ---------- */
export const shareUrl=z.string().regex(/^https:\/\/weixin\.qq\.com\/sph\/[A-Za-z0-9_-]{1,64}$/).refine(url=>url===url.trim());
export const videoShareBody=z.object({accountId:z.string().uuid(),externalId:z.string().min(1).max(200),
  capturedAt:z.number().int().positive(),shareUrl}).strict();

/* ---------- 读数封面 ---------- */
export const statsCoverQuery=z.object({accountId:z.string().uuid(),externalId:z.string().min(1).max(200)}).strict();
/** 封面版本号；读封面时与管理页时段一起扩展查询。 */
export const statsCoverVersion={v:z.string().regex(/^[a-f0-9-]{36}\.jpg$/).optional()};
export const statsCoverReadQuery=statsCoverQuery.extend(statsCoverVersion);