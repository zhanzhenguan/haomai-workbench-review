import {editingItemTab} from '../../../shared/editing/editing-queue';
import {ManagedVideo} from '../make/ManagedVideo';
import {useEffect,useLayoutEffect,useReducer,useRef,useState,type CSSProperties} from 'react';
import {CloneChoice,CloneDraftChoice,CloneStart} from './CloneStart';
import {LibraryCloneStart,LibraryCloneProgress} from './LibraryCloneStage';
import {defaultCloneRange,rangeLength,rewriteSeconds} from '../../utils/clone-range';
import {getProducts,getTalents,type LibraryProduct,type LibraryTalent,type ImageKind,type UploadState,uploadProductImage} from '../../utils/company-library-api';
import {cloneLibraryHost,type ClonePreview,type CloneProduct} from '../../utils/clone-types';
import {CloneWorkingCard} from './CloneWorkingCard';
import {cloneBlocked,blockedNote,blockedLine,cloneCancellable,BLOCKED_LABEL} from '../../utils/clone-blocked';
import {matchLibraryProduct} from '../../utils/clone-product-match';
import {api,privateMedia} from '../../utils/api';
import {stableMediaSource} from '../../../shared/media-expiry';
import type {CurrentUser} from '../../../shared/schema';
import type {ProducerResolution} from '../../../shared/editing/producer';
import type {CloneBridge,ClonePrepared,CloneSource} from '../../utils/clone-types';
import '../../styles/clone/clone.css';
import '../../styles/clone/clone-layout.css';

const active=(j:any)=>['queued','running','awaiting_confirmation'].includes(j.status);
const canManage=(j:any,u:CurrentUser)=>j.userId===u.id||u.role==='admin'||u.role==='leader'&&j.groupId===u.groupId;
export const canRetry=(j:any,u:CurrentUser)=>j.status==='failed'&&canManage(j,u);
export const cloneStatus=(j:any)=>cloneBlocked(j)?BLOCKED_LABEL:({queued:'排队中',running:'正在做',awaiting_confirmation:'等组长看',completed:'可以发了',failed:'没做成',cancelled:'已取消'} as any)[j.status]||'排队中';
const time=(s:number)=>Math.floor(s/60)+' 分 '+String(Math.round(s%60)).padStart(2,'0')+' 秒';
type DraftConflict={prior:string;canReplace:boolean;submittedAt:number};
function useStableMedia(src:string){const kept=useRef(src),failed=useRef(false),[,redraw]=useReducer(n=>n+1,0);const next=stableMediaSource(kept.current||'',src||'',failed.current);if(next!==kept.current){kept.current=next;failed.current=false;}return {src:kept.current,onError:()=>{failed.current=true;redraw();}};}
export function StableImage({src,onError,...props}:any){const media=useStableMedia(src);return media.src?<img {...props} src={media.src} onError={event=>{onError?.(event);media.onError();}}/>:null;}
export function StableVideo({src,onError,...props}:any){const media=useStableMedia(src);return media.src?<ManagedVideo {...props} src={media.src} onError={event=>{onError?.(event);media.onError();}}/>:null;}
function spring(k:number,c:number){let x=0,v=0,t=0,last=0;const dt=1/600,pts=[0];while(t<2.5){const a=-k*(x-1)-c*v;v+=a*dt;x+=v*dt;t+=dt;if(t-last>=1/60){pts.push(+x.toFixed(4));last=t;}if(t>.08&&Math.abs(1-x)<.002&&Math.abs(v)<.02)break;}pts.push(1);return {easing:'linear('+pts.join(',')+')',duration:Math.round(t*1000)};}
const snap=()=>CSS.supports('animation-timing-function','linear(0, 1)')?spring(320,26):{duration:420,easing:'cubic-bezier(.2,1.1,.4,1)'};
const soft=()=>CSS.supports('animation-timing-function','linear(0, 1)')?spring(170,21):{duration:560,easing:'cubic-bezier(.16,1,.3,1)'};
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;

