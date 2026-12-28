import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
// 8b1d0e0 起 HotController 用 hotItemTitle 定爆款卡片标题（片名 → 产品 → 文案第一句 → 账号名），用真的实现。
import {hotItemTitle} from '../../src/shared/video-name';

// Execute the shipping modules; replace only browser I/O and React's hook host.
function load(file:string,mocks:Record<string,any>,extra:Record<string,any>={}){
 const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports:any={};vm.runInNewContext(code,{exports,require:(name:string)=>{if(name in mocks)return mocks[name];throw Error('Unexpected import '+name);},URL,URLSearchParams,Intl,Date,Map,Set,Promise,AbortController,DOMException,Event,...extra},{filename:file});return exports;
}
const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
function clock(){
 let now=0,next=0;const jobs=new Map<number,{at:number;run:()=>void}>();
 return {Date:class extends Date{static now(){return now;}},setTimeout(run:()=>void,ms:number){const id=++next;jobs.set(id,{at:now+ms,run});return id;},clearTimeout(id:number){jobs.delete(id);},get pending(){return jobs.size;},async tick(ms:number){const end=now+ms;for(;;){const next=[...jobs].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;jobs.delete(next[0]);next[1].run();await settle();}now=end;await settle();}};
}
function controller(api:(...args:any[])=>Promise<any>,media:(url:string)=>Promise<string>=async url=>url){
 const time=clock();
 class Base{state:any={};onChange=()=>{};setState(p:any){Object.assign(this.state,typeof p==='function'?p(this.state):p);this.onChange();}}
 const {HotController}=load('src/web/features/hot/HotController.ts',{
  '../../utils/build-refresh':{withWebUpload:(work:()=>Promise<unknown>)=>work()},
  '../../generated/HotUiController':{HotUiController:Base},'../../utils/api':{api,privateMedia:media},'../../utils/bridge':{bridge:()=>undefined},'../../utils/navigation':{},'../../../shared/extract':{},'../../utils/page-runtime':{stopClock(){}},'../../../shared/editorial-product':{},'../../../shared/video-name':{hotItemTitle},'../../utils/draft-warnings':{},'../../utils/page-motion-state':{PollSignal:class{success(){}}},'../motion/PageMotion':{},'../data/BenchmarkUI':{BenchmarkUI:class{data={};stop(){}}},'../../utils/poll-timeout':{PollTimeoutNotice:class{}},
 },{...time,Date:time.Date,clearInterval(){},window:{dispatchEvent(){},addEventListener(){},removeEventListener(){}}});
 const c=new HotController({},'light',()=>{},()=>{},()=>{});return {c,time};
}

test('an opened pending preview becomes playable without a list reload; closing cancels further checks',async()=>{
 let ready=false,calls=0,loads=0;const {c,time}=controller(async(path,options)=>{assert.equal(path,'/workspace/hot-preview');assert.equal(options.body.videoId,'one');calls++;return ready?{url:'https://media.invalid/one.mp4'}:{pending:true};});
 c.load=()=>{loads++;};await c.openHotPreview({id:'one'});const opened=c.openedPreview;
 assert.equal(opened.message,'预览正在准备，好了会自己出来');assert.equal(calls,1);
 ready=true;await time.tick(2500);assert.equal(calls,2);assert.equal(opened.video,'https://media.invalid/one.mp4');assert.equal(opened.message,'');assert.equal(c.openedPreview,opened);assert.equal(loads,0);assert.equal(time.pending,0);
 // The renew path fetches into the existing object and never clears its source.
 await c.fetchHotPreview(opened);assert.equal(c.openedPreview,opened);assert.equal(opened.video,'https://media.invalid/one.mp4');
 ready=false;await c.openHotPreview({id:'one'});c.setState({sheet:null});const closedAt=calls;await time.tick(180000);assert.equal(calls,closedAt);assert.equal(c.openedPreview,undefined);assert.equal(time.pending,0);
});

