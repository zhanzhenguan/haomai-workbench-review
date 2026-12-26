import {workRawFlags,rawWorkObservations} from "../editing/make-observations.js";
import { z } from "../core/zod.js";
import {healthSchema} from "../core/device-diagnostics.js";
import {fixedIntroEvidence} from "../intro.js";
import { makeInfo } from "../editing/make.js";
import { productLink as link, aiLabel } from "../publish/publication.js";
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const time = z.number().int().nonnegative();
// 1.2.21: when the 剪辑 finished cutting (an ISO time from 好麦宿主, e.g. "2026-11-04T02:00:00.000Z").
// A missing or malformed value is dropped instead of refusing the event, so neither an old host (no field)
// nor a host with an odd value gets its whole batch rejected.
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
export function isoMillis(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const m = ISO_TIME.exec(value);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2020 || y > 2100 || mo < 1 || mo > 12 || d < 1 || new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}
const completedAt = z.unknown().transform((value) => (isoMillis(value) === null ? undefined : (value as string)));
const base = z.object({
  client_event_id: id,
  occurred_at: time,
  video_id: id.optional(),
  user_id: id.optional(),
});
export const ingestEvent = z.discriminatedUnion("type", [
  base
    .extend({
      type: z.literal("submitted"),
      video_id: id,
      data: z
        .object({
          line: z.enum(["autoedit", "talk"]),
          accountId: id.nullable().optional(),
          product: z.string().trim().min(1).max(200),
          copy: z.string().max(100000).default(""),
          duration: z.number().positive().max(86400).optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("ready"),
      video_id: id,
      data: z.object({ coverId: id.optional(), draft: z.boolean().optional(), completedAt: completedAt.optional(), fixedIntro: fixedIntroEvidence.optional(), line: z.enum(["remix", "dedup"]).optional(), parentVideoIds: z.array(id).max(6).optional(), makeInfo: makeInfo.optional() }).strict().default({}),
    })
    .strict(),
  base
    .extend({type: z.literal("discarded"), video_id: id, data: z.object({reason:z.literal('editing_withdrawn').optional()}).strict().default({})})
    .strict(),
  base
    .extend({type: z.literal("restored"), video_id: id, data: z.object({}).strict().default({})})
    .strict(),
  base
    .extend({
      type: z.enum([
        "imported",
        "exported",
        "queued",
        "publishing",
        "scan_required",
      ]),
      video_id: id,
      data: z.object({}).strict().default({}),
    })
    .strict(),
  base
    .extend({
      type: z.literal("problem"),
      video_id: id,
      data: z.object({ reason: z.string().trim().min(1).max(500), kind: z.enum(['returned', 'failed']).optional() }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("publication_result"),
      video_id: id,
      data: z
        .object({
          publicationId: id,
          externalId: z.string().min(1).max(200).optional(),
          notStarted: z.boolean().optional(),
          accountId: id,
          result: z.enum(["published", "failed", "uncertain"]),
          publishedAt: time.optional(),
          scheduledAt: time.nullable().optional(),
          productLink: link.nullable().optional(),
          productName: z.string().max(200).optional(),
          isOriginal: z.boolean(),
          description: z.string().max(2000).default(""),
          shortTitle: z.string().max(100).optional(),
          aiLabel: aiLabel.optional(),
          message: z.string().max(200).optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("heartbeat"),
      video_id: z.never().optional(),
      user_id: z.never().optional(),
      data: z
        .object({
          clientVersion: z
            .string()
            .regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/)
            .max(50),
          deviceName: z.string().max(100).optional(),
          isEditor: z.boolean().default(false),
          logPull: z.literal(1).optional(),
          health: healthSchema.optional(),
        })
        .strict(),
    })
    .strict(),
]);
export const eventBatch = z
  .object({ events: z.array(ingestEvent).min(1).max(200) })
  .strict();
export type IngestEvent = z.infer<typeof ingestEvent>;
export const statsBatch = z
  .object({
    accountId: id,
    capturedAt: time,
    observations: rawWorkObservations.optional(),
    allowCapture: z.literal(false).optional(),
    items: z
      .array(
        z
          .object({
            externalId: z.string().min(1).max(200),
            rawFlags: workRawFlags.optional(),
            publicationId: id.optional(),
            description: z.string().max(2000),
            duration: z.number().positive().max(86400),
            publishedAt: time,
            plays: z.number().int().nonnegative().max(1e12),
            yesterdayPlays: z.number().int().nonnegative().max(1e12).optional(),
            follows: z.number().int().nonnegative().max(1e12).optional(),
            sharesChat: z.number().int().nonnegative().max(1e12).optional(),
            sharesSns: z.number().int().nonnegative().max(1e12).optional(),
            likes: z.number().int().nonnegative().max(1e12),
            shares: z.number().int().nonnegative().max(1e12),
            comments: z.number().int().nonnegative().max(1e12),
            favorites: z.number().int().nonnegative().max(1e12).optional(),
            fullPlayRate: z.number().min(0).max(1).optional(),
            avgPlayTimeSec: z.number().nonnegative().max(86400).optional(),
            fastFlipRate: z.number().min(0).max(1).optional(),
            isOriginal: z.boolean().optional(),
            product: z.object({id:z.string().min(1).max(200),title:z.string().max(200)}).strict().nullable().optional(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();
export const accountReadBatch=z.object({items:z.array(z.object({
  accountId:id,capturedAt:time,result:z.enum(['ok','scan_required','not_logged_here','failed']),
  works:z.number().int().min(0).max(10000).default(0),fans:z.number().int().nonnegative().max(1e12).nullable().optional(),
  source:z.enum(['morning','publish','manual']),
  finderId:z.string().min(1).max(200).refine(v=>v.trim()===v).optional(),
  batchCount:z.number().int().min(1).max(4).optional(),
  uploadFailed:z.literal(true).optional(),
}).strict().refine(v=>(!v.finderId||v.result==='ok')&&(!v.uploadFailed||v.batchCount!==undefined)&&
  (v.batchCount===undefined||v.result==='ok'&&v.works>0&&v.works<=100&&v.batchCount===Math.ceil(v.works/30)),
  {message:'读数批次信息无效'})).min(1).max(200)}).strict();
export const readStatsBatch=statsBatch.extend({readBatch:z.number().int().min(0).max(3)});
export type AccountReading=z.infer<typeof accountReadBatch>['items'][number];
export type AccountStats=z.infer<typeof statsBatch>;