export class CloneController {
 resolution:ProducerResolution='720P';
 listeners=new Set<()=>void>();user!:CurrentUser;enabled=false;entry=false;started='';version=0;
 info:any={groups:[],products:[],categories:[],recent:[],accounts:[]};workspace:any;mine:any[]=[];group:any[]=[];groupId='';scope='mine';
 // productId '' is 不带货（流量视频）; productPicked says whether that, or a product, was actually chosen or matched.
 libraryProducts:LibraryProduct[]=[];libraryTalents:LibraryTalent[]=[];productId='';productPicked=false;talentId='';outfitId='';recentTalentId='';sourceRange={startSec:0,endSec:0};sourceDuration=0;sourcePreview?:ClonePreview;previewEpoch=0;mediaPreparing=false;mediaTask?:Promise<void>;preparedKey='';productState?:CloneProduct;productEpoch=0;
 modal:''|'start'|'rewrite'|'desk'|'revise'|'stage'='';source?:CloneSource;sourceData:any={};prepared?:ClonePrepared;product='';accountId='';count=1;mode:'remake'|'rewrite'='remake';instruction='';more=false;images:string[]=[];productReady=false;files:(File|undefined)[]=[];sourceBox?:DOMRect;flightBox?:DOMRect;morphFrom?:DOMRect;initialRewriteLoading=false;editing?:number;dismissForSubmit?:()=>Promise<void>;imageUrls:string[]=[];lastStages=new Map<string,string>();
 busy=false;error='';notice='';note='';lines:any[]=[];selected?:number;chat:any;job:any;shot?:number;preview?:{url:string;image?:string};original?:{title:string;url:string};feedback='';lastPoll=0;lastGroupPoll=-Infinity;hostActive=0;vision:string[]=[];loadEpoch=0;requestId='';submissionNotice='';
 private priceReview?:{productId:string;price:number|null;requestId:string};
 private conflict?:DraftConflict & {submissionKey:string};
 get draftConflict(){return this.conflict&&this.conflict.submissionKey===this.submissionKey()?this.conflict:undefined;}
 set draftConflict(value:DraftConflict|undefined){this.conflict=value?{...value,submissionKey:this.submissionKey()}:undefined;}
 private lastReservation?:{id:string;fingerprint:string};
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn);};};
 changed=()=>{this.version++;for(const fn of this.listeners)fn();};
 async run(fn:()=>Promise<unknown>){if(this.busy)return;this.busy=true;this.error='';this.changed();try{return await fn();}catch(e){this.error=(e as Error).message;this.changed();}finally{this.busy=false;this.changed();}}
 get host():CloneBridge|undefined{return (window.haomaiBridge as any)?.clone;}
 get supportsResolution(){return window.haomaiBridge?.capabilities?.cloneResolution===1;}
 get libraryHost(){return cloneLibraryHost();}
 mediaKey(){return JSON.stringify([this.source,this.mode,this.sourceRange]);}
 get mediaReady(){return !!this.libraryHost&&this.prepared?.ready===true&&this.preparedKey===this.mediaKey();}
 invalidateMedia(){this.previewEpoch++;this.prepared=undefined;this.preparedKey='';this.mediaPreparing=false;}
 setRange(range:{startSec:number;endSec:number},commit=true){if(this.busy)return;this.sourceRange=range;this.invalidateMedia();this.changed();if(commit)void this.prepareMedia();}
 setMode(mode:'remake'|'rewrite'){if(this.busy||this.mode===mode)return;this.mode=mode;this.invalidateMedia();this.changed();void this.prepareMedia();}
 prepareMedia(cover=false):Promise<void>{
  this.invalidateMedia();const host=this.libraryHost,source=this.source,epoch=this.previewEpoch;
  if(!host||!source)return Promise.resolve();this.mediaPreparing=true;this.error='';this.changed();
  const current=()=>epoch===this.previewEpoch&&source===this.source;
  const task=(async()=>{try{
   if(cover){const first=await host.prepare({source,rewrite:this.mode==='rewrite',phase:'cover',sourceRange:this.sourceRange.endSec>0?{...this.sourceRange}:null});if(!current())return;
    this.sourceData={...this.sourceData,title:first.title||this.sourceData.title,img:first.coverUrl||this.sourceData.img};
    if(first.duration>0&&first.duration!==this.sourceDuration){this.sourceDuration=first.duration;this.sourceRange=defaultCloneRange(first.duration);}this.changed();}
   const key=this.mediaKey(),sourceRange=this.sourceRange.endSec>0?{...this.sourceRange}:null,input={source,rewrite:this.mode==='rewrite',sourceRange};
   const preview=await host.prepare({...input,phase:'preview'});if(!current())return;
   if(preview.duration>0&&preview.duration!==this.sourceDuration){this.sourceDuration=preview.duration;
    if(!sourceRange){this.sourceRange=defaultCloneRange(preview.duration);this.changed();return await this.prepareMedia();}
    if(sourceRange.endSec>preview.duration){this.sourceRange=defaultCloneRange(preview.duration);this.changed();return await this.prepareMedia();}}
   this.sourcePreview={...preview,strip:this.sourcePreview?.strip};if(preview.coverUrl)this.sourceData.img=preview.coverUrl;this.changed();
   const ready=await host.prepare({...input,phase:'ready'});if(!current())return;
   this.sourcePreview=ready;this.prepared=ready;this.preparedKey=key;if(!ready.ready)throw Error('原片还没准备好，请重试');this.changed();
  }catch(e){if(current()){this.prepared=undefined;this.preparedKey='';this.error=(e as Error).message;}}
  finally{if(current()){this.mediaPreparing=false;this.changed();}}})();this.mediaTask=task;return task;
 }
 async start(user:CurrentUser){if(this.started===user.id)return;this.started=user.id;this.user=user;this.enabled=false;this.entry=false;this.mine=[];this.group=[];this.modal='';this.groupId=user.groupId||'';this.changed();const epoch=++this.loadEpoch;
  this.lastPoll=0;this.lastGroupPoll=-Infinity;
  try{const info=await api<any>('/make/enabled');if(epoch!==this.loadEpoch)return;this.enabled=info.enabled===true;this.info=info;this.entry=this.enabled&&(info.libraryVersion===1?['prepare','submit','refresh']:['prepare','product','submit','refresh']).every(k=>typeof (this.host as any)?.[k]==='function');if(this.enabled&&!document.hidden)await this.loadJobs();}catch{}this.changed();
 }
 stop(){this.invalidateMedia();this.productEpoch++;this.libraryProducts=[];this.libraryTalents=[];this.productId='';this.productPicked=false;this.talentId='';this.outfitId='';this.started='';this.loadEpoch++;this.enabled=false;this.entry=false;this.mine=[];this.group=[];this.modal='';this.changed();}
 async loadGroup(summary=true){if(document.hidden)return;const now=Date.now();if(summary&&now-this.lastGroupPoll<120000)return;if(summary)this.lastGroupPoll=now;const epoch=this.loadEpoch,scope=this.user.role==='admin'&&!this.groupId?'all':'group&groupId='+encodeURIComponent(this.groupId);const group=await api<any>('/make/jobs?scope='+scope+'&limit=100'+(summary?'&attention=1':''));if(epoch!==this.loadEpoch)return;this.group=group.items;this.changed();}
 async loadJobs(){if(document.hidden)return;const epoch=this.loadEpoch;this.lastPoll=Date.now();
  if(this.entry){const result=await this.host!.refresh({visible:true});if(epoch!==this.loadEpoch)return;if(!Array.isArray(result.items)){this.entry=false;}else{this.mine=result.items;this.hostActive=result.active;if(result.registered.length)window.dispatchEvent(new Event('haomai:clone-registered'));}}
  if(this.user.role!=='member'||this.user.teamLead)await this.loadGroup();
  for(const job of [...this.mine,...this.group])if(job.sourceCoverUrl?.startsWith('/api/'))job.sourceCoverUrl=await privateMedia(job.sourceCoverUrl,true).catch(()=>'');this.changed();
 }
 async refresh(){if(!this.enabled||document.hidden||Date.now()-this.lastPoll<60000)return;await this.loadJobs();if(['desk','stage'].includes(this.modal)&&this.job)await this.openDesk(this.job.id,false);}
 async chooseGroup(id:string){this.groupId=id;this.changed();await this.loadGroup(false);}
 private submissionKey(scoped=this.info.sourceDrafts===1){
  const key='haomai:clone-submission:'+this.user.id+':'+this.source!.type+':'+this.source!.id;
  if(!scoped)return key;
  const performer=this.info.libraryVersion===1?'talent:'+this.talentId:this.accountId?'account:'+this.accountId:'name:'+this.user.name.trim();
  return key+'|'+performer;
 }
 private previousSubmission(fingerprint?:string):{id:string;fingerprint:string}|undefined{
  if(this.info.submissionRecovery!==1)return;
  const saved=localStorage.getItem(this.submissionKey());
  if(saved)return JSON.parse(saved);
  if(this.info.sourceDrafts===1&&fingerprint){
   const legacy=localStorage.getItem(this.submissionKey(false));
   if(legacy&&JSON.parse(legacy).fingerprint===fingerprint){
    localStorage.setItem(this.submissionKey(),legacy);localStorage.removeItem(this.submissionKey(false));
    return JSON.parse(legacy);
   }
  }
 }
 private async lookupSubmission(id:string){
  for(let n=0;n<16;n++){
   const result=await api<{jobs:any[];replacementId?:string}>('/make/submissions/'+id);
   if(!result.replacementId)return {id,jobs:result.jobs};
   id=result.replacementId;
  }
  throw Error('上一单还在核对，请稍后再试');
 }
 private showSubmitted(job:any,notice='上一单已交'){
  this.job=job;
  this.modal=this.info.libraryVersion===1?'stage':'desk';
  this.submissionNotice=notice;
  if(this.modal==='desk')this.notice=this.submissionNotice;
  localStorage.removeItem(this.submissionKey());
  this.changed();
 }
 async open(source:CloneSource,data:any={},regularWrite?:()=>void){if(!this.entry||this.busy)return;this.source=source;const card=document.activeElement?.closest('article,.card,.black,.benchmark-card,.pv,.sheet,.rd-main');const cover=card?.querySelector('img');this.sourceBox=cover?.getBoundingClientRect();this.sourceData={...data,img:data.img||data.image||data.coverUrl||data.sourceCoverUrl||data.progress?.coverUrl||cover?.getAttribute('src'),title:data.title||data.sourceTitle||data.product||'原片'};this.regularWrite=regularWrite;this.mode='remake';this.resolution='720P';this.count=1;this.instruction='';this.clearImageUrls();this.images=[];this.productReady=false;this.files=[];this.more=false;this.prepared=undefined;this.requestId=crypto.randomUUID();this.modal='start';this.error='';this.submissionNotice='';this.changed();
  this.priceReview=undefined;this.draftConflict=undefined;
  // With scoped reservations the performer can still change in this dialog.
  const previous=this.info.sourceDrafts===1?undefined:this.previousSubmission();
  if(previous){
   await this.run(async()=>{
    const result=await this.lookupSubmission(previous.id);
    if(this.source!==source||this.modal!=='start')return;
    const accepted=result.jobs.find(job=>job.assetsReady||job.startedAt!=null);
    if(accepted)this.showSubmitted(accepted);
    else this.submissionNotice='上一单未交';
   });
   if(this.modal!=='start')return;
   if(this.error)this.submissionNotice='上一单还在核对，交之前会再查';
  }
  if(this.info.libraryVersion===1){
   this.sourceDuration=Number(data.duration||data.sourceDuration)||0;this.sourcePreview=undefined;this.productState=undefined;this.sourceRange=defaultCloneRange(this.sourceDuration);const sourceEpoch=this.loadEpoch;const media=this.prepareMedia(true);
   await this.run(async()=>{const [products,talents,recent]=await Promise.all([getProducts(),getTalents(),api<any>('/library/recent-talent')]);if(sourceEpoch!==this.loadEpoch||this.source!==source)return;this.libraryProducts=products.items;this.libraryTalents=talents.items;const matched=matchLibraryProduct(products.items,data.product,data.title);this.productId=matched?.id||'';this.productPicked=!!matched||!products.items.length;const talent=talents.items.find(t=>t.id===recent.talentId);this.talentId=talent?.id||'';this.recentTalentId=recent.talentId||'';this.outfitId=talent?.outfits.find(o=>o.id===recent.outfitId)?.id||talent?.defaultOutfitId||talent?.outfits[0]?.id||'';await this.productImages();});await media;return;
  }
  await this.run(async()=>{this.workspace=await api('/workspace');const recent=this.info.recent||[],category=this.info.categories?.find((c:any)=>c.name===(data.category||data.product)||c.products.includes(data.product));this.product=recent.find((r:any)=>category?.products.includes(r.product))?.product||recent.find((r:any)=>r.product)?.product||this.info.products?.[0]||'';
   const accounts=this.info.accounts||[],own=accounts.filter((a:any)=>a.userId===this.user.id),preferred=(name:string)=>own.find((a:any)=>a.name===name)||accounts.find((a:any)=>a.name===name);
   const account=accounts.find((a:any)=>a.id===recent.find((r:any)=>r.product===this.product&&r.publishedAt)?.accountId)||accounts.find((a:any)=>a.id===recent.find((r:any)=>r.publishedAt)?.accountId)||own[0]||accounts[0];this.accountId=preferred(account?.name)?.id||account?.id||'';await this.productImages();
  });
 }
 regularWrite?:()=>void;
 clearImageUrls(){for(const url of this.imageUrls)URL.revokeObjectURL(url);this.imageUrls=[];}
 applyProduct(result:CloneProduct){this.productState=result;this.product=result.product.name;this.images=result.images;this.productReady=result.ready;this.libraryProducts=this.libraryProducts.map(p=>p.id===result.product.id?{...result.product,price:result.product.price===undefined?p.price:result.product.price}:p);this.changed();}
 async uploadProduct(kind:ImageKind,file:File,onState:(state:UploadState)=>void){const id=this.productId,result=await uploadProductImage(id,kind,file,onState);if(this.productId!==id)return;if(this.libraryHost){this.applyProduct(result as CloneProduct);}else{this.libraryProducts=(await getProducts()).items;await this.productImages();}}
 async productImages(){if(this.info.libraryVersion===1){this.productState=undefined;this.productReady=false;this.images=[];const id=this.productId,epoch=++this.productEpoch;if(id&&this.libraryHost){this.changed();try{const result=await this.libraryHost.product({productId:id});if(epoch===this.productEpoch&&id===this.productId)this.applyProduct(result);}catch(e){if(epoch===this.productEpoch){this.error=(e as Error).message;this.changed();}}return;}const p=this.libraryProducts.find(p=>p.id===this.productId);this.product=p?.name||'';this.images=['front','back','detail'].map(kind=>p?.images.find(i=>i.kind===kind&&i.status==='approved')?.url||'');this.productReady=!p||p.status==='ready';this.changed();return;}this.clearImageUrls();this.files=[];this.images=[];this.productReady=false;this.vision=[];if(!this.product){this.productReady=true;this.changed();return;}const result=await this.host!.product({product:this.product});this.images=result.images;this.productReady=result.images.length===3;this.changed();}
 async addImages(files:File[],at?:number){
  this.productReady=false;const chosen=files.filter(file=>/^image\/(jpeg|png)$/.test(file.type));if(!chosen.length){this.error='请放 JPG 或 PNG 图片';this.changed();return;}
  if(at===undefined&&chosen.length>=3){this.clearImageUrls();this.files=chosen.slice(0,3);this.images=[];}
  else{let index=at??this.files.findIndex(file=>!file);if(index<0)index=this.files.length;for(const file of chosen){if(index>=3)break;this.files[index]=file;index++;}}
  for(let i=0;i<3;i++)if(this.files[i]){const url=URL.createObjectURL(this.files[i]!);this.imageUrls.push(url);this.images[i]=url;}
  this.error='';this.changed();if(this.files.filter(Boolean).length!==3)return;
  await this.run(async()=>{const result=await this.host!.product({product:this.product,files:this.files as File[]});this.clearImageUrls();this.images=result.images;this.productReady=result.images.length===3;});
 }
 async begin(){await this.run(async()=>{if(this.info.libraryVersion===1){if(!this.libraryHost)throw Error('请更新好麦');if(!this.productPicked)throw Error('先选产品');if(!this.mediaReady)throw Error('原片还没准备好，请稍等或重试');if(this.productId&&!this.productReady)throw Error('缺产品图，请找组长或管理员补齐');await this.checkProductPrice();}else this.prepared=await this.host!.prepare({source:this.source!,rewrite:this.mode==='rewrite'});if(this.mode==='remake')return this.submit();this.morphFrom=document.querySelector('.clone-start')?.getBoundingClientRect();this.initialRewriteLoading=true;this.editing=undefined;this.modal='rewrite';if(this.info.libraryVersion===1&&this.sourceRange.endSec>0)this.prepared!.lines=this.prepared!.lines.filter(l=>l.end>this.sourceRange.startSec&&l.start<this.sourceRange.endSec);this.lines=this.prepared!.lines.map(l=>({...l,original:l.text,mark:''}));this.changed();
   try{const originalSource=this.source!.type==='job'?(await api<any>('/make/jobs/'+this.source!.id)).originalSource:this.source;
   // A hot video may have no registered copy; the recognised lines of the chosen range are the original then.
   const recognised=this.prepared?.lines?.map(l=>l.text).join('\n').trim().slice(0,12000)||undefined;
   this.chat=await api('/workspace/chats/open',{method:'POST',body:originalSource!.type==='benchmark'?{benchmarkId:originalSource!.id,product:this.product||undefined}:{videoId:originalSource!.id,product:this.product||undefined,text:recognised}});
   this.vision=await modelImages(this.modelImageSources());await this.rewrite('all');}finally{this.initialRewriteLoading=false;this.changed();}
  });}
 // 11-10: library photos are signed links on the bucket's own site, which sends no CORS headers, so the canvas could
 // not read them and every 仿写 stopped on an English error. Read the approved photos through our own server instead.
 modelImageSources(){
  if(this.info.libraryVersion!==1)return this.images;if(!this.productId)return [];
  const state=this.productState?.product.id===this.productId?this.productState:undefined,p=state?.product||this.libraryProducts.find(p=>p.id===this.productId);
  const approved=(kind:ImageKind)=>state?.slots?state.slots.some(s=>s.kind===kind&&s.status==='approved'):!!p?.images.some(i=>i.kind===kind&&i.status==='approved');
  return (['front','back','detail'] as const).filter(approved).map(kind=>{const image=p?.images.find(i=>i.kind===kind&&i.status==='approved');return '/api/library/products/'+encodeURIComponent(this.productId)+'/images/'+kind+'/model'+(image?.id?'?v='+encodeURIComponent(image.id):'');});
 }

 async rewrite(lineAction:'all'|'replace'|'continue',sourceLine?:number,instruction=this.instruction){
  const data=await api<any>('/workspace/chats/'+this.chat.id+'/action',{method:'POST',body:{action:'clone-lines',cloneRequestId:this.requestId,expectedVersion:this.chat.version,sourceLines:this.prepared!.lines.map(({frameUrl,...l})=>l),targetLines:this.lines.map(l=>({sourceLine:l.sourceLine,original:l.original,text:l.text})),product:this.product||undefined,facts:this.chat.facts||[],productImages:this.vision.length?this.vision:undefined,lineAction,sourceLine,instruction}});
  this.lines=this.lines.map(l=>{const next=data.lines.find((n:any)=>n.sourceLine===l.sourceLine);return {...l,...next,mark:next.text!==l.text?lineAction==='replace'?'换过':'改过':l.mark};});this.note=data.note;if(data.facts)this.chat.facts=data.facts;this.changed();
 }
 private async checkProductPrice(renew=false){
  if(!this.productId){
   if(this.priceReview){this.priceReview=undefined;this.requestId=crypto.randomUUID();}
   return;
  }
  const productId=this.productId,expectedPrice=this.libraryProducts.find(p=>p.id===productId)?.price??null;
  if(!renew&&this.priceReview?.productId===productId&&this.priceReview.price===expectedPrice)return;
  try{
   const review=await api<{requestId:string}>('/library/products/'+encodeURIComponent(productId)+'/clone-price-review',{method:'POST',body:{expectedPrice}});
   this.priceReview={productId,price:expectedPrice,requestId:review.requestId};
   this.requestId=review.requestId;
  }catch(error){
   const price=(error as {data?:{price?:number|null}}).data?.price;
   if(price!==undefined)this.libraryProducts=this.libraryProducts.map(p=>p.id===productId?{...p,price}:p);
   throw error;
  }
 }
 async submit(decision?:'replace'|'separate'){
  if(this.info.libraryVersion===1&&!this.mediaReady)throw Error('原片选段已变，请重新准备');
  const payload={...(this.supportsResolution?{resolution:this.resolution}:{}),source:this.source!,...(this.info.libraryVersion===1?{productId:this.productId||undefined,talentId:this.talentId,outfitId:this.outfitId,sourceRange:this.sourceRange.endSec>0?this.sourceRange:null}:{accountId:this.accountId,talent:this.info.accounts.find((a:any)=>a.id===this.accountId)?.talent||this.user.name}),product:this.product,traffic:!this.product,count:1,mode:this.mode,instruction:this.instruction,facts:this.chat?.facts||[],...(this.mode==='rewrite'?{lines:this.lines.map(l=>({sourceLine:l.sourceLine,original:l.original,text:l.text}))}:{})};
  if(this.info.submissionRecovery===1){
   const bytes=new TextEncoder().encode(JSON.stringify({...payload,...(this.priceReview?{reviewedPrice:this.priceReview.price}:{})}));
   const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
   const previous=this.previousSubmission(fingerprint);
   if(this.info.sourceDrafts===1){
    let resume=false;
    if(previous?.fingerprint===fingerprint){
     const prior=await this.lookupSubmission(previous.id);
     if(prior.id!==previous.id){
      localStorage.removeItem(this.submissionKey());
      throw Error('这条已经在另一台电脑改过稿了，请重新打开');
     }
     resume=!prior.jobs.some(job=>job.assetsReady||job.startedAt!=null);
     if(resume)this.requestId=previous.id;
    }
    if(!resume&&this.lastReservation?.id===this.requestId&&
      (this.lastReservation.fingerprint!==fingerprint||previous?.id===this.requestId)){
     if(this.priceReview)await this.checkProductPrice(true);else this.requestId=crypto.randomUUID();
    }
   }else if(previous){
    const prior=await this.lookupSubmission(previous.id);
    const accepted=prior.jobs.find(job=>job.assetsReady||job.startedAt!=null);
    if(accepted){this.showSubmitted(accepted);return {jobs:[accepted]};}
    this.requestId=prior.id;
    if(prior.id!==previous.id&&prior.jobs.length)throw Error('上一单还有素材未交，请等它交完再试');
    const changedDraft=prior.id===previous.id?previous.fingerprint!==fingerprint:!!this.priceReview;
    if(changedDraft){
     if(this.priceReview&&[previous.id,prior.id].includes(this.priceReview.requestId))await this.checkProductPrice(true);
     const result=await api<{jobs:any[];replacementId?:string;alreadyReplaced?:boolean}>('/make/submissions/'+prior.id+'/replace',{
      method:'POST',body:this.priceReview?{reviewedReplacementId:this.priceReview.requestId}:{},
     });
     if(result.jobs.length){this.showSubmitted(result.jobs[0]);return result;}
     if(result.alreadyReplaced)throw Error('上一单正在核对，请重新打开后再试');
     this.requestId=result.replacementId!;
    }
   }
   if(this.info.sourceDrafts===1){
    const choice=decision&&this.draftConflict?{action:decision,prior:this.draftConflict.prior}:undefined;
    this.draftConflict=undefined;
    this.lastReservation={id:this.requestId,fingerprint};
    const reserved=await api<{conflict?:DraftConflict}>('/make/submissions/'+this.requestId+'/reserve',{
     method:'POST',body:{draft:{...payload,requestId:this.requestId},choice},
    });
    if(reserved.conflict){this.draftConflict=reserved.conflict;this.changed();return;}
   }
   localStorage.setItem(this.submissionKey(),JSON.stringify({id:this.requestId,fingerprint}));
  }
  let result;
  try{result=await this.host!.submit({token:this.prepared!.token,requestId:this.requestId,...payload});}
  catch(e){
   const code=(e as {code?:string}).code,message=(e as Error).message;
   if(code==='MAKE_PRICE_CHANGED'||code==='MAKE_PRICE_REVIEW_EXPIRED'||/到手价刚被更新|核价记录已过期/.test(message)){
    this.priceReview=undefined;
    if(this.previousSubmission()?.id===this.requestId)localStorage.setItem(this.submissionKey(),JSON.stringify({id:this.requestId,fingerprint:''}));
    if(this.productId)await this.productImages();
    this.modal='start';
   }
   if(this.info.submissionRecovery!==1){await this.loadJobs().catch(()=>{});this.hostActive=this.mine.filter(active).length;}
   throw e;
  }
  if(this.info.submissionRecovery===1&&result.jobs?.length){
   localStorage.removeItem(this.submissionKey());
   this.submissionNotice='';
  }
  if(this.info.libraryVersion===1){const job=result.jobs?.[0];if(!job)throw Error('任务已提交，请到我的复刻查看');this.job=job;this.modal='stage';this.changed();await this.loadJobs();window.dispatchEvent(new Event('haomai:clone-submitted'));return result;}
  this.flightBox=document.querySelector('.clone-start .cov,.rw-dlg .rw-cv')?.getBoundingClientRect();await this.dismissForSubmit?.();this.modal='';this.changed();await this.fly(this.flightBox);await this.loadJobs();this.notice='交出去了';this.changed();window.dispatchEvent(new Event('haomai:clone-submitted'));return result;
 }
 async fly(from=this.sourceBox,cover=this.prepared?.coverUrl||this.sourceData.img){
  if(reduced())return;const target=[...document.querySelectorAll<HTMLElement>('.hb nav button,.hb .nav button')].find(button=>button.textContent?.trim().startsWith('工作台'));if(!target)return;
  const box=target.getBoundingClientRect(),r=from||new DOMRect(innerWidth/2-40,innerHeight/2-60,80,120),flyer=document.createElement('div');flyer.className='clone-fly';
  Object.assign(flyer.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
  for(let i=0;i<6;i++){const strip=document.createElement('i');Object.assign(strip.style,{position:'absolute',left:(i*r.width/6)+'px',width:(r.width/6+.3)+'px',height:r.height+'px',backgroundImage:cover?'url('+JSON.stringify(cover)+')':'',backgroundSize:r.width+'px '+r.height+'px',backgroundPosition:(-i*r.width/6)+'px 0',borderRadius:'2px'});flyer.append(strip);strip.animate([{transform:'none'},{transform:'translate('+((i-2.5)*6)+'px,'+(i%2?8:-8)+'px) rotate('+((i-2.5)*1.6)+'deg)'},{transform:'none'}],{...soft(),delay:i*25});}
  document.body.append(flyer);const dx=box.left+box.width/2-(r.left+r.width/2),dy=box.top+box.height/2-(r.top+r.height/2);
  await flyer.animate([{transform:'none',opacity:1},{transform:'translate('+dx*.5+'px,'+(dy*.5-90)+'px) scale(.45)',opacity:1,offset:.55},{transform:'translate('+dx+'px,'+dy+'px) scale(.05)',opacity:0}],{duration:780,easing:'cubic-bezier(.5,0,.2,1)',fill:'forwards'}).finished.catch(()=>{});flyer.remove();
  target.animate([{transform:'scale(1)'},{transform:'scale(1.22)'},{transform:'scale(1)'}],spring(420,17));target.animate([{color:'#f5a623'},{color:'inherit'}],{duration:1200});
 }

 async openDesk(id:string,show=true){this.job=await api('/make/jobs/'+id);const stage=this.job.progress?.stage;if(stage&&stage!=='没做成')this.lastStages.set(id,stage);if(this.job.sourceCoverUrl)this.job.sourceCoverUrl=await privateMedia(this.job.sourceCoverUrl,true).catch(()=>'');if(this.job.status==='completed'&&(this.job.userId===this.user.id||this.user.role==='admin'||this.job.groupId===this.user.groupId))this.job.download=await api('/make/jobs/'+id+'/download');if(show){this.modal='desk';this.shot=undefined;}this.changed();}
 async originalSource(j:any){const s=j.originalSource||j.source;if(s.type==='benchmark'){const b=await api<any>('/benchmarks/'+s.id);if(this.host){const p=await this.host.prepare({source:s,rewrite:false});this.original={title:b.title,url:p.videoUrl||b.shareUrl};this.changed();}else if(b.shareUrl){this.original={title:b.title,url:b.shareUrl};this.changed();}else this.error='这条原片没有原链接';}
  else{const result=await api<any>('/workspace/hot-preview',{method:'POST',body:{videoId:s.id}});if(result.url){this.original={title:j.sourceTitle||'原片',url:result.url};this.changed();}else{this.error='原片还没传好，稍后再看';this.changed();}}
 }
 async action(j:any,action:string){await this.run(async()=>{const result=await api<any>('/make/jobs/'+j.id+'/'+action,{method:'POST',body:['retry','revise'].includes(action)?{requestId:crypto.randomUUID(),...(action==='revise'?{feedback:this.feedback}:{})}:{}});if(result.jobs&&this.host){const r=await this.host.refresh({visible:!document.hidden,jobIds:result.jobs.filter((job:any)=>job.userId===this.user.id).map((job:any)=>job.id)});this.hostActive=r.active;}if(this.host){const refreshed=await this.host.refresh({visible:!document.hidden,jobIds:result.jobs?.map((job:any)=>job.id)||[j.id]});if(refreshed.items)this.mine=refreshed.items;}if(action==='cancel'&&!reduced()){const el=document.querySelector('[data-clone-job="'+j.id+'"]');if(el)await el.animate([{transform:'translateY(0)',opacity:1},{transform:'translateY(28px) scale(.88)',opacity:0}],{duration:220,easing:'cubic-bezier(.4,0,1,1)',fill:'forwards'}).finished;}if(action==='retry'&&result.jobs?.[0]?.generationRecovery){await this.loadJobs();await this.openDesk(j.id);return;}if(this.modal==='stage'&&action==='confirm-lines'){await this.loadJobs();await this.openDesk(j.id,false);return;}this.modal='';await this.loadJobs();});}
}
export const cloneUI=new CloneController();
export function useClone(){const [,update]=useReducer(n=>n+1,0);useEffect(()=>cloneUI.subscribe(update),[]);return cloneUI;}
export function CloneRoot({user,theme}:{user:CurrentUser;theme:string}){const c=useClone();useEffect(()=>{void c.start(user);const refresh=()=>void c.refresh().catch(()=>{});window.addEventListener('haomai:workspace-refresh',refresh);document.addEventListener('visibilitychange',refresh);return()=>{window.removeEventListener('haomai:workspace-refresh',refresh);document.removeEventListener('visibilitychange',refresh);c.stop();};},[user.id]);
 const root=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{const el=root.current?.querySelector<HTMLElement>('.sheet,.rw-dlg,.desk');if(!el||reduced())return;
  if(c.modal==='rewrite'&&c.morphFrom){const from=c.morphFrom,to=el.getBoundingClientRect();c.morphFrom=undefined;el.animate([{opacity:.75,transformOrigin:'0 0',transform:'translate('+(from.left-to.left)+'px,'+(from.top-to.top)+'px) scale('+from.width/to.width+','+from.height/to.height+')'},{opacity:1,transform:'none'}],soft());}
  else el.animate([{opacity:0,transform:'translateY(28px) scale(.95)'},{opacity:1,transform:'none'}],snap());
  if(c.modal==='start'&&c.sourceBox){const cover=el.querySelector<HTMLElement>('.cov');if(cover){const from=c.sourceBox,to=cover.getBoundingClientRect();cover.animate([{transform:'translate('+(from.left-to.left)+'px,'+(from.top-to.top)+'px) scale('+from.width/to.width+')',transformOrigin:'0 0'},{transform:'none',transformOrigin:'0 0'}],soft());}}
 },[c.modal]);
 const dismiss=async()=>{const el=root.current?.querySelector<HTMLElement>('.sheet,.rw-dlg,.desk');if(el&&!reduced())await el.animate([{opacity:1,transform:'none'},{opacity:0,transform:'scale(.97)'}],{duration:220,easing:'ease-in',fill:'forwards'}).finished.catch(()=>{});};
 c.dismissForSubmit=dismiss;
 const close=()=>{const completed=c.modal==='desk'&&c.job?.status==='completed',from=root.current?.querySelector('.player')?.getBoundingClientRect();void dismiss().then(()=>{c.invalidateMedia();c.modal='';c.error='';c.changed();if(completed)void c.fly(from,c.job.progress?.coverUrl||c.job.sourceCoverUrl);});};
 useEffect(()=>{let held:Element|undefined,anim:Animation|undefined;const down=(e:PointerEvent)=>{const b=(e.target as Element).closest('.clone-ui button:not(:disabled),.clone-root .company-ui button:not(:disabled),.hb button:not(:disabled)');if(!b||reduced())return;held=b;anim=b.animate([{transform:'scale(1)'},{transform:'scale(.95)'}],{duration:90,easing:'ease-out',fill:'forwards'});};const up=()=>{anim?.cancel();if(held&&!reduced())held.animate([{transform:'scale(.95)'},{transform:'scale(1)'}],spring(420,17));held=undefined;};document.addEventListener('pointerdown',down);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);return()=>{up();document.removeEventListener('pointerdown',down);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);};},[]);
 // Library dialogs have their own scoped styles; legacy .pop rules hide their pickers.
 const libraryStage=c.info.libraryVersion===1&&['start','stage'].includes(c.modal);
 return <div ref={root} className={'clone-root'+(libraryStage?'':' clone-ui'+(theme==='dark'?' theme-dark':''))}>
  {c.modal==='start'&&(c.info.libraryVersion===1?<LibraryCloneStart c={c} close={close}/>:<CloneStart c={c} close={close}/>)}
  {c.modal==='stage'&&c.job&&<LibraryCloneProgress c={c} close={close}/>}
  {c.modal==='rewrite'&&<div className="mask on"><section className="rw-dlg on" role="dialog" aria-modal="true" aria-label="写文案"><div className="rw-hd"><div className="rw-cv"><StableImage src={c.prepared?.coverUrl} alt="原片"/></div><div className="rw-ttl"><b>写文案</b><small>{c.prepared?.title} → {c.product||'不带货'}</small></div><div className="rw-sp"/><div className="rw-tabs"><button onClick={()=>{close();c.regularWrite?.();}}>写 3 篇 · 只要文案</button><button className="on">逐句仿写 · 出片用</button></div><button className="rw-close" aria-label="关闭改稿" onClick={close}>×</button></div><div className="rw-ch"><span/><span>原片台词</span><span>仿写稿 · 点一句直接改</span><span/></div><div className="rw-body">{c.lines.map((l:any,i:number)=><div className="rw-grp" key={l.sourceLine} style={{'--line-delay':i*75+'ms'} as CSSProperties}><div className="rw-th" onMouseEnter={()=>{c.preview={url:l.frameUrl,image:l.frameUrl};c.changed();}} onMouseLeave={()=>{c.preview=undefined;c.changed();}}><StableImage src={l.frameUrl} alt={'原片第 '+l.sourceLine+' 句'}/></div><div className={'rw-row'+(c.selected===l.sourceLine?' rw-sel':'')+(c.initialRewriteLoading?' rw-sk':' rw-ready')}><div className="rw-o"><i>{String(l.sourceLine).padStart(2,'0')}</i>{l.original}<small>{l.start.toFixed(1)}–{l.end.toFixed(1)} 秒</small></div><div className="rw-n"><span className="rw-t" role="textbox" aria-label={'第 '+l.sourceLine+' 句'} contentEditable={c.editing===l.sourceLine&&!c.busy} tabIndex={0} suppressContentEditableWarning onClick={e=>{if(c.busy)return;c.selected=l.sourceLine;c.editing=l.sourceLine;c.changed();const el=e.currentTarget;requestAnimationFrame(()=>el.focus());}} onKeyDown={e=>{if(e.key==='Enter'&&!c.editing){e.preventDefault();c.selected=l.sourceLine;c.editing=l.sourceLine;c.changed();}}} onFocus={()=>{c.selected=l.sourceLine;c.changed();}} onBlur={e=>{c.editing=undefined;const value=e.currentTarget.textContent?.trim();if(value!==l.text){l.text=value||'';l.mark='改过';}c.changed();}}>{l.text}</span>{l.mark&&<em className="rw-mk">{l.mark}</em>}</div><div className="rw-act"><button className="rw-b" disabled={c.busy} onClick={()=>void c.run(()=>c.rewrite('replace',l.sourceLine))}>换一句</button><button className="rw-b" disabled={c.busy} onClick={()=>{l.text=l.original;l.mark='原句';c.changed();}}>用原句</button></div></div></div>)}</div><div className="rw-ft"><div className={'rw-rep'+(c.note?' on':'')} role="status">{c.note}</div><div className="rw-fr">{c.selected&&<span className="rw-ctx on">第 {c.selected} 句<button aria-label="改整篇" onClick={()=>{c.selected=undefined;c.changed();}}>×</button></span>}<input className="rw-say" placeholder="接着说，比如开头再狠一点" aria-label="接着说" value={c.instruction} onChange={e=>{c.instruction=e.target.value;c.changed();}} onKeyDown={e=>{if(e.key==='Enter'&&c.instruction.trim())void c.run(()=>c.rewrite('continue',c.selected));}}/><button className="rw-send" disabled={c.busy||!c.instruction.trim()} onClick={()=>void c.run(()=>c.rewrite('continue',c.selected))}>接着说</button><span className="rw-stat">{c.lines.length} 句 · 约 {rangeLength(rewriteSeconds(c))}</span><button className="rw-go" disabled={c.busy||c.lines.some(l=>!l.text?.trim())} onClick={()=>void c.run(()=>c.submit())}>拿去出片</button></div><CloneDraftChoice c={c}/>{c.error&&<p role="alert" className="clone-error">{c.error}</p>}</div></section></div>}
  {c.modal==='desk'&&c.job&&<div className="mask on" onClick={close}><CloneDesk c={c} close={close}/></div>}
  {c.modal==='revise'&&<div className="mask on"><section className="sheet clone-revise" role="dialog" aria-label="换一版"><div className="shd"><h2>换一版</h2><button className="x" onClick={close}>×</button></div><div className="clone-more"><input className="in" aria-label="哪里不好" value={c.feedback} placeholder="哪里不好，一句话就行" onChange={e=>{c.feedback=e.target.value;c.changed();}}/></div><div className="sft"><small>旧的成片会留在「可以发」里</small><button className="bp" disabled={c.busy||!c.feedback.trim()} onClick={()=>void c.action(c.job,'revise')}>换一版</button></div></section></div>}
  {c.original&&<div className="mask on" onClick={()=>{c.original=undefined;c.changed();}}><section className="sheet clone-original" role="dialog" aria-label="看原片" onClick={e=>e.stopPropagation()}><div className="shd"><h2>{c.original.title}</h2><button className="x" onClick={()=>{c.original=undefined;c.changed();}}>×</button></div>{/douyin|weixin\.qq/.test(c.original.url)?<p><a href={c.original.url} target="_blank" rel="noreferrer">打开原片链接</a></p>:<ManagedVideo src={c.original.url} controls autoPlay/>}</section></div>}
  {c.preview&&<div className="clone-preview" aria-hidden>{c.preview.image?<StableImage src={c.preview.image} alt=""/>:<ManagedVideo src={c.preview.url} muted autoPlay onTimeUpdate={e=>{if(e.currentTarget.currentTime>=2)e.currentTarget.pause();}}/>}</div>}
  {c.notice&&<div className="toast clone-toast on" role="status"><b>{c.notice}</b><button onClick={()=>{c.notice='';c.changed();location.assign('/workspace');}}>去工作台看</button></div>}
 </div>;
}

