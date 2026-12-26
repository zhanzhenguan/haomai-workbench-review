import {z} from '../core/zod.js';
const uuid=z.string().uuid();
export const producerResolution=z.enum(['480P','720P']);
export type ProducerResolution=z.infer<typeof producerResolution>;
export const producerSettings=z.object({concurrency:z.number().int().min(1).max(10).default(2),confirmLines:z.boolean().default(true)}).strict();
export const producerInput=z.object({
 requestId:uuid,kind:z.enum(['clone','write']).default('clone'),mode:z.enum(['remake','rewrite']).optional(),
 resolution:producerResolution.default('720P'),
 source:z.object({type:z.enum(['benchmark','video','job','none']),id:uuid.optional()}).strict(),
 product:z.string().trim().max(200).default(''),traffic:z.boolean().default(false),accountId:uuid.nullable().default(null),
 productId:uuid.nullable().optional(),talentId:uuid.nullable().optional(),outfitId:uuid.nullable().optional(),
 sourceRange:z.object({startSec:z.number().finite().nonnegative(),endSec:z.number().finite().positive()}).strict().refine(v=>v.endSec>v.startSec,'结束时间要晚于开始时间').nullable().optional(),
 talent:z.string().max(200).default(''),contentType:z.enum(['oral','drama','interview','hook_oral','soft_drama','traffic']).default('oral'),
 count:z.number().int().min(1).refine(v=>v===1,'一次做一条').default(1),instruction:z.string().max(2000).default(''),
 durationSeconds:z.number().int().min(1).max(90).default(45),topic:z.string().max(1000).default(''),
 copy:z.string().max(12000).default(''),facts:z.array(z.string().max(1000)).max(101).default([]),
 lines:z.array(z.object({sourceLine:z.number().int().positive(),original:z.string().max(2000),text:z.string().trim().min(1).max(2000)}).strict()).max(300).default([]),
}).strict().superRefine((v,c)=>{
 if(v.kind==='clone'&&v.source.type==='none')c.addIssue({code:'custom',message:'复刻需要原片',path:['source']});
 if(v.kind==='write'&&v.mode)c.addIssue({code:'custom',message:'AI 写片没有复刻模式',path:['mode']});
 if(v.source.type!=='none'&&!v.source.id)c.addIssue({code:'custom',message:'需要来源编号',path:['source']});
 if(v.source.type==='none'&&v.source.id)c.addIssue({code:'custom',message:'无来源不能带编号',path:['source']});
 if(!v.traffic&&!v.product&&!v.productId)c.addIssue({code:'custom',message:'带货片需要产品',path:['product']});
 if(v.outfitId&&!v.talentId)c.addIssue({code:'custom',message:'先选达人再选衣服',path:['talentId']});
 if(v.mode==='rewrite'&&!v.lines.length)c.addIssue({code:'custom',message:'仿写请先在写文案里确认逐句台词',path:['lines']});
 if(v.mode!=='rewrite'&&v.lines.length)c.addIssue({code:'custom',message:'确认稿只用于仿写模式',path:['lines']});
 if(v.lines.some(l=>/[药治]/u.test(l.text)))c.addIssue({code:'custom',message:'台词不能含药、治',path:['lines']});
 if(new Set(v.lines.map(l=>l.sourceLine)).size!==v.lines.length)c.addIssue({code:'custom',message:'原片句号不能重复',path:['lines']});
 if(v.lines.some((l,i)=>i>0&&l.sourceLine<=v.lines[i-1].sourceLine))c.addIssue({code:'custom',message:'原片句号必须递增',path:['lines']});
});
const thumbnailFrames=(limit:number)=>z.array(z.object({index:z.number().int().min(1).max(200),key:z.string().min(1).max(220)}).strict()).max(limit)
 .refine(items=>new Set(items.map(x=>x.index)).size===items.length&&new Set(items.map(x=>x.key)).size===items.length,'小图不能重复');
export const stageThumbnails=z.object({original:thumbnailFrames(8).default([]),rendered:thumbnailFrames(200).default([]),coverKey:z.string().min(1).max(220).nullable().default(null)}).strict();
export const producerProgress=z.object({
 stage:z.enum(['拆原片','写台词','等确认','出画面','合成','做好','没做成']),
 shotCount:z.number().int().min(0).max(200),currentShot:z.number().int().min(0).max(200),
 shots:z.array(z.object({index:z.number().int().min(1),start:z.number().nonnegative(),end:z.number().positive(),
 originalFrameUrl:z.string().max(1000).nullable().default(null),frameUrl:z.string().max(1000).nullable().default(null),
 previewUrl:z.string().max(1000).nullable().default(null),kit:z.string().max(500).default(''),prompt:z.string().max(20000).default('')}).strict().refine(s=>s.end>s.start)).max(200),
 lines:z.array(z.object({index:z.number().int().min(1),sourceLine:z.number().int().positive().optional(),original:z.string().max(2000),text:z.string().max(2000)}).strict()).max(300),
 coverUrl:z.string().max(1000).nullable().default(null),
 thumbnails:stageThumbnails.optional(),
}).strict().refine(v=>v.currentShot<=v.shotCount&&v.shots.length<=v.shotCount,'镜头进度不对');
export const wordSubtitles=z.object({format:z.literal('haomai.word-subtitles@1'),timebase:z.literal('seconds'),
 text:z.string().max(20000),lines:z.array(z.object({text:z.string().min(1),start:z.number().nonnegative(),end:z.number().positive(),
 words:z.array(z.object({text:z.string().min(1),start:z.number().nonnegative(),end:z.number().positive()}).strict()).min(1)}).strict()).min(1),
}).strict().superRefine((v,c)=>{
 let last=0;
 for(const line of v.lines){if(line.start<last||line.end<=line.start)c.addIssue({code:'custom',message:'字幕行时间无序'});last=line.end;
  let wordEnd=line.start;for(const w of line.words){if(w.start<wordEnd||w.end<=w.start||w.end>line.end)c.addIssue({code:'custom',message:'逐字时间不对'});wordEnd=w.end;}
  if(line.words.map(w=>w.text).join('')!==line.text)c.addIssue({code:'custom',message:'逐字文本与台词不一致'});
 }
 if(v.lines.map(l=>l.text).join('')!==v.text)c.addIssue({code:'custom',message:'字幕全文与台词不一致'});
});
