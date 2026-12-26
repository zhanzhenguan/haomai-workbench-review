export type ExtractStatus="queued"|"downloading"|"transcribing"|"done"|"verify"|"failed";
export type ExtractVideoSource = '默认源'|'H.264'|'H.265';
export type ExtractVideoCodec = 'h264'|'hevc';
export interface ExtractSaveProgress {type:'extract_save_progress';done:number;total:number}
export type ExtractSaveResult={saved:number;skipped:number;failed:{id:string;title:string;reason:string}[];path:string}|{cancelled:true};
export interface ExtractJob {
  id:string;url:string;platform:"douyin"|"wechat";status:ExtractStatus;progress?:number;
  asrPack?:{percent:number};
  asrProgress?:{stage:'queued'|'preparing'|'finishing'|'punctuationPack'}|{stage:'recognizing';percent:number};
  title:string;author:string;caption:string;duration:number;coverUrl:string;videoUrl:string;
  videoSource?:ExtractVideoSource;videoCodec?:ExtractVideoCodec;videoWidth?:number;videoHeight?:number;
  videoBitrate?:number; // 原视频流的 bit/s
  codecNote?:string;
  transcript?:{text:string;segments:{start:number;end:number;text:string}[]};
  transcriptFailed?:boolean;savedPath:string;reason?:string;createdAt:number;completedAt?:number;
  batchId?:string;batchCreatedAt?:number;batchSize?:number;dedupKey?:string;statistics?:import('./workspace/benchmark.js').BenchmarkStats;
}
export interface ExtractApi {
  start(input:{text:string}):Promise<{accepted:ExtractJob[];ignored:{text:string;reason:string}[]}>;
  list():Promise<ExtractJob[]>;retry(input:{id:string}):Promise<void>;retranscribe(input:{id:string}):Promise<void>;
  verify(input:{id:string}):Promise<void>;remove(input:{id:string}):Promise<void>;
  openFolder(input?:{id?:string}):Promise<void>;getFolder():Promise<{path:string}>;chooseFolder():Promise<{path:string}>;
  exportDocument(input:{ids:string[]}):Promise<{count:number;path:string}|{cancelled:true}>;
  saveVideos(input:{ids:string[]}):Promise<ExtractSaveResult>;
}
export function shareLinks(text:string) {
  const found=new Map<string,{url:string;platform:"douyin"|"wechat"|null}>();
  for(const item of text.match(/https?:\/\/[^\s<>"'，。；！）》]+/g)||[]) {
    let u:URL;try{u=new URL(item.replace(/[.,;!?）)]+$/,""));}catch{continue;}
    const h=u.hostname.toLowerCase();let platform:"douyin"|"wechat"|null=null;
    if(u.protocol==="https:"&&!u.username&&!u.password&&!u.port){
      if(["v.douyin.com","www.douyin.com","douyin.com","iesdouyin.com","www.iesdouyin.com"].includes(h))platform="douyin";
      if(h==="weixin.qq.com"&&/^\/sph\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)||["channels.weixin.qq.com","finder.video.qq.com"].includes(h))platform="wechat";
    }
    u.hash="";
    if(platform==="douyin"){const queryId=u.searchParams.get('modal_id')||u.searchParams.get('item_id'),id=u.pathname.match(/\/(?:share\/)?video\/(\d+)/)?.[1]||queryId?.match(/^\d+$/)?.[0];u.search="";if(id)u=new URL("https://www.douyin.com/video/"+id);}
    if(h==="weixin.qq.com")u.search="";
    const url=u.toString();if(!found.has(url))found.set(url,{url,platform});
  }
  return [...found.values()];
}