function changes(lines:any[]){const grouped=new Map<string,{indexes:number[];original:string;text:string}>();for(const l of lines){if(l.original===l.text)continue;const [before,after]=changedWords(l.original,l.text),key=before+'\0'+after;const v=grouped.get(key)||{indexes:[] as number[],original:before,text:after};v.indexes.push(l.sourceLine||l.index);grouped.set(key,v);}return [...grouped.values()];}
const productionStages=['拆原片','写台词','出画面','合成','做好'];
function stageProgress(job:any,lastStage?:string){const p=job.progress||{},failed=job.status==='failed'||cloneBlocked(job),stage=failed?(p.failedStage||(productionStages.includes(p.stage)||p.stage==='等确认'?p.stage:undefined)||lastStage||'拆原片'):p.stage;
 const index=job.status==='queued'&&!job.startedAt?-1:productionStages.indexOf(stage==='等确认'?'写台词':stage),current=stage==='等确认'||job.status==='completed'?1:stage==='合成'?Math.min(1,Math.max(0,(p.currentShot||0)/Math.max(1,p.shotCount||0))):stage==='出画面'?Math.min(.95,Math.max(.08,(p.currentShot||0)/Math.max(1,p.shotCount||0))):.5;
 return {index,fraction:(at:number)=>at<index?1:at===index?current:0};
}
function CloneDesk({c,close}:{c:CloneController;close:()=>void}){const j=c.job,p=j.progress||{},shots=p.shots||[],lines=p.lines||[],diff=changes(lines),foreign=j.groupId!==c.user.groupId,canConfirm=j.userId!==c.user.id&&(c.user.role==='admin'||c.user.role==='leader'&&!foreign);const panel=useRef<HTMLElement>(null);useEffect(()=>{if(panel.current)deskFeedback(panel.current,p.stage,j.status);},[j.id,p.stage,j.status,p.currentShot]);const progress=stageProgress(j,c.lastStages.get(j.id)),shot=shots.find((s:any)=>s.index===c.shot),url=j.download?.burned?.url||j.download?.video?.url;
 return <section ref={panel} className="desk clone-desk" role="dialog" aria-modal="true" aria-label="出片台" data-stage={p.stage} onClick={e=>e.stopPropagation()}><button className="x clone-desk-close" aria-label="关闭出片台" onClick={close}>×</button><div className="dA"><div className={'player'+(url?' vid':'')}><StableImage src={p.coverUrl||j.sourceCoverUrl} alt="成片预览"/>{url&&<StableVideo src={url} controls poster={p.coverUrl}/>}<i className="scan"/><i className="wash"/></div><div><div className="dkh"><div><b>出片台</b><small>{j.sourceTitle} → <strong>{j.product||'流量'}</strong>{j.productPrice!=null?' · 到手价 '+j.productPrice+' 元':''} · {j.accountName||j.talent}</small></div><span key={j.status+':'+p.stage} className={'st4 clone-state '+(j.status==='completed'?'ok':j.status==='failed'?'bad':'')}><i/>{cloneStatus(j)}{p.stage==='出画面'&&<em>{p.currentShot}/{p.shotCount}</em>}</span></div><div className={'dots'+(j.status==='failed'||cloneBlocked(j)?' halt':'')}>{productionStages.map((stage,index)=><span className={progress.index===index?'c':''} key={stage}><b style={{transform:'scaleX('+progress.fraction(index)+')',transition:'transform .9s cubic-bezier(.45,0,.55,1)'}}/></span>)}</div><div className={'dotn'+(j.status==='failed'||cloneBlocked(j)?' halt':'')}>{productionStages.map((stage,index)=><span key={stage} className={progress.index===index?'c':''}>{stage}{stage==='出画面'&&p.shotCount?' '+p.currentShot+'/'+p.shotCount:''}</span>)}</div>
  {shots.length>0&&<><div className="trk"><label>原片</label><div className="tiles">{shots.slice(0,8).map((s:any)=><div className="tile shown" key={s.index}><StableImage src={s.originalFrameUrl} alt={'原片第 '+s.index+' 镜'}/><em>{s.index}</em></div>)}</div></div><p className="clone-original-count">原片拆成 {p.shotCount||shots.length} 个镜头，这里是前 {Math.min(8,shots.length)} 个</p><div className="trk"><label>新镜头</label><div className="tiles">{Array.from({length:p.shotCount||shots.length},(_,i)=>{const s=shots.find((s:any)=>s.index===i+1);return <div key={i} className={'clone-shot'}><div className={'tile '+(s?.frameUrl?'lit':j.status==='failed'?'fail':'ph')} onMouseEnter={()=>{if(s?.previewUrl){c.preview={url:s.previewUrl};c.changed();}}} onMouseLeave={()=>{c.preview=undefined;c.changed();}}><StableImage src={s?.frameUrl} alt={'新第 '+(i+1)+' 镜'}/><em>{i+1}</em></div>{s&&<button className="clone-prompt" aria-expanded={c.shot===s.index} onClick={()=>{c.shot=c.shot===s.index?undefined:s.index;c.changed();}}>看提示词</button>}</div>;})}</div></div></>}
  {shot&&<div className="clone-kit"><div><StableImage src={shot.originalFrameUrl} alt="原片截图"/><small>{shot.start.toFixed(1)}–{shot.end.toFixed(1)} 秒</small></div><div><button className="clone-kit-close" onClick={()=>{c.shot=undefined;c.changed();}}>×</button><h3>第 {shot.index} 镜 · {/^speaker/.test(shot.kit)?'口播':/^broll/.test(shot.kit)?'产品插入':'镜头'}</h3><b>{shot.kit.split('/')[0]}</b><p>Hypit 原文，只填台词和动作</p><div className="clone-kit-pills">{kitPills(shot.kit).map(([zh,en])=><span className="pill" key={en}>{zh}<small>{en}</small></span>)}</div><pre>{shot.prompt||'这一镜还没填提示词'}</pre></div></div>}
  {lines.length>0&&<><div className="d2h"><b>{j.mode==='rewrite'?'用你确认过的台词 · '+lines.length+' 句':(diff.length?'换了 '+lines.filter((l:any)=>l.original!==l.text).length+' 句'+(lines.some((l:any)=>l.original===l.text)?' · 其余 '+lines.filter((l:any)=>l.original===l.text).length+' 句原样':''):'台词照原片')}</b></div>{j.mode==='rewrite'?<div className="clone-confirmed">{lines.map((l:any)=><div key={l.index}><i>{String(l.sourceLine||l.index).padStart(2,'0')}</i>{l.text}</div>)}</div>:<div className="clone-changes">{diff.map((l,i)=><div key={i}><i>{l.indexes.join(' · ')}</i><span><s>{l.original}</s> → <b>{l.text||'删掉'}</b></span></div>)}</div>}</>}
  {j.priceWarning&&<p className="clone-wait-text" role="status">{j.priceWarning}</p>}
  {j.status==='awaiting_confirmation'&&<p className="clone-wait-text">{j.userId===c.user.id?'等组长或管理员点「照这个做」 · 你自己点不了':canConfirm?'台词写好了，请看过再点「照这个做」':'等组长或管理员点「照这个做」'}</p>}{j.failureReason&&<p className="clone-failure">{j.failureReason}</p>}{cloneBlocked(j)&&<p className="clone-failure">{blockedLine(j,c.user)}</p>}<div className="clone-desk-actions">{j.status==='awaiting_confirmation'&&canConfirm&&<button className="clone-confirm-button" onClick={()=>void c.action(j,'confirm-lines')} disabled={c.busy}>照这个做</button>}{canRetry(j,c.user)&&<button className="ow" onClick={()=>void c.action(j,'retry')} disabled={c.busy}>再做一次</button>}{j.status==='completed'&&canManage(j,c.user)&&<button className="ow" onClick={()=>{c.feedback='';c.modal='revise';c.changed();}}>换一版</button>}{cloneCancellable(j,c.user)&&<button className="ow" onClick={()=>void c.action(j,'cancel')} disabled={c.busy}>取消</button>}{foreign&&j.status==='completed'&&c.entry&&<button className="ow" onClick={()=>void c.open({type:'job',id:j.id},j)}>拿来用</button>}</div>{c.error&&<p role="alert">{c.error}</p>}</div></div></section>;
}

