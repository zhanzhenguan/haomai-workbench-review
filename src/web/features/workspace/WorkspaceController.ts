// @ts-nocheck
import {EditingReceiptAction} from '../editing/EditingReceiptAction';
import {editingQueueBadge} from '../../../shared/editing/editing-queue';
import {qihaoScheduleMode,type QihaoPreparation} from '../../../shared/core/qihao';
import {PollTimeoutNotice} from '../../utils/poll-timeout';
import {withWebUpload} from '../../utils/build-refresh';
import {WorkspaceLabelCache} from '../../utils/workspace-label-cache';
import {WorkspaceFilterEmpty,WorkspaceFilters,WorkspaceTitleMatch} from '../publish/WorkspaceFilters';
import {WorkspaceFilterCache,clearWorkspaceSelection,emptyWorkspaceFilter,filteredWorkspaceDates,
  isWorkspaceFilterActive,isWorkspaceFilterTab,readWorkspaceFilter,sameWorkspaceFilter,saveWorkspaceFilter,workspaceFilterTabs,
  workspaceSource,workspaceSources,type WorkspaceFilter} from '../../utils/workspace-filter';
import {loadWorkspaceIntros,publishIntro,renderWorkspaceIntros} from './workspace-intros';
import {introError} from '../../../shared/intro';
import {startTransition,createElement} from 'react';
import {flushSync} from 'react-dom';
import {ReturnedTop,ReturnedList} from '../overview/ReturnedLook';
import {isClearedVideoReturn,missingVideoDeliveryReason,oldHostClearedVideoMessage} from '../../../shared/queue-reason';
// Main v37 supplies presentation; this adapter replaces example mutations with API/bridge operations.
import { MainUiController } from "../../generated/MainUiController";
import { isProductLink } from "../../../shared/workspace/product-link";
import type {FolderRegistrationSkip, FolderSkipStatus} from "../../../shared/workspace/workspace";
import type {PublishDraft,PublishDraftPatch} from '../../../shared/publish/publish-draft';
import {sameProduct,createProductMatcher} from '../../../shared/product-names';
import {copyBrandMismatch,copyBrandWarning} from '../../../shared/workspace/copy-brand-mismatch';
import {brandConfirmRows} from '../../utils/brand-confirm';
import {
  api,
  clockParts,
  dateText,
  copyText,
  invalidateSession,
} from "../../utils/api";
import { bridge, qihaoPreparationBridge } from "../../utils/bridge";
import {readPublicationBatches, publishReplyWithin, refreshPublicationRun, publicationNeedsCheck, publishedTimeText, publicationLoginReason, publicationBridgeRecord, canRetryPublication, publicationFailureSubtitle} from '../../utils/publish-capture';
import {publishNeedsReimport} from '../../../shared/publish-failure';
import {publishScheduleRange,publishScheduleProblem} from '../../../shared/publish-schedule';
import {DRAFT_CLEANED,draftKeep} from '../../../shared/publish/draft-storage';
import {dateLabel,defaultDraftDate,groupDraftDates,type DraftDate} from '../../utils/draft-dates';
import {groupPublishDates,advanceDateCompletions} from '../../utils/publish-dates';
import {downloadWorkspaceVideos} from '../../utils/workspace-downloads';
import {DaySelect,DownloadControls,DownloadCardResult,PublishDayControls,PublishDateEmpty} from '../publish/PublishDateControls';
import { beginButtonFeedback } from "../motion/motion-feedback";
import {heat,publishHourlyHeat} from '../data/AliveMotion';
import {PollSignal,publishedOut,publishMotion} from '../../utils/page-motion-state';
import {videoName} from '../../../shared/video-name';
import {folderFileStem} from '../../../shared/workspace/folder-label';
import {publishTalent,publishAccountAssignments} from '../../../shared/publish/publish-sheet-choices';
import {nameKey, pasteLock, pasteLockText, planPublishSheetPaste, publishPasteMessages, resolvePublishPasteRow, type PublishPasteChange, type PublishPastePlan} from '../../../shared/publish-sheet-paste';
import {isTrafficSheet, planTrafficSheetPaste, trafficPasteMessages, trafficScheduleIssue, type TrafficPasteChange, type TrafficPastePlan} from '../../../shared/publish/publish-traffic-paste';
import {productWordFrom} from '../../../shared/workspace/product-word';
import {guessProduct,nameSegments} from '../../../shared/workspace/product-guess';
import {importMotionRows} from '../../utils/page-motion-import';
import {rememberLocalCover,localCover} from '../../utils/workspace-media';
import {commentSelectionTime,commentSelectionMessage,type CommentSelectionRow} from '../../../shared/publish/comment-selection';
import {publishPastePreview} from '../../utils/publish-sheet-preview';
import {PublishReviewStore} from '../../utils/publish-review';
import {PublishRepeatPicker} from '../publish/publish-repeat-picker';
import {ReviewMarks} from '../../utils/review-marks';
import {deliveryLabel,publishReviewDates,reviewedDates} from '../../utils/review-dates';
import {flipReviewCards,reviewCardPositions,reviewComet,reviewTarget,visibleReviewCards} from '../../utils/review-transfer';
import {canMove} from '../motion/PageMotion';
import {MarkReviewed,MarkReviewedBatch,PublishMembershipTag,PublishReviewPanel,ReviewAction,ReviewBatchAction,ReviewUndo,ReviewPreviewArrows,ReviewPreviewHeader,ReviewMarkedDate,ReviewStamp,flyToPublishReview} from '../publish/PublishReview';
import {DiscardedVideos} from './DiscardedVideos';
import {activeDiscards,deliveryDay,type DiscardEvent,type DiscardedVideo} from '../../utils/discarded-videos';
// renderVals asks for today repeatedly while a date flight is running. Reuse
// ICU formatters rather than constructing them inside each workspace update.
const beijingDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const pendingPreviewMessage='完整预览还在准备，可以先下载看';
function publishFolderSkipText(skipped: string[], counts: {namedPublished: number; alreadyPublished: number}, inSheet: number, duplicates: number) {
  const markedPublished = skipped.filter(name => name.endsWith('（已发过）'));
  const scheduled = skipped.filter(name => name.endsWith('（已经定时）')).length;
  const nameMarker = skipped.some(name => /yf/i.test(name)) ? '“已发”或“YF”' : '“已发”';
  const reasons = [
    counts.namedPublished && counts.namedPublished + ' 条名字里带' + nameMarker,
    counts.alreadyPublished && counts.alreadyPublished + ' 条已经在这个号上发过',
    !counts.alreadyPublished && markedPublished.length && markedPublished.length + ' 条已发过',
    scheduled && scheduled + ' 条已经定时',
    inSheet && inSheet + ' 条已经在发布单里',
    duplicates && duplicates + ' 条和本次选的片子重复',
  ].filter(Boolean);
  if (!reasons.length) return '';
  let text = '没加进来：' + reasons.join('，');
  // 好麦把已发剪映导出算进同号计数，但对已发混剪副本只返回文件名标记。两种反馈同时出现时列原名。
  if (counts.alreadyPublished && markedPublished.length)
    text += '。好麦标了“已发过”的文件（' + markedPublished.length + ' 条）：' + markedPublished.join('、');
  return text;
}
type PasteCheckbox = {checked:boolean; omitted?:boolean};
type PasteCheckboxUndo = {id:string; wasChecked:boolean; before?:PasteCheckbox; after:PasteCheckbox};
type PasteRowResult = {
  id:string; filled:boolean; overwritten:boolean; instant:boolean; timeSkipped:boolean;
  fields:string[]; notes:{field:string; text:string; failed?:boolean}[];
};
function skippedPasteRow(id:string,lock:string):PasteRowResult {
  return {id,filled:false,overwritten:false,instant:false,timeSkipped:false,fields:[],
    notes:[{field:'publishLock',text:pasteLockText(lock)}]};
}
const draftMaps={
  original:'publishOriginals',trafficOriginal:'trafficOriginals',aiLabel:'aiLabels',
  description:'desc',shortTitle:'shortTitles',cart:'cart',newLink:'newLink',intro:'publishDraftIntros',
} as const;
const draftTimingMaps=['sched','rowModes','manualTimes','pastedDates','pastedTimes'];
const draftStateKeys=[...Object.values(draftMaps),...draftTimingMaps,'commentSelections'];
const draftSaveMessage='发布单改动还没存到服务器，保持好麦打开，联网后会重试';
function interruptedPublishRow(row:{publishLock?:string|null;publishStalled?:boolean}) {
  return row.publishLock==='uncertain' || (row.publishLock==='pending' && row.publishStalled===true);
}
const sameDraftValue=(a:unknown,b:unknown)=>a===b||JSON.stringify(a)===JSON.stringify(b);
export function publicationMessage(value:any,fallback='这次没能发出去，可以重发'){
  const message=String(value||'').trim().replace(/Google Chrome|Chrome/g,'浏览器').replace(/核对/g,'确认').replace(/回传/g,'返回');
  return !message||/[A-Z]:[\\/]|\\\\|https?:|\b[A-Z_]{4,}\b|记录编号/.test(message)?fallback:message.slice(0,200);
}
export function publishedCaptureNote(item?:{result?:string;external_id?:string|null;autoCheckReason?:string|null}){
  if(!['published','scheduled'].includes(item?.result||''))return '';
  if(item?.external_id)return '作品编号：'+item.external_id;
  if(item?.autoCheckReason==='号要先扫码')return '作品编号待核对（巡检需扫码）';
  return item?.autoCheckReason||'作品编号待核对';
}
export class WorkspaceController extends MainUiController {
  private filterCache = new WorkspaceFilterCache();
  private filterPanel?: {facets: object; element: ReturnType<typeof createElement>};
  private workspaceFilter: WorkspaceFilter;
  private checkedFilterDates = new Set<'pub'|'reviewed'|'jy'>();
  private changeWorkspaceFilter = (next: WorkspaceFilter) => {
    if (sameWorkspaceFilter(this.workspaceFilter,next)) return;
    this.workspaceFilter=next;
    this.checkedFilterDates.clear();
    this.settleDatePicks();
    saveWorkspaceFilter(this.user.id,next);
    if(!this.downloadState.running)this.clearDownloads();
    const items=clearWorkspaceSelection(this.state.items);
    this.setState({...(items!==this.state.items?{items}:{}),hover:null});
  };
  private settleDatePicks() {
    this.pubDay=this.requestedPubDay??this.pubDay;
    this.reviewedDay=this.requestedReviewedDay??this.reviewedDay;
    this.draftDay=this.requestedDraftDay??this.draftDay;
    this.requestedPubDay=undefined;
    this.requestedReviewedDay=undefined;
    this.requestedDraftDay=undefined;
  }
  private workspaceFilterDay(tab:'pub'|'reviewed'|'jy',dates:DraftDate[],current?:string) {
    if(!this.dto||!dates.length||this.checkedFilterDates.has(tab))return current;
    this.checkedFilterDates.add(tab);
    if(dates.some(date=>date.key===current&&date.ids.length))return current;
    // Folder lists are newest first, with undated folders last.
    return dates.find(date=>date.ids.length)?.key??current;
  }
  draftPickFrame?: number;
  declare state: any;
  pickImages?: () => void;
  dto: any;
  user: any;
  props: any;
  onLogout: () => void;
  busy = false;
  submitting = false;
  submitBindings = new Map<string,string>();
  submitFileKeys:string[]=[];
  loadEpoch=0;
  refreshTask?:Promise<void>;
  submitBindingTask?: Promise<void>;
  submitCloseTimer?: ReturnType<typeof setTimeout>;
  submitEpoch = 0;
  duplicateAnswer?: (yes:boolean)=>void;
  withdrawnPending=new Set<string>();
  withdrawEpoch=0;
  private setNativeState(patch:Record<string,unknown>){
    if(Object.entries(patch).some(([key,value])=>JSON.stringify(this.state[key])!==JSON.stringify(value)))
      // These independent host replies never change publish rows or selection.
      // Render their controls without invalidating the workspace-row snapshot.
      super.setState(patch);
  }
  async refreshWithdrawal(items=this.state.items){
    const host=bridge(!!this.dto?.config.enableMock),epoch=++this.withdrawEpoch;if(!host?.editing)return;
    const videoIds=items.filter(i=>i.st==='make'&&i.line==='autoedit').map(i=>i.id).slice(0,200);
    try{const {rows}=await host.editing.status({videoIds});if(!this.stopped&&epoch===this.withdrawEpoch)this.setNativeState({withdrawable:Object.fromEntries(rows.map(r=>[r.videoId,r.eligible]))});}catch{}
  }
  async openWithdrawal(videoId:string){
    const h=this.host();if(!h?.editing)return;
    const {rows}=await h.editing.status({videoIds:[videoId],includeBatch:true});
    if(!rows[0]?.eligible){this.setState({withdrawable:{...this.state.withdrawable,[videoId]:false}});this.say('已经开始剪了，撤不了，有问题找组长');return;}
    this.setState({withdrawal:{videoId,count:rows[0].batchCount||1}});
  }
  async confirmWithdrawal(batch=false){
    const w=this.state.withdrawal,h=this.host();if(!w||!h?.editing)return;
    this.setState({withdrawal:{...w,busy:true,error:''}});
    try{const result=await h.editing.withdraw({videoId:w.videoId,batch});this.loadEpoch++;const gone=new Set(result.withdrawnVideoIds);for(const id of gone)this.withdrawnPending.add(id);this.setState({withdrawal:null,items:this.state.items.filter(i=>!gone.has(i.id))});this.say(result.message);void this.load().catch(()=>{});}
    catch(e){this.setState({withdrawal:{...w,error:e.message,busy:false}});}
  }
  answerDuplicate(yes:boolean){const answer=this.duplicateAnswer;this.duplicateAnswer=undefined;this.setState({duplicatePrompt:null});answer?.(yes);}
  private completedEditing(item:any){
    return item&&!item.sourceVideoId&&item.line==='autoedit'&&!item.fromFolder&&!item.generatedOrigin&&
      (item.editingSubmission||item.taskId||item.st==='make'||item.st==='jy')&&
      (item.st==='jy'||item.st==='pub'||['awaiting_receipt','awaiting_import'].includes(item.editingQueueState));
  }

  async confirmDuplicates(h:any,files:any[]){
    if(!h.editing?.duplicates)return files;
    let timer;
    const result=await Promise.race([h.editing.duplicates({files}),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('查重还没确认，请稍后重试')),6500);
    })]).finally(()=>clearTimeout(timer));
    if(result?.incomplete)throw Error('查重还没确认，请稍后重试');
    const duplicates=(result?.duplicates||[]).filter(r=>typeof r.hash==='string'&&typeof r.name==='string'&&Number.isFinite(r.at));
    const byKey=new Map(this.state.items.filter(i=>!i.sourceVideoId).map(i=>[i.fileKey,i]));
    const byId=new Map(this.state.items.map(i=>[i.id,i]));
    const own=new Set<string>(),recuts=[],groups=new Map<string,number>();
    let canWithdraw=false;
    for(const row of result?.ownActive||[]){
      if(!files.some(f=>f.fileKey===row.fileKey)||own.has(row.fileKey))continue;
      const item=row.videoId?byId.get(row.videoId):byKey.get(row.fileKey);
      if(item?.draft&&this.isDraftCleaned(item)&&!item.recutVideoId)continue;
      own.add(row.fileKey);
      let state='状态待核对';
      if(item?.st==='done')state=item.when?.startsWith('定时')?'已定时':'已发布';
      else if(item?.recutVideoId)state='正在重剪';
      else if(item?.st==='pub'||item?.st==='jy'&&!item.draft||row.state==='received')state='已收回';
      else if(item?.st==='jy'||row.state==='completed')state='已剪完';
      else if(row.state&&row.state!=='unknown'){
        state={queued:'排队中',editing:'在剪',returned:'已退回',failed:'剪辑失败'}[row.state]||state;
      }else if(this.completedEditing(item))state='已剪完';
      else if(row.canWithdraw||item?.editingQueueState==='queued')state='排队中';
      else if(item?.editingQueueState==='running')state='在剪';
      else if(item?.editingQueueState==='returned')state='已退回';
      const time=Number.isFinite(row.at)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(row.at):'之前';
      const label=time+' 已经交过，'+state+'，不会再交一次';
      groups.set(label,(groups.get(label)||0)+1);
      canWithdraw||=state==='排队中'&&row.canWithdraw;
      if((state==='已剪完'||state==='已收回')&&item&&!item.publishLock)recuts.push(item);
    }
    if(!duplicates.length&&!own.size)return files;
    const remaining=files.filter(f=>!own.has(f.fileKey));
    const n=result.count||new Set(duplicates.map(r=>r.hash)).size,people=[...new Set(duplicates.map(r=>r.name))].slice(0,3).join('、');
    const at=duplicates.length?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(duplicates[0].at):'';
    this.setState({duplicatePrompt:{text:duplicates.length?'这 '+n+' 条 '+people+' '+at+' 已经交过了，还要再交吗？':'',
      ownText:[...groups].map(([label,n])=>'这 '+n+' 条你自己 '+label),canWithdraw,recuts,ownOnly:!remaining.length,remaining:own.size?remaining.length:undefined}});
    const proceed=await new Promise<boolean>(resolve=>this.duplicateAnswer=resolve);
    return proceed?remaining:[];
  }

  openRecut(items:any[]){
    if(this.state.duplicatePrompt)this.answerDuplicate(false);
    const h=this.quietHost(),upgrade=!h?.editing?.resubmit||h.capabilities&&h.capabilities.editingRecut!==1;
    this.setState({sheet:null,recutDialog:{items,notes:'',done:0,busy:false,error:upgrade?'先把好麦更新到最新版再重剪':'',upgrade}});
  }

  async confirmRecut(){
    const dialog=this.state.recutDialog,h=this.quietHost();
    if(!dialog||dialog.upgrade||dialog.busy||this.submitting||!h?.editing?.resubmit)return;
    this.submitting=true;
    let done=dialog.done;
    const update=(change:any)=>this.setState({recutDialog:{...dialog,done,...change}});
    update({busy:true,error:''});
    try{
      while(done<dialog.items.length){
        const old=dialog.items[done],item=this.state.items.find(i=>i.id===old.id);
        if(!item||item.st==='done'||item.recutVideoId||item.publishLock)throw Error(item?.st==='done'?'已经发出去了，不能重剪':'这条状态已变，请刷新再看');
        const receipt=await h.editing.resubmit({mode:'recut',videoId:item.id,sourceTaskId:item.taskId,copy:item.script||undefined,requirements:dialog.notes.trim()});
        if(!receipt?.videoId||receipt.videoId===item.id||receipt.taskId===item.taskId||!/^([a-f0-9-]{36})\.\d+$/iu.test(receipt.taskId))
          throw Error('好麦还没确认新的剪辑任务，请再试一次');
        done++;
        update({busy:true,error:''});
      }
      this.setState({recutDialog:null});
      this.say('已安排 '+done+' 条重剪，新件收回后会收起旧版');
    }catch(error){update({busy:false,error:error.message||'重剪还没确认，请重试'});}
    finally{this.submitting=false;this.onChange();await this.load().catch(()=>{});}
  }
  loadedAt = Date.now();
  private workspaceSnapshot?: {source: unknown; data: string; revision: number};
  private workspaceRevision = 0;
  private productMatcher = createProductMatcher();
  makingHistory = new Map<string,{status:string;completedAt:number}>();
  cardScans=new Map<string,{old:any;next:any;tab:string;index:number;holding?:boolean;timer:ReturnType<typeof setTimeout>}>();
  receivedAt=new Map<string,number>();
  draftDay?:string;
  pubDay?:string;
  private reviewedDay?:string;
  private requestedReviewedDay?:string;
  private emptyReviewDay?:string;
  private reviewMoving = new Set<string>();
  private reviewUndo?: {message:string;restore:()=>void};
  private reviewUndoTimer?: ReturnType<typeof setTimeout>;
  private stopReviewUpdates?: ()=>void;
  private stopPublishReviewUpdates?: ()=>void;
  private reviewReady = false;
  requestedPubDay?:string;
  pubDateRecord={};
  pubDateRecordKey='';
  completedDateEvent?:{id:string;days:string[];at:number};
  pendingFolderDates=new Set<string>();
  downloadFolderValue=null;
  downloadState={running:false,stopping:false,phase:'idle',results:[],items:[],remaining:[],total:0,currentId:''};
  downloadControl={stopped:false};
  clearDownloads(){this.downloadControl.stopped=true;this.downloadState={running:false,stopping:false,phase:'idle',results:[],items:[],remaining:[],total:0,currentId:''};}
  stopDownloads(){
    if(!this.downloadState.running||this.downloadControl.stopped)return;
    this.downloadControl.stopped=true;this.downloadState={...this.downloadState,stopping:true};this.onChange();
  }
  previewAttempt?:object;
  trackDateCompletions(items:any[]){
    const key='haomai.publish-dates.v1:'+this.user.id+':'+this.today();
    if(key!==this.pubDateRecordKey){
      this.pubDateRecordKey=key;this.pubDateRecord={};this.pendingFolderDates.clear();this.completedDateEvent=undefined;
      try{this.pubDateRecord=JSON.parse(localStorage.getItem(key)||'{}');}catch{}
    }
    const {record,completed}=advanceDateCompletions(this.pubDateRecord,groupPublishDates(items,this.now(),this.state.run));
    if(JSON.stringify(record)!==JSON.stringify(this.pubDateRecord))try{localStorage.setItem(key,JSON.stringify(record));}catch{}
    this.pubDateRecord=record;
    if(completed.length){
      completed.forEach(day=>this.pendingFolderDates.add(day));
      const days=[...new Set([...(this.completedDateEvent&&Date.now()-this.completedDateEvent.at<6000?this.completedDateEvent.days:[]),...completed])].sort();
      this.completedDateEvent={id:this.today()+':'+days.map(day=>day+'='+record[day]?.celebrated).join('|'),days,at:Date.now()};
    }
  }
  pickPubDay(key:string,animate:boolean){
    if(this.state.tab!=='pub'||this.downloadState.running)return;
    this.checkedFilterDates.add('pub');
    if(key!==this.pubDay)this.clearDownloads();
    this.emptyReviewDay=undefined;
    this.requestedPubDay=animate?key:undefined;if(!animate)this.pubDay=key;
    this.patch(this.state.items.filter(i=>i.sel&&i.st==='pub').map(i=>i.id),{sel:false});
  }
  finishPubDay(){if(this.requestedPubDay){this.pubDay=this.requestedPubDay;this.requestedPubDay=undefined;this.onChange();}}
  async refreshDownloadFolder(){
    const h=this.quietHost();if(h?.capabilities?.downloadVideos!==1||!h.downloadFolder)return;
    try{const folder=await h.downloadFolder();if(!this.stopped&&JSON.stringify(folder)!==JSON.stringify(this.downloadFolderValue)){this.downloadFolderValue=folder;this.onChange();}}catch{}
  }
  async changeDownloadFolder(){
    const h=this.host();if(!h||this.downloadState.running)return;
    const selected=await h.selectFolder({purpose:'download',maxDepth:2,skipPublished:true});
    if(selected){await this.refreshDownloadFolder();return true;}return false;
  }
  async downloadItems(items:any[],mode='new'){
    const h=this.host();if(h?.capabilities?.downloadVideos!==1||!h.downloadVideos||!items.length||this.downloadState.running)return;
    const previous=this.downloadState;
    await this.refreshDownloadFolder();
    if(this.stopped||this.downloadState!==previous)return;
    const retry=mode==='retry';
    const base=mode==='new'?[]:previous.results.filter(row=>!retry||row.videoId!==items[0].id);
    this.downloadState=mode==='new'?{running:true,stopping:false,phase:'run',results:[],items:[...items],remaining:[],total:items.length,currentId:'',folder0:this.downloadFolderValue?.path}:
      {...previous,running:true,stopping:false,phase:retry?previous.phase:'run',results:base,currentId:'',remaining:retry?previous.remaining:[]};
    const control={stopped:false,onStart:(id)=>{if(!this.stopped){this.downloadState={...this.downloadState,currentId:id};this.onChange();}}};this.downloadControl=control;this.onChange();
    try{const result=await downloadWorkspaceVideos(h,items,this.downloadFolderValue,(results,folder)=>{
      if(this.stopped)return;this.downloadFolderValue=folder;this.downloadState={...this.downloadState,results:[...base,...results],folder0:this.downloadState.folder0||folder?.path};this.onChange();
    },control);
      if(this.stopped)return;this.downloadFolderValue=result.folder;
      if(h.capabilities?.openDownloadFolder!==1)await this.refreshDownloadFolder();
      if(this.stopped)return;
      if(retry)this.downloadState={...this.downloadState,results:result.results.length?[...base,...result.results]:previous.results};
      else if(result.stopReason==='cancelled'&&!base.length)this.clearDownloads();
      else this.downloadState={...this.downloadState,results:[...base,...result.results],remaining:result.remaining,
        phase:result.stopReason==='full'?'full':result.remaining.length?'stop':'done'};
    }finally{this.downloadState={...this.downloadState,running:false,stopping:false,currentId:''};if(!this.stopped)this.onChange();}
  }
  async resumeDownloads(){
    if(this.downloadState.running)return;
    if(this.downloadState.phase==='full'){
      if(!await this.changeDownloadFolder())return;
      this.downloadState={...this.downloadState,split:this.downloadState.remaining.length,folder0:this.downloadFolderValue?.path};
    }
    await this.downloadItems(this.downloadState.remaining,'resume');
  }
  async retryDownload(id:string){const item=this.downloadState.items.find(row=>row.id===id);if(item&&!this.downloadState.running&&this.downloadState.results.some(row=>row.videoId===id&&!row.ok&&row.retry))await this.downloadItems([item],'retry');}
  async openDownloadFolder(){
    const h=this.host();if(h?.capabilities?.openDownloadFolder!==1||!h.openDownloadFolder)return;
    const result=await h.openDownloadFolder();if(!result.opened)this.say(result.reason);
  }
  jumpDownloadFailures(){
    const ids=this.downloadState.results.filter(row=>!row.ok).map(row=>row.videoId),cards=[...document.querySelectorAll('.pm-Main .card[data-video-id]')].filter(card=>ids.includes(card.dataset.videoId));
    cards[0]?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    cards.forEach(card=>{card.classList.remove('pub-download-pulse');void card.offsetWidth;card.classList.add('pub-download-pulse');setTimeout(()=>card.classList.remove('pub-download-pulse'),2300);});
  }
  downloadModel(items:any[]){
    return {supported:this.quietHost()?.capabilities?.downloadVideos===1,canOpen:this.quietHost()?.capabilities?.openDownloadFolder===1,folderPath:this.downloadFolderValue?.path,
      ...this.downloadState,done:this.downloadState.results.length,count:items.length,
      download:()=>void this.act(()=>this.downloadItems(items)),changeFolder:()=>void this.act(()=>this.changeDownloadFolder()),
      stop:()=>this.stopDownloads(),resume:()=>void this.act(()=>this.resumeDownloads()),
      open:()=>void this.act(()=>this.openDownloadFolder()),jump:()=>this.jumpDownloadFailures()};
  }
  pickedDraftDay?:string;
  requestedDraftDay?:string;
  motionPoll = new PollSignal();
  motionCelebrate = {n:0,until:0};
  motionImports:any[] = [];
  readonly publishReview: PublishReviewStore;
  readonly reviewMarks: ReviewMarks;
  private restoredFolders?: {days: string[]; token: number};
  private toastAtBottom = false;
  private reviewRestore?: Promise<void>;
  private reviewSaving=Promise.resolve();
  private workbenchChecks?: Set<string>;
  private publishChecks?: Set<string>;
  private removedReview?: {id: string; reason?: string; markedAt?: number};

  private restorePublishReview(){
    if(!this.publishReview.needsNativeDraft){this.markExistingPublishMembers();return Promise.resolve();}
    if(!this.reviewRestore){
      const native=bridge(!!this.dto?.config.enableMock);
      this.reviewRestore=Promise.resolve().then(()=>native?.makeState?.()).catch(()=>undefined).then(saved=>{
        this.publishReview.importNative(saved?.draft?.publish?.videoIds,this.state.items);
        this.markExistingPublishMembers();
      });
    }
    return this.reviewRestore;
  }

  private markExistingPublishMembers(){
    if(this.reviewReady||!this.dto)return;
    this.reviewReady=true;
    const existing=new Set(this.publishReview.snapshot.ids);
    const ids=this.state.items.filter(item=>item.st==='pub'&&existing.has(item.id)).map(item=>item.id);
    this.reviewMarks.set(ids,true,this.now());
  }

  private savePublishReview(){
    this.reviewSaving=this.reviewSaving.catch(()=>{}).then(async()=>{
      await this.reviewRestore;
      const native=bridge(!!this.dto?.config.enableMock);
      if(!native?.makeSaveDraft)return;
      const save=()=>native.makeSaveDraft!({publish:{videoIds:[...this.publishReview.latestIds()]}});
      if(navigator.locks)await navigator.locks.request('haomai.publish-review.native:'+this.user.id,save);
      else await save();
    }).catch(error=>{if(!this.stopped)this.say(error.message||'发布单还没存好，再试一次');});
  }

  private syncReviewStorage = (event?: StorageEvent) => {
    this.publishReview.sync(event?.key);
    this.reviewMarks.sync(event?.key);
  };

  private flushReviewMarks = () => {
    if (this.stopped || !this.reviewMarks.hasPending) return;
    void this.reviewMarks.flush(
      changes=>api('/workspace/review-marks',{method:'POST',body:{userId:this.user.id,changes},timeoutMs:15000}),
      ()=>!this.stopped,
      ()=>this.say('已审还没存到服务器，保持好麦打开，联网后会自动重试'),
    );
  };

  private warnUnsavedWorkspace = (event: BeforeUnloadEvent) => {
    if (!this.reviewMarks.hasPending && !this.publishDraftPending.size) return;
    event.preventDefault();
    event.returnValue = '';
  };

  private publishDraftPending=new Map<string,PublishDraftPatch|null>();
  private publishDraftObserved=new Map<string,PublishDraft>();
  private publishDraftSerial=0;
  private publishDraftSaving?:Promise<boolean>;
  private publishDraftRetry?:ReturnType<typeof setTimeout>;

  private readPublishDraft(id:string,s=this.state):PublishDraft {
    const draft:PublishDraft={};
    for(const [field,map] of Object.entries(draftMaps)){
      const value=s[map]?.[id];
      if(value!==undefined){
        // Catalog entries carry display and history fields that the draft doesn't use.
        draft[field]=['cart','newLink'].includes(field)&&value&&typeof value==='object'
          ? {url:value.url,name:value.name,product:value.product,productName:value.productName} : value;
      }
    }
    const mode=s.rowModes?.[id],pastedDate=s.pastedDates?.[id],pastedTime=s.pastedTimes?.[id];
    const manual=s.manualTimes?.[id]?(s.sched[id]||{date:s.startDate,time:s.startTime}):undefined;
    if(mode||manual||pastedDate||pastedTime)draft.timing={mode,manual,pastedDate,pastedTime};
    const prefix=id+':',comments=Object.entries(s.commentSelections||{}).filter(([key])=>key.startsWith(prefix));
    if(comments.length)draft.comments=Object.fromEntries(comments.map(([key,value])=>[key.slice(prefix.length),value]));
    return draft;
  }

  private applyPublishDraft(id:string,changes:PublishDraftPatch,patch:any){
    const set=(map:string,key:string,value:unknown)=>{
      const target=patch[map]??={...this.state[map]};
      if(value==null)delete target[key];else target[key]=value;
    };
    for(const [field,map] of Object.entries(draftMaps)){
      if(Object.hasOwn(changes,field))set(map,id,changes[field]);
    }
    if(Object.hasOwn(changes,'timing')){
      let timing=changes.timing;
      // Older drafts kept the previous manual time after the row returned to batch mode.
      if(timing?.manual&&timing.mode==='batch')timing={mode:'batch'};
      set('rowModes',id,timing?.mode);
      set('manualTimes',id,timing?.manual?true:undefined);
      set('pastedDates',id,timing?.pastedDate);
      set('pastedTimes',id,timing?.pastedTime);
      const {startDate,startTime}=this.state;
      set('sched',id,timing?.manual||{date:timing?.pastedDate||startDate,time:timing?.pastedTime||startTime});
    }
    if(Object.hasOwn(changes,'comments')){
      const prefix=id+':';
      for(const key of Object.keys(this.state.commentSelections))if(key.startsWith(prefix))set('commentSelections',key,null);
      for(const [key,value] of Object.entries(changes.comments||{}))set('commentSelections',prefix+key,value);
    }
  }

  private draftChanges(before:PublishDraft,after:PublishDraft):PublishDraftPatch{
    const fields=new Set([...Object.keys(before),...Object.keys(after)]);
    return Object.fromEntries([...fields].filter(field=>!sameDraftValue(before[field],after[field]))
      .map(field=>[field,after[field]??null]));
  }

  private queuePublishDraft(id:string,changes:PublishDraftPatch|null){
    if(!this.dto?.publishDrafts)return;
    const pending=this.publishDraftPending.get(id);
    this.publishDraftPending.set(id,changes&&{...pending,...changes});
    this.publishDraftSerial++;
    queueMicrotask(this.flushPublishDrafts);
  }

  private flushPublishDrafts=():Promise<boolean>=>{
    if(this.publishDraftSaving)return this.publishDraftSaving;
    if(!this.publishDraftPending.size||this.stopped)return Promise.resolve(!this.publishDraftPending.size);
    this.publishDraftSaving=(async()=>{
      clearTimeout(this.publishDraftRetry);
      while(this.publishDraftPending.size&&!this.stopped){
        const rows=[];
        let size=0;
        // Stay below Chromium's 64 KiB keepalive limit, including UTF-8 text.
        for(const [videoId,changes] of this.publishDraftPending){
          const repeat=this.state.items.some(item=>item.id===videoId&&item.sourceVideoId);
          const row={videoId,...(repeat?{repeat:true}:{}),changes},bytes=new TextEncoder().encode(JSON.stringify(row)).length+1;
          if(rows.length&&(rows.length===200||size+bytes>48_000))break;
          rows.push(row);size+=bytes;
        }
        try{
          const reply=await api('/workspace/publish-drafts',{method:'PATCH',body:{rows,...(this.publishPasteSaving?{paste:true}:{})},keepalive:true,timeoutMs:8000});
          if(reply?.skipped?.length&&!this.stopped){
            const locks=new Map<string,string>(),patch:any={};
            for(const {id,publishLock,draft} of reply.skipped){
              locks.set(id,publishLock);this.rowSaveErrors.delete(id);
              this.applyPublishDraft(id,this.draftChanges(this.readPublishDraft(id),draft),patch);
              this.publishDraftObserved.set(id,draft);
            }
            patch.items=this.state.items.map(item=>locks.has(item.id)?{...item,publishMetadataLock:locks.get(item.id)}:item);
            this.setState(patch,false);
          }
        }
        catch(error){
          if(!this.stopped){
            this.say(error.status===400||error.status===409?error.message:draftSaveMessage,true);
            if(!error.status||error.status>=500)this.publishDraftRetry=setTimeout(this.flushPublishDrafts,5000);
          }
          return false;
        }
        this.publishDraftSerial++;
        for(const {videoId,changes} of rows)if(this.publishDraftPending.get(videoId)===changes)this.publishDraftPending.delete(videoId);
      }
      return !this.publishDraftPending.size;
    })().finally(()=>{this.publishDraftSaving=undefined;});
    return this.publishDraftSaving;
  };

  private acceptPublishDrafts(items:any[],serial:number,patch:any){
    if(serial!==this.publishDraftSerial)return;
    for(const item of items){
      if(this.publishDraftPending.has(item.id))continue;
      const previous=this.publishDraftObserved.get(item.id),draft=item.publishDraft as PublishDraft|undefined;
      if(!previous&&!draft)continue;
      const changes=this.draftChanges(previous||{},draft||{});
      if(Object.keys(changes).length)this.applyPublishDraft(item.id,changes,patch);
      if(draft)this.publishDraftObserved.set(item.id,draft);
      else this.publishDraftObserved.delete(item.id);
    }
  }

  async savePublishDraftIntros(ids:string[],id:string|null){
    if(!this.dto?.publishDrafts)return;
    const publishDraftIntros={...this.state.publishDraftIntros};
    for(const videoId of ids)publishDraftIntros[videoId]={id};
    this.setState({publishDraftIntros});
    if(!await this.flushPublishDrafts())throw new Error(draftSaveMessage);
  }

  private publishSheetFollowsReview = false;
  private syncOpenReviewSheet(before: readonly string[], after: readonly string[]){
    const s=this.state;
    if(this.stopped||s.sheet!=='publish'||s.run||!this.publishSheetFollowsReview)return;
    const previous=new Set(before), next=new Set(after), current=new Set(this.publishReview.snapshot.ids);
    const gone=new Set(before.filter(id=>!next.has(id)&&!current.has(id)));
    const available=new Set(s.items.filter(item=>item.st==='pub'&&!item.publishLock&&this.canPublishQihaoRow(item)).map(item=>item.id));
    const batchIds=(s.batchIds||[]).filter(id=>!gone.has(id));
    const added=after.filter(id=>!previous.has(id)&&current.has(id)&&available.has(id)&&!batchIds.includes(id));
    const items=gone.size?s.items.map(item=>gone.has(item.id)&&item.sel?{...item,sel:false}:item):s.items;
    if(added.length)this.appendPublishRows(added,{items,batchIds,more:gone.has(s.more)?null:s.more},false);
    else if(gone.size)this.setState({items,batchIds,more:gone.has(s.more)?null:s.more});
    else this.onChange();
  }

  /** 加进发布单顺带打“已审”。12-01 起记下哪些是这一下才打上的（加之前没审），拿出来时只撤这些。
   *  restore：撤销“拿掉这条”时把“已审”时间还原成原来的。 */
  private addReviewMembers(ids: string[], restore?: ReadonlyMap<string,number>) {
    const repeats=new Set(this.state.items.filter(item=>item.sourceVideoId).map(item=>item.id));
    ids=ids.filter(id=>!repeats.has(id));
    const added = this.publishReview.add(ids,new Set(ids.filter(id=>!this.reviewMarks.has(id))));
    this.reviewMarks.set(ids,true,this.now(),restore);
    return added;
  }
  /** 拿出发布单时要一并撤掉的“已审”：加进发布单时顺带打上的，片子回到“可以发”原来那天。加之前就审过的不动。
   *  12-01 以后加的看发布单本机记录（addMarks）；更早加的没有记录，兜底：发布单里好几条“已审”时间完全相同
   *  （一次批量加是同一个请求打上的，服务器记成同一毫秒），就当成是那次加顺带打的；时间独一份的保持“已审”。 */
  private reviewMarksFromAdd(ids:readonly string[]){
    const members=ids.filter(id=>this.publishReview.has(id)&&this.reviewMarks.has(id));
    const {marked,unknown}=this.publishReview.addMarksOf(members);
    if(!unknown.length)return marked;
    const sameTime=new Map<number,number>();
    for(const id of this.publishReview.snapshot.ids){
      const at=this.reviewMarks.groupAt(id);
      if(at!==undefined)sameTime.set(at,(sameTime.get(at)||0)+1);
    }
    return [...marked,...unknown.filter(id=>(sameTime.get(this.reviewMarks.groupAt(id)??NaN)||0)>1)];
  }

  addToPublishReview = (ids: string[], source?: HTMLElement | null, clearChecks = false) => {
    const wanted=new Set(ids);
    const ready=this.state.items.filter(item=>wanted.has(item.id)&&item.st==='pub'&&!item.publishLock);
    const eligible=ready.filter(item=>this.canPublishQihaoRow(item));
    if(eligible.length!==ready.length&&this.state.sheet!=='publish')this.say('升级好麦后才能把起号片加进发布单');
    const added=this.addReviewMembers(eligible.map(item=>item.id));
    if(added.length&&source)flyToPublishReview(source,eligible.find(item=>item.id===added[0])?.img);
    if(!added.length)return added;
    if(this.state.sheet==='publish'&&!this.state.run) this.appendPublishRows(added,{},false);
    else if(clearChecks){
      const checked=this.state.items.filter(item=>item.st==='pub'&&item.sel).map(item=>item.id);
      if(checked.length)this.patch(checked,{sel:false});
    }
    return added;
  };
  /** 卡片 / 预览上的“拿出来”。顺带打的“已审”撤掉后卡片会离开“已审”，说一声去哪了。 */
  removeFromPublishReview = (id:string) => {
    if(this.removePublishMembers([id],true).length)this.say('拿出来了，回到“可以发”');
  };
  /** unmarkAdded：“拿出来”时一并撤掉加进来时顺带打的“已审”。“取消已审”和已审被撤后跟着拿出不用（那边自己撤）。 */
  private removePublishMembers(ids:string[],unmarkAdded=false){
    const unmark=unmarkAdded?this.reviewMarksFromAdd(ids):[];
    this.publishReview.remove(ids);
    // 先拿出名单再撤“已审”：撤的时候名单里已经没有它们，已审的订阅不会再拿一遍。
    if(unmark.length)this.reviewMarks.set(unmark,false,this.now());
    const patch={};
    for(const id of ids){
      this.queuePublishDraft(id,null);
      this.applyPublishDraft(id,this.draftChanges(this.readPublishDraft(id),{}),patch);
      this.pasteFilled.delete(id);
      this.publishTimeEdits.delete(id);
    }
    if(Object.keys(patch).length)this.setState(patch,false);
    return unmark;
  }
  private pickReviewTab = (tab:'pub'|'reviewed', scroll=false) => {
    const change={tab,hover:null,items:clearWorkspaceSelection(this.state.items)};
    if(scroll&&this.state.sheet==='preview')Object.assign(change,{sheet:null,pvId:null});
    this.setState(change);
    if(scroll)document.querySelector('.pm-Main .tabs')?.scrollIntoView({block:'nearest'});
  };

  private reviewLeave(ids: string[]) {
    if (!canMove()) return;
    const moving=new Set(ids);
    const cards=visibleReviewCards().filter(node=>moving.has(node.dataset.videoId));
    if (!cards.length) return;
    const animations=cards.map(node=>{
      node.inert=true;
      return node.animate([{opacity:1,transform:'scale(1)'},{opacity:0,transform:'scale(.82)'}],{
        duration:260,easing:'cubic-bezier(.4,0,.8,1)',fill:'forwards',
      });
    });
    return new Promise<()=>void>(resolve=>{
      const clean=()=>animations.forEach((animation,index)=>{
        animation.cancel();
        if(cards[index].isConnected)cards[index].inert=false;
      });
      // The change still commits if opening a sheet obscures the animating grid.
      const fallback=setTimeout(()=>resolve(clean),320);
      void Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>{
        clearTimeout(fallback);
        resolve(clean);
      });
    });
  }

  private commitReviewMove(ids:string[],apply:()=>void, leaving:boolean) {
    const before=leaving&&canMove()?reviewCardPositions(new Set(ids)):undefined;
    if(before){
      flushSync(apply);
      flipReviewCards(before);
    }else apply();
  }

  private offerReviewUndo(message:string,restore:()=>void) {
    clearTimeout(this.reviewUndoTimer);
    this.reviewUndo={message,restore};
    this.reviewUndoTimer=setTimeout(()=>{this.reviewUndo=undefined;this.onChange();},4000);
    this.onChange();
  }

  private markForReview = async (wanted:string[], marked:boolean, source?:HTMLElement|null, after?:()=>void) => {
    const candidates=new Set(wanted);
    const rows=this.state.items.filter(item=>item.st==='pub'&&!item.publishLock&&candidates.has(item.id)&&
      !this.reviewMoving.has(item.id)&&this.reviewMarks.has(item.id)!==marked);
    const ids=rows.map(item=>item.id);
    if(!ids.length)return;
    ids.forEach(id=>this.reviewMoving.add(id));
    const leaving=this.state.tab===(marked?'pub':'reviewed');
    const at=this.now(), dates=new Map<string,number>();
    for(const id of ids){
      const date=this.reviewMarks.groupAt(id);
      if(date!==undefined)dates.set(id,date);
    }
    const listed=ids.filter(id=>this.publishReview.has(id));
    const target=canMove()&&reviewTarget(marked?'reviewed':'pub');
    if(target){
      const cardNodes=new Map(visibleReviewCards().map(node=>[node.dataset.videoId,node]));
      ids.slice(0,6).forEach((id,i)=>{
        const from=source&&ids.length===1?source:cardNodes.get(id)?.querySelector<HTMLElement>('.shot');
        if(from)reviewComet(from,target,i*90);
      });
    }
    const exit=leaving?this.reviewLeave(ids):undefined;
    const clean=exit?await exit:undefined;
    try {
      if(this.stopped)return;
      const changed=ids.filter(id=>this.state.items.some(item=>item.id===id&&item.st==='pub'));
      if(!changed.length)return;
      this.commitReviewMove(changed,()=>{
        if(!marked)this.removePublishMembers(listed);
        this.reviewMarks.set(changed,marked,at);
        if(marked)this.updateEmptyReviewDay();
        this.patch(changed,{sel:false});
        this.offerReviewUndo(marked?'已审 '+changed.length+' 条，在“已审”里':'取消已审 '+changed.length+' 条，回到“可以发”',()=>{
          const ready=changed.filter(id=>this.state.items.some(item=>item.id===id&&item.st==='pub'&&!item.publishLock));
          this.reviewMarks.set(ready,!marked,this.now(),dates);
          if(!marked)this.addToPublishReview(listed.filter(id=>ready.includes(id)));
          if(marked)this.emptyReviewDay=undefined;
          this.onChange();
        });
        after?.();
      },leaving);
    }finally{
      ids.forEach(id=>this.reviewMoving.delete(id));
      clean?.();
    }
  };

  private updateEmptyReviewDay() {
    if(this.state.tab==='pub'&&this.pubDay&&!this.state.items.some(item=>
      item.st==='pub'&&!this.reviewMarks.has(item.id)&&deliveryDay(item.submittedAt)===this.pubDay))
      this.emptyReviewDay=this.pubDay;
  }

  private moveToPublishReview = async (wanted:string[], source?:HTMLElement|null, after?:()=>void) => {
    const candidates=new Set(wanted);
    const rows=this.state.items.filter(item=>item.st==='pub'&&!item.publishLock&&candidates.has(item.id)&&
      this.canPublishQihaoRow(item)&&!this.publishReview.has(item.id)&&!this.reviewMoving.has(item.id));
    const ids=rows.map(item=>item.id);
    if(!ids.length)return;
    ids.forEach(id=>this.reviewMoving.add(id));
    const leaving=this.state.tab==='pub'&&ids.some(id=>!this.reviewMarks.has(id));
    if(canMove()){
      const cardNodes=new Map(visibleReviewCards().map(node=>[node.dataset.videoId,node]));
      rows.slice(0,8).forEach(({id,img},i)=>flyToPublishReview(
        source&&rows.length===1?source:cardNodes.get(id)?.querySelector<HTMLElement>('.shot'),img,i*70,
      ));
    }
    const exit=leaving?this.reviewLeave(ids):undefined;
    const clean=exit?await exit:undefined;
    try{
      if(this.stopped)return;
      this.commitReviewMove(ids,()=>{
        const added=this.addToPublishReview(ids,null,true);
        if(leaving)this.updateEmptyReviewDay();
        this.onChange();
        if(added.length)after?.();
      },leaving);
    }finally{
      ids.forEach(id=>this.reviewMoving.delete(id));
      clean?.();
    }
  };

  addBatchToPublishReview = (ids:string[]) => this.moveToPublishReview(ids);
  async addMadeToPublishReview(ids:string[]){
    await this.load();
    await this.restorePublishReview();
    this.addToPublishReview(ids);
    await this.publishReview.settled();
    await this.reviewSaving;
  }

  openReviewSheet = (allIfEmpty=false) => {
    if(!this.dto){this.publishOpenRequested=true;void this.refreshWorkspace();return;}
    this.publishOpenRequested=false;
    this.publishReview.sync();
    if(this.publishReview.needsNativeDraft){
      void this.restorePublishReview().then(()=>{if(!this.stopped)this.openReviewSheet(allIfEmpty);});
      return;
    }
    if(this.state.run){this.showPublishRun();return;}
    // 11-18 同事反馈：回来的成片不要自动进发布单。只有点黑卡上写明的“全部发出去（N）”才把可以发全部加进来；
    // 导航“发布”、等数据加载后补开，都只打开现有的发布单。开着时新回来的成片也不再自动加进来。
    const empty=!this.publishReview.snapshot.ids.length;
    if(empty&&allIfEmpty)this.addToPublishReview(this.state.items.filter(item=>item.st==='pub'&&!item.publishLock&&!this.reviewMarks.has(item.id)).map(item=>item.id));
    this.openPublishingSheet([...this.publishReview.snapshot.ids],false);
    if(!allIfEmpty)void this.prepareQihaoReview();
  };

  private qihaoReviewTask?:Promise<void>;
  private qihaoSchedules=new Map<string,number>();
  private qihaoReviewAdded=new Set<string>();
  private canPublishQihaoRow(item:{qihao?:{slotId?:string}}){
    return !item.qihao?.slotId||!!qihaoPreparationBridge(this.quietHost());
  }
  private prepareQihaoReview(){
    if(this.qihaoReviewTask)return this.qihaoReviewTask;
    const bridge=qihaoPreparationBridge(this.quietHost());
    if(!bridge)return;
    this.qihaoReviewTask=(async()=>{
      const {items}=await bridge.list();
      const prepared=new Map<string,QihaoPreparation>();
      for(const slot of items){
        if(this.stopped||this.state.sheet!=='publish'||this.state.run)return;
        try{
          const {videoId}=await bridge.prepare({id:slot.id});
          if(videoId)prepared.set(videoId,slot);
        }catch{/* Another slot can still be prepared. Reopen the sheet to retry. */}
      }
      if(!prepared.size||this.stopped||this.state.sheet!=='publish'||this.state.run)return;
      await this.load();
      if(this.stopped||this.state.sheet!=='publish'||this.state.run)return;
      const rows=this.state.items.filter(row=>row.st==='pub'&&!row.publishLock&&prepared.has(row.id));
      const desc={...this.state.desc},shortTitles={...this.state.shortTitles},newIds:string[]=[];
      for(const row of rows){
        const slot=prepared.get(row.id)!;
        this.qihaoSchedules.set(row.id,slot.scheduledAt);
        if(this.qihaoReviewAdded.has(row.id))continue;
        this.qihaoReviewAdded.add(row.id);
        desc[row.id]??=slot.description;
        shortTitles[row.id]??=slot.title;
        newIds.push(row.id);
      }
      if(newIds.length)this.appendPublishRows(newIds,{desc,shortTitles});
      this.setState(this.qihaoPublishTimes(rows.map(row=>row.id),this.state.sched,this.state.rowModes,this.state.manualTimes));
    })().catch(()=>{}).finally(()=>{this.qihaoReviewTask=undefined;});
    return this.qihaoReviewTask;
  }
  publishTiming(id:string,s=this.state){
    const at=this.qihaoSchedules.get(id);
    if(at===undefined)return super.publishTiming(id,s);
    const beijing=new Date(at+28_800_000).toISOString();
    const mode=qihaoScheduleMode(at,this.now());
    return {mode,isScheduled:mode==='sched',date:beijing.slice(0,10),time:beijing.slice(11,16)};
  }
  private qihaoPublishTimes(ids:string[],sched:any,rowModes:any,manualTimes:any){
    const result={sched:{...sched},rowModes:{...rowModes},manualTimes:{...manualTimes}};
    for(const id of ids){
      if(!this.qihaoSchedules.has(id))continue;
      const {date,time,mode}=this.publishTiming(id);
      result.sched[id]={date,time};
      result.rowModes[id]=mode;
      result.manualTimes[id]=true;
    }
    return result;
  }
  metadataSerial=0;
  rowSaves=new Map<string,any>();
  rowSaveErrors=new Map<string,string>();
  resolvedMedia=new Map<string,string>();
  openedPreview?:{id:string;hot:boolean;url:string;video:string};
  publishOpenRequested=false;
  publishSheetTouched=false;
  publishSheetAutoAppend=false;
  accountEdits = new Map<string, number>();
  productEdits = new Map<string, number>();
  // 11-04: 宿主拖文件夹时给的候选（按 fileKey）；刷新页面后就没了，改由网页自己算。
  hostProductCandidates = new Map<string, string[]>();
  productPickedAt = new Map<string, number>();
  productToastSeq = 0;
  productPicks = 0;
  recoveryTask?: Promise<void>;
  startupRecovery = false;
  cartSaving = false;
  publishPasteSaving = false;
  publishPasteProgress = '';
  publishColumnBusy = false;
  publishOriginalFrames = new Map<string,boolean>();
  publishRowEdits = new Map<string,number>();
  // Only explicit time controls advance this counter. Metadata saves also
  // advance publishRowEdits, so that broader undo counter cannot guard timing.
  publishTimeEdits = new Map<string,number>();
  lockedOriginals = new Map<string,boolean>();
  publishPasteUndo:any;
  publishPasteUndoTimer?:ReturnType<typeof setTimeout>;
  /** 这一页里被表格粘贴填过的行；流量表没写视频路径时，按顺序只对还没填过的。 */
  pasteFilled = new Set<string>();
  /** 记住本页粘表后的勾选。手点会换一个记录，正在保存或撤销的表可以辨认出后来的操作。 */
  private pasteCheckboxes = new Map<string, PasteCheckbox>();
  private publishPasteSelections = new Map<string, string>();
  private publishPasteRequest = 0;
  publishSheetRevision = 0;
  descriptionEdits = new Map<string, number>();
  runControlPending = false;
  runStateRevision = 0;
  logoFailureAt=0;
  private reviewPreviewRate = 1;
  setState(patch:any,saveDraft=true){
    if (patch.batchIds && this.pasteCheckboxes?.size) {
      const members = new Set(patch.batchIds);
      for (const id of this.pasteCheckboxes.keys()) if (!members.has(id)) this.pasteCheckboxes.delete(id);
    }
    if(patch.sheet==='preview'&&this.state.sheet!=='preview')this.reviewPreviewRate=1;
    const opening=patch.sheet==='publish'&&this.state.sheet!=='publish';
    const closing=Object.hasOwn(patch,'sheet')&&patch.sheet!=='publish'&&this.state.sheet==='publish';
    if(this.state.publishRemoval&&(closing||patch.run))patch={...patch,publishRemoval:null};
    if(this.state.publishTakeOut&&(closing||patch.run))patch={...patch,publishTakeOut:null};
    if(opening){
      this.workbenchChecks=new Set(this.state.items.filter(item=>item.sel).map(item=>item.id));
      if(!patch.items&&this.state.run&&this.publishChecks)
        patch={...patch,items:this.state.items.map(item=>({...item,sel:this.publishChecks.has(item.id)}))};
    }else if(closing&&this.workbenchChecks){
      this.publishChecks=new Set(this.state.items.filter(item=>item.sel).map(item=>item.id));
      const checked=this.workbenchChecks;
      this.workbenchChecks=undefined;
      patch={...patch,items:(patch.items||this.state.items).map(item=>{
        const sel=(item.st==='pub'||item.draft)&&checked.has(item.id);
        return item.sel===sel?item:{...item,sel};
      })};
    }
    if(patch.items&&!this.downloadState.running&&JSON.stringify(this.state.items?.filter(item=>item.sel).map(item=>item.id))!==JSON.stringify(patch.items.filter(item=>item.sel).map(item=>item.id)))this.clearDownloads();
    if(patch.items&&this.user?.id)this.trackDateCompletions(patch.items);
    if('submitFeedback' in patch&&patch.submitFeedback?.phase!=='failed')this.logoFailureAt=0;
    if(patch.submitFeedback?.phase==='failed'&&patch.submitFeedback!==this.state.submitFeedback)this.logoFailureAt=Date.now();
    this.workspaceRevision++;
    const draftChanged=draftStateKeys.some(key=>key in patch);
    const watch=this.state?.sheet==='publish'&&('items' in patch||draftChanged);
    const beforeEdit=watch?new Map(this.publishRows().map(row=>[row.id,this.publishRowSignature(row)])):null;
    if (patch.sheet === 'publish' && this.state.sheet !== 'publish') {
      this.publishSheetTouched = false;
      this.publishSheetRevision++;
      patch = {cartAll: true, publishPanel: null, accountUndo: null, productUndo: null,
        publishPasteText: '', publishPasteError: '', publishPasteResult: [], publishPasteNotes: {}, publishPasteOrder: null, publishPastePreview:null, ...patch};
    }
    if (Object.hasOwn(patch, 'publishPasteText')) {
      this.publishPasteSelections.clear();
      this.publishPasteRequest++;
    }
    if(patch.tab&&patch.tab!==this.state.tab){
      this.clearCardScans();
      this.settleDatePicks();
      if(patch.tab==='pub')void this.refreshDownloadFolder();
      if(['pub','reviewed'].includes(this.state.tab)&&['pub','reviewed'].includes(patch.tab)&&!opening&&!closing)
        patch={...patch,items:clearWorkspaceSelection(patch.items||this.state.items)};
      if(patch.tab==='jy'&&!isWorkspaceFilterActive(this.workspaceFilter))this.draftDay=this.pickedDraftDay;
    }
    if(patch.run?.st&&this.publishReview?.snapshot.ids.length){
      const results=[...(this.activeJob?.items||[]),...Object.entries(patch.run.st).flatMap(([id,status])=>status==='failed'?
        [{video_id:id,result:'failed',message:patch.run.messages?.[id]}]:[])];
      this.publishReview.applyResults(results,publicationMessage);
    }
    if(patch.items){
      const previous=this.publishReview?.snapshot.ids.length?new Set(this.state.items.map(item=>item.id)):undefined;
      this.publishReview?.reconcile(patch.items,previous);
    }
    if(saveDraft&&this.dto?.publishDrafts&&draftChanged&&this.state.sheet==='publish'&&!this.state.run){
      const next={...this.state,...patch},ids=new Set(next.batchIds||this.state.batchIds);
      for(const row of this.state.items){
        if(row.st!=='pub'||row.publishLock||!ids.has(row.id)||row.qihao?.slotId)continue;
        const changes=this.draftChanges(this.readPublishDraft(row.id),this.readPublishDraft(row.id,next));
        if(Object.keys(changes).length)this.queuePublishDraft(row.id,changes);
      }
    }
    super.setState(patch);
    if(beforeEdit)for(const row of this.publishRows())if(beforeEdit.get(row.id)!==this.publishRowSignature(row))
      this.publishRowEdits.set(row.id,(this.publishRowEdits.get(row.id)||0)+1);
    this.queueCovers?.();
  }
  folderSelection = { name: "", path: "", files: [], skipped: [], skipText: "" };
  private addingPublishFolder?: Promise<void>;
  submitSelection: any;
  activeJob: any;
  private activePublishJobs=new Map<string,any>();
  private stopRemainingPublishJobs=false;
  private pendingPublishRows=new Set<string>();

  private rememberPublishJob(job:any){
    this.activePublishJobs.set(job.id,job);
    const jobs=[...this.activePublishJobs.values()];
    this.activeJob={...jobs[0],...this.activeJob,
      items:jobs.flatMap(job=>job.items.map(item=>item.repeat_id
        ? {...item,source_video_id:item.video_id,video_id:item.repeat_id} : item))};
  }

  private async refreshActivePublishJob(){
    const current=this.activeJob;
    if(!current)return;
    const ids=this.activePublishJobs.size?[...this.activePublishJobs.keys()]:[current.id];
    const jobs=await Promise.all(ids.map(id=>api('/workspace/publish-jobs/'+id,{timeoutMs:15_000})));
    if(this.stopped||this.activeJob?.id!==current.id)return;
    for(const job of jobs)this.rememberPublishJob(job);
    return this.activeJob;
  }
  unlisten: any;
  constructor(user: any, theme: string, onLogout: () => void, private takeInitialWorkspace?: () => Promise<any> | undefined) {
    super();
    this.user = user;
    this.publishReview = new PublishReviewStore(user.id,()=>this.savePublishReview(),
      (before,after)=>queueMicrotask(()=>this.syncOpenReviewSheet(before,after)));
    this.reviewMarks = new ReviewMarks(user.id,this.flushReviewMarks);
    this.stopPublishReviewUpdates=this.publishReview.subscribe(()=>{
      if(this.state.tab==='reviewed'&&!this.stopped)queueMicrotask(()=>{if(!this.stopped)this.onChange();});
    });
    let previousMarks=this.reviewMarks.markedIds;
    this.stopReviewUpdates=this.reviewMarks.subscribe(()=>{
      const current=this.reviewMarks.markedIds;
      const removed=this.publishReview.snapshot.ids.filter(id=>previousMarks.has(id)&&!current.has(id));
      previousMarks=current;
      queueMicrotask(()=>{
        if(this.stopped)return;
        this.removePublishMembers(removed.filter(id=>!this.reviewMarks.has(id)));
        this.onChange();
      });
    });
    this.workspaceFilter = readWorkspaceFilter(user.id);
    this.props = { theme };
    this.onLogout = onLogout;
    const today=this.today(),tomorrow=this.addDays(today,1);
    this.state = {
      ...this.state,
      startDate: tomorrow.slice(0,7)===today.slice(0,7)?tomorrow:today,
      pastedDates: {},
      pastedTimes: {},
      requirements: "",
      issueDetail: "",
      extra: null,
      shortTitles: {},
      trafficOriginals: {},
      aiLabels: {},
      publishOriginals:{},
      publishDraftIntros:{},
    };
  }
  now() {
    return this.dto ? this.dto.now + Date.now() - this.loadedAt : Date.now();
  }
  aliveClock = () => this.now();
  today() {
    return beijingDay.format(this.now());
  }
  addDays(iso: string, n: number) {
    return new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000)
      .toISOString()
      .slice(0, 10);
  }
  host() {
    const h = bridge(!!this.dto?.config.enableMock);
    if (!h) this.say("请在好麦里打开");
    return h;
  }
  async act(work: () => Promise<void>, userAction=false) {
    if (this.submitting) { if(userAction)this.say("正在交，别重复点"); return; }
    if (this.busy) return;
    if(userAction)this.clearSubmitResult();
    const finish = beginButtonFeedback();
    let succeeded = false;
    this.busy = true;
    this.onChange();
    try {
      await work();
      succeeded = true;
    } catch (e) {
      if (e.status === 401) {
        await invalidateSession();
        this.onLogout();
      } else this.say(e.message || "暂时没办好，请稍后再试");
    } finally {
      this.busy = false;
      this.onChange();
      finish(succeeded);
    }
  }
  pickDraftDay(key:string, animate:boolean){
    if(this.state.tab!=='jy')return;
    this.checkedFilterDates.add('jy');
    this.pickedDraftDay=key;
    if(key===this.draftDay&&!this.requestedDraftDay)return;
    this.requestedDraftDay=animate?key:undefined;
    if(!animate)this.draftDay=key;
    const selected=this.state.items.filter(i=>i.st==='jy'&&i.draft&&i.sel);
    if(this.draftPickFrame!==undefined)cancelAnimationFrame(this.draftPickFrame);
    if(animate&&!selected.length){
      // The date navigation renders the requested folder locally. Do not put
      // a whole workspace reconciliation ahead of the old card's first paint.
      // Controller guards above/below already see the requested date now.
      this.draftPickFrame=requestAnimationFrame(()=>{
        this.draftPickFrame=requestAnimationFrame(()=>{
          this.draftPickFrame=undefined;
          if(!this.stopped&&this.state.tab==='jy'&&this.requestedDraftDay)this.onChange();
        });
      });
    }else this.patch(selected.map(i=>i.id),{sel:false});
  }
  finishDraftDay(){
    if(!this.requestedDraftDay)return;
    this.draftDay=this.requestedDraftDay;
    this.requestedDraftDay=undefined;
    this.onChange();
  }
  openDraftImport(ids:string[]){
    if(!ids.length||this.requestedDraftDay||this.state.sheet)return;
    this.setState({sheet:'import',impIds:ids,jyClosed:false,importError:'',importCleaned:false,importProgress:{}});
  }
  clearCardScans(){
    for(const scan of this.cardScans.values())clearTimeout(scan.timer);
    this.cardScans.clear();
    this.receivedAt.clear();
  }
  motionCardRows(items:any[],matches?:ReadonlySet<string>){
    const rows=items.filter(i=>this.itemTab(i)===this.state.tab&&(!matches||matches.has(i.id)));
    const scans=[...this.cardScans.values()].filter(scan=>scan.tab===this.state.tab&&this.itemTab(scan.old)===scan.tab&&this.itemTab(scan.next)!==scan.tab).sort((a,b)=>a.index-b.index);
    for(const scan of scans){
      if(matches&&!matches.has(scan.old.id))continue;
      const current=items.find(item=>item.id===scan.old.id);
      if(current)rows.splice(scan.index,0,{...(scan.holding?current:scan.old),img:current.img||scan.old.img,sel:false});
    }
    return rows;
  }
  trackCardScans(items:any[]){
    if(!this.dto||document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches||!document.querySelector('.pm-Main .reel'))return;
    const tab=this.state.tab, old=this.state.items;
    const previous=new Map(old.map(i=>[i.id,i]));
    const visible=old.filter(i=>this.itemTab(i)===tab);
    const statuses=['make','jy','pub','done'];
    for(const next of items){
      const before=previous.get(next.id);
      if(!before||!statuses.includes(before.st)||!statuses.includes(next.st))continue;
      const imported=tab==='jy'&&before.st==='jy'&&before.draft&&next.st==='jy'&&!next.draft;
      if(this.itemTab(before)!==before.st||this.itemTab(next)!==next.st)continue;
      if(before.st===next.st&&!imported)continue;
      const inProgress=this.cardScans.get(next.id);
      if(inProgress){clearTimeout(inProgress.timer);this.cardScans.delete(next.id);if(!imported)continue;}
      if(before.st!==next.st)this.receivedAt.set(next.st,Date.now());
      if(before.st!==tab&&next.st!==tab)continue;
      const index=visible.findIndex(row=>row.id===next.id);
      const retire=()=>{this.cardScans.delete(next.id);this.onChange();};
      const scan={old:before,next,tab,index,holding:false,timer:setTimeout(()=>{
        if(before.st!=='make'||!['pub','jy'].includes(next.st)||document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches){retire();return;}
        scan.holding=true;
        scan.timer=setTimeout(retire,4000);
        this.onChange();
      },1420)};
      this.cardScans.set(next.id,scan);
    }
  }
  private timeoutNotice=new PollTimeoutNotice();
  async load(timeoutMs?:number, idlePoll=false) {
    const epoch=++this.loadEpoch;
    const reviewAtStart=new Set(this.publishReview.snapshot.ids);
    const metadataSerial=this.metadataSerial;
    const draftSerial=this.publishDraftSerial;
    const revision=this.workspaceRevision;
    const wasHealthy = this.motionPoll.failures === 0 && !this.motionPoll.value();
    const initial = this.takeInitialWorkspace?.();
    this.takeInitialWorkspace = undefined;
    const d = await (initial ?? api("/workspace",{timeoutMs})).then(d=>{this.motionPoll.success();return d;},e=>{if(e.code!=="TIMEOUT")this.motionPoll.failure();this.onChange();throw e;});
    if(this.stopped||epoch!==this.loadEpoch)return;
    if (d.reviewMarks) this.reviewMarks.accept(d.reviewMarks,d.items);
    this.flushReviewMarks();
    d.items=[...d.items.filter(item=>!item.repeatSourceOnly),...(d.publishRepeats||[])]
      .filter(item=>!this.withdrawnPending.has(item.sourceVideoId||item.id));
    const drafts={};
    this.acceptPublishDrafts(d.items,draftSerial,drafts);
    const snapshot = JSON.stringify({...d, now: 0});
    // Only an idle timer poll may reuse rows. Explicit actions/events always
    // reconcile, even when the server DTO is identical. Local UI changes during
    // or since the last reconciliation also invalidate this shortcut.
    // CoverImage owns late loading independently; phase 2 removed coverPending.
    if (idlePoll && wasHealthy && revision === this.workspaceRevision &&
        this.workspaceSnapshot?.revision === revision &&
        this.state.sheet === 'publish' && !this.state.run && !this.state.fold &&
        !this.publishOpenRequested && !this.rowSaves.size && metadataSerial === this.metadataSerial && !Object.keys(drafts).length &&
        this.dto && Math.abs(d.now - this.now()) <= 2000 &&
        this.workspaceSnapshot?.source === this.dto && this.workspaceSnapshot.data === snapshot) {
      this.dto.now = d.now;
      this.loadedAt = Date.now();
      await this.refreshNativeState(this.state.items);
      return;
    }
    const published=publishedOut(this.state.items,d.items);
    if(published)this.motionCelebrate={n:d.todayPublished,until:Date.now()+5000};
    for(const item of d.items){
      const previous=this.makingHistory.get(item.id);
      const ready=item.st==="pub"||item.st==="jy";
      this.makingHistory.set(item.id,{status:item.st,completedAt:ready?(previous?.status==="make"?Date.now():previous?.completedAt||0):0});
    }
    const present=new Set(d.items.map(i=>i.id));for(const id of this.makingHistory.keys())if(!present.has(id))this.makingHistory.delete(id);
    this.trackCardScans(d.items);
    this.dto = d;
    this.productMatcher = createProductMatcher(d.catalog.aliases);
    this.loadedAt = Date.now();
    window.dispatchEvent(new Event('haomai:workspace-refresh'));
    this.accountNames = d.accounts.map((a) => a.name);
    this.publishAccountList=d.publishAccounts||d.accounts.map(a=>({...a,ownerId:this.user.id,ownerName:this.user.name}));
    this.originals = Object.fromEntries(
      [...d.accounts.map((a) => [a.name, !!a.isOriginal]),...this.publishAccountList.map(a=>[a.id,!!a.isOriginal])],
    );
    this.commonCarts = d.links.common.map((c) => ({ ...c, name: c.product }));
    this.lastDescriptions = d.descriptions;
    this.hotItems = d.hot;
    const selected = new Set(this.state.items.filter((i:any)=>i.sel).map((i:any)=>i.id));
    const newLink = drafts.newLink || { ...this.state.newLink },
      cart = drafts.cart || { ...this.state.cart };
    const previousTraffic = new Map(this.state.items.map(item => [item.id, !!item.traffic]));
    const items = d.items.slice().sort((a,b)=>(this.makingHistory.get(b.id)?.completedAt||0)-(this.makingHistory.get(a.id)?.completedAt||0)).map((raw) => {
      const save=this.rowSaves.get(raw.id);
      const i={...raw};
      if(save&&(save.task||save.settledSerial>metadataSerial))Object.assign(i,save.display);
      else if(save)this.rowSaves.delete(i.id);
      if (previousTraffic.has(i.id) && previousTraffic.get(i.id) !== !!i.traffic) delete cart[i.id];
      const pending = d.links.pending.find(p => sameProduct(i.product, p.product, d.catalog.aliases));
      if (pending && !newLink[i.id])
        newLink[i.id] = { url: pending.url, name: pending.name, product: pending.product };
      return {
        ...i,
        sel: (i.st === "pub" || i.draft) && selected.has(i.id) &&
          !(this.state.sheet === 'publish' && !this.state.run && i.publishLock),
        desc: i.line === "dedup" || i.line === "remix" ? i.desc : i.desc || d.descriptions[i.product] || "",
      };
    });
    const chats = { ...this.state.chats };
    for (const c of d.chats) {
      if (!chats[c.hotId]) chats[c.hotId] = this.chatState(c);
    }
    for(const i of [...items,...d.hot]){
      i.coverSource=i.img||'';i.img=this.resolvedMedia.get(i.coverSource)||localCover(i.id)||i.coverSource;
      i.videoSource=i.video||'';i.video=i.videoSource;
    }
    const arrivals=items.filter(i=>i.st==='pub'&&!this.state.items.some(old=>old.id===i.id&&old.st==='pub')).map(i=>i.id);
    const reconcile=()=>{
      this.publishReview.reconcile(items,reviewAtStart);
      this.setState({...drafts,items,newLink,cart,chats},false);
    };
    // A required idle-poll reconciliation still updates every row, but React
    // may yield between components so scrolling/input do not wait for the table.
    // Explicit actions keep their normal, immediate render priority.
    if(idlePoll&&this.state.sheet==='publish'&&!this.state.run&&!this.state.fold)startTransition(reconcile);
    else reconcile();
    void this.restorePublishReview().then(()=>{
      if(this.publishOpenRequested&&!this.stopped)this.openReviewSheet(false);
    });
    if(this.state.sheet==='publish'&&!this.state.run&&arrivals.length){
      const repeatIds=arrivals.filter(id=>items.some(item=>item.id===id&&item.sourceVideoId));
      if(repeatIds.length)this.appendPublishRows(repeatIds,{},false);
      if(this.publishSheetAutoAppend&&!this.publishSheetTouched)this.appendPublishRows(arrivals);
      else if(this.publishSheetFollowsReview){
        const added=arrivals.filter(id=>this.publishReview.has(id)&&!this.state.batchIds?.includes(id));
        if(added.length)this.appendPublishRows(added,{},false);
      }
    }
    if(this.state.sheet==='preview')void this.loadPreview(this.state.hotPvId?d.hot.find(i=>i.id===this.state.hotPvId):items.find(i=>i.id===this.state.pvId));
    this.workspaceSnapshot = {source: d, data: snapshot, revision: this.workspaceRevision};
    await this.refreshNativeState(items);
  }
  private async refreshNativeState(items=this.state.items){
    void loadWorkspaceIntros(this);
    void this.refreshDownloadFolder();
    void this.refreshWithdrawal(items);
    const host = bridge(!!this.dto?.config.enableMock);
    if (!this.unlisten && host?.onEvent)
      this.unlisten = host.onEvent((e) => this.hostEvent(e, !!host.isMock));
    await this.refreshCaptureReadState(host);
    void this.refreshCommentSelection();
    if(host?.exports?.pending)try{this.receiveExportChoices(await host.exports.pending(),true);}catch{}
    if(host?.drafts)try{await this.refreshDraftStorage(false);}catch{}
  }
  stopped = false;
  onVisible?: () => void;
  hostEvent(e: any, mock: boolean) {
    if (this.stopped) return;
    if(e.type==='folder_progress'){
      const p=e.progress,reading=this.state.folderReading;
      if(!reading||reading.waiting||!Number.isInteger(p?.done)||!Number.isInteger(p?.total)||p.done<0||p.total<0||p.done>p.total)return;
      this.setState({folderReading:{...reading,progress:{done:p.done,total:p.total}}});return;
    }
    if(e.type==='submit_progress'){
      const p=e.progress,keys=this.submitFileKeys;
      if(!this.submitting||this.state.submitFeedback?.phase!=='copying'||!keys.length||!Array.isArray(p?.fileKeys)||p.fileKeys.length!==keys.length||!keys.every(k=>p.fileKeys.includes(k)))return;
      if(!['checking','copying','verifying','documents','done'].includes(p.stage)||![p.completedVideos,p.totalVideos,p.videoIndex,p.completedBytes,p.totalBytes].every(Number.isFinite)||p.totalVideos!==keys.length||p.totalBytes<0||p.completedBytes<0||p.completedBytes>p.totalBytes||p.completedVideos<0||p.completedVideos>p.totalVideos)return;
      this.setState({submitFeedback:{...this.state.submitFeedback,progress:p}});return;
    }
    if(e.type==='draft_import'&&e.progress?.videoId){this.setState({importProgress:{...this.state.importProgress,[e.progress.videoId]:e.progress}});return;}
    if(e.type==='export_candidates'){this.receiveExportChoices(e.choices);return;}
    if(e.type==='export_problem'){this.setState({exportProblems:{...this.state.exportProblems,[e.videoId]:e.message}});return;}
    if(e.type==='comment_selection_changed'){void this.refreshCommentSelection();return;}
    if(e.type==='stats_updated'||e.type==='video_updated'){void this.refreshCaptureReadState(this.quietHost(),true).then(()=>this.refreshPublishView());return;}
    // Digital/making progress belongs to its own page. Previously even an
    // unhandled host event toggled busy twice and rebuilt every workbench card.
    if(!mock||e.type!=='mock_ready')return;
    if (this.busy) {
      setTimeout(() => this.hostEvent(e, mock), 100);
      return;
    }
    void this.act(async () => {
      if (mock && e.type === "mock_ready") {
        await api("/workspace/mock-events", {
          method: "POST",
          body: {
            events: e.files.map((f) => ({
              client_event_id: crypto.randomUUID(),
              video_id: f.videoId,
              type: "ready",
              occurred_at: this.now(),
              data: {draft:true},
            })),
          },
        });
        await this.load();
        this.say(e.files.length + " 条草稿好了，先到“剪映里”导入");
      } else if (e.type === "stats_updated" || e.type === "video_updated")
        await this.load();
    });
  }
  start() {
    this.stopped = false;
    this.captureReadActive = true;
    this.componentDidMount(true);
    window.addEventListener('storage',this.syncReviewStorage);
    window.addEventListener('online',this.flushReviewMarks);
    window.addEventListener('online',this.flushPublishDrafts);
    window.addEventListener('beforeunload',this.warnUnsavedWorkspace);
    this.syncReviewStorage();
    const previousRefresh=this.refreshTask;
    void this.refreshWorkspace().then(async () => {
      if (!this.stopped && (previousRefresh || !this.dto)) await this.refreshWorkspace();
      if (this.stopped || !this.dto || this.startupRecovery || this.state.run) return;
      this.startupRecovery = true;
      const host = bridge(!!this.dto.config.enableMock);
      await this.restorePublishProgress(host);
      if(this.state.run)return;
      if (host && this.dto.pendingRecords?.length) await this.recoverPublishingRecords(host,'startup');
    }).catch(error => { if (!this.stopped) this.say(error.message || '暂时没核对完上次发布', true); });
    // 11-04: no polling while 好麦 is minimized or hidden; one refresh when it comes back.
    this._poll = setInterval(() => {
      if (!this.busy && !document.hidden) void this.refreshPublishView(true);
    }, 15000);
    if (!this.onVisible) { this.onVisible = () => { if (!document.hidden && !this.stopped) { this.syncReviewStorage(); void loadWorkspaceIntros(this); if(!this.busy) void this.refreshPublishView(); } }; document.addEventListener("visibilitychange", this.onVisible); }
  }
  refreshWorkspace(idlePoll=false){
    if(!idlePoll)this.workspaceSnapshot=undefined;
    if(this.refreshTask)return this.refreshTask;
    return this.refreshTask=this.load(this.dto?20000:60000,idlePoll).then(()=>this.timeoutNotice.success()).catch(async e=>{if(this.stopped)return;if(this.timeoutNotice.failure(e,m=>this.say(m)))return;if(e.status===401){await invalidateSession();this.onLogout();}else this.say(e.message||'暂时没读到最新状态，稍后再试');}).finally(()=>{this.refreshTask=undefined;});
  }
  private publishRefreshTask?: Promise<void>;
  private lastPublishCheckAt = 0;
  // 11-07 hotfix: the same unresolved rows are auto-checked at most 3 more times (2, 12, 42 min),
  // then wait until the rows change or the page reloads. Old failed rows used to reopen Chrome every 2 minutes forever.
  private publishCheckKey = "";
  private publishCheckRound = 0;
  private captureReadState?:any;
  private captureReadActive=false;
  private captureReadObservedAt=0;
  private captureReadKey='';
  private captureReadUnlisten?:()=>void;
  private captureReadHost?:any;
  private captureBlockedAccounts=new Set<string>();
  private captureRecoveryMarks=new Map<string,number>();
  private captureRecoveryPending=new Set<string>();
  private captureLoginChecks=new Map<string,string>();
  private captureBatch?:{ids:Set<string>;batch:number;total:number;deadline:number};
  private captureMessages=new Map<string,{signature:string;message:string}>();
  private captureHint(item:any){
    const id=item?.publicationId||item?.publication_id;
    const active=this.captureBatch;
    if(active?.ids.has(id)){
      const remaining=Math.max(0,Math.ceil((active.deadline-Date.now())/1000));
      return '正在核对第 '+active.batch+'/'+active.total+' 批，最多再等 '+remaining+' 秒';
    }
    const last=this.captureMessages.get(id);
    return last&&last.signature===this.captureCheckSignature(item)?last.message:'';
  }
  private captureCheckSignature(item:any){return (item.updatedAt??item.updated_at??'')+':'+(this.captureRecoveryMarks.get(item.accountId||item.account_id)||0);}
  private captureLoginCheckDone(item:any){return this.captureLoginChecks.get(item.publicationId||item.publication_id)===this.captureCheckSignature(item);}
  private receiveCaptureReadState(state:any){
    const key=JSON.stringify([state?.status,state?.done,state?.completedAt,state?.problems?.map((p:any)=>[p.accountId,p.result])]);
    if(key!==this.captureReadKey){this.captureReadKey=key;this.captureReadObservedAt=this.now();}
    this.captureReadState=state;
  }
  private async refreshCaptureReadState(host:any,refresh=false){
    const reader=host?.videoData;
    if(!reader||this.stopped||!this.captureReadActive)return;
    const changed=this.captureReadHost!==reader;
    if(!changed&&!refresh)return;
    if(changed){
      this.captureReadUnlisten?.();this.captureReadHost=reader;
      this.captureReadState=undefined;this.captureReadKey='';
      try{this.captureReadUnlisten=reader.subscribe?.((state:any)=>{
        if(this.stopped)return;
        this.receiveCaptureReadState(state);
        void this.refreshPublishView();
      });}catch{/* A partial old bridge can still use server login state. */}
    }
    const previous=this.captureReadState;
    try{const state=await reader.getState();if(!this.stopped&&this.captureReadState===previous)this.receiveCaptureReadState(state);}catch{/* Old hosts may not expose video-read state. */}
  }
  private automaticPublishRecords(){
    const pending=this.dto?.pendingRecords||[],blocked=new Set<string>();
    for(const item of pending){
      const login=publicationLoginReason(item,this.captureReadState,this.captureReadObservedAt);
      if(login||item.accountRead?.loginRequiredAt!=null)blocked.add(item.accountId);
    }
    // A recovery is an observed blocked -> readable edge, not each successful
    // account-read upload. Consume its one-off allowance before native I/O.
    for(const item of pending){
      const id=item.accountId;
      if(blocked.has(id))this.captureBlockedAccounts.add(id);
      else if(this.captureBlockedAccounts.delete(id)){
        this.captureRecoveryMarks.set(id,(this.captureRecoveryMarks.get(id)||0)+1);
        this.captureRecoveryPending.add(id);
      }
    }
    return pending.filter((item:any)=>{
      return publicationNeedsCheck(item,this.now())&&!blocked.has(item.accountId);
    });
  }
  async refreshPublishView(idlePoll=false){
    if(this.publishRefreshTask)return this.publishRefreshTask;
    if(this.state.run && !['done','review'].includes(this.state.run.phase)){
      this.publishRefreshTask=this.restorePublishProgress(this.quietHost()).finally(()=>{this.publishRefreshTask=undefined;});
      return this.publishRefreshTask;
    }
    this.publishRefreshTask=(async()=>{
      const jobId=this.activeJob?.id;
      if(jobId){
        const job=await this.refreshActivePublishJob();
        if(!job||!this.state.run)return;
        const run=refreshPublicationRun(this.state.run,job.items);
        this.setState({run,...(run.phase==='done'&&this.state.extra==='publish-error'?{extra:null}:{})});
      }
      // 15 秒空闲轮询且没在发布时走滚动卡的快路径；其余一律完整核对
      await this.refreshWorkspace(idlePoll&&!this.state.run);
      const host=this.quietHost();
      const previousCheck=this.lastPublishCheckAt;
      await this.recoverPublishingRecords(host);
      if(this.lastPublishCheckAt!==previousCheck){
        if(jobId&&this.activeJob?.id===jobId&&this.state.run){
          const job=await this.refreshActivePublishJob();
          if(job&&this.state.run){
            const run=refreshPublicationRun(this.state.run,job.items);
            this.setState({run,...(run.phase==='done'&&this.state.extra==='publish-error'?{extra:null}:{})});
          }
        }
      }
    })().catch(error=>{if(!this.stopped)this.say(error.message||'发布结果暂时没更新，稍后继续核对');}).finally(()=>{this.publishRefreshTask=undefined;});
    return this.publishRefreshTask;
  }
  stop() {
    this.downloadControl.stopped=true;
    this.captureReadActive=false;
    if(this.draftPickFrame!==undefined)cancelAnimationFrame(this.draftPickFrame);
    this.answerDuplicate(false);
    this.stopped = true;
    this.recentDiscardsRequest?.abort();
    this.requestedDraftDay=undefined;
    this.requestedPubDay=undefined;
    this.previewAttempt=undefined;
    this.loadEpoch++;
    this.submitEpoch++;
    clearTimeout(this.submitCloseTimer);
    clearTimeout(this.reviewUndoTimer);
    this.stopReviewUpdates?.();
    this.stopPublishReviewUpdates?.();
    this.componentWillUnmount();
    this.clearCardScans();
    clearInterval(this._poll);
    window.removeEventListener('storage',this.syncReviewStorage);
    window.removeEventListener('online',this.flushReviewMarks);
    window.removeEventListener('online',this.flushPublishDrafts);
    window.removeEventListener('beforeunload',this.warnUnsavedWorkspace);
    clearTimeout(this.publishDraftRetry);
    if (this.onVisible) { document.removeEventListener("visibilitychange", this.onVisible); this.onVisible = undefined; }
    this.unlisten?.();
    this.unlisten=undefined;
    this.captureReadUnlisten?.();this.captureReadUnlisten=undefined;this.captureReadHost=undefined;
  }
  // Rendered cover components own visibility and network queuing. Keep native
  // folder covers immediately available without requiring a matching card DOM.
  queueCovers(){
    for(const item of [...(this.state.items||[]),...(this.hotItems||[])]){
      const cached=this.resolvedMedia.get(item.coverSource)||localCover(item.id);
      if(cached)item.img=cached;
    }
  }
  coverLoaded(item:any,image:string){
    if(this.stopped||!item.coverSource||!image.startsWith('blob:'))return;
    this.resolvedMedia.set(item.coverSource,image);
    // Remember the image already fetched by CoverImage. Native video posters
    // must reuse that blob rather than fetch the authenticated source again.
    for(const row of [...this.state.items,...(this.hotItems||[])])if(row.coverSource===item.coverSource)row.img=image;
  }
  coverFailed(item:any){
    if(this.stopped||!item.coverSource)return;
    for(const row of [...this.state.items,...(this.hotItems||[])])if(row.coverSource===item.coverSource)row.img='';
    this.onChange();
  }
  async loadPreview(item:any){
    const opened=this.openedPreview?.id===item?.id?this.openedPreview:undefined;
    const url=opened?.url||item?.videoSource;if(!url||this.stopped)return;
    // The mounted player owns auth, the two-slot lease and cancellation.
    if(opened){opened.video=url;opened.pending=false;}
    else item.video=url;
    this.onChange();
  }
  async requestPreview(item:any,hot=false,message=''){
    const opened={id:item.id,hot,url:'',video:'',pending:false,message};this.openedPreview=opened;this.onChange();
    const result=await api(hot?'/workspace/hot-preview':'/workspace/preview',{method:'POST',body:{videoId:item.sourceVideoId||item.id}});
    if(this.stopped||this.openedPreview!==opened)return result;
    opened.url=result.url||'';
    opened.pending=!!result.pending;
    if(opened.url)await this.loadPreview(item);
    else this.onChange();
    return result;
  }
  rowMetadata(id:string,body:any,options:{alias?:boolean;notifyError?:()=>boolean}={}){
    const current=this.state.items.find(i=>i.id===id);if(!current||current.publishLock)return;
    if (Object.hasOwn(body, 'accountId')) this.accountEdits.set(id, (this.accountEdits.get(id) || 0) + 1);
    if (Object.hasOwn(body, 'product')) this.productEdits.set(id, (this.productEdits.get(id) || 0) + 1);
    let record=this.rowSaves.get(id);
    if(!record){record={confirmed:{accountId:current.accountId,account:current.account,product:current.product,desc:current.desc,publishDescription:current.publishDescription,traffic:!!current.traffic,cartRequiresChoice:!!current.cartRequiresChoice},display:{},body:{},version:0,settledSerial:0,task:null};this.rowSaves.set(id,record);}
    // 同名一起填的行不再各记一次叫法（点的那条已经记了）；之后有人手动选，按手动的记。
    if (Object.hasOwn(body, 'product')) record.alias = options.alias !== false;
    Object.assign(record.body,body);record.version++;this.metadataSerial++;this.rowSaveErrors.delete(id);
    const display={...record.confirmed};
    if(Object.hasOwn(record.body,'accountId')){display.accountId=record.body.accountId;display.account=(this.publishAccountList||[]).find(a=>a.id===record.body.accountId)?.name||'';}
    if(Object.hasOwn(record.body,'product'))display.product=record.body.product;
    if(Object.hasOwn(record.body,'copy'))display.desc=record.body.copy;
    if(Object.hasOwn(record.body,'publishDescription'))display.publishDescription=record.body.publishDescription;
    if (typeof record.body.traffic === 'boolean') {
      display.traffic = record.body.traffic;
      display.cartRequiresChoice = !record.body.traffic;
    }
    record.display=display;
    this.setState({items:this.state.items.map(i=>i.id===id?{...i,...display}:i)});
    if(record.task)return record.task;
    record.task=(async()=>{
      for(;;){
        const version=record.version,change={...record.body},intended={...record.display};
        try{
          await api((current.sourceVideoId?'/workspace/publish-repeats/':'/workspace/videos/')+id,{method:'PATCH',body:change});
          if (typeof change.traffic === 'boolean' && change.traffic !== record.confirmed.traffic) {
            const cart = {...this.state.cart};
            delete cart[id];
            this.setState({cart});
          }
          record.confirmed=intended;
          if(current.dedupProductReview&&change.product){
            const cart={...this.state.cart},link=cart[id];
            if(link?.url&&!this.sameProduct(link.product||link.name||'',change.product))delete cart[id];
            this.setState({cart,items:this.state.items.map(i=>i.id===id?{...i,dedupProductReview:false}:i)});
          }
          if(version!==record.version)continue;
          if(change.product&&record.alias!==false){const word=this.productWord(current.file);if(word)try{const toastSeq=++this.productToastSeq;const saved=await api('/workspace/aliases',{method:'POST',body:{alias:word,product:change.product}});if(version===record.version&&!saved?.skipped&&toastSeq===this.productToastSeq)this.say('记住了：“'+word+'”就是'+change.product+'，下次直接认');}catch{this.say('产品已存好，叫法还没记住，下次再选一次');}}
          if(version!==record.version)continue;
          record.display=intended;this.rowSaveErrors.delete(id);break;
        }catch(error){
          if(error.status===401){await invalidateSession();this.onLogout();}
          if(version!==record.version)continue;
          const reason=error.message||'暂时没存好，请重新选一次';
          record.display={...record.confirmed};
          const lock=error.status===409&&(error.data?.publishLock ||
            (error.code==='PUBLISH_ROW_LOCKED'||error.code==='STATE_CHANGED'&&reason==='这条已经交给发布流程，先核对结果再改'?'locked':undefined));
          if(lock){
            this.rowSaveErrors.delete(id);
            this.setState({items:this.state.items.map(i=>i.id===id?{...i,...record.display,publishMetadataLock:lock}:i)});
            if(!this.stopped&&!options.notifyError)this.say(reason);
            break;
          }
          this.rowSaveErrors.set(id,reason);
          this.setState({items:this.state.items.map(i=>i.id===id?{...i,...record.display}:i)});
          if(!this.stopped&&(!options.notifyError||options.notifyError()))this.say(reason,true);break;
        }
      }
    })().finally(()=>{
      record.body={};record.task=null;record.settledSerial=++this.metadataSerial;this.onChange();
    });
    return record.task;
  }
  async waitForRowMetadata(allowFailed=false){
    for(;;){const tasks=[...this.rowSaves.values()].map(r=>r.task).filter(Boolean);if(!tasks.length)break;await Promise.all(tasks);}
    const rows=this.publishSheetItems(this.state.items.filter(i=>i.st==='pub'&&(!this.state.batchIds||this.state.batchIds.includes(i.id))));
    const failures=rows.flatMap((i,k)=>i.sel&&!pasteLock(i)&&this.rowSaveErrors.has(i.id)?['第'+(k+1)+'条：'+this.rowSaveErrors.get(i.id)]:[]);
    if(failures.length&&!allowFailed){this.say('有改动没存好，'+failures.join('；'),true);return false;}
    return true;
  }
  recognizeProduct(name: string) {
    const catalog = this.dto?.catalog;
    if (!catalog) return "";
    const names = catalog.recognitionNames || catalog.names;
    const fullname = [...names]
      .sort((a, b) => b.length - a.length)
      .find((p) => name.includes(p));
    if (fullname) return fullname;
    const alias = catalog.aliases.find((a) => name.includes(a.alias));
    if (alias) return alias.product;
    for (let n = 8; n >= 2; n--) {
      const matches = names.filter(
        (p) => p.length >= n && name.includes(p.slice(-n)),
      );
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) return "";
    }
    return "";
  }
  async readPublishFolder(droppedFiles?: File[], openPicker?: () => void) {
    if (this.state.folderReading) {
      this.say("上一个文件夹还在读，读完再拖");
      return;
    }
    if (this.state.run || this.state.sheet !== 'publish') return;
    // 第一批已经显示时，好麦可能还在对号。保留这次点选或拖入，等它完成再读。
    if (this.addingPublishFolder) {
      const revision = this.publishSheetRevision;
      this.setState({folderReading: {waiting: true, name: droppedFiles?.[0]?.name}});
      await this.addingPublishFolder;
      if (this.stopped) return;
      this.setState({folderReading: null});
      if (this.state.sheet !== 'publish' || this.state.run || revision !== this.publishSheetRevision) return;
    }
    if (this.busy) {
      this.say("上一个操作还在处理，稍后再加文件夹");
      return;
    }
    openPicker?.();
    return this.act(() => this.chooseFolder("publish", droppedFiles),true);
  }
  async chooseFolder(purpose: "submit" | "publish", droppedFiles?: File[]) {
    const h = this.host();
    if (!h) return;
    const sheetRevision = this.publishSheetRevision;
    if (purpose === "publish") {
      if (this.state.folderReading) {
        this.say("上一个文件夹还在读，读完再拖");
        return;
      }
      this.publishSheetTouched=true;
      this.setState({folderReading:{name:droppedFiles?.length===1?droppedFiles[0].name:""}});
    }
    try {
      if (purpose === "submit" && this.state.noDocFolder) this.setState({ noDocFolder: null });
      let chosen;
      try {
        chosen = await h.selectFolder({
          purpose,
          maxDepth: 2,
          skipPublished: true,
          document: this.state.subDoc,
          droppedFiles,
          ...(purpose==='publish'&&h.capabilities?.folderExportMatch===1?{folderExportMatch:true}:{}),
        });
      } catch (e: any) {
        // 没有文案的文件夹多半是想发视频：不只报“格式的文案”，在交给剪辑窗口里给一个“放进发布单”
        if (purpose === "submit" && e?.code === "DOCUMENT_REQUIRED") {
          this.submitSelection = null;
          this.setState({ sheet: "submit", picked: false, noDocFolder: { droppedFiles: droppedFiles || null } });
          return;
        }
        throw e;
      }
      if (!chosen || this.stopped) return;
      if (purpose === "publish" && (sheetRevision !== this.publishSheetRevision || this.state.sheet !== "publish" || this.state.run)) return;
      const skipped = [...(chosen.skipped || [])];
      const sheetFiles = new Set(this.state.items.filter(item => item.st === 'pub' && (this.state.batchIds?.includes(item.id) || item.sel)).map(item => item.fileKey));
      let inSheet = skipped.filter(name => /（在发布单里）$/.test(name)).length;
      let duplicates = 0;
      const seen = new Set();
      const skippedCounts = chosen.skippedCounts ? {...chosen.skippedCounts} : {
        namedPublished: skipped.filter(name => /已发|yf/i.test(name) && !/（(?:这个号已发|已发过)）$/.test(name)).length,
        alreadyPublished: skipped.filter(name => name.endsWith('（这个号已发）')).length,
      };
      const files = chosen.files
        .map(f => {
          if (purpose !== 'publish') return f;
          const account = this.dto.accounts.find(a => a.id === f.accountId)
            ?? this.dto.accounts.find(a => a.name === this.recognizeAccount(f.relativePath || f.filename));
          return {...f, accountId: account?.id ?? null, account: account?.name || ''};
        })
        .filter((f) => {
          const path = f.relativePath || f.filename;
          if(purpose==='publish'&&(sheetFiles.has(f.fileKey)||(f.made||f.exportMatched)&&this.state.items.some((item:any)=>item.id===f.videoId&&item.sel))){skipped.push(f.filename+'（在发布单里）');inSheet++;return false;}
          if (path.split(/[\\/]/).length > 3 || /已发|yf/i.test(path)) {
            skipped.push(path);
            if(/已发|yf/i.test(path))skippedCounts.namedPublished++;
            return false;
          }
          if (
            purpose === "publish" &&
            f.accountId &&
            this.dto.knownFiles.some(
              (k) =>
                k.fileKey === f.fileKey &&
                k.accountId === f.accountId &&
                k.status === "published" &&
                !(h.capabilities?.trafficRepost === 1 && k.traffic === true),
            )
          ) {
            skipped.push(f.filename + "（这个号已发）");
            skippedCounts.alreadyPublished++;
            return false;
          }
          if (purpose === 'publish') {
            if (seen.has(f.fileKey)) {
              skipped.push(f.filename + '（本次重复）');
              duplicates++;
              return false;
            }
            seen.add(f.fileKey);
          }
          return true;
        })
        .map((f) => {
          // 11-04: 新宿主按共享规则认过产品（带 productCandidates），认不出就是空，网页不再用旧规则补。
          const guessed = Array.isArray(f.productCandidates);
          if (guessed && purpose === "publish") this.hostProductCandidates.set(f.fileKey,
            f.productCandidates.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()).slice(0, 3));
          return {
            ...f,
            file: f.filename,
            product: f.product || (guessed ? "" : this.recognizeProduct(f.filename)),
            dur: f.dur || this.duration(f.duration),
          };
        });
      if (purpose === "publish") {
        const skipText = publishFolderSkipText(skipped, skippedCounts, inSheet, duplicates);
        this.folderSelection = { ...chosen, files, skipped, skipText };
        if (!files.length && inSheet && inSheet === skipped.length && !skippedCounts.namedPublished && !skippedCounts.alreadyPublished) {
          this.setState({fold:null});
          this.say("这些片子已经在单子里了（" + inSheet + " 条）");
          return;
        }
        this.setState({ sheet: "publish", fold: { stage: "list", off: {} } });
      } else {
        this.submitSelection = { ...chosen, files };
        this.setState({ picked: files.length > 0 });
        if (!files.length) this.say("没有找到可提交的视频");
      }
    } finally {
      if (purpose === "publish" && !this.stopped) this.setState({folderReading:null});
    }
  }
  duration(seconds: number) {
    return seconds
      ? Math.floor(seconds / 60) +
          ":" +
          String(Math.round(seconds % 60)).padStart(2, "0")
      : "";
  }
  references(files: any[], fromFolder: boolean) {
    return files.map((f, k) => {
      const accountId = fromFolder ? f.accountId : (
        this.dto?.accounts.find(
          (a) => a.name === this.recognizeAccount(f.filename),
        ) || this.dto?.accounts[k % this.dto.accounts.length])?.id;
      const product = fromFolder ? f.product :
        this.state.subDoc?.product ||
        f.product ||
        (Array.isArray(f.productCandidates) ? "" : this.recognizeProduct(f.filename));
      return {
        fileKey: f.fileKey,
        ...(fromFolder&&this.host()?.capabilities?.folderExportMatch===1&&f.exportMatched?{videoId:f.videoId}:{}),
        filename: f.filename,
        folderRef: f.folderRef || (fromFolder ? this.folderSelection.folderRef : this.submitSelection?.path) || "",
        duration: f.duration || 60,
        product,
        accountId: accountId || null,
        copy:
          fromFolder ? (f.made || f.exportMatched ? f.copy || '' : this.lastDescriptions[product] || '')
            : this.state.subDoc?.text || f.copy || "",
        ...(!fromFolder && /^data:image\/jpeg;base64,/.test(f.img || "") ? {draftThumbnail:f.img} : {}),
      };
    });
  }
  async registerFiles(origin: "submit"|"folder",files:any[],requirements="") {
    const capabilities=this.host()?.capabilities;
    const options=origin==='folder'?{...(capabilities?.trafficRepost===1?{trafficRepost:true}:{}),...(capabilities?.folderExportMatch===1?{folderExportMatch:true}:{})}:{};
    const groups:any[][]=[];let group:any[]=[];
    for(const file of files){const next=[...group,file],bytes=new TextEncoder().encode(JSON.stringify({origin,files:next,requirements,...options})).length;
      if(bytes>900000&&group.length){groups.push(group);group=[file];}else group=next;
      if(new TextEncoder().encode(JSON.stringify({origin,files:group,requirements,...options})).length>900000)throw new Error("这一条文案或草稿缩略图过大，请缩短后重试");
    }
    if (group.length) groups.push(group);
    let workspace: any;
    const accepted: string[] = [], duplicates: string[] = [], restored: string[] = [], reposted: string[] = [], recognized: string[] = [];
    const skipped = new Map<string, FolderSkipStatus>();
    for (const files of groups) {
      const r = await api("/workspace/files", {method: "POST", body: {origin, files, requirements,...options}});
      workspace = r.workspace;
      accepted.push(...r.accepted);
      duplicates.push(...r.duplicates);
      restored.push(...(r.restored || []));
      reposted.push(...(r.reposted || []));
      recognized.push(...(r.recognized || []));
      for (const {videoId, status} of (r.skipped || []) as FolderRegistrationSkip[]) skipped.set(videoId, status);
    }
    return {workspace, accepted, duplicates, restored, reposted, recognized, skipped};
  }
  clearSubmitResult() {
    if (!this.submitting) { clearTimeout(this.submitCloseTimer); this.setState({submitFeedback:null,submitArrivals:[]}); }
  }
  async bindSubmitted(h:any,epoch=this.submitEpoch) {
    if (this.submitBindingTask || !this.submitBindings.size) return;
    const files=[...this.submitBindings].map(([fileKey,videoId])=>({fileKey,videoId}));
    let succeeded=false;
    this.submitBindingTask=(async()=>{
      try {
        if(!h.bindVideos)throw Error();
        await h.bindVideos({files});
        if(this.stopped||epoch!==this.submitEpoch)return;
        for(const file of files)if(this.submitBindings.get(file.fileKey)===file.videoId)this.submitBindings.delete(file.fileKey);
        this.setState({submitBindWarning:''});
        succeeded=true;
      } catch {
        if(!this.stopped&&epoch===this.submitEpoch)this.setState({submitBindWarning:'已交上，但和本机对号没完成。点“重试对号”；若已重开，请选同一文件夹再提交一次。'});
      } finally { this.submitBindingTask=undefined;if(succeeded&&this.submitBindings.size&&!this.stopped&&epoch===this.submitEpoch)void this.bindSubmitted(h,epoch); }
    })();
    await this.submitBindingTask;
  }
  async submit() {
    if(this.submitting){this.say('正在交，别重复点');return;}
    if(this.state.sheet==='submit'&&this.state.submitFeedback?.phase==='success'){this.say('这些片子已经交过了，在“正在做”里');return;}
    const h = this.host();
    if (!h) return;
    if (!this.state.picked || !this.submitSelection?.files.length) {
      this.say("先选一个文件夹");
      return;
    }
    // 11-29 用户定：这一批里有正文牌子和产品对不上、还没确认过的，先弹一次确认；点“确认没错，接着交”才交。
    const brandRows=brandConfirmRows(this.references(this.submitSelection.files.slice(0,this.state.subDoc?1:200),false)
      .map((f,k)=>({label:'第 '+(k+1)+' 段 · '+f.product,product:f.product,text:f.copy||''})));
    if(brandRows.length){this.setState({brandConfirm:{rows:brandRows,proceed:()=>{this.setState({brandConfirm:null});void this.submit();}}});return;}
    this.clearSubmitResult();
    const finish=beginButtonFeedback(),epoch=this.submitEpoch;
    this.submitting=true;
    this.setState({submitFeedback:{phase:'copying',text:'正在交给剪辑，视频大的要几分钟，别关好麦'},submitBindWarning:''});
    let phase='copying',succeeded=false;
    try {
    const selected=this.references(this.submitSelection.files.slice(0,this.state.subDoc?1:200),false);
    this.submitFileKeys=selected.map(f=>f.fileKey);
    const files=await this.confirmDuplicates(h,selected);
    if(!files.length){this.setState({submitFeedback:null});return;}
    if(this.stopped||epoch!==this.submitEpoch)return;
    if(h.isMock)for(let k=0;k<files.length;k++){
      const image=this.submitSelection.files.find(f=>f.fileKey===files[k].fileKey)?.img;if(!image)continue;
      const response=await fetch(image),bitmap=await createImageBitmap(await response.blob()),canvas=document.createElement("canvas");canvas.width=Math.min(160,bitmap.width);canvas.height=Math.max(1,Math.round(bitmap.height*canvas.width/bitmap.width));canvas.getContext("2d")!.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();files[k].draftThumbnail=canvas.toDataURL("image/jpeg",0.65);
    }
    const ack = await h.submit({
      files,
      requirements: this.state.requirements,
      document: this.state.subDoc,
    });
    if (!files.every((f) => ack.acceptedFileKeys.includes(f.fileKey)))
      throw new Error("好麦没有接收全部原片，请确认后重试");
    phase='registering';
    this.setState({submitFeedback:{phase,text:'视频已拷好，正在登记给剪辑，别关好麦'}});
    for(const f of files)if(/^[a-f0-9]{64}$/.test(ack.contentHashes?.[f.fileKey]||''))f.contentSha256=ack.contentHashes[f.fileKey];
    const r = await this.registerFiles("submit",files,this.state.requirements);
    const bound = r.workspace.items
      .filter((i) => files.some((f) => f.fileKey === i.fileKey))
      .map((i) => ({ fileKey: i.fileKey, videoId: i.id }));
    if(this.stopped||epoch!==this.submitEpoch)return;
    const replacements=new Set<string>(ack.replacementVideoIds||[]);
    const arrivals=[...new Set([...r.accepted,...r.duplicates.filter(id=>replacements.has(id))])];
    const n=arrivals.length,m=r.duplicates.filter(id=>!replacements.has(id)).length;
    const text=m?'交上 '+n+' 条；另外 '+m+' 条之前已交过，这次已跳过':'已交给剪辑 '+n+' 条，去“正在做”看';
    // Registration is the receipt. Paint it before any native binding or refresh.
    const previous=new Map(this.state.items.map(i=>[i.id,i]));
    this.loadEpoch++;this.dto=r.workspace;this.loadedAt=Date.now();
    const items=r.workspace.items.map(i=>({...i,img:previous.get(i.id)?.img||'',sel:previous.get(i.id)?.sel||false,desc:i.desc||r.workspace.descriptions[i.product]||''}));
    this.setState({items,tab:'make',submitArrivals:arrivals,submitFeedback:{phase:'success',text,n,m,at:Date.now()}});
    succeeded=true;
    // Briefly keep the original action's check visible, then reveal all cards together.
    this.submitCloseTimer=setTimeout(()=>{if(this.state.sheet==='submit'&&this.state.submitFeedback?.phase==='success')this.setState({sheet:null,picked:false,subDoc:null});},500);
    for(const item of bound)this.submitBindings.set(item.fileKey,item.videoId);
    void this.bindSubmitted(h,epoch);
    // Refresh may itself await the native poll. It must never hold the receipt.
    void this.load().catch(()=>{});
    } catch(e) {
      if(this.stopped||epoch!==this.submitEpoch)return;
      const reason=phase==='copying'&&typeof e.message==='string'&&/\p{Script=Han}/u.test(e.message)&&e.message.length<=180&&!/[A-Z]:[\\/]|\\\\|https?:/i.test(e.message)?e.message:'';
      const text=phase==='copying'?'视频还没拷好，没能交给剪辑。'+(reason?reason+'。':'')+'请检查原片和文件夹连接，再点提交；同一批会跳过已交的片子。':'原片已拷好，但没登记成功。请检查网络，再点提交；同一批会跳过已登记的片子。';
      this.setState({submitFeedback:{phase:'failed',text}});
      if(e.status===401){await invalidateSession();this.onLogout();}
    } finally {this.submitting=false;this.submitFileKeys=[];this.onChange();finish(succeeded);}
  }
  async addFolder() {
    if (!this.host()) return;
    this.publishSheetTouched=true;
    const fold = this.state.fold;
    if (this.state.folderReading || this.state.run) return;
    const chosen = this.folderSelection.files.filter((_, k) => !fold?.off[k]);
    if (!chosen.length) {
      this.say("先勾要加的视频");
      return;
    }
    const files = this.references(chosen, true).map((file, index) => {
      const parent = chosen[index].relativePath?.split(/[\\/]+/).at(-2);
      const name = parent && parent !== "." && parent !== ".." ? parent : this.folderSelection.name;
      const folderName = (name || "").trim().slice(0, 100);
      return folderName ? {...file, folderName} : file;
    });
    const r = await this.registerFiles("folder",files);
    const registered=r.workspace.items.filter(i=>files.some(f=>f.fileKey===i.fileKey));
    for(const item of registered){const file=chosen.find(f=>f.fileKey===item.fileKey);if(file?.img)rememberLocalCover(item.id,file.img);}
    // Show registration and local covers before a potentially long host bind.
    const existing=new Set(this.state.items.map(i=>i.id));
    const added=registered.filter(i=>!existing.has(i.id)).map(i=>({...i,sel:true,img:localCover(i.id),coverSource:i.img||'',videoSource:i.video||'',video:i.video||''}));
    const blocked=new Set(r.skipped.keys());
    const accepted=new Set(registered.filter(i=>i.st==='pub'&&!blocked.has(i.id)).map(i=>i.id));
    const restored = new Set(r.restored);
    this.loadEpoch++;
    this.appendPublishRows([...accepted],{
      items: this.state.items.concat(added).map(i => accepted.has(i.id) ? {...i,...registered.find(item=>item.id===i.id),sel:true,img:i.img||localCover(i.id)} : i),
      localMissing: Object.fromEntries(Object.entries(this.state.localMissing || {}).filter(([id]) => !accepted.has(id))),
      fold: null,
      tab: 'pub',
      discardUndo: this.state.discardUndo?.filter(item => !restored.has(item.videoId)),
      recentDiscards: this.state.recentDiscards?.filter(item => !restored.has(item.videoId)),
    });
    await this.host()?.bindVideos?.({files:r.workspace.items.filter(i=>files.some(f=>f.fileKey===i.fileKey)).map(i=>({fileKey:i.fileKey,videoId:i.id}))});
    if (bridge(!!this.dto.config.enableMock)?.isMock) {
      for (const id of r.accepted) {
        const registeredItem=registered.find(i=>i.id===id);
        const f = chosen.find(file=>file.fileKey===registeredItem?.fileKey);
        if (f?.img) {
          const response = await fetch(f.img);
          await api("/workspace/mock-cover?videoId=" + id, {
            method: "POST",
            file: new File([await response.blob()], "cover.jpg", {
              type: "image/jpeg",
            }),
          });
        }
      }
    }
    await this.load();
    const addedItems = this.state.items.filter(i => accepted.has(i.id));
    const needAccount = addedItems.filter(i => !i.account).length;
    const needProduct = addedItems.filter(i => !i.traffic && !i.product).length;
    const messages = ['加了 ' + addedItems.length + ' 条'];
    if(r.recognized.length)messages.push(new Set(r.recognized).size+' 条认回了原来的剪辑片');
    if (r.reposted.length) messages.push(r.reposted.length + ' 条流量视频以前发过，照样加进来了');
    if (restored.size) messages.push(restored.size + ' 条之前收掉了，已经放回');
    if (needAccount) messages.push(needAccount + ' 条要选号');
    if (needProduct) messages.push(needProduct + ' 条没认出产品（可以不填）');
    const skipLabels: Record<FolderSkipStatus, string> = {
      in_jianying: '在剪映里',
      published: '已经发过',
      making: '还在做',
      discarded: '收掉了（不是在这里收的，放不回）',
      scheduled: '已经定时',
    };
    const skipped = [...r.skipped].filter(([id]) => !accepted.has(id)&&!r.reposted.includes(id)).map(([, status]) => status);
    for (const [status, label] of Object.entries(skipLabels)) {
      const count = skipped.filter(value => value === status).length;
      if (count) messages.push(count + ' 条' + label);
    }
    this.say(messages.join('，'));
  }
  publishDescription(item: any) {
    return this.state.desc[item.id] ?? item.publishDescription ?? (item.traffic ? '' : item.desc) ?? '';
  }
  publishOriginal(item: any) {
    const {trafficOriginals,publishOriginals} = this.state;
    const original=publishOriginals[item.id];
    const value=item.traffic ? trafficOriginals[item.id] ?? true
      : (original?.accountId===(item.accountId||null)?original?.value:undefined)
        ?? this.originals[item.accountId] ?? this.originals[item.account] ?? true;
    const key=item.id+':'+item.accountId;
    if(!item.publishLock){this.lockedOriginals.delete(key);return value;}
    if(!this.lockedOriginals.has(key))this.lockedOriginals.set(key,value);
    return this.lockedOriginals.get(key);
  }
  publishColumnValue(row:any,key:string){
    if(key==='original'&&this.publishOriginalFrames.has(row.id))return this.publishOriginalFrames.get(row.id);
    return key==='original'?this.publishOriginal(row):key==='comment'?this.selectionFor(row).enabled:
      key==='traffic'?!!row.traffic:(this.state.aiLabels[row.id]||'无需标注')!=='无需标注';
  }
  publishRowSignature(row:any){
    const s=this.state,id=row.id;
    return JSON.stringify([row.accountId,row.product,row.publishDescription,!!row.traffic,!!row.sel,
      ...['desc','cart','newLink','sched','rowModes','manualTimes','pastedDates','pastedTimes','trafficOriginals','aiLabels','shortTitles'].map(key=>s[key]?.[id]),
      Object.entries(s.commentSelections||{}).filter(([key])=>key.startsWith(id+':')),s.publishOriginals[id]]);
  }
  animatePublishRow(id:string,key?:string,locked=false){
    if(document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const row=document.querySelector('.publish-item[data-video-id="'+id+'"]'),clip=row?.closest('.sh-bd');
    if(!row||!clip)return;
    const r=row.getBoundingClientRect(),c=clip.getBoundingClientRect();if(r.bottom<c.top||r.top>c.bottom||r.bottom<0||r.top>innerHeight)return;
    const el=key?row.querySelector('[data-publish-column="'+key+'"]'):row.querySelector('.publish-row-flash');
    el?.animate(locked?[{transform:'translateX(0)'},{transform:'translateX(-3px)'},{transform:'translateX(3px)'},{transform:'translateX(0)'}]:
      [{transform:'translateY(4px)',opacity:.15},{transform:'translateY(0)',opacity:1}],{duration:locked?260:360,easing:'cubic-bezier(.2,.8,.3,1)'});
    if(!key)el?.animate([{opacity:0},{opacity:1,offset:.18},{opacity:0}],{duration:650});
  }
  flashPublishHint(id:string,text:string){
    this.setState({publishRowHints:{...this.state.publishRowHints,[id]:text}});
    setTimeout(()=>{if(this.state.publishRowHints?.[id]===text)this.setState({publishRowHints:{...this.state.publishRowHints,[id]:''}});},3000);
  }
  async changePublishColumn(row:any,key:string,value:boolean){
    const current=this.publishRows().find(item=>item.id===row.id&&!item.publishLock);
    if(!current||this.state.run)return;
    if(key==='original'){
      // 固定已提交行的显示，不能让同号的草稿开关带着它一起翻。
      this.publishRows().filter(item=>item.publishLock).forEach(item=>this.publishOriginal(item));
      if(current.traffic)this.setState({trafficOriginals:{...this.state.trafficOriginals,[current.id]:value}});
      else{
        const publishOriginals={...this.state.publishOriginals};
        for(const item of this.publishRows())if(!item.publishLock&&!item.traffic&&item.accountId===current.accountId)
          publishOriginals[item.id]={accountId:item.accountId||null,value};
        this.setState({publishOriginals});
      }
      this.clearPublishPasteNote(current.id,'original');
    }else if(key==='comment'){
      const {key:id}=this.selectionFor(current);this.setState({commentSelections:{...this.state.commentSelections,[id]:value}});
    }else if(key==='traffic'){
      this.setTraffic([current],value);await this.rowSaves.get(current.id)?.task;
    }else{
      const old=this.state.aiLabels[current.id]||'无需标注';
      this.setState({aiLabels:{...this.state.aiLabels,[current.id]:value?(old==='无需标注'?'含AI生成内容':old):'无需标注'}});
      this.clearPublishPasteNote(current.id,'aiLabel');
    }
  }
  async togglePublishRowColumn(id:string,key:string){
    if(this.publishColumnBusy||this.state.run)return;
    const row=this.publishRows().find(item=>item.id===id&&!item.publishLock);if(!row)return;
    const linked=key==='original'&&!row.traffic?this.publishRows().filter(item=>!item.publishLock&&!item.traffic&&item.accountId===row.accountId):[row];
    await this.changePublishColumn(row,key,!this.publishColumnValue(row,key));
    linked.forEach(item=>this.animatePublishRow(item.id,key));
    if(linked.length>1)this.flashPublishHint(id,(row.account||'这个号')+'的 '+linked.length+' 条一起改了');
  }
  async togglePublishColumn(key:string){
    if(this.publishColumnBusy||this.state.run||this.publishPasteSaving)return;
    const rows=this.publishSheetItems(this.publishRows()),editable=rows.filter(row=>!row.publishLock);
    if(!editable.length)return;
    const value=!editable.every(row=>this.publishColumnValue(row,key)),revision=this.publishSheetRevision;
    if(key==='original')this.publishOriginalFrames=new Map(editable.map(row=>[row.id,this.publishOriginal(row)]));
    this.publishColumnBusy=true;this.onChange();let skipped=0;
    try{for(const row of rows){
      if(this.state.sheet!=='publish'||this.state.run||revision!==this.publishSheetRevision)break;
      const current=this.publishRows().find(item=>item.id===row.id);if(!current)continue;
      if(current.publishLock){
        skipped++;this.animatePublishRow(row.id,key,true);
        const pending=this.dto?.pendingRecords?.find(item=>(item.repeatId||item.videoId)===row.id);
        this.flashPublishHint(row.id,this.captureHint(pending)||current.publishLockReason||'已排上 · 改不了');
      }
      else{await this.changePublishColumn(current,key,value);this.publishOriginalFrames.delete(row.id);this.onChange();this.animatePublishRow(row.id,key);}
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches)await new Promise(resolve=>setTimeout(resolve,85));
    }}finally{this.publishOriginalFrames.clear();this.publishColumnBusy=false;this.setState({publishColumnSkip:{key,count:skipped}});
      setTimeout(()=>{if(this.state.publishColumnSkip?.key===key)this.setState({publishColumnSkip:null});},3200);}
  }
  setTraffic(rows: any[], traffic: boolean) {
    if (this.state.run) return;
    this.setState({cartOpen: null, nl: null, groupCartForm: null, productOpen: null});
    for (const row of rows) {
      if (!!row.traffic !== traffic) void this.rowMetadata(row.id, {traffic});
    }
  }
  canChooseCart(item: any) {
    return !item.traffic && !item.dedupProductReview && typeof this.rowSaves.get(item.id)?.body.traffic !== 'boolean';
  }
  productLinkFor(item:any){
    if (item.traffic) return {kind: 'none', link: null};
    if (item.dedupProductReview) return {kind:'missing',link:null};
    if (!this.canChooseCart(item)) return {kind: 'missing', link: null};
    const selected = this.state.cart[item.id];
    if (selected === '不挂车') return {kind: 'none', link: null};
    if(item.line==='dedup'&&selected?.url&&!this.sameProduct(item.product,selected.product||selected.name||''))
      return {kind:'missing',link:null};
    const link = selected || (!item.cartRequiresChoice && this.commonCarts.find(cart => this.sameProduct(item.product, cart.product)));
    return link?.url ? {kind: 'link', link} : {kind: 'missing', link: null};
  }
  sameProduct(left:string, right:string) {
    return this.productMatcher(left, right);
  }
  publishRows() {
    const {items, batchIds} = this.state;
    return items.filter(item => item.st === 'pub' && (!batchIds || batchIds.includes(item.id)) && this.canPublishQihaoRow(item));
  }
  async trafficPasteRows(rows: ReturnType<WorkspaceController['publishRows']>) {
    const host = this.host();
    if (!host?.makePublishSources) return rows;
    const ids = [...new Set(rows.filter(row => row.line === 'dedup' || row.line !== 'remix' && row.fileKey?.startsWith('make:'))
      .map(row => row.sourceVideoId||row.id))];
    if (!ids.length) return rows;
    const readBatch = async (videoIds: string[]) => {
      try { return await host.makePublishSources({videoIds}) || []; }
      catch { return []; } // 这批没读到来源时，仍可按副本自己的文件名认。
    };
    const batches = [];
    for (let i = 0; i < ids.length; i += 200) batches.push(readBatch(ids.slice(i, i + 200)));
    const sources = new Map((await Promise.all(batches)).flat().map(source => [source.videoId, source]));
    return rows.map(row => {
      const source = sources.get(row.sourceVideoId||row.id);
      return source ? {...row, sourceStem: source.sourceStem, sourceVersion: source.version,
        sourceId: source.sourceId, sourceFolderName: source.sourceFolderName} : row;
    });
  }
  selectedPublishRows() {
    return this.publishRows().filter(item => item.sel && !item.publishLock);
  }
  private setPublishRowsChecked(ids: ReadonlySet<string>, checked: boolean) {
    if (this.state.sheet !== 'publish' || this.state.run || !ids.size) return;
    const trackPaste = this.pasteFilled.size || this.pasteCheckboxes.size || this.publishPasteSaving;
    const items = this.state.items.map(row => {
      if (row.publishLock || !ids.has(row.id)) return row;
      if (trackPaste) this.pasteCheckboxes.set(row.id, {...this.pasteCheckboxes.get(row.id), checked});
      return !!row.sel === checked ? row : {...row, sel: checked};
    });
    this.publishSheetTouched = true;
    this.reschedule({items});
  }
  cartChoicesFor(product:string) {
    return [...this.commonCarts].sort((a,b) =>
      Number(this.sameProduct(product, b.product)) - Number(this.sameProduct(product, a.product)));
  }
  rowCartTargets(item:any, product:string) {
    if (!this.state.cartAll || !product) return [item];
    return [item, ...this.selectedPublishRows().filter(row =>
      row.id !== item.id && this.canChooseCart(row) && this.sameProduct(product, row.product))];
  }
  cartSelections(rows:any[], link:any, pasted: boolean) {
    const cart = {...this.state.cart};
    const newLink = {...this.state.newLink};
    for (const row of rows) {
      cart[row.id] = link || '不挂车';
      if (pasted) newLink[row.id] = link;
    }
    return {cart, newLink};
  }
  applyCarts(rows:any[], link:any, product:string, pasted = false) {
    this.setState({...this.cartSelections(rows, link, pasted), cartOpen: null, nl: null, groupCartForm: null});
    const name = link?.productName || link?.name;
    this.say(rows.length > 1
      ? rows.length + ' 条' + (product ? product : '没填产品的片子') + (link ? '都挂上了 ' + name : '都不挂车')
      : link ? '挂上了 ' + name : '这条不挂车');
  }
  chooseRowCart(id:string, link:any, pasted = false) {
    const row = this.publishRows().find(item => item.id === id && !item.publishLock);
    if (!row || !this.canChooseCart(row) || this.state.run) return;
    if(row.line==='dedup'&&row.product&&link&&!this.sameProduct(row.product,link.product||link.name||'')){
      this.say('这个挂车登记的是别的产品，请选这条去重片实际卖的商品');return;
    }
    const product = row.product || (link ? link.product || link.name : '');
    if (!row.product && product) void this.rowMetadata(id, {product});
    const targets = this.rowCartTargets(row, product);
    this.applyCarts(targets, link, product, pasted);
    for (const target of targets) this.clearPublishPasteNote(target.id, 'cart');
  }
  async saveNewCart(formKey:'nl'|'groupCartForm') {
    const form = this.state[formKey];
    if (!form || this.cartSaving) return;
    const row = formKey === 'nl' ? this.publishRows().find(item => item.id === form.id && !item.publishLock) : null;
    const group = formKey === 'groupCartForm' ? this.cartGroups().find(item => item.product === form.product) : null;
    if ((!row && !group) || (row && !this.canChooseCart(row))) return;
    const url = form.url.trim();
    if (!isProductLink(url)) {
      this.say(url ? '这个商品链接不完整，请重新复制后贴进来' : '先把新的商品链接贴进来', true);
      return;
    }
    const name = form.name.trim() || row?.product || group?.product;
    if (!name) { this.say('先写这个商品叫什么', true); return; }
    const product = row?.product || group?.product || name;
    this.cartSaving = true;
    this.onChange();
    try {
      await api('/workspace/product-links', {method: 'POST', body: {product, name, url}});
      if (this.state.sheet !== 'publish' || this.state[formKey] !== form || this.state.run) return;
      const link = {product, name, url, pasted: true};
      if (row) this.chooseRowCart(row.id, link, true);
      else this.chooseGroupCart(product, link, true);
    } catch (error) {
      this.say(error.message || '链接没存好，再试一次', true);
    } finally {
      this.cartSaving = false;
      this.onChange();
    }
  }
  cartGroups() {
    const groups: {product:string; rows:any[]}[] = [];
    for (const row of this.selectedPublishRows().filter(item => this.canChooseCart(item))) {
      const product = row.product || '';
      const group = groups.find(group => product ? this.sameProduct(group.product, product) : !group.product);
      if (group) group.rows.push(row);
      else groups.push({product, rows: [row]});
    }
    return groups;
  }
  cartGroupStatus(rows:any[]) {
    const selections = rows.map(row => this.productLinkFor(row));
    const first = selections[0];
    if (selections.every(item => item.kind === first.kind && item.link?.url === first.link?.url)) {
      if (first.kind === 'none') return '现在：不挂车';
      if (first.kind === 'missing') return '现在：要选挂车';
      return '现在：挂车 ' + (first.link.productName || first.link.name);
    }
    const counts = [['link', '挂车'], ['none', '不挂'], ['missing', '还没选']].flatMap(([kind, label]) => {
      const count = selections.filter(item => item.kind === kind).length;
      return count ? [count + ' 条' + label] : [];
    });
    return '现在：不一样（' + counts.join('，') + '）';
  }
  chooseGroupCart(product:string, link:any, pasted = false) {
    const group = this.cartGroups().find(group => group.product === product);
    if (group && (!link || product)) this.applyCarts(group.rows, link, product, pasted);
  }
  async applyPublishPaste(confirmedOrder?: string) {
    const s = this.state;
    if (s.sheet !== 'publish' || s.run || this.busy || this.publishPasteSaving || this.cartSaving) return;
    const request = ++this.publishPasteRequest;
    const startedRevision=this.publishSheetRevision;
    const timeEdits = new Map(this.publishRows().map(row=>[row.id,this.publishTimeEdits.get(row.id)||0]));
    if(confirmedOrder&&!await this.waitForRowMetadata(true))return;
    const text = s.publishPasteText;
    const changed = () => this.stopped || request !== this.publishPasteRequest || this.state.sheet !== 'publish' || startedRevision !== this.publishSheetRevision ||
      this.state.publishPasteText !== text || this.state.run || this.busy || this.publishPasteSaving || this.cartSaving;
    if (changed()) return;
    const traffic = isTrafficSheet(text);
    const bySource=new Map<string,any>();
    for(const row of this.publishRows()){
      const id=row.sourceVideoId||row.id, earlier=bySource.get(id);
      if(!earlier||pasteLock(earlier)&&!pasteLock(row)||
        !!pasteLock(earlier)===!!pasteLock(row)&&earlier.sourceVideoId&&!row.sourceVideoId)bySource.set(id,row);
    }
    let rows = [...bySource.values()];
    if (traffic) {
      try { rows = await this.trafficPasteRows(rows); }
      catch {
        if (!changed()) this.setState({publishPasteError: '好麦没读到去重片的原片记录，请重新粘一次', publishPastePreview: null});
        return;
      }
      if (changed()) return;
    }
    const plan = traffic
      ? planTrafficSheetPaste(text, rows, this.publishAccountList, this.now(), this.user.id, this.pasteFilled, this.publishPasteSelections,
        {date:s.startDate,time:s.startTime,mode:s.pubMode}, this.selectedPublishRows())
      : planPublishSheetPaste(text, rows, this.publishAccountList, this.today(), this.user.id, s.items.filter((item:any)=>item.st==='done'),
        {date:s.startDate,time:s.startTime,mode:s.pubMode});
    if ('error' in plan) {
      this.setState({publishPasteError: plan.error, publishPasteResult: [], publishPasteOrder: null, publishPastePreview: null});
      return;
    }
    // 甲版所有表格先对照再填；原有按名字顺序配对也包含在同一个对照中。
    const order = 'order' in plan ? plan.order : [];
    const preview=publishPastePreview(text,plan);
    if (confirmedOrder !== preview.signature) {
      this.clearPublishPasteUndo();
      this.setState({publishPanel:'paste',publishPasteError:'',publishPasteResult:[],publishPasteOrder:null,publishPastePreview:preview});
      return;
    }
    if (!preview.matched && preview.pendingSourceLines) return;
    // 空路径在对照里已指向具体的勾选条目，同片的其他发布安排不能替它接收这行。
    const orderedLines = new Set(order.map(item => item.line));
    const reserved = new Set<string>(order.map(item => item.rowId)), matched = new Map();
    const candidates=new Map<string,any[]>();
    for(const row of this.publishRows()){
      if(pasteLock(row))continue;
      const videoId=row.sourceVideoId||row.id;
      const group=candidates.get(videoId)||[];
      group.push(row);
      candidates.set(videoId,group);
    }
    // Reserve the rows that already have these settings before filling the rest.
    // The same table can arrive in a different order the next time it is pasted.
    for(const change of plan.changes){
      if (orderedLines.has(change.sheetLine)) {
        matched.set(change, change.row);
        continue;
      }
      const source=change.row as any,videoId=source.sourceVideoId||source.id;
      const accountId=change.accountId||source.accountId;
      const date=change.date||s.startDate,time=(change as TrafficPasteChange).time||s.startTime;
      const now=traffic?!change.date&&s.pubMode==='now':change.date===this.today()||!change.date&&s.pubMode==='now';
      const exact=candidates.get(videoId)?.find(row=>{
        if(!accountId||row.accountId!==accountId||reserved.has(row.id))return false;
        const timing=this.publishTiming(row.id,s);
        return now?!timing.isScheduled:timing.isScheduled&&timing.date===date&&timing.time===time;
      });
      if(exact){matched.set(change,exact);reserved.add(exact.id);}
    }
    const newRows:{id:string;videoId:string;source:any}[]=[];
    for(const change of plan.changes){
      const source=change.row as any,videoId=source.sourceVideoId||source.id;
      const existing=matched.get(change);
      if(existing){change.row=existing;continue;}
      if(reserved.has(source.id)){
        if(!this.dto?.publishRepeat){this.say('网站需要支持同一片子排多次',true);return;}
        const id=crypto.randomUUID();
        newRows.push({id,videoId,source});
        change.row={...source,id,sourceVideoId:videoId,accountId:null} as typeof change.row;
        timeEdits.set(id,0);
      }
      reserved.add(change.row.id);
    }
    const targets=new Map(plan.lines.filter(line=>line.change).map(line=>[line.line,line.change.row.id]));
    for(const issue of plan.issues){
      const target=targets.get(issue.line);
      if(target&&issue.ids?.length===1)issue.ids=[target];
    }
    const today = this.today();
    const schedules = {};
    for (const change of plan.changes) {
      const timed = 'traffic' in change ? change : undefined;
      if (timed?.deselect || !traffic && change.date === today ||
        plan.issues.some(issue=>issue.field==='date'&&issue.ids?.includes(change.row.id))) continue;
      schedules[change.row.id] = {date: change.date || s.startDate,
        time: timed?.time || s.startTime};
    }
    for (const change of plan.changes) {
      const timed=traffic?change as TrafficPasteChange:undefined;
      if (timed?.deselect||!traffic&&!change.date) continue;
      const schedule = schedules[change.row.id];
      const invalid = schedule && (timed?trafficScheduleIssue(schedule,this.now()):publishScheduleProblem(Date.parse(schedule.date+'T'+schedule.time+':00+08:00'),this.now()));
      if (invalid) {
        if(timed)timed.deselect = true;
        else delete schedules[change.row.id];
        plan.issues.push({kind: 'kind' in invalid?invalid.kind:'past',
          text:'text' in invalid?invalid.text:invalid.message+'，时间没改',field:'date',label:folderFileStem(change.row.file),ids:[change.row.id]});
      }
    }
    const revision = this.publishSheetRevision;
    this.publishSheetTouched = true;
    this.publishPasteSaving = true;
    const checksAtConfirm = new Map(this.pasteCheckboxes);
    this.publishPasteProgress = '0/' + plan.changes.length;
    this.setState({publishPasteError: '', publishPasteResult: [], publishPasteOrder: null,publishPastePreview:null});
    let undoEntries=[];
    const skippedRepeats=new Map<string,string>();
    try {
      if(newRows.length){
        const reply=await api('/workspace/publish-repeats',{method:'POST',body:{
          rows:newRows.map(({id,videoId,source})=>({id,videoId,pasteFrom:source.id,metadata:this.repeatMetadataFrom(source)})),
        }});
        if(this.stopped||this.state.sheet!=='publish'||revision!==this.publishSheetRevision)return;
        for(const row of reply?.skipped||[])skippedRepeats.set(row.id,row.publishLock);
        const created=newRows.filter(row=>!skippedRepeats.has(row.id));
        if(created.length)this.appendPublishRows(created.map(row=>row.id),{
          items:[...this.state.items,...created.filter(row=>!this.state.items.some(item=>item.id===row.id))
            .map(row=>this.newRepeatRow(row.id,row.source))],
        },false);
      }
      const results=[];
      for(const change of plan.changes){
        if(this.stopped||this.state.sheet!=='publish'||revision!==this.publishSheetRevision)break;
        const row=this.publishRows().find(item=>item.id===change.row.id),before=row&&this.snapshotPublishPasteRow(row);
        let result;
        try {
          result = skippedRepeats.has(change.row.id)?skippedPasteRow(change.row.id,skippedRepeats.get(change.row.id)!):
            await this.savePublishPasteRow(change, schedules[change.row.id], revision,
            timeEdits.get(change.row.id), orderedLines.has(change.sheetLine));
        } catch {
          result={id:change.row.id,filled:false,overwritten:false,instant:false,timeSkipped:false,fields:[],
            notes:[{field:'name',text:'这条的改动没存好，确认后再粘一次',failed:true}]};
        }
        if(this.stopped||this.state.sheet!=='publish'||revision!==this.publishSheetRevision)return;
        results.push(result);
        this.publishPasteProgress=results.length+'/'+plan.changes.length;
        if(result.notes.some(note=>note.failed))this.setState({publishPasteNotes:{...this.state.publishPasteNotes,[result.id]:result.notes}});
        else this.onChange();
        // Undo the paste without undoing a time the user entered while it saved.
        if(before&&result.timeSkipped)for(const key of ['sched','rowModes','manualTimes','pastedDates','pastedTimes'])
          before.local[key]={present:Object.hasOwn(this.state[key]||{},change.row.id),value:structuredClone(this.state[key]?.[change.row.id])};
        const current=this.publishRows().find(item=>item.id===change.row.id);
        const created=newRows.some(row=>row.id===change.row.id);
        if (before && current && this.pasteCheckboxes.get(current.id) !== checksAtConfirm.get(current.id))
          before.row.sel = this.pasteCheckboxes.get(current.id)?.checked ?? current.sel;
        if(!result.notes.some(note=>note.field==='publishLock')&&before&&current&&(created||before.signature!==this.publishRowSignature(current)||result.filled&&(!before.filled||change.matchedByFolder)))undoEntries.push({...before,created,after:this.publishRowSignature(current),edit:this.publishRowEdits.get(current.id)||0});
        if(current)this.animatePublishRow(current.id);
        if(!matchMedia('(prefers-reduced-motion: reduce)').matches)await new Promise(resolve=>setTimeout(resolve,100));
      }
      const draftsSaved=await this.flushPublishDrafts();
      if (this.stopped || this.state.sheet !== 'publish' || revision !== this.publishSheetRevision) return;
      const locks=new Map(this.state.items.map(item=>[item.id,pasteLock(item)]));
      for(const [index,result] of results.entries()){
        const lock=locks.get(result.id);
        if(lock)results[index]=skippedPasteRow(result.id,lock);
        else if(result.filled)this.pasteFilled.add(result.id);
      }
      undoEntries=undoEntries.filter(entry=>!locks.get(entry.id));
      const notes = {};
      const addNote = (id, field, text, accountId?) => {
        const rowNotes = notes[id] ||= [];
        if (!rowNotes.some(note => note.field === field && note.text === text)) rowNotes.push({field, text, accountId});
      };
      for (const issue of plan.issues) for (const id of issue.ids || []) addNote(id, issue.field, issue.text);
      for (const [index, result] of results.entries()) {
        for (const note of result.notes) addNote(result.id, note.field, note.text);
        if (!result.filled) continue;
        if (plan.changes[index].matchedByFolder) addNote(result.id, 'folderMatch', '按文件夹认的');
        const account = this.publishAccountList.find(a => a.id === plan.changes[index].accountId);
        if (account && account.ownerId !== this.user.id) {
          addNote(result.id, 'account', '号：' + account.name + '（' + account.ownerName + '名下）', account.id);
        }
      }
      const filled = results.filter(result => result.filled).length;
      const checkUndo = filled && draftsSaved ? this.applyPublishPasteChecks(plan, results, checksAtConfirm, undoEntries) : [];
      const folderMatched = results.filter((result, index) => result.filled && plan.changes[index].matchedByFolder).length;
      const folderSummary = folderMatched ? folderMatched + ' 条按文件夹认的' : '';
      const overwritten = results.filter(result => result.overwritten).length;
      const failures = results.filter(result => result.notes.some(note => note.failed)).length;
      const lockedDuringSave=results.filter(result=>result.notes.some(note=>note.field==='publishLock')).length;
      const skippedLocks=lockedDuringSave+plan.issues.filter(issue=>issue.kind==='locked'||issue.kind==='published').length;
      const timing = results.filter(result => !result.timeSkipped && result.notes.some(note => note.field === 'date')).length;
      const timeSkipped = results.filter(result => result.timeSkipped).length;
      const fields = ['号','时间','原创','标注','描述','挂车'].filter(field=>results.some(result=>result.fields.includes(field)));
      const instant = results.filter(result => result.instant).length;
      const summary = ['填好了 ' + filled + ' 条', ...(folderSummary ? [folderSummary] : []), ...(instant ? [instant + ' 条日期是今天，改成马上发'] : []),
        ...(order.length ? [order.length + ' 行没写视频路径，按名字顺序对上的'] : []),
        ...(traffic ? trafficPasteMessages(plan.issues) : publishPasteMessages(plan.issues))];
      if (overwritten) summary.push('覆盖了 ' + overwritten + (traffic ? ' 条原有的号或描述' : ' 条原有的号、描述或挂车'));
      if (timing) summary.push(timing + (traffic ? ' 条定时不能用，先没勾，见发布单红字' : ' 条定时时间已经过去了，时间没改'));
      if (timeSkipped) summary.push(timeSkipped + ' 条时间没改，见发布单红字');
      if (failures) summary.push(failures + ' 条有改动没存好，见发布单红字');
      if (lockedDuringSave) summary.push(lockedDuringSave+' 条已交给发布流程，粘表跳过');
      if (!draftsSaved) summary.push(draftSaveMessage);
      this.setState({publishPasteResult: summary, publishPasteNotes: notes, publishPasteText: '',
        publishPasteSummary:['填好了 '+filled+' 条',skippedLocks?skippedLocks+' 条已交给发布流程，跳过':'',folderSummary,fields.join('、'),timeSkipped?timeSkipped+' 条时间没改':'',
          ...(!traffic?publishPasteMessages(plan.issues.filter(issue=>issue.kind==='extraBlank'||issue.kind==='layout')):[])].filter(Boolean).join(' · '),
        ...(this.state.publishPanel === 'paste' ? {publishPanel: null} : {})});
      this.publishPasteUndo={entries:undoEntries,checks:checkUndo,revision,expires:Date.now()+30_000};
      this.setState({publishPasteUndoAvailable:!!(undoEntries.length || checkUndo.length)});
      this.publishPasteUndoTimer=setTimeout(()=>this.clearPublishPasteUndo(),30_000);
    } catch(error) {
      if(!this.stopped&&revision===this.publishSheetRevision)this.setState({publishPasteError:error.message||'新增发布安排没存好，请再试一次'});
    } finally {
      this.publishPasteSaving = false;
      this.publishPasteProgress = '';
      if (!this.stopped) this.onChange();
    }
  }
  private applyPublishPasteChecks(plan:PublishPastePlan | TrafficPastePlan, results:PasteRowResult[],
    atConfirm:ReadonlyMap<string, PasteCheckbox>, undoEntries:{id:string; edit:number; after:string}[]):PasteCheckboxUndo[] {
    const outcomes = new Map(results.map(result => [result.id, result]));
    const mentioned = new Set([...outcomes.keys(), ...plan.issues.flatMap(issue => issue.ids || [])]);
    const rows = this.publishRows();
    // 带货表的待审和错列行只有名称。沿用文件名、显示名和文件夹的配对规则，免得把跳过的行写成“表里没有”。
    const skippedNames = plan.issues.filter(issue => ['pending', 'layout', 'extraBlank'].includes(issue.kind) && issue.label)
      .map(issue => folderFileStem(issue.label));
    for (const name of new Set(skippedNames)) {
      const key = nameKey(name);
      const named = rows.filter(row => nameKey(folderFileStem(row.file)) === key || nameKey(row.displayName || '') === key);
      const match = resolvePublishPasteRow(name, rows, named);
      for (const candidate of match.row ? [match.row] : match.matches || []) mentioned.add(candidate.id);
    }
    for (const choice of 'sourceChoices' in plan ? plan.sourceChoices : []) {
      if (choice.selected) continue;
      for (const candidate of choice.candidates) for (const copy of candidate.copies) mentioned.add(copy.id);
    }
    const invalidDates = new Set(plan.issues.filter(issue => issue.field === 'date').flatMap(issue => issue.ids || []));
    const undo:PasteCheckboxUndo[] = [];
    const changed = new Map<string, boolean>();
    for (const row of rows) {
      if (pasteLock(row)) continue;
      const result = outcomes.get(row.id), before = this.pasteCheckboxes.get(row.id);
      const recentClick = before !== atConfirm.get(row.id);
      const omitted = !this.pasteFilled.has(row.id) && !mentioned.has(row.id);
      let checked = !!row.sel;
      if (invalidDates.has(row.id) || result && !result.timeSkipped && result.notes.some(note => note.field === 'date')) {
        checked = false;
      } else if (result?.filled && !recentClick && !result.notes.some(note => note.failed)) {
        checked = true;
      } else if (!this.pasteFilled.has(row.id) && !before?.checked) {
        checked = false;
      }
      if (before?.checked === checked && !!before?.omitted === omitted && !!row.sel === checked) continue;
      const after = {checked, omitted};
      undo.push({id:row.id, wasChecked:!!row.sel, before, after});
      this.pasteCheckboxes.set(row.id, after);
      if (!!row.sel !== checked) changed.set(row.id, checked);
    }
    if (changed.size) {
      // 撤销要认得粘表自己改的勾，同时保留逐行保存期间同事对其他字段的编辑。
      const refresh = undoEntries.filter(entry => changed.has(entry.id) && entry.edit === (this.publishRowEdits.get(entry.id) || 0));
      this.setState({items:this.state.items.map(row => changed.has(row.id) ? {...row, sel:changed.get(row.id)} : row)});
      const current = new Map(this.publishRows().map(row => [row.id, row]));
      for (const entry of refresh) {
        entry.after = this.publishRowSignature(current.get(entry.id));
        entry.edit = this.publishRowEdits.get(entry.id) || 0;
      }
    }
    return undo;
  }
  preparePublishPaste(text:string){
    if(this.state.run||this.publishPasteSaving)return;
    this.clearPublishPasteUndo();
    this.setState({publishPanel:'paste',publishPasteText:text,publishPastePreview:null,publishPasteError:'',publishPasteOrder:null,publishPasteSummary:'',publishPasteDetails:false});
    if(text.trim())void this.applyPublishPaste();
  }
  choosePublishPasteSource(key: string, id: string, matchCopy?: true) {
    if (this.publishPasteSaving || this.cartSaving || this.busy || this.state.run) return;
    if (this.publishPasteSelections.get(key) === id) {
      if (!matchCopy) return;
      this.publishPasteSelections.delete(key);
    } else this.publishPasteSelections.set(key, id);
    void this.applyPublishPaste();
  }
  clearPublishPasteUndo(){
    clearTimeout(this.publishPasteUndoTimer);this.publishPasteUndo=undefined;
    if(this.state.publishPasteUndoAvailable)this.setState({publishPasteUndoAvailable:false});
  }
  snapshotPublishPasteRow(row:any){
    const id=row.id,s=this.state,keys=['desc','cart','newLink','sched','rowModes','manualTimes','pastedDates','pastedTimes','trafficOriginals','aiLabels','shortTitles'];
    const local=Object.fromEntries(keys.map(key=>[key,{present:Object.hasOwn(s[key]||{},id),value:structuredClone(s[key]?.[id])}]));
    return {id,signature:this.publishRowSignature(row),row:{accountId:row.accountId||null,product:row.product||'',traffic:!!row.traffic,
      description:this.publishDescription(row),publishDescription:row.publishDescription,sel:row.sel},local,
      cartSelection:structuredClone(this.productLinkFor(row)),notes:structuredClone(s.publishPasteNotes?.[id]),filled:this.pasteFilled.has(id)};
  }
  async undoPublishPaste(){
    const undo=this.publishPasteUndo;
    if(!undo||Date.now()>undo.expires||undo.revision!==this.publishSheetRevision||this.state.run||this.publishPasteSaving)return;
    this.publishPasteSaving=true;this.onChange();let restored=0,skipped=0,failed=0;const retry=[];
    const fieldIds = new Set(undo.entries.map(entry => entry.id)), restoredIds = new Set<string>();
    try{for(const entry of undo.entries){
      if(this.stopped||this.state.sheet!=='publish'||undo.revision!==this.publishSheetRevision)return;
      const row=this.publishRows().find(item=>item.id===entry.id);
      if(!row||row.publishLock||this.publishRowSignature(row)!==entry.after||(this.publishRowEdits.get(row.id)||0)!==entry.edit){skipped++;continue;}
      if(entry.created){
        try{await this.removeRepeatRow(row.id);restored++;}
        catch{failed++;retry.push(entry);}
        continue;
      }
      const body={};
      if((row.accountId||null)!==entry.row.accountId)body.accountId=entry.row.accountId;
      if((row.product||'')!==entry.row.product)body.product=entry.row.product;
      if(!!row.traffic!==entry.row.traffic)body.traffic=entry.row.traffic;
      if(this.publishDescription(row)!==entry.row.description)body.publishDescription=entry.row.description;
      const localBefore=structuredClone(Object.fromEntries(Object.keys(entry.local).map(key=>[key,this.state[key]?.[entry.id]])));
      const checkboxBeforeUndo=this.pasteCheckboxes.get(entry.id);
      if(Object.keys(body).length)await this.rowMetadata(entry.id,body,{alias:false,notifyError:()=>this.state.sheet==='publish'&&undo.revision===this.publishSheetRevision});
      if(this.stopped||this.state.sheet!=='publish'||undo.revision!==this.publishSheetRevision)return;
      if(this.rowSaveErrors.has(entry.id)){
        failed++;const current=this.publishRows().find(item=>item.id===entry.id);
        if(current)retry.push({...entry,after:this.publishRowSignature(current),edit:this.publishRowEdits.get(entry.id)||0});
        continue;
      }
      const current=this.publishRows().find(item=>item.id===entry.id);
      if(!current||current.publishLock){skipped++;continue;}
      // 等回存时又有手改，保留新值；traffic 回存按既有规矩清掉的 cart 除外。
      if(Object.keys(entry.local).some(key=>key!=='cart'&&JSON.stringify(this.state[key]?.[entry.id])!==JSON.stringify(localBefore[key]))){skipped++;continue;}
      const restoreSel=checkboxBeforeUndo===this.pasteCheckboxes.get(entry.id)?entry.row.sel:current.sel;
      const patch={items:this.state.items.map(item=>item.id===entry.id?{...item,sel:restoreSel}:item),
        publishPasteNotes:{...this.state.publishPasteNotes,[entry.id]:entry.notes}};
      for(const [key,saved] of Object.entries(entry.local)){
        patch[key]={...this.state[key]};if(saved.present)patch[key][entry.id]=structuredClone(saved.value);else delete patch[key][entry.id];
      }
      // 流量回存为带货会要求重选挂车；用粘贴前的有效选择恢复，含原来的默认挂车。
      if(!entry.row.traffic&&entry.cartSelection.kind==='link')patch.cart[entry.id]=structuredClone(entry.cartSelection.link);
      if(!entry.row.traffic&&entry.cartSelection.kind==='none')patch.cart[entry.id]='不挂车';
      this.setState(patch);if(!entry.filled)this.pasteFilled.delete(entry.id);this.animatePublishRow(entry.id);restoredIds.add(entry.id);restored++;
    }
    const rows = new Map(this.publishRows().map(row => [row.id, row]));
    const restoreChecks = new Map<string, boolean>();
    for (const {id, before, after, wasChecked} of undo.checks || []) {
      const row = rows.get(id);
      if (this.pasteCheckboxes.get(id) !== after || row?.publishLock || fieldIds.has(id) && !restoredIds.has(id)) continue;
      if (row && !fieldIds.has(id)) {
        if (!!row.sel !== after.checked) continue;
        if (!!row.sel !== wasChecked) restoreChecks.set(id, wasChecked);
      }
      if (row && before) this.pasteCheckboxes.set(id, before);
      else this.pasteCheckboxes.delete(id);
    }
    if (restoreChecks.size)
      this.setState({items:this.state.items.map(row => restoreChecks.has(row.id) ? {...row, sel:restoreChecks.get(row.id)} : row)});
    const draftsSaved=await this.flushPublishDrafts();
    if(retry.length&&Date.now()<undo.expires){
      const retryIds = new Set(retry.map(entry => entry.id));
      this.publishPasteUndo={...undo,entries:retry,checks:(undo.checks || []).filter(change => retryIds.has(change.id))};
    }
    else this.clearPublishPasteUndo();
    this.setState({publishPasteSummary:['撤回了 '+restored+' 条',skipped?skipped+' 条你又改过，没撤':'',failed?failed+' 条没存好，请再试':''].filter(Boolean).join(' · '),
      publishPasteResult:[...(failed?['撤销有 '+failed+' 条没存好']:[]),...(!draftsSaved?[draftSaveMessage]:[])]});
    }finally{this.publishPasteSaving=false;if(!this.stopped)this.onChange();}
  }
  async savePublishPasteRow(change: PublishPasteChange | TrafficPasteChange, schedule: {date: string; time: string} | undefined,
    revision: number, timeEdit = this.publishTimeEdits.get(change.row.id)||0, requireSelected = false):Promise<PasteRowResult> {
    const {row, accountId, description, cart, date} = change;
    const traffic = 'traffic' in change ? change : undefined;
    const {id} = row;
    const result:PasteRowResult = {id, filled: false, overwritten: false, instant: false, timeSkipped: false, fields: [], notes: []};
    const s = this.state;
    const lockNow = () => {
      const item=this.state.items.find(item=>item.id===id);
      return item&&(pasteLock(item)||(item.st==='done'?(item.source==='定时'?'scheduled':'published'):null));
    };
    const currentRow = () => this.stopped || this.state.sheet !== 'publish' || revision !== this.publishSheetRevision || this.state.run
      ? undefined : this.publishRows().find(item => item.id === id && !pasteLock(item));
    const lock=lockNow();
    if(lock)return skippedPasteRow(id,lock);
    if(!currentRow())return result;
    if (requireSelected) {
      const current = currentRow();
      if (!current?.sel) {
        result.notes.push({field:'name', text:current ? '这条已取消勾选，没填' : '这条已移出或锁定，没填'});
        return result;
      }
    }
    const beforeDesc = this.publishDescription(row);
    const hadDesc = !!beforeDesc || row.publishDescription !== undefined || Object.hasOwn(s.desc, id);
    const hadAccount = !!row.accountId || this.accountEdits.has(id);
    const descEdit = this.descriptionEdits.get(id);
    const beforeCart = s.cart[id];
    const beforeLink = this.productLinkFor(row).link;
    const beforeOriginal = s.trafficOriginals[id], beforeAiLabel = s.aiLabels[id];
    const canSaveCart = (product: string) => {
      const current = currentRow();
      return current && current.product === product && this.canChooseCart(current) && this.state.cart[id] === beforeCart;
    };
    const body = {};
    if (traffic && !row.traffic) body.traffic = true;
    if (description !== undefined) body.publishDescription = description;
    if (accountId && accountId !== row.accountId) body.accountId = accountId;
    if (cart && !row.product && !row.dedupProductReview && canSaveCart(row.product)) body.product = cart.product;
    if (Object.keys(body).length) {
      await this.rowMetadata(id, body, {alias: false,notifyError:()=>!!currentRow()});
      const lock=lockNow();
      if(lock)return skippedPasteRow(id,lock);
      if (this.rowSaveErrors.has(id)) {
        result.notes.push({field: 'name', text: '这条的改动没存好，确认后再粘一次', failed: true});
        return result;
      }
      result.filled = true;
    } else if (accountId) result.filled = true;
    if (!currentRow()) return result;
    const patch = {};
    if (traffic?.deselect) patch.items = this.state.items.map(item => item.id === id ? {...item, sel: false} : item);
    if (accountId && currentRow().accountId === accountId) result.fields.push('号');
    const canWriteTime = !this.state.manualTimes?.[id] && (this.publishTimeEdits.get(id)||0) === timeEdit;
    const fillNow = !traffic && date && date === this.today();
    if (!canWriteTime && (fillNow || schedule && !traffic?.deselect)) {
      result.timeSkipped = true;
      result.notes.push({field:'date',text:'时间没改，保留你手改的时间'});
    }
    if (traffic) {
      if (this.state.trafficOriginals[id] === beforeOriginal) {
        patch.trafficOriginals = {...this.state.trafficOriginals, [id]: traffic.original};
        result.fields.push('原创');
      }
      if (traffic.aiLabel !== undefined && this.state.aiLabels[id] === beforeAiLabel) {
        patch.aiLabels = {...this.state.aiLabels, [id]: traffic.aiLabel};
        result.fields.push('标注');
      }
      result.filled = true;
    }
    if (description !== undefined && this.descriptionEdits.get(id) === descEdit) {
      if (Object.hasOwn(this.state.desc, id)) {
        patch.desc = {...this.state.desc};
        delete patch.desc[id];
      }
      result.overwritten = hadDesc && beforeDesc !== description;
      if (currentRow().publishDescription === description) result.fields.push('描述');
    }
    result.overwritten ||= hadAccount && !!body.accountId && currentRow().accountId === accountId;
    // 11-06 用户：“这几条就是马上发的。”带货表的发布日期是今天，这条就马上发，不排定时、不出红字。
    if (fillNow && canWriteTime) {
      patch.rowModes = {...this.state.rowModes, [id]: 'now'};
      patch.manualTimes = {...this.state.manualTimes};
      delete patch.manualTimes[id];
      patch.pastedDates = {...this.state.pastedDates};delete patch.pastedDates[id];
      patch.pastedTimes = {...this.state.pastedTimes};delete patch.pastedTimes[id];
      result.filled = true;
      result.instant = true;
      result.fields.push('时间');
    }
    if (schedule && !traffic?.deselect && canWriteTime) {
      const invalid = traffic ? trafficScheduleIssue(schedule,this.now()) :
        date&&publishScheduleProblem(Date.parse(schedule.date+'T'+schedule.time+':00+08:00'),this.now());
      if (invalid) {
        if(traffic)patch.items = this.state.items.map(item => item.id === id ? {...item, sel: false} : item);
        result.notes.push({field:'date',text:'text' in invalid?invalid.text:invalid.message+'，时间没改'});
      } else {
        patch.sched = {...this.state.sched, [id]: schedule};
        patch.pastedDates = {...this.state.pastedDates};
        patch.pastedTimes = {...this.state.pastedTimes};
        if (date) patch.pastedDates[id] = date;
        else delete patch.pastedDates[id];
        if (traffic?.time) patch.pastedTimes[id] = traffic.time;
        else delete patch.pastedTimes[id];
        patch.rowModes = {...this.state.rowModes, [id]: date ? 'sched' : 'batch'};
        result.filled = true;
        result.fields.push('时间');
      }
    }
    if (Object.keys(patch).length) this.setState(patch);
    if (cart && canSaveCart(cart.product)) {
      try {
        const {product, name, url} = cart;
        await api('/workspace/product-links', {method: 'POST', body: {product, name, url}});
        if (canSaveCart(product)) {
          this.setState(this.cartSelections([row], cart, true));
          result.filled = true;
          result.fields.push('挂车');
          result.overwritten ||= beforeCart === '不挂车' || !!beforeLink &&
            (beforeLink.url !== url || (beforeLink.productName || beforeLink.name) !== name);
        }
      } catch {
        result.notes.push({field: 'cart', text: '挂车链接没存好，再粘一次', failed: true});
      }
    }
    return result;
  }
  clearPublishPasteNote(id: string, field: string) {
    const notes = this.state.publishPasteNotes?.[id];
    if (notes?.some(note => note.field === field))
      this.setState({publishPasteNotes: {...this.state.publishPasteNotes, [id]: notes.filter(note => note.field !== field)}});
  }
  accountGroupsFor(item:any){
    const mine={id:'mine',label:'我的号',accounts:[]},peers={id:'peers',label:'帮同事发',accounts:[]};
    for(const account of this.publishAccountList||[])(account.ownerId===this.user.id?mine:peers).accounts.push({id:account.id,name:account.name+(account.ownerId===this.user.id?'':'（'+account.ownerName+'）')});
    return [mine,peers].filter(g=>g.accounts.length);
  }
  // 11-03: aliases skip talent names (any account name containing the segment) and dates.
  productWord(name: any) {
    return productWordFrom(String(name || ''), this.publishAccountNames());
  }
  publishAccountNames() {
    return (this.publishAccountList || []).map((account: any) => String(account.name || ''));
  }
  // 11-04: 这个达人最近一次定的产品。本页刚选的最新，其余按服务器给的先后（新的在前）。
  productHistory() {
    const names = this.publishAccountNames(), all = this.dto?.items || [];
    const order = new Map(all.map((item: any, index: number) => [item.id, all.length - index]));
    return this.state.items.filter((item: any) => item.product && !item.traffic).map((item: any) => ({
      talent: publishTalent(item.namingInput?.talent, item.file, names, item.folderName),
      product: item.product,
      at: this.productPickedAt.has(item.id) ? 1e9 + this.productPickedAt.get(item.id) : order.get(item.id) ?? 0,
    }));
  }
  // 认不出产品时给的候选：宿主给了就用宿主的，没给（旧宿主或刷新过）就按共享规则自己算，最多 3 个。
  productCandidatesFor(item: any, history: () => any[]) {
    if (item.product || item.traffic) return [];
    const host = this.hostProductCandidates.get(item.fileKey);
    if (host) return host.slice(0, 3);
    if (!item.file) return [];
    const names = this.publishAccountNames();
    const talent = publishTalent(item.namingInput?.talent, item.file, names, item.folderName);
    const guess = guessProduct(item.file, this.dto?.catalog?.names || [], names, history(), talent);
    return [...new Set([guess.product, ...guess.candidates].filter(Boolean))].slice(0, 3);
  }
  // 文件名里认出的那段短名；都没对上产品表就用第一段。
  productShortName(file: string) {
    const accounts = this.publishAccountNames(), names = this.dto?.catalog?.names || [];
    const segments = nameSegments(file || '', accounts);
    return segments.find(word => guessProduct(word, names, accounts).candidates.length > 0) || segments[0] || '';
  }
  chooseProduct(id: string, product: string) {
    const row = this.publishRows().find(item => item.id === id && !item.publishLock);
    if (!row || row.traffic || this.state.run || !product || product === row.product) return;
    const wasEmpty = !row.product;
    this.productPickedAt.set(id, ++this.productPicks);
    void this.rowMetadata(id, {product, copy: row.desc || this.lastDescriptions[product] || ''});
    if (wasEmpty&&!row.dedupProductReview) this.fillSameName(row, product);
  }
  // 同一张发布单里还没产品、短名一样的片子一起填上；只记这次填的，撤销时只撤没被人改过的。
  // 只填同一个达人的：短名对上好几个产品时，正是不同达人卖的不一样，跨达人一起填容易认错。
  fillSameName(source: any, product: string) {
    const key = this.productShortName(source.file);
    if (!key) return;
    const accounts = this.publishAccountNames();
    const talentOf = (row: any) => publishTalent(row.namingInput?.talent, row.file, accounts, row.folderName);
    const talent = talentOf(source);
    const targets = this.publishRows().filter(row => row.id !== source.id && !row.traffic && !row.product && !row.dedupProductReview && !row.publishLock &&
      this.productShortName(row.file) === key && talentOf(row) === talent);
    if (!targets.length) return;
    const records = targets.map(row => {
      const copy = row.desc || this.lastDescriptions[product] || '';
      this.productPickedAt.set(row.id, ++this.productPicks);
      void this.rowMetadata(row.id, {product, copy}, {alias: false});
      return {videoId: row.id, product, copy, beforeCopy: row.desc || '', edit: this.productEdits.get(row.id)};
    });
    this.setState({productUndo: {records, text: '同名的 ' + records.length + ' 条也填上了“' + product + '”'}});
  }
  undoProductFill() {
    const records = this.state.productUndo?.records || [];
    let restored = 0;
    for (const entry of records) {
      const row = this.state.items.find(item => item.id === entry.videoId);
      if (!row || row.publishLock || row.product !== entry.product || this.productEdits.get(entry.videoId) !== entry.edit) continue;
      const body: any = {product: ''};
      if ((row.desc || '') === entry.copy && entry.copy !== entry.beforeCopy) body.copy = entry.beforeCopy;
      this.productPickedAt.delete(entry.videoId);
      void this.rowMetadata(entry.videoId, body, {alias: false});
      restored++;
    }
    this.setState({productUndo: null});
    this.productToastSeq++; // a late 记住了 reply must not cover this message
    this.say(restored ? '撤回了 ' + restored + ' 条的产品' : '这些产品后来改过，已保留');
  }
  accountBatches() {
    const accounts = this.publishAccountList || [];
    const names = accounts.map(account => account.name);
    const groups = new Map<string, any[]>();
    for (const row of this.publishSheetItems(this.publishRows())) {
      if (!row.sel || row.publishLock) continue;
      const talent = publishTalent(row.namingInput?.talent, row.file, names, row.folderName);
      const list = groups.get(talent) || [];
      list.push(row);
      groups.set(talent, list);
    }
    return [...groups].map(([talent, rows]) => {
      const matches = talent ? accounts.filter(account => account.name.includes(talent)) : [];
      const mine = matches.filter(account => account.ownerId === this.user.id);
      const defaults = (mine.length ? mine : matches).map(account => account.id);
      const checked = this.state.accountChecks?.[talent] || defaults;
      const ids = this.accountGroupsFor().flatMap(group => group.accounts)
        .filter(account => checked.includes(account.id)).map(account => account.id);
      const keep = this.state.keepAssigned;
      const count = rows.filter(row => !keep || !row.accountId).length;
      return {talent, rows, ids, count, assignments: publishAccountAssignments(rows, ids, keep)};
    });
  }
  openPublishPanel(panel:'cart'|'account'|'paste') {
    this.setState({publishPanel: panel, accountChecks: {}, keepAssigned: true,
      groupCartForm: null, cartOpen: null, nl: null});
  }
  applyAccountBatches() {
    const assignments = this.accountBatches().flatMap(group => group.assignments);
    if (!assignments.length) return;
    const records = assignments.filter(entry => entry.before !== entry.after).map(entry => {
      void this.rowMetadata(entry.videoId, {accountId: entry.after});
      return {...entry, edit: this.accountEdits.get(entry.videoId)};
    });
    this.setState({publishPanel: null, accountUndo: {records,
      text: assignments.length + ' 条分好了，每条还能单独改'}});
  }
  undoAccountBatches() {
    const records = this.state.accountUndo?.records || [];
    let restored = 0;
    for (const entry of records) {
      const row = this.state.items.find(item => item.id === entry.videoId);
      if (row?.publishLock || row?.accountId !== entry.after || this.accountEdits.get(entry.videoId) !== entry.edit) continue;
      void this.rowMetadata(entry.videoId, {accountId: entry.before});
      restored++;
    }
    this.setState({accountUndo: null});
    this.say(restored ? '已恢复 ' + restored + ' 条的发布号' : '这些号后来改过，已保留');
  }
  async discardSelected(reason:'manual'|'unwanted') {
    const videoIds = this.state.items.filter(item => item.st === 'pub' && item.sel && !item.discardBlock)
      .map(item => item.id);
    if (!videoIds.length) return;
    this.recentDiscardsRequest?.abort();
    const result = await api('/workspace/discarded', {method: 'POST', body: {videoIds, reason}});
    const ids = new Set(result.discarded.map(item => item.videoId));
    this.loadEpoch++;
    this.setState({items: this.state.items.filter(item => !ids.has(item.id)), discardMenu: false,
      discardUndo: result.discarded, discardNotice: result.blocked.length
        ? [...new Set(result.blocked.map(item => item.reason))].join('。') : ''});
    if (this.state.recentDiscards) await this.loadRecentDiscards();
    await this.load();
  }
  private recentDiscardsRequest?: AbortController;
  async loadRecentDiscards() {
    this.recentDiscardsRequest?.abort();
    const request=this.recentDiscardsRequest=new AbortController();
    try {
      const {items}=await api('/workspace/discarded',{signal:request.signal,timeoutMs:8000});
      if(!request.signal.aborted&&!this.stopped)this.setState({recentDiscards:items});
    } catch(error) {
      if(!request.signal.aborted)throw error;
    } finally {
      if(this.recentDiscardsRequest===request)this.recentDiscardsRequest=undefined;
    }
  }

  private refreshRecentDiscards = () => {
    if(this.stopped||this.busy||this.submitting||this.state.tab!=='pub'||!this.state.recentDiscards||this.recentDiscardsRequest)return;
    void this.loadRecentDiscards().catch(()=>{});
  };

  private restoreRecentDiscards = (items: DiscardEvent[]) => {
    const active=new Map(activeDiscards(this.state.recentDiscards||[],this.now()).map(item=>[item.eventId,item.videoId]));
    const valid=items.filter(item=>active.get(item.eventId)===item.videoId);
    if(valid.length)void this.act(()=>this.restoreDiscards(valid),true);
  };
  say(text: string, warning = false, bottom = false) {
    this.toastAtBottom = bottom;
    super.say(text,warning);
  }
  async restoreDiscards(items:DiscardEvent[]) {
    if (!items.length) return;
    this.recentDiscardsRequest?.abort();
    const result = await api('/workspace/discarded/restore', {method: 'POST', body: {
      items: items.map(({videoId,eventId}) => ({videoId,eventId})),
    }});
    const ids = new Set<string>(result.restored);
    const recent: DiscardedVideo[] | null = this.state.recentDiscards;
    const restoredEvents = new Set(items.filter(item=>ids.has(item.videoId)).map(item=>item.eventId));
    const days = new Set<string>((recent || []).filter(item=>restoredEvents.has(item.eventId)).map(item=>deliveryDay(item.submittedAt)));
    this.setState({discardUndo: (this.state.discardUndo || []).filter(item => !restoredEvents.has(item.eventId)),
      recentDiscards: recent?.filter(item => !restoredEvents.has(item.eventId)) ?? null,
      discardNotice: ids.size === items.length ? '' : (ids.size ? '有些' : '这些') + '片子的状态已经变了，刷新看看'});
    try {
      await this.load();
    } finally {
      if (ids.size) {
        for (const item of this.state.items) if (ids.has(item.id)) days.add(deliveryDay(item.submittedAt));
        const dates = [...days].filter(day=>day!=='unknown').sort();
        this.restoredFolders = {days:[...days],token:(this.restoredFolders?.token || 0)+1};
        this.say('放回了 ' + ids.size + ' 条，回到交那天的夹子里' +
          (dates.length ? '（' + dates.map(day=>dateLabel(day).short).join('、') + '）' : ''),false,true);
      }
    }
    if (this.state.recentDiscards && ids.size !== items.length) await this.loadRecentDiscards();
  }
  async refreshDraftStorage(details=false){
    const host=this.host();if(!host?.drafts)throw new Error('请更新好麦后再清理草稿');
    const snapshot=await host.drafts.list({details});if(!this.stopped)this.setNativeState({draftStorage:snapshot});return snapshot;
  }
  supportsDraftReimport(){return this.quietHost()?.capabilities?.draftReimport===1;}
  async reimportDraft(id:string) {
    if(this.state.importing||this.busy||this.submitting)return false;
    const h=this.host();if(!h)return false;
    if(h.capabilities?.draftReimport!==1){this.say('请更新好麦后再重新导入剪映');return false;}
    const item=this.state.items.find(row=>row.id===id);
    if(!item)return false;
    this.setState({importing:true,importError:'',importNotice:'正在重新导入剪映…',importProgress:{}});
    try{
      const ack=await h.importDrafts({items:[item],requireJianyingClosed:true,reimport:true});
      if(!ack.importedVideoIds.includes(id))throw Error('重新导入没有完成，请重试');
      // 重导只恢复本机草稿，不调用 /workspace/imported，也不触碰交件和发布记录。
      await this.refreshDraftStorage(false).catch(()=>{});
      this.setState({importNotice:'已重新导入剪映'+(ack.launch?'；'+ack.launch.message:'')});
      return true;
    }catch(error){
      const text=String(error?.message||'').replace(/^Error invoking remote method '[^']*': /,'').replace(/^(?:Error: )+/,'');
      this.setState({importNotice:text||'重新导入没有完成，请检查后重试'});
      return false;
    }finally{this.setState({importing:false});}
  }
  private locallyCleanedDrafts=new Set<string>();
  private draftImportsAwaitingReport=new Set<string>();
  private isDraftCleaned(item:{id:string}){
    return this.locallyCleanedDrafts.has(item.id);
  }
  async importDrafts() {
    if(this.state.importing)return;
    if (!this.state.jyClosed) {
      this.say("先关掉剪映，再打开上面的开关");
      return;
    }
    const h = this.host();
    if (!h) return;
    const ids = [...this.state.impIds];
    const items = this.state.items.filter(i=>ids.includes(i.id)&&!this.draftImportsAwaitingReport.has(i.id));
    this.setState({importing:true,importError:'',importCleaned:false,importProgress:{}});
    try {
      this.motionImports=items.map(i=>({id:i.id,name:i.displayName||i.product,state:'waiting',label:'准备导入'}));this.onChange();
      const imported=new Set(ids.filter(id=>this.draftImportsAwaitingReport.has(id)));
      const failures=new Map<string,{code?:string;message:string}>();
      let launch:{started:boolean;message:string}|undefined;
      let hostError:{code?:string;message:string}|undefined;
      if(items.length){
        try{
          const ack=await h.importDrafts({items,requireJianyingClosed:true,...(h.capabilities?.unifiedNaming===1?{naming:items.map(i=>({videoId:i.id,...(i.namingInput||{product:i.product,filename:i.file,copy:i.script})}))}:{})});
          for(const id of ack.importedVideoIds)if(ids.includes(id))imported.add(id);
          for(const failure of ack.failures||[])failures.set(failure.videoId,failure);
          launch=ack.launch;
        }catch(error){
          if(error.status===401)throw error;
          const text=String(error?.message||'').replace(/^Error invoking remote method '[^']*': /,'').replace(/^(?:Error: )+/,'');
          hostError={code:error?.code,message:text||'导入没有完成，请检查后重试'};
          // Older hosts can throw after publishing a completed item's durable progress.
          for(const item of items)if(this.state.importProgress?.[item.id]?.stage==='done')imported.add(item.id);
          if(items.length>1&&h.drafts){
            const snapshot=await this.refreshDraftStorage(false).catch(()=>null);
            for(const row of snapshot?.rows||[])if(row.presence==='present'&&ids.includes(row.videoId))imported.add(row.videoId);
          }
        }
      }
      this.motionImports=this.motionImports.map(row=>({...row,state:imported.has(row.id)?'done':'failed',label:imported.has(row.id)?'已导入':'未完成'}));this.onChange();
      const previouslyImported=new Set(this.state.items.filter(item=>item.importedAt!=null).map(item=>item.id));
      for(const id of imported){
        if(previouslyImported.has(id))this.draftImportsAwaitingReport.delete(id);
        else this.draftImportsAwaitingReport.add(id);
      }
      const toReport=[...imported].filter(id=>this.draftImportsAwaitingReport.has(id));
      for(let start=0;start<toReport.length;start+=20){
        const videoIds=toReport.slice(start,start+20);
        try {
          await api('/workspace/imported',{method:'POST',body:{videoIds,operationId:crypto.randomUUID()}});
          for(const id of videoIds)this.draftImportsAwaitingReport.delete(id);
        }catch(error){if(error.status===401)throw error;}
      }
      const pending=ids.filter(id=>this.draftImportsAwaitingReport.has(id));
      const unfinished=ids.filter(id=>!imported.has(id));
      const isCleaned=(failure?:{code?:string;message:string})=>failure?.code===DRAFT_CLEANED||failure?.message.includes('共享盘上的草稿已经清掉');
      if(unfinished.length===1&&hostError&&isCleaned(hostError))failures.set(unfinished[0],hostError);
      const cleaned=unfinished.filter(id=>isCleaned(failures.get(id)));
      for(const id of cleaned)this.locallyCleanedDrafts.add(id);
      const retry=unfinished.filter(id=>!this.locallyCleanedDrafts.has(id));
      if(unfinished.length||pending.length){
        const reasons=[...new Set(unfinished.map(id=>failures.get(id)?.message||hostError?.message||'好麦没有导入全部草稿，请确认剪映已关闭'))];
        const text=[imported.size?'已导入 '+imported.size+' 条':'',pending.length?pending.length+' 条待同步，连好网络后点重试':'',
          unfinished.length?(ids.length>1?unfinished.length+' 条未完成。':'')+reasons.join('；'):''].filter(Boolean).join('；');
        this.setState({impIds:[...retry,...pending],importError:text,importCleaned:!retry.length&&!pending.length});
      }else{
        this.setState({sheet:null,importNotice:imported.size+'条已经放进剪映草稿箱'+(launch?'；'+launch.message:'')});
      }
      if(imported.size||cleaned.length)await this.load().catch(()=>{});
    }finally{this.setState({importing:false});}
  }
  async exported(id: string) {
    const h = this.host();
    if (!h?.isMock) return;
    await api("/workspace/mock-events", {
      method: "POST",
      body: {
        events: [
          {
            client_event_id: crypto.randomUUID(),
            video_id: id,
            type: "exported",
            occurred_at: this.now(),
            data: {},
          },
        ],
      },
    });
    await this.load();
    this.say("认出了剪映导出的视频，放回“可以发”了");
  }
  receiveExportChoices(choices:any[],replace=false){
    const waiting=new Set(this.state.items.filter(i=>i.st==='jy'&&!i.draft).map(i=>i.id));
    const values=new Map((replace?[]:this.state.exportChoices||[]).map(choice=>[choice.token,choice]));
    for(const choice of choices||[])if(choice?.token&&Array.isArray(choice.candidates))values.set(choice.token,{...choice,candidates:choice.candidates.filter(d=>!this.dto||waiting.has(d.videoId))});
    this.setNativeState({exportChoices:[...values.values()].filter(choice=>choice.candidates.length).slice(-20)});
  }
  async recognizeExports(files:File[],videoId?:string){
    if(!files.length)return;
    if(files.length>20||files.some(file=>! /\.(mp4|mov|m4v|mkv|webm)$/iu.test(file.name))){this.setState({exportError:'一次最多拖入20个导出视频（MP4、MOV、M4V、MKV、WEBM）'});return;}
    const h=this.host();if(!h?.exports){this.setState({exportError:'请更新好麦后再拖入导出视频'});return;}
    this.setState({exportError:'',exportNote:'正在认导出的视频…'});
    try{
      const result=await h.exports.identify({files,...(videoId?{videoId}:{})});
      this.receiveExportChoices(result.choices);
      this.setState({exportNote:result.recognizedVideoIds.length?'已认出'+result.recognizedVideoIds.length+'条导出视频，正在同步到“可以发”':result.choices.length?'有同名草稿，请在对应卡片上确认':'',exportError:result.unmatched.length?'这些视频没匹配到“剪映里”的已导入草稿：'+result.unmatched.join('、'):''});
      await this.load();
    }catch(error){this.setState({exportNote:'',exportError:error.message||'导出视频没有认好，请等导出完成再拖入'});}
  }
  dropExports(event:any,videoId?:string){
    if(event.defaultPrevented||(!videoId&&(this.state.sheet||this.state.extra)))return;
    const files=[...event.dataTransfer.files];if(!files.length)return;
    event.preventDefault();event.stopPropagation();void this.act(()=>this.recognizeExports(files,videoId));
  }
  async chooseExport(token:string,videoId:string){
    const h=this.host();if(!h?.exports)return;
    try{await h.exports.choose({token,videoId});this.setState({exportChoices:(this.state.exportChoices||[]).filter(choice=>choice.token!==token),exportError:'',exportNote:'已确认这条导出，正在同步到“可以发”'});await this.load();
      const original=this.dto.items.find(item=>item.id===videoId);
      if(original&&h.capabilities?.folderExportMatch===1){
        this.folderSelection.files=this.folderSelection.files.map(file=>file.exportChoice?.token===token
          ? {...file,fileKey:original.fileKey,videoId,exportMatched:true,exportChoice:undefined,
            product:original.product,accountId:original.accountId,account:original.account||'',copy:original.script}
          : file);
        this.onChange();
      }}
    catch(error){this.setState({exportError:error.message||'这次选择没有认好，请重新拖入视频'});}
  }
  chatState(c: any) {
    return {
      ...this.newChat(),
      ...c.state,
      id: c.id,
      version: c.version,
      source: c.source,
      sourceProduct: c.sourceProduct,
      sourceImage: c.image,
      product: c.product,
      detected: c.shots.length ? c.product : "",
      shotRows: c.shots,
      shots: c.shots.map((s) => s.name),
    };
  }
  saveChat(c: any) {
    const previous = this.state.chats[c.hotId] || {};
    const chats = {
      ...this.state.chats,
      [c.hotId]: {
        ...this.chatState(c),
        focus: previous.focus || 0,
        input: "",
        pick: null,
      },
    };
    this.setState({ chats });
  }
  async openChat(hotId: string, mode: string) {
    const c = await api("/workspace/chats/open", {
      method: "POST",
      body: { videoId: hotId },
    });
    this.saveChat(c);
    this.setState({ sheet: "chat", chatId: hotId, fold: null });
    if (mode === "rewrite" && !c.state.cards.length)
      await this.generate("rewrite");
  }
  async chatAction(body: any) {
    const cid = this.state.chatId,
      c = this.state.chats[cid];
    if (!c) return;
    this.chatPatch(cid, {
      busy: true,
      busyText: body.action === "generate" ? "正在写 3 篇…" : "正在改…",
    });
    try {
      const next = await api("/workspace/chats/" + c.id + "/action", {
        method: "POST",
        body: { expectedVersion: c.version, ...body },
      });
      this.saveChat(next);
      return next;
    } finally {
      this.chatPatch(cid, { busy: false });
    }
  }
  async generate(mode: string) {
    const c = this.state.chats[this.state.chatId];
    if (mode === "imitate" && !c?.shots.length) {
      this.say("先把要仿写的产品截图拖进左边");
      return;
    }
    await this.chatAction({
      action: "generate",
      mode,
      product: c.detected || c.product,
      talent: c.talent,
    });
  }
  genPatch(id: any, c: any, mode: string) {
    void this.act(() => this.generate(mode));
    return null;
  }
  reviseSay(cid: string, instruction: string, kind?: string) {
    void this.act(async () => {
      const c = this.state.chats[cid];
      if (!instruction?.trim()) {
        this.say("先说说哪里要改");
        return;
      }
      const match = instruction.match(/第\s*([123一二三])\s*篇/),
        card = match
          ? (Number(match[1]) || { 一: 1, 二: 2, 三: 3 }[match[1]]) - 1
          : (c.pick?.card ?? c.focus ?? 0);
      const next = await this.chatAction({
        action: "revise",
        instruction,
        kind,
        card,
        ...(c.pick && !match ? { sentence: c.pick.sent } : {}),
      });
      if (next) this.chatPatch(cid, { focus: card, fresh: card });
    });
  }
  async uploadShots(files: File[]) {
    const cid = this.state.chatId,
      c = this.state.chats[cid];
    if (!c || !files.length) return;
    if (files.some((f) => f.size > 3 * 1024 * 1024)) {
      this.say("每张截图不能超过3MB");
      return;
    }
    if (files.some((f) => !["image/jpeg", "image/png"].includes(f.type))) {
      this.say("产品截图只能是jpg或png");
      return;
    }
    await withWebUpload(async () => {
      // MODEL_PROVIDER=mock: use the fixed recognition example from Main v37.
      const product =
        this.dto.catalog.names.find((p) =>
          files.some((f) => f.name.includes(p)),
        ) || "诺特兰德益生菌";
      for (const file of files)
        await api(
          "/workspace/product-shots?product=" + encodeURIComponent(product),
          { method: "POST", file },
        );
      const body = this.hotItems.some((h) => h.id === cid)
        ? { videoId: cid, product }
        : {
            sourceKey: cid,
            text: c.source,
            sourceProduct: c.sourceProduct,
            product,
          };
      const next = await api("/workspace/chats/open", { method: "POST", body });
      this.saveChat(next);
    });
  }
  async mockShots() {
    const files = await Promise.all(
      ["益生菌参数.jpg", "益生菌详情页.jpg"].map(async (name, k) => {
        const r = await fetch("/demo/缩略图/t" + (13 + k) + ".jpg");
        return new File([await r.blob()], name, { type: "image/jpeg" });
      }),
    );
    await this.uploadShots(files);
  }
  async externalHot(text: string, files: File[] = []) {
    let product = this.recognizeProduct(text) || "自选产品";
    if (files.length) {
      const h = this.host();
      if (!h?.extractHot) {
        this.say("请在好麦里提取文案，或直接贴文字");
        return;
      }
      const extracted = await h.extractHot({ files });
      text = extracted.text;
      product = extracted.product;
    }
    if (!text.trim()) {
      this.say("先贴爆款原文");
      return;
    }
    const c = await api("/workspace/chats/open", {
      method: "POST",
      body: { text, sourceProduct: product },
    });
    this.saveChat(c);
    this.setState({ sheet: "chat", chatId: c.hotId, extra: null });
  }
  private commentSelectionEpoch=0;

  // 只看桥接在不在。不能用 host()：没有好麦时它会提示“请在好麦里打开”（改状态），这里是在渲染时调用的，会死循环白屏。
  private quietHost(){return bridge(!!this.dto?.config.enableMock);}

  private supportsCommentSelection(){return this.dto?.publishCommentSelection===1&&!!this.quietHost()?.commentSelection;}

  private selectionFor(item:{id:string;accountId:string}) {
    const key=item.id+':'+item.accountId;
    const last=this.publishAccountList?.some(account=>account.id===item.accountId&&account.commentSelection===1)??false;
    return {key,last,enabled:this.state.commentSelections?.[key]??last};
  }

  private commentBatchKey(){return 'haomai.publish-comment-batches.v1:'+this.user.id;}
  private commentBatches():string[][]{
    try{const batches=JSON.parse(localStorage.getItem(this.commentBatchKey())||'[]');
      return Array.isArray(batches)?batches.filter(ids=>Array.isArray(ids)&&ids.length&&ids.every(id=>typeof id==='string')).slice(0,8):[];
    }catch{return [];}
  }
  private rememberCommentBatch(job:any){
    const ids=job.items.filter(item=>item.comment_selection).map(item=>item.publication_id);if(!ids.length)return;
    try{const batches=this.commentBatches().filter(old=>JSON.stringify(old)!==JSON.stringify(ids));
      localStorage.setItem(this.commentBatchKey(),JSON.stringify([ids,...batches].slice(0,8)));
    }catch{/* 本机记不住批次时隐藏数字，不能把七天历史当成上一单。 */}
  }

  private async refreshCommentSelection(justPublished=false){
    const host=this.quietHost()?.commentSelection;
    if(!host)return;
    const epoch=++this.commentSelectionEpoch;
    const batches=this.commentBatches(),publicationIds=this.activeJob?.items.map(item=>item.publication_id)||batches[0]||[];
    // Idle workspace polls keep their single native read. Seven-day history is
    // only needed by an open sheet tracking known unfinished batches, or at
    // the start/end of a publication.
    const readRecent=justPublished||this.state.sheet==='publish'&&batches.length>0;
    try{
      const [{failed,rows},recent]=await Promise.all([host.getState({publicationIds}),readRecent?host.getState({recent:true}).catch(()=>null):null]);
      const recentRows=recent?.rows||[],allRows=[...new Map([...rows,...recentRows].map(row=>[row.publicationId,row])).values()];
      // recent 是七天历史。只有对得上已知发布单的工作项才有可信的 x/n。
      const scope=[publicationIds,...batches].find(ids=>allRows.some(row=>row.running&&ids.includes(row.publicationId)));
      const queue=scope?allRows.filter(row=>scope.includes(row.publicationId)&&row.status!=='scheduled'):[];
      const waiting=queue.some(row=>row.running);
      if(!this.stopped&&epoch===this.commentSelectionEpoch){
        if(recent){
          // Retire only fully observed terminal batches. Keep missing or future
          // scheduled rows; a host may not have enqueued a new job yet.
          const byId=new Map(allRows.map(row=>[row.publicationId,row]));
          const pending=this.commentBatches().filter(ids=>!ids.length||!ids.every(id=>{const row=byId.get(id);return row&&!row.running&&['opened','failed'].includes(row.status);}));
          try{localStorage.setItem(this.commentBatchKey(),JSON.stringify(pending));}catch{}
        }
        this.setNativeState({commentSelectionFailures:failed,commentSelectionRun:rows,
          commentSelectionUnsupported:[...new Set([...(recent?[]:this.state.commentSelectionUnsupported||[]),...[...allRows,...failed,...(recent?.failed||[])].filter(row=>row.reason==='unsupported').map(row=>row.accountId).filter(Boolean)])],
          commentSelectionQueue:waiting?{done:queue.filter(row=>['opened','failed'].includes(row.status)).length,total:queue.length}:null,
          ...(failed.length?{}:{showCommentSelectionFailures:false})});
      }
    }catch{/* Host may disconnect while the page is closing. */}
  }

  private async retryCommentSelection(publicationId:string){
    if(this.state.commentSelectionRetry?.[publicationId])return;
    this.setState({commentSelectionRetry:{...this.state.commentSelectionRetry,[publicationId]:true}});
    try{await this.host()?.commentSelection?.retry({publicationId});await this.refreshCommentSelection();}
    catch(error){this.say(publicationMessage(error.message),true);}
    finally{this.setState({commentSelectionRetry:{...this.state.commentSelectionRetry,[publicationId]:false}});}
  }

  private async recoverUnstartedRecords(host:any){
    if(!host?.recoverUnstarted)return;
    const records=(this.dto?.pendingRecords||[]).map(publicationBridgeRecord);
    for(let offset=0;offset<records.length;offset+=200){
      try{await host.recoverUnstarted({records:records.slice(offset,offset+200)});}catch{/* Keep later batches eligible for a platform check. */}
    }
    await this.load();
  }
  recoverPublishingRecords(host:any,reason:'automatic'|'startup'|'manual'='automatic') {
    if (this.recoveryTask) return this.recoveryTask;
    if (!this.dto?.pendingRecords?.length || this.state.run && !['done','review'].includes(this.state.run.phase)) return Promise.resolve();
    this.recoveryTask = (async () => {
      const startup=reason==='startup',manual=reason==='manual';
      if(startup||manual)await this.recoverUnstartedRecords(host);
      let eligible = this.automaticPublishRecords();
      const key=eligible.map((item:any)=>item.publicationId+':'+item.result+':'+this.captureCheckSignature(item)).sort().join(',');
      if(key!==this.publishCheckKey){this.publishCheckKey=key;this.publishCheckRound=0;}
      if (!host?.readPublishedRecords || !eligible.length) return;
      const now=Date.now(),elapsed=now-this.lastPublishCheckAt;
      // This page-wide floor covers startup, polling, native notifications and
      // login recovery, including changed rows/keys. Manual retry is separate.
      if(!manual&&this.lastPublishCheckAt&&elapsed<120_000)return;
      const recovered=eligible.some((item:any)=>this.captureRecoveryPending.has(item.accountId));
      const wait=[120_000,600_000,1_800_000][this.publishCheckRound];
      if(!manual&&!startup&&!recovered&&(wait===undefined||elapsed<wait))return;
      if(!startup&&!manual){await this.recoverUnstartedRecords(host);eligible=this.automaticPublishRecords();}
      if(!eligible.length)return;
      if(recovered)this.publishCheckRound=0;
      else if(!startup&&!manual)this.publishCheckRound++;
      this.lastPublishCheckAt=Date.now();
      for(const item of eligible)if(this.captureRecoveryMarks.has(item.accountId))
        this.captureLoginChecks.set(item.publicationId,this.captureCheckSignature(item));
      for(const item of eligible)this.captureRecoveryPending.delete(item.accountId);
      this.captureMessages.clear();
      const tick=setInterval(()=>{if(this.stopped)clearInterval(tick);else this.onChange();},1000);
      let report:Awaited<ReturnType<typeof readPublicationBatches>>;
      try{
        report=await readPublicationBatches(host,eligible.map(publicationBridgeRecord),this.now(),(ids,batch,total,deadline)=>{
          this.captureBatch={ids,batch,total,deadline};if(!this.stopped)this.onChange();
        });
      }finally{clearInterval(tick);this.captureBatch=undefined;}
      if(this.stopped)return;
      for(const item of eligible){
        const message=report.unverified.get(item.publicationId);
        if(message)this.captureMessages.set(item.publicationId,{signature:this.captureCheckSignature(item),message});
      }
      this.onChange();
      const {reconciled:found,checks}=report;
      for(let offset=0;offset<checks.length;offset+=200)
        await api('/workspace/publish-records/capture-checks',{method:'POST',body:{checks:checks.slice(offset,offset+200)}});
      if (found.length||checks.length) {
        for(let offset=0;offset<found.length;offset+=200)
          await api('/workspace/publish-records/reconcile', {method: 'POST', body: {items: found.slice(offset,offset+200)}});
        await this.load();
      }
    })().finally(() => { this.recoveryTask = undefined; });
    return this.recoveryTask;
  }
  private async restorePublishProgress(host:any){
    if(!host?.getPublishRun||this.stopped)return;
    const before=this.state.run,jobId=before?[...this.activePublishJobs.keys()].at(-1)||this.activeJob?.id:undefined;
    try{
      let snapshot=await publishReplyWithin(host.getPublishRun(jobId?{jobId}:{}),10_000,'暂时没读到本机发布进度') as any;
      if(!snapshot||this.stopped||this.state.run!==before||jobId&&snapshot.jobId!==jobId)return;
      let job=this.activePublishJobs.get(snapshot.jobId);
      if(!job){
        job=await api('/workspace/publish-jobs/'+snapshot.jobId,{timeoutMs:15_000});
        snapshot=await publishReplyWithin(host.getPublishRun({jobId:job.id}),10_000,'暂时没读到本机发布进度');
        if(!snapshot||this.stopped||this.state.run!==before)return;
      }
      const order=before?.order??job.items.map(row=>row.repeat_id||row.video_id);
      const run={...(before||{order,startedAt:snapshot.startedAt,settings:{}}),runState:snapshot.runState,
        st:{...before?.st},messages:{...before?.messages},introProgress:{...before?.introProgress}};
      const progress=new Map<string,any>(snapshot.rows.map(event=>[event.publicationId||event.videoId,event]));
      let scan;
      for(const item of job.items){
        const id=item.repeat_id||item.video_id,ev=progress.get(item.publication_id)||progress.get(item.video_id);
        if(!before){
          const at=item.scheduled_at?new Date(item.scheduled_at+8*3600_000).toISOString():undefined;
          run.settings[id]={accountId:item.account_id,description:item.description||'',cart:item.product_link||'不挂车',
            schedule:{date:at?.slice(0,10)||'',time:at?.slice(11,16)||''}};
        }
        if(ev?.persisted&&!(item.result==='published'&&ev.status!=='published')&&
          !(item.result==='scheduled'&&!['scheduled','published'].includes(ev.status))&&!(item.result==='uncertain'&&ev.status==='failed')){
          item.result=ev.status;item.message=ev.message||'';item.not_started=ev.status==='failed'&&ev.notStarted?1:0;
          if(ev.externalId)item.external_id=ev.externalId;
          if(ev.publishedAt)item.published_at=ev.publishedAt;
        }
        run.st[id]=['published','scheduled'].includes(item.result)?'ok':item.result!=='pending'?item.result:
          ev?.status||(snapshot.active?'wait':'uncertain');
        if(run.st[id]==='failed'&&!item.can_retry&&item.not_started!==1)run.st[id]='uncertain';
        run.messages[id]=item.result!=='pending'?item.message||'':ev?.message||'';
        if(ev?.stage==='intro_splicing')run.introProgress[id]=ev.progress;
        else delete run.introProgress[id];
        if(snapshot.active&&(snapshot.scanPublicationId?snapshot.scanPublicationId===item.publication_id:snapshot.scanVideoId===item.video_id)&&ev?.status==='scan')scan={id,item,ev};
      }
      this.rememberPublishJob(job);
      Object.assign(run,{phase:scan?'scan':'sending',scanVideoId:scan?.id,scanAcc:scan?.item.account||'',
        scanAccountId:scan?.item.account_id,scanMessage:scan?.ev.message||'',awaitingConfirmation:scan?.ev.awaitingConfirmation===true});
      if(!snapshot.active&&!this.pendingPublishRows.size)this.completePublishRun(run,order.every(id=>run.st[id]==='ok')?'done':'review');
      else this.setState({run,...(!before?{sheet:'publish'}:{})});
    }catch{/* A disconnected host can be read on the next existing refresh. */}
  }
  showPublishRun() {
    const run = this.state.run;
    if (run) {this.setState({sheet: 'publish', extra: run.phase === 'review' ? 'publish-error' : null});if(!['done','review'].includes(run.phase))void this.restorePublishProgress(this.quietHost());}
  }
  completePublishRun(run:any, phase:'review'|'done') {
    this.setState({run: {...run, phase, finishedAt:Date.now()}, extra: this.state.sheet === 'publish' && phase === 'review' ? 'publish-error' : null});
  }
  async controlPublish(action:'pause'|'resume'|'stop') {
    const host = this.host();
    if (host?.capabilities?.publishControl !== 1 || !host.publishControl || this.runControlPending) return;
    const jobId = this.activeJob?.id;
    const revision = this.runStateRevision;
    if(action==='stop')this.stopRemainingPublishJobs=true;
    this.runControlPending = true;
    this.onChange();
    try {
      const result = await host.publishControl({action});
      const run = this.state.run;
      if (this.activeJob?.id === jobId && ['sending', 'scan'].includes(run?.phase) && revision === this.runStateRevision) {
        this.setState({run: {...run, runState: result.runState}});
      }
    } catch (error) {
      this.say(publicationMessage(error.message, '这个操作没成功，请再试一次'), true);
    } finally {
      this.runControlPending = false;
      this.onChange();
    }
  }
  undoPublishRow() {
    const removed = this.state.removed;
    if(!removed||this.state.run||Date.now()>removed.expires)return;
    const current = this.state.items.find(item => item.id === removed.id);
    const interrupted=interruptedPublishRow(removed.item);
    if(current?.st!=='pub'||(current.publishLock&&!(interrupted&&interruptedPublishRow(current)))){
      this.say(current?.publishLockReason||'这条的发布状态已经变了');return;
    }
    if(interrupted)this.setState({removed:{...removed,item:{...current,sel:false}}},false);
    if(this.removedReview?.id===removed.id){
      const at=this.removedReview.markedAt;
      this.addReviewMembers([removed.id],at===undefined?undefined:new Map([[removed.id,at]]));
      if(this.removedReview.reason)this.publishReview?.applyResults([{video_id:removed.id,result:'failed',message:this.removedReview.reason}],publicationMessage);
    }
    super.undoPublishRow();
    if(!this.state.removed&&this.removedDraft?.id===removed.id){
      const patch={};
      this.applyPublishDraft(removed.id,this.removedDraft.draft,patch);
      this.setState(patch,false);
      if(Object.keys(this.removedDraft.draft).length)this.queuePublishDraft(removed.id,this.removedDraft.draft);
      this.removedDraft=undefined;
    }
  }
  openConfirmAbsent(videoId:string){
    const item=this.activeJob?.items.find(i=>i.video_id===videoId);
    const row=this.state.items.find(i=>i.id===videoId);
    const legacy=this.quietHost()?.capabilities?.publicationCapture!==1;
    if(!item||item.scheduled_at>this.now()||!['failed','uncertain'].includes(item.result)||item.can_retry||!(item.can_confirm_absent||legacy))return;
    const time=new Date(item.scheduled_at||item.updated_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    this.setState({absenceConfirmation:{publicationId:item.publication_id,videoId,legacyHost:legacy,text:(row?.displayName||row?.product||item.product_name)+' · '+item.account+' · '+time}});
  }
  /** From the sheet: the colleague looked at 视频号; the rows are unlocked and go out with the next run like any other. */
  openSheetAbsent(item:any,records:any[]){
    const time=(at:number)=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const accounts=[...new Set(records.map(record=>this.dto?.accounts?.find((a:any)=>a.id===record.accountId)?.name||item.account).filter(Boolean))].join('、');
    this.setState({absenceConfirmation:{unlockOnly:true,publicationIds:records.map(record=>record.publicationId),videoId:item.id,
      text:[(item.displayName||item.product),accounts,time(Math.max(...records.map(record=>record.updatedAt||0)))+' 发的那次'].filter(Boolean).join(' · ')}});
  }
  async confirmAbsent(){
    const prompt=this.state.absenceConfirmation;if(!prompt||prompt.busy)return;
    this.setState({absenceConfirmation:{...prompt,busy:true}});
    if(prompt.unlockOnly){
      try{for(const id of prompt.publicationIds)await api('/workspace/publish-records/'+id+'/confirm-absent',{method:'POST',body:{confirmed:true}});
        this.setState({absenceConfirmation:null});await this.load();this.say('解锁了，勾上就能跟下一批一起发');}
      catch(error){this.setState({absenceConfirmation:null});await this.load().catch(()=>{});this.say(error.message||'这条暂时还不能解锁',true);}
      return;
    }
    try{
      await api('/workspace/publish-records/'+prompt.publicationId+'/confirm-absent',{method:'POST',body:{confirmed:true,legacyHost:prompt.legacyHost}});
      await this.refreshActivePublishJob();
      if(this.state.run)this.setState({run:refreshPublicationRun(this.state.run,this.activeJob.items)});
      this.setState({absenceConfirmation:null});await this.load();
      await this.retryFailedPublish(prompt.videoId);
    }catch(error){this.setState({absenceConfirmation:null});this.say(error.message||'这条暂时还不能重发',true);}
  }
  async retryFailedPublish(onlyVideoId?:string) {
    const run = this.state.run;
    if (run?.phase !== 'review') return;
    const failed = new Set(run.order.filter(id => run.st[id] === 'failed'&&(!onlyVideoId||id===onlyVideoId)));
    const host=this.host();
    if(host?.readPublishedRecords && this.activeJob){
      const records=this.activeJob.items.filter(item=>failed.has(item.video_id)&&publicationNeedsCheck(item,this.now())).map(item=>({
        publicationId:item.publication_id,videoId:item.source_video_id||item.video_id,accountId:item.account_id,
        description:item.description,scheduledAt:item.scheduled_at,result:item.result,
      }));
      const {reconciled}=await readPublicationBatches(host,records,this.now());
      for(let offset=0;offset<reconciled.length;offset+=200)
        await api('/workspace/publish-records/reconcile',{method:'POST',body:{items:reconciled.slice(offset,offset+200)}});
    }
    if(this.activeJob)await this.refreshActivePublishJob();
    const canRetry=new Set([...(this.activeJob?.items.filter(canRetryPublication).map(item=>item.video_id)||[]),...this.pendingPublishRows]);
    await this.renameFinishedFolders(this.host());
    await this.load();
    const rows = this.state.items.filter(item => item.st === 'pub' && failed.has(item.id) && canRetry.has(item.id) && !item.publishLock);
    if (!rows.length) { this.say('还没有确认可以重发的片子，正在核对的先别重发'); return; }
    this.publishSheetFollowsReview=false;
    const ids = new Set(rows.map(row => row.id));
    const cart = {...this.state.cart}, desc = {...this.state.desc}, sched = {...this.state.sched};
    for (const row of rows) {
      const settings = run.settings[row.id];
      if (!settings) continue;
      cart[row.id] = settings.cart;
      desc[row.id] = settings.description;
      sched[row.id] = settings.schedule;
      if (row.accountId !== settings.accountId && this.publishAccountList.some(account => account.id === settings.accountId))
        void this.rowMetadata(row.id, {accountId: settings.accountId});
    }
    this.setState({
      items: this.state.items.map(item => item.st === 'pub' ? {...item, sel: ids.has(item.id)} : item),
      batchIds: [...ids], run: null, extra: null, sheet: 'publish', more: null, cart, desc, sched,
      cartOpen: null, nl: null, localMissing: {}, cartAll: true, accountUndo: null, publishPanel: null,
    });
    this.publishSheetTouched = true;
  }
  async publish() {
    if (this.state.run || this.cartSaving || this.publishPasteSaving || !await this.waitForRowMetadata() || this.publishPasteSaving) return;
    if(!await this.flushPublishDrafts())return;
    const h = this.host();
    if (!h) return;
    // Locked pending rows cannot be selected. Only release records the host
    // knows never started; reading every account's works list delays this job.
    await this.recoverUnstartedRecords(h);
    let s = this.state;
    let list = this.sorted(this.selectedPublishRows()).list;
    const selectedForRun=[...list];
    // 1.2.6 validates the old binding object strictly. Only a host with the
    // new recovery capability understands pre-publish repair/allowMissing.
    const missingFiles=new Set<string>();
    if(h.recoverUnstarted){
      const files=[...new Map(list.filter(i=>i.fileKey).map(i=>[i.sourceVideoId||i.id,{fileKey:i.fileKey,videoId:i.sourceVideoId||i.id}])).values()];
      const binding=await h.bindVideos?.({files,allowMissing:true});
      const missingIds=new Set(binding?.missingVideoIds||[]);
      for(const item of list)if(missingIds.has(item.sourceVideoId||item.id))missingFiles.add(item.id);
      for(const item of list)if(!item.fileKey)missingFiles.add(item.id);
    }
    this.setState({localMissing:Object.fromEntries([...missingFiles].map(id=>[id,'这台电脑上找不到这条视频文件，重新从文件夹加一次']))});
    list=list.filter(i=>!missingFiles.has(i.id));
    if(!await this.waitForRowMetadata()||!await this.flushPublishDrafts())return;
    s=this.state;list=this.sorted(this.selectedPublishRows().filter(i=>!missingFiles.has(i.id))).list;
    const missing =
      list.filter((i) => !i.account).length ||
      list.filter((i) => !this.publishDescription(i).trim()).length;
    if(!list.length&&missingFiles.size){this.say('这台电脑上找不到这些视频文件，重新从文件夹加一次');return;}
    if (!list.length || missing) {
      this.say(this.renderVals().blockText || "先选要发的片子");
      return;
    }
    const publishingAccounts=this.publishAccountList||this.dto.accounts;
    if(list.some(i=>!publishingAccounts.some(a=>a.id===i.accountId))){this.say('有发布号已不在自己或本组，请在那一行重新选号');return;}
    const linkSelections=list.map(i=>this.productLinkFor(i));
    const screenRows=this.publishSheetItems(s.items.filter(i=>i.st==='pub'&&(!s.batchIds||s.batchIds.includes(i.id))));
    const missingLinks=linkSelections.flatMap((x,k)=>x.kind==='missing'?[screenRows.findIndex(i=>i.id===list[k].id)+1]:[]);
    const reviewProducts=list.flatMap(i=>i.dedupProductReview&&!i.traffic?[screenRows.findIndex(row=>row.id===i.id)+1]:[]);
    if(reviewProducts.length){this.say('第'+reviewProducts.join('、')+'条去重片要先确认产品，再核对挂车');return;}
    if(missingLinks.length){this.say('第'+missingLinks.join('、')+'条还没选挂车，请选商品或明确选“不挂车”');return;}
    const intros=list.map(item=>publishIntro(this,item));
    const introErrors=intros.flatMap(({error},k)=>error?['第'+(screenRows.findIndex(i=>i.id===list[k].id)+1)+'条：'+error]:[]);
    if(introErrors.length){this.say(introErrors.join('；'),true);return;}
    const plan = {
      requestId: crypto.randomUUID(),
      renameAfter: s.renameAfter,
      ...(list.some(item=>item.qihao?.slotId)?{qihaoPreparation:1}:{}),
      items: list.map((i,k) => {
        const link=linkSelections[k].link;
        const sc = this.publishTiming(i.id,s);
        return {
          videoId: i.sourceVideoId||i.id,
          ...(i.sourceVideoId?{repeatId:i.id}:{}),
          accountId: i.accountId,
          ...(intros[k].introId!==undefined?{introId:intros[k].introId}:{}),
          scheduledAt: sc.isScheduled
            ? this.qihaoSchedules.get(i.id) ?? (Date.parse(sc.date + "T" + sc.time + ":00+08:00") || 0)
            : null,
          productLink: link?.url || null,
          productName: i.traffic ? "" : link?.productName || link?.name || i.product,
          description: this.publishDescription(i).trim(),
          shortTitle: s.shortTitles[i.id] || "",
          aiLabel: s.aiLabels[i.id] || "无需标注",
          isOriginal: this.publishOriginal(i),
          ...(this.supportsCommentSelection()?{commentSelection:this.selectionFor(i).enabled}:{}),
        };
      }),
    };
    const batches:typeof plan.items[]=[];
    const batchOfVideo=new Map<string,number>(),slots=new Set<string>();
    for(const item of plan.items){
      const slot=JSON.stringify([item.videoId,item.accountId,item.scheduledAt]);
      if(slots.has(slot)){this.say('同一个片子、同一个号和时间只能排一次，请改其中一行',true);return;}
      slots.add(slot);
      const index=batchOfVideo.get(item.videoId)||0;
      (batches[index]??=[]).push(item);
      batchOfVideo.set(item.videoId,index+1);
    }
    const [first,...rest]=batches;
    const startJob=(items:typeof plan.items,requestId:string)=>api("/workspace/publish-jobs",{
      method:"POST",timeoutMs:15_000,body:{...plan,requestId,items},
    });
    const firstJob=await startJob(first,plan.requestId);
    this.activeJob=null;
    this.activePublishJobs.clear();
    this.pendingPublishRows=new Set(rest.flatMap(items=>items.map(item=>item.repeatId||item.videoId)));
    this.stopRemainingPublishJobs=false;
    this.rememberPublishJob(firstJob);
    this.rememberCommentBatch(firstJob);
    const runRows = this.sorted([...list, ...selectedForRun.filter(row => missingFiles.has(row.id))]).list;
    const rejected=this.activeJob.items.filter(item=>item.result==='failed'&&item.not_started===1);
    const failedRows=new Set([...missingFiles,...rejected.map(item=>item.video_id)]);
    this.setState({
      run: {
        order: runRows.map(row => row.id),
        phase: "sending",
        startedAt:Date.now(),
        runState: 'running',
        settings: Object.fromEntries(plan.items.map((item, k) => {
          const id = item.repeatId || item.videoId;
          const {date,time} = this.publishTiming(id,s);
          return [id, {
            accountId: item.accountId,
            cart: list[k].traffic ? undefined : linkSelections[k].link || '不挂车',
            description: item.description,
            schedule: {date,time},
          }];
        })),
        st: Object.fromEntries(runRows.map((i) => [i.id, failedRows.has(i.id)?"failed":"wait"])),
        messages:Object.fromEntries([...missingFiles].map(id=>[id,'这台电脑上找不到这条视频文件，重新从文件夹加一次']).concat(rejected.map(item=>[item.video_id,item.message]))),
        scanAcc: "",
      },
      more: null,
      cartOpen: null,
      publishPanel: null,
    });
    void this.refreshCommentSelection(true);
    void this.performPublish(h,firstJob,rest.map(items=>({items,requestId:crypto.randomUUID()})),startJob).catch(async(e) => {
      const message=publicationMessage(e.message);this.say(message,true);
      if(!rest.length&&(e.code==='PUBLISHER_RUNNING'||message==='正在处理一单，请等这单结束')){
        this.setState({run:null});
        return;
      }
      try{
        if(h.recoverUnstarted)await publishReplyWithin(h.recoverUnstarted({records:this.activeJob.items.map(i=>({publicationId:i.publication_id,result:i.result}))}),30_000,'好麦暂未确认哪些片子没开始');
        await this.refreshActivePublishJob();
      }catch{}
      const run=this.state.run,st={...run.st},messages={...run.messages};
      for(const item of this.activeJob.items){if(['wait','sending'].includes(st[item.video_id]||'wait')){st[item.video_id]=item.result==='failed'?'failed':'uncertain';messages[item.video_id]=publicationMessage(item.message||message);}}
      for(const id of this.pendingPublishRows){st[id]='failed';messages[id]=message;}
      this.completePublishRun({...run,st,messages}, 'review');
      void this.refreshCommentSelection(true);
    });
  }
  async performPublish(h:any,job=this.activeJob,remaining:{items:any[];requestId:string}[]=[],startJob?:(items:any[],requestId:string)=>Promise<any>){
    await this.performPublishJob(h,job);
    for(const {items,requestId} of remaining){
      if(this.stopped||this.stopRemainingPublishJobs||this.state.run?.runState==='stopping')break;
      const next=await startJob!(items,requestId);
      if(this.stopped)return;
      for(const item of items)this.pendingPublishRows.delete(item.repeatId||item.videoId);
      this.rememberPublishJob(next);
      if(this.stopRemainingPublishJobs||this.state.run?.runState==='stopping'){
        const pending=next.items.filter(item=>item.result==='pending');
        if(pending.length)this.rememberPublishJob(await api('/workspace/publish-jobs/'+next.id+'/results',{method:'POST',timeoutMs:15_000,body:{
          results:pending.map(item=>({itemId:item.id,eventId:crypto.randomUUID(),result:'failed',notStarted:true,message:'停止了，这条没发'})),
        }}));
        break;
      }
      this.rememberCommentBatch(next);
      await this.performPublishJob(h,next);
    }
    if(this.stopped||!this.state.run)return;
    const good=this.activeJob.items.filter(item=>['published','scheduled'].includes(item.result));
    // Comment history has its own update notification and can arrive after the
    // run. A missing reply must never hold the publication result dialog open.
    void this.refreshCommentSelection(true);
    await this.renameFinishedFolders(h);
    const run=this.state.run,st={...run.st},messages={...run.messages};
    for(const id of this.pendingPublishRows){st[id]='failed';messages[id]='停止了，这条没发';}
    this.completePublishRun(refreshPublicationRun({...run,st,messages},this.activeJob.items),good.length===run.order.length?'done':'review');
  }
  private async performPublishJob(h:any,job:any){
    let acceptingProgress=true;
    const resultEvents=new Set<string>();
    const publishing=job.items.some(item=>item.result!=='failed'||item.not_started!==1)?h.publish({
      job,
      onProgress: async (ev) => {
        if(!acceptingProgress||this.stopped||!this.state.run)return;
        if(ev.message)ev={...ev,message:publicationMessage(ev.message)};
        const item = job.items.find(
          (i) => ev.publicationId?i.publication_id===ev.publicationId:i.video_id===ev.videoId,
        );
        if (!item) throw new Error("好麦返回了不属于本批的片子");
        if(ev.eventId&&["published","scheduled","failed","uncertain"].includes(ev.status)){
          if(resultEvents.has(ev.eventId))return;
          resultEvents.add(ev.eventId);
          if((item.result==='published'&&ev.status!=='published')||
            (item.result==='scheduled'&&!['scheduled','published'].includes(ev.status))||
            (item.result==='uncertain'&&ev.status==='failed'))return;
        }
        ev={...ev,videoId:item.repeat_id||ev.videoId};
        if (
          ["published", "scheduled", "failed", "uncertain"].includes(ev.status)
        )
          if (ev.persisted) {
            item.result = ev.status; item.message = ev.message || "";
            if(ev.publishedAt)item.published_at=ev.publishedAt;
            if(ev.externalId)item.external_id=ev.externalId;
            item.not_started=ev.status==='failed'&&ev.notStarted===true?1:0;
          } else job = await api(
            "/workspace/publish-jobs/" + job.id + "/results",
            {
              method: "POST",timeoutMs:15_000,
              body: {
                results: [
                  {
                    itemId: item.id,
                    eventId: ev.eventId || crypto.randomUUID(),
                    result: ev.status,
                    ...(introError(ev.code)?{code:ev.code}:{}),
                    ...(ev.introId!==undefined?{introId:ev.introId}:{}),
                    ...(ev.message !== undefined ? { message: ev.message } : {}),
                    ...(ev.publishedAt ? { publishedAt: ev.publishedAt } : {}),
                    ...(ev.externalId ? { externalId: ev.externalId } : {}),
                    ...(ev.notStarted === true ? {notStarted:true} : {}),
                  },
                ],
              },
            },
          ).catch(error=>{if(ev.eventId)resultEvents.delete(ev.eventId);throw error;});
        if(!acceptingProgress||this.stopped||!this.state.run)return;
        this.rememberPublishJob(job);
        const run = this.state.run;
        // Preparation can report another row while the browser is waiting for
        // this person. Only the waiting row (or a new scan) owns the banner.
        const accountReady=ev.stage==='login_ready'&&item.account_id===run.scanAccountId;
        const keepScan=run.phase==='scan'&&run.scanVideoId&&run.scanVideoId!==ev.videoId&&ev.status!=='scan'&&!accountReady;
        if (ev.runState) this.runStateRevision++;
        this.setState({
          ...(ev.status === 'failed' && publishNeedsReimport(ev.message) ? {localMissing: {...this.state.localMissing, [ev.videoId]: ev.message}} : {}),
          run: {
            ...run,
            stoppedUnstarted:ev.code==='stopped'&&run.st[ev.videoId]==='wait'?{...run.stoppedUnstarted,[ev.videoId]:true}:run.stoppedUnstarted,
            runState: ev.runState || run.runState,
            phase: keepScan||ev.status==="scan"?"scan":"sending",
            scanVideoId: keepScan?run.scanVideoId:ev.status==='scan'?ev.videoId:undefined,
            scanAcc: keepScan?run.scanAcc:item.account,
            scanAccountId: keepScan?run.scanAccountId:item.account_id,
            awaitingConfirmation: keepScan?run.awaitingConfirmation:ev.awaitingConfirmation===true,
            scanMessage: keepScan?run.scanMessage:ev.message||"",
            messages: { ...run.messages, [ev.videoId]: ev.message || "" },
            introProgress:ev.stage==='intro_splicing'||ev.status==='intro_splicing'?{...run.introProgress,[ev.videoId]:Math.max(0,Math.min(100,ev.progress||0))}:Object.fromEntries(Object.entries(run.introProgress||{}).filter(([id])=>id!==ev.videoId)),
            publishedTimes:ev.status==='published'&&ev.publishedAt?{...run.publishedTimes,[ev.videoId]:ev.publishedAt}:run.publishedTimes,
            st: {
              ...run.st,
              // 扫码登上只用来收横幅：这一行还在排队，别显示成“等你确认”。
              [ev.videoId]: ev.stage==='login_ready' ? (run.st[ev.videoId]||'wait')
                : ["published", "scheduled"].includes(ev.status)
                ? "ok"
                : ev.status,
            },
          },
        });
        if (ev.message) this.say(ev.message,['failed','uncertain'].includes(ev.status));
        if(ev.status==='failed'&&introError(ev.code))void loadWorkspaceIntros(this,[ev.videoId]);
      },
    }):Promise.resolve();
    try{await publishing;}finally{acceptingProgress=false;}
    // The server may have received a result after the last progress callback.
    // During an outage, persisted host receipts still close the local run.
    let latest;
    try{latest=await api('/workspace/publish-jobs/'+job.id,{timeoutMs:15_000});}
    catch{this.rememberPublishJob(job);return;}
    for(const item of latest.items){
      const local=job.items.find(row=>row.publication_id===item.publication_id);
      if(local&&(item.result==='pending'&&local.result!=='pending'||item.result==='failed'&&local.result==='uncertain'))Object.assign(item,{
        result:local.result,message:local.message,external_id:local.external_id,published_at:local.published_at,not_started:local.not_started});
    }
    this.rememberPublishJob(latest);
  }
  async finish() {
    const h = this.host();
    if (!h) return;
    const job = this.activeJob;
    if (!job) return;
    await this.renameFinishedFolders(h);
    const suffix=job.renameAfter&&job.renameSummary?' · '+job.renameSummary:'',total=this.state.run?.order.length||job.items.length;
    const good = job.items.filter((i) =>
      ["published", "scheduled"].includes(i.result),
    ).length;
    const failed=this.state.run?.order.filter(id=>this.state.run.st[id]==='failed').length||0;
    const uncertain=Math.max(0,total-good-failed);
    await this.load();
    this.setState({
      run: null,
      sheet: null,
      tab: good === total ? "done" : "pub",
      extra: null,
    });
    this.say(
      good !== total
        ? good+' 条已确认'+(failed?'，'+failed+' 条没发出去':'')+(uncertain?'，'+uncertain+' 条待核对':'')+suffix
        : good +
            " 条" +
            (job.items.some((i) => i.result === "scheduled")
              ? "定好时了"
              : "发好了") +
            suffix,
      good !== total,
    );
    this.activeJob = null;
  }
  async renameFinishedFolders(h:any){
    const job=this.activeJob;if(!job?.renameAfter||job.renameSummary)return;
    const blocked=new Set(this.state.items.filter(i=>this.state.localMissing?.[i.id]).map(i=>i.folderRef));
    for(const row of this.state.items)if(this.pendingPublishRows.has(row.id)&&row.folderRef)blocked.add(row.folderRef);
    const folders=[...new Set(job.items.map(i=>i.folder_ref).filter(Boolean))].filter(ref=>!blocked.has(ref)&&job.items.filter(i=>i.folder_ref===ref).every(i=>['published','scheduled'].includes(i.result)));
    if(!folders.length){job.renameSummary='没有需要改名的文件夹';return;}
    const pending='文件夹改名还没有回话，请去文件夹看一下';
    try{const result=await publishReplyWithin<{renamed:unknown[];failed:unknown[]}>(h.renameFolders({folderRefs:folders,suffix:this.renameSuffix()}),30_000,pending);job.renameSummary=result.renamed.length+' 个文件夹已改名，加上“'+this.renameSuffix().replace(/[（）]/g,'')+'”'+(result.failed.length?'，'+result.failed.length+' 个没改成，请检查文件夹连接':'');}
    catch(error){job.renameSummary=error.message===pending?pending:'文件夹没改成，请检查文件夹连接';}
  }
  renameSuffix() {
    const iso = this.today();
    return (
      "（已发" + Number(iso.slice(5, 7)) + "." + Number(iso.slice(8, 10)) + "）"
    );
  }

  async showWorkspacePreview(item:any){
    if(this.submitting)return;
    const h=bridge(!!this.dto?.config.enableMock);
    this.openedPreview=undefined;
    this.setState({sheet:"preview",pvId:item.id,hotPvId:null,hover:null});
    const attempt={};this.previewAttempt=attempt;
    if(item.st==='jy'&&!item.draft)return;
    if(item.draft)return this.loadPreview(item);
    return this.loadWorkspacePreview(item,h,()=>!this.stopped&&this.previewAttempt===attempt&&
      this.state.sheet==='preview'&&this.state.pvId===item.id&&!this.state.hotPvId);
  }

  private async loadWorkspacePreview(item:any,h:ReturnType<typeof bridge>,current:()=>boolean){
    // Preview requests can overlap when marking or navigating between clips.
    // Only the currently open clip can update the player or show errors.
    try {
      let message='';
      if(item.delivery==='video'){
        if(h?.capabilities?.localVideo===1&&h.localVideo){
          let local;
          try { local=await h.localVideo({videoId:item.sourceVideoId||item.id}); }
          catch { local={playable:false,reason:'本机片子暂时打不开，可以先下载看'}; }
          if(!current())return;
          if(local.playable){
            this.openedPreview={id:item.id,hot:false,url:local.url,video:local.url,local:true};
            this.onChange();
            return;
          }
          message=publicationMessage(local.reason,'本机没有这条完整片子，可以先下载看');
        }else message='更新好麦后点开直接看完整的，现在可以先下载';
      }
      const result = await this.requestPreview(item,false,message);
      if(!current())return;
      if(message&&this.openedPreview?.id===item.id){this.openedPreview.message=message;this.onChange();}
      if (h?.isMock && result.pending) {
        const asset = h.previewAsset?.(item.fileKey, item.product) || "/demo/视频/t14.mp4";
        const response = await fetch(asset);
        await api("/workspace/mock-preview?videoId=" + (item.sourceVideoId||item.id), {
          method: "POST",
          file: new File([await response.blob()], "preview.mp4", {type: "video/mp4"}),
        });
        const cover = await fetch(asset.replace("/视频/", "/封面/").replace(".mp4", ".jpg"));
        await api("/workspace/mock-cover?videoId=" + (item.sourceVideoId||item.id), {
          method: "POST",
          file: new File([await cover.blob()], "cover.jpg", {type: "image/jpeg"}),
        });
        if(current())await this.load();
      } else if (result.pending) this.say(message||pendingPreviewMessage);
    } catch(error) {
      if(this.stopped)return;
      if(error.status===401){await invalidateSession();this.onLogout();}
      else if(current())this.say(error.message||'暂时没办好，请稍后再试');
    }
  }

  openPublishingSheet(explicitIds?:string[],autoAppend?:boolean){
    if (this.state.run) { this.showPublishRun(); return; }
    if(!this.dto){this.publishOpenRequested=true;void this.refreshWorkspace();return;}
    this.publishOpenRequested=false;
    this.publishSheetFollowsReview=true;
    this.publishSheetTouched=false;
    const available = this.state.items.filter(item => item.st === 'pub');
    this.publishSheetAutoAppend=!!autoAppend;
    const requested = [...new Set([
      ...(explicitIds || this.publishReview?.snapshot.ids || available.map(item=>item.id)),
      ...available.filter(item=>item.sourceVideoId).map(item=>item.id),
    ])];
    const blocked=new Set(available.filter(item=>!this.canPublishQihaoRow(item)).map(item=>item.id));
    const ids=requested.filter(id=>!blocked.has(id));
    const wanted=new Set(ids);
    const items = this.state.items.map(item =>
      item.st === 'pub' ? {...item, sel: wanted.has(item.id) && !item.publishLock && (this.pasteCheckboxes.get(item.id)?.checked ?? true)} : item);
    const sched={...this.state.sched,...this.automaticPublishTimes(items.filter(item => item.st === 'pub' && item.sel))};
    this.setState({items, batchIds: ids, sheet: 'publish', fold: null, run: null, more: null,
      cartOpen: null, nl: null, cartAll: true, publishPanel: null, accountUndo: null, productUndo: null,
      localMissing: {}, ...this.qihaoPublishTimes(ids,sched,this.state.rowModes,this.state.manualTimes)},false);
  }
  appendPublishRows(ids:string[],change:any={},saveToReview=true){
    const s=this.state,source=change.items||s.items;
    if(!qihaoPreparationBridge(this.quietHost())){
      const blocked=new Set(source.filter(item=>item.qihao?.slotId).map(item=>item.id));
      ids=ids.filter(id=>!blocked.has(id));
    }
    const wanted=new Set(ids),previous=new Set(change.batchIds||s.batchIds||[]);
    if(saveToReview)this.addReviewMembers(source.filter(i=>i.st==='pub'&&wanted.has(i.id)&&!i.publishLock).map(i=>i.id));
    const items=source.map(i=>i.st==='pub'&&wanted.has(i.id)?{...i,sel:!i.publishLock}:i);
    const all=this.automaticPublishTimes(items.filter(i=>i.st==='pub'&&i.sel)),sched={...s.sched};
    // Only arriving/re-added rows receive automatic times; keep every existing row's time.
    for(const id of ids)if((!previous.has(id)||!s.items.find(i=>i.id===id)?.sel||!sched[id])&&(!s.manualTimes?.[id]||!sched[id]))sched[id]=all[id];
    this.setState({...change,items,batchIds:[...new Set([...previous,...ids])],sched});
  }
  private removedDraft?:{id:string;draft:PublishDraft};
  private repeatMetadataFrom(source:any){
    return {product:source.product||'',traffic:!!source.traffic,publishDescription:this.publishDescription(source).slice(0,2000)};
  }
  private newRepeatRow(id:string,source:any){
    return {...source,...this.repeatMetadataFrom(source),id,sourceVideoId:source.sourceVideoId||source.id,accountId:null,account:'',
      st:'pub',sel:true,publishLock:null,publishMetadataLock:null,publishLockReason:'',publishStalled:false,publishDraft:{},
      publicationId:null,externalId:null,when:'',plays:'—',likes:'—'};
  }
  private async repeatPublishRow(source:any){
    if(this.state.run||this.publishPasteSaving||source.qihao?.slotId)return;
    const id=crypto.randomUUID(),videoId=source.sourceVideoId||source.id;
    const fromSheet=this.state.sheet==='publish';
    await api('/workspace/publish-repeats',{method:'POST',body:{rows:[{
      id,videoId,...(source.history?{}:{metadata:this.repeatMetadataFrom(source)}),
    }]}});
    if(source.history)await this.load();
    if(this.stopped)return;
    if(fromSheet&&this.state.sheet!=='publish')return;
    if(source.history&&!this.state.items.some(item=>item.id===id))throw Error('已加入发布单，重新打开就能看到');
    const items=this.state.items.some(item=>item.id===id)?this.state.items:[...this.state.items,this.newRepeatRow(id,source)];
    if(this.state.sheet!=='publish'){
      this.setState({items},false);
      this.openPublishingSheet();
    } else this.appendPublishRows([id],{items},false);
    this.setState({more:id});
  }
  private async removeRepeatRow(id:string,confirmInterrupted=false){
    if(!await this.flushPublishDrafts())throw Error(draftSaveMessage);
    await api('/workspace/publish-repeats/'+id,{method:'DELETE',...(confirmInterrupted?{body:{confirmInterrupted:true}}:{})});
    if(this.stopped)return;
    this.loadEpoch++;
    const patch:any={items:this.state.items.filter(row=>row.id!==id),batchIds:this.state.batchIds?.filter(row=>row!==id),
      more:this.state.more===id?null:this.state.more};
    this.applyPublishDraft(id,this.draftChanges(this.readPublishDraft(id),{}),patch);
    this.setState(patch,false);
    this.pasteFilled.delete(id);
    this.publishTimeEdits.delete(id);
    this.publishDraftObserved.delete(id);
  }
  removePublishRow(id:string){
    const row=this.publishRows().find(row=>row.id===id);
    if(this.state.sheet!=='publish'||this.state.run||!row)return;
    if(row.publishLock){
      if(interruptedPublishRow(row))this.setState({publishRemoval:{id,name:row.displayName||row.title||row.file}});
      return;
    }
    if(row.sourceVideoId){void this.act(()=>this.removeRepeatRow(id));return;}
    this.removeOriginalPublishRow(id);
  }
  async confirmPublishRemoval(){
    const prompt=this.state.publishRemoval;
    if(!prompt)return;
    const epoch=this.loadEpoch+1;
    try{
      await this.load();
      if(this.stopped||this.state.publishRemoval!==prompt)return;
      if(this.loadEpoch!==epoch)throw Error('发布状态正在更新，请稍后再试');
      const row=this.publishRows().find(item=>item.id===prompt.id);
      if(!row||this.state.run||!interruptedPublishRow(row))
        throw Error(row?.publishLockReason||'这条的发布状态已经变了，请重新看一下');
      if(row.sourceVideoId)await this.removeRepeatRow(row.id,true);
      else{
        this.removeOriginalPublishRow(row.id);
        await this.publishReview.settled();
      }
    }finally{
      if(!this.stopped&&this.state.publishRemoval===prompt)this.setState({publishRemoval:null});
    }
  }
  /** 12-01 同事误点“全部加进发布单”后没法一次退回：发布单头部“全部拿出来”拿的就是这些行。
   *  只拿还没开始、没排上、没发出去的原片行；正在发、已排定时、已发（publishLock，或发布单里记成发了 / 排上了）的不动；
   *  “加已发片子”的重发行要在服务器上删、也不在工作台里，不在这里拿。 */
  takeOutAllIds(){
    if(this.state.sheet!=='publish')return [];
    return this.publishRows().filter(row=>!row.publishLock&&!row.sourceVideoId&&
      !['sent','scheduled'].includes(this.publishReview?.status(row.id)||'')).map(row=>row.id);
  }
  /** 确认以后一批拿出：和逐条“拿出来”同一条路——先从发布单的行里去掉，再走 removePublishMembers 清名单、本机草稿，
   *  并撤掉加进来时顺带打的“已审”，片子回到工作台原来的日期里。 */
  confirmTakeOutAll(){
    const prompt=this.state.publishTakeOut;
    if(!prompt)return;
    const asked=new Set<string>(prompt.ids),ids=this.takeOutAllIds().filter(id=>asked.has(id));
    if(this.state.run||!ids.length){this.setState({publishTakeOut:null});return;}
    const out=new Set(ids),s=this.state,batch=s.batchIds||s.items.filter(item=>item.st==='pub').map(item=>item.id);
    this.publishSheetTouched=true;
    this.removedDraft=undefined;this.removedReview=undefined;
    this.reschedule({publishTakeOut:null,removed:null,items:s.items.map(item=>out.has(item.id)?{...item,sel:false}:item),
      batchIds:batch.filter(id=>!out.has(id)),more:s.more&&out.has(s.more)?null:s.more});
    this.removePublishMembers(ids,true);
  }
  private removeOriginalPublishRow(id:string){
    this.publishSheetTouched=true;
    this.removedDraft={id,draft:this.readPublishDraft(id)};
    super.removePublishRow(id);
    if(!this.state.run&&this.publishReview?.has(id)){
      this.removedReview={id,reason:this.publishReview.snapshot.failures.get(id),markedAt:this.reviewMarks.groupAt(id)};
      this.removePublishMembers([id],true);
    }else this.removePublishMembers([id]);
  }
  editPublishTime(id:string,mode:'batch'|'sched'|'now',date:string,time:string){
    this.publishTimeEdits.set(id,(this.publishTimeEdits.get(id)||0)+1);
    const patch={};
    this.applyPublishDraft(id,{timing:mode==='batch'?{mode}:{mode,manual:{date,time}}},patch);
    this.setState(patch);
  }
  setPublishMode(mode:string){
    for(const row of this.publishRows())if(!row.publishLock&&(!this.state.rowModes?.[row.id]||this.state.rowModes[row.id]==='batch'))
      this.publishTimeEdits.set(row.id,(this.publishTimeEdits.get(row.id)||0)+1);
    this.setState({pubMode:mode});
  }
  reschedule(change:any){
    const next={...this.state,...change},list=this.sorted(next.items.filter(i=>i.st==='pub'&&i.sel&&!i.publishLock)).list;
    for(const row of list)if(!next.manualTimes?.[row.id]&&
      (Object.hasOwn(change,'startDate')&&!next.pastedDates?.[row.id]||Object.hasOwn(change,'startTime')&&!next.pastedTimes?.[row.id]))
      this.publishTimeEdits.set(row.id,(this.publishTimeEdits.get(row.id)||0)+1);
    const sched={...next.sched,...this.automaticPublishTimes(list,next)};
    this.setState({...change,sched});
  }
  automaticPublishTimes(list:any[],s=this.state){
    const sched=this.computeSched(list,s.startDate,s.startTime);
    for(const row of list){
      const id=row.id;
      if(s.manualTimes?.[id]&&s.sched[id])sched[id]=s.sched[id];
      else if(s.pastedDates?.[id]||s.pastedTimes?.[id])sched[id]={date:s.pastedDates?.[id]||s.startDate,time:s.pastedTimes?.[id]||s.startTime};
    }
    return sched;
  }
  // 扫码那一步细分成 等你确认 / 请扫码 / 正在认号。发布单的行和工作台黑卡共用这一套，免得一处写“等你确认”另一处写“请扫码”。
  scanLabel(id:string){
    const s=this.state,item=this.activeJob?.items.find((i:any)=>i.video_id===id),raw=s.run?.messages?.[id]||item?.message||'',msg=raw?publicationMessage(raw):'';
    return s.run?.awaitingConfirmation&&item?.account_id===s.run.scanAccountId?'等你确认':!msg||msg.startsWith('请用微信扫码')?'请扫码':'正在认号';
  }
  async resubmitReturned(id:string,text?:string) {
    if(this.submitting)throw Error('正在交，等这一条交完');
    const item=this.state.items.find(i=>i.id===id&&this.itemTab(i)==='returned');
    if(!item)throw Error('这条状态变了，请刷新后再看');
    const h=this.host();if(!h)throw Error('请在好麦里重交');
    if(!h.editing?.resubmit&&isClearedVideoReturn(item))throw Error(oldHostClearedVideoMessage);
    this.submitting=true;
    try {
      const copy=text??(item.editingQueueReason===missingVideoDeliveryReason?item.script:undefined);
      const requirements=this.state.requirements||'';
      if(h.editing?.resubmit){
        const receipt=await h.editing.resubmit({videoId:id,copy,requirements});
        if(receipt?.fileKey!==item.fileKey||!receipt.videoId||receipt.videoId===id||receipt.taskId===item.taskId||!/^[a-f0-9-]{36}\.\d+$/iu.test(receipt.taskId))
          throw Error('好麦还没确认新的剪辑任务，请再试一次');
      }else throw Error('换文案重交需要更新好麦，请先把好麦更新到最新版');
      await this.load().catch(()=>{});
      this.say('已重交，剪辑队列更新后会出现在“排队”');
    } finally {this.submitting=false;this.onChange();}
  }
  private labelCache=new WorkspaceLabelCache();
  itemTab(item:any){
    return item.sourceVideoId&&item.st==='pub'?'':super.itemTab(item);
  }
  renderVals() {
    const scheduleRange=publishScheduleRange(this.now());
    // Older servers do not supply displayName. Compute every visible list with
    // the same policy before deriving cards, preview and publication rows.
    const {labels:videoLabels,trafficTitles}=this.labelCache.read(this.state.items);
    for(const item of this.state.items)item.displayName=videoLabels.get(item.id)||item.product;
    const s = this.state;
    const d = this.dto || {
        stats: { series: [] },
        config: {},
        hot: [],
        accounts: [],
        todayPublished: 0,
        catalog: { names: [] },
      };
    const marks=this.reviewMarks.markedIds;
    const workbenchItems=s.items.filter(item=>!item.sourceVideoId||item.st==='done');
    const ready=workbenchItems.filter(item=>item.st==='pub');
    const reviewed=ready.filter(item=>marks.has(item.id));
    const unreviewed=ready.filter(item=>!marks.has(item.id));
    const filterTab=isWorkspaceFilterTab(s.tab)?s.tab:undefined;
    const filterResult=this.filterCache.read(workbenchItems,videoLabels,trafficTitles,d.filterData,this.workspaceFilter,marks);
    const matching=filterTab&&filterResult.active?filterResult.tabs[filterTab].ids:undefined;
    const visible=s.tab==='reviewed'?reviewed.filter(item=>!matching||matching.has(item.id)):
      this.motionCardRows(workbenchItems,matching).filter(item=>s.tab!=='pub'||!marks.has(item.id));
    const v=super.renderVals(visible);
    const showingReview=s.tab==='reviewed';
    const tab=v.tabs[0];
    Object.assign(tab,{reviewSide:'pub',n:unreviewed.length,pick:()=>this.pickReviewTab('pub')});
    v.tabs.splice(1,0,{label:'已审',reviewSide:'reviewed',n:reviewed.length,sel:showingReview,cls:showingReview?'on':'',pick:()=>this.pickReviewTab('reviewed')});
    v.headB=createElement('span',null,'还没审，审过的 '+reviewed.length+' 条在',
      createElement('span',{className:'review-headline-tab'},'“已审”'),'里');
    if(showingReview){
      v.tabHint='';
      v.emptyText='还没有已审的片子';
    }
    const dark=this.props.theme==='dark';
    const inPreview=s.sheet==='preview'&&!s.hotPvId;
    if(this.reviewUndo)(inPreview?v.pv:v).reviewUndo=createElement(ReviewUndo,{message:this.reviewUndo.message,dark,inPreview,restore:()=>{
      const action=this.reviewUndo;
      this.reviewUndo=undefined;
      clearTimeout(this.reviewUndoTimer);
      action?.restore();
      this.onChange();
    }});
    if(this.toastAtBottom && v.hasToast)v.toastKind += ' discard-restored';
    if(filterTab&&this.dto){
      const facets=filterResult.tabs[filterTab];
      if(this.filterPanel?.facets!==facets){
        this.filterPanel={facets,element:createElement(WorkspaceFilters,{model:{
          ...facets,filter:this.workspaceFilter,change:this.changeWorkspaceFilter,
          suggest:(query)=>this.filterCache.suggest(filterTab,query),
        }})};
      }
      v.workspaceFilter=this.filterPanel.element;
    }
    if(filterResult.active)for(const [key,label] of workspaceFilterTabs){
      const tab=v.tabs.find(tab=>tab.label===label);
      if(tab){tab.n=filterResult.tabs[key].ids.size;tab.filterDot=true;}
    }
    const invoke = (f) => () => void this.act(f,true),
      h = bridge(!!d.config.enableMock);
    const closeSheet=v.closeSheet;v.closeSheet=()=>{if(this.submitting){this.say('正在交给剪辑，视频大的要几分钟，别关好麦');return;}if(!this.state.importing)closeSheet();};
    // Keep one modal focus scope while asking about duplicates. The selected
    // folder and submit state stay intact when the original sheet remounts.
    if(s.duplicatePrompt)v.isSubmit=false;
    Object.assign(v,{submitFeedback:s.submitFeedback,submitBindWarning:s.submitBindWarning||'',showSubmitFeedback:s.sheet!=='submit'&&!!(s.submitFeedback||s.submitBindWarning),dismissSubmitFeedback:()=>this.setState({submitFeedback:null}),retrySubmitBinding:()=>void this.bindSubmitted(h),submitPending:this.submitting,submitDone:s.submitFeedback?.phase==='success',submitDisabled:this.submitting||!s.picked||s.submitFeedback?.phase==='success',submitButton:this.submitting?'正在交…':s.submitFeedback?.phase==='success'?'已交上':'提交'});
    v.openSubmit=()=>{if(this.submitting){this.say('正在交，别重复点');return;}this.clearSubmitResult();this.setState({sheet:'submit',picked:false,subDoc:null,noDocFolder:null});};
    Object.assign(v,{pmLoaded:!!this.dto,pmLoading:!this.dto,pmScope:s.tab,pmConnection:this.motionPoll.value(),pmMaking:s.items.some(i=>this.itemTab(i)==='make'),pmImports:importMotionRows((s.impIds||[]).filter(id=>s.importing||s.importProgress?.[id]),s.items,s.importProgress),pmCelebration:Date.now()<this.motionCelebrate.until?{n:this.motionCelebrate.n,at:this.motionCelebrate.until}:null});
    v.bigNum=String(unreviewed.length).padStart(2,'0');if(!v.isBusy)v.busyText='没有在做的';
    const [hh, mm, ss] = clockParts(new Date(this.now()));
    Object.assign(v, {
      clock: [hh, mm, ss].join(":"),
      dateText: dateText(new Date(this.now())),
      groupName: this.user.groupName || "",
      userName: this.user.name,
      isMock: !!h?.isMock,
      canReport: !!d.config.enableVideoReport,
      canDownload: !!d.config.enableVideoDownload,
      openMe: () => this.setState({ extra: "me" }),
      renameSuffix: this.renameSuffix(),
      helpPublish:!!s.helpPublish,
      working:this.busy||!!s.importing,
      draftStorageController:this,
      editingController:this,
      exportPendingCount:(s.exportChoices||[]).length,
      hasExportNotice:!!(s.exportChoices?.length||s.exportNote||s.exportError||s.importNotice),
      exportNotice:s.exportError||s.importNotice||s.exportNote||'有导出的视频需要选一下是哪条草稿',
      showExportChoices:()=>this.setState({tab:'jy'}),
      dismissExportNotice:()=>this.setState({exportNote:'',exportError:'',importNotice:''}),
      hasImportProgress:!!(s.importing||s.importError||Object.keys(s.importProgress||{}).length),
      importError:s.importError||'',
      // A cleaned draft cannot be imported again, so no 重试 there; the sentence above says what to do.
      importButtonText:s.importing?'正在导入…':s.importCleaned?'知道了':s.importError?'重试导入':'导入',
      helpPublishClass:s.helpPublish?'on':'',
      toggleHelpPublish:()=>this.setState({helpPublish:!this.state.helpPublish}),
      batchAiLabel:s.batchAiLabel||'',
      setBatchAiLabel:e=>{const label=e.target.value,aiLabels={...s.aiLabels};for(const item of s.items.filter(i=>i.st==='pub'&&i.sel))aiLabels[item.id]=label;this.setState({batchAiLabel:label,aiLabels});},
      applyBatchAiLabel:()=>{if(!s.batchAiLabel)return;const next={...this.state.aiLabels};for(const item of this.state.items.filter(i=>i.st==='pub'&&i.sel))next[item.id]=s.batchAiLabel;this.setState({aiLabels:next});this.say('已把这批片子的视频标注改为“'+s.batchAiLabel+'”');},
      issueDetail: s.issueDetail,
      setIssueDetail: (e) => this.setState({ issueDetail: e.target.value }),
      requirements: s.requirements,
      setRequirements: (e) => this.setState({ requirements: e.target.value }),
      closeAll: () => {
        if (s.run && s.run.phase !== "done") return;
        v.closeSheet();
      },
      submitHeading: this.submitSelection?.name || "原片与文案",
      submitDocument:
        this.submitSelection?.files[0]?.filename?.replace(/\.mp4$/i, ".txt") ||
        "文案.txt",
      pickFolder: invoke(() => this.chooseFolder("submit")),
      repick: invoke(() => this.chooseFolder("submit")),
      noDocHint: s.sheet === "submit" && !!s.noDocFolder,
      noDocToPublish: () => {
        const dropped = this.state.noDocFolder?.droppedFiles || undefined;
        this.setState({ noDocFolder: null });
        this.openPublishingSheet();
        void this.readPublishFolder(dropped);
      },
      doSubmit: () => void this.submit(),
      doImport: invoke(() => this.state.importCleaned ? this.setState({sheet:null,importCleaned:false,importError:''}) : this.importDrafts()),
      startRun: invoke(() => this.publish()),
      finish: invoke(() => this.finish()),
      reopenWin: invoke(async () => {
        if (this.host())
          await h.reopenLogin({ accountId: s.run?.scanAccountId });
      }),
      scanHeading: s.run?.awaitingConfirmation ? "发布停在这里，等你确认" : "请在浏览器确认“" + (s.run?.scanAcc || "") + "”",
      scanHint: s.run?.scanMessage || "视频号窗口已打开，请在里面确认当前号。认出目标号后会接着发。",
      scanAction: s.run?.awaitingConfirmation ? "我选好了，接着发" : "窗口找不到？重新弹出",
      runHint: s.run?.awaitingConfirmation ? /^(视频号认出的商品|没读到视频号认出的商品名)/.test(s.run.scanMessage||'') ? '同一商品才点“我选好了，接着发”；不是同一商品，请关闭发布器窗口，再到发布单换链接' : "请核对上面的停住原因，处理后点“我选好了，接着发”" : "可以去做别的，发完会提醒你",
      showScanIllustration: !s.run?.awaitingConfirmation && (!s.run?.scanMessage || s.run.scanMessage.startsWith("请用微信扫码")),
      scanWindowLabel: s.run?.awaitingConfirmation ? "窗口已保留" : s.run?.scanMessage && !s.run.scanMessage.startsWith("请用微信扫码") ? "确认视频号" : "微信扫码登录",
      scanDone: () => {
        if (h?.isMock) void h.scanDone?.();
      },
      pasteHot: () => this.setState({ sheet: null, extra: "external" }),
      sendIssue: invoke(async () => {
        if (!s.reason) {
          this.say("先选哪里不对");
          return;
        }
        await api("/workspace/report", {
          method: "POST",
          body: { videoId: s.issId, reason: s.reason, detail: s.issueDetail },
        });
        await this.load();
        this.setState({ sheet: null, tab: "make", issueDetail: "" });
        this.say("交回去了，重做好会回到“可以发”");
      }),
      copyScript: invoke(async () => {
        await copyText(s.items.find((i) => i.id === s.pvId)?.script || "");
        this.say("文案复制好了");
      }),
      allowDrop: (e) => e.preventDefault(),
      allowExportDrop:e=>{if(!s.sheet&&!s.extra&&e.dataTransfer.types.includes('Files'))e.preventDefault();},
      dropExport:e=>this.dropExports(e),
      dropSubmit: (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (s.sheet === "publish" && s.run) return;
        const files = [...e.dataTransfer.files];
        if (s.sheet === "publish") void this.readPublishFolder(files);
        else void this.act(() => this.chooseFolder("submit", files),true);
      },
      dropShots: (e) => {
        e.preventDefault();
        void this.act(() => this.uploadShots([...e.dataTransfer.files]));
      },
      pasteShots: (e) => {
        const files = [...e.clipboardData.files];
        if (files.length) {
          e.preventDefault();
          void this.act(() => this.uploadShots(files));
        }
      },
    });
    v.aliveTrue=true;
    v.aliveTickerLabel='今天 · 可以发';
    v.aliveTickerValue=v.bigNum;
    v.aliveClock=this.aliveClock;
    const publishedToday=this.dto?.publishDay?.published;
    v.logoPet={loaded:!!this.dto,scope:this.user.id,connection:v.pmConnection,count:d.todayPublished,items:s.items,extra:s.extra,submitFeedback:s.submitFeedback,run:s.run,failureAt:this.logoFailureAt,completedDates:this.completedDateEvent};
    const elapsedHours=Math.max(1,((this.now()+8*3600000)%86400000)/3600000);
    v.aliveHeat=publishedToday===undefined?undefined:heat(publishedToday/elapsedHours,publishHourlyHeat);
    v.aliveRecords=s.items.map(item=>({key:'card:'+item.id,name:'片子做好了',count:item.st==='make'?0:item.st==='pub'||item.st==='jy'?1:null}));
    v.metas[2].n = d.todayPublished;
    v.metas[2].showHeat = true;
    if (!s.items.some((i) => i.st === 'make'))
      v.figText = "今天发了 " + d.todayPublished + " 条";
    v.rawVids = (this.submitSelection?.files || [])
      .slice(0, s.subDoc ? 1 : 200)
      .map((f) => ({ img: f.img || "", name: f.filename, dur: f.dur }));
    v.docSecs = this.references(this.submitSelection?.files || [], false).map(
      (f, k) => ({
        n: k + 1,
        acc: d.accounts.find((a) => a.id === this.submitSelection?.files[k]?.accountId || a.name === this.recognizeAccount(this.submitSelection?.files[k]?.relativePath||f.filename))?.name || "",
        product: f.product,
        first: f.copy.split("\n")[0],
        // 11-29：交剪辑这一步也提醒一句正文牌子和产品对不上，只提醒不拦。
        brandNote: (() => { const m = f.product && copyBrandMismatch(f.product, f.copy || ""); return m ? copyBrandWarning(f.product, m) : ""; })(),
      }),
    );
    const returned=s.items.filter(item=>this.itemTab(item)==='returned');
    const fixReturned=(id)=>this.setState({tab:'returned',p:1,sheet:null,returnFocus:id,returnFocusRequest:(s.returnFocusRequest||0)+1,hover:null});
    v.notReturned=s.tab!=='returned';
    v.returnedTop=createElement(ReturnedTop,{items:returned,onFix:fixReturned});
    v.returnedList=s.tab==='returned'?createElement(ReturnedList,{items:returned,focus:s.returnFocus,focusRequest:s.returnFocusRequest,
      canReplaceCopy:typeof this.quietHost()?.editing?.resubmit==='function',onSubmit:(id,text)=>this.resubmitReturned(id,text)}):null;
    v.tabs.forEach(t=>{t.returnPip=t.label==='退回'&&returned.length>0;});
    v.metas.push({label:'退回',n:returned.length,lookCls:returned.length?'look-attention':'',go:()=>this.setState({tab:'returned',hover:null})});
    if(s.tab==='returned')v.tabHint='剪辑退回来的，照原因改好再交';
    const now=this.now();
    for(const [index,status] of ['make','jy','done','queued'].entries())v.metas[index].pmReceived=Date.now()-(this.receivedAt.get(status)||0)<1100;
    for(const [status,label] of [['pub','可以发'],['jy','剪映里'],['queued','排队'],['make','正在做'],['done','已发']]){
      const target=v.tabs.find(t=>t.label===label);
      if(target)target.pmReceived=Date.now()-(this.receivedAt.get(status)||0)<1100;
    }
    const metaOrder=['正在做','排队','退回','剪映里','今天已发'];v.metas.sort((a,b)=>metaOrder.indexOf(a.label)-metaOrder.indexOf(b.label));
    v.cards.forEach((c, k) => {
      const item = visible[k];
      c.coverLoaded=(e)=>this.coverLoaded(item,e.currentTarget.getAttribute('src')||'');
      c.coverError=()=>this.coverFailed(item);
      c.displayName=item.displayName;
      if (item.st === 'pub' && item.traffic) {
        c.tag = '流量';
        c.tagCls = 'traffic-tag';
        c.displayName = trafficTitles.get(item.id);
        c.product = '流量视频';
        c.alt = (item.account || '还没选号') + ' 流量视频 封面';
      }
      c.canWithdraw=item.st==='make'&&item.line==='autoedit'&&!!s.withdrawable?.[item.id];
      c.withdraw=invoke(()=>this.openWithdrawal(item.id));
      if(item.recutVideoId)c.recutAction=createElement('span',{className:'note editing-recut'},'正在重剪');
      else if(this.completedEditing(item)&&!item.publishLock)c.recutAction=createElement('button',{
        type:'button',className:'link sm editing-recut',onClick:e=>{e.stopPropagation();this.openRecut([item]);}
      },'按新要求重剪');
      c.id = item.id;
      const downloadResult=this.downloadState.results.find(row=>row.videoId===item.id);
      c.downloadFailed=!!downloadResult&&!downloadResult.ok;
      c.downloadOverlay=createElement(DownloadCardResult,{result:downloadResult,current:this.downloadState.currentId===item.id,
        retry:()=>void this.act(()=>this.retryDownload(item.id)),disabled:this.downloadState.running});
      const toggle=c.toggle;c.toggle=()=>{if(!this.downloadState.running)toggle();};
      c.canImport = item.delivery !== 'video';
      c.discardHint = item.st === 'pub'
        ? item.publishStalled ? item.publishLockReason : item.sel ? item.discardBlock : ''
        : '';
      c.submitArrival=(s.submitArrivals||[]).includes(item.id);
      const stored=s.draftStorage?.rows?.find(row=>row.videoId===item.id);
      c.draftStorageLabel=stored?.presence==='cleaned'?'草稿已清理':stored?.presence==='missing'?'草稿已不在':'';
      c.canReimport=!item.draft&&(item.importedAt!=null||!!stored||item.st==='jy');
      c.reimportUnavailable=h?.capabilities?.draftReimport!==1;
      c.reimport=()=>{if(!c.pmScanLeaving)void this.reimportDraft(item.id);};
      c.isDraft = !!item.draft;
      const keep=item.draft||c.draftStorageLabel?draftKeep(item.completedAt,now):null;
      c.draftExpired=item.draft&&this.isDraftCleaned(item);
      c.keepText=c.draftExpired?'共享盘上的草稿已经清掉了，要的话重新交给剪辑':keep?.state==='expired'?'':keep?.text||'';
      c.keepCls=c.draftExpired?'gone':keep?.state==='today'?'soon':'';
      c.canImportDraft=c.isDraft&&!c.draftExpired;
      c.canReimportNow=c.canReimport;
      c.isJy = item.st === "jy" && !item.draft;
      if(c.isJy){c.exportNote=s.exportProblems?.[item.id]||'';c.hasExportProblem=!!c.exportNote;}
      c.dropExport=e=>{if(c.isJy)this.dropExports(e,item.id);};
      c.exportMatches=(s.exportChoices||[]).filter(choice=>c.isJy&&choice.candidates.some(d=>d.videoId===item.id)).map(choice=>({filename:choice.filename,confirm:invoke(()=>this.chooseExport(choice.token,item.id))}));
      c.still = !!item.img && (s.hover !== item.id || !item.video);
      // Cover-only cards have no inline player or scrub bar to update while scrolling.
      if (!item.img || !item.video) c.enter = c.leave = c.scrubMove = undefined;
      if (item.draft) { c.tag = "草稿"; c.selCls = item.sel && !c.draftExpired ? "sel" : ""; }
      c.makeText = this.itemLabel(item);
      c.queueLook=this.itemTab(item)==='queued'||this.itemTab(item)==='make';
      c.editLive=item.st==='make'&&item.editingQueueState==='running';
      c.queueLookCls=item.editingQueueState==='awaiting_receipt'?'look-queue-card awaiting-receipt':c.queueLook?'look-queue-card':'';
      const badge=editingQueueBadge(item,c.canWithdraw);
      c.queueLookLabel=badge.label;
      c.queueLookTitle=badge.title;
      if(c.queueLook){c.making=false;c.queueWaiting=false;}
      if(item.st==='make')c.tag=this.itemLabel(item);
      c.makingStatus=item.st;
      const scan=this.cardScans.get(item.id);
      const scanning=scan?.tab===s.tab&&!scan.holding&&!(s.tab==='jy'&&scan.old.st==='make');
      c.pmState=item.st;
      c.pmScanFrom=scanning?scan.old.st:'';
      c.pmScanLeaving=scan?.tab===s.tab&&scan.next.st!==s.tab;
      c.reviewReady=(s.tab==='pub'||showingReview)&&item.st==='pub';
      c.showingReview=showingReview;
      c.reviewDelivery=showingReview?deliveryLabel(item.submittedAt):'';
      if(item.st==='pub'||item.st==='done')c.reviewStamp=createElement(ReviewStamp,{store:this.publishReview,id:item.id,
        published:item.st==='done'&&!item.when?.startsWith('定时')});
      c.repeatPublish=this.dto?.publishRepeat&&!s.run&&item.st==='done'&&!item.qihao?.slotId
        ? invoke(()=>this.repeatPublishRow(item)) : undefined;
      if(item.st==='pub'&&!c.pmScanLeaving){
        c.reviewMembership=createElement(PublishMembershipTag,{store:this.publishReview,id:item.id});
        c.markReviewed=createElement(MarkReviewed,{marked:showingReview,disabled:!!item.publishLock,
          change:source=>this.markForReview([item.id],!showingReview,source)});
        c.reviewAction=createElement(ReviewAction,{store:this.publishReview,id:item.id,
          disabled:!!item.publishLock,add:this.moveToPublishReview,remove:this.removeFromPublishReview});
      }
      c.aliveFinishing=scan?.tab===s.tab&&scan.holding;
      c.pmScanTagClass=scanning?'pm-scan-new-tag':'';
      const tags={make:'正在做',jy:'剪映里',pub:'可以发',done:'已发'};
      if(scanning){
        c.pmOldTag=scan.old.draft?'草稿':scan.old.source||tags[scan.old.st];
        c.pmOldTagClass=scan.old.hot?'gold':'';
        c.tag=tags[scan.next.st];
        c.tagCls=scan.next.st==='pub'?'gold':'';
      }
      c.pmShowFilm=!c.queueLook&&(this.itemTab(item)==='make'||c.pmScanFrom==='make');
      c.pmFilmCard={makingStatus:c.pmShowFilm?'make':item.st};
      if(filterTab){
        c.tag=workspaceSources[workspaceSource(item)];
        c.tagCls='wf-source-tag';
        c.filterTraffic=!!item.traffic;
        if(this.workspaceFilter.query)c.titleMatch=createElement(WorkspaceTitleMatch,{
          text:c.displayName||c.product,query:this.workspaceFilter.query,
        });
        if(filterResult.active&&k<12)c.filterFade=true;
      }
      if(item.st==='make' && item.editingQueueState==='awaiting_import'){
        c.tag='待导入';
        c.note='剪辑已经做好，等导入剪映';
      }
      if(item.st==='make'&&s.exportProblems?.[item.id])c.note=s.exportProblems[item.id];
      if(item.st==='make' && item.editingQueueState==='returned'){
        c.note=item.editingQueueReason||'剪辑退回了，请按要求重交';
      }
      if(item.st==='make'&&item.editingQueueState==='awaiting_receipt'){
        c.note=createElement('span',null,'请在',
          createElement('strong',{className:'receipt-submitter'},item.submitterName),
          '原来交片的电脑上打开好麦收件'+(s.exportProblems?.[item.id]?'。'+s.exportProblems[item.id]:''));
        if(item.submitterId===this.user.id && item.taskId && item.fileKey && h?.bindVideos && h.editing?.duplicates && !h.isMock){
          c.receiptAction=createElement(EditingReceiptAction,{key:item.taskId,card:item,host:h,refresh:()=>this.load(),
            current:()=>!this.stopped && this.user.id===item.submitterId && this.state.items.some(i=>i.id===item.id && i.st==='make' &&
              i.editingQueueState==='awaiting_receipt' && i.taskId===item.taskId && i.fileKey===item.fileKey && i.queueRequestedAt===item.queueRequestedAt)});
        }
      }
      c.exported = invoke(() => this.exported(item.id));
      const openImport=c.toJy;c.toJy=()=>{if(c.pmScanLeaving)return;this.setState({importError:'',importCleaned:false,importProgress:{}});openImport();};
      c.open = () => {
        if(item.editingQueueState==='returned'){fixReturned(item.id);return;}
        return this.showWorkspacePreview(item);
      };
    });
    if (v.pv) {
      const item = s.items.find(i => i.id === s.pvId);
      if (item) v.pv.displayName = item.displayName || item.product;
    }
    const reviewItems = new Map(s.items.map(item=>[item.id,item]));
    v.publishReviewPanel=createElement(PublishReviewPanel,{store:this.publishReview,items:reviewItems,available:unreviewed.filter(item=>!item.publishLock).length,
      open:()=>this.openReviewSheet(),openAll:()=>this.openReviewSheet(true),submit:v.openSubmit,running:!!s.run,returned:v.returnedTop,
      tab:s.tab,readyCount:unreviewed.length,reviewedCount:reviewed.length,pickTab:this.pickReviewTab,dark});
    v.impNames=s.items.filter(i=>(s.impIds||[]).includes(i.id)).map(i=>i.displayName||videoName(i.namingInput||{product:i.product,filename:i.file,copy:i.script})||i.product).join('、');
    v.canSelectTab=v.isPubTab;
    const importableSelection=ready.filter(i=>i.sel&&i.delivery!=='video');
    v.importN=importableSelection.length;
    v.canImportSelection=v.importN>0;
    v.importSel=()=>this.openDraftImport(importableSelection.map(i=>i.id));
    let selectedForPublish=ready.filter(item=>item.sel);
    if (s.tab === "jy") {
      // A queue completion can arrive before the draft-ready event. Keep it in
      // the pending date group, while import actions still require a real draft.
      const draftRows=matching?this.motionCardRows(s.items):visible;
      const dates=groupDraftDates(draftRows.map(item=>
        item.st==='make'&&item.editingQueueState==='awaiting_import'?{...item,draft:true}:item),now,this.locallyCleanedDrafts);
      const cards=new Map(v.cards.map(card=>[card.id,card]));
      const shownDates=matching?filteredWorkspaceDates(dates,matching,s.items):dates;
      const current=(dates.find(date=>date.key===this.draftDay)??defaultDraftDate(dates))?.key;
      const active=matching?this.workspaceFilterDay('jy',shownDates,current):current;
      this.draftDay=active;
      v.cards=shownDates.flatMap(date=>date.ids.map(id=>cards.get(id)).filter(Boolean).map(card=>{
        card.draftDay=date.key;
        card.draftDayHidden=date.key!==active;
        card.draftDayExpired=card.isDraft&&card.draftExpired;
        return card;
      }));
      const pending=new Set(shownDates.find(date=>date.key===active)?.pendingIds);
      const drafts=s.items.filter(i=>pending.has(i.id)&&i.st==='jy'&&i.draft);
      const selectedDrafts=drafts.filter(i=>i.sel);
      const switching=!!this.requestedDraftDay;
      v.canSelectTab=drafts.length>0;
      v.selectAllDisabled=switching;
      v.showBatch=selectedDrafts.length>0&&!s.sheet&&!switching;
      v.selN=selectedDrafts.length;
      v.importN=selectedDrafts.length;
      v.canImportSelection=v.importN>0;
      v.selAcc=new Set(selectedDrafts.map(i=>i.account).filter(Boolean)).size;
      v.selAllText=drafts.length&&selectedDrafts.length===drafts.length?"取消全选":"全选";
      v.selectAll=()=>{if(!this.requestedDraftDay)this.patch(drafts.map(i=>i.id),{sel:selectedDrafts.length!==drafts.length});};
      v.importSel=()=>this.openDraftImport(selectedDrafts.map(i=>i.id));
      v.clearSel=()=>this.patch(drafts.map(i=>i.id),{sel:false});
      v.draftDates={
        dates:shownDates, active, requested:this.requestedDraftDay,
        arrivals:visible.filter(item=>{
          const scan=this.cardScans.get(item.id);
          return scan?.tab==='jy'&&scan.old.st==='make'&&item.draft;
        }).map(item=>({id:item.id,img:item.img||this.cardScans.get(item.id)?.old.img})),
        pick:(key,animate)=>this.pickDraftDay(key,animate),
        finish:()=>this.finishDraftDay(),
        importDay:()=>this.openDraftImport(drafts.map(i=>i.id)),
      };
    }
    if(s.tab==="make")v.tabHint="做好了先到‘剪映里’，导入并导出后到‘可以发’";
    if(s.tab==='pub'){
      const pubDates=publishReviewDates(workbenchItems,marks,now,s.run);
      const emptyDay=this.emptyReviewDay===this.pubDay&&!pubDates.some(date=>date.key===this.pubDay)?this.emptyReviewDay:undefined;
      const current=emptyDay??(pubDates.find(date=>date.key===this.pubDay)||pubDates.find(date=>date.pendingIds.length)||pubDates[0])?.key;
      const shownDates=matching?filteredWorkspaceDates(pubDates,matching,s.items).map(date=>date.done?date:
        {...date,status:{...date.status,text:date.pendingIds.length+' 条没审'},summary:date.pendingIds.length+' 条没审'}):pubDates;
      this.pubDay=matching?this.workspaceFilterDay('pub',shownDates,current):current;
      if(this.pubDay!==emptyDay)this.emptyReviewDay=undefined;
      const active=shownDates.find(date=>date.key===this.pubDay);
      const byId=new Map(v.cards.map(card=>[card.id,card]));
      v.cards=shownDates.flatMap(date=>date.ids.map(id=>byId.get(id)).filter(Boolean).map(card=>({...card,draftDay:date.key,draftDayHidden:date.key!==active?.key})));
      const pending=new Set(active?.pendingIds);
      const eligible=s.items.filter(item=>pending.has(item.id)&&!item.publishLock),selectedDay=eligible.filter(item=>item.sel);
      const actionItems=selectedDay.length?selectedDay:eligible,switching=!!this.requestedPubDay;
      {
        selectedForPublish=selectedDay;
        v.showBatch=selectedDay.length>0&&!s.sheet&&!switching;
        v.selN=selectedDay.length;
        v.selAcc=new Set(selectedDay.map(item=>item.account).filter(Boolean)).size;
        const importable=selectedDay.filter(item=>item.delivery!=='video');
        v.importN=importable.length;
        v.canImportSelection=!!importable.length;
        v.importSel=()=>this.openDraftImport(importable.map(item=>item.id));
      }
      v.batchDownload=createElement(DownloadControls,{model:this.downloadModel(selectedForPublish)});
      v.selectAll=()=>{if(!this.downloadState.running)this.patch(eligible.map(i=>i.id),{sel:selectedDay.length!==eligible.length});};
      const clearSel=v.clearSel;v.clearSel=()=>{if(!this.downloadState.running){this.clearDownloads();clearSel();}};
      v.selAllText=eligible.length&&selectedDay.length===eligible.length?'取消全选':'全选';
      v.canSelectTab=eligible.length>0;v.selectAllDisabled=switching||this.downloadState.running;
      const first=v.cards.find(card=>!card.draftDayHidden&&pending.has(card.id));
      const watch=()=>{const item=first&&reviewItems.get(first.id);if(item)void this.showWorkspacePreview(item);};
      v.draftDates={kind:'publish',dates:shownDates,active:active?.key,requested:this.requestedPubDay,arrivals:[],
        restored:this.restoredFolders,
        pick:(key,animate)=>this.pickPubDay(key,animate),finish:()=>this.finishPubDay(),importDay:()=>{},
        departures:[...this.cardScans.values()].filter(scan=>scan.tab==='pub'&&scan.next.st==='done').map(scan=>scan.old.id),
        controls:active&&(!active.done||matching)?createElement(PublishDayControls,{selected:selectedDay.length,total:eligible.length,filtered:!!matching,all:!!eligible.length&&selectedDay.length===eligible.length,
          toggle:v.selectAll,download:this.downloadModel(actionItems),disabled:switching||this.downloadState.running||!actionItems.length,
          reviewCount:first?createElement('button',{type:'button',className:'review-watch-first',onClick:watch},
            pending.size+' 条没审 · 从第一条开始看 ›'):null,
          reviewAction:createElement(ReviewBatchAction,{store:this.publishReview,ids:actionItems.map(item=>item.id),
            add:this.addBatchToPublishReview,disabled:switching||this.downloadState.running})},createElement('span',{'data-intro-day':true})):null};
      const completed=[...this.pendingFolderDates].filter(day=>pubDates.some(date=>date.key===day&&date.done)).sort();
      if(completed.length&&!s.sheet){v.draftDates.celebration={key:completed.at(-1),days:completed,token:this.completedDateEvent?.id||completed.join('|')};
        v.draftDates.celebrated=()=>{completed.forEach(day=>this.pendingFolderDates.delete(day));this.onChange();};}
      if((emptyDay&&this.pubDay===emptyDay)||(!unreviewed.length&&reviewed.length&&!active)){
        v.pubDateEmpty=createElement('div',{className:'review-ready-empty'},
          '这天的都审完了 · ',createElement('button',{type:'button',className:'link',onClick:()=>this.pickReviewTab('reviewed')},'去“已审”看 ›'));
        v.noCards=false;
      }else if(!matching&&active?.done&&!v.cards.some(card=>!card.draftDayHidden)){
        v.pubDateEmpty=createElement(PublishDateEmpty,{day:active.key,count:active.ids.length,onPublished:()=>this.setState({tab:'done'})});v.noCards=false;
      }
    }
    if(showingReview){
      const dates=reviewedDates(reviewed,now,id=>this.reviewMarks.groupAt(id),id=>this.publishReview.has(id));
      const shown=matching?filteredWorkspaceDates(dates,matching,s.items).map(date=>{
        const remaining=date.pendingIds.length;
        return {...date,status:{...date.status,text:remaining?remaining+' 条没加':'都加进发布单了'},
          summary:date.ids.length+' 条 · '+(remaining?'还有 '+remaining+' 条没加进发布单':'都加进发布单了')};
      }):dates;
      const current=(dates.find(day=>day.key===this.reviewedDay)||dates[0])?.key;
      this.reviewedDay=matching?this.workspaceFilterDay('reviewed',shown,current):current;
      const active=shown.find(day=>day.key===this.reviewedDay);
      const byId=new Map(v.cards.map(card=>[card.id,card]));
      v.cards=shown.flatMap(day=>day.ids.map(id=>byId.get(id)).filter(Boolean).map(card=>({...card,draftDay:day.key,draftDayHidden:day.key!==active?.key})));
      const dayItems=(active?.ids||[]).map(id=>reviewItems.get(id)).filter(Boolean);
      selectedForPublish=dayItems.filter(item=>item.sel);
      const candidate=selectedForPublish.length?selectedForPublish:dayItems;
      const addable=candidate.filter(item=>!item.publishLock&&this.canPublishQihaoRow(item));
      const all=!!dayItems.length&&dayItems.length===selectedForPublish.length;
      const switching=!!this.requestedReviewedDay;
      v.showBatch=!!selectedForPublish.length&&!s.sheet&&!switching;
      v.selN=selectedForPublish.length;
      v.selAcc=new Set(selectedForPublish.map(item=>item.account).filter(Boolean)).size;
      v.canImportSelection=false;
      v.canSelectTab=false;
      v.batchDownload=createElement(DownloadControls,{model:this.downloadModel(selectedForPublish)});
      v.draftDates={kind:'review',dates:shown,active:active?.key,requested:this.requestedReviewedDay,arrivals:[],
        locked:this.downloadState.running,
        pick:(key,animate)=>{
          if(this.downloadState.running)return;
          this.checkedFilterDates.add('reviewed');
          this.clearDownloads();
          this.requestedReviewedDay=animate?key:undefined;
          if(!animate)this.reviewedDay=key;
          this.setState({items:clearWorkspaceSelection(s.items)});
        },
        finish:()=>{
          if(!this.requestedReviewedDay)return;
          this.reviewedDay=this.requestedReviewedDay;
          this.requestedReviewedDay=undefined;
          this.onChange();
        },
        controls:createElement('div',{className:'review-date-controls'},
          createElement(DaySelect,{selected:selectedForPublish.length,all,
            toggle:()=>this.patch(dayItems.map(item=>item.id),{sel:!all}),disabled:switching||this.downloadState.running||!dayItems.length}),
          createElement('span',{className:'review-date-summary'},active?.summary),
          createElement('span',{className:'pub-date-actions'},
            createElement(DownloadControls,{model:this.downloadModel(candidate)}),
            createElement(ReviewBatchAction,{store:this.publishReview,ids:addable.map(item=>item.id),
              all:!selectedForPublish.length,complete:candidate.length>0&&candidate.every(item=>this.publishReview.has(item.id)),
              disabled:switching||this.downloadState.running,add:this.addBatchToPublishReview}))),
      };
    }
    if(matching&&!v.pubDateEmpty&&!v.cards.some(card=>!card.draftDayHidden)){
      const dateModel=v.draftDates;
      v.noCards=false;
      v.workspaceFilterEmpty=createElement(WorkspaceFilterEmpty,{
        date:s.tab==='pub'||s.tab==='jy'||showingReview,description:filterResult.description,
        days:(dateModel?.dates||[]).filter(day=>day.key!==dateModel.active&&day.ids.length).map(day=>({
          key:day.key,count:day.ids.length,pick:()=>document.querySelector<HTMLElement>(
            '.pm-Main .draft-folder[data-day="'+day.key+'"]:enabled')?.click(),
        })),
        tabs:workspaceFilterTabs.filter(([key])=>key!==s.tab&&filterResult.tabs[key].ids.size).map(([key,label])=>({
          label,count:filterResult.tabs[key].ids.size,pick:()=>this.setState({tab:key,hover:null}),
        })),
        clear:()=>this.changeWorkspaceFilter(emptyWorkspaceFilter),
      });
    }
    const reviewBatchIds=selectedForPublish.filter(item=>!item.publishLock).map(item=>item.id);
    if(s.tab==='pub')v.markReviewedBatch=createElement(MarkReviewedBatch,{ids:reviewBatchIds,mark:ids=>this.markForReview(ids,true),disabled:this.downloadState.running});
    v.reviewBatchAction=createElement(ReviewBatchAction,{store:this.publishReview,ids:reviewBatchIds,
      disabled:this.downloadState.running,add:this.addBatchToPublishReview});
    const pv = s.items.find((i) => i.id === s.pvId);
    if(s.sheet==='preview'&&!s.hotPvId&&pv?.st==='pub'){
      const ids=v.cards.filter(card=>!card.draftDayHidden&&reviewItems.get(card.id)?.st==='pub').map(card=>card.id);
      if(!ids.includes(pv.id))ids.unshift(pv.id);
      const jump=(id:string)=>{const item=this.state.items.find(row=>row.id===id&&row.st==='pub');if(item)void this.showWorkspacePreview(item);};
      const reviewDate=v.draftDates?.dates.find(day=>day.key===v.draftDates.active);
      const preview={ids,id:pv.id,heading:showingReview&&reviewDate?reviewDate.short+' 审的':reviewDate?.heading??'',jump};
      const advance=()=>{
        if(this.state.sheet!=='preview'||this.state.pvId!==pv.id)return;
        const at=ids.indexOf(pv.id);
        const next=[...ids.slice(at+1),...ids.slice(0,at).reverse()].find(id=>this.reviewMarks.has(id)===showingReview);
        if(next)jump(next);
        else{
          this.setState({sheet:null,pvId:null});
          if(!showingReview)this.say('这天的都审完了，审过的在“已审”里',false,true);
        }
      };
      v.pv.reviewHeader=createElement(ReviewPreviewHeader,{...preview,store:this.publishReview,reviewed:showingReview});
      v.pv.reviewArrows=createElement(ReviewPreviewArrows,preview);
      v.pv.rate=this.reviewPreviewRate;
      v.pv.setRate=(rate:number)=>{
        if(rate===this.reviewPreviewRate)return;
        this.reviewPreviewRate=rate;
        this.onChange();
      };
      v.pv.reviewStamp=createElement(ReviewStamp,{store:this.publishReview,id:pv.id});
      v.pv.reviewMembership=createElement(PublishMembershipTag,{store:this.publishReview,id:pv.id});
      v.pv.reviewMarkedDate=createElement(ReviewMarkedDate,{marks:this.reviewMarks,id:pv.id});
      const delivered=showingReview&&deliveryLabel(pv.submittedAt);
      v.pv.showingReview=showingReview;
      v.pv.reviewDelivery=delivered?' · '+delivered:'';
      v.pv.reviewHint=showingReview?'取消已审，这条回到“可以发”交的那天':'点“已审”或“加进发布单”，自动跳到下一条没审的';
      v.pv.markReviewed=createElement(MarkReviewed,{marked:showingReview,preview:true,disabled:!!pv.publishLock,
        change:source=>this.markForReview([pv.id],!showingReview,source,advance)});
      v.pv.reviewAction=createElement(ReviewAction,{store:this.publishReview,id:pv.id,preview:true,disabled:!!pv.publishLock,
        remove:this.removeFromPublishReview,add:(ids,source)=>this.moveToPublishReview(ids,source,showingReview?undefined:advance)});
    }
    v.pv.canImport = !!pv && pv.delivery !== 'video';
    v.pv.download = invoke(async () => {
      if (!this.host() || !pv) return;
      const ack = await h.downloadVideo({
        videoId: pv.sourceVideoId||pv.id,
        fileKey: pv.fileKey,
        folderRef: pv.folderRef,
        url: pv.video,
        suggestedName: (pv.displayName||pv.product) + ".mp4",
      });
      this.say((h.isMock ? "演示下载位置：" : "已下载到 ") + ack.path);
    });
    const selected = this.selectedPublishRows();
    let history;const productHistory=()=>history??=this.productHistory();
    const itemsById=new Map(s.items.map(item=>[item.id,item]));
    const publishAccountGroups=this.accountGroupsFor();
    v.rows.forEach((r, k) => {
      const item = itemsById.get(r.id);
      if(!item)return;
      r.coverLoaded=(e)=>this.coverLoaded(item,e.currentTarget.getAttribute('src')||'');
      r.coverError=()=>this.coverFailed(item);
      r.displayName=trafficTitles.get(item.id)||item.displayName||videoName(item.namingInput||{product:item.product,filename:item.file,copy:item.script})||item.product;
      r.accountId=item.accountId||'';r.accountGroups=publishAccountGroups;
      const account=(this.publishAccountList||[]).find(a=>a.id===item.accountId);
      const pasteNotes = s.publishPasteNotes?.[item.id] || [];
      const pastedAccount = pasteNotes.find(note => note.accountId && note.accountId === item.accountId);
      r.account=pastedAccount?.text || (account?account.name+' · '+account.ownerName:item.account);
      r.ava=this.ava(account?.name||item.account)||'/assets/avatar.jpg';
      r.traffic = !!item.traffic;
      r.commerce = !r.traffic;
      if (r.traffic) r.productShow = '流量视频';
      r.trafficClass = r.traffic ? '' : 'off';
      r.toggleTraffic = () => this.setTraffic([item], !item.traffic);
      r.desc = this.publishDescription(item);
      r.descLabel = item.traffic ? '视频描述' : item.publishDescription !== undefined
        ? '视频描述（从表格填入，可以改）' : '视频描述（从文案带出来，可以改）';
      r.pasteNotes = pasteNotes.filter(note => note.field !== 'date' && note.field !== 'folderMatch' && !note.accountId);
      if (!item.sel && !item.publishLock && this.pasteCheckboxes.get(item.id)?.omitted)
        r.pasteNotes.push({field:'notInSheet', text:'表里没有'});
      r.pasteFolderNote = pasteNotes.find(note => note.field === 'folderMatch')?.text || '';
      r.pasteDateNote = pasteNotes.find(note => note.field === 'date')?.text || '';
      r.setDesc = event => {
        this.descriptionEdits.set(item.id, (this.descriptionEdits.get(item.id) || 0) + 1);
        this.setState({desc:{...this.state.desc,[item.id]:event.target.value.slice(0,2000)}});
        this.clearPublishPasteNote(item.id, 'description');
      };
      r.orig = this.publishColumnValue(item,'original');
      r.origCls = r.orig ? '' : 'off';
      r.lastOriginal = this.publishAccountList?.find(account=>account.id===item.accountId)?.isOriginal ? '开' : '关';
      r.toggleOrig = () => void this.togglePublishRowColumn(item.id,'original');
      const commentSelection=this.selectionFor(item);
      r.commentSelection=commentSelection.enabled;r.commentSelectionCls=commentSelection.enabled?'':'off';
      r.lastCommentSelection=commentSelection.last?'开':'关';
      r.toggleCommentSelection=()=>void this.togglePublishRowColumn(item.id,'comment');
      const selection = this.productLinkFor(item);
      const newLink = s.newLink[item.id];
      r.cartName=selection.kind==='none'?'不挂车':selection.kind==='link'?(selection.link.productName||selection.link.name):'要选挂车';
      r.cartCls = selection.kind === 'link' ? '' : 'none';
      r.cartNote = selection.kind === 'link' ? (selection.link.pasted ? '新链接' : '常用挂车') : '';
      r.needCart = item.sel && selection.kind === 'missing';
      r.hasCart = item.traffic || (item.sel && !r.needCart);
      r.cartSummary = item.traffic ? '流量视频，不挂车' : selection.kind === 'none' ? '不挂车' : '挂车：' + r.cartName;
      r.needAcc=item.sel&&!item.accountId;r.hasAccount=!!item.accountId;r.needDesc=item.sel&&!r.desc.trim();
      const guesses=this.productCandidatesFor(item,productHistory);
      r.hasGuess=guesses.length>0;r.needProd=!item.traffic&&!item.product&&!r.hasGuess;
      r.guesses=guesses.map(name=>({name,pick:()=>this.chooseProduct(item.id,name)}));
      r.pickOther=()=>{
        if(item.publishLock)return;
        this.setState({more:item.id,cartOpen:null,productOpen:item.id,productHighlight:-1});
        requestAnimationFrame(()=>document.querySelector('.publish-item[data-video-id="'+item.id+'"] input[aria-label="选产品"]')?.focus());
      };
      r.locked = !!item.publishLock;
      r.interrupted = interruptedPublishRow(item);
      r.commentDisabled=r.locked||!this.supportsCommentSelection();
      const pendingRecord=this.dto?.pendingRecords?.find((record:any)=>(record.repeatId||record.videoId)===item.id);
      r.lockHint=r.locked?(publicationLoginReason(pendingRecord||item,this.captureReadState,this.captureReadObservedAt)||this.captureHint(pendingRecord)||pendingRecord?.autoCheckReason||(pendingRecord&&this.captureLoginCheckDone(pendingRecord)?'暂未核清，去视频号看一眼':'')||(/pending|uncertain/.test(item.publishLock)?'等好麦核对发布结果':'已排上 · 改不了')):'';
      // 11-10 (沈一鸣、程野): a row cut off mid-publish can be unlocked here once the server allows a person to say
      // it is not on 视频号 (checked, or more than an hour since it was sent). Not while a run is on screen.
      const absent=r.locked&&item.publishLock==='uncertain'?(this.dto?.pendingRecords||[]).filter((record:any)=>(record.repeatId||record.videoId)===item.id&&record.canConfirmAbsent===true&&['uncertain','failed'].includes(record.result)):[];
      r.unlockAbsent=absent.length&&!this.state.run?(event?:{stopPropagation?:()=>void})=>{event?.stopPropagation?.();this.openSheetAbsent(item,absent);}:undefined;
      r.rowHint=s.publishRowHints?.[item.id]||'';
      // 11-29：文案正文讲的是别家（拿别家原稿只改了抬头），挂车前提醒一句。只提醒，不拦发。
      const brand=!item.traffic&&item.product?copyBrandMismatch(item.product,item.script||''):undefined;
      r.brandHint=brand?copyBrandWarning(item.product,brand):'';
      r.unsupportedComment=r.commentSelection&&(s.commentSelectionUnsupported||[]).includes(item.accountId);
      r.toggleTraffic=()=>void this.togglePublishRowColumn(item.id,'traffic');
      if (r.locked) r.offClass += ' publish-locked';
      if(r.locked&&item.publishLockReason)r.lockHint=item.publishLockReason+' · '+r.lockHint;
      r.localError = (!r.locked&&item.publishLockReason) || this.rowSaveErrors.get(item.id) || (item.dedupProductReview?'请先确认这条去重片实际卖的产品，再核对挂车':'') || s.localMissing?.[item.id] || this.publishReview.snapshot.failures.get(item.id) || '';
      r.origLabel = item.traffic ? '声明原创' : '原创（这个号上次也是' +
        ((this.originals[item.accountId] ?? true) ? '原创' : '不原创') + '）';
      r.setRowMode=e=>this.editPublishTime(item.id,e.target.value,r.date,r.time);
      r.dateMin=scheduleRange.firstDate;
      r.timeMin=r.date===scheduleRange.firstDate?scheduleRange.firstTime:undefined;
      r.setDate=e=>this.editPublishTime(item.id,'sched',e.target.value,r.time);
      r.setTime=e=>this.editPublishTime(item.id,'sched',r.date,e.target.value);
      if(item.qihao?.slotId){
        const prepared=this.qihaoSchedules.has(item.id);
        r.editableSchedule=false;
        r.fixedSchedule=prepared
          ? '按起号排期 · '+(r.isScheduled?r.date+' '+r.time:'马上发') : '正在读取起号排期';
        if(!prepared)r.whenText=r.fixedSchedule;
      }
      r.toggleSelected=()=>{
        const current = this.state.items.find(row => row.id === item.id);
        if (r.locked || !current || current.publishLock) return;
        this.setPublishRowsChecked(new Set([item.id]), !current.sel);
      };
      r.remove=()=>this.removePublishRow(item.id);
      r.repeatPublish=this.dto?.publishRepeat&&!item.qihao?.slotId&&!this.publishPasteSaving
        ? invoke(()=>this.repeatPublishRow(item)) : undefined;
      r.carts = this.cartChoicesFor(item.product).map(cart => ({
        name: cart.productName || cart.name, note: cart.note, cls: selection.link?.url === cart.url ? 'on' : '',
        pick: () => this.chooseRowCart(item.id, cart),
      })).concat([{name: '不挂车', note: '这条只发视频', cls: selection.kind === 'none' ? 'on' : '',
        pick: () => this.chooseRowCart(item.id, null)}]);
      r.hasNew = !!newLink;
      r.newCls = selection.link?.url === newLink?.url ? 'on' : '';
      r.pickNew = () => { if (newLink) this.chooseRowCart(item.id, {...newLink, pasted: true}); };
      r.cartDisabled = !this.canChooseCart(item);
      r.cartOpen = r.cartOpen && !r.locked && !r.cartDisabled;
      r.sameN = item.product ? selected.filter(row => row.id !== item.id && this.canChooseCart(row) && this.sameProduct(item.product, row.product)).length : 0;
      r.hasSame = r.sameN > 0;
      r.id = item.id;
      r.productDraft = s.prodDraft?.[item.id] ?? item.product ?? '';
      const commitProduct = (value:string) => {
        const product = value.trim();
        this.setState({prodDraft: {...this.state.prodDraft, [item.id]: undefined}, productOpen: null});
        if (product && product !== item.product) this.chooseProduct(item.id, product);
      };
      const search = String(s.prodDraft?.[item.id] || '').trim().toLowerCase();
      const options = d.catalog.names.filter(name => name.toLowerCase().includes(search)).slice(0, 30);
      r.productListId = 'publish-products-' + item.id;
      r.productOpen = !r.locked && s.productOpen === item.id && options.length > 0;
      r.productOptions = options.map((name, index) => ({
        id: r.productListId + '-' + index, name, active: index === s.productHighlight,
        pick: () => commitProduct(name),
      }));
      r.activeProduct = r.productOpen ? r.productOptions[s.productHighlight]?.id : undefined;
      r.focusProduct = () => { if (s.productOpen !== item.id) this.setState({productOpen: item.id, productHighlight: -1}); };
      r.keepProductFocus = event => event.preventDefault();
      r.typeProd = event => this.setState({prodDraft: {...this.state.prodDraft, [item.id]: event.target.value},
        productOpen: item.id, productHighlight: -1});
      r.commitProd = () => commitProduct(String(this.state.prodDraft?.[item.id] ?? item.product ?? ''));
      r.prodKey = event => {
        if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          if (r.productOpen && options[s.productHighlight]) commitProduct(options[s.productHighlight]);
          else r.commitProd();
        } else if (event.key === 'Escape' && s.productOpen === item.id) {
          event.stopPropagation();
          this.setState({productOpen: null});
        } else if (options.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          const next = s.productHighlight + (event.key === 'ArrowDown' ? 1 : -1);
          this.setState({productOpen: item.id, productHighlight: Math.max(0, Math.min(options.length - 1, next))});
        }
      };
      r.setAcc = e => {
        const id = e.target.value;
        if (id && !(this.publishAccountList || d.accounts).some(a => a.id === id)) return;
        void this.rowMetadata(item.id, {accountId: id || null});
        this.clearPublishPasteNote(item.id, 'account');
      };
      for (const field of ['setDate', 'setTime', 'setRowMode']) {
        const set = r[field];
        r[field] = event => { set(event); this.clearPublishPasteNote(item.id, 'date'); };
      }
      r.useNew = () => void this.saveNewCart('nl');
      r.shortTitle = s.shortTitles[item.id] || "";
      r.aiLabel = s.aiLabels[item.id] || "无需标注";
      r.aiOn=r.aiLabel!=='无需标注';
      r.aiShort=({'含AI生成内容':'含AI','内容为虚构剧情仅供娱乐':'虚构剧情','个人观点仅供参考':'个人观点','内容包含营销广告':'营销广告','内容为自行拍摄':'自行拍摄','内容为转载':'转载'})[r.aiLabel]||'';
      r.toggleAiLabel=()=>void this.togglePublishRowColumn(item.id,'ai');
      r.setShortTitle = (e) =>
        this.setState({
          shortTitles: { ...this.state.shortTitles, [item.id]: e.target.value.slice(0,100) },
        });
      r.setAiLabel = (e) => {
        this.setState({
          aiLabels: { ...this.state.aiLabels, [item.id]: e.target.value },
        });
        this.clearPublishPasteNote(item.id, 'aiLabel');
      };
    });
    v.spreadAcc = () => this.openPublishPanel('account');
    v.fd.pick = () => this.readPublishFolder();
    v.fd.repick = v.fd.pick;
    v.fd.add = () => {
      if (this.busy || this.addingPublishFolder || this.state.fold?.stage !== 'list') return;
      this.addingPublishFolder = this.act(() => this.addFolder(), true);
      void this.addingPublishFolder.finally(() => { this.addingPublishFolder = undefined; });
    };
    v.openPublishNav = () => this.openReviewSheet(false);
    v.goMain = v.openPublishNav;
    v.publishAll = v.openPublishNav;
    const oldFold = v.openFold;
    v.openFold = () => { if (this.host()) void this.readPublishFolder(undefined, oldFold); };
    v.hots.forEach((item, k) => {
      const hot = this.hotItems[k];
      item.preview = invoke(async () => {
        this.setState({ sheet: "preview", hotPvId: hot.id });
        const result=await this.requestPreview(hot,true);
        if (result.pending) {
          this.say("已请好麦传预览，稍后自动显示");
        }
      });
      item.previewKey = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          item.preview();
        }
      };
      item.imitate = invoke(() => this.openChat(hot.id, "imitate"));
      item.rewrite = invoke(() => this.openChat(hot.id, "rewrite"));
    });
    const hotPv = this.hotItems?.find((h) => h.id === s.hotPvId);
    if (hotPv && s.sheet === "preview") {
      Object.assign(v.pv, {
        displayName: hotPv.product,
        product: hotPv.product,
        account: hotPv.account,
        ava: this.ava(hotPv.account),
        source: "本组爆款",
        dur: hotPv.dur,
        img: hotPv.img,
        video: hotPv.video,
        script: hotPv.text,
        isPub: false,
        notPub: true,
      });
      v.canDownload = false;
      v.canReport = false;
      v.copyScript = invoke(async () => {
        await copyText(hotPv.text);
        this.say("文案复制好了");
      });
      v.closeSheet = () => this.setState({ sheet: "hot", hotPvId: null });
      v.closeAll = v.closeSheet;
    }
    const previewItem=hotPv||s.items.find(i=>i.id===s.pvId);
    const jianyingPreview=!hotPv&&previewItem?.st==='jy';
    v.pv.id=previewItem?.id;
    if(this.openedPreview&&this.openedPreview.id===previewItem?.id)v.pv.video=this.openedPreview.video||(!this.openedPreview.url?previewItem.video:'');
    if(jianyingPreview)v.pv.video='';
    v.pv.previewMessage=jianyingPreview&&!previewItem.draft?'剪映草稿，导出以后才能看':
      !hotPv&&this.openedPreview?.id===previewItem?.id?(this.openedPreview?.message||(this.openedPreview?.pending?pendingPreviewMessage:'')):'';
    v.pv.renew=previewItem&&!jianyingPreview?async()=>{
      if(this.openedPreview?.local&&h?.localVideo){const opened=this.openedPreview,result=await h.localVideo({videoId:previewItem.sourceVideoId||previewItem.id});if(!result.playable)throw Error(result.reason);if(this.openedPreview!==opened||this.stopped)return '';opened.url=result.url;opened.video=result.url;this.onChange();return result.url;}
      const result=await this.requestPreview(previewItem,!!hotPv);if(!result.url)throw Error('预览暂时打不开');return this.openedPreview?.video||result.url;}:undefined;
    v.pv.hasVideo = !!v.pv.video;
    v.pv.noVideo = !v.pv.video;
    v.pv.hasAva = !!v.pv.ava;
    const cid = s.chatId,
      c = s.chats[cid];
    if (c) {
      v.ch.ref = c.source;
      v.ch.refN = [...c.source.replace(/\s/g, "")].length;
      v.ch.img = c.sourceImage;
      v.ch.sub = this.hotItems.some((i) => i.id === cid)
        ? v.ch.sub
        : "别处看到的爆款 · 已保存，可接着改";
      v.ch.addShots = h?.isMock
        ? invoke(() => this.mockShots())
        : () => this.pickImages?.();
      v.ch.goImitate = invoke(() => this.generate("imitate"));
      v.ch.goRewrite = invoke(() => this.generate("rewrite"));
      v.ch.shots = (c.shotRows || []).map((shot) => ({
        id: shot.id,
        name: shot.name,
        remove: invoke(async () => {
          await api("/workspace/product-shots/" + shot.id, {
            method: "DELETE",
          });
          const next = await api("/workspace/chats/open", {
            method: "POST",
            body: this.hotItems.some((i) => i.id === cid)
              ? { videoId: cid, product: c.product }
              : {
                  sourceKey: cid,
                  text: c.source,
                  sourceProduct: c.sourceProduct,
                  product: c.product,
                },
          });
          this.saveChat(next);
        }),
      }));
      v.ch.talents.forEach(
        (t) =>
          (t.pick = invoke(async () => {
            await this.chatAction({ action: "talent", talent: t.label });
          })),
      );
      v.ch.cards.forEach((card, k) => {
        card.copy = invoke(async () => {
          await copyText(c.cards[k].versions[c.cards[k].v]);
          this.say("第 " + (k + 1) + " 篇复制好了");
        });
        card.undo = invoke(async () => {
          await this.chatAction({ action: "undo", card: k });
        });
        const check = c.cards[k].checks;
        card.checkTitle = check
          ? "原文 " +
            check.referenceChars +
            " 字；长度 " +
            (check.lengthOk ? "90%—120% 内" : "超出 90%—120%") +
            "；产品名" +
            (check.productOk ? "已包含" : "未包含") +
            "；禁词：" +
            (check.bannedWords.join("、") || "无")
          : "";
      });
    }
    const spark = (values) => {
      const max = Math.max(...values),
        min = Math.min(...values);
      return (
        "M" +
        values
          .map(
            (n, k) =>
              ((k * 140) / 6).toFixed(1) +
              " " +
              (23 - ((n - min) / (max - min || 1)) * 20).toFixed(1),
          )
          .join(" L")
      );
    };
    const keys = ["plays", "likes", "shares", "pub"],
      labels = ["近 7 天播放", "点赞", "转发", "今天已发"];
    v.stats = keys.map((key, k) => ({
      label: labels[k],
      value: Number(
        k === 3 ? d.todayPublished : d.stats[key] || 0,
      ).toLocaleString("en-US"),
      delta: "发布时顺手读回",
      spark: spark(d.stats.series.map((i) => i[key])),
    }));
    v.statsPlays = Number(d.stats.plays || 0).toLocaleString("en-US");
    v.statsLikes = Number(d.stats.likes || 0).toLocaleString("en-US");
    v.statsShares = Number(d.stats.shares || 0).toLocaleString("en-US");
    const missingRequirements=[];
    const jump=(id,kind)=>()=>{this.setState({more:id,cartOpen:null});requestAnimationFrame(()=>{const row=document.querySelector('.publish-item[data-video-id="'+id+'"]');row?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});requestAnimationFrame(()=>row?.querySelector(kind==='account'?'select[aria-label="发布号"]':kind==='product'?'select[aria-label="选产品"]':kind==='description'?'textarea':'.cartbtn')?.focus());});};
    for(const [kind,label,action,missing] of [
      ['account','没选号','',i=>!i.accountId],
      ['description','没写视频描述','去写',i=>!this.publishDescription(i).trim()],
      ['cart','没选挂车','去选',i=>this.productLinkFor(i).kind === 'missing']
    ] as const){
      const items=v.rows.map(r=>s.items.find(i=>i.id===r.id)).filter(i=>i?.sel&&!i.publishLock).filter(missing);
      if(items.length)missingRequirements.push({kind,count:items.length,label:items.length+' 条'+label,action,isAccount:kind==='account',hasAction:!!action,jump:jump(items[0].id,kind)});
    }
    const missingCount=missingRequirements.reduce((sum,m)=>sum+m.count,0);
    Object.assign(v,{missingRequirements,hasBlock:!!missingRequirements.length,blockText:missingRequirements.length?'还差 '+missingRequirements.length+' 样':'',hasMissingAccounts:selected.some(i=>!i.accountId),publishDisabled:this.busy||!selected.length||!!missingRequirements.length,publishButton:missingRequirements.length?'开始发布':'开始发布（'+selected.length+' 条）',publishHeading:selected.length?'发布 '+selected.length+' 条':'发布',pubEmpty:!v.rows.length&&!s.folderReading,hasPublishRows:!!v.rows.length,runCls:missingRequirements.length||!selected.length?'off':'',renameDay:this.renameSuffix().replace(/[（）]/g,''),batchAiLabel:s.batchAiLabel||'无需标注',startTimeMin:s.startDate===scheduleRange.firstDate?scheduleRange.firstTime:undefined,startDateMin:scheduleRange.firstDate,startDays:Array.from({length:3},(_,n)=>{const value=this.addDays(this.today(),n);return {value,label:(n===0?'今天 ':n===1?'明天 ':n===2?'后天 ':'')+Number(value.slice(5,7))+'/'+Number(value.slice(8,10))};}).filter(day=>day.value>=scheduleRange.firstDate),setStartDate:e=>{if(e.target.value>=scheduleRange.firstDate)this.reschedule({startDate:e.target.value});},setStartTime:e=>this.reschedule({startTime:e.target.value}),closeFold:()=>this.setState({fold:null})});
    v.blockText=missingCount?'还差 '+missingCount+' 样':'';
    v.setSched=()=>this.setPublishMode('sched');v.setNow=()=>this.setPublishMode('now');
    const columnRows=this.publishRows(),columnEditable=columnRows.filter(row=>!row.publishLock);
    const omittedCount=columnEditable.filter(row => !row.sel && this.pasteCheckboxes.get(row.id)?.omitted).length;
    v.publishEditableCount=columnEditable.length;
    v.publishLockedCount=columnRows.length-columnEditable.length;
    v.clearChecksDisabled = !selected.length || this.busy || this.publishPasteSaving || !!s.run;
    v.clearPublishChecks = () => {
      if (this.busy || this.publishPasteSaving) return;
      this.setPublishRowsChecked(new Set(this.publishRows().map(row => row.id)), false);
    };
    v.publishColumns=[['original','原创'],['comment','精选评论'],['traffic','流量视频'],['ai','视频标注']].map(([key,label])=>{
      const n=columnEditable.filter(row=>this.publishColumnValue(row,key)).length,total=columnEditable.length;
      return {key,label,hint:key==='ai'?'开 = 含AI':'',count:n+'/'+total,
        checked:n===0?'false':n===total?'true':'mixed',cls:n===0?'':n===total?'on':'mixed',
        disabled:!total||this.publishColumnBusy||this.publishPasteSaving||(key==='comment'&&!this.supportsCommentSelection()),
        skip:s.publishColumnSkip?.key===key&&s.publishColumnSkip.count?'跳过 '+s.publishColumnSkip.count+' 条':'',
        toggle:()=>void this.togglePublishColumn(key)};
    });
    if(s.sheet==='publish'&&!s.run&&!qihaoPreparationBridge(this.quietHost())){
      const skipped=s.items.filter(item=>item.st==='pub'&&!item.publishLock&&item.qihao?.slotId).length;
      v.qihaoPublishNotice=(skipped?skipped+' 条起号片暂未加进发布单。':'起号片先留在起号页。')+'升级好麦后会自动备片，再加进发布单。';
    }
    const queue=s.commentSelectionQueue;
    v.hasCommentSelectionQueue=!!queue;
    v.commentSelectionQueueText=queue?'上一单的精选还在开 '+queue.done+'/'+queue.total+'，开完自动接着发':'';
    if(queue&&!missingRequirements.length)v.publishButton='排上，开完就发（'+selected.length+' 条）';
    v.publishDisabled ||= this.cartSaving || this.publishPasteSaving || !!s.run;
    const commerceCount = selected.filter(item => this.canChooseCart(item)).length;
    const allTraffic = !!selected.length && selected.every(item => item.traffic);
    if (selected.some(item => item.traffic)) {
      const unassigned = selected.filter(item => !item.accountId).length;
      v.pubSub = '发到 ' + new Set(selected.map(item => item.accountId).filter(Boolean)).size + ' 个号' +
        (unassigned ? ' · ' + unassigned + ' 条还没选号' : '');
    }
    const accountGroups = s.publishPanel === 'account' ? this.accountBatches() : [];
    const accountCount = accountGroups.reduce((sum, group) => sum + group.assignments.length, 0);
    const skippedCount = accountGroups.reduce((sum, group) => sum + (group.ids.length ? 0 : group.count), 0);
    const assignedCount = selected.filter(row => row.accountId).length;
    const readySelected = s.items.filter(item => item.st === 'pub' && item.sel);
    const discardable = readySelected.filter(item => !item.discardBlock);
    const recentCutoff = this.now() - 30 * 60_000;
    const justAdded = s.discardMenu ? discardable.filter(item => item.folderAddedAt >= recentCutoff).length : 0;
    Object.assign(v, {
      showPublishTools: v.rows.length > 0,
      showBulkPublishTools: selected.length >= 2,
      publishToolsText: '一起改',
      showPastePanel: s.publishPanel === 'paste',
      canPickPublished:!!this.dto?.publishRepeat,
      // 12-01：发布单头部“全部拿出来”。只算还没开始的原片行；发布单在跑时按钮不可点。
      canTakeOutAll:this.takeOutAllIds().length>0,
      takeOutAllCount:this.takeOutAllIds().length,
      takeOutAllDisabled:!!s.run,
      askTakeOutAll:()=>{const ids=this.takeOutAllIds();if(ids.length&&!this.state.run)this.setState({publishTakeOut:{ids}});},
      openPublishRepeatPicker:()=>this.setState({publishPanel:s.publishPanel==='repeat-source'?null:'repeat-source'}),
      publishRepeatPicker:s.publishPanel==='repeat-source'?createElement(PublishRepeatPicker,{
        close:()=>{if(this.state.publishPanel==='repeat-source')this.setState({publishPanel:null});},
        add:id=>this.repeatPublishRow({id,history:true}),
      }):null,
      openPastePanel: () => {
        this.openPublishPanel('paste');
        this.setState({publishPasteText:'',publishPastePreview:null,publishPasteError:''});
        requestAnimationFrame(() => document.querySelector('#publish-paste-text')?.focus());
      },
      handlePublishPaste:event=>{
        const target=event.target;
        if(this.state.run||target.closest('input,textarea,[contenteditable="true"],[contenteditable=""]'))return;
        const text=event.clipboardData?.getData('text/plain');if(!text?.includes('\t'))return;
        event.preventDefault();event.stopPropagation();this.openPublishPanel('paste');this.preparePublishPaste(text);
      },
      publishPasteText: s.publishPasteText || '',
      setPublishPasteText: event => this.preparePublishPaste(event.target.value),
      publishPastePreview:s.publishPastePreview,
      hasPublishPastePreview:!!s.publishPastePreview,
      publishPastePreviewLines:s.publishPastePreview?.lines.map((line: ReturnType<typeof publishPastePreview>['lines'][number]) => {
        // 渲染按表格行号保留这行，点选前没有目标视频编号，点选后会换成去重片编号。
        const viewLine = {...line, id: line.line};
        if (!line.sourceChoice) return viewLine;
        const {key, candidates, matchCopy} = line.sourceChoice;
        return {...viewLine, sourceSelected: line.sourceChoice.selected, sourceChoice: {...line.sourceChoice, candidates: candidates.map(candidate => ({
          ...candidate, pick: () => this.choosePublishPasteSource(key, candidate.id, matchCopy),
        }))}};
      }) || [],
      confirmPublishPaste:()=>void this.applyPublishPaste(this.state.publishPastePreview?.signature),
      cancelPublishPaste:()=>this.setState({publishPastePreview:null,publishPasteText:'',publishPanel:null,publishPasteError:''}),
      publishPasteSummary:s.publishPasteSummary && omittedCount
        ? s.publishPasteSummary + ' · 表里没有的 ' + omittedCount + ' 条先不勾了，要发就勾上'
        : s.publishPasteSummary || '',
      canUndoPublishPaste:!!s.publishPasteUndoAvailable,
      undoPublishPaste:()=>void this.undoPublishPaste(),
      togglePasteDetails:()=>this.setState({publishPasteDetails:!this.state.publishPasteDetails}),
      showPasteDetails:!!s.publishPasteDetails,
      hidePasteDetails:!s.publishPasteDetails,
      hasPublishPasteOrder: !!s.publishPasteOrder,
      showPasteFoot: !s.publishPastePreview,
      publishPasteOrder: s.publishPasteOrder?.lines || [],
      publishPasteOrderCount: s.publishPasteOrder?.count || 0,
      confirmPublishPasteOrder: () => void this.applyPublishPaste(this.state.publishPasteOrder?.signature),
      cancelPublishPasteOrder: () => this.setState({publishPasteOrder: null}),
      publishPasteError: s.publishPasteError,
      publishPasteResult: s.publishPasteResult || [],
      hasPublishPasteResult: !!s.publishPasteResult?.length,
      dismissPublishPasteResult: () => this.setState({publishPasteResult: []}),
      publishPasteSaving: this.publishPasteSaving,
      publishPasteProgress: this.publishPasteProgress,
      pasteDisabled: this.publishPasteSaving || this.cartSaving || this.busy || !s.publishPasteText?.trim() ||
        s.publishPastePreview?.matched === 0 && s.publishPastePreview.pendingSourceLines > 0,
      applyPublishPaste: () => void this.applyPublishPaste(),
      groupCartButton: '给 ' + commerceCount + ' 条挂车',
      canGroupCart: commerceCount > 0,
      allTraffic,
      batchTrafficText: '这 ' + selected.length + ' 条是流量视频',
      toggleBatchTraffic: () => this.setTraffic(selected, !allTraffic),
      groupAccountButton: '给 ' + selected.length + ' 条分号',
      openGroupCart: () => this.openPublishPanel('cart'),
      openGroupAccounts: () => this.openPublishPanel('account'),
      closePublishPanel: () => this.setState({publishPanel: null, groupCartForm: null, publishPasteOrder: null}),
      showCartPanel: s.publishPanel === 'cart' && commerceCount > 0,
      showAccountPanel: s.publishPanel === 'account',
      cartAll: s.cartAll,
      cartAllClass: s.cartAll ? '' : 'off',
      toggleCartAll: () => this.setState({cartAll: !this.state.cartAll}),
      cartSaving: this.cartSaving,
      groupCarts: s.publishPanel === 'cart' ? this.cartGroups().map(group => {
        const {product, rows} = group;
        const choices = product ? this.cartChoicesFor(product).map(cart => ({
          name: cart.productName || cart.name, note: cart.note, pick: () => this.chooseGroupCart(product, cart),
        })) : [];
        return {
          title: (product || '没填产品') + ' · ' + rows.length + ' 条',
          status: this.cartGroupStatus(rows),
          hasProduct: !!product, noProduct: !product, choices,
          noCart: () => this.chooseGroupCart(product, null),
          formOpen: s.groupCartForm?.product === product,
          openForm: () => this.setState({groupCartForm: {product, url: '', name: product}}),
        };
      }) : [],
      groupCartForm: s.groupCartForm || {},
      setGroupCartUrl: e => this.setState({groupCartForm: {...this.state.groupCartForm, url: e.target.value}}),
      setGroupCartName: e => this.setState({groupCartForm: {...this.state.groupCartForm, name: e.target.value}}),
      cancelGroupCart: () => this.setState({groupCartForm: null}),
      saveGroupCart: () => void this.saveNewCart('groupCartForm'),
      accountSummary: ['共 ' + selected.length + ' 条', ...accountGroups.map(group =>
        (group.talent || '认不出达人') + ' ' + group.rows.length + ' 条')].join(' · '),
      accountBatches: accountGroups.map(group => {
        const {talent, rows, ids, count} = group;
        const low = Math.floor(count / ids.length), high = Math.ceil(count / ids.length);
        return {
          title: (talent || '认不出达人') + ' · ' + rows.length + ' 条',
          preview: !count ? '已选的号都保留' : !ids.length ? '先勾要用的号' :
            '按发布时间顺序轮流分：' + count + ' 条分到 ' + ids.length + ' 个号，每个号 ' +
              (low === high ? low : low + '–' + high) + ' 条',
          accountGroups: this.accountGroupsFor().map(section => ({
            ...section, accounts: section.accounts.map(account => ({
              ...account, checked: ids.includes(account.id),
              toggle: e => {
                const next = e.target.checked ? [...ids, account.id] : ids.filter(id => id !== account.id);
                this.setState({accountChecks: {...this.state.accountChecks, [talent]: next}});
              },
            })),
          })),
        };
      }),
      hasAssigned: assignedCount > 0,
      keepAssigned: s.keepAssigned,
      keepAssignedText: '已经选了号的 ' + assignedCount + ' 条不动',
      toggleKeepAssigned: e => this.setState({keepAssigned: e.target.checked}),
      assignDisabled: !accountCount,
      assignText: '分好（' + accountCount + ' 条）',
      assignSkipText: skippedCount ? skippedCount + ' 条没勾号先不动' : '',
      applyAccounts: () => this.applyAccountBatches(),
      accountUndoMessage: s.accountUndo?.text,
      canUndoAccounts: !!s.accountUndo?.records.length,
      undoAccounts: () => this.undoAccountBatches(),
      productUndoMessage: s.productUndo?.records.length ? s.productUndo.text : '',
      undoProducts: () => this.undoProductFill(),
      canDiscardSelection: s.tab === 'pub',
      discardMenu: s.tab === 'pub' && !!s.discardMenu && readySelected.length > 0,
      toggleDiscardMenu: () => this.setState({discardMenu: !s.discardMenu}),
      discardTitle: '收掉勾着的 ' + discardable.length + ' 条',
      discardRecentText: justAdded ? '其中 ' + justAdded + ' 条是刚加进来的，也一起收掉？' : '',
      hasDiscardRecent: justAdded > 0,
      discardDisabled: this.busy || !discardable.length,
      discardManual: invoke(() => this.discardSelected('manual')),
      discardUnwanted: invoke(() => this.discardSelected('unwanted')),
      showDiscardFooter: s.tab === 'pub',
      discardUndoText: s.discardUndo?.length ? '收掉了 ' + s.discardUndo.length + ' 条' : '',
      undoDiscard: invoke(() => this.restoreDiscards(this.state.discardUndo || [])),
      discardNotice: s.discardNotice,
      showRecentDiscards: !!s.recentDiscards,
      recentDiscardsLabel: s.recentDiscards ? '收起' : '最近收掉的',
      recentDiscardsList: s.recentDiscards && createElement(DiscardedVideos,{
        items:s.recentDiscards,clock:this.aliveClock,disabled:this.busy||this.submitting,
        refresh:this.refreshRecentDiscards,restore:this.restoreRecentDiscards,
      }),
      toggleRecentDiscards: s.recentDiscards ? () => {
        this.recentDiscardsRequest?.abort();
        this.setState({recentDiscards:null});
      } : invoke(() => this.loadRecentDiscards()),
    });
    v.hasPubSub=!!v.rows.length;
    v.canUndoDelete=!!s.removed&&Date.now()<=s.removed.expires;
    v.undoDelete=()=>this.undoPublishRow();
    v.commentSelectionEnabled=this.supportsCommentSelection();
    const commentFailures:CommentSelectionRow[]=s.commentSelectionFailures||[];
    v.commentSelectionFailures=commentFailures.map(row=>({id:row.publicationId,
      label:[row.name,row.account,commentSelectionMessage({...row,running:false})].join(' · '),
      retrying:!!s.commentSelectionRetry?.[row.publicationId],retry:()=>this.retryCommentSelection(row.publicationId)}));
    v.hasCommentSelectionFailures=commentFailures.length>0;
    v.commentSelectionFailureCount=commentFailures.length;
    v.showCommentSelectionFailures=!!s.showCommentSelectionFailures;
    v.toggleCommentSelectionFailures=()=>this.setState({showCommentSelectionFailures:!this.state.showCommentSelectionFailures});
    const commentRun=new Map<string,CommentSelectionRow>((s.commentSelectionRun||[]).map(row=>[row.publicationId,row]));
    const frows=v.fd.rows;
    v.folderReading=!!s.folderReading;
    if(s.folderReading&&v.rows.length&&!s.run){v.pubEditing=true;v.pubFolder=false;}
    v.folderReadingText=s.folderReading?.name?'正在读文件夹「'+s.folderReading.name+'」…':'正在读文件夹…';
    if (s.folderReading?.waiting) v.folderReadingText='上一个文件夹还在对号，完成后接着读下一个…';
    if(s.folderReading?.progress)v.folderReadingText+=' '+s.folderReading.progress.done+'/'+s.folderReading.progress.total;
    if (s.folderReading) {v.fd.picking=false;v.fd.listing=false;}
    v.fd.addDisabled = !v.fd.listing || !frows.some(row => row.sel) || this.busy;
    for(const [index,row] of frows.entries()){
      const file=this.folderSelection.files[index];
      row.pText = row.product || '没认出产品';
      row.aText = row.account || '要选号';
      row.exportMatches=h?.capabilities?.folderExportMatch===1?(file?.exportChoice?.candidates||[]).map(candidate=>({
        title:this.dto?.items.find(item=>item.id===candidate.videoId)?.displayName||candidate.title,
        confirm:invoke(()=>this.chooseExport(file.exportChoice.token,candidate.videoId)),
      })):[];
    }
    const recognized = frows.filter(row => row.product && row.account).length;
    Object.assign(v.fd,{name:'',sub:v.fd.listing?this.folderSelection.name:'任何文件夹都可以，往下看两层',hasSummary:!!frows.length,summary:[frows.length?'找到 '+frows.length+' 条视频':'',recognized?recognized+' 条产品和号都认出来了':'',frows.length>recognized?(frows.length-recognized)+' 条要你选（加进去以后在发布单里选）':''].filter(Boolean).join(' · '),empty:!!s.fold&&s.fold.stage==='list'&&!frows.length,note:''});
    v.fd.skipText = this.folderSelection.skipText;
    v.fd.hasSkipped = !!v.fd.skipText;
    v.fd.emptyTitle = v.fd.hasSkipped ? '这个文件夹没有可加的视频' : '这个文件夹里没找到视频';
    v.fd.emptyHelp = !v.fd.hasSkipped;
    if (s.run) {
      const ok = s.run.order.filter(id => s.run.st[id] === 'ok').length;
      const active = ['sending', 'scan'].includes(s.run.phase);
      v.aliveRunLabel='正在发 ';
      const published=s.run.order.filter(id=>s.run.st[id]==='ok'&&this.activeJob?.items.some(item=>item.video_id===id&&item.result==='published')).length;
      v.aliveRunCount=ok+'/'+s.run.order.length;
      v.alivePublishRunning=active?'alive-publish-running':'';
      v.aliveRunFinish=s.run.finishedAt;
      v.aliveAllPublished=s.run.phase==='done'&&published===s.run.order.length&&published>0;
      for(const id of s.run.order) v.aliveRecords.push({key:'publish:'+id,count:Number(s.run.st[id]==='ok'&&this.activeJob?.items.some(item=>item.video_id===id&&item.result==='published')),name:'发了一条'});
      const runState = s.run.runState || 'running';
      const resume = runState === 'paused' || runState === 'pausing';
      Object.assign(v, {
        showRunStrip: !s.sheet && !s.extra,
        runStripText: (active ? '正在发 ' : '发布结果 ') + ok + '/' + s.run.order.length,
        showPublishRun: () => this.showPublishRun(),
        collapsePublishRun: () => this.setState({sheet: null, extra: null}),
        pmRunPaused:runState==='paused',
        pmRunFinish:s.run.finishedAt&&!Object.keys(s.run.stoppedUnstarted||{}).length?s.run.finishedAt:undefined,
        hasRunControl: active && h?.capabilities?.publishControl === 1 && !!h.publishControl,
        runControlDisabled: this.runControlPending || runState === 'stopping',
        pauseText: resume ? '继续' : '暂停',
        stopText: runState === 'stopping' ? '正在停…' : '停止',
        runControlStatus: {pausing: '发完手上这条就暂停', paused: '已暂停', stopping: '正在停'}[runState],
        toggleRunPause: () => void this.controlPublish(resume ? 'resume' : 'pause'),
        stopRun: () => void this.controlPublish('stop'),
      });
      const resultLabels = {
        held: "等你确认",
        failed: "没发出去",
        uncertain: "待核对",
      };
      v.runRows.forEach((r, k) => {
        const id = s.run.order[k],
          status = s.run.st[id],
          item = this.activeJob?.items.find((i) => i.video_id === id);
        r.id=id;r.displayName=s.items.find(i=>i.id===id)?.displayName||r.product;r.pmState=publishMotion(status,status==='scan'&&!!s.run.awaitingConfirmation);r.pmDone=r.pmState==='done';r.pmSegment=s.run.stoppedUnstarted?.[id]?'queued':status==='uncertain'?'uncertain':r.pmState;r.spin=false;
        if (status === "ok" && item?.result === "scheduled")
          r.label = "定好时了";
        if (resultLabels[status]) r.label = resultLabels[status];
        r.cls = status === "held" ? "held" : r.cls;
        const terminal=status==='ok'||status==='failed'||status==='uncertain';
        r.msg = s.run.messages?.[id] || (terminal ? item?.message : "") || "";
        if(r.msg||status==='failed')r.msg=publicationMessage(r.msg);
        r.hasMsg = !!r.msg;
        const selection=commentRun.get(item?.publication_id);
        r.selection=status==='ok'&&item?.comment_selection&&['published','scheduled'].includes(item.result)?selection:undefined;r.status=status;r.result=item?.result;
        r.orig=!!item?.is_original;r.commentSelection=!!item?.comment_selection;
        r.externalId=item?.external_id||'';
        r.captureNote=publishedCaptureNote(item);
        // 扫码细分（等你确认/正在认号）要在算 whenText 之前定好：行上显示的是 whenText，晚了就一直是“请扫码”。
        if(status === "scan") r.label = this.scanLabel(id);
        const at=item?.result==='published'?(s.run.publishedTimes?.[id]||item.published_at):item?.scheduled_at;
        const time=commentSelectionTime(at);
        r.whenText=status==='sending'?'正在发…':item?.result==='published'?publishedTimeText(item,at,time):item?.result==='scheduled'?(time?time+' ':'')+'定时 · 已排上':r.label;
        if(item&&!publishNeedsReimport(r.msg)&&(status==='uncertain'||status==='failed'&&item.can_retry!==true&&item.not_started!==1)){
          const manual=!(item?.scheduled_at>this.now())&&(item?.can_confirm_absent===true||this.quietHost()?.capabilities?.publicationCapture!==1);
          r.confirmAbsent=manual?()=>this.openConfirmAbsent(id):undefined;
          r.msg=publicationLoginReason(item,this.captureReadState,this.captureReadObservedAt)||this.captureHint(item)||item.autoCheckReason||(this.captureLoginCheckDone(item)?'暂未核清，去视频号看一眼':'')||(manual?'':'等好麦核对发布结果');
          r.hasMsg=true;
        }
      });
      v.pubDone=['done','review'].includes(s.run.phase);
      v.pubRunning=!v.pubDone;
      v.hasSelectionRun=true;
      v.selectionFinished=v.pubDone?s.run.finishedAt:undefined;
    }
    // A single Radix modal owns focus/accessibility at a time.
    if (s.extra === "publish-error"||s.absenceConfirmation||s.publishRemoval||s.publishTakeOut) {
      v.isPublish = false;
      v.pubRunning = false;
      v.pubDone = false;
    }
    if(this.activeJob && s.run && ['done','review'].includes(s.run.phase)){
      const items=this.activeJob.items;
      const doneCount=items.filter(i=>['published','scheduled'].includes(i.result)).length;
      v.doneTitle=doneCount===s.run.order.length?(v.aliveAllPublished?'发完了':items.length+' 条都发好了'):doneCount+'/'+s.run.order.length+' 条已有结果';
      const scheduled=items.filter(i=>i.result==='scheduled').length;
      v.doneSub=[scheduled?'其中 '+scheduled+' 条定好了时间，到点视频号自己发':'',this.activeJob.renameSummary||''].filter(Boolean).join(' · ');
    }
    const good=this.activeJob?.items.filter(i=>['published','scheduled'].includes(i.result)).length||0;
    v.failureRows=v.runRows.filter(row=>s.run?.st[row.id]!=='ok');
    const failedCount = s.run?.order.filter(id => s.run.st[id] === 'failed').length || 0;
    const uncertainCount = s.run?.order.filter(id => s.run.st[id] === 'uncertain').length || 0;
    v.failureTitle = good + ' 条发好了' + (failedCount ? '，' + failedCount + ' 条没发出去' : '') +
      (uncertainCount ? '，' + uncertainCount + ' 条待核对' : '');
    v.failureSub = publicationFailureSubtitle(uncertainCount, !!this.quietHost()?.readPublishedRecords, v.failureRows.map(row=>row.msg));
    v.retryFailedCount = this.activeJob?.items.filter(canRetryPublication).length||0;
    v.retryFailed = invoke(() => this.retryFailedPublish());
    renderWorkspaceIntros(this,v);
    return v;
  }
}
