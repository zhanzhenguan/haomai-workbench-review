import {PollTimeoutNotice} from '../../utils/poll-timeout';
import { HotUiController } from "../../generated/HotUiController";
import { api,copyText } from "../../utils/api";
import {withWebUpload} from '../../utils/build-refresh';
import { bridge } from "../../utils/bridge";
import { memberNav,type MemberRoute } from "../../utils/navigation";
import { shareLinks } from "../../../shared/extract";
import { startClock,stopClock,clockValues,uiAction } from "../../utils/page-runtime";
import {editorialProduct,submitProduct} from '../../../shared/editorial-product';
import {hotItemTitle} from '../../../shared/video-name';
import {draftWarnings} from '../../utils/draft-warnings';
import {PollSignal} from '../../utils/page-motion-state';
import {flyToSubmit} from '../motion/PageMotion';
import {BenchmarkUI} from '../data/BenchmarkUI';

const sourceMetadata=(c:any)=>({author:c.srcAuthor||'',title:c.srcTitle||'',
  ...(c.coverId?{coverId:c.coverId}:/^https:\/\//.test(c.coverUrl||c.srcImg||'')?{coverUrl:c.coverUrl||c.srcImg}:{})});

// Built once: a new Intl formatter per call cost more than the rest of a render, and this page re-renders every second.
const hotDate=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
const hotWhen=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
export class HotController extends HotUiController {
  declare state:any;declare props:any;
  dto:any={hot:[],chats:[],assignments:[],catalog:{names:[]},config:{}};
  working=false;stopped=false;poll:any;unlisten?:()=>void;
  // 11-10: 复刻进度窗的“去「我的复刻」看”带 ?tab=clone 过来；同一页里点也要切过去。
  private showCloneTab=()=>{const query=new URLSearchParams(location.search);if(query.get('tab')!=='clone')return;query.delete('tab');history.replaceState(history.state,'',location.pathname+(query.size?'?'+query:''));if(this.state.hTab!=='clone')this.setState({hTab:'clone'});};
  loaded=false;motionPoll=new PollSignal();
  logoWriteFailed=false;
  logoFailureAt=0;
  logoActionAt=0;
  openedPreview?:{id:string;video:string;message:string;deadline:number;delay:number;timer?:ReturnType<typeof setTimeout>;expiry?:ReturnType<typeof setTimeout>};
  setState(p:any){
    super.setState(p);
    if(this.openedPreview&&(this.state.sheet!=='hpv'||this.state.pvId!==this.openedPreview.id))this.cancelHotPreview();
  }
  cancelHotPreview(){clearTimeout(this.openedPreview?.timer);clearTimeout(this.openedPreview?.expiry);this.openedPreview=undefined;}
  private previewActive(opened:NonNullable<HotController['openedPreview']>){return !this.stopped&&this.openedPreview===opened&&this.state.sheet==='hpv'&&this.state.pvId===opened.id;}
  private async fetchHotPreview(opened:NonNullable<HotController['openedPreview']>){
    const result=await api('/workspace/hot-preview',{method:'POST',body:{videoId:opened.id},timeoutMs:15000});
    if(!this.previewActive(opened))return;
    if(result.url){
      const video=result.url;
      if(!this.previewActive(opened))return;
      clearTimeout(opened.timer);clearTimeout(opened.expiry);opened.video=video;opened.message='';this.onChange();
    }
    return result;
  }
  private queueHotPreview(opened:NonNullable<HotController['openedPreview']>){
    if(!this.previewActive(opened)||opened.video||Date.now()>=opened.deadline)return;
    opened.timer=setTimeout(()=>{void (async()=>{
      if(!this.previewActive(opened)||Date.now()>=opened.deadline)return;
      try{await this.fetchHotPreview(opened);}catch{/* Keep this one preview waiting through a transient failure. */}
      opened.delay=Math.min(10000,opened.delay*1.3);this.queueHotPreview(opened);
    })();},Math.min(opened.delay,opened.deadline-Date.now()));
  }
  async openHotPreview(h:any){
    this.cancelHotPreview();
    const opened:NonNullable<HotController['openedPreview']>={id:h.id,video:'',message:'预览正在准备，好了会自己出来',deadline:Date.now()+180000,delay:2500};
    this.openedPreview=opened;this.setState({sheet:'hpv',pvId:h.id});
    opened.expiry=setTimeout(()=>{if(this.previewActive(opened)&&!opened.video){clearTimeout(opened.timer);opened.message='这条预览还没准备好，可以先看原片';this.onChange();}},180000);
    try{return await this.fetchHotPreview(opened);}finally{this.queueHotPreview(opened);}
  }
  hideConfirm?:{id:string;until:number};hideTimer?:ReturnType<typeof setTimeout>;hideBusyId="";
  chooseFiles?:(kind:"source"|"shots")=>void;
  bench:BenchmarkUI;
  constructor(readonly user:any,theme:string,readonly onLogout:()=>void,readonly navigate:(r:MemberRoute)=>void,readonly submit:(doc:any)=>void){
    super();this.props={theme};this.state={...this.state,chats:{},assigned:[],sheet:null,p:0,hotScope:'group'};
    this.bench=new BenchmarkUI('Hot',user);this.bench.changed=()=>this.onChange();this.bench.say=m=>this.say(m);this.bench.imitate=id=>this.openBenchmarkChat(id);this.bench.selectTab=hTab=>this.setState({hTab});this.bench.withoutLink=()=>{this.openOutside();this.chatPatch(this.state.chatId,{srcKind:'text',srcLoaded:true});};
  }
  benchmarkValues(){return this.bench?.values()||{};}
  openBenchmark(id:string){void this.bench.open(id).catch(e=>this.say(e.message));}
  imitateBenchmark(id:string){void this.act(()=>this.openBenchmarkChat(id));}
  async openBenchmarkChat(benchmarkId:string){await this.receive(await api('/workspace/chats/open',{method:'POST',body:{benchmarkId}}));this.setState({sheet:'chat'});}
  act(work:()=>Promise<unknown>){return uiAction(this,work);}
  async start(){this.stopped=false;window.addEventListener("haomai:hot-list-changed",this.reloadHot);this.showCloneTab();window.addEventListener('popstate',this.showCloneTab);startClock(this);await this.bench.start();await this.act(()=>this.load());const pending=sessionStorage.getItem('haomai.openBenchmark');if(pending){sessionStorage.removeItem('haomai.openBenchmark');await this.act(()=>this.openBenchmarkChat(pending));}if(this.stopped)return;const source=new URLSearchParams(location.search).get('dataVideo');if(source)await this.act(()=>this.openChat(source,undefined,true));this.poll=setInterval(()=>{if(!document.hidden&&!this.working&&!this.state.sheet)void this.act(async()=>{try{await this.load(20000);this.timeoutNotice.success();}catch(e){if(!this.timeoutNotice.failure(e,m=>this.say(m)))throw e;}});},15000);
    this.unlisten=bridge(!!this.dto.config.enableMock)?.onEvent?.(e=>{if(e.type==="extract_verify")this.setState({needsExtractVerify:true});});}
  stop(){this.stopped=true;window.removeEventListener("haomai:hot-list-changed",this.reloadHot);window.removeEventListener('popstate',this.showCloneTab);this.cancelHotPreview();this.bench.stop();stopClock(this);clearInterval(this.poll);clearTimeout(this.hideTimer);this.unlisten?.();}
  private reloadHot=()=>{void this.act(()=>this.load());};
  private timeoutNotice=new PollTimeoutNotice();
  async load(timeoutMs?:number){
    const scope=this.state.hotScope;
    const [d,ranking]=await Promise.all([api("/workspace",{timeoutMs}),api('/workspace/hot?scope='+scope,{timeoutMs})]).then(r=>{this.motionPoll.success();return r;},e=>{if(e.code!=="TIMEOUT")this.motionPoll.failure();this.onChange();throw e;});
    d.hot=ranking.hot;d.hotThreshold=ranking.sharesThreshold;
    // Covers remain source URLs until their rendered image enters the viewport margin.
    if(this.stopped||scope!==this.state.hotScope)return;this.dto=d;this.loaded=true;window.dispatchEvent(new Event('haomai:workspace-refresh'));
    const chats:any=Object.fromEntries(Object.entries(this.state.chats).filter(([id,c]:[string,any])=>!c.id||c.busy||id===this.state.chatId&&!!this.state.sheet));for(const c of d.chats){const old=this.state.chats[c.id];if(!chats[c.id]?.busy)chats[c.id]={...this.chatState(c),input:old?.input||"",pick:old?.pick||null,focus:old?.focus||0};}
    const date=(at:number)=>hotDate.format(at);
    for(const b of d.benchmark?.assigned||[])b.image=b.coverUrl||'';
    this.bench.data={...this.bench.data,...d.benchmark};
    this.setState({chats,assigned:[...d.assignments.filter((a:any)=>a.source||d.hot.some((h:any)=>h.id===a.videoId)).map((a:any)=>({id:a.videoId,at:a.createdAt,when:date(a.createdAt)})),...(d.benchmark?.assigned||[]).map((b:any)=>({id:'benchmark:'+b.id,at:b.assignedAt,when:date(b.assignedAt)}))].sort((a,b)=>b.at-a.at)});
    if(d.benchmarkBackground)void bridge(false)?.benchmark?.background().then(()=>this.bench.load()).catch(()=>{});
  }
  hotList(){return this.dto.hot;}
  async chooseScope(scope:'group'|'company'){
    if(scope===this.state.hotScope)return;
    const previous=this.state.hotScope;
    this.setState({hotScope:scope,hover:null,pvId:null});
    try{await this.load();}catch(e){this.setState({hotScope:previous});throw e;}
  }
  hasCards(id:string,chats:any){return Object.values(chats).some((c:any)=>(c.hotId===id||c.id===id)&&c.cards.length);}
  hotOf(id:string){if(id.startsWith('benchmark:')){const b=[...this.bench.data.assigned,...this.bench.data.items].find((b:any)=>b.id===id.slice(10));return b?{...b,img:b.image||b.coverUrl,product:b.category,account:b.author,person:'',plat:b.platform==='douyin'?'抖音':b.platform==='wechat'?'视频号':'拖进来的',benchmark:true}:{};}const assigned=this.dto.assignments.find((a:any)=>a.videoId===id)?.source;const h=assigned?.videoData?assigned:this.dto.hot.find((h:any)=>h.id===id)||assigned;if(h)return h;const bc=this.state.chats[id];if(bc?.benchmarkId)return {id,product:bc.sourceProduct,text:bc.source,img:bc.srcImg,title:bc.srcTitle,author:bc.srcAuthor,plat:bc.srcPlat||'拖进来的',benchmark:true};const c=this.state.chats[id],source=c&&!c.outside?this.dto.hot.find((h:any)=>h.id===c.hotId):null;if(source)return source;
    return c?{id,product:c.srcProduct||c.sourceProduct||"别处的爆款",text:c.source||c.srcText||"",img:c.srcImg||"",account:c.srcAuthor||"",person:"",shares:"",outside:!!c.outside}:{};}
  chatState(c:any){const outside=c.from!=="group";return {benchmarkId:c.benchmarkId,...this.newChat(outside),...c.state,id:c.id,hotId:c.hotId,version:c.version,source:c.source,sourceProduct:c.sourceProduct,sourceImage:c.image,coverId:c.coverId||'',coverUrl:c.coverUrl||'',product:c.product,detected:c.detected||"",facts:c.facts||[],shotRows:c.shots,shots:c.shots.map((s:any)=>s.name),outside,srcDone:true,srcLoaded:true,srcText:c.source,srcKind:outside?c.from:"text",srcProduct:c.sourceProduct,srcImg:outside&&!c.image.startsWith("data:image/svg")?c.image:"",srcTitle:c.title||"",srcAuthor:c.author||"",srcPlat:c.platform==="douyin"?"抖音":c.platform==="wechat"?"视频号":"",at:c.updatedAt,when:hotWhen.format(c.updatedAt),edits:c.revisions||0};}
  save(c:any){const old=this.state.chats[this.state.chatId]||{},mapped=this.chatState(c);this.setState({chatId:c.id,chats:{...this.state.chats,[c.id]:{...mapped,focus:old.focus||0,pick:null,input:""}}});return c;}
  async receive(c:any){return this.save(c);}
  async openChat(videoId:string,mode?:string,videoData=false){videoData=videoData||!!this.dto.assignments.find((a:any)=>a.videoId===videoId)?.source?.videoData;const c=await api("/workspace/chats/open",{method:"POST",body:videoId.startsWith('benchmark:')?{benchmarkId:videoId.slice(10)}:{videoId,...(videoData?{videoData:true}:{})}});await this.receive(c);this.setState({sheet:"chat"});if(mode==="rewrite"&&!c.state.cards.length)await this.generate("rewrite");}
  openOutside(){const id="external-new-"+crypto.randomUUID();this.setState({chatId:id,sheet:"chat",chats:{...this.state.chats,[id]:this.newChat(true)}});}
  async action(body:any){const id=this.state.chatId,c=this.state.chats[id];if(!c?.id)throw Error("先把爆款原文给我");
    if(['generate','revise'].includes(body.action)){this.logoWriteFailed=false;this.logoActionAt=Date.now();}
    this.chatPatch(id,{busy:true,busyText:body.action==="generate"?"正在写 3 篇…":"正在改…",pmSince:Date.now(),pmAction:body.action,pmSentence:body.sentence,pmCard:body.card});
    try{return await this.receive(await api("/workspace/chats/"+c.id+"/action",{method:"POST",body:{expectedVersion:c.version,...body}}));}
    catch(error){if(['generate','revise'].includes(body.action)){this.logoWriteFailed=true;this.logoFailureAt=Date.now();this.logoActionAt=0;}throw error;}
    finally{this.chatPatch(this.state.chatId,{busy:false});}}
  async generate(mode:string){const c=this.state.chats[this.state.chatId];if(!c?.srcDone&&!c?.id)throw Error("先把爆款原文给我");if(mode==="imitate"&&!c.shots.length)throw Error("先把要仿写的产品截图拖进左边");if(mode==="imitate"&&c.product.startsWith("待识别-"))throw Error("先填产品全名");await this.action({action:"generate",mode,...(editorialProduct(c.product)?{product:c.product}:{}),talent:c.talent,supplement:c.input?.trim()||c.supplement||""});await this.load();}
  genPatch(_id:any,_c:any,mode:string){void this.act(()=>this.generate(mode));return null;}
  reviseSay(id:string,instruction:string,kind?:string){void this.act(async()=>{const c=this.state.chats[id];if(!instruction?.trim())throw Error("先说说哪里要改");if(!c.cards.length){await this.action({action:"talent",talent:c.talent,supplement:instruction});return;}const m=instruction.match(/第\s*([123一二三])\s*篇/);const card=m?(Number(m[1])||({一:1,二:2,三:3} as any)[m[1]])-1:c.pick?.card??c.focus??0;await this.action({action:"revise",instruction,kind,card,...(c.pick?{sentence:c.pick.sent}:{})});this.chatPatch(this.state.chatId,{focus:card,fresh:card});await this.load();});}
  async sourceOk(){const id=this.state.chatId,c=this.state.chats[id],text=String(c.srcText||"").trim();if(!text)throw Error("先把原文贴进来");
    if(c.id){await this.action({action:"source",text});return;}
    const sourceProduct=this.dto.catalog.names.filter((p:string)=>editorialProduct(p)).sort((a:string,b:string)=>b.length-a.length).find((p:string)=>text.includes(p))||"";
    const next=await api("/workspace/chats/open",{method:"POST",body:{text,sourceProduct,from:c.srcKind, ...(c.platform?{platform:c.platform}:{}),...sourceMetadata(c)}});
    const chats={...this.state.chats};delete chats[id];this.setState({chats});await this.receive(next);
  }
  async readSource(id:string,kind:string,files?:File[]){
    const c=this.state.chats[id];if(!c)return;
    if(kind==="text"){this.chatPatch(id,{srcLoaded:true,srcText:c.srcText||"",srcNote:"你贴的原文，有错直接改"});return;}
    let h;
    if(kind!=="shots"){h=bridge(!!this.dto.config.enableMock);if(!h?.extractHot)throw Error("请在好麦里打开");}
    if(kind!=="link"&&!files?.length){this.chooseFiles?.("source");return;}
    if(kind==="link"){const links=shareLinks(c.linkInput||"").filter(l=>l.platform);if(!links.length)throw Error("这不是抖音或视频号的链接");if(links.length>1)this.say("一次一条，先取第一条");}
    if(kind==="shots"&&(files!.length>3||files!.some(f=>f.size>3*1024*1024)))throw Error("一次最多 3 张截图，每张最多 3MB");
    this.logoActionAt=Date.now();
    this.chatPatch(id,{srcBusy:true,pmSourceSince:this.logoActionAt});
    try{const result=kind==="shots"?await api("/workspace/hot-source/read-shots",{method:"POST",files}):await h!.extractHot!(kind==="link"?{link:c.linkInput}:{files});
      this.chatPatch(id,{srcBusy:false,srcLoaded:true,srcText:result.text,srcImg:result.coverUrl||'',coverId:result.coverId||'',coverUrl:/^https:\/\//.test(result.coverUrl||'')?result.coverUrl:'',srcTitle:result.title||"",srcAuthor:result.author||"",platform:result.platform,srcPlat:result.platform==="douyin"?"抖音":result.platform==="wechat"?"视频号":"",srcNote:kind==="shots"?"照截图抄的，有错直接改":"听写出来的，同音字可能写错，有错直接改"});
    }finally{this.chatPatch(id,{srcBusy:false});}
  }
  async upload(files:File[]){const id=this.state.chatId,c=this.state.chats[id];if(!c?.id)throw Error("先把爆款原文给我");if(!files.length)return;
    if(files.length+c.shots.length>6)throw Error("每个产品最多6张截图");if(files.some(f=>f.size>3*1024*1024||!["image/jpeg","image/png"].includes(f.type)))throw Error("产品截图要是 JPG 或 PNG，每张最多3MB");
    await withWebUpload(async()=>{
      let product=c.shots.length?c.product:"待识别-"+crypto.randomUUID();
      for(const file of files){const r=await api("/workspace/product-shots?product="+encodeURIComponent(product),{method:"POST",file});if(r.detected)product=r.detected;}
      const body=c.benchmarkId?{benchmarkId:c.benchmarkId,product}:c.outside?{sourceKey:c.hotId,text:c.source,sourceProduct:c.sourceProduct,product,from:c.srcKind,...(c.platform?{platform:c.platform}:{}),...sourceMetadata(c)}:{videoId:c.hotId,product,...(c.videoData?{videoData:true}:{})};
      await this.receive(await api("/workspace/chats/open",{method:"POST",body}));
      if(product.startsWith("待识别-"))this.chatPatch(this.state.chatId,{nameEditing:true,nameInput:"",detected:"还没认出，请填产品全名"});
    });
  }
  hideChat(id:string){
    if(this.working||this.hideBusyId)return;
    clearTimeout(this.hideTimer);
    if(this.hideConfirm?.id!==id||Date.now()>=this.hideConfirm.until){
      const confirmation={id,until:Date.now()+3000};this.hideConfirm=confirmation;this.onChange();
      this.hideTimer=setTimeout(()=>{if(this.hideConfirm===confirmation){this.hideConfirm=undefined;this.onChange();}},3000);return;
    }
    this.hideConfirm=undefined;this.hideBusyId=id;
    void this.act(async()=>{
      try{
        await api('/workspace/chats/'+id,{method:'DELETE'});
        const chats={...this.state.chats};delete chats[id];this.dto.chats=this.dto.chats.filter((c:any)=>c.id!==id);this.setState({chats});
        await this.load();
      }finally{this.hideBusyId="";}
    });
  }
  renderVals(){const v:any=super.renderVals(),s=this.state,c=s.chats[s.chatId],run=(f:()=>Promise<unknown>)=>()=>void this.act(f),hot=this.hotList();
    v.logoPet={loaded:this.loaded,scope:this.user.id,connection:this.motionPoll.value(),count:this.bench.data.summary.weekHits,chats:Object.values(s.chats),writeFailed:this.logoWriteFailed,failureAt:this.logoFailureAt,actionAt:this.logoActionAt};
    Object.assign(v,clockValues(),{groupName:this.user.groupName,userName:this.user.name,memberNav:memberNav("hot",this.navigate,!!this.dto.config.enableDigitalHuman,!!this.user.teamLead),openOutside:()=>this.openOutside(),allowDrop:(e:any)=>e.preventDefault(),needsExtractVerify:!!s.needsExtractVerify,verifySource:run(async()=>{const h=bridge(!!this.dto.config.enableMock),id=s.chatId;if(!h?.extractVerify)throw Error("请在好麦里打开");await h.extractVerify();this.setState({needsExtractVerify:false});if(this.state.chatId===id)await this.readSource(id,'link');})});
    Object.assign(v,{pmLoaded:this.loaded,pmLoading:!this.loaded,pmScope:s.hotScope+':'+s.hTab,pmConnection:this.motionPoll.value()});v.hBig=String(hot.length).padStart(2,'0');if(!v.isBusy)v.busyText='没有在做的';
    v.mine=v.mine.filter((r:any)=>this.dto.chats.some((c:any)=>c.id===r.id)).slice(0,20).map((r:any)=>({...r,hide:()=>this.hideChat(r.id),hideCls:this.hideConfirm?.id===r.id?'armed':'',hideLabel:this.hideConfirm?.id===r.id?'再点一下删掉':'删掉',hideBusy:!!this.hideBusyId}));
    v.noMine=v.mine.length===0;v.hTabs[1].n=v.mine.length;
    v.hotKinds=[['all','全部'],['commerce','带货'],['traffic','流量']].map(([key,label])=>({label,cls:(s.hotKind||'all')===key?'on':'',sel:(s.hotKind||'all')===key,pick:()=>this.setState({hotKind:key})}));
    v.hotScopes=[['group','本组'],['company','全公司']].map(([key,label])=>({label,cls:s.hotScope===key?'on':'',sel:s.hotScope===key,pick:run(()=>this.chooseScope(key as 'group'|'company'))}));
    v.hTabs[0].label=s.hotScope==='company'?'全公司爆款':'本组爆款';
    v.hotTagline=(s.hotScope==='company'?'全公司':'本组')+' · 近 7 天';
    v.hFig=c?.busy?(c.pmAction==='generate'?'正在写 3 篇':'正在改…'):c?.srcBusy?'正在取文案':(s.hotScope==='company'?'全公司':'本组')+'近 7 天，转发最高 '+(hot[0]?.shares||0);
    v.hotEmptyText=`近 7 天还没有转发超过 ${this.dto.hotThreshold??5} 次的片子`;
    v.noHot=hot.length===0;
    v.hcards.forEach((r:any,k:number)=>{const h=hot.find((h:any)=>h.id===r.id)||hot[k];r.product=hotItemTitle(h);r.videoId=h.id;r.id=s.hotScope+':'+h.id;r.showGroup=s.hotScope==='company';r.group=h.group;r.productLabel=h.traffic?'流量':h.product||'未标产品';r.kindClass=h.traffic?'gink':'';});
    const pending=s.assigned.filter((a:any)=>!this.hasCards(a.id,s.chats));v.hMetas[0].go=()=>pending[0]?void this.act(()=>this.openChat(pending[0].id)):this.say("组长派的都写过了");v.hMetas[2].n=this.dto.todayDrafts||0;v.asgGo=pending.length?()=>void this.act(()=>this.openChat(pending[0].id)):()=>this.openOutside();v.asgGoText=pending.length?"去仿写":"别处看到的爆款";
    v.asgRows.forEach((r:any,k:number)=>r.go=run(()=>this.openChat(pending[k+1].id)));
    v.hcards.forEach((r:any,k:number)=>{const h=hot.find((h:any)=>s.hotScope+':'+h.id===r.id)||hot[k];r.imitate=run(()=>this.openChat(h.id));
      if(k<3){
        r.aliveRank=h.n||k+1;
        r.aliveEmbers=Array.from({length:8-2*k},(_,i)=>({x:9+i*12%82,delay:-i*387,life:1500+i*233}));
      }r.rewrite=run(()=>this.openChat(h.id,"rewrite"));r.open=run(()=>this.openHotPreview(h));});
    const preview=hot.find((h:any)=>h.id===s.pvId);if(preview){v.hpv.product=hotItemTitle(preview);v.hpv.imitate=run(()=>this.openChat(preview.id));v.hpv.rewrite=run(()=>this.openChat(preview.id,"rewrite"));v.copyHot=run(async()=>{await copyText(preview.text);this.say("文案复制好了");});}
    if(preview){v.hpv.id=preview.id;const opened=this.openedPreview?.id===preview.id?this.openedPreview:undefined;v.hpv.video=opened?.video||'';v.hpv.message=opened?.message||'';
      v.hpv.renew=async()=>{if(!opened||!this.previewActive(opened))throw Error('预览已关闭');const result=await this.fetchHotPreview(opened);if(!result?.url)throw Error('预览暂时打不开');return opened.video;};}
    const dropSource=(e:any)=>{const files=[...(e.dataTransfer?.files||e.clipboardData?.files||[])];if(!files.length)return;e.preventDefault();void this.act(()=>this.readSource(s.chatId,c?.srcKind==="video"?"video":"shots",files));};
    Object.assign(v,{dropSource,pasteSource:dropSource,dropShots:(e:any)=>{e.preventDefault();void this.act(()=>this.upload([...e.dataTransfer.files]));},pasteShots:(e:any)=>{if(e.clipboardData.files.length){e.preventDefault();void this.act(()=>this.upload([...e.clipboardData.files]));}}});
    if(c){if(c.outside&&!c.id&&!c.benchmarkId)v.ch.srcWays=v.ch.srcWays.filter((way:any)=>['贴文字','拖截图'].includes(way.label));for(const way of v.ch.srcWays){const pick=way.pick;way.pick=()=>{pick();this.chatPatch(s.chatId,{coverId:''});};}v.ch.srcOk=run(()=>this.sourceOk());v.ch.linkGo=run(()=>this.readSource(s.chatId,"link"));v.ch.srcDropGo=run(()=>this.readSource(s.chatId,c.srcKind));v.ch.goImitate=run(()=>this.generate("imitate"));v.ch.goRewrite=run(()=>this.generate("rewrite"));v.ch.addShots=()=>this.chooseFiles?.("shots");
      if(c.id&&c.outside&&!c.srcDone){v.ch.srcWays=[];v.ch.srcLinkBox=false;v.ch.srcDrop=false;v.ch.srcEdit=true;}
      if(c.id&&!c.cards.length)v.ch.ph="可以在这里补充产品信息，准备好后点左边出稿";
      if(c.product.startsWith("待识别-"))v.ch.title="仿写 / 改写 · 填产品全名";
      if(c.mode==='rewrite')v.ch.title='改写 · '+(editorialProduct(c.product)||'填产品全名');
      v.ch.showSourceProduct=!!c.outside&&c.mode==='rewrite';
      const sourceProduct=editorialProduct(c.sourceProduct);
      v.ch.sourceProductLabel=sourceProduct?'原文里的产品：'+sourceProduct:'原文里没说清是什么产品，填一下';v.ch.sourceProductButton=sourceProduct?'不对，改名字':'填产品全名';
      v.ch.fixSourceName=()=>this.chatPatch(s.chatId,{nameEditing:true,namingSource:true,nameInput:sourceProduct});
      v.ch.fixName=()=>this.chatPatch(s.chatId,{nameEditing:true,namingSource:false,nameInput:editorialProduct(c.detected||c.product)});v.ch.sourceNameEditing=!!c.nameEditing&&!!c.namingSource;v.ch.nameEditing=!!c.nameEditing&&!c.namingSource;v.ch.nameInput=c.nameInput||"";v.ch.setName=(e:any)=>this.chatPatch(s.chatId,{nameInput:e.target.value});v.ch.cancelName=()=>this.chatPatch(s.chatId,{nameEditing:false,namingSource:false});v.ch.saveName=run(()=>this.action({action:"product",product:String(c.nameInput||"").trim(),productRole:c.namingSource?'source':'target'}));
      v.ch.talents.forEach((t:any)=>t.pick=run(()=>this.action({action:"talent",talent:t.label})));
      v.ch.shots=(c.shotRows||[]).map((shot:any)=>({name:shot.name,remove:run(async()=>{await api("/workspace/product-shots/"+shot.id,{method:"DELETE"});const next=await api("/workspace/chats/open",{method:"POST",body:c.benchmarkId?{benchmarkId:c.benchmarkId,product:c.product}:c.outside?{sourceKey:c.hotId,text:c.source,sourceProduct:c.sourceProduct,product:c.product}:{videoId:c.hotId,product:c.product,...(c.videoData?{videoData:true}:{})}});await this.receive(next);})}));
      v.ch.cards.forEach((card:any,k:number)=>{const d=c.cards[k],product=submitProduct(c.product);card.head=c.talent+' · 脚本一'+(product?'：'+product:'');card.checkTitle=draftWarnings(d.checks);card.checkText=card.checkTitle;card.submitDisabled=!product;card.submitHint=product?'':'先在左边填产品全名';card.copy=run(async()=>{await copyText(d.versions[d.v]);this.say("第 "+(k+1)+" 篇复制好了");});card.undo=run(()=>this.action({action:"undo",card:k}));card.toSubmit=(event:any)=>{const target=event.currentTarget;run(async()=>{if(!product)throw Error('先在左边填产品全名');this.submit({n:k+1,product,talent:c.talent,text:d.versions[d.v]});flyToSubmit({currentTarget:target});})();};});
    }
    if(c){v.ch.pmSince=c.pmSince;v.ch.pmFullWait=c.pmAction==='generate';v.ch.pmSourceSince=c.pmSourceSince;
      v.ch.cards.forEach((card:any,k:number)=>{card.id=c.id+':'+k;card.pmVersion=String(c.cards[k].v);card.sents.forEach((line:any,j:number)=>{line.pmId=c.id+':'+k+':'+j;line.pmState=c.busy&&c.pmAction==='revise'&&c.pmCard===k&&c.pmSentence===j?'waiting':line.text;});});}
    this.bench.state.tab=s.hTab;const b=this.bench.data,pendingAll=s.assigned.filter((a:any)=>!this.hasCards(a.id,s.chats)),first=pendingAll[0],source=first?this.hotOf(first.id):null;
    Object.assign(v,this.bench.values(),{isBenchmarkTab:s.hTab==='lib',isBenchmarkAssigned:s.hTab==='asg',hBig:String(b.summary.weekNew),hFig:'全公司一共收了 '+b.summary.total+' 条，这周仿出 '+(b.summary.weekHits||0)+' 条爆款',hMetas:[{label:'我收的',n:b.summary.mine,go:()=>{this.setState({hTab:'lib'});this.bench.filter({scope:'mine'});}},{label:'我仿写过',n:b.summary.imitated,go:()=>this.setState({hTab:'mine'})},{label:'本组爆款',n:hot.length,go:()=>this.setState({hTab:'hot'})}],hTabs:[['asg','组长派的',pendingAll.length],['lib','公司对标库',b.summary.total],['hot','本组爆款',hot.length],['mine','我的仿写',v.mine.length]].map(([key,label,n])=>({label,n,sel:s.hTab===key,cls:s.hTab===key?'on':'',pick:()=>this.setState({hTab:key})})),asgHead:pendingAll.length?pendingAll.length+' 条':'',asgNext:source?(source.benchmark?source.title:source.displayName||source.title||source.product):'组长还没派',asgSub:source?[source.benchmark?'对标':'本组爆款',source.benchmark?source.plat:'',source.account,source.person,'组长 '+first.when+' 派的'].filter(Boolean).join(' · '):'别处看到的爆款，也可以收进来一起用',asgGoText:source?'去仿写':'看公司对标库',asgGo:source?run(()=>this.openChat(first.id)):()=>this.setState({hTab:'lib'}),hasAsgRows:pendingAll.length>1,asgRows:pendingAll.slice(1).map((a:any)=>{const h=this.hotOf(a.id);return {product:h.benchmark?h.title:h.displayName||h.title||h.product,account:[h.benchmark?'对标':'本组爆款',h.benchmark?h.plat:'',h.account,h.person].filter(Boolean).join(' · '),when:a.when+' 派的',go:run(()=>this.openChat(a.id))};})});
    v.isHotTab=s.hTab==='hot';v.benchmarkAssignedCards=pendingAll.map((a:any)=>{if(a.id.startsWith('benchmark:'))return this.bench.values().benchmarkAssignedCards.filter((b:any)=>b.id===a.id.slice(10)).map((b:any)=>({...b,byVerb:'收'}))[0];const h=this.hotOf(a.id);return {id:h.id,img:h.img,title:h.displayName||h.title||h.product,statTag:h.videoData?'视频数据 · 昨天起量':'本组爆款 · 转发 '+h.shares,mobileStatTag:h.videoData?'视频数据':'转发 '+h.shares,authorLine:[h.account,h.person].filter(Boolean).join(' · '),productLabel:h.product,by:h.person,byVerb:h.videoData?'发的':'收',grp:this.user.groupName,when:a.when,dur:h.dur,assigned:true,primary:'仿写',secondary:'改写',open:h.videoData?run(()=>this.openChat(h.id)):run(()=>this.openHotPreview(h)),act:run(()=>this.openChat(h.id)),second:run(()=>this.openChat(h.id,'rewrite'))};}).filter(Boolean);
    if(c?.benchmarkId){v.ch.sub=['对标',c.srcPlat||'拖进来的视频',c.srcAuthor].filter(Boolean).join(' · ');v.ch.srcFrom=v.ch.sub;v.ch.ref=c.source;v.ch.img=c.srcImg;v.ch.hasImg=!!c.srcImg;v.ch.canEditSrc=true;v.chHotBenchmark=true;v.benchmarkSourceProduct=c.sourceProduct;}
    if(c?.id&&!c.srcDone)v.ch.srcWays=[];
    if(c&&!c.id)v.ch.srcWays=v.ch.srcWays.filter((w:any)=>['拖截图','贴文字'].includes(w.label));
    v.mine.forEach((r:any)=>{const chat=s.chats[r.id];if(chat?.benchmarkId)r.sub=[chat.mode==='rewrite'?'改写':'仿写','对标',chat.srcPlat||'拖进来的视频',chat.srcAuthor,'3 篇',chat.edits?'改过 '+chat.edits+' 次':''].filter(Boolean).join(' · ');});
    v.hHint=s.hTab==='lib'?'别人家跑得好的，全公司一起收；点封面看文案和数据':s.hTab==='hot'?(s.hotScope==='company'?'全公司':'本组')+'近 7 天 · 混排前 30 名，按类型筛选':s.hTab==='asg'?'组长派的，新的在前':'最近的在上面，点“接着改”回到当时的对话';
    v.hcards.forEach((card:any)=>{const item=hot.find((h:any)=>s.hotScope+':'+h.id===card.id);card.fromBenchmark=!!item?.benchmarkId;card.openBenchmark=run(()=>this.bench.open(item.benchmarkId));});
    v.hcards=v.hcards.filter((card:any)=>{const h=hot.find((h:any)=>h.id===card.videoId);return !s.hotKind||s.hotKind==='all'||(s.hotKind==='traffic'?h?.traffic:!h?.traffic);});
    v.noHot=v.hcards.length===0;
    if(v.noHot&&hot.length)v.hotEmptyText='当前范围的前 30 名里没有'+(s.hotKind==='traffic'?'流量视频':s.hotKind==='commerce'?'带货视频':'视频');
    v.closeAll=()=>{this.bench.close();this.setState({sheet:null});};
    const festival=this.bench.data.festivals.find((f:any)=>f.soon&&Date.parse(f.date+'T00:00:00+08:00')>Date.now());
    v.aliveFestivalAt=festival?Date.parse(festival.date+'T00:00:00+08:00'):undefined;
    v.aliveFestivalLabel=festival?'接下来 · '+festival.name+' · 还有':'';
    // The big number above is always this week's new benchmarks (hBig = weekNew), so say that, not "近 7 天爆款".
    v.aliveTickerLabel='这周 · 新对标';
    v.aliveTickerValue=v.hBig;
    return v;
  }
}
