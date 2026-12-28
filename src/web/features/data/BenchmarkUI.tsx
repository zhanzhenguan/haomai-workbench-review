import {PollTimeoutNotice} from '../../utils/poll-timeout';
import {useClone,cloneUI} from '../clone/CloneEntry';
import {useEffect,useReducer,useRef,useState} from 'react';
import {api,copyText} from '../../utils/api';
import {nativeAuthBridge} from '../../utils/bridge';
import {Sheet} from '../../components/ui';
import type {CurrentUser} from '../../../shared/schema';
import type {BenchmarkSource,BenchmarkPrepare} from '../../../shared/workspace/benchmark';

const platform=(p:string)=>({wechat:'视频号',douyin:'抖音',file:'拖进来的'}[p]||p);
const fmt=(n:number)=>Number(n||0).toLocaleString('en-US');
// Built once: hot, extract and settings re-render every second, and every card formatted its dates
// with a brand-new formatter (most of a render's time on a 4x-slower computer).
const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
const day=(n:number)=>dayFormat.format(n);
const duration=(n:number)=>Number.isFinite(n)&&n>0?Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0'):'';
const emptyCover='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const empty={id:'',title:'',author:'',platform:'file',text:'',category:'',initialStats:{},currentStats:{},collectors:[],videos:[],unpublished:[],duration:0};
type Role='Hot'|'Extract'|'Leader'|'Admin'|'AdminSettings';
type Form={title:string;fields:{key:string;label:string;value:string;options?:string[]}[];save:(values:Record<string,string>)=>Promise<void>};
export class BenchmarkUI {
  changed=()=>{};say:(message:string)=>void=()=>{};
  state:any={tab:'lib',page:'overview',query:'',category:'',platform:'',days:30,sort:'new',scope:'company',modal:null,step:'input',mode:'link',rankSort:'imitations',rankPeriod:'month'};
  data:any={items:[],total:0,summary:{total:0,weekNew:0,mine:0,imitated:0},festivals:[],reminders:[],categories:[],assigned:[]};
  ranking:any[]=[];local:any={};detail:any=empty;source?:BenchmarkSource;duplicate:any=empty;batch:(BenchmarkPrepare&{error?:string})[]=[];
  form?:Form;working=false;loaded=false;stopped=false;private poll:any;private searchTimer:any;private localTimer:any;private unlisten?:()=>void;private request=0;private collecting=0;private generation=0;private downloading=new Set<string>();
  imitate?:(id:string)=>Promise<void>;withoutLink?:()=>void;selectTab?:(tab:string)=>void;onPage?:(page:string)=>void;
  assign?:(item:any)=>void;
  onLibraryChange?:()=>Promise<void>;
  constructor(readonly role:Role,readonly user:any){}
  set(patch:any){Object.assign(this.state,patch);this.changed();}
  run(work:()=>Promise<unknown>){return ()=>{void work().catch(e=>{if(!this.stopped)this.say(e.message||'这次没做成，再试一次');});};}
  host(){const b=nativeAuthBridge()?.benchmark;if(!b)throw Error('请在好麦里打开');return b;}
  private async images(items:any[]){for(const b of items)b.image=b.coverUrl||'';return items;}
  private keydown=(e:KeyboardEvent)=>{if(e.key==='Escape'){if(this.form){this.form=undefined;this.changed();}else this.close();}};
  private scroll=()=>{if(this.role==='AdminSettings'||this.state.modal||this.state.tab!=='lib')return;if(window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-500&&this.data.nextCursor!=null&&this.loaded&&!this.working)void this.more();};
  async start(){
    const generation=++this.generation;
    this.stopped=false;
    window.addEventListener('keydown',this.keydown);
    window.addEventListener('scroll',this.scroll,{passive:true});
    if(['Hot','Extract'].includes(this.role))this.unlisten=nativeAuthBridge()?.onEvent?.(e=>{if(e.type==='extract_updated'){clearTimeout(this.localTimer);this.localTimer=setTimeout(()=>{void nativeAuthBridge()?.benchmark?.local().then(local=>{if(generation===this.generation){this.local=local;this.changed();}}).catch(()=>{});},100);}});
    await this.load().catch(e=>{if(generation===this.generation)this.say(e.message);});
    if(generation!==this.generation)return;
    this.poll=setInterval(this.pollOnce,30000);
    document.addEventListener('visibilitychange',this.pollOnce);
  }
  // 11-09: like the workbench, no polling while 好麦 is minimized or hidden; one refresh when it comes back.
  private pollOnce=()=>{if(!document.hidden&&!this.stopped&&!this.working&&!this.state.modal&&!this.form)void this.load(20000).then(()=>this.timeoutNotice.success()).catch(e=>this.timeoutNotice.failure(e,m=>this.say(m)));};
  stop(){this.stopped=true;this.generation++;this.request++;this.collecting++;clearTimeout(this.searchTimer);clearTimeout(this.localTimer);clearInterval(this.poll);document.removeEventListener('visibilitychange',this.pollOnce);this.unlisten?.();window.removeEventListener('keydown',this.keydown);window.removeEventListener('scroll',this.scroll);}
  close(){this.collecting++;this.set({modal:null,festivalId:null,editProduct:false,editText:false});}
  params(cursor=0){const s=this.state;return new URLSearchParams({q:s.query,days:String(s.days),sort:s.sort,scope:this.role==='Admin'?'company':s.scope,cursor:String(cursor),...(s.category?{category:s.category}:{}),...(s.platform?{platform:s.platform}:{}),...(s.festivalFilter?{festival:s.festivalFilter}:{})});}
  private timeoutNotice=new PollTimeoutNotice();
  async load(timeoutMs?:number){
    if(this.role==='AdminSettings'){const data=await api('/admin/festivals',{timeoutMs});if(!this.stopped){this.data={...this.data,...data};this.loaded=true;this.changed();}return;}
    const id=++this.request,[data,ranking,local]=await Promise.all([api('/benchmarks?'+this.params(),{timeoutMs}),api('/benchmarks/ranking?period='+this.state.rankPeriod+'&sort='+this.state.rankSort,{timeoutMs}),['Hot','Extract'].includes(this.role)?nativeAuthBridge()?.benchmark?.local().catch(()=>({})):Promise.resolve({})]);
    await this.images([...data.items,...data.assigned]);if(this.stopped||id!==this.request)return;this.data=data;this.ranking=ranking.items;this.local=local||{};this.loaded=true;this.changed();
  }
  async more(){if(this.role==='AdminSettings'||this.working||this.data.nextCursor==null)return;this.working=true;const id=this.request;try{const d=await api('/benchmarks?'+this.params(this.data.nextCursor));await this.images(d.items);if(id===this.request&&!this.stopped){this.data={...d,items:[...this.data.items,...d.items]};this.changed();}}finally{this.working=false;}}
  filter(patch:any){this.set(patch);clearTimeout(this.searchTimer);this.searchTimer=setTimeout(()=>void this.load().catch(e=>this.say(e.message)),patch.query!==undefined?250:0);}
  async open(id:string){const item=await api('/benchmarks/'+id);await this.images([item]);this.detail=item;this.set({modal:'detail',editProduct:false,editText:false});void this.preview(id);}
  async preview(id:string){
    if(this.detail.id!==id||this.detail.previewBusy)return;this.detail.previewBusy=true;this.detail.previewMessage='正在准备预览…';this.changed();
    try{let result=await api('/benchmarks/'+id+'/preview');const bridge=nativeAuthBridge(),host=bridge?.benchmark;
      const member=['Hot','Extract'].includes(this.role);if(result.state==='missing'&&member&&bridge?.capabilities?.benchmarkPreview===1&&host?.preview)result=await host.preview({id});
      if(this.stopped||this.detail.id!==id)return;this.detail.previewUrl=result.state==='ready'?result.url:'';
      this.detail.previewMessage=result.message||(result.state==='disabled'?'共享预览还没开启':result.state==='missing'?(member?'还没有共享预览，请用新版好麦点开这条；本机视频请先收的同事补收':'还没有共享预览，组员在好麦里点开这条就会补上'):'');
    }catch(e){if(this.detail.id===id)this.detail.previewMessage=(e as Error).message||'预览没准备好，请重试';}
    finally{if(this.detail.id===id){this.detail.previewBusy=false;this.changed();}}
  }
  // Set by the 复刻 entry on pages that offer it; called with the saved item after 收好，一键复刻.
  cloneSaved?:(item:any)=>void;
  async use(id:string){this.close();if(this.imitate)await this.imitate(id);else this.say('请在好麦里打开这条对标仿写');}
  async origin(item:any){if(!item.shareUrl)throw Error('这条没有原链接');const host=nativeAuthBridge()?.benchmark;if(host)await host.open({id:item.id});else window.open(item.shareUrl,'_blank','noopener,noreferrer');}
  async download(item:any){const local=this.local[item.id];if(local?.status==='done'&&local.videoUrl){await this.open(item.id);return;}if(this.downloading.has(item.id))return;this.downloading.add(item.id);this.changed();try{await this.host().download({id:item.id});this.local=await this.host().local();this.say('已交给视频提取，下载进度会显示在卡片上');}finally{this.downloading.delete(item.id);this.changed();}}
  async remove(item:any){this.form={title:item.deleteLabel+'这条对标',fields:[],save:async()=>{await api('/benchmarks/'+item.id,{method:'DELETE'});await this.onLibraryChange?.();this.close();await this.load();this.say('已处理');}};this.changed();}
  async patch(item:any,body:any){const next=await api('/benchmarks/'+item.id,{method:'PATCH',body});await this.onLibraryChange?.();await this.images([next]);this.detail=next;await this.load();this.set({editProduct:false,editText:false});this.say('存好了');}
  productForm(save:(name:string)=>Promise<void>){this.form={title:'产品品类',fields:[{key:'category',label:'品类（不带牌子）',value:''}],save:async v=>{const name=v.category.trim();if(!name)throw Error('先填产品品类');await save(name);}};this.changed();}
  openCollect(){this.source=undefined;this.set({modal:'collect',step:'input',mode:'link',link:'',fix:false,fromExtract:false});}
  async prepare(input:{link?:string;files?:File[];extractId?:string}){
    const epoch=++this.collecting;this.set({modal:'collect',step:'busy',fromExtract:!!input.extractId});
    try{const result:BenchmarkPrepare=await this.host().prepare(input);if(this.stopped||epoch!==this.collecting)return;
      if(result.duplicate){await this.onLibraryChange?.();this.duplicate=result.item!;await this.images([this.duplicate]);this.set({step:'duplicate'});await this.load();}
      else{this.source=result.source;const image=this.source?.coverUrl||'';this.set({step:'result',sourceImage:image,fix:false,suggestedCategory:result.suggestedCategory||''});}
    }catch(e){if(epoch===this.collecting){this.set({step:'input'});throw e;}}
  }
  chooseFile(){
    const input=document.createElement('input');
    input.type='file';
    input.accept='video/*';
    input.hidden=true;
    input.oncancel=()=>input.remove();
    input.onchange=()=>{
      const files=Array.from(input.files||[]);
      input.remove();
      if(files.length)this.run(()=>this.prepare({files}))();
    };
    // 好麦在 window 的捕获阶段登记用户选的 File，打开选择框前就要挂到页面。
    document.body.append(input);
    try{input.click();}catch(error){input.remove();throw error;}
  }
  async save(next:boolean|'clone'=false){if(this.working||!this.source?.category.trim()||!this.source.text.trim())return;this.working=true;this.changed();try{const image=this.source.coverUrl||'',result=await this.host().save(this.source);await this.onLibraryChange?.();await this.load();this.close();this.say(result.previewMessage||(result.duplicate?'库里已有，已经记上你也收了':'收好了'));if(next==='clone'&&this.cloneSaved)this.cloneSaved({...result.item,img:result.item.image||image});else if(next)await this.use(result.item.id);}finally{this.working=false;this.changed();}}
  async prepareBatch(ids:string[]){if(!ids.length)throw Error('先勾选口播认出来的视频');const epoch=++this.collecting;this.batch=[];this.set({modal:'batch',batchBusy:true});
    for(const id of ids){try{const result=await this.host().prepare({extractId:id});if(result.duplicate)await this.onLibraryChange?.();if(result.item)await this.images([result.item]);if(this.stopped||epoch!==this.collecting)return;this.batch.push(result);}catch(e){if(this.stopped||epoch!==this.collecting)return;this.batch.push({duplicate:false,error:(e as Error).message});}this.changed();}this.set({batchBusy:false});}
  async saveBatch(){if(this.working)return;this.working=true;this.changed();try{for(const row of this.batch)if(row.source&&!row.item){const result=await this.host().save(row.source);await this.onLibraryChange?.();row.item=result.item;row.duplicate=result.duplicate;this.changed();}this.close();await this.load();this.say('全收好了');}finally{this.working=false;this.changed();}}
  async festivalPatch(item:any,body:any){await api('/admin/festivals/'+item.id,{method:'PATCH',body});await this.load();}
  addFestival(){this.form={title:'加一个节日',fields:[{key:'name',label:'节日名称',value:''},{key:'calendar',label:'每年怎么算',value:'公历',options:['公历','农历','第几个星期几']},{key:'month',label:'月份（1–12）',value:'1'},{key:'date',label:'日期（按星期时填1–5，表示第几个）',value:'1'},{key:'weekday',label:'星期（0是周日，1是周一）',value:'1'},{key:'kind',label:'类型',value:'节日',options:['节日','传统节日','电商节','健康日']},{key:'theme',label:'能借什么说',value:''},{key:'products',label:'适合的产品品类（最多4个，用顿号分开）',value:''}],save:async v=>{const m=Number(v.month),date=Number(v.date),w=Number(v.weekday),rule=v.calendar==='农历'?`lunar:${m}-${date}`:v.calendar==='第几个星期几'?`nth:${m}-${date}-${w}`:`fixed:${m}-${date}`;await api('/admin/festivals',{method:'POST',body:{name:v.name,kind:v.kind,rule,theme:v.theme,products:v.products.split(/[、,，]/).map(p=>p.trim()).filter(Boolean)}});await this.load();this.say('加好了');}};this.changed();}
  private shape(item:any){
    const s=item.currentStats||{},initial=item.initialStats||{},val=(key:string)=>s[key]?.raw??initial[key]?.raw,local=this.local[item.id],member=['Hot','Extract'].includes(this.role),leader=this.role==='Leader',admin=this.role==='Admin';
    const shares=val('shares'),tag=item.platform==='file'?'拖进来的':shares!==undefined?'转发 '+shares:'未拿到转发数';
    const active=this.downloading.has(item.id)||local&&['queued','downloading','transcribing','verify'].includes(local.status);
    const stat=(stats:any)=>({l:stats?.likes?.raw??'—',s:stats?.shares?.raw??'—',f:stats?.favorites?.raw??'—',c:stats?.comments?.raw??'—'});
    return {...item,img:item.image||'',vid:item.previewUrl||local?.videoUrl||'',localReady:!!item.previewUrl||local?.status==='done'&&!!local.videoUrl,remoteOnly:!(item.previewUrl||local?.status==='done'&&local.videoUrl),previewMessage:item.previewMessage||'还没有共享预览',previewBusy:!!item.previewBusy,renew:async()=>{await this.preview(item.id);return this.detail.id===item.id?this.detail.previewUrl||'':'';},hasShare:!!item.shareUrl,copyLink:this.run(async()=>{await copyText(item.shareUrl);this.say('链接复制好了');}),authorLine:[item.author,platform(item.platform)].filter(Boolean).join(' · '),plat:platform(item.platform),product:item.category,productLabel:item.category||(item.collected?'还没选产品':'没认出产品'),productClass:item.category?'':'line noprod',many:item.collectorCount>1,cnt:item.collectorCount||1,statTag:item.platform==='file'?tag:platform(item.platform)+' · '+tag,mobileStatTag:tag,dur:duration(item.duration||0),by:item.firstUser,grp:item.firstGroup,when:item.createdAt?day(item.createdAt).slice(5):'',imit:item.imitations||0,useLabel:item.hits?'仿出 '+item.hits+' 条爆款':item.imitations?'仿写过 '+item.imitations+' 次':'',assigned:this.data.assigned.some((b:any)=>b.id===item.id),open:this.run(()=>this.open(item.id)),canClone:cloneUI.entry,clone:()=>{this.close();void cloneUI.open({type:'benchmark',id:item.id},item,()=>void this.use(item.id));},primary:leader?'派人仿写':admin?'改产品':'写文案',secondary:leader?(item.shareUrl?'打开原视频':'没有原链接'):admin?'删掉':active?'下载中'+(local?.progress!==undefined?' '+Math.round(local.progress)+'%':''):local?.videoUrl?'打开':'下载',act:()=>{if(leader)this.assign?.(item);else if(admin)void this.open(item.id).then(()=>this.set({editProduct:true}));else this.run(()=>this.use(item.id))();},second:this.run(()=>admin?this.remove(item):leader?this.origin(item):this.download(item)),hasStats:Object.keys(initial).length>0,st:stat(initial),current:item.platform==='wechat'&&item.refreshStatus!=='once'?stat(s):null,statsNote:item.platform==='file'?'拖进来的视频没有原链接，没有点赞转发这些数。':item.platform==='wechat'&&item.refreshStatus!=='once'?(item.refreshStatus==='missed'?'没刷到，保留上次的数 · ':'')+'收进来30天内每3天更新一次'+(item.refreshAt?' · '+day(item.refreshAt)+' 更新':''):'只记收的时候的数',collectorLine:(item.collectors||[]).length?(item.collectors||[]).map((c:any,k:number)=>c.name+'（'+(c.groupName||'')+'）'+day(c.collectedAt).slice(5)+(k===0?' 先收':' 也收了')).join(' · '):[item.firstUser,item.firstGroup,item.createdAt?day(item.createdAt).slice(5):''].filter(Boolean).join(' · '),canDelete:item.canDelete,deleteLabel:item.deleteLabel||'删掉',canEdit:!!item.canEdit,done:[...(item.videos||[]).map((v:any)=>({p:v.name+' → '+(v.displayName||v.title||v.product),a:v.status==='published'?v.account+' · '+day(v.published_at).slice(5)+' 发':'写好了，还没发',n:v.status==='published'?'播放 '+fmt(v.plays):'',cls:v.hot?'gink':''})),...(item.unpublished||[]).map((c:any)=>({p:c.name||'仿写 → '+c.product,a:'写好了，还没发',n:'',cls:''}))]};
  }
  values():any{
    const s=this.state,d=this.data,source=this.source,member=['Hot','Extract'].includes(this.role),leader=this.role==='Leader',admin=this.role==='Admin',products=[...new Set<string>([...d.categories.map((c:any)=>c.name),...Object.keys(d.categoryCounts||{})])].filter(Boolean),raw=this.detail||empty,detail=this.shape(raw),festival=d.festivals.find((f:any)=>f.id===s.festivalId)||{products:[]};
    const choose=(name:string)=>{if(this.source){this.source={...this.source,category:name,categorySource:'person'};this.set({fix:false});}};
    const ranks=this.ranking.map((r:any,k:number)=>({place:k+1,cls:k===0?'first':'',n:r.name,g:r.group,im:r.imitations,v:r.published,h:r.hits,p:fmt(r.plays)}));
    const festivalUse=(f:any)=>{this.set({page:'hot',tab:'lib',festivalId:null});this.onPage?.('hot');this.selectTab?.('lib');this.filter({festivalFilter:f.id});};
    const filterOptions=[['category','产品',['',...products]],['platform','平台',['','wechat','douyin','file']],['days','时间',[7,30,0]],['sort','排序',['new','shares','imitations','hits']]] as const;
    const label=(key:string,v:any)=>key==='platform'?(v?platform(v):'全部'):key==='days'?(v?'近 '+v+' 天':'全部'):key==='sort'?({new:'最新收的',shares:'转发最多',imitations:'被仿写最多',hits:'仿出爆款的'} as any)[v]:v||'全部';
    const result={...(source||{}),img:s.sourceImage||'',product:source?.category||'',plat:platform(source?.platform||'file'),dur:duration(source?.duration||0),stats:source?.platform==='file'?'拖进来的视频没有点赞转发这些数':Object.keys(source?.stats||{}).length?'收的时候：'+Object.entries(source?.stats||{}).map(([k,v])=>({likes:'点赞',shares:'转发',favorites:'收藏',comments:'评论'} as any)[k]+' '+v).join(' · '):'这次没有拿到点赞转发这些数'};
    return {
      festivalRows:this.role==='AdminSettings'?d.items.map((f:any)=>({...f,date:(Number(f.date.slice(0,4))>Number(day(Date.now()).slice(0,4))?'明年的 ':'')+f.date.slice(5),products:f.products.map((name:string)=>({name})),hasProducts:!!f.products.length,noProducts:!f.products.length,source:({seed:'默认的',ai:'AI 配的',admin:'你改的'} as any)[f.source],on:f.remind,onClass:f.remind?'on':'',editing:s.editFestival===f.id,editProducts:()=>this.set({editFestival:s.editFestival===f.id?null:f.id}),choices:products.map((name:string)=>({name,cls:f.products.includes(name)?'on':'',pick:this.run(()=>this.festivalPatch(f,{products:f.products.includes(name)?f.products.filter((p:string)=>p!==name):[...f.products,name].slice(-4)}))})),otherProduct:()=>this.productForm(name=>this.festivalPatch(f,{products:[...f.products,name].slice(-4)})),changeLead:this.run(()=>this.festivalPatch(f,{lead:[3,5,7,10,14][([3,5,7,10,14].indexOf(f.lead)+1)%5]})),toggle:this.run(()=>this.festivalPatch(f,{remind:!f.remind})),canDelete:!f.builtin,remove:this.run(async()=>{await api('/admin/festivals/'+f.id,{method:'DELETE'});await this.load();})})):[],rematchFestivalProducts:this.run(async()=>{await api('/admin/festivals/rematch',{method:'POST',body:{}});this.say('已安排重新配产品，你改过的不动');}),addFestival:()=>this.addFestival(),
      closeAll:()=>this.close(),stopProp:(e:any)=>e.stopPropagation(),benchmarkCoverError:(e:any)=>{const image=e.currentTarget as HTMLImageElement;if(image.getAttribute('src')!==emptyCover)image.src=emptyCover;},benchmarkTotal:fmt(d.summary?.total||0),benchmarkCanCollect:member,benchmarkCanUseFestival:!admin,benchmarkShowPrimary:!admin,benchmarkHasScopes:!admin,
      festivalStrip:d.festivals.map((f:any)=>({...f,cls:(f.soon?'soon ':'')+(s.festivalId===f.id?'open':''),open:()=>this.set({festivalId:s.festivalId===f.id?null:f.id})})),festivalOpen:!!s.festivalId,festival:{...festival,date:festival.date?festival.date.slice(5).replace('-','月')+'日 · 周'+'日一二三四五六'[festival.weekday]:'',products:festival.products.map((name:string)=>({name}))},useFestival:()=>festivalUse(festival),
      festivalFilter:!!s.festivalFilter,festivalFilterLabel:(d.festivals.find((f:any)=>f.id===s.festivalFilter)?.name||'节日')+'适合的产品',clearFestivalFilter:()=>this.filter({festivalFilter:null}),
      festivalReminders:d.reminders.map((f:any)=>({id:f.id,key:'festival:'+f.id,pmState:f.count+':'+f.left,title:f.name+'还有 '+f.left+' 天，该备片了',products:'适合：'+f.products.join('、')+' · 对标库里有 '+f.count+' 条',open:()=>festivalUse(f)})),
      benchmarkCards:d.items.map((b:any)=>this.shape(b)),benchmarkAssignedCards:d.assigned.map((b:any)=>this.shape(b)),benchmarkEmpty:!d.items.length,benchmarkQuery:s.query,setBenchmarkQuery:(e:any)=>this.filter({query:e.target.value}),benchmarkScopes:(leader?[['company','全公司'],['group','本组收的']]:[['company','全公司'],['group','本组收的'],['mine','我收的']]).map(([value,text])=>({label:text,cls:s.scope===value?'on':'',pick:()=>this.filter({scope:value})})),
      benchmarkFilters:filterOptions.map(([key,text,options])=>({label:text,value:label(key,s[key]),expanded:s.dropdown===key,open:()=>this.set({dropdown:s.dropdown===key?null:key}),options:options.map(value=>({label:label(key,value)+(key==='category'&&value?'（'+(d.categoryCounts?.[value]||0)+'）':''),cls:s[key]===value?'on':'',pick:()=>{this.set({dropdown:null});this.filter({[key]:value});}}))})),
      benchmarkMore:d.nextCursor!==null&&d.nextCursor!==undefined,loadMoreBenchmarks:this.run(()=>this.more()),benchmarkTopRank:ranks.slice(0,3),benchmarkRank:ranks,openBenchmarkRank:()=>this.set({modal:'rank'}),isBenchmarkRank:s.modal==='rank',rankImitateClass:s.rankSort==='imitations'?'on':'',rankPlaysClass:s.rankSort==='plays'?'on':'',rankByImitate:()=>this.filter({rankSort:'imitations'}),rankByPlays:()=>this.filter({rankSort:'plays'}),rankPeriods:[['month','本月'],['week','近7天'],['all','全部']].map(([value,text])=>({label:text,cls:s.rankPeriod===value?'on':'',pick:()=>this.filter({rankPeriod:value})})),
      isBenchmarkDetail:s.modal==='detail'&&!this.form,benchmarkDetail:detail,benchmarkEditingProduct:!!s.editProduct&&raw.canEdit,editBenchmarkProduct:()=>this.set({editProduct:!s.editProduct}),benchmarkProductChoices:products.map((name:string)=>({name,cls:raw.category===name?'on':'',pick:this.run(()=>this.patch(raw,{category:name}))})),benchmarkOtherProduct:()=>this.productForm(name=>this.patch(raw,{category:name})),benchmarkEditingText:!!s.editText&&raw.canEdit,benchmarkReadingText:!s.editText,editBenchmarkText:()=>this.set({editText:!s.editText,text:raw.text}),benchmarkText:s.text??raw.text,setBenchmarkText:(e:any)=>this.set({text:e.target.value}),saveBenchmarkText:this.run(()=>this.patch(raw,{text:s.text})),copyBenchmarkText:this.run(async()=>{await copyText(raw.text);this.say('文案复制好了');}),openBenchmarkOrigin:this.run(()=>this.origin(raw)),removeBenchmark:this.run(()=>this.remove(raw)),
      openCollect:()=>this.openCollect(),isCollect:s.modal==='collect'&&!this.form,collectTitle:s.step==='duplicate'?'这条库里已经有了':'收进对标库',collectSubtitle:s.step==='duplicate'?'不用再收，已经记上你也收了。':s.fromExtract?'从提取台收：视频不用再下，口播已经认好了。':'别处看到的爆款收进来，全公司都能看到、拿去仿写。同一条有人收过，就记上你也收了。',collectInput:s.step==='input',collectBusy:s.step==='busy',collectResultStep:s.step==='result',collectDuplicate:s.step==='duplicate',collectIsLink:s.mode==='link',collectIsFile:s.mode==='file',collectLinkClass:s.mode==='link'?'on':'',collectFileClass:s.mode==='file'?'on':'',collectLinkMode:()=>this.set({mode:'link'}),collectFileMode:()=>this.set({mode:'file'}),collectLink:s.link||'',setCollectLink:(e:any)=>this.set({link:e.target.value}),beginCollect:this.run(()=>this.prepare({link:s.link})),collectFile:()=>this.chooseFile(),dropCollect:(e:any)=>{e.preventDefault();this.run(()=>this.prepare({files:[...e.dataTransfer.files]}))();},allowCollectDrop:(e:any)=>e.preventDefault(),
      collectResult:result,collectHasProduct:!!source?.category&&!s.fix,collectNeedsProduct:!source?.category,collectShowProducts:!source?.category||s.fix,changeCollectProduct:()=>this.set({fix:true}),collectProductChoices:products.map((name:string)=>({name,cls:(source?.category||s.suggestedCategory)===name?'on':'',pick:()=>choose(name)})),collectOtherProduct:()=>this.productForm(async name=>choose(name)),setCollectText:(e:any)=>{if(this.source)this.source={...this.source,text:e.target.value};this.changed();},collectWhy:source?.why||'',setCollectWhy:(e:any)=>{if(this.source)this.source={...this.source,why:e.target.value};this.changed();},collectDisabled:!source?.category.trim()||!source?.text.trim()||this.working,collectSaveHint:source?.category?'':'先选一下产品才能收',saveCollect:this.run(()=>this.save()),saveCollectAndImitate:this.run(()=>this.save(true)),saveCollectAndClone:this.run(()=>this.save('clone')),canCollectClone:false,collectImitateClass:'bp sm',cloneDuplicate:()=>{},duplicate:this.shape(this.duplicate),viewDuplicate:this.run(()=>this.open(this.duplicate.id)),imitateDuplicate:this.run(()=>this.use(this.duplicate.id)),collectWithoutLink:()=>{this.close();this.withoutLink?.();},
      isBenchmarkBatch:s.modal==='batch'&&!this.form,benchmarkBatchCount:this.batch.length,benchmarkBatchRows:this.batch.map((row,i)=>({img:row.item?.image||row.source?.coverUrl||'',title:row.error||row.item?.title||row.source?.title,author:row.item?.author||row.source?.author,plat:platform(row.item?.platform||row.source?.platform||'file'),product:row.duplicate?'已在库，记上你也收了':row.source?.category||'',button:row.source?.category?'改':'选产品',editing:s.batchEdit===i,edit:()=>this.set({batchEdit:s.batchEdit===i?null:i}),products:[...products.map((name:string)=>({name,cls:(row.source?.category||row.suggestedCategory)===name?'on':'',pick:()=>{if(row.source)row.source={...row.source,category:name,categorySource:'person'};this.set({batchEdit:null});}})),{name:'别的…',pick:()=>this.productForm(async name=>{if(row.source)row.source={...row.source,category:name,categorySource:'person'};this.set({batchEdit:null});})}]})),benchmarkBatchDisabled:this.working||s.batchBusy||!this.batch.length||this.batch.some(r=>r.error||!r.duplicate&&!r.source?.category),benchmarkBatchHint:s.batchBusy?'正在认产品…':this.batch.some(r=>r.error)?'有没取到的，关闭后单独重试':this.batch.some(r=>!r.duplicate&&!r.source?.category)?'有没认出产品的，选好才能收':'库里已经有的，会记上你也收了',saveBenchmarkBatch:this.run(()=>this.saveBatch()),
      benchmarkLibraryTab:s.tab==='lib',benchmarkOriginalHotTab:s.tab==='hot',benchmarkLibraryClass:s.tab==='lib'?'on':'',benchmarkOriginalClass:s.tab==='hot'?'on':'',showBenchmarkLibrary:()=>this.set({tab:'lib'}),showOriginalHot:()=>this.set({tab:'hot'}),
    };
  }
}
export function useBenchmarks(role:Role,user:any,say:(s:string)=>void,enabled=true){const [,render]=useReducer(n=>n+1,0),ref=useRef<BenchmarkUI>();ref.current||=new BenchmarkUI(role,user);const ui=ref.current;ui.changed=render;ui.say=say;useEffect(()=>{if(!enabled)return;void ui.start();return()=>ui.stop();},[ui,enabled]);return ui;}
export function BenchmarkLayer({ui}:{ui:BenchmarkUI}){const form=ui.form;if(!form)return null;return <Sheet title={form.title} onClose={()=>{ui.form=undefined;ui.changed();}} footer={<button className="bp sm" disabled={ui.working} onClick={ui.run(async()=>{ui.working=true;ui.changed();try{await form.save(Object.fromEntries(form.fields.map(f=>[f.key,f.value])));ui.form=undefined;ui.changed();}finally{ui.working=false;ui.changed();}})}>确认</button>}>{form.fields.length?form.fields.map(f=><label className="lab" key={f.key}>{f.label}{f.options?<select className="in" value={f.value} onChange={e=>{f.value=e.target.value;ui.changed();}}>{f.options.map(value=><option key={value}>{value}</option>)}</select>:<input className="in" value={f.value} onChange={e=>{f.value=e.target.value;ui.changed();}}/>}</label>):<p>处理后可在已有仿写对话中继续使用原文。</p>}</Sheet>;}

