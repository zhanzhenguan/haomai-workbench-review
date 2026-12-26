import {PollTimeoutNotice} from '../../utils/poll-timeout';
import {BenchmarkCheckCache} from '../../utils/benchmark-check-cache';
import {ExtractUiController} from "../../generated/ExtractUiController";
import {bridge} from "../../utils/bridge";
import {api,copyText} from "../../utils/api";
import {shareLinks,type ExtractJob} from "../../../shared/extract";
import {memberNav,type MemberRoute} from "../../utils/navigation";
import {startClock,stopClock,clockValues,uiAction} from "../../utils/page-runtime";
import {finiteProgress,queueAhead,PollSignal} from '../../utils/page-motion-state';
import {BenchmarkUI} from '../data/BenchmarkUI';
function completedNote(job?:ExtractJob){
  if(job?.status!=='done')return;
  return job.transcriptFailed?job.reason:job.codecNote;
}
const packText=(job:ExtractJob)=>job.status==='transcribing'&&job.asrPack&&finiteProgress(job.asrPack.percent)!==undefined?`第一次识别要先下识别包（约 240MB，只下一次）· ${finiteProgress(job.asrPack.percent)}%`:undefined;
function recognitionText(job:ExtractJob){
  const pack=packText(job);if(pack)return pack;
  const progress=job.asrProgress;
  switch(progress?.stage){
    case 'queued':return '视频下好了，排队识别';
    case 'preparing':return '正在提取声音，准备识别…';
    case 'recognizing':{
      const percent=finiteProgress(progress.percent);
      return percent===undefined?'正在识别口播…':`正在识别口播 · ${percent}%`;
    }
    case 'punctuationPack':return '口播识别好了，正在下载标点包…';
    case 'finishing':return '口播识别好了，正在整理文案…';
    default:return '视频下好了，正在识别口播…';
  }
}
const time=(n:number)=>Math.floor(n/60)+":"+String(Math.floor(n%60)).padStart(2,"0");
// Built once: this page re-renders every second and formatted each record with a brand-new formatter.
const extractDay=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai"});
const extractLabel=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
export class ExtractController extends ExtractUiController {
  declare state:any;declare props:any;working=false;mockAllowed=false;digitalEnabled=false;unlisten?:()=>void;poll:any;stopped=false;
  records:ExtractJob[]=[];private acceptedMotionId?:string;private loadRequest=0;
  bench:BenchmarkUI;libraryByKey=new Map<string,any>();
  saving=false;saveProgress?:{done:number;total:number};
  loaded=false;motionPoll=new PollSignal();copied=new Map<string,number>();copyTimer?:ReturnType<typeof setTimeout>;
  constructor(readonly user:any,theme:string,readonly onLogout:()=>void,readonly navigate:(r:MemberRoute)=>void){super();this.props={theme};this.state={...this.state,jobs:[],folder:"",sheet:null,extInput:"",p:0,batchId:"",selectedIds:[]};this.bench=new BenchmarkUI('Extract',user);this.bench.changed=()=>this.onChange();this.bench.say=m=>this.say(m);this.bench.imitate=async id=>{sessionStorage.setItem('haomai.openBenchmark',id);this.navigate('hot');};this.bench.withoutLink=()=>this.navigate('hot');this.bench.onLibraryChange=async()=>{this.checks.invalidate();await this.load();};}
  benchmarkValues(){return this.bench?.values()||{};}
  act(work:()=>Promise<unknown>){return uiAction(this,work);}
  host(){return bridge(this.mockAllowed);}
  api(){const h=this.host();if(!h?.extract)throw Error("请在好麦里打开");return h.extract;}
  async start(){this.stopped=false;startClock(this);await this.bench.start();await this.act(async()=>{const d=await api("/workspace");this.mockAllowed=!!d.config.enableMock;this.digitalEnabled=!!d.config.enableDigitalHuman;const h=this.host();if(!h?.extract){this.onChange();return;}
    if(this.stopped)return;this.polling=true;this.unlisten=h.onEvent?.(e=>{if(e.type==="extract_updated")void this.load().catch(e=>{if(!this.timeoutNotice.failure(e,m=>this.say(m)))this.say(e.message);}).finally(()=>this.schedulePoll());if(e.type==="extract_save_progress"&&this.saving&&Number.isInteger(e.done)&&Number.isInteger(e.total)&&e.done>=0&&e.total>0&&e.done<=e.total){this.saveProgress={done:e.done,total:e.total};this.onChange();}});await this.load();if(this.stopped){this.unlisten?.();return;}this.schedulePoll();
  });}
  stop(){this.stopped=true;this.polling=false;this.loadRequest++;this.bench.stop();stopClock(this);clearInterval(this.poll);clearTimeout(this.copyTimer);this.unlisten?.();}
  private polling=false;
  private checks=new BenchmarkCheckCache();
  private timeoutNotice=new PollTimeoutNotice();
  private schedulePoll(){
    clearTimeout(this.poll);if(this.stopped||!this.polling)return;
    const busy=this.saving||this.records.some(j=>['queued','downloading','transcribing'].includes(j.status));
    this.poll=setTimeout(()=>{
      if(document.hidden){this.schedulePoll();return;}
      void this.load().catch(e=>{this.timeoutNotice.failure(e,m=>this.say(m));this.schedulePoll();});
    },busy?3000:15000);
  }
  async load(){
    const request=++this.loadRequest;
    const [jobs,folder]=await Promise.all([this.api().list(),this.api().getFolder()]).then(r=>{this.motionPoll.success();return r;},e=>{this.motionPoll.failure();this.onChange();throw e;});
    if(this.stopped||request!==this.loadRequest)return;
    this.records=jobs;this.loaded=true;
    this.setState({jobs:jobs.map(j=>({...j,st:j.status==='verify'&&j.reason==='等你在 Chrome 里验证'?'verifying':({queued:'queue',downloading:'work',transcribing:'asr',done:'done',verify:'verify',failed:'fail'} as any)[j.status],pct:finiteProgress(j.progress),img:j.coverUrl,video:j.videoUrl,plat:j.platform==='douyin'?'抖音':'视频号',talk:j.transcript?.text||'',asr:j.transcriptFailed?'fail':'',dur:time(j.duration)})),folder:folder.path,selectedIds:this.state.selectedIds.filter((id:string)=>jobs.some(j=>j.id===id&&this.selectable(j)))});
    // A slow server check must not delay the next native progress snapshot.
    this.schedulePoll();
    let found:any[];
    try{found=await this.checks.check(jobs.flatMap(j=>[j.dedupKey||'',j.url]));}
    catch(e){if(this.stopped||request!==this.loadRequest)return;throw e;}
    if(this.stopped||request!==this.loadRequest)return;
    this.timeoutNotice.success();
    this.libraryByKey=new Map(found.flatMap((b:any)=>[[b.dedupKey,b],[b.shareUrl,b]]));this.onChange();
  }
  batchKey(j:ExtractJob){return j.batchId||"legacy";}
  renderJobs(){return this.state.jobs.filter((j:ExtractJob)=>!this.state.batchId||this.batchKey(j)===this.state.batchId);}
  selectable(j:ExtractJob){return j.status==="done"||j.status==="transcribing"&&!!j.completedAt;}
  candidates(){return this.renderJobs().filter((j:ExtractJob)=>this.selectable(j));}
  selectedTalks(){return this.renderJobs().filter((j:ExtractJob)=>this.state.selectedIds.includes(j.id)&&j.status==="done"&&!!j.transcript?.text.trim());}
  saveIds(){const selected:string[]=this.state.selectedIds;return this.candidates().filter((j:ExtractJob)=>!selected.length||selected.includes(j.id)).map((j:ExtractJob)=>j.id);}
  pickBatch(id:string){this.setState({batchId:id,selectedIds:[],hover:null,sheet:null});}
  toggleSelected(id:string){const selected:string[]=this.state.selectedIds;if(selected.includes(id)){this.setState({selectedIds:selected.filter(i=>i!==id)});return;}if(!this.candidates().some((j:ExtractJob)=>j.id===id))return;if(selected.length>=100){this.say("一次最多勾 100 条，可以分批来");return;}this.setState({selectedIds:[...selected,id]});}
  toggleAll(){const candidates=this.candidates(),selected:string[]=this.state.selectedIds;if(candidates.length&&candidates.slice(0,100).every((j:ExtractJob)=>selected.includes(j.id))){this.setState({selectedIds:[]});return;}this.setState({selectedIds:candidates.slice(0,100).map((j:ExtractJob)=>j.id)});if(candidates.length>100)this.say("一次最多勾 100 条，可以分批来");}
  async saveVideos(){
    if(this.saving||this.working)return;
    const ids=this.saveIds();if(!ids.length)return;
    if(ids.length>100){this.say('一次最多 100 条，先在“哪一批”里选一批，或者勾几条');return;}
    if(typeof this.api().saveVideos!=="function"){this.say('先重开一次好麦，更新好了再存');return;}
    this.saving=true;this.schedulePoll();this.saveProgress=undefined;this.onChange();
    try{
      const result=await this.api().saveVideos({ids});
      this.say('cancelled' in result?'没存':result.failed.length?`存好了 ${result.saved+result.skipped} 条，${result.failed.length} 条没存上：${result.failed[0].reason}。再点一次就行，存过的不会重复`:result.saved?`存好了 ${result.saved+result.skipped} 条视频`:'这些视频那个文件夹里都有了');
    }catch(e){this.say((e as Error).message);}
    finally{this.saving=false;this.schedulePoll();this.saveProgress=undefined;this.onChange();}
  }
  async exportDocument(){const ids=this.selectedTalks().map((j:ExtractJob)=>j.id);if(!ids.length)return;if(!this.api().exportDocument)throw Error("请更新好麦后导出口播 Word");const omitted=this.state.selectedIds.length-ids.length,result=await this.api().exportDocument({ids});this.say("cancelled" in result?"没导出":`导出了 ${result.count} 条口播文案`+(omitted?`，${omitted} 条没识别出口播，没放进去`:''));}
  async copyTalk(id:string,text:string){await copyText(text);this.copied.set(id,Date.now()+1500);this.onChange();clearTimeout(this.copyTimer);this.copyTimer=setTimeout(()=>this.onChange(),1500);}
  findLinks(text:string){return shareLinks(text).map(l=>({url:l.url,plat:l.platform==="douyin"?"抖音":l.platform==="wechat"?"视频号":""}));}
  segs(_talk?:string){const job=this.records.find(j=>j.id===this.state.epvId);return (job?.transcript?.segments||[]).map(s=>({t:time(s.start),text:s.text}));}
  async startExtract(){const text=this.state.extInput,valid=shareLinks(text).filter(l=>l.platform);if(valid.length>100)throw Error(`一次最多 100 条，先删掉 ${valid.length-100} 条`);const r=await this.api().start({text});this.acceptedMotionId=r.accepted[0]?.id;this.setState({extInput:"",eTab:"all",batchId:r.accepted[0]?.batchId||this.state.batchId,selectedIds:[]});await this.load();this.say("加进来 "+r.accepted.length+" 条"+(r.ignored.length?"，"+r.ignored.map(i=>i.reason).join("、"):""));}
  async operation(method:"retry"|"retranscribe"|"verify"|"remove",id:string){await this.api()[method]({id});if(method==="remove"){this.setState({sheet:null});this.say("从列表去掉了，文件还在文件夹里");}else if(method==="verify")this.say(this.host()?.isMock?"演示：正在等验证":"已经打开 Chrome，在那里过一下验证");await this.load();}
  renderVals(){const v:any=super.renderVals(),s=this.state,run=(f:()=>Promise<unknown>)=>()=>void this.act(f),h=this.host();
    v.logoPet={loaded:this.loaded,scope:this.user.id,connection:this.motionPoll.value(),jobs:this.records,count:this.records.filter(j=>j.status==='done'&&extractDay.format(new Date(j.completedAt||j.createdAt))===extractDay.format(new Date())).length};
    Object.assign(v,clockValues(),{groupName:this.user.groupName,userName:this.user.name,memberNav:memberNav("extract",this.navigate,this.digitalEnabled,!!this.user.teamLead),hasBridge:!!h?.extract,noBridge:!h?.extract,startExt:run(()=>this.startExtract()),pasteExt:run(async()=>{let text:string;try{text=await navigator.clipboard.readText();}catch{throw Error("剪贴板没读到，请直接 Ctrl+V 贴进框里");}this.setState({extInput:text});}),openFolder:run(()=>this.api().openFolder()),chooseFolder:run(async()=>this.setState({folder:(await this.api().chooseFolder()).path}))});
    Object.assign(v,{
      aliveRecords:this.records.map(j=>({key:'extract:'+j.id,count:Number(j.status==='done'&&!j.transcriptFailed&&!!j.transcript?.text),name:(j.title||'这条视频')+' 提取好了'})),
      aliveExtractAccepted:this.acceptedMotionId,
      aliveTickerLabel:'视频提取 · 今天'
    });
    Object.assign(v,{pmLoaded:this.loaded||!h?.extract,pmLoading:!this.loaded&&!!h?.extract,pmScope:s.eTab,pmConnection:this.motionPoll.value()});if(!v.isBusy)v.busyText='没有在做的';
    const today=extractDay.format(new Date());v.eBig=String(this.records.filter(j=>j.status==="done"&&extractDay.format(new Date(j.completedAt||j.createdAt))===today).length).padStart(2,"0");v.aliveTickerValue=v.eBig;
    const batches=new Map<string,{id:string;at:number;count:number}>();for(const j of this.records){const id=this.batchKey(j),b=batches.get(id);if(b){b.count++;}else batches.set(id,{id,at:j.batchCreatedAt||j.createdAt,count:1});}
    const label=(at:number)=>{const parts=extractLabel.formatToParts(new Date(at)),p=(t:string)=>parts.find(p=>p.type===t)?.value;return `${p("month")}月${p("day")}日 ${p("hour")}:${p("minute")}`;};
    const candidates=this.candidates(),selected:string[]=s.selectedIds,allSelected=candidates.length>0&&candidates.slice(0,100).every((j:ExtractJob)=>selected.includes(j.id));
    const wordCount=this.selectedTalks().length,saveCount=this.saveIds().length;
    Object.assign(v,{batchId:s.batchId,batchOptions:[{id:"",label:"全部"},...[...batches.values()].sort((a,b)=>b.at-a.at).map(b=>({id:b.id,label:b.id==="legacy"?`以前的记录 · ${b.count} 条`:`${label(b.at)} 这批 · ${this.records.find(j=>j.batchId===b.id)?.batchSize||b.count} 条`}))],pickBatch:(e:any)=>this.pickBatch(e.target.value),toggleAll:()=>this.toggleAll(),selectAllText:allSelected?"取消全选":"全选下好的",selectAllDisabled:!candidates.length,selectedCount:wordCount,exportDisabled:!wordCount||this.working||this.saving,exportCls:!wordCount||this.working||this.saving?"off":"",exportDocument:run(()=>this.exportDocument()),saveDisabled:!saveCount||this.saving||this.working,saveText:this.saving?(this.saveProgress?`正在存 ${this.saveProgress.done}/${this.saveProgress.total}…`:'正在存…'):`存到文件夹（${saveCount}）`,saving:this.saving,saveVideos:()=>void this.saveVideos()});
    v.jcards.forEach((card:any)=>{
      const j=this.records.find(j=>j.id===card.id)!;
      if(j.status==='transcribing'&&j.completedAt)card.open=()=>this.setState({sheet:'epv',epvId:j.id,hover:null,tl:false});
      card.selectable=this.selectable(j);card.selected=selected.includes(j.id);card.selectLabel="选择视频："+(j.title||j.url);card.toggleSelected=()=>this.toggleSelected(j.id);if(card.selected)card.cardCls+=" sel";
      const note=completedNote(j);
      if(note)card.note=note;
      if(j.platform==='wechat'&&!j.transcriptFailed)card.hasNote=!!note;
      card.copyTalk=run(async()=>{await copyText(j.transcript?.text||"");this.say("口播复制好了");});card.reAsr=run(()=>this.operation("retranscribe",j.id));card.retry=run(()=>this.operation("retry",j.id));card.verify=run(()=>this.operation("verify",j.id));card.reopen=card.verify;card.remove=run(()=>this.operation("remove",j.id));
    });
    const j=this.records.find(j=>j.id===s.epvId);if(j){v.epv.path=j.savedPath+"（封面：同名“-封面.jpg”；文案：同名“-文案.txt”）";v.epv.segs=(j.transcript?.segments||[]).map(s=>({t:time(s.start),text:s.text}));v.epv.reAsr=run(()=>this.operation("retranscribe",j.id));v.epv.copyCaption=run(async()=>{await copyText(j.caption);this.say("标题文案复制好了");});v.epv.copyTalk=run(async()=>{await copyText(j.transcript?.text||"");this.say("口播复制好了");});v.epv.reveal=run(()=>this.api().openFolder({id:j.id}));v.epv.remove=run(()=>this.operation("remove",j.id));}
    v.jcards.forEach((card:any)=>{const job=s.jobs.find((x:any)=>x.id===card.id),progress=finiteProgress(job.progress),ahead=queueAhead(this.records,job);card.id=job.id;card.pmState=job.st==='fail'?'failed':job.st;card.pmProgress=job.status==='downloading'?progress:job.asrProgress?.stage==='recognizing'?finiteProgress(job.asrProgress.percent):undefined;card.aliveWater=job.status==='downloading';card.aliveAsr=job.status==='transcribing';card.aliveWords=job.status==='done'&&!job.transcriptFailed&&job.transcript?.text?Array.from(job.transcript.text.replace(/\s/g,'')).length:0;card.pmCopied=(this.copied.get(job.id)||0)>Date.now();card.pmCopyText=card.pmCopied?'已复制 ✓':'复制口播';card.copyTalk=run(()=>this.copyTalk(job.id,job.transcript?.text||''));card.workText=job.status==='queued'?(ahead?'排队，前面还有 '+ahead+' 条':'排队，马上开始'):job.status==='transcribing'?recognitionText(job):'正在下'+(progress===undefined?'':' · '+progress+'%');});
    v.epv.asrText=j?recognitionText(j):'正在识别口播…';
    v.epv.failNote=completedNote(j)||(v.epv.asrFail?'口播没识别出来，视频已经存好了':'');v.epv.copyTalkText=v.epv.showTl?"复制时间轴":"复制口播";
    if(j&&v.epv.showTl)v.epv.copyTalk=run(async()=>{await copyText((j.transcript?.segments||[]).map(s=>time(s.start)+" "+s.text).join("\n"));this.say("时间轴复制好了");});
    Object.assign(v,this.bench.values(),{showBenchmarkSelection:!!wordCount,benchmarkSelectedCount:wordCount,openBenchmarkBatch:run(()=>this.bench.prepareBatch(this.selectedTalks().map((j:ExtractJob)=>j.id)))});
    v.jcards.forEach((card:any)=>{const j=this.records.find(j=>j.id===card.id)!;const item=this.libraryByKey.get(j.dedupKey||'')||this.libraryByKey.get(j.url);card.inBenchmark=!!item;card.benchmarkBy=item?item.firstUser+' 先收的 · '+item.collectorCount+' 人收了':'';card.collectLabel=item?'去对标库看':'收进对标库';card.collectDisabled=j.status!=='done'||j.transcriptFailed||!j.transcript?.text;card.collect=item?run(()=>this.bench.open(item.id)):run(()=>this.bench.prepare({extractId:j.id}));});
    v.closeAll=()=>{this.bench.close();this.setState({sheet:null});};
    return v;
  }
}