export function CloneJobs({working=false,mine=false,todo=false,queue}:{working?:boolean;mine?:boolean;todo?:boolean;queue?:boolean}){const c=useClone();if(!c.enabled||!c.entry&&!todo)return null;const data=(mine||working?c.mine:c.group).filter(j=>working?(queue===undefined?active(j)||j.status==='failed':queue?j.status==='queued':j.status!=='queued'&&(active(j)||j.status==='failed')):todo?['failed','awaiting_confirmation'].includes(j.status):true);return <div className="clone-ui clone-jobs"><div className="grow">{!working&&!mine&&!todo&&<><b>本组出片</b><div className="grp">{c.info.groups?.map((g:any)=><button key={g.id} className={c.groupId===g.id?'on':''} onClick={()=>void c.run(()=>c.chooseGroup(g.id))}>{g.name}</button>)}</div>{c.groupId!==c.user.groupId&&<span>只看 · 做好的可以拿来用</span>}</>}{todo&&<b>要处理 · <RollingNumber value={data.length}/></b>}{working&&!!data.length&&<b>{queue?'排队':'正在做'} · 复刻 <RollingNumber value={data.filter(j=>queue?j.status==='queued':j.status==='running').length}/></b>}</div><div className={working?'clone-working':'clone-rows'}>{data.map(j=>working?<CloneWorkingCard key={j.id} job={j} c={c} progress={stageProgress(j,c.lastStages.get(j.id))}/>:<article key={j.id} data-clone-job={j.id} className="clone-job"><StableImage src={j.sourceCoverUrl||j.progress?.coverUrl} alt="原片封面"/><div><b>{todo?(j.status==='failed'?'复刻没做成 · ':'等你看台词 · '):''}{(j.sourceTitle||'原片')+' → '+(j.product||'流量')+' · '+j.accountName}</b><p><span className="pill">{cloneStatus(j)}</span>{cloneBlocked(j)?' · '+blockedNote(j,c.user):j.status==='queued'?(j.queueAhead>0?' · 前面还有 '+j.queueAhead+' 条':''):j.status==='running'?' · '+j.progress?.stage+(j.progress?.stage==='出画面'?' '+j.progress.currentShot+'/'+j.progress.shotCount:''):j.failureReason||''}</p></div><div className="clone-row-actions"><button className="bs xs" onClick={()=>void c.run(()=>c.originalSource(j))}>看原片</button><button className="bs xs" onClick={()=>void c.run(()=>c.openDesk(j.id))}>{j.status==='completed'?'看成片':'看过程'}</button>{canRetry(j,c.user)&&<button className="bp xs" onClick={()=>void c.action(j,'retry')}>再做一次</button>}{j.groupId!==c.user.groupId&&j.status==='completed'&&<button className="bp xs" onClick={()=>void c.open({type:'job',id:j.id},j)}>拿来用</button>}</div></article>)}</div>{!data.length&&!working&&<p className="clone-empty">{todo?'这会儿没有要处理的复刻':'还没有复刻出片'}</p>}</div>;}

