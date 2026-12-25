import {z} from './zod.js';
const money=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const identity={accountId:z.string().uuid(),finderId:z.string().regex(/^sph[A-Za-z0-9_-]+$/).max(200).nullable()};
export const accountSalesBatch=z.object({items:z.array(z.object({...identity,
 day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),final:z.boolean(),capturedAt:money,
 amountFen:money,orders:money,buyers:money,refundFen:money,
}).strict()).min(1).max(50)}).strict();
export const accountAvatarInput=z.object({...identity,capturedAt:money,
 contentType:z.enum(['image/jpeg','image/png','image/webp']),dataBase64:z.string().max(350000),
}).strict();
