import {z} from './core/zod.js';

export type AdFreshness={lastSuccessAt:number|null;needLogin:boolean;coverage?:AdCoverage};
export type AdCoverage={read:number;expected:number;incomplete:number;through:number|null;staleAt:number|null};
export function combineAdCoverage(rows:AdCoverage[]):AdCoverage{
  const earliest=(a:number|null,b:number|null)=>a===null?b:b===null?a:Math.min(a,b);
  return rows.reduce((a,b)=>({read:a.read+b.read,expected:a.expected+b.expected,incomplete:a.incomplete+b.incomplete,
    through:earliest(a.through,b.through),staleAt:earliest(a.staleAt,b.staleAt)}),
  {read:0,expected:0,incomplete:0,through:null,staleAt:null});
}

const time=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const fen=z.number().int().nonnegative().max(1_000_000_000_000);
const count=z.number().int().nonnegative().max(1_000_000_000);
const text=z.string().max(200);
export const adSource=z.string().max(64).regex(/^haitun:[A-Za-z0-9_-]+$/);
export const adState=z.enum(['ok','need_login','abnormal','paused']);
export const adKind=z.enum(['today','final','backfill','accounts']);
export const adDay=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
  const t=Date.parse(s+'T00:00:00Z');return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===s;
},'日期不对');
export const adReaderName=z.object({name:z.string().trim().min(1).max(100)}).strict();
export const adReaderId=z.object({id:z.string().uuid()}).strict();
export const adHeartbeat=z.object({version:z.string().max(100),state:adState,tokenExpiresAt:time.nullable().optional()}).strict();
export const adVideoRow=z.object({
  exportId:z.string().min(1).max(200),nickname:text,finderUsername:text,productId:text,productName:text,
  publishedAt:time,planNum:count,quotaFen:fen,costFen:fen,amountFen:fen,orders:count,netAmountFen:fen,netOrders:count,
}).strict();
export function exportKey(id:string):string|null{return id.startsWith('export/')&&id.length>=33?id.slice(7,33):null;}
export function canonicalExternalWork(id:string){const trimmed=id.trim();const key=exportKey(trimmed);return key?'export/'+key:trimmed;}
export const adVideoDays=z.object({source:adSource,day:adDay,kind:z.enum(['today','final','backfill']),readAt:time,complete:z.boolean(),rows:z.array(adVideoRow).max(2000)}).strict()
  .refine(v=>{const keys=v.rows.map(r=>exportKey(r.exportId)||r.exportId);return new Set(keys).size===keys.length;},'同批片子编号重复');
export const adAccountRow=z.object({finderUsername:z.string().min(1).max(200),nickname:text,cashFen:fen,online:z.union([z.literal(0),z.literal(1)]),authAt:time.nullable(),expiresAt:time.nullable(),department:text}).strict();
export const adAccounts=z.object({source:adSource,readAt:time,rows:z.array(adAccountRow).max(500)}).strict()
  .refine(v=>new Set(v.rows.map(r=>r.finderUsername)).size===v.rows.length,'同批投放号重复');
export const adStatus=z.object({source:adSource,state:adState,kind:adKind.optional(),day:adDay.optional(),code:z.union([z.string().max(100),z.number().int()]).optional(),message:z.string().max(300).optional(),rows:count.optional(),startedAt:time,finishedAt:time}).strict()
  .refine(v=>v.finishedAt>=v.startedAt,'结束时间早于开始时间');
export const adOverviewQuery=z.object({period:z.enum(['day','week','month']).default('day'),groupId:z.string().min(1).max(100).optional()}).strict();
export const adFilmQuery=z.object({key:z.string().length(26)}).strict();
export const adSettings=z.object({breakEvenRoi:z.number().min(.5).max(10).refine(n=>Math.abs(n*100-Math.round(n*100))<1e-8,'回本线最多两位小数')}).strict();
export type AdPeriod=z.infer<typeof adOverviewQuery>['period'];
export type AdMetrics={cost:number;amount:number;orders:number;roi:number|null};
export type AdToday=AdMetrics&{readAt:number};
export type AdHour=AdMetrics&{hour:number;read:boolean;includesEarlier:boolean;readAt:number|null;cumulative:AdMetrics};
export type AdFilm={exportKey:string;externalId:string;matched:boolean;filmId?:string;accountId?:string;videoId?:string|null;ownerId?:string;person?:string;groupId?:string|null;groupName?:string|null;account:string;product:string;title?:string;description?:string;coverUrl?:string|null;publishedAt:number;planNum:number;quota:number;ad:AdMetrics;adToday:AdToday|null;coverage?:AdCoverage;todayCoverage?:AdCoverage;yesterdayPlays?:number|null;yesterdayPlaysEstimated?:boolean;plays?:number;likes?:number;shares?:number;duration?:number|null};

/** Decimal text from Haitun: never multiply a floating point yuan value. */
export function yuanToFen(value:string):number{
  if(!/^\d+(?:\.\d{1,2})?$/.test(value))throw new Error('金额须为最多两位小数的元');
  const [whole,fraction='']=value.split('.'),n=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  if(n>1_000_000_000_000n)throw new Error('金额超出范围');
  return Number(n);
}
