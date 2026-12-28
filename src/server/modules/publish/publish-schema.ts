import {z} from 'zod';
import {aiLabels} from '../../../shared/workspace/product-link.js';

const id = z.string().min(1).max(128);
const uuid = z.string().uuid();

/* 手机发布单 */
export const publishEntryRow = z
  .object({
    id,
    account: z.string().max(128),
    description: z.string().max(2000),
    link: z.string().max(2048),
    scheduled: z.boolean(),
    time: z.string().max(32),
    original: z.boolean(),
    label: z.enum(aiLabels),
  })
  .strict();
export const publishSheetRef = z
  .object({
    group: id,
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
  })
  .strict();
export const publishSheetSave = publishSheetRef.extend({ rows: z.array(publishEntryRow).max(50) });
export type SheetEntry = z.infer<typeof publishEntryRow>;
export type SheetInput = z.infer<typeof publishSheetSave>;
export type SheetRef = z.infer<typeof publishSheetRef>;

export const mobilePublishQuery = z
  .object({
    group: z.string().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(50),
  })
  .strict();

/* 发布重复安排 */
export const repeatMetadata = z.object({
  accountId: uuid.nullable().optional(),
  product: z.string().max(200).optional(),
  publishDescription: z.string().max(2000).optional(),
  traffic: z.boolean().optional(),
}).strict();
export const repeatCreation = z.object({
  rows: z.array(z.object({ id: uuid, videoId: uuid, pasteFrom: uuid.optional(), metadata: repeatMetadata.omit({ accountId: true }).optional() }).strict()).min(1).max(2000),
}).strict();

/* 排片日历 */
export const calendarMonthQuery = z.object({
  month: z.string().regex(/^(?!0000-01|9999-12)\d{4}-(0[1-9]|1[0-2])$/),
  group: z.string().min(1).max(100).optional(),
});
export const calendarDayQuery = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  group: calendarMonthQuery.shape.group,
});