// The overview keeps one line when jobs need a look; the list itself lives on the 复刻出片 tab.
export function CloneTodoNotice({open}:{open:()=>void}){const c=useClone(),n=c.enabled?c.group.filter(j=>['failed','awaiting_confirmation'].includes(j.status)).length:0;if(!n)return null;return <button type="button" className="clone-ui clone-todo-notice" onClick={open}><b>复刻有 <RollingNumber value={n}/> 条要处理</b><span>去看</span></button>;}

export function CloneAdmin(){const c=useClone(),[status,setStatus]=useState<any>(),[monthly,setMonthly]=useState<any>(),[key,setKey]=useState(''),[workerName,setWorkerName]=useState('中枢出片员');const load=async()=>{const [s,m]=await Promise.all([api('/admin/producer/status'),api('/admin/producer/monthly')]);setStatus(s);setMonthly(m);};useEffect(()=>{if(c.enabled)void load().catch(e=>{c.error=e.message;c.changed();});},[c.enabled]);if(!c.enabled||c.user.role!=='admin')return null;const update=async(value:any)=>{await api('/admin/producer/settings',{method:'PUT',body:{...status.settings,...value}});await load();};return <section className="clone-ui clone-admin" aria-label="复刻出片"><div className="clone-admin-head"><h2>复刻出片</h2><CloneChoice compact label="筛选组" value={c.groupId} options={[{value:'',label:'全部组'},...c.info.groups.map((g:any)=>({value:g.id,label:g.name}))]} onChange={value=>void c.run(()=>c.chooseGroup(value))}/><button className="bs xs" onClick={()=>void c.run(load)}>刷新</button></div>{status&&<><div className="clone-settings"><label>同时做几条 <CloneChoice compact label="同时做几条" value={String(status.settings.concurrency)} options={Array.from({length:10},(_,i)=>({value:String(i+1),label:String(i+1)}))} onChange={value=>void c.run(()=>update({concurrency:Number(value)}))}/></label><label><button type="button" className="clone-switch" role="switch" aria-label="台词先确认" aria-checked={status.settings.confirmLines} onClick={()=>void c.run(()=>update({confirmLines:!status.settings.confirmLines}))}><i/></button> 台词先确认</label><span>队列里 {status.queue.filter((q:any)=>q.status==='queued').reduce((n:number,q:any)=>n+q.count,0)} 条</span></div>{status.needsAttention.map((n:any)=><div className="clone-admin-alert" key={n.key}><b>{n.title}</b><p>{n.sub}</p>{n.key.startsWith('producer-blocked:')&&<button className="ow" onClick={()=>void c.run(async()=>{await api('/admin/producer/jobs/'+n.key.split(':')[1]+'/unblock',{method:'POST',body:{}});await load();})}>解除</button>}</div>)}<div className="clone-workers">{status.workers.map((w:any)=><div key={w.id}><b>{w.name}</b><span>{w.revoked_at?'已收回':w.online?'在线':'离线'}</span><small>同时在做 {w.activeJobs} 条</small>{!w.revoked_at&&<button className="bs xs" onClick={()=>void c.run(async()=>{await api('/admin/producer/workers/'+w.id,{method:'DELETE'});await load();})}>收回钥匙</button>}</div>)}</div><div className="clone-key"><input className="in" aria-label="出片员名称" value={workerName} onChange={e=>setWorkerName(e.target.value)}/><button className="bp xs" disabled={c.busy||!workerName.trim()} onClick={()=>void c.run(async()=>{const result=await api<any>('/admin/producer/workers',{method:'POST',body:{name:workerName}});setKey(result.key);await load();})}>发出片员钥匙</button></div>{key&&<div className="clone-secret"><b>只显示这一次</b><input readOnly type="password" value={key} aria-label="一次性出片员钥匙"/><button className="bs xs" onClick={()=>{void navigator.clipboard.writeText(key);setKey('');}}>复制并收起</button><p>用 Read-Host -AsSecureString 读取，再 Export-Clixml 存到当前用户的 %LOCALAPPDATA%\HaomaiProducer\worker-key.xml；别放进任务单或配置。</p></div>}<div className="clone-report"><h3>本月按人</h3>{monthly?.byPerson.map((r:any)=><p key={r.id}>{r.name||c.group.find(j=>j.userId===r.id)?.userName||r.id} · {r.count} 条 · 估算 {r.estimatedPoints} 积分 · {time(r.elapsedMs/1000)} · 被别组拿用 {r.reusedByOtherGroups} 次</p>)}<h3>本月按组</h3>{monthly?.byGroup.map((r:any)=><p key={r.id}>{c.info.groups.find((g:any)=>g.id===r.id)?.name||r.id} · {r.count} 条 · 估算 {r.estimatedPoints} 积分 · {time(r.elapsedMs/1000)} · 被别组拿用 {r.reusedByOtherGroups} 次</p>)}</div><table><thead><tr><th>谁发的</th><th>原片</th><th>状态</th><th>积分</th><th>用时</th></tr></thead><tbody>{c.group.map(j=><tr key={j.id} onClick={()=>void c.run(()=>c.openDesk(j.id))}><td>{j.userName}</td><td>{j.sourceTitle}</td><td>{cloneStatus(j)}</td><td>{j.estimatedPoints??'待记'}</td><td>{time((j.elapsedMs||0)/1000)}</td></tr>)}</tbody></table></>}</section>;}

