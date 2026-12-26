import {before,test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {parseDocument,DomUtils} from 'htmlparser2';
import {testOutput} from '../helpers/test-output';

let make:()=>any;
before(async()=>{
  const outfile=resolve(testOutput,'workspace-delivery.mjs');
  await build({stdin:{contents:`
    import {createElement} from 'react';
    import {renderToStaticMarkup} from 'react-dom/server';
    import {WorkspaceController} from './src/web/features/workspace/WorkspaceController';
    import {MainView} from './src/web/generated/MainView';
    export function make(){
      const auth=[];
      const controller=new WorkspaceController({id:'delivery-fixture',name:'本机测试'},'light',()=>auth.push('logout'));
      controller.dto={now:Date.now(),config:{enableVideoDownload:true,enableVideoReport:true},stats:{series:[]},accounts:[],hot:[],todayPublished:0,catalog:{names:[]}};
      controller.lastDescriptions={};
      controller.originals={};controller.commonCarts=[];controller.publishAccountList=[];
      controller.state.p=1;
      const requests=[],notices=[];
      globalThis.__workspaceDeliveryApi=async path=>{requests.push(path);return {url:null,pending:true};};
      globalThis.__workspaceDeliveryInvalidate=async()=>auth.push('invalidate');
      controller.say=text=>notices.push(text);
      globalThis.__workspaceDeliveryHost=null;
      return {controller,requests,notices,auth,setHost:host=>globalThis.__workspaceDeliveryHost=host,
        failPreview:error=>globalThis.__workspaceDeliveryApi=async()=>{throw error;},
        render:()=>renderToStaticMarkup(createElement(MainView,{v:controller.renderVals()}))};
    }`,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',outfile,
    banner:{js:'import {createRequire} from "node:module";const require=createRequire(import.meta.url);const document={hidden:true};const matchMedia=()=>({matches:true});'},
    define:{'process.env.NODE_ENV':'"production"','import.meta.env.MODE':'"test"'},loader:{'.css':'empty'},
    plugins:[{name:'delivery-no-host',setup(b){
      b.onResolve({filter:/^\.\.\/\.\.\/utils\/api$/},args=>args.importer.endsWith('WorkspaceController.ts')?
        {path:'controller-api',namespace:'fixture'}:undefined);
      b.onLoad({filter:/^controller-api$/,namespace:'fixture'},()=>({contents:
        'export * from "./src/web/utils/api.ts";export const api=(...args)=>globalThis.__workspaceDeliveryApi(...args);export const invalidateSession=()=>globalThis.__workspaceDeliveryInvalidate();',resolveDir:process.cwd()}));
      b.onResolve({filter:/\.css\?inline$/},()=>({path:'inline-style',namespace:'fixture'}));
      b.onLoad({filter:/^inline-style$/,namespace:'fixture'},()=>({contents:'export default "";'}));
      b.onResolve({filter:/^\.\.\/\.\.\/utils\/bridge$/},()=>({path:'bridge',namespace:'fixture'}));
      b.onLoad({filter:/^bridge$/,namespace:'fixture'},()=>({contents:
        'export const bridge=()=>globalThis.__workspaceDeliveryHost;'+
        'export const nativeAuthBridge=()=>null;'+
        'export const qihaoPreparationBridge=()=>undefined;'}));
      b.onResolve({filter:/appearance$/},()=>({path:'appearance',namespace:'fixture'}));
      b.onLoad({filter:/^appearance$/,namespace:'fixture'},()=>({contents:'export const useTheme=()=>["light",()=>{}];export const AppearanceSetting=()=>null;'}));
    }}]});
  make=(await import(pathToFileURL(outfile).href)).make;
});

function item(id:string,delivery?:string){return {id,delivery,st:'pub',product:'本机成片测试',account:'测试号',accountId:'account',
  img:'/demo/缩略图/t13.jpg',video:'',fileKey:id,file:id+'.mp4',script:'本机夹具文案',desc:'本机夹具文案',sel:false};}
function buttons(html:string){
  return DomUtils.findAll(node=>node.type==='tag'&&node.name==='button',parseDocument(html).children)
    .map(node=>DomUtils.textContent(node));
}

test('成片三处不显示导入剪映，草稿和旧服务器条目保留；其他预览按钮照旧',()=>{
  for(const delivery of ['video','draft',undefined]){
    const {controller:c,render}=make();
    c.state.items=[item('ready',delivery)];c.state.pvId='ready';c.state.sheet='preview';
    const labels=buttons(render());
    assert.equal(labels.filter(label=>label==='导入剪映').length,delivery==='video'?0:3);
    for(const label of ['加进发布单','下载','这条有问题'])assert.ok(labels.includes(label),label);
  }
});

test('批量导入只算非成片已选条目，全成片隐藏按钮',()=>{
  const {controller:c,render}=make();
  c.state.items=[item('video','video'),item('draft','draft'),item('unselected','draft')];
  c.state.items[0].sel=true;c.state.items[1].sel=true;
  let v=c.renderVals();assert.equal(v.selN,2);assert.equal(v.importN,1);assert.equal(v.canImportSelection,true);
  v.importSel();assert.deepEqual(c.state.impIds,['draft']);
  c.state.sheet=null;c.state.items[1].sel=false;
  v=c.renderVals();assert.equal(v.importN,0);assert.equal(v.canImportSelection,false);
  const batch=DomUtils.findAll(node=>node.type==='tag'&&node.attribs['aria-label']==='已选的片子',parseDocument(render()).children)[0];
  assert.ok(batch);assert.doesNotMatch(DomUtils.textContent(batch),/导入剪映/);
});

test('成片从预览、卡片和批量都能先加入，再打开发布单',async()=>{
  for(const entry of ['preview','card','batch']){
    const {controller:c}=make();c.state.items=[item('video','video'),item('draft','draft')];
    c.state.pvId='video';c.state.sheet=entry==='preview'?'preview':null;c.state.items[0].sel=true;
    const v=c.renderVals();
    if(entry==='preview')v.pv.reviewAction.props.add(['video']);
    else if(entry==='card')v.cards[0].reviewAction.props.add(['video']);
    else c.addToPublishReview(['video'],null,true);
    assert.notEqual(c.state.sheet,'publish');
    assert.deepEqual(c.publishReview.snapshot.ids,['video']);
    c.publishReview.importNative([],c.state.items);
    c.openReviewSheet();
    assert.equal(c.state.sheet,'publish');assert.deepEqual(c.state.batchIds,['video']);
    assert.equal(c.state.items[0].sel,true);assert.equal(c.state.items[1].sel,false);
    const publish=c.renderVals();assert.equal(publish.rows.length,1);assert.equal(publish.rows[0].id,'video');
  }
});

test('剪映条目只显示封面，已导入草稿显示说明；点击和续签均不发预览请求',async()=>{
  for(const draft of [false,true]){
    const {controller:c,render,requests}=make();
    c.state.tab='jy';
    c.state.items=[{...item('jy','draft'),st:'jy',draft,video:'/api/media/stale.mp4'}];
    await c.renderVals().cards[0].open();
    assert.deepEqual(requests,[]);const v=c.renderVals();
    assert.equal(v.pv.video,'');assert.equal(v.pv.renew,undefined);
    assert.equal(v.pv.previewMessage,draft?'':'剪映草稿，导出以后才能看');
    if(!draft)assert.match(render(),/role="status">剪映草稿，导出以后才能看/);
  }
});

test('老宿主成片pending保留按需请求，显示更新好麦说明',async()=>{
  const {controller:c,render,requests,notices}=make();c.state.items=[item('video','video')];
  await c.renderVals().cards[0].open();
  assert.deepEqual(requests,['/workspace/preview']);
  assert.equal(c.openedPreview.pending,true);
  assert.deepEqual(notices,['更新好麦后点开直接看完整的，现在可以先下载']);
  assert.match(render(),/role="status">更新好麦后点开直接看完整的，现在可以先下载/);
});

test('localVideo能播直接使用本机完整地址，打开和续签均不申请服务器预览',async()=>{
  const {controller:c,setHost,requests}=make();let reads=0;
  setHost({capabilities:{localVideo:1},localVideo:async()=>({playable:true,url:'haomai-make://video/'+(++reads)})});
  c.state.items=[item('local','video')];await c.renderVals().cards[0].open();
  assert.deepEqual(requests,[]);assert.equal(c.renderVals().pv.video,'haomai-make://video/1');
  assert.equal(await c.renderVals().pv.renew(),'haomai-make://video/2');assert.deepEqual(requests,[]);
});
test('localVideo不能播走原按需路线，预览位置保留宿主原因',async()=>{
  const {controller:c,setHost,requests,notices,render}=make();
  setHost({capabilities:{localVideo:1},localVideo:async()=>({playable:false,code:'LOCAL_VIDEO_MISSING',reason:'这台电脑没有这条片子，可以先下载看'})});
  c.state.items=[item('missing','video')];await c.renderVals().cards[0].open();
  assert.deepEqual(requests,['/workspace/preview']);assert.equal(notices[0],'这台电脑没有这条片子，可以先下载看');
  assert.match(render(),/role="status">这台电脑没有这条片子，可以先下载看/);
});
test('草稿保持原pending提示；没有批量下载能力时显示更新说明',async()=>{
  const {controller:c,notices,render}=make();c.state.items=[item('draft','draft')];
  await c.renderVals().cards[0].open();assert.equal(notices[0],'完整预览还在准备，可以先下载看');
  c.state.sheet=null;assert.match(render(),/更新好麦后能一次下载/);
});
test('预览失败继续提示原因，过期会话先清理再退出',async()=>{
  const {controller:c,failPreview,auth,notices}=make();
  c.state.items=[item('video','video')];
  failPreview(new Error('预览文件正在准备'));
  await c.renderVals().cards[0].open();
  assert.deepEqual(notices,['预览文件正在准备']);
  assert.deepEqual(auth,[]);
  failPreview({status:500});
  await c.renderVals().cards[0].open();
  assert.equal(notices.at(-1),'暂时没办好，请稍后再试');
  failPreview({status:401});
  await c.renderVals().cards[0].open();
  assert.deepEqual(auth,['invalidate','logout']);
  assert.equal(notices.length,2);
});
test('16、17号一起从发布单发完仍由finish跳已发，回可以发只有最新夹子欢呼',async()=>{
  const {controller:c,setHost}=make();setHost({});
  const rows=[{...item('16','video'),submittedAt:Date.parse('2026-11-16T12:00:00+08:00')},{...item('17','video'),submittedAt:Date.parse('2026-11-17T12:00:00+08:00')}];
  c.setState({items:rows});c.state.run={order:['16','17'],st:{'16':'ok','17':'ok'},phase:'done'};
  c.state.sheet='publish';c.activeJob={items:rows.map(row=>({video_id:row.id,result:'published'}))};
  c.load=async()=>c.setState({items:rows.map(row=>({...row,st:'done'}))});
  await c.finish();assert.equal(c.state.tab,'done');assert.equal(c.state.sheet,null);
  assert.deepEqual(c.renderVals().logoPet.completedDates.days,['2026-11-16','2026-11-17']);
  c.setState({tab:'pub'});const dates=c.renderVals().draftDates;
  assert.equal(dates.celebration.key,'2026-11-17');assert.equal(dates.dates.every((row:any)=>row.done),true);
  dates.celebrated();assert.equal(c.renderVals().draftDates.celebration,undefined);
});
test('换可以发日期清勾；下载结果只在按钮小字和封面上，草稿无再下',async()=>{
  const {controller:c,setHost,render}=make();const calls:any[]=[];
  const folder={folderRef:'folder',path:'E:/测试下载'};
  setHost({capabilities:{downloadVideos:1,openDownloadFolder:1},downloadFolder:async()=>folder,downloadVideos:async (input:any)=>{
    calls.push(input);return {folder,cancelled:false,results:input.items.map((row:any)=>({...row,ok:row.videoId!=='bad',path:'E:/测试下载/'+row.suggestedName,code:'FULL_VIDEO_MISSING',reason:'这条只有剪映草稿'}))};}});
  c.state.items=[{...item('good','video'),submittedAt:1,sel:true},{...item('bad','draft'),submittedAt:1},{...item('other','video'),submittedAt:86400001}];
  c.pickPubDay('1970-01-01',false);assert.equal(c.state.items[0].sel,false);
  await c.downloadItems(c.state.items.slice(0,2));assert.equal(calls.length,2);assert.equal(calls[1].folderRef,'folder');
  const markup=render();assert.match(markup,/只有剪映草稿/);assert.match(markup,/导出成片后再下/);assert.match(markup,/没下好/);
  assert.match(markup,/✓ 下好了 1 条/);assert.match(markup,/打开文件夹/);assert.doesNotMatch(markup,/pub-download-results|逐条下载结果|E:\/测试下载|再下<\/button>/);
  c.pickPubDay('1970-01-02',false);assert.equal(c.downloadState.phase,'idle');assert.deepEqual(c.downloadState.results,[]);
});

test('甲：全成功无路径；单条再下保留其他结果，勾选或取消清掉',async()=>{
  const {controller:c,render,setHost}=make(),folder={folderRef:'folder',path:'E:/成片'},calls:string[]=[];let fail=true;
  c.state.items=[item('a','video'),item('b','video')];
  setHost({capabilities:{downloadVideos:1,openDownloadFolder:1},downloadFolder:async()=>folder,downloadVideos:async(input:any)=>{
    const id=input.items[0].videoId;calls.push(id);return {folder,cancelled:false,results:[fail&&id==='b'?{ok:false,code:'LOCAL_VIDEO_FAILED',reason:'文件被占用，关掉后再试'}:{ok:true,path:'E:/成片/'+id+'.mp4'}]};}});
  await c.downloadItems(c.state.items);assert.match(render(),/文件被占用，关掉后再试/);assert.match(render(),/再下<\/button>/);
  fail=false;await c.retryDownload('b');assert.deepEqual(calls,['a','b','b']);assert.equal(c.downloadState.results.length,2);
  assert.match(render(),/✓ 下好了 2 条/);assert.doesNotMatch(render(),/E:\/成片|pub-download-results|没下好/);
  c.setState({items:c.state.items.map((row:any)=>({...row,sel:true}))});assert.equal(c.downloadState.phase,'idle');
  await c.downloadItems(c.state.items);c.renderVals().clearSel();assert.deepEqual(c.downloadState.results,[]);assert.ok(c.state.items.every((row:any)=>!row.sel));
});
test('甲：磁盘满整批停，取消换目录保持原状态，再换目录只续剩余',async()=>{
  const {controller:c,setHost,render}=make(),calls:string[]=[];let folder={folderRef:'old',path:'D:/成片'},cancel=true;
  c.state.items=['a','b','c'].map(id=>item(id,'video'));
  setHost({capabilities:{downloadVideos:1,openDownloadFolder:1},downloadFolder:async()=>folder,selectFolder:async()=>{if(cancel)return null;folder={folderRef:'new',path:'E:/发布用'};return folder;},
    downloadVideos:async(input:any)=>{const id=input.items[0].videoId;calls.push(id);return {folder,cancelled:false,results:[id==='b'&&folder.folderRef==='old'?{ok:false,code:'LOCAL_DISK_FULL'}:{ok:true,path:id}]};}});
  await c.downloadItems(c.state.items);assert.deepEqual(calls,['a','b']);assert.equal(c.downloadState.phase,'full');assert.match(render(),/D 盘满了，还有 2 条没下/);assert.doesNotMatch(render(),/pub-download-badge miss/);
  await c.resumeDownloads();assert.equal(c.downloadState.phase,'full');assert.deepEqual(calls,['a','b']);
  cancel=false;await c.resumeDownloads();assert.deepEqual(calls,['a','b','b','c']);assert.equal(c.downloadState.phase,'done');
  assert.match(render(),/✓ 下好了 3 条/);assert.match(render(),/后 2 条在 <span[^>]+>E:\/发布用<\/span>/);
});
for(const code of ['success','DOWNLOAD_FOLDER_UNAVAILABLE','DOWNLOAD_FOLDER_OPEN_FAILED'])test('打开下载文件夹：'+code,async()=>{
  const {controller:c,setHost,notices}=make();let calls=0;
  setHost({capabilities:{openDownloadFolder:1},openDownloadFolder:async()=>{calls++;return code==='success'?{opened:true,path:'E:/成片'}:{opened:false,code,reason:code==='DOWNLOAD_FOLDER_UNAVAILABLE'?'下载文件夹不在了，请换一个':'文件夹没能打开，请稍后再试'};}});
  await c.openDownloadFolder();assert.equal(calls,1);assert.deepEqual(notices,code==='success'?[]:[code==='DOWNLOAD_FOLDER_UNAVAILABLE'?'下载文件夹不在了，请换一个':'文件夹没能打开，请稍后再试']);
});
test('甲补：过渡版不显示开目录，结果只写一次downloadFolder的目录，忽略单条路径与split',async()=>{
  const {controller:c,setHost,render}=make(),folder={folderRef:'f',path:'D:\\成片\\11月'};let calls=0,reads=0;c.state.items=[item('a','video')];
  setHost({capabilities:{downloadVideos:1},downloadFolder:async()=>{reads++;return folder;},downloadVideos:async()=>({folder:{folderRef:'older',path:'E:/旧返回'},cancelled:false,results:[{ok:true,path:'E:/某个文件.mp4'}]}),openDownloadFolder:async()=>{calls++;}});
  await c.downloadItems(c.state.items);assert.equal(reads,2);c.downloadState.split=1;
  const markup=render();assert.ok(markup.includes('✓ 下好了 1 条</b> · 在 <span class="wf-download-path" title="D:\\成片\\11月">…\\成片\\11月</span>'));assert.equal(markup.split(folder.path).length-1,1);
  assert.doesNotMatch(markup,/打开文件夹|E:\/旧返回|E:\/某个文件|后 1 条在/);await c.openDownloadFolder();assert.equal(calls,0);
});
test('甲补：停下立即换成不可点说明，等当前条完成后再显示接着下，续下清理等待状态',async()=>{
  const {controller:c,setHost,render}=make(),folder={folderRef:'f',path:'D:/成片'};let release:any,started:any,calls=0;
  const firstStarted=new Promise(resolve=>started=resolve);c.state.items=[item('a','video'),item('b','video')];
  setHost({capabilities:{downloadVideos:1,openDownloadFolder:1},downloadFolder:async()=>folder,downloadVideos:async()=>{
    calls++;if(calls===1){started();return new Promise(resolve=>release=resolve);}return {folder,cancelled:false,results:[{ok:true,path:'成功'}]};}});
  const pending=c.downloadItems(c.state.items);await firstStarted;c.downloadModel(c.state.items).stop();c.downloadModel(c.state.items).stop();
  assert.equal(c.downloadState.stopping,true);assert.match(render(),/下完这条就停/);assert.ok(!buttons(render()).some(label=>['停下','下完这条就停'].includes(label)));assert.equal(calls,1);
  release({folder,cancelled:false,results:[{ok:true,path:'成功'}]});await pending;
  assert.equal(c.downloadState.stopping,false);assert.equal(c.downloadState.phase,'stop');assert.match(render(),/接着下（还剩 1）/);assert.doesNotMatch(render(),/下完这条就停/);
  await c.resumeDownloads();assert.equal(calls,2);assert.equal(c.downloadState.phase,'done');assert.equal(c.downloadState.stopping,false);
});
test('甲补：未知原因保留原话，草稿和文件丢失均无再下，直接调用也不重试',async()=>{
  const {controller:c,setHost,render}=make(),folder={folderRef:'f',path:'D:/成片'};let calls=0;
  const codes=['FULL_VIDEO_MISSING','LOCAL_VIDEO_MISSING','UNRECOGNIZED'];c.state.items=codes.map(id=>item(id,'video'));
  const reason='这条临时由另一个程序占用，但宿主没有给可重试码';
  setHost({capabilities:{downloadVideos:1,openDownloadFolder:1},downloadFolder:async()=>folder,downloadVideos:async(input:any)=>{calls++;return {folder,cancelled:false,results:[{ok:false,code:input.items[0].videoId,reason}]};}});
  await c.downloadItems(c.state.items);assert.match(render(),/文件不在了/);assert.ok(render().includes(reason));assert.ok(!buttons(render()).includes('再下'));
  for(const code of codes)await c.retryDownload(code);assert.equal(calls,3);
});

test('未发完的日期栏不重复条数；都发了的日期栏保留汇总',()=>{
  const {controller:c,render}=make();c.state.items=[{...item('a','video'),submittedAt:1},{...item('b','video'),submittedAt:1}];
  const bar=()=>DomUtils.textContent(DomUtils.findAll(node=>node.type==='tag'&&(node.attribs.class||'').split(' ').includes('pub-date-bar'),parseDocument(render()).children)[0]);
  assert.doesNotMatch(bar(),/2 条 · 2 条没发/);assert.match(bar(),/2 条没审 · 从第一条开始看/);
  c.state.items=c.state.items.map((row:any)=>({...row,st:'done'}));assert.match(bar(),/2 条 · 都发了/);
});

for(const [before,after] of [[10,3],[3,10],[99,100],[100,7]])test('工作台大数字 '+before+'→'+after+' 照原型补成两位数',()=>{
  const {controller:c,render}=make();
  for(const count of [before,after]){
    c.state.items=Array.from({length:count},(_,index)=>item(String(index),'video'));
    const shown=String(count).padStart(2,'0');assert.equal(c.renderVals().bigNum,shown);
    const big=DomUtils.findAll(node=>node.type==='tag'&&node.attribs.class==='big',parseDocument(render()).children)[0];
    const number=DomUtils.findAll(node=>node.type==='tag'&&node.attribs['data-pm-value']!==undefined,[big])[0];
    assert.equal(number.attribs['data-pm-value'],shown);assert.equal(DomUtils.textContent(number),shown);
  }
});

test('网页只在宿主确认新任务号和网站新卡之后报已重交，老宿主回执不会只改文案',async()=>{
  const {controller:c,setHost,notices,requests}=make();
  const returned={...item('returned','draft'),st:'make',editingQueueState:'returned'};
  c.state.items=[returned];let ordinarySubmits=0;
  c.load=async()=>{};
  setHost({submit:async()=>{ordinarySubmits++;return {acceptedFileKeys:[returned.fileKey]};}});
  await assert.rejects(c.resubmitReturned(returned.id,'改后的文案'),/更新好麦/);
  assert.equal(ordinarySubmits,0);assert.deepEqual(requests,[]);assert.equal(notices.length,0);
  setHost({editing:{resubmit:async()=>({fileKey:returned.fileKey,videoId:returned.id,taskId:'old'})}});
  await assert.rejects(c.resubmitReturned(returned.id,'改后的文案'),/没确认新的剪辑任务/);
  assert.equal(notices.length,0);
  setHost({editing:{resubmit:async(input:any)=>{
    assert.equal(input.videoId,returned.id);assert.equal(input.copy,'改后的文案');
    return {fileKey:returned.fileKey,videoId:'replacement',taskId:'21bb9a5c-7385-4e7f-ad80-f11e612893db.1'};
  }}});
  c.load=async()=>{c.state.items=[{...returned,id:'replacement',script:'改后的文案',editingQueueState:'queued'}];};
  await c.resubmitReturned(returned.id,'改后的文案');
  assert.deepEqual(requests,[]);
  assert.match(notices.at(-1),/已重交/);assert.equal(c.state.items[0].id,'replacement');
});

test('没收到且已清包的成片在退回卡用现有重交按钮和原文案',async()=>{
  const {controller:c,setHost,render}=make();
  const lost={...item('lost','video'),st:'make',editingQueueState:'returned',editingQueueReason:'共享盘上的成片已清掉，这台电脑还没收到，请重交'};
  c.state.p=1;c.state.tab='returned';c.state.items=[lost];
  c.state.returnFocus=lost.id;
  const html=render();
  assert.ok(buttons(html).includes('重交'));
  assert.doesNotMatch(html,/把.{0,100}的文案拖到这里/su);
  setHost({editing:{resubmit:async(input:any)=>{
    assert.equal(input.copy,lost.script);
    return {fileKey:lost.fileKey,videoId:'replacement',taskId:'21bb9a5c-7385-4e7f-ad80-f11e612893db.1'};
  }}});
  c.load=async()=>{};
  await c.resubmitReturned(lost.id);
});

test('旧宿主一次导入 21 条，网站按上限拆成两批登记', async () => {
  const {controller:c,setHost}=make();
  const now=Date.now();
  c.state.tab='jy';
  c.state.items=Array.from({length:21},(_,index)=>({...item('audit-'+index,'draft'),st:'jy',draft:true,submittedAt:now,completedAt:now}));
  c.load=async()=>{};
  const received: string[]=[];
  setHost({importDrafts: async (input: any) => {
    received.push(...input.items.map((row: any)=>row.id));
    return {importedVideoIds:received};
  }});
  const calls: string[][]=[];
  (globalThis as any).__workspaceDeliveryApi=async (route: string,input: any)=>{
    assert.equal(route,'/workspace/imported');
    calls.push(input.body.videoIds);
    if(input.body.videoIds.length>20)throw Error('合成：这个接口最多 20 条');
    return {ok:true};
  };
  c.renderVals().draftDates.importDay();
  c.state.jyClosed=true;
  await c.importDrafts();
  assert.equal(received.length,21);
  assert.deepEqual(calls,[received.slice(0,20),received.slice(20)]);
  assert.equal(c.state.importError,'');
});

test('草稿超过三天但未确认清包时仍能导入，已确认清包沿用原提示',async()=>{
  const {controller:c,render,setHost}=make();
  c.state.tab='jy';
  const now=Date.now();
  c.state.items=[{...item('retained','draft'),st:'jy',draft:true,submittedAt:now-4*86400000,completedAt:now-4*86400000}];
  assert.ok(buttons(render()).includes('导入剪映'));
  c.renderVals().draftDates.importDay();
  assert.deepEqual(c.state.impIds,['retained']);
  c.state.jyClosed=true;c.load=async()=>{};
  setHost({importDrafts:async()=>{throw Error('共享盘上的草稿已经清掉了，要的话重新交给剪辑');}});
  await c.importDrafts();
  assert.equal(c.state.importCleaned,true);
  c.state.sheet=null;
  const html=render();
  assert.ok(!buttons(html).includes('导入剪映'));
  assert.match(html,/共享盘上的草稿已经清掉/);
});

for(const legacy of [false,true])test((legacy?'旧宿主进度':'新宿主部分回执')+'保留成功项，重试只导未完成的条目',async()=>{
  const {controller:c,setHost}=make();
  c.state.items=['a','b'].map(id=>({...item(id,'draft'),st:'jy',draft:true}));
  c.state.impIds=['a','b'];c.state.jyClosed=true;c.state.sheet='import';
  c.load=async()=>{};
  const calls:string[][]=[],reports:string[][]=[];
  setHost({importDrafts:async({items}:any)=>{
    const ids=items.map((row:any)=>row.id);calls.push(ids);
    if(calls.length===1){
      if(legacy){
        c.state.importProgress={a:{stage:'done'}};
        throw Error('请关闭剪映');
      }
      return {importedVideoIds:['a'],failures:[{videoId:'b',message:'请关闭剪映'}]};
    }
    return {importedVideoIds:ids};
  }});
  (globalThis as any).__workspaceDeliveryApi=async (_:string,request:any)=>{
    reports.push(request.body.videoIds);
    if(reports.length===1)throw Error('合成网络错误');
    return {ok:true};
  };
  await c.importDrafts();
  assert.match(c.state.importError,/已导入 1 条；1 条待同步.*1 条未完成.*请关闭剪映/);
  await c.importDrafts();
  assert.deepEqual(calls,[['a','b'],['b']]);
  assert.deepEqual(reports,[['a'],['a','b']]);
  assert.equal(c.state.sheet,null);
});

test('查重按真实状态分组；卡片和弹窗重剪共用新要求，老好麦只提示更新',async()=>{
  const {controller:c,setHost,render}=make();
  const rows=['queued','running','awaiting_receipt','received'].map((state,index)=>({...item('clip-'+index,'video'),
    line:'autoedit',editingSubmission:true,fileKey:'key-'+index,taskId:'old-'+index,
    editingQueueState:state,st:state==='received'?'pub':'make',script:'原文案'}));
  c.state.items=rows;c.load=async()=>{};
  const calls:any[]=[],ownActive=rows.map(r=>({fileKey:r.fileKey,videoId:r.id,at:100,canWithdraw:r.editingQueueState==='queued'}));
  const host={editing:{duplicates:async()=>({duplicates:[],ownActive}),resubmit:async(payload:any)=>{
    calls.push(payload);return {videoId:'new-'+payload.videoId,taskId:'12345678-abcd-abcd-abcd-123456789012.1'};
  }}};
  setHost(host);
  const duplicate=c.confirmDuplicates(host,rows);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(c.state.duplicatePrompt.recuts.map((r:any)=>r.id),rows.slice(2).map(r=>r.id));
  for(const text of ['排队中','在剪','已剪完','已收回'])assert.match(c.state.duplicatePrompt.ownText.join(' '),new RegExp(text));
  c.openRecut(c.state.duplicatePrompt.recuts);
  assert.deepEqual(await duplicate,[]);
  c.state.recutDialog.notes='不要上下挡板';await c.confirmRecut();
  assert.deepEqual(calls.map(r=>[r.videoId,r.requirements,r.mode]),rows.slice(2).map(r=>[r.id,'不要上下挡板','recut']));
  c.state.tab='pub';assert.match(render(),/按新要求重剪/);
  c.openRecut([rows[3]]);await c.confirmRecut();assert.equal(calls.at(-1).requirements,'');
  setHost({submit:()=>{throw Error('不应调用旧提交')}});c.openRecut([rows[3]]);
  assert.match(render(),/先把好麦更新到最新版再重剪/);await c.confirmRecut();assert.equal(calls.length,3);
});
