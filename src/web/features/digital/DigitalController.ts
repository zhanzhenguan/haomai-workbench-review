// @ts-nocheck
import {DigitalHumanUiController} from "../../generated/DigitalHumanUiController";
import {bridge} from "../../utils/bridge";
import {memberNav} from "../../utils/navigation";
import {api,copyText,clockParts,dateText} from "../../utils/api";
import {createCopyProductMatcher} from "../../../shared/workspace/copy-product-mismatch";
import {copyBrandMismatch,copyBrandWarning} from "../../../shared/workspace/copy-brand-mismatch";
import {brandConfirmRows,brandConfirmed,markBrandConfirmed} from "../../utils/brand-confirm";
import {beginButtonFeedback} from "../motion/motion-feedback";
import {sameDigitalSnapshot,captureDigitalSnapshot} from '../../utils/digital-snapshot';
import {firstRunProgress, missingVoiceHint, type FirstRunProgress, type GuideAction} from "../../utils/digital-first-run";
import {digitalImportIssues, digitalImportJoints, digitalImportNotes} from "../../utils/digital-import-review";
const timeFormat=new Intl.DateTimeFormat("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false});
const batchDay=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"numeric",day:"numeric"});
const time=(at)=>timeFormat.format(new Date(at));
const trafficSwitch=(on,toggle,disabled=false)=>({on:!!on,cls:on?"":"off",toggle,disabled});
const talentName=name=>name?.trim()||"";
const fillTalentHint="先把这篇的达人填上";
const scrollToImportScript=id=>document.getElementById("digital-import-"+id)?.scrollIntoView({block:"center",behavior:"instant"});
const a2eOpeningText="正在打开 A2E 页面，最多等半分钟";
export class DigitalController extends DigitalHumanUiController {
  private dtoSnapshot;private lastStateMinute=-1;
  private a2eOpening=false;
  private firstRun?: FirstRunProgress;
  private openedThisVisit=false;
  private entryScreenPending=true;
  focusItemId='';
  removal=null;
  batchTraffic=false;trafficOverrides={};
  dto;document;busy=false;extra=null;edit=null;avatarTalent=null;audioChoices=[];storage={audioBytes:0};storageLoading=false;storageLoaded=false;storageError="";private storageRead;private storageEpoch=0;private unlisten;private timer;private messages=new Map();private stopped=false;private refreshing;private started=false;private refreshEpoch=0;private pageActive=false;private pendingRefresh=false;private immediateRefresh=false;private refreshTimer;private lastRefreshAt=-Infinity;private refreshWaiters=[];private visibilityChanged;
  pickMedia;identity:()=>any=()=>({});onNavigate:(dest:string)=>void=()=>{};mockAllowed=()=>false;onCount:(n:number)=>void=()=>{};
  pickDocumentFiles;importRead=null;importEpoch=0;importTimer;importFrame;importCount=null;importRevealDoc=null;docDragVisible=false;docDragLeaving=false;dragDepth=0;dragTimer;
  private copyProductMatcher;private copyProductWarnings=new Map();private confirmedCopyProducts=new Map();
  brandConfirm=null;
  // 11-29 用户定：牌子对不上必须点确认才能交。没有要确认的就直接交。
  confirmBrand(items,proceed){const rows=brandConfirmRows(items);if(!rows.length){proceed();return;}this.brandConfirm={rows,proceed:()=>{this.brandConfirm=null;this.onChange();proceed();}};this.onChange();}
  closeBrandConfirm(){this.brandConfirm=null;this.onChange();}
  constructor(theme){super();this.props={theme};this.names=[];this.state={...this.state,items:[],extra:[],screen:"first",voiceOf:{},speed:{},mode:{},setup:{a2e:false,hifly:false,talent:false}};}
  get host(){return bridge(this.mockAllowed());}get native(){return this.host?.digitalHuman;}get demo(){return !!this.host?.isMock&&!!this.native?.ui;}
  get canSetTraffic(){return !this.demo&&typeof this.native?.setTraffic==="function";}
  async act(work){if(this.busy){this.say("上一步还在做，稍等几秒");return;}const finish=beginButtonFeedback();let succeeded=false;this.busy=true;this.onChange();try{await work();succeeded=true;}catch(e){this.say(e.message||"这一步还没完成，请稍后再试");}finally{this.busy=false;this.onChange();finish(succeeded);}}
  say(text){super.say(this.a2eOpening?a2eOpeningText:text);if(this.a2eOpening)clearTimeout(this._toastT);}
  async openA2ePage(){if(this.a2eOpening)return this.say(a2eOpeningText);return this.act(async()=>{this.a2eOpening=true;this.say(a2eOpeningText);try{await this.call("openA2e");}finally{this.a2eOpening=false;}this.say("A2E 页面打开了");});}
  async call(method,input){
    if(method==="setTalent"){
      const talent=talentName(input?.talent);
      if(!talent)throw new Error(fillTalentHint);
      input={...input,talent};
    }
    if(!this.native?.[method])throw new Error("请在好麦里打开");
    const value=await this.native[method](input);await this.refresh();return value;
  }
  openExtra(kind){this.returnSheet=this.state.sheet;this.state.sheet=null;this.extra=kind;this.onChange();}
  closeExtra(){
    const scriptId=this.extra==="edit"&&this.returnSheet==="import"&&this.edit?.id;
    this.extra=null;this.state.sheet=this.returnSheet||null;this.returnSheet=null;this.onChange();
    if(scriptId)requestAnimationFrame(()=>scrollToImportScript(scriptId));
  }
  setPageActive(active){
    if(this.pageActive===active)return;
    this.pageActive=active;
    // 进页后的首次读取决定入口，工作台上已经发出去的旧读取不能抢先选页。
    if(active)this.refreshEpoch++;
    else{this.openedThisVisit=false;this.entryScreenPending=true;}
    if(this.started){this.schedulePoll();if(active&&!document.hidden)void this.refresh();}
  }
  private openOnFirstVisit(native, epoch){
    if(!this.pageActive || this.state.screen!=="first"){this.openedThisVisit=false;return;}
    if(this.openedThisVisit || !this.firstRun || this.firstRun.complete || !this.dto.a2e?.plugin?.paired || this.firstRun.read.state==="ok" || !native.openA2e)return;
    this.openedThisVisit=true;
    void Promise.resolve().then(()=>native.openA2e()).catch(error=>{
      if(!this.stopped && this.pageActive && epoch===this.refreshEpoch && error?.message)this.say(error.message);
    }).finally(()=>{if(!this.stopped && this.pageActive && epoch===this.refreshEpoch)void this.refresh();});
  }
  private schedulePoll(){clearInterval(this.timer);this.timer=null;if(this.started&&!document.hidden)this.timer=setInterval(()=>void this.requestRefresh(false),this.pageActive?30000:60000);}
  start(){
    if(this.started)return;this.started=true;this.stopped=false;this.refreshEpoch++;
    this.visibilityChanged=()=>{this.schedulePoll();if(document.hidden){clearTimeout(this.refreshTimer);this.refreshTimer=null;}else void this.refresh();};
    document.addEventListener("visibilitychange",this.visibilityChanged);this.schedulePoll();
    this.unlisten=this.host?.onEvent?.(e=>{if(e.type==="digital_human_updated")void this.requestRefresh(false);});
    if(!document.hidden)void this.refresh();
  }
  stop(){
    this.stopped=true;this.started=false;this.openedThisVisit=false;this.entryScreenPending=true;this.refreshEpoch++;this.cancelImportRead();clearTimeout(this.dragTimer);this.storageEpoch++;this.storageRead=null;
    clearInterval(this.timer);clearTimeout(this.refreshTimer);this.timer=this.refreshTimer=null;this.pendingRefresh=this.immediateRefresh=false;
    this.unlisten?.();this.unlisten=null;document.removeEventListener("visibilitychange",this.visibilityChanged);this.visibilityChanged=null;
    for(const resolve of this.refreshWaiters.splice(0))resolve();clearTimeout(this._toastT);
  }
  // Explicit actions bypass the one-second background limit, but still wait for their own fresh read.
  refresh(){return this.requestRefresh(true);}
  private requestRefresh(immediate){
    if(this.stopped)return Promise.resolve();this.pendingRefresh=true;this.immediateRefresh ||= immediate;
    if(document.hidden)return Promise.resolve();
    const done=immediate?new Promise(resolve=>this.refreshWaiters.push(resolve)):Promise.resolve();this.drainRefresh();return done;
  }
  private drainRefresh(){
    if(this.stopped||document.hidden||this.refreshing||!this.pendingRefresh)return;
    const delay=this.immediateRefresh?0:Math.max(0,1000-(performance.now()-this.lastRefreshAt));
    if(delay){if(!this.refreshTimer)this.refreshTimer=setTimeout(()=>{this.refreshTimer=null;this.drainRefresh();},delay);return;}
    clearTimeout(this.refreshTimer);this.refreshTimer=null;this.pendingRefresh=this.immediateRefresh=false;this.lastRefreshAt=performance.now();
    const epoch=this.refreshEpoch,waiters=this.refreshWaiters.splice(0);
    this.refreshing=Promise.resolve(); // A synchronous bridge event during getState must also join this read.
    this.refreshing=this.readState(epoch).finally(()=>{this.refreshing=null;for(const resolve of waiters)resolve();this.drainRefresh();});
  }
  private async readState(epoch){try{const native=this.native;if(!native)return;if(this.demo){this.names=undefined;this.state=native.ui.state;this.onCount(this.state.items.filter(i=>["queue","voice","hifly"].includes(i.st)).length);this.onChange();return;}
    const dto=await native.getState();if(this.stopped||epoch!==this.refreshEpoch)return;
    const minute=Math.floor(Date.now()/60000),unchanged=sameDigitalSnapshot(this.dtoSnapshot,dto);
    const entering=this.pageActive && this.entryScreenPending;
    if(unchanged&&minute===this.lastStateMinute&&!entering){this.openOnFirstVisit(native,epoch);return;}
    if(!unchanged)this.dtoSnapshot=captureDigitalSnapshot(dto);this.lastStateMinute=minute;
    this.firstRun=firstRunProgress(dto.a2e,this.firstRun);
    this.dto=dto;if(this.confirmOnly&&!dto.items.some(i=>i.documentEdited))this.confirmOnly=false;
    const talents=new Map((dto.talents||[]).map(t=>[t.talent,t]));this.names=[...new Set([...talents.keys(),...(this.currentAccount(dto)?.materials||[]).map(g=>g.name),...(dto.items||[]).map(i=>i.talent),...(this.document?.scripts||[]).map(i=>talentName(i.talent))])].filter(name=>talentName(name));
    const tasks=new Map((dto.hiflyTasks||[]).map(t=>[t.itemId,t]));this.state.items=(dto.items||[]).map(i=>({id:i.id,batchId:i.batchId,talent:i.talent,product:i.script.product,lead:i.script.lead,text:i.script.text,st:({queued:"queue",voicing:"voice",waiting_hifly:"hifly",hifly:"hifly",waiting_login:"hifly",handed:"done",folder:"done",failed:"fail"})[i.status],kind:i.audioId?"dl":"a2e",img:i.avatarThumbnail||"",dur:i.audio?.durationMs?`${Math.floor(i.audio.durationMs/60000)}:${String(Math.round(i.audio.durationMs%60000/1000)).padStart(2,"0")}`:"",at:time(i.updatedAt),handed:i.status==="handed",source:i,task:tasks.get(i.id)}));
    this.state.auto=dto.settings?.autoHandoff!==false;this.state.voiceOf=Object.fromEntries(this.names.map(n=>[n,talents.get(n)?.voiceName||this.voiceName(talents.get(n)?.voice)||"还没选声音"]));this.state.speed=Object.fromEntries(this.names.map(n=>[n,String(talents.get(n)?.speed||1)]));this.state.mode=Object.fromEntries(this.names.map(n=>[n,talents.get(n)?.avatarMode==="fixed"?"固定":"随机"]));
    const ready=["ready","limited"].includes(this.currentAccount(dto)?.status);
    this.state.setup={
      a2e:this.firstRun ? this.firstRun.complete : dto.a2e?.plugin?.paired===true,
      hifly:ready,
      talent:this.firstRun ? this.firstRun.complete && this.names.some(n=>!this.talentProblem(n)) : this.names.some(n=>!this.talentProblem(n)),
    };
    // 只在进页时按已有绑定选入口。本次引导中新对上的声音还要展示连线和“进去”按钮。
    if(this.state.items.length || (entering && dto.a2e?.firstRun && dto.talents?.some(t=>!!t.voice)))this.state.screen="work";
    if(entering)this.entryScreenPending=false;
    this.onCount(this.state.items.filter(i=>["queue","voice","hifly"].includes(i.st)).length);
    this.openOnFirstVisit(native,epoch);
    for(const account of dto.hiflyAccounts||[]){const previous=this.messages.get(account.id),notice=String(account.loginNoticeAt||0)+":"+account.loginMessage;if(account.loginMessage&&notice!==previous&&account.loginNoticeAt&&Date.now()-account.loginNoticeAt<120000)this.say(account.loginMessage);this.messages.set(account.id,notice);}
    this.onChange();
  }catch(e){if(!this.stopped&&epoch===this.refreshEpoch)this.say(e.message||"数字人状态还没读到，稍后会再看");}}
  voiceName(id){return this.dto?.a2e?.voices?.find(v=>v.id===id)?.name;}
  voices(){const list=[...(this.dto?.a2e?.voices||[]),...(this.dto?.talents||[]).filter(t=>t.voice).map(t=>({id:t.voice,name:t.voiceName||t.voice}))];return list.filter((v,i)=>list.findIndex(x=>x.id===v.id)===i);}
  ava(name){if(this.demo)return super.ava(name);return this.state.items.find(i=>i.talent===name&&i.img)?.img||"";}
  cancelImportRead(){this.importEpoch++;clearTimeout(this.importTimer);cancelAnimationFrame(this.importFrame);this.importRead=null;this.importCount=null;}
  showDocumentDrag(e){if(this.demo||![...e.dataTransfer.types].includes("Files")||[...e.dataTransfer.items].some(i=>/^(audio|video)\//.test(i.type)))return;this.dragDepth++;clearTimeout(this.dragTimer);this.docDragVisible=true;this.docDragLeaving=false;this.onChange();}
  hideDocumentDrag(e){if(e&&--this.dragDepth>0)return;this.dragDepth=0;this.docDragLeaving=true;this.onChange();clearTimeout(this.dragTimer);this.dragTimer=setTimeout(()=>{this.docDragVisible=false;this.docDragLeaving=false;this.onChange();},120);}
  animateImportCounts(value,epoch){
    const scripts=value.scripts.filter(s=>s.included),target=[scripts.length,new Set(scripts.map(s=>talentName(s.talent)).filter(Boolean)).size];this.importRevealDoc=value.id;
    if(matchMedia("(prefers-reduced-motion: reduce)").matches){this.importCount=target;return;}
    const start=performance.now();this.importCount=[0,0];const frame=now=>{if(this.stopped||epoch!==this.importEpoch)return;const progress=Math.min(1,(now-start)/360),ease=1-(1-progress)**3;this.importCount=target.map(n=>Math.round(n*ease));this.onChange();if(progress<1)this.importFrame=requestAnimationFrame(frame);};this.importFrame=requestAnimationFrame(frame);
  }
  async importDocument(files){
    if(this.demo)return this.call("importDocument",files?{droppedFiles:files}:undefined);
    const epoch=++this.importEpoch;clearTimeout(this.importTimer);cancelAnimationFrame(this.importFrame);this.importCount=null;
    this.importRead={status:"reading",name:files?.map(f=>f.name).filter(Boolean).join("、")||"文案文档",message:"正在读文档，认出达人和每一篇…"};this.setState({sheet:"import",imp:"reading"});
    const timer=this.importTimer=setTimeout(()=>{if(!this.stopped&&epoch===this.importEpoch&&this.importRead?.status==="reading"){this.importRead.message="文档比较大，再等一下";this.onChange();}},8000);
    const catalog=api("/library/product-names").catch(()=>null);
    try{
      if(!this.native?.importDocument)throw new Error("请在好麦里打开");const value=await this.native.importDocument(files?{droppedFiles:files}:undefined);
      if(this.stopped||epoch!==this.importEpoch)return;if(!value){this.importRead=null;this.setState({imp:"pick"});return;}
      this.document=value;this.copyProductMatcher=null;this.copyProductWarnings.clear();this.confirmedCopyProducts.clear();
      this.checkCopyProducts();
      void catalog.then(result=>{
        if(!result||this.stopped||epoch!==this.importEpoch)return;
        this.copyProductMatcher=createCopyProductMatcher(result.items);
        this.checkCopyProducts();this.onChange();
      });
      this.batchTraffic=false;this.trafficOverrides={};this.importRead=null;this.animateImportCounts(value,epoch);this.setState({sheet:"import",imp:"list"});void this.refresh();return value;
    }catch(error){if(!this.stopped&&epoch===this.importEpoch){this.importRead={...this.importRead,status:"error",message:error.message||"这份文档没能读出来，请重新选一下"};this.onChange();}}
    finally{clearTimeout(timer);}
  }
  async update(edits){
    this.document=await this.call("updateScripts",{importId:this.document.id,edits});
    cancelAnimationFrame(this.importFrame);this.importCount=null;
    this.checkCopyProducts();this.onChange();
  }
  private checkCopyProducts(){
    this.copyProductWarnings.clear();
    if(!this.document)return;
    for(const s of this.document.scripts){
      const confirmed=this.confirmedCopyProducts.get(s.id);
      if(confirmed&&confirmed.product===s.product&&confirmed.text===s.text)continue;
      this.confirmedCopyProducts.delete(s.id);
      if(!s.product?.trim())continue;
      // 11-29：别家原稿只改了抬头，牌子对不上比品类对不上更具体，先报牌子。只提醒，不拦“开始做”。
      const brand=!brandConfirmed(s.product,s.text)&&copyBrandMismatch(s.product,s.text);
      if(brand){this.copyProductWarnings.set(s.id,{text:copyBrandWarning(s.product,brand),brand:true});continue;}
      const mismatch=this.copyProductMatcher?.mismatch(s.product,s.text);
      if(mismatch)this.copyProductWarnings.set(s.id,{text:`第 ${s.ordinal} 篇抬头是 ${s.product}，正文讲的是 ${mismatch.product}（出现 ${mismatch.count} 次），请确认文案有没有放错`,brand:false});
    }
  }
  async attach(kind,files,itemId){if(!files?.length)return;const result=await this.call(kind==="video"?"attachVideo":"attachAudio",{itemId,droppedFiles:files});if(result?.unmatched?.length){this.audioAttachedCount=result.attachedItemIds?.length||0;this.audioOpen=null;this.audioChoices=result.unmatched.map(f=>({...f,itemId:""}));this.openExtra("audio");}}
  async preview(item){const value=await this.call("preview",{itemId:item.id});this.previewUrl=value.url;this.setState({sheet:"preview",pvId:item.id});}
  editScript(script,joint=""){this.edit={...script,joint,traffic:this.trafficOverrides[script.id]??this.batchTraffic};this.openExtra("edit");}
  reviewItem(item){this.edit={...item.script,itemId:item.id,traffic:!!item.traffic};this.openExtra("edit");}
  async chooseAvatar(talent){
    const name=talentName(talent);if(!name)return this.say(fillTalentHint);
    this.avatarTalent=name;this.avatarGroupOpen=false;this.openExtra("avatar");
  }
  currentAccount(dto=this.dto){return dto?.hiflyAccounts?.find(a=>a.id===dto.preferredAccountId);}
  setHiflyCount(v,n){const meta=v.metas?.find(m=>m.label==="飞影在做");if(meta)meta.n=String(n);if(v.stations?.[2])v.stations[2].n=String(n);}
  materials(talent){const account=this.currentAccount(),binding=this.dto?.talents?.find(t=>t.talent===talent);return {account,binding,groups:account?.materials||[],group:account?.materials?.find(g=>g.name===(binding?.avatarGroup||talent))};}
  talentProblem(talent){const {binding:b,group}=this.materials(talent),missing=[];if(!b?.voice)missing.push("还没选声音");if(!group)missing.push("飞影里没有叫这个名字的分组，点一下选");else if(!group.materials.some(m=>m.available&&!b?.excludedAvatars?.includes(m.name)&&(b?.avatarMode!=="fixed"||m.name===b.fixedAvatar)))missing.push("还没有可用的形象，点一下选");return missing.join("；");}
  private importTalentHint(name){
    const missing=this.talentProblem(name);
    if(!missing)return "";
    const voiceHint=!this.materials(name).binding?.voice && missingVoiceHint(name,this.firstRun);
    return voiceHint ? missing.replace("还没选声音",voiceHint) : name+"："+missing;
  }
  async readStorage(){
    if(this.storageRead)return this.storageRead;
    const epoch=this.storageEpoch;this.storageLoading=true;this.storageError="";this.onChange();
    return this.storageRead=(async()=>{
      try{if(!this.native?.getStorage)throw new Error("请在好麦里打开");const value=await this.native.getStorage();if(!this.stopped&&epoch===this.storageEpoch){this.storage=value||{audioBytes:0};this.storageLoaded=true;}}
      catch(error){if(!this.stopped&&epoch===this.storageEpoch)this.storageError="占用空间暂时没算出来，稍后再试";throw error;}
      finally{if(epoch===this.storageEpoch){this.storageRead=null;this.storageLoading=false;if(!this.stopped)this.onChange();}}
    })();
  }
  avatarVals(s){
    if(this.demo)return super.avatarVals(s);
    const talent=this.avatarTalent,{binding:b={},group,account}=this.materials(talent),list=group?.materials||[],usable=list.filter(m=>m.available),fixed=b.fixedAvatar,random=b.avatarMode!=="fixed",off=b.excludedAvatars||[];
    const set=value=>void this.act(()=>this.call("setTalent",{talent,accountId:account?.id,...(account?.space?{spaceId:account.space.id}:{}),...value}));
    return {title:(talent||"")+"的形象",accountLabel:account?((group?.name||"还没选分组")+" · "+account.name+(account.space?" · "+account.space.name:"")):"",group:group?.name||"",talent:b.avatarGroup||talent||"",sub:group?(group.name===talent?"飞影素材库里“"+group.name+"”这一组，名字对上了。换号以后也按名字对，不用重选":"飞影素材库里“"+group.name+"”这一组，你选过一次，这台电脑记住了"):"名字对不上，要你选一次是哪一组",groupText:group?group.name+" · "+list.length+" 个":"选一个分组",groupCls:group?"":"need",groupOpen:!!this.avatarGroupOpen,hasGroup:!!group,noGroup:!group&&!this.avatarGroupOpen,toggleGroup:()=>{this.avatarGroupOpen=!this.avatarGroupOpen;this.onChange();},groups:this.materials(talent).groups.map(g=>({name:g.name,note:g.materials.length+" 个形象"+(g.name===talent?" · 名字对上了":""),cls:g.name===group?.name?"on":"",go:()=>void this.act(async()=>{const first=g.materials.find(m=>m.available);if(!first)throw new Error("这个分组还没有能用的形象");await this.call("setTalent",{talent,accountId:account?.id,...(account?.space?{spaceId:account.space.id}:{}),avatarGroup:g.name,excludedAvatars:[],avatarMode:random?"random":"fixed",fixedAvatar:first.name});this.avatarGroupOpen=false;})})),modes:[{l:"随机挑",cls:random?"on":"",go:()=>set({avatarMode:"random"})},{l:"固定一个",cls:random?"":"on",go:()=>{const chosen=usable.find(m=>m.name===fixed)||usable[0];if(!chosen)return this.say("这个分组还没有能用的形象");set({avatarMode:"fixed",fixedAvatar:chosen.name});}}],hint:random?"勾着的会被随机挑到，点一下勾掉就不用":"只用选中的这一个，点别的就换",items:list.map(m=>{const on=m.available&&(random?!off.includes(m.name):fixed===m.name);return {name:m.name,img:m.thumbnail||"",noImage:!m.thumbnail,na:!m.available,on,cls:!m.available?"na off":random?(on?"on":"off"):(on?"on chosen":""),go:()=>{if(!m.available)return;if(!random)return set({avatarMode:"fixed",fixedAvatar:m.name});const next=off.includes(m.name)?off.filter(n=>n!==m.name):[...off,m.name];if(!usable.some(m=>!next.includes(m.name)))return this.say("至少要留一个能用的形象");set({avatarMode:"random",excludedAvatars:next});}};}),count:!group?"还没选分组":random?list.length+" 个里用 "+usable.filter(m=>!off.includes(m.name)).length+" 个":"固定用："+(usable.find(m=>m.name===fixed)?.name||"还没选")};
  }
  matchVals(s){
    if(this.demo)return super.matchVals(s);
    const eligible=file=>(this.dto?.items||[]).filter(i=>file.candidateIds.includes(i.id)&&!i.audioId&&["queued","failed","waiting_hifly"].includes(i.status)),left=this.audioChoices.filter(f=>!eligible(f).some(i=>i.id===f.itemId)).length;
    return {okN:this.audioAttachedCount||0,n:this.audioChoices.length+(this.audioAttachedCount||0),hasHint:left>0,hint:left?"还有 "+left+" 个没选":"",cls:left?"off":"",rows:this.audioChoices.map(f=>{const options=eligible(f),chosen=options.find(i=>i.id===f.itemId),seconds=Math.round((f.durationMs||0)/1000),duration=f.durationMs?Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0"):"导入时核对时长";return {file:f.filename,dur:duration+" · 文件名里看不出是哪一篇",pick:chosen?"第 "+chosen.script.ordinal+" 篇 · "+chosen.script.product:"选是哪一篇",cls:chosen?"":"need",isOpen:this.audioOpen===f.fileRef,open:()=>{this.audioOpen=this.audioOpen===f.fileRef?null:f.fileRef;this.onChange();},opts:options.filter(i=>!this.audioChoices.some(other=>other!==f&&other.itemId===i.id)).map(i=>({name:"第 "+i.script.ordinal+" 篇 · "+i.talent+" · "+i.script.product,note:i.script.lead,go:()=>{f.itemId=i.id;this.audioOpen=null;this.onChange();}}))};}),go:()=>{if(left)return;void this.act(async()=>{await this.call("attachAudio",{droppedFiles:[],mappings:this.audioChoices.map(({fileRef,itemId})=>({fileRef,itemId}))});this.closeExtra();});}};
  }
  editVals(s){
    if(this.demo){const v=super.editVals(s);return {...v,changeTalent:e=>this.setState({editTalent:e.target.value}),changeProduct:e=>{s.editDoc[0]=e.target.value;this.onChange();},changeText:e=>{this.demoEditedText=e.target.value;this.onChange();},text:this.demoEditedText??v.text};}
    const edit=this.edit||{},canSplit=!edit.itemId&&edit.issues?.some(i=>["long","marker"].includes(i.kind)&&!i.confirmed);
    const splitTip=edit.joint?"这篇可能并了两篇。把光标放到第二篇开头（“"+edit.joint+"”那一行），再点“从光标这里拆开”":"需要手动拆篇时，把光标放到第二篇开头，再点“从光标这里拆开”";
    const change=(key,e)=>{edit[key]=e.target.value;if(key==="text"){edit.cursor=e.target.selectionStart;edit.joint="";}this.onChange();};
    const item=edit.itemId?this.dto?.items.find(i=>i.id===edit.itemId):null,locked=!!edit.itemId&&(!item||item.trafficLocked||item.status==="handed");
    const traffic=trafficSwitch(locked?item?.traffic:edit.traffic,()=>{if(!locked){edit.traffic=!edit.traffic;this.onChange();}},locked||this.busy);
    const talent=(edit.talent||"").trim(),product=(edit.product||"").trim(),text=edit.text||"";
    const missing=[];
    if(!edit.itemId){
      if(!talent)missing.push("达人还没填");
      if(!edit.traffic&&!product)missing.push("产品还没填");
      if(!text.trim())missing.push("正文还没填");
    }
    const saveDisabled=locked||this.busy||missing.length>0;
    const tip=edit.itemId?(locked?"这篇已交出或正在登记":"这篇的流量开关只影响当前这篇")
      :missing.length?missing.join("，"):canSplit?splitTip:"达人、产品、正文都能改，改好点保存";
    const save=(splitAt?:number)=>{
      if(saveDisabled)return;
      return this.act(async()=>{
        if(edit.itemId){
          if(!!item.traffic!==edit.traffic)await this.call("setTraffic",{itemId:edit.itemId,traffic:edit.traffic});
        }else{
          await this.update([{scriptId:edit.id,talent,...(product?{product}:{}),text,...(splitAt?{splitAt}:{})}]);
          this.trafficOverrides[edit.id]=edit.traffic;
          if(splitAt){
            const index=this.document.scripts.findIndex(s=>s.id===edit.id);
            this.trafficOverrides[this.document.scripts[index+1].id]=edit.traffic;
          }
        }
        this.closeExtra();
      });
    };
    return {showTraffic:this.canSetTraffic,traffic,readOnly:!!edit.itemId,saveDisabled,saveCls:saveDisabled?"off":"",
      n:edit.ordinal||"",talent:edit.talent||"",product:edit.product||"",text,
      chars:Array.from(text).length+" 字",canSplit,tip,
      changeTalent:e=>change("talent",e),changeProduct:e=>change("product",e),changeText:e=>change("text",e),
      select:e=>{edit.cursor=e.currentTarget.selectionStart;},save:()=>save(),split:()=>{
        if(!canSplit||saveDisabled)return;
        if(!edit.cursor||edit.cursor>=text.length)return this.say("把光标放到要分开的两段中间");
        return save(edit.cursor);
      }};
  }
  removeReason(item){return item.removeBlockedReason||(item.status==="voicing"?"正在配音，等这一步做完再删":this.dto?.hiflyTasks?.some(t=>t.itemId===item.id&&t.status==="submitting")?"正在交飞影，稍等再删":"");}
  askRemove(itemIds,batchId){this.removal={itemIds,batchId};this.onChange();}
  removalVals(){
    if(!this.removal)return null;const {itemIds,batchId}=this.removal,items=(this.dto?.items||[]).filter(i=>batchId?i.batchId===batchId:itemIds.includes(i.id)),skipped=items.filter(i=>this.removeReason(i)),tasks=new Map((this.dto?.hiflyTasks||[]).map(t=>[t.itemId,t]));
    const done=i=>i.hasVideo||["handed","folder"].includes(i.status),remote=i=>{const task=tasks.get(i.id);return !done(i)&&!!(task?.submittedAt||task?.remoteId);},messages=[];
    if(!batchId){const item=items[0];if(item)messages.push(done(item)?"只从这页去掉。已交给剪辑的、文件夹里的视频都不受影响。":remote(item)?"飞影那边已经在做了。删除后好麦不再管它、不再下载，飞影里的任务不会取消。":"删除后这篇从这页去掉，不再配音、不再交飞影。");}
    else{messages.push("删除后这些篇从这页去掉，不再配音、不再交飞影。");if(items.some(remote))messages.push("飞影那边已经在做的不会取消。好麦不再管它、不再下载。");if(items.some(done))messages.push("已交给剪辑的、文件夹里的视频都不受影响。");}
    if(skipped.length)messages.push(batchId?"正在做的 "+skipped.length+" 篇做完后可以再删":this.removeReason(skipped[0]));
    return {title:batchId?"删除这一批 "+items.length+" 篇？":"删除这一篇？",messages,disabled:this.busy||!batchId&&!!skipped.length,close:()=>{this.removal=null;this.onChange();},confirm:()=>void this.act(async()=>{const result=await this.call("remove",batchId?{batchId}:{itemIds});this.removal=null;this.say(result?.skippedItemIds?.length?"已删除 "+result.removedItemIds.length+" 篇，正在做的 "+result.skippedItemIds.length+" 篇做完后可以再删":"已删除");})};
  }
  renderVals(){
    const v=super.renderVals();
    v.batchTraffic=trafficSwitch(this.batchTraffic,()=>{this.batchTraffic=!this.batchTraffic;this.trafficOverrides={};this.onChange();},this.busy||this.demo);
    v.showBatchTraffic=this.canSetTraffic;v.importAutoCls=this.batchTraffic?"off":v.autoCls;v.importAutoOn=!this.batchTraffic&&v.auto;
    v.storageSummary="现在占 "+v.storageText+"。交完剪辑 7 天后自动删，视频不删";v.closeAll=v.closeSheet;v.dragEnter=e=>this.showDocumentDrag(e);v.dragLeave=e=>this.hideDocumentDrag(e);v.allowDrop=e=>e.preventDefault();v.dropDocument=e=>{e.preventDefault();this.hideDocumentDrag();const files=[...e.dataTransfer.files];if(!files.length)return;void this.act(async()=>{if(files.length&&files.every(f=>/\.(mp3|wav|m4a)$/i.test(f.name)))return this.attach("audio",files);if(files.some(f=>/\.mp4$/i.test(f.name)))throw new Error("把视频拖到对应的那一篇上");return this.importDocument(files);});};v.showDemos=this.demo;const navIdentity=this.identity()||{};v.showPrototypeNav=this.demo&&!navIdentity.memberNav;v.showRealNav=!v.showPrototypeNav;v.memberNav=navIdentity.memberNav||memberNav("digital",route=>this.onNavigate(route==="workbench"?"home":route),true);v.homeNav=()=>this.onNavigate("home");v.submitNav=()=>this.onNavigate("submit");v.publishNav=()=>this.onNavigate("publish");v.hotNav=()=>this.onNavigate("hot");v.openFiles=e=>{if(e?.shiftKey&&!this.demo)void this.act(async()=>{this.developer=await this.call("developerSettings",{action:"get"});this.openExtra("developer");});};
    if(this.demo){if(this.state.card==="limit")this.setHiflyCount(v,this.state.items.concat(this.state.extra||[]).filter(i=>i.st==="hifly"&&!i.limited).length);Object.assign(v,{clock:"15:12",dateText:"10月26日 周日",groupName:"爆发组",userName:"同事3",hasUserAvatar:true,noUserAvatar:false,userAvatar:this.ava("安然"),openMe:()=>this.say("演示：我的账号"),openOutputFolder:v.openFolder,pastBatches:[{title:"昨天 13:20 · 10.25文案.docx",summary:"20 篇全部做好，已交给剪辑",openFolder:v.openFolder}]});Object.assign(v,navIdentity);v.unusedLines='没用上的行（不会念出来）：“10月27日口播文案（定稿）”';for(const g of v.impGroups||[])for(const r of g.rows){r.confirm=v.keepIt;r.keyDown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();r.edit(e);}};}return v;}
    if(v.isFirst && this.native && (!this.dto || (this.entryScreenPending && this.dto.a2e?.firstRun)))v.isFirst=false;
    const dto=this.dto||{items:[],batches:[],hiflyAccounts:[],talents:[],a2e:{}},run=(method,input)=>()=>void this.act(()=>this.call(method,input));
    const identity=this.identity()||{},now=new Date();v.memberNav=identity.memberNav||memberNav("digital",route=>this.onNavigate(route==="workbench"?"home":route),true);Object.assign(v,{clock:identity.clock||clockParts(now).join(":"),dateText:identity.dateText||dateText(now),groupName:identity.groupName||"",userName:identity.userName||"",userInitial:Array.from(identity.userName||"我")[0],userAvatar:identity.userAvatar||"",hasUserAvatar:!!identity.userAvatar,noUserAvatar:!identity.userAvatar,openMe:identity.openMe||(()=>{}),outputLocation:dto.settings?.outputDirectory?"数字人文件夹："+dto.settings.outputDirectory:"数字人文件夹",openOutputFolder:run("openFolder"),changeOutputFolder:run("setFolder",{purpose:"output"})});
    v.dhFolder=dto.settings?.outputDirectory||"还没选文件夹";v.storageText=(this.storage.audioBytes/1024/1024).toFixed(1)+" MB";v.storageSummary=(this.storageLoading?"正在算…":this.storageError||(!this.storageLoaded?"正在算…":"现在占 "+v.storageText+"。"))+"交完剪辑 7 天后自动删，视频不删";v.changeFolder=run("setFolder",{purpose:"output"});v.cleanup=()=>void this.act(async()=>{await this.call("cleanupCompleted");await this.readStorage();this.say("已交剪辑的音频清理好了，视频留在文件夹");});
    v.pickDoc=()=>{if(this.busy)return this.say("上一步还在做，稍等几秒");if(this.pickDocumentFiles)this.pickDocumentFiles();else void this.act(()=>this.importDocument());};v.openA2e=()=>void this.openA2ePage();v.openHifly=run("openHifly");v.openFolder=run("openFolder",this.state.pvId?{itemId:this.state.pvId}:undefined);v.openTalents=()=>{this.setState({sheet:"talents",voiceOpen:null});void this.readStorage().catch(e=>{if(!this.stopped)this.say(e.message||"占用空间暂时没算出来，稍后再试");});};v.toggleAuto=run("setAutoHandoff",!this.state.auto);v.addHifly=run("addHiflyAccount");v.rescan=()=>void this.act(async()=>{const a=this.currentAccount();if(!a)throw new Error("请先登录要用的飞影号");await this.call("refreshMaterials",{accountId:a.id});this.say("素材库扫好了");});
    const account=this.currentAccount(dto),taskByItem=new Map((dto.hiflyTasks||[]).map(t=>[t.itemId,t]));
    const submitted=t=>!!(t.submittedAt||t.remoteId||t.firstSubmittedAt&&t.uncertainRetries>0),pendingFor=a=>(dto.hiflyTasks||[]).filter(t=>t.accountId===a?.id&&submitted(t)&&!["done","failed"].includes(t.status));
    const waiting=dto.items.filter(i=>i.status==="waiting_hifly"&&(!taskByItem.get(i.id)||taskByItem.get(i.id).status==="queued"&&!submitted(taskByItem.get(i.id))));
    const nHifly=(dto.hiflyTasks||[]).filter(t=>submitted(t)&&!["done","failed"].includes(t.status)).length;
    this.setHiflyCount(v,nHifly);
    const loginAccount=[account,...dto.hiflyAccounts.filter(a=>a.id!==account?.id&&pendingFor(a).length)].find(a=>a&&["wrong","login","verification"].includes(a.status)),warning=account?.warning||(dto.hiflyBatchWarnings||[]).find(w=>account&&w.includes(account.name));
    const originalItems=this.state.items,all=this.confirmOnly?originalItems.filter(i=>i.source.documentEdited):originalItems,ordered=[...(dto.batches||[])].filter(b=>all.some(i=>i.batchId===b.id)).filter(b=>!this.confirmOnly||all.some(i=>i.batchId===b.id)).sort((a,b)=>b.createdAt-a.createdAt),newest=ordered[0]?.id,expanded=ordered.filter(b=>this.state.tab!=="all"||b.id===newest||all.some(i=>i.batchId===b.id&&(i.id===this.focusItemId||!["handed","folder"].includes(i.source.status)||i.source.documentEdited)));
    const readyCount=originalItems.filter(i=>i.source.traffic&&i.handed).length;
    if(originalItems.some(i=>i.source.traffic))v.flowTail="按每篇选的用途处理";
    if(readyCount){const editedCount=originalItems.filter(i=>!i.source.traffic&&i.handed).length;v.headSoft=editedCount+" 条已交剪辑 · "+readyCount+" 条已放进可以发";v.stations[3].n=String(editedCount);}
    v.pastBatches=this.confirmOnly?[]:ordered.filter(b=>!expanded.includes(b)&&b.createdAt>=Date.now()-7*86400000).map(b=>{const items=all.filter(i=>i.batchId===b.id),handed=items.filter(i=>i.source.status==="handed"),published=handed.filter(i=>i.source.traffic).length,editing=handed.length-published,folder=items.length-handed.length;return {id:b.id,traffic:b.traffic||items.some(i=>i.source.traffic),title:batchDay.format(new Date(b.createdAt))+" "+time(b.createdAt)+" · "+(b.name||"文案"),summary:published?[published+" 篇已放进可以发",...(editing?[editing+" 篇已交剪辑"]:[]),...(folder?[folder+" 篇在文件夹里"]:[])].join("，"):folder?items.length+" 篇已做好，"+editing+" 篇已交剪辑，"+folder+" 篇在文件夹里":items.length+" 篇全部做好，已交给剪辑",remove:()=>this.askRemove(undefined,b.id),openFolder:run("openFolder",{batchId:b.id})};});
    v.batches=expanded.map(batch=>{this.state.items=all.filter(i=>i.batchId===batch.id);const rendered=super.renderVals();this.state.items=originalItems;return {id:batch.id,traffic:batch.traffic||all.some(i=>i.batchId===batch.id&&i.source.traffic),title:time(batch.createdAt)+" · "+(batch.name||"文案"),sub:all.filter(i=>i.batchId===batch.id).length+" 篇",remove:()=>this.askRemove(undefined,batch.id),openFolder:run("openFolder",{batchId:batch.id}),groups:rendered.batches.flatMap(b=>b.groups),empty:false};});
    for(const batch of v.batches)for(const group of batch.groups)for(const row of group.rows){const item=all.find(i=>i.id===row.id),source=item.source,task=taskByItem.get(item.id);row.label=source.label;row.sub=source.traffic&&source.status==="handed"?"":source.message;row.randomAvatar=source.avatarPick==="random";if(row.randomAvatar)row.thLabel="到飞影时随机挑一个形象";row.drop=e=>{e.preventDefault();e.stopPropagation();const files=[...e.dataTransfer.files];this.hideDocumentDrag();if(files.length&&files.every(f=>!/[.](mp3|wav|m4a|mp4)$/i.test(f.name))){void this.act(()=>this.importDocument(files));return;}const video=files.some(f=>/\.mp4$/i.test(f.name));void this.act(()=>this.attach(video?"video":"audio",files,item.id));};row.open=()=>void this.act(()=>this.preview(item));
      if(source.status==="waiting_login"){row.spin=false;row.pillCls="";row.subCls="warn";}if(source.documentEdited){row.tick=false;row.pillCls="";row.subCls="warn";}const stage=source.status==="handed"?4:source.hasVideo?3:task?.status==="download"?2:source.audioId?1:0;row.track=["配音","飞影","下载",source.traffic?"可以发":"剪辑"].map((l,i)=>({l,cls:i<stage?"done":source.status==="failed"&&i===stage?"bad":((source.status==="voicing"&&i===0)||(source.status==="hifly"&&i===stage))?"now":""}));if(source.status==="waiting_hifly"&&account?.status==="limited"&&!submitted(task||{})){row.label="等着交飞影";row.sub="飞影满了 · 有空位自动交";row.spin=false;row.pillCls="";row.subCls="";row.track[1].cls="";}row.trackLabel=row.track.map(t=>t.l+({done:"好了",now:"在做",bad:"没成"}[t.cls]||"没到")).join("，");
      if(source.status==="queued"||source.status==="waiting_hifly")row.acts=[];else if(source.status==="failed")row.acts=[{label:"再试一次",cls:"bs sm",go:run("retry",{itemIds:[item.id]})},{label:source.audioId?"去飞影下载后拖进来":"自己配好拖进来",cls:"link sm",go:()=>{if(source.audioId)void this.act(()=>this.call("openHifly",{accountId:task?.accountId}));this.pickMedia?.(source.audioId?"video":"audio",item.id);}}];else if(source.hasVideo)row.acts=[{label:"看看",cls:"bs sm",go:row.open},...(source.status==="folder"&&(!source.traffic||source.documentEdited)?[{label:source.traffic?"用改过的文案登记":"交给剪辑",cls:"bp sm",go:source.traffic?run("handToEditing",{itemIds:[item.id]}):()=>this.confirmBrand([{label:item.product,product:item.product,text:item.text}],run("handToEditing",{itemIds:[item.id]}))}]:[])];else row.acts=[];
      if(source.status==="failed"&&source.errorCode==="review-required"){
        row.acts[0].label="再接原结果";
        const reason=(source.message||"").replace(/。可以再接原结果，或把音频拖进(?:来|这篇)。?$/u,"").replace(/。$/u,"");
        row.sub=(reason?reason+"。":"")+"自己核对后，可以把音频拖进这一篇。";
      }
      // Same login action as the existing notice, placed on the affected row.
      // Never fall back to another account when the task binding is unavailable.
      if(source.status==="waiting_login"&&dto.hiflyAccounts.some(a=>a.id===task?.accountId))row.acts=[{label:"去登录（复制二维码）",cls:"bs sm",go:run("openHifly",{accountId:task.accountId,login:true})}];
      if(task&&["uncertain","failed"].includes(task.status)){
        row.subCls="hifly-receipt";
        row.sub=(task.status==="uncertain"?"已点飞影提交：":"飞影任务：")+task.name+"，"+(task.message||source.message||"正在等飞影列表出现").replace(/^已(?:点飞影提交|交飞影)：[^，]+，/u,"");
        if(dto.hiflyAccounts.some(a=>a.id===task.accountId))row.acts.unshift({label:"打开飞影看看",cls:"bs sm",go:run("openHifly",{accountId:task.accountId})});
      }
      if(this.canSetTraffic)row.acts.push({label:"核对",cls:"link sm",go:()=>this.reviewItem(source)});
      const removeReason=this.removeReason(source);row.acts.push({label:"删除",cls:"ghost",disabled:!!removeReason,title:removeReason,go:()=>this.askRemove([item.id])});
      // 11-29：已经交出去在做的，也在这一篇下面提醒（流量视频不挂车，不提）。
      const brand=!source.traffic&&copyBrandMismatch(item.product,item.text);
      row.brandNote=brand?copyBrandWarning(item.product,brand):"";
    }
    if(originalItems.some(i=>i.source.traffic)&&v.cardTitle==="不用管，做好会自己交")v.cardSub="好麦开着、电脑别睡。成片会自动下载，流量视频登记到工作台“可以发”。";
    const required=dto.downloadGuard?.blocked?{title:dto.downloadGuard.message,sub:"下载先停下了，更新好麦以后再接着下。也可以去飞影下载后拖到对应那一篇。",acts:[]}:dto.items.some(i=>i.documentEdited)?{title:dto.items.filter(i=>i.documentEdited).length+" 篇文案在文件夹里改过了",sub:dto.items.some(i=>i.documentEdited&&i.traffic)?"请核对改过的文案，再按用途交出":"确认用改过的文案就点交给剪辑",acts:[{label:this.confirmOnly?"看全部":"只看要确认的",cls:"solid",go:()=>{this.confirmOnly=!this.confirmOnly;this.setState({tab:"all"});}}]}:
      dto.a2e?.blocked?{title:dto.a2e.blocked.message,sub:"其他已经交给飞影的片子照常查进度和下载",acts:[
        ...(["login-required","verification-required","account-busy"].includes(dto.a2e.blocked.code)?[]:[{label:"再试一次",cls:"solid",go:run("retry",{itemIds:[]})}]),
        {label:"看 A2E 页面",cls:"",go:v.openA2e}]}:
      dto.a2e?.workerMessage||dto.hiflyWorkerMessage||dto.pipelineWorkerMessage?{title:dto.a2e.workerMessage||dto.hiflyWorkerMessage||dto.pipelineWorkerMessage,sub:"检查本机磁盘后再试",acts:[]}:
      !account?{title:"飞影还没登录",sub:"先登录一个飞影号，配好的音频就能接着交",acts:[{label:"登录飞影",cls:"solid",go:v.addHifly}]}:loginAccount?(()=>{const a=loginAccount,n=pendingFor(a).length;return {title:a.status==="login"?"飞影号「"+a.name+"」掉登录了":a.message,sub:a.status==="wrong"?"交在「"+a.name+"」上的 "+n+" 条照样在做。要取回，请用当初登「"+a.name+"」的同一个微信或手机号重新登录；不用原来的号了，就点右边，新的交到刚登上的号。":"交在这个号上的 "+n+" 条飞影照样在做，你登录后自动下载、交剪辑。"+(a.id===account.id?"还没交的先排着，登好接着交。":"交新的照常用当前号，旧条等这个号登录后自动下载。"),rows:[{name:"等它登录 "+n+" 条",sub:(a.lostAt?time(a.lostAt)+" 掉的":"登好后自动接上"),subCls:"warn",right:a.name},{name:"还没交的",sub:a.id===account.id?"先排着，登好接着交":"交新的照常用"+account.name,right:a.id===account.id?"不换号":"当前号接着交"}],acts:[{label:"去登录（复制二维码）",cls:"solid",go:run("openHifly",{accountId:a.id,login:true})},...(a.status==="wrong"?[{label:"就用这个号接着交没交的",cls:"",go:run("useHiflyAccount",{accountId:a.id,acceptCurrentIdentity:true})}]:[{label:"知道了",cls:"",go:()=>this.say("好，登录前这几条先等着，别的照常做")}])]};})():
      ["team","watermark","mode"].includes(account?.status)?{title:account.name+" · "+(account.space?.name||"个人空间")+" · "+account.message,sub:account.status==="team"?"请点回飞影首页选团队，选好会自动接着交":account.status==="mode"?"请在飞影高级设置里检查暗黑模式，再点“我查过了，接着交”。没交的先排着，已交任务照常查和下载":"没交的先排着。切到好麦团队或开会员后会接着交，已交任务照常查和下载",acts:[{label:"打开飞影",cls:"solid",go:run("openHifly",{accountId:account.id})},...(account.status==="mode"?[{label:"我查过了，接着交",cls:"",go:run("resumeHiflyAccount",{accountId:account.id})}]:[])]}:
      account?.status==="limited"?{title:account.capacityWait?.notifiedAt?"飞影 3 小时没腾出位置，去飞影网页看一眼":"飞影满了，好麦在等空位",sub:"飞影做完一条就腾一个位。好麦每 5 分钟看一次，有空位马上接着交，交完为止。",head:"好麦在做",tag:"电脑别关",normal:true,rows:[{name:"已经交上",sub:"飞影在做",right:pendingFor(account).length+" 条"},{name:"排着等空位",sub:"按文档顺序，一条一条交",right:waiting.length+" 篇"},{name:"上次看",sub:account.capacityWait?.lastCheckedAt?time(account.capacityWait.lastCheckedAt)+" · 还满着":"正在看作品列表",right:"5 分钟后再看"}],acts:[...(account.capacityWait?.notifiedAt?[{label:"打开飞影窗口",cls:"solid",go:run("openHifly",{accountId:account.id})}]:[]),{label:"拖文档进来",cls:account.capacityWait?.notifiedAt?"":"solid",go:v.openImport},{label:"达人和账号",cls:"",go:v.openTalents}]}:
      warning?{title:warning,sub:"飞影的登录 7 天到期。趁组长在，现在扫一下，今晚半夜出的片子才能自动下载。",head:"提前说一声",tag:"飞影",rows:[{name:account.name,sub:"交新的都用它",right:"正在用"}],acts:[{label:"复制二维码发组长",cls:"solid",go:run("openHifly",{accountId:account.id,login:true})},{label:"等会儿",cls:"",go:()=>this.say("好，记得在到期前重新登录")}]}:null;
    v.cardRows=[];v.hasCardRows=false;if(required){v.cardTitle=required.title;v.cardSub=required.sub;v.cardActs=required.acts;v.cardHead=required.head||"需要你";v.cardTag=required.tag||"";v.cardCls=required.normal?"":"alert";v.cardHeadCls=required.normal?"":"warn";v.cardRows=(required.rows||[]).map(r=>({...r,subCls:r.subCls||"",hasBtn:false,noBtn:true}));v.hasCardRows=v.cardRows.length>0;}else if(v.cardTitle?.includes("没做成")){v.cardActs=[{label:"只看没做成的",go:()=>this.setState({tab:"fail"})}];}
    v.stations[2].hasHiflyAction=true;v.stations[2].openHifly=v.openHifly;v.stations[2].accountLabel=account?"飞影号："+account.name:"";v.stations[2].spaceLabel=account?(account.space?.id?"团队空间："+account.space.name:"个人空间"):"";v.stations[1].hasA2eAction=true;v.stations[1].openA2e=v.openA2e;v.stations[0].s=dto.batches.length+" 份";v.stations[1].s=dto.a2e?.blocked?"等你处理":"一篇一篇配";v.stations[2].s=account?.status==="limited"?"满了，等空位":["login","wrong","verification"].includes(account?.status)?"等你登录":account?"几个小时":"先登录飞影";
    v.steps=v.steps.map(step=>({...step,title:step.k==="a2e"?"A2E：装插件":step.title,tag:step.k==="a2e"?(this.state.setup.a2e?"插件装好了 · ":"")+(dto.a2e?.message||"插件还没连上"):step.k==="hifly"?(account?.message||"还没登录"):(this.names.length?"声音和形象在这里选":"先拖进一份文档"),why:step.k==="a2e"?"好麦会在 Chrome 最左边开一个固定的 A2E 标签，配音靠它，别关。关了也没事，有活会自己再开":step.k==="hifly"?this.state.setup.hifly?"交新的都用这个号。交满了好麦自己等空位，不用换号":"好麦弹出飞影窗口，你在里面扫码或填验证码登录":"按达人名字对上声音和形象，这台电脑记住",ops:step.k==="a2e"?this.state.setup.a2e?[]:[{label:this.state.howOpen?"再打开一次":"装插件",cls:"solid",go:()=>void this.act(async()=>{await this.call("installA2ePlugin");this.setState({howOpen:true});})}]:step.k==="hifly"?this.state.setup.hifly?[]:[{label:"登录飞影",cls:"solid",go:v.addHifly}]:[{label:this.names.length?"去选":"选文档",cls:"solid",go:this.names.length?v.openTalents:v.openImport}],showOps:true}));
    const binding=name=>dto.talents.find(t=>t.talent===name),chooseVoice=(name,voice)=>void this.act(async()=>{await this.call("setTalent",{talent:name,voice:voice.id});this.setState({voiceOpen:null});});
    v.talentRows=this.names.map(name=>({name,ava:this.ava(name),voice:this.state.voiceOf[name],voiceOpen:this.state.voiceOpen===name,sub:this.talentProblem(name)||"这台电脑记住了",openVoice:()=>this.setState({voiceOpen:this.state.voiceOpen===name?null:name}),voices:this.voices().map(voice=>({name:voice.name,note:binding(name)?.voice===voice.id?"正在用":"",pick:()=>chooseVoice(name,voice)})),speeds:[.9,1,1.1].map(speed=>({l:speed.toFixed(1)+" 倍",cls:(binding(name)?.speed||1)===speed?"on":"",go:run("setTalent",{talent:name,speed})})),avatarText:this.materials(name).group?(binding(name)?.avatarGroup||name)+" · "+this.materials(name).group.materials.length+" 个"+(binding(name)?.avatarMode==="fixed"?"固定一个":"随机挑"):"选一个分组",openAvatar:()=>void this.chooseAvatar(name)}));
    v.hiflyRows=[...(account?[account]:[]),...dto.hiflyAccounts.filter(a=>a.id!==account?.id)].map(a=>{
      const current=a.id===account?.id,status=({ready:"能交",limited:"满了，等空位",login:"要登录",wrong:"登录的不是原来的号",verification:"要验证",team:"要选团队",watermark:"不是会员（有水印）",mode:"用不了暗黑模式（会扣积分）"})[a.status]||a.message;
      return {name:a.name+" · "+(a.space?.name||"个人空间")+" · "+status,sub:(current?"正在用":"")+(pendingFor(a).length?(current?" · ":"")+"上面还有 "+pendingFor(a).length+" 条在做，做好自动下载":""),subCls:["login","wrong","verification","team","watermark","mode"].includes(a.status)||current&&warning?"warn":"",open:run("openHifly",{accountId:a.id}),canUse:!current&&["ready","limited","watermark","mode","team"].includes(a.status),use:run("useHiflyAccount",{accountId:a.id}),needsLogin:["login","verification"].includes(a.status),login:run("openHifly",{accountId:a.id,login:true}),canAcceptWrong:a.status==="wrong",acceptWrong:run("useHiflyAccount",{accountId:a.id,acceptCurrentIdentity:true}),canResumeMode:a.status==="mode",resumeMode:run("resumeHiflyAccount",{accountId:a.id})};
    });v.a2eName="A2E · 你的 Chrome";v.a2eSub=dto.a2e?.message||"插件还没连上";v.a2eSubCls=dto.a2e?.free?"":"warn";
    const scripts=this.document?.scripts?.filter(s=>s.included)||[];
    const groupNames=[...new Set(scripts.map(s=>talentName(s.talent)))];
    v.impTitle=this.document?.name||"拖文档进来";v.impSub="认出 "+scripts.length+" 篇 · "+groupNames.filter(Boolean).length+" 个达人。看一眼对不对，再开始";v.unusedLines="没用上的行（不会念出来）："+(this.document?.ignoredLines?.map(l=>l.text).join("；")||"没有");
    const joints=digitalImportJoints(scripts);
    const reviews=scripts.map(script=>{
      const issues=digitalImportIssues(script,this.trafficOverrides[script.id]??this.batchTraffic);
      const joint=joints.get(script.id)||"",name=talentName(script.talent);
      const notes=digitalImportNotes(issues,joint,!name);
      return {script,issues,joint,name,notes};
    });
    v.impGroups=groupNames.map(name=>{
      const groupReviews=reviews.filter(r=>r.name===name);
      const rows=groupReviews.map(({script:s,issues,joint,notes})=>{
        const edit=e=>{e?.stopPropagation();this.editScript(s,joint);};
        return {id:s.id,anchor:"digital-import-"+s.id,n:String(s.ordinal),product:s.product,lead:s.lead,chars:(s.characters??s.chars??Array.from(s.text).length)+" 字",
          issue:notes.reason,additionalIssue:notes.additionalReason,needsEdit:notes.needsEdit,isLong:!!joint,joint,
          confirmOnly:notes.needsConfirm&&!joint,cls:issues.length?"long":"",
          confirm:()=>void this.act(()=>this.update([{scriptId:s.id,confirm:true}])),edit,
          keyDown:e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();edit();}},
          remove:()=>void this.act(()=>this.update([{scriptId:s.id,included:false}])),hasEdits:true};
      });
      return {name,missingTalent:!name,ava:this.ava(name),count:rows.length+" 篇",rows,
        voice:name?(this.state.voiceOf[name]||"还没选声音"):"先填达人",voiceCls:name&&!binding(name)?.voice?"need":"",
        voiceOpen:!!name&&this.state.voiceOpen===name,
        openVoice:()=>name?this.setState({voiceOpen:this.state.voiceOpen===name?null:name}):this.say(fillTalentHint),
        avatar:!name?"先填达人":this.materials(name).group?(binding(name)?.avatarGroup||name)+" · "+(binding(name)?.avatarMode==="fixed"?"固定一个":"随机挑"):"选一个分组",
        openAvatar:()=>this.chooseAvatar(name)};
    });
    v.voices=this.voices().map(voice=>({name:voice.name,note:"",pick:()=>chooseVoice(this.state.voiceOpen,voice)}));
    if(this.importCount&&this.importRevealDoc===this.document?.id)v.impSub="认出 "+this.importCount[0]+" 篇 · "+this.importCount[1]+" 个达人。看一眼对不对，再开始";v.impReading=this.importRead?.status==="reading";v.impReadFailed=this.importRead?.status==="error";if(this.importRead){v.impPick=false;v.impList=false;v.impTitle=v.impReading?"正在读文档":"文档没读出来";v.impSub=v.impReading?this.importRead.message:"可以重新选这份文档";v.importFilename=this.importRead.name;v.importReadMessage=this.importRead.message;}const scriptsById=new Map(scripts.map(s=>[s.id,s]));
    for(const g of v.impGroups)for(const r of g.rows){
      const warning=this.copyProductWarnings.get(r.id);
      r.productWarning=warning?.text||"";r.productFix=!!warning?.brand;r.productOk=warning?.brand?"确认没错":"文案没放错";
      if(r.productWarning){
        if(!r.cls)r.cls="long";
        r.confirmProduct=()=>{
          const {product,text}=scriptsById.get(r.id);
          this.confirmedCopyProducts.set(r.id,{product,text});if(warning?.brand)markBrandConfirmed([{product,text}]);
          this.copyProductWarnings.delete(r.id);this.onChange();
        };
      }
      if(this.importRevealDoc===this.document?.id)r.cls+=" doc-enter";
      r.delay=Math.max(0,Number(r.n)-1)*40+"ms";
    }
    const problems=reviews.filter(r=>r.issues.length);
    if(problems.length){
      const {script,notes,joint}=problems.find(r=>!r.name)||problems[0];
      v.impHint=problems.length===1?"第 "+script.ordinal+" 篇："+notes.reason
        :"有 "+problems.length+" 篇要你看一眼，先看第 "+script.ordinal+" 篇";
      v.openImportProblem=()=>{
        scrollToImportScript(script.id);
        this.editScript(script,joint);
      };
    }else{
      v.impHint=v.impGroups.map(g=>this.importTalentHint(g.name)).filter(Boolean).join("；");
    }
    v.impHasHint=!!v.impHint;
    v.startDisabled=v.impHasHint||!scripts.length||this.busy;
    v.startCls=v.startDisabled?"off":"";
    v.startText="开始做 "+scripts.length+" 条";
    v.startAll=()=>{
      if(v.startDisabled)return;
      this.confirmBrand(scripts.map(s=>({label:"第 "+s.ordinal+" 篇 · "+s.talent,product:s.product,text:s.text})),()=>void this.act(async()=>{
        const trafficOverrides=Object.fromEntries(scripts.filter(s=>this.trafficOverrides[s.id]!==undefined&&this.trafficOverrides[s.id]!==this.batchTraffic).map(s=>[s.id,this.trafficOverrides[s.id]]));
        await this.call("start",{importId:this.document.id,scriptIds:scripts.map(s=>s.id),...(this.batchTraffic?{traffic:true}:{}),...(Object.keys(trafficOverrides).length?{trafficOverrides}:{})});
        this.setState({sheet:null,screen:"work"});
      }));
    };
    const progress=this.firstRun;
    if(progress){
      const act=(action: GuideAction)=>{
        const method=action==="extensions" ? "installA2ePlugin" : action==="again" && typeof this.native?.refreshVoices==="function" ? "refreshVoices" : "openA2e";
        void this.act(()=>this.call(method));
      };
      const image=name=>this.ava(name) || this.materials(name).group?.materials.find(m=>m.available && m.thumbnail)?.thumbnail || "";
      if(v.isFirst){
        v.themeClass+=" a2e-guide";
        const fly=v.steps.find(step=>step.k==="hifly");
        v.firstRun={
          progress,group:v.groupName, hiflyReady:this.state.setup.hifly, hiflyName:account?.name, hiflyTag:fly.tag, hiflyHelp:fly.why,
          talentReady:this.state.setup.talent, talents:this.names.map(name=>({name,image:image(name),voice:binding(name)?.voice ? this.state.voiceOf[name] : undefined})),
          act, loginHifly:v.addHifly, pickTalents:this.names.length ? v.openTalents : v.openImport, enter:()=>this.setState({screen:"work"}),
          installLabel:this.state.howOpen ? "再打开一次" : "装插件",
          install:()=>void this.act(async()=>{await this.call("installA2ePlugin");this.setState({howOpen:true});}),
          checkInstall:()=>void this.act(async()=>{
            await this.refresh();
            if(!this.dto?.a2e?.plugin?.paired){
              this.say("还没检测到 A2E 助手，请先在 Chrome 扩展页拖入“A2E插件”文件夹");
            }
          }),
        };
      }
      if(["reading","waiting-login","empty","ok"].includes(progress.read.state)){
        for(const row of [...v.talentRows,...v.impGroups]){
          if(row.missingTalent)continue;
          row.voicePicker={progress, selected:binding(row.name)?.voice, label:row.voice, open:row.voiceOpen,
            options:progress.voices, toggle:row.openVoice, pick:voice=>chooseVoice(row.name,voice), act};
          row.ava=image(row.name);
        }
        v.showFirstRunImport=v.isImport && v.impList;
        if(v.showFirstRunImport || v.isTalents)v.themeClass+=" a2e-picker";
        if(v.showFirstRunImport){
          v.isImport=false;
          v.impSub=v.impSub.replace("，再开始","，就可以开始");
          v.hasIgnoredLines=!!this.document?.ignoredLines?.length;
          for(const group of v.impGroups)group.avatarText=v.talentRows.find(t=>t.name===group.name)?.avatarText || group.avatar;
        }
      }
    }
    v.isAvatar=this.extra==="avatar";v.av=this.avatarVals(this.state);v.closeAvatar=()=>this.closeExtra();v.isMatch=this.extra==="audio";v.mt=this.matchVals(this.state);if(v.isMatch)v.closeSheet=()=>this.closeExtra();v.isEdit=this.extra==="edit";v.ed=this.editVals(this.state);v.closeEdit=()=>this.closeExtra();v.splitIt=v.ed.split;for(const tab of v.tabs){const go=tab.go;tab.go=()=>{this.confirmOnly=false;go();};}
    const previewItem=all.find(i=>i.id===this.state.pvId);if(previewItem){v.pv.video=this.previewUrl||"";v.pv.hand=()=>this.confirmBrand([{label:previewItem.product,product:previewItem.product,text:previewItem.text}],run("handToEditing",{itemIds:[previewItem.id]}));v.pv.canHand=previewItem.source.status==="folder"&&!previewItem.source.traffic;if(previewItem.source.traffic)v.pv.state=previewItem.source.message;v.copyText=()=>void this.act(async()=>{await copyText(previewItem.text);this.say("文案复制好了");});}if(this.state.sheet==="import"){const close=v.closeSheet;v.closeSheet=()=>{this.cancelImportRead();close();};v.closeAll=v.closeSheet;}return v;
  }
}