export function CloneGroups({change}:{change?:()=>Promise<unknown>}){const c=useClone();if(!c.entry)return null;return <div className="clone-ui clone-groups"><div className="grow"><div className="mini hot-group-switch" role="group" aria-label="切组">{c.info.groups.map((g:any)=><button type="button" disabled={c.busy} aria-pressed={c.groupId===g.id} key={g.id} className={c.groupId===g.id?'on':''} onClick={()=>void c.run(async()=>{await c.chooseGroup(g.id);await change?.();})}>{g.name}</button>)}</div>{c.groupId!==c.user.groupId&&<span>只看 · 可以一键复刻到自己组</span>}</div></div>;}
function cloneNavCount(v:any,other=0){if(!cloneUI.entry)return;const tab=v.memberNav?.find((item:any)=>item.id==='workbench');if(tab){tab.hasCount=true;tab.count=String(other+cloneUI.mine.filter(active).length);}}
export function cloneHotValues(h:any,v:any){const c=cloneUI,s=h.state,open=(id:string,data:any,write?:()=>void)=>{h.setState({sheet:null});h.bench.close();void c.open(id.startsWith('benchmark:')?{type:'benchmark',id:id.slice(10)}:{type:'video',id},data,write);};
 cloneNavCount(v,(c.workspace?.items||[]).filter((item:any)=>item.st==='make').length);
 if(c.entry&&c.mine.some(active))v.busyText=c.mine.filter(active).length+' 条正在做';
 v.asgGoText=v.asgGoText==='去仿写'?'去写文案':v.asgGoText;
 const benchClone=(item:any)=>open('benchmark:'+item.id,item,()=>void h.act(()=>h.openChat('benchmark:'+item.id)));h.bench.cloneSaved=c.entry?benchClone:undefined;
 if(c.entry){v.canCollectClone=true;v.collectImitateClass='bs';if(v.duplicate)v.cloneDuplicate=()=>benchClone(v.duplicate);}
 const pending=s.assigned.filter((a:any)=>!h.hasCards(a.id,s.chats));v.canCloneAsg=c.entry&&!!pending.length;v.asgClone=()=>open(pending[0].id,h.hotOf(pending[0].id),()=>void h.act(()=>h.openChat(pending[0].id)));
 for(const name of ['benchmarkCards','benchmarkAssignedCards'])for(const b of v[name]||[]){if(b.primary==='仿写')b.primary='写文案';const isBenchmark=h.bench.data.items.some((i:any)=>i.id===b.id)||h.bench.data.assigned.some((i:any)=>i.id===b.id);b.canClone=c.entry;b.clone=()=>open((isBenchmark?'benchmark:':'')+b.id,b,()=>void h.act(()=>h.openChat((isBenchmark?'benchmark:':'')+b.id)));}
 for(const b of v.hcards||[]){const id=b.id.slice(b.id.indexOf(':')+1);b.canClone=c.entry;b.clone=()=>open(id,h.hotOf(id),()=>void h.act(()=>h.openChat(id)));}
 if(v.hpv){v.hpv.canClone=c.entry;v.hpv.clone=()=>open(s.pvId,h.hotOf(s.pvId),()=>void h.act(()=>h.openChat(s.pvId)));}
 if(c.entry){v.hTabs.push(...[['clone','我的复刻',c.mine.length],['clone-group','本组出片',c.group.length]].map(([key,label,n])=>({label,n,sel:s.hTab===key,cls:s.hTab===key?'on':'',pick:()=>{h.setState({hTab:key});if(key==='clone-group')void c.run(()=>c.loadGroup(false));}})));v.cloneJobs=s.hTab==='clone'?<CloneJobs mine/>:s.hTab==='clone-group'?<CloneJobs/>:null;v.cloneGroups=<CloneGroups change={async()=>{await h.chooseScope(c.groupId===c.user.groupId?'group':'company');await h.load();}}/>;if(s.hTab==='hot'){v.hcards=v.hcards.filter((b:any)=>h.dto.hot.find((i:any)=>b.id.endsWith(i.id))?.groupId===c.groupId);v.noHot=!v.hcards.length;if(v.noHot&&h.dto.hot.length)v.hotEmptyText='当前范围的前 30 名里没有'+(s.hotKind==='traffic'?'流量视频':s.hotKind==='commerce'?'带货视频':'所选组的视频');}}
 return v;
}
export function cloneWorkspaceValues(w:any,v:any){
 const c=cloneUI,items=w.state.items;
 cloneNavCount(v,items.filter((i:any)=>i.st==='make').length);
 const jobs=c.entry?c.mine.filter(active).filter(j=>!items.some((i:any)=>i.makeJobId===j.id&&i.st==='make')):[];
 const queued=jobs.filter(j=>j.status==='queued').length,working=jobs.filter(j=>j.status==='running').length;
 for(const [label,n] of [['排队',queued],['正在做',working]] as const){
  const tab=v.tabs?.find((t:any)=>t.label===label);if(tab)tab.n+=n;
  const meta=v.metas?.find((m:any)=>m.label===label);if(meta)meta.n+=n;
 }
 if(jobs.length){
  const q=items.filter((i:any)=>editingItemTab(i)==='queued').length+queued;
  const n=items.filter((i:any)=>editingItemTab(i)==='make').length+working;
  const awaiting=items.filter((i:any)=>i.st==='make'&&i.editingQueueState==='awaiting_import').length;
  const review=jobs.filter(j=>j.status==='awaiting_confirmation').length;
  const text=[q?'排队 '+q+' 条':'',n?'正在做 '+n+' 条':'',awaiting?'待导入 '+awaiting+' 条':'',review?'等组长看 '+review+' 条':''].filter(Boolean).join(' · ');
  if(!w.state.run)v.busyText=text;
  v.figText=text;v.isBusy=true;v.logoCls='busy';v.rotCls='';v.pmMaking=n>0;
 }
 const category=w.state.tab==='queued';
 if(c.entry&&['make','queued'].includes(w.state.tab)&&c.mine.some(j=>category?j.status==='queued':j.status!=='queued'&&(active(j)||j.status==='failed')))v.noCards=false;
 v.cloneWorking=['make','queued'].includes(w.state.tab)?<CloneJobs working queue={category}/>:null;
 for(const b of v.cards||[]){const raw=items.find((i:any)=>i.id===b.id);b.noSubtitles=raw?.generatedOrigin==='clone'&&raw.subtitleBurned===false;}
 const raw=w.state.items.find((i:any)=>i.id===v.pv?.id);if(c.entry&&raw?.generatedOrigin==='clone'&&raw.makeJobId)v.cloneReadySource=<div className="clone-ready-source"><button className="link sm" onClick={()=>void c.run(async()=>{const j=await api('/make/jobs/'+raw.makeJobId);w.setState({sheet:null});await c.originalSource(j);})}>照哪条复刻的</button><button className="bs" onClick={()=>void c.run(async()=>{await c.openDesk(raw.makeJobId,false);w.setState({sheet:null});c.feedback='';c.modal='revise';c.changed();})}>换一版</button></div>;return v;
}