test('preview retries back off, stop at three minutes and stop on page teardown or another sheet',async()=>{
 let calls=0;const {c,time}=controller(async()=>{calls++;if(calls===2)throw Error('temporary offline');return {pending:true};});
 await c.openHotPreview({id:'one'});await time.tick(180000);assert.ok(calls>3&&calls<30);assert.equal(c.openedPreview.message,'这条预览还没准备好，可以先看原片');const timedOut=calls;await time.tick(600000);assert.equal(calls,timedOut);assert.equal(time.pending,0);
 await c.openHotPreview({id:'two'});c.setState({sheet:'chat'});const switched=calls;await time.tick(180000);assert.equal(calls,switched);
 await c.openHotPreview({id:'three'});c.stop();const stopped=calls;await time.tick(180000);assert.equal(calls,stopped);assert.equal(time.pending,0);
});

// 11-14 2ce1b6d（发布预览限流）起，预览地址直接交给受控播放器，不再先用 privateMedia 下载成 blob。
// 下面两项按新做法测：地址还没回来时关掉，迟到的地址不进播放器；点开只问被点的那条，谁都不预先下载。
test('closing while the selected preview address is still loading prevents a late player update',async()=>{
 let resolve!:(value:{url:string})=>void;const {c,time}=controller(()=>new Promise<{url:string}>(r=>{resolve=r;}));
 const pending=c.openHotPreview({id:'one'});await settle();const opened=c.openedPreview;c.setState({sheet:null});resolve({url:'/api/media/one'});await pending;assert.equal(opened.video,'');assert.equal(c.openedPreview,undefined);assert.equal(time.pending,0);
});

test('ranking data is committed without downloading any preview; only the clicked item asks for its address',async()=>{
 const downloads:string[]=[],asked:string[]=[];
 const {c}=controller(async(path,options)=>{if(path==='/workspace/hot-preview')asked.push(options.body.videoId);return path==='/workspace'?{chats:[],assignments:[],benchmark:{assigned:[]},config:{}}:path.startsWith('/workspace/hot?')?{hot:[{id:'one',video:'/api/media/one'},{id:'two',video:'/api/media/two'}]}:{url:'/api/media/'+options.body.videoId};},async url=>{downloads.push(url);return url;});
 await c.load();assert.equal(c.loaded,true);assert.equal(c.dto.hot.length,2);assert.deepEqual(asked,[]);
 await c.openHotPreview(c.dto.hot[1]);assert.deepEqual(asked,['two']);assert.deepEqual(downloads,[]);assert.equal(c.dto.hot.length,2);assert.equal(c.openedPreview.video,'/api/media/two');c.cancelHotPreview();
});

function hooks(){
 const values:any[]=[],effects:(()=>void)[]=[];let index=0;
 const react={useRef:(value:any)=>{const at=index++;return values[at]??(values[at]={current:value});},useState:(value:any)=>{const at=index++;if(!(at in values))values[at]=value;return [values[at],(next:any)=>{values[at]=typeof next==='function'?next(values[at]):next;}];},useEffect:(effect:()=>void,deps:any[])=>{const at=index++,old=values[at];if(!old||deps.some((v,i)=>v!==old[i])){values[at]=deps;effects.push(effect);}}};
 return {react,render(fn:()=>any){index=0;return fn();},effects(){while(effects.length)effects.shift()!();}};
}
const jsx=(type:any,props:any)=>({type,props});

