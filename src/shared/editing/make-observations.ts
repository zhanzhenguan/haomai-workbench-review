import {z} from '../core/zod.js';
const boundedJson=(value:unknown)=>{try{return new TextEncoder().encode(JSON.stringify(value)).byteLength<=16384;}catch{return false;}};
export const workRawFlags=z.object({flag:z.unknown().optional(),visibleType:z.unknown().optional(),permissionFlag:z.unknown().optional(),originalInfo:z.object({auditOriginalFlag:z.unknown().optional()}).strict().optional(),status:z.unknown().optional()}).strict().refine(boundedJson,'作品原始字段过大');
export const rawWorkObservations=z.array(z.object({externalId:z.string().min(1).max(200),rawFlags:workRawFlags}).strict()).max(20);
export const notificationBatch=z.object({accountId:z.string().uuid(),capturedAt:z.number().int().nonnegative(),raw:z.string().min(1).max(512*1024).refine(value=>{try{const data=JSON.parse(value);return data!==null&&typeof data==='object'&&new TextEncoder().encode(value).byteLength<=512*1024;}catch{return false;}},'通知原文不完整')}).strict();