export function FestivalPanel({user,onCalendarChanged}:{user:CurrentUser;onCalendarChanged:()=>void}){
  const [message,setMessage]=useState('');
  const ui=useBenchmarks('AdminSettings',user,setMessage);
  const v=ui.values();
  const known=useRef<string>();
  useEffect(()=>{
    if(!ui.loaded)return;
    const signature=JSON.stringify(ui.data.items.map((row:{id:string;name:string;rule:string;kind:string})=>[row.id,row.name,row.rule,row.kind]));
    if(known.current!==undefined&&known.current!==signature)onCalendarChanged();
    known.current=signature;
  },[ui.loaded,ui.data.items,onCalendarChanged]);
  return <>
    <header className="panel-head"><h2 id="calendar-festivals-heading">节日日历</h2><div className="g2-tags">
      <button className="g2-button" type="button" onClick={v.rematchFestivalProducts}>让 AI 重新配产品</button>
      <button className="g2-button primary" type="button" onClick={v.addFestival}>+ 加一个节日</button>
    </div></header>
    {message&&<p className="g2-state" role="status">{message}</p>}
    {!ui.loaded?<p className="g2-state" role="status">正在读取节日…</p>:<div className="table-wrap festival-table"><table className="data-table">
      <thead><tr><th>节日</th><th>哪天</th><th>类型</th><th>提前几天提醒</th><th>适合的产品</th><th>提醒</th></tr></thead>
      <tbody>{v.festivalRows.map((f: {
        id:string;name:string;date:string;kind:string;lead:number;products:{name:string}[];canDelete:boolean;noProducts:boolean;
        source:string;editing:boolean;choices:{name:string;cls:string;pick:()=>void}[];on:boolean;
        remove:()=>void;changeLead:()=>void;editProducts:()=>void;otherProduct:()=>void;toggle:()=>void;
      })=><tr key={f.id}>
        <td><b>{f.name}</b> {f.canDelete&&<button data-perf="delete" className="g2-button" type="button" onClick={f.remove}>删</button>}</td>
        <td>{f.date}</td><td>{f.kind}</td>
        <td><button className="g2-button lead days" type="button" onClick={f.changeLead}>{f.lead} 天</button></td>
        <td><div className="g2-tags">{f.products.map(p=><span className="tag" key={p.name}>{p.name}</span>)}
          {f.noProducts&&<span>没配</span>} <button className="g2-button" type="button" onClick={f.editProducts}>改</button></div>
          <small>{f.source}</small>
          {f.editing&&<div className="g2-tags">{f.choices.map(p=><button key={p.name} className="g2-button" aria-pressed={p.cls==='on'} type="button" onClick={p.pick}>{p.name}</button>)}
            <button className="g2-button" type="button" onClick={f.otherProduct}>别的…</button></div>}
        </td>
        <td><button className={'g2-switch'+(f.on?' on':'')} role="switch" type="button" aria-checked={f.on} aria-label={'提醒'+f.name} onClick={f.toggle}><i/></button></td>
      </tr>)}</tbody>
    </table></div>}
    <div className="hb g2-festival-layer"><BenchmarkLayer ui={ui}/></div>
  </>;
}
