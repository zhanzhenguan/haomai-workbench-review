import {z} from '../core/zod.js';
import {aiLabel,productLink} from './publication.js';

const date=z.string().regex(/^(?:\d{4}-\d{2}-\d{2})?$/u);
const time=z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/u);
const link=z.object({
  url:productLink,
  name:z.string().max(200).optional(),
  product:z.string().max(200).optional(),
  productName:z.string().max(200).optional(),
}).strict();

export const publishDraftPatch=z.object({
  timing:z.object({
    mode:z.enum(['batch','now','sched']).optional(),
    manual:z.object({date,time}).strict().optional(),
    pastedDate:date.optional(),
    pastedTime:time.optional(),
  }).strict().nullish(),
  original:z.object({accountId:z.string().uuid().nullable(),value:z.boolean()}).strict().nullish(),
  trafficOriginal:z.boolean().nullish(),
  aiLabel:aiLabel.nullish(),
  description:z.string().max(2000).nullish(),
  shortTitle:z.string().max(100).nullish(),
  cart:z.union([link,z.literal('不挂车')]).nullish(),
  newLink:link.nullish(),
  comments:z.record(z.string().max(36),z.boolean()).refine(value=>Object.keys(value).length<=200).nullish(),
  // A null ID means the user explicitly chose 不加开头. Null at field level
  // removes the override and lets the row use the video's own selection.
  intro:z.object({id:z.string().uuid().nullable()}).strict().nullish(),
}).strict();

export type PublishDraftPatch=z.infer<typeof publishDraftPatch>;
export type PublishDraft={
  [K in keyof PublishDraftPatch]?: NonNullable<PublishDraftPatch[K]>;
};
