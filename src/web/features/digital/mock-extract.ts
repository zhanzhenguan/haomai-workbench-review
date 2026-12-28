import {extractFixtures} from "../../generated/mock-extract-fixtures";
import {shareLinks,type ExtractApi,type ExtractJob} from "../../../shared/extract";
const wait=(n:number)=>new Promise(r=>setTimeout(r,n));
export class MockExtract implements ExtractApi {
  jobs:ExtractJob[]=[];folder="下载\\好麦提取";active=0;completedToday=new Set<string>();transcriptions=new Set<string>();
  constructor(readonly emit:(event:any)=>void){this.jobs=extractFixtures.jobs.map((j:any,k:number)=>this.fixture(j,"fixture-"+k));for(const j of this.jobs)if(j.status==="done")this.completedToday.add(j.url);if(new URLSearchParams(location.search).get("mockHold")!=="1")queueMicrotask(()=>this.pump());}
  fixture(raw:any,id:string):ExtractJob {
    const duration=Number(raw.duration)||55,text=raw.talk||"这是录制返回里的示例口播。";
    return {id,url:raw.url||`https://v.douyin.com/fixture${id}/`,platform:raw.plat==="视频号"?"wechat":"douyin",status:({work:"downloading",queue:"queued",asr:"transcribing",done:"done",verify:"verify",fail:"failed"} as any)[raw.st]||"done",progress:raw.pct||0,title:raw.title||"",author:raw.author||"",caption:raw.caption||"",duration,coverUrl:raw.img||"",videoUrl:raw.video||"",transcript:raw.asr==="fail"?undefined:{text,segments:[{start:0,end:duration,text}]},transcriptFailed:raw.asr==="fail",savedPath:`${this.folder}\\10.26\\${raw.author||"作者"}-${(raw.title||"示例视频").slice(0,20)}.mp4`,reason:raw.reason||"",createdAt:Date.now()};
  }
  changed(j:ExtractJob){this.emit({type:"extract_updated",job:structuredClone(j)});}
  async list(){return structuredClone(this.jobs);}
  async start({text}:{text:string}){
    const links=shareLinks(text),valid=links.filter(l=>l.platform);if(valid.length>100)throw Error(`一次最多 100 条，先删掉 ${valid.length-100} 条`);if(!valid.length)throw Error("这不是抖音或视频号的链接");
    const batchId=crypto.randomUUID(),batchCreatedAt=Date.now();
    const accepted:ExtractJob[]=[],ignored:{text:string;reason:string}[]=links.filter(l=>!l.platform).map(l=>({text:l.url,reason:"这不是抖音或视频号的链接"}));
    for(const l of valid){if(this.completedToday.has(l.url)||this.jobs.some(j=>j.url===l.url)){ignored.push({text:l.url,reason:"今天已经提取过了"});continue;}
      const raw=extractFixtures.later[accepted.length%extractFixtures.later.length],j=this.fixture({...raw,st:"queue",url:l.url,plat:l.platform==="douyin"?"抖音":"视频号"},crypto.randomUUID());j.transcript=undefined;j.batchId=batchId;j.batchCreatedAt=batchCreatedAt;accepted.push(j);this.jobs.unshift(j);this.changed(j);}
    for(const j of accepted)j.batchSize=accepted.length;this.pump();return {accepted:structuredClone(accepted),ignored};
  }
  pump(){for(const j of this.jobs.filter(j=>["queued","downloading","transcribing"].includes(j.status))){if(this.active>=2)break;if((j as any)._working)continue;(j as any)._working=true;this.active++;void this.run(j).finally(()=>{delete (j as any)._working;this.active--;this.pump();});}}
  async run(j:ExtractJob){if(this.transcriptions.delete(j.id)){j.status="transcribing";this.changed(j);await wait(220);const text=extractFixtures.later[0].talk||"重新识别的示例口播。";j.transcript={text,segments:[{start:0,end:j.duration,text}]};j.transcriptFailed=false;j.status="done";this.changed(j);return;}
    j.status="downloading";j.progress=10;this.changed(j);await wait(180);j.progress=75;this.changed(j);await wait(180);j.status="transcribing";j.progress=100;this.changed(j);await wait(220);
    const raw=extractFixtures.later[j.platform==="wechat"?1:0],filled=this.fixture({...raw,st:"done",url:j.url},j.id);Object.assign(j,filled,{createdAt:j.createdAt,platform:j.platform,status:"done"});this.completedToday.add(j.url);this.changed(j);}
  get(id:string){const j=this.jobs.find(j=>j.id===id);if(!j)throw Error("这条记录没找到");return j;}
  async retry({id}:{id:string}){const j=this.get(id);j.status="queued";j.reason="";this.changed(j);this.pump();}
  async retranscribe({id}:{id:string}){const j=this.get(id);j.status="queued";this.transcriptions.add(id);this.changed(j);this.pump();}
  async verify({id}:{id:string}){const j=this.get(id);j.reason="等你在 Chrome 里验证";this.changed(j);void wait(180).then(()=>{j.status="queued";j.reason="";this.changed(j);this.pump();});}
  async remove({id}:{id:string}){const j=this.get(id);this.jobs=this.jobs.filter(j=>j.id!==id);this.emit({type:"extract_updated",job:structuredClone(j)});}
  async openFolder(_input?:{id?:string}){}
  async exportDocument({ids}:{ids:string[]}){if(!ids.length||ids.length>100||ids.some(id=>!this.jobs.some(j=>j.id===id&&j.status==="done"&&j.transcript?.text.trim())))throw Error("请勾选 1–100 条已完成的口播文案");return {cancelled:true as const};}
  async saveVideos({ids}:{ids:string[]}){for(let done=1;done<=ids.length;done++){await wait(60);this.emit({type:"extract_save_progress",done,total:ids.length});}return {saved:ids.length,skipped:0,failed:[],path:"D:\\演示\\好麦视频"};}
  async getFolder(){return {path:this.folder};}
  async chooseFolder(){this.folder="D:\\素材\\好麦提取";return {path:this.folder};}
}