test('clone start uses the authenticated cover cache, has a clean failed placeholder and never prepares a video',async()=>{
 let fetches=0,fail=false;const requestHeaders:string[][]=[];
 const fetcher=async(_url:string,options:any)=>{fetches++;requestHeaders.push(Object.keys(options.headers));assert.equal(options.credentials,'omit');return {ok:!fail,status:fail?403:200,headers:new Headers(),blob:async()=>new Blob(['fixture image'])}};
 const perfStub={configurePerf(){},stopPerf(){},measuredFetch:fetcher};
 const bridgeStub={nativeAuthBridge:()=>({getSession:async()=>({deviceId:'fixture-device'})})};
 const http=load('src/web/lib/http.ts',{
  '../utils/perf':perfStub,'../utils/bridge':bridgeStub,'../utils/build-refresh':{noteServerBuild(){}},'../../shared/native-ai':{},'../../shared/web-build':{WEB_BUILD_HEADER:'x-haomai-build'},'../../shared/media-expiry':{},
 });
 const media=load('src/web/utils/api.ts',{
  '../lib/http':http,'./cover-queue':{queueCover:(run:()=>any)=>run()},'./perf':perfStub,'./bridge':bridgeStub,'./workspace-media':{},
 });
 await media.restoreNativeSession();await media.privateMedia('/api/media/cover',true);
 const coverHooks=hooks(),cover=load('src/web/components/CoverImage.tsx',{'react':coverHooks.react,'react/jsx-runtime':{jsx,jsxs:jsx},'../utils/api':media,'../utils/cover-queue':{observeCover:(_element:any,start:()=>void)=>{start();return()=>{};},coverPriority:()=>0}},{Image:class{src='';async decode(){}}});
 const renderCover=()=>coverHooks.render(()=>cover.CoverImage({src:'/api/media/cover',alt:''}));
 const first=renderCover();first.props.ref.current={};coverHooks.effects();await settle();const loaded=renderCover();assert.match(loaded.props.src,/^blob:/);assert.equal(fetches,1);assert.ok(requestHeaders[0].includes('authorization'));assert.ok(requestHeaders[0].includes('x-device-id'));
 // 11-14 964f0af 起复刻弹窗多了清晰度选择：CloneStart 引入 ./CloneResolution（只是控件，这里给空壳）和 ./clone-range（纯计算，用真的）。
 const cloneDeps={'./CloneResolution':{CloneResolution:()=>null,RollingEstimate:()=>null},'../../utils/clone-range':load('src/web/utils/clone-range.ts',{})};
 const startHooks=hooks(),start=load('src/web/features/clone/CloneStart.tsx',{'react':startHooks.react,'react/jsx-runtime':{jsx,jsxs:jsx},'../../components/CoverImage':cover,...cloneDeps});
 let prepares=0;const c={sourceData:{img:'/api/media/cover'},product:'',productReady:true,info:{accounts:[],products:[]},images:[],mode:'remake',count:1,prepare(){prepares++;}};
 const tree=startHooks.render(()=>start.CloneStart({c,close(){}}));
 const find=(node:any,type:any):any=>{if(!node||typeof node!=='object')return;if(node.type===type)return node;for(const child of [node.props?.children].flat(Infinity)){const found=find(child,type);if(found)return found;}};
 assert.equal(find(tree,start.CloneCover).props.src,'/api/media/cover');assert.equal(prepares,0);assert.equal(find(tree,'img'),undefined);
 const failureHooks=hooks(),failedStart=load('src/web/features/clone/CloneStart.tsx',{'react':failureHooks.react,'react/jsx-runtime':{jsx,jsxs:jsx},'../../components/CoverImage':cover,...cloneDeps});
 let failed=failureHooks.render(()=>failedStart.CloneCover({src:'/api/media/missing'}));assert.equal(failed.type,cover.CoverImage);assert.equal(failed.props.alt,'');
 fail=true;coverHooks.render(()=>cover.CoverImage(failed.props));coverHooks.effects();await settle();coverHooks.render(()=>cover.CoverImage(failed.props));coverHooks.effects();
 failed=failureHooks.render(()=>failedStart.CloneCover({src:'/api/media/missing'}));assert.equal(failed.type,'span');assert.equal(failed.props['aria-label'],'暂无封面');assert.equal(failed.props.children,undefined);assert.equal(fetches,2);
 await media.clearPrivateMedia();
});
