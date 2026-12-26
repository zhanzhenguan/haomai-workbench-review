import {z} from '../core/zod.js';
const sentence=z.object({text:z.string().min(1).max(20000),start:z.number().nonnegative(),end:z.number().positive()}).strict();
const token=z.object({text:z.string().min(1).max(200),start:z.number().nonnegative()}).strict();
export const remixAsr=z.object({durationSeconds:z.number().positive().max(3600),sentences:z.array(sentence).min(1).max(2000),tokens:z.array(token).min(1).max(30000)}).strict();
export const remixRequest=z.object({requestId:z.string().uuid(),variation:z.number().int().min(1).max(100000),a:remixAsr,b:remixAsr}).strict();
export type RemixPlanRequest=z.infer<typeof remixRequest>;
export interface RemixPlanReply {schemaVersion:1; segmentation:unknown; plan:unknown; modelName:string}
