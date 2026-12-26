import {z} from '../core/zod.js';
export const makeRetention = z.object({publishedDays:z.number().int().min(1).max(3650).default(7),unpublishedDays:z.number().int().min(1).max(3650).default(14),warningDays:z.number().int().min(0).max(365).default(3)}).strict();
export type MakeRetention = z.infer<typeof makeRetention>;
export const makePolicy = z.object({retention:makeRetention,records:z.array(z.object({videoId:z.string().uuid(),publishedAt:z.number().int().nonnegative().nullable(),protected:z.boolean(),discarded:z.boolean().optional(),inPublishList:z.boolean()}).strict())}).strict();
export type MakePolicy = z.infer<typeof makePolicy>;