// A photo that still cannot be read is left out; with none, 仿写 goes on and the server just skips 认产品.
async function modelImages(urls:string[]){const read=await Promise.all(urls.map(url=>privateMedia(url).then(imageForModel).catch(()=>'')));return read.filter(v=>v&&v.length<=300000);}
async function imageForModel(url:string):Promise<string>{const img=new Image();if(new URL(url,location.href).origin!==location.origin)img.crossOrigin='anonymous';img.src=url;await img.decode();const canvas=document.createElement('canvas'),ratio=Math.min(1,512/Math.max(img.width,img.height));canvas.width=Math.max(1,Math.round(img.width*ratio));canvas.height=Math.max(1,Math.round(img.height*ratio));canvas.getContext('2d')!.drawImage(img,0,0,canvas.width,canvas.height);return canvas.toDataURL('image/jpeg',.72);}
function changedWords(a:string,b:string){const x=Array.from(a),y=Array.from(b);let i=0,j=0;while(i<x.length&&i<y.length&&x[i]===y[i])i++;while(j<x.length-i&&j<y.length-i&&x[x.length-j-1]===y[y.length-j-1])j++;return [x.slice(i,x.length-j).join(''),y.slice(i,y.length-j).join('')];}
const kitLabels:Record<string,string>={'strict-locked':'构图 锁死',locked:'构图 锁死',none:'运镜 不动','continuous-take':'剪辑 一镜到底','natural-explainer':'表演 自然讲解',natural:'手势 自然','product-beauty':'素材 产品特写','single-moment':'结构 一个瞬间','continuous-shot':'剪辑 一镜到底','reference-locked':'镜头 照原片',micro:'动作 微动','practical-real':'素材 真实生活',readable:'动作 看得清'};
function kitPills(kit:string){return kit.split(/[\s/,]+/).filter(k=>k&&!/^speaker-|^broll-/i.test(k)).map(k=>[kitLabels[k]||'档位',k]);}

