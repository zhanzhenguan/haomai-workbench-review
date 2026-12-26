export type BenchmarkPlatform='douyin'|'wechat'|'file';
export type BenchmarkStats=Partial<Record<'likes'|'shares'|'favorites'|'comments',number|string|null>>;
export interface BenchmarkSource {
  platform:BenchmarkPlatform;dedupKey?:string;shareUrl:string;shortUri?:string;
  title:string;author:string;duration:number;text:string;coverId?:string;coverUrl?:string;
  stats:BenchmarkStats;category:string;categorySource:'ai'|'person';originalProduct?:string;why?:string;
}
export interface BenchmarkPrepare {duplicate:boolean;item?:Record<string,any>;source?:BenchmarkSource;suggestedCategory?:string}
export interface BenchmarkBridge {
  preview?(input:{id:string}):Promise<{state:'ready'|'missing'|'disabled';url?:string;message?:string}>;
  prepare(input:{link?:string;files?:File[];extractId?:string}):Promise<BenchmarkPrepare>;
  save(input:BenchmarkSource):Promise<{item:Record<string,any>;duplicate:boolean;previewMessage?:string}>;
  download(input:{id:string}):Promise<{jobId:string}>;
  local():Promise<Record<string,{jobId:string;status:string;progress?:number;videoUrl?:string}>>;
  background():Promise<{done:boolean}>;
  open(input:{id:string}):Promise<void>;
}