// The approved v4 feedback, driven by real progress transitions (never a simulated timer).
function deskFeedback(panel:HTMLElement,stage:string,status:string){if(reduced())return;const pill=panel.querySelector('.st4'),player=panel.querySelector('.player');pill?.animate([{transform:'translateY(90%)',opacity:0},{transform:'none',opacity:1}],snap());if(stage==='拆原片')pill?.animate([{boxShadow:'0 0 0 0 rgba(241,240,235,.55)'},{boxShadow:'0 0 0 14px rgba(241,240,235,0)'}],{duration:700,easing:'cubic-bezier(.2,.8,.2,1)'});if(stage==='写台词'){const lines=panel.querySelector('.clone-changes,.clone-confirmed');if(lines){const sweep=document.createElement('span');sweep.className='sweepx';sweep.innerHTML='<i></i>';lines.append(sweep);sweep.style.opacity='1';void sweep.firstElementChild!.animate([{transform:'translateX(-100%)'},{transform:'translateX(440%)'}],{duration:700,easing:'cubic-bezier(.2,.8,.2,1)'}).finished.then(()=>sweep.remove());}}if(stage==='出画面'){pill?.querySelector('em')?.animate([{transform:'translateY(-7px)',opacity:.3},{transform:'none',opacity:1}],spring(420,17));}if(status==='failed'){for(const el of [pill,panel.querySelector('.tile.fail')])el?.animate([{transform:'translateX(0)'},{transform:'translateX(-5px)'},{transform:'translateX(5px)'},{transform:'translateX(-3px)'},{transform:'none'}],{duration:360,easing:'ease-out'});}if(status==='completed'&&player){const scan=player.querySelector('.scan'),wash=player.querySelector('.wash');scan?.animate([{opacity:1,transform:'translateY(0)'},{opacity:1,transform:'translateY('+player.clientHeight+'px)'},{opacity:0,transform:'translateY('+player.clientHeight+'px)'}],{duration:800,easing:'cubic-bezier(.65,0,.35,1)'});wash?.animate([{opacity:1,clipPath:'inset(0 0 100% 0)'},{opacity:.2,clipPath:'inset(0 0 0 0)'},{opacity:0}],{duration:1000});pill?.animate([{transform:'scale(1)'},{transform:'scale(1.16)'},{transform:'scale(1)'}],{duration:460,delay:380,easing:'cubic-bezier(.34,1.56,.64,1)'});player.animate([{boxShadow:'0 0 0 0 rgba(245,166,35,.6)'},{boxShadow:'0 0 0 22px rgba(245,166,35,0)'}],{duration:480,delay:640,easing:'cubic-bezier(.2,.8,.2,1)'});player.animate([{transform:'scale(1)'},{transform:'scale(1.03)',offset:.35},{transform:'scale(1)'}],{duration:480,delay:640,easing:'cubic-bezier(.2,.8,.2,1)'});panel.querySelectorAll('.clone-desk-actions button').forEach((b,i)=>b.animate([{transform:'translateY(12px)',opacity:0},{transform:'none',opacity:1}],{...soft(),delay:600+i*80}));}}
function RollingNumber({value}:{value:number}){const before=useRef(value),el=useRef<HTMLSpanElement>(null);useEffect(()=>{const last=before.current;before.current=value;if(!el.current||last===value||reduced())return;const track=el.current;track.innerHTML='<span>'+last+'</span><span>'+value+'</span>';void track.animate([{transform:'translateY(0)'},{transform:'translateY(-50%)'}],{...spring(420,17),fill:'forwards'}).finished.then(()=>{track.getAnimations().forEach(a=>a.cancel());track.textContent=String(value);});},[value]);return <span className="rn"><span className="rni" ref={el}>{value}</span></span>;}
