import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as capture from '../../src/web/features/publish/publish-capture';
import * as paste from '../../src/shared/publish-sheet-paste';
import * as failure from '../../src/shared/publish-failure';
import * as products from '../../src/shared/product-names';
import * as workspaceFilter from '../../src/web/features/publish/workspace-filter';
import * as workspaceLabels from '../../src/web/features/publish/workspace-label-cache';
import * as publishDates from '../../src/web/lib/publish-dates';
import * as publishReview from '../../src/web/features/publish/publish-review';
import * as reviewMarks from '../../src/web/features/publish/review-marks';
import * as schedule from '../../src/shared/publish-schedule';
import * as queueReason from '../../src/shared/queue-reason';
import * as intro from '../../src/shared/intro';
import {liuHongmeiPublishFixture} from '../helpers/publish-sheet-paste-fixture.js';

// Run the actual controller methods with an in-memory bridge/API, without a browser or desktop.
const compiled = ts.transpileModule(readFileSync(new URL('../../src/web/features/workspace/WorkspaceController.ts', import.meta.url), 'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText;

function fixture(request?:(route:string,options:any)=>Promise<unknown>) {
  class Ui {
    state: any = {items: [], fold: null};
    onChange() {}
    setState(patch: any) { Object.assign(this.state, patch); }
    say(_message: string) {}
  }
  const exports: any = {}, host: any = {capabilities: {folderExportMatch: 1}, bindVideos: async () => {}};
  let controller: any;
  runInNewContext(compiled, {
    exports, Intl, Date, console,
    require: (name: string) => {
      if (name === '../../generated/MainUiController') return {MainUiController: Ui};
      if (name === '../../lib/poll-timeout') return {PollTimeoutNotice: class {}};
      if (name === '../../app/page-motion-state') return {PollSignal: class {}};
      if (name === '../../lib/bridge') return {
        bridge: () => host,
        qihaoPreparationBridge: (bridgeHost = host) => {
          const qihao = bridgeHost?.qihao;
          return typeof qihao?.list === 'function' && typeof qihao?.prepare === 'function' ? qihao : undefined;
        },
      };
      if (name === '../../lib/api') return {api: request??(async () => controller.activeJob)};
      if (name === '../../../shared/publish-sheet-paste') return paste;
      if (name === '../publish/publish-capture') return capture;
      if (name === '../../../shared/publish-failure') return failure;
      if (name === '../../../shared/product-names') return products;
      if (name === '../publish/workspace-filter') return workspaceFilter;
      if (name === '../publish/workspace-label-cache') return workspaceLabels;
      if (name === '../../lib/publish-dates') return publishDates;
      if (name === '../publish/publish-review') return publishReview;
      if (name === '../publish/review-marks') return reviewMarks;
      if (name === '../../../shared/publish-schedule') return schedule;
      if (name === '../../../shared/queue-reason') return queueReason;
      if (name === '../../../shared/intro') return intro;
      if (name === './workspace-intros') return {loadWorkspaceIntros: async () => {}};
      if (name === './workspace-media') return {rememberLocalCover: () => {}, localCover: () => ''};
      return {};
    },
  });
  controller = new exports.WorkspaceController({id: 'self'}, 'light', () => {});
  controller.host = () => host;
  controller.recognizeAccount = () => '';
  controller.recognizeProduct = () => '';
  controller.load = async () => {};
  controller.appendPublishRows = (_ids: string[], patch: any) => controller.setState(patch);
  controller.refreshCommentSelection = async () => {};
  controller.renameFinishedFolders = async () => {};
  controller.completePublishRun = (run: any) => controller.setState({run});
  controller.dto = {accounts: [], config: {}, now: Date.now()};
  controller.loadedAt = Date.now();
  controller.lastDescriptions = {};
  return {controller, host};
}

test('确认粘表时才锁住也只跳过，普通保存错误仍然报出来',async()=>{
  for(const locked of [true,false]){
    const calls:string[]=[];
    const {controller}=fixture(async route=>{
      calls.push(route);
      throw Object.assign(new Error(locked?'这条已经交给发布流程，先核对结果再改':'文件资料已变更'),{
        status:409,code:'STATE_CHANGED',data:locked?{publishLock:'scheduled'}:{}});
    });
    const row={id:'video',file:'片.mp4',st:'pub',sel:true,product:'原产品',publishDescription:'原描述'};
    Object.assign(controller.state,{sheet:'publish',items:[row],desc:{},cart:{},trafficOriginals:{},aiLabels:{}});
    controller.publishRows=()=>controller.state.items;
    controller.productLinkFor=()=>({kind:'none',link:null});
    const result=await controller.savePublishPasteRow({row,description:'新描述'},undefined,controller.publishSheetRevision);
    assert.equal(result.filled,false);assert.equal(controller.state.items[0].publishDescription,'原描述');
    assert.deepEqual(calls,['/workspace/videos/video']);
    assert.equal(result.notes[0].field,locked?'publishLock':'name');
    assert.equal(!!result.notes[0].failed,!locked);assert.equal(controller.rowSaveErrors.has(row.id),!locked);
    if(locked)assert.match(result.notes[0].text,/已经定时.*跳过/);
  }
});

test('去重片更正产品后，旧草稿里另一个产品的车不能继续用',()=>{
  const {controller}=fixture(),row={id:'v',line:'dedup',product:'黄芪霜'};
  controller.sameProduct=(a:string,b:string)=>a===b;
  controller.state.cart={v:{product:'叶黄素',url:'https://example.invalid/old'}};
  assert.equal(controller.productLinkFor(row).kind,'missing');
  controller.state.cart.v={product:'黄芪霜',productName:'黄芪霜三瓶装',url:'https://example.invalid/cream'};
  assert.equal(controller.productLinkFor(row).kind,'link');
  assert.equal(controller.canChooseCart({...row,dedupProductReview:true}),false);
});

test('流量表只向好麦传视频编号，原片身份与源目录只在网页配对时使用', async () => {
  const {controller, host} = fixture();
  const rows = [{id:'one',line:'dedup'},{id:'two',line:'remix'}];
  assert.equal(await controller.trafficPasteRows(rows), rows);
  host.makePublishSources = async (input: unknown) => {
    assert.deepEqual(JSON.parse(JSON.stringify(input)), {videoIds:['one']});
    return [{videoId:'one',version:3,sourceStem:'成片',sourceId:'original',sourceFolderName:'甲'}];
  };
  const result = await controller.trafficPasteRows(rows);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    {...rows[0],sourceVersion:3,sourceStem:'成片',sourceId:'original',sourceFolderName:'甲'},rows[1],
  ]);
});

test('旧好麦打开已有发布单时只选普通片', () => {
  const {controller,host}=fixture();
  controller.state.items=[{id:'regular',st:'pub'},{id:'qihao',st:'pub',qihao:{slotId:'slot'}}];
  controller.automaticPublishTimes=()=>({});
  controller.openPublishingSheet(['regular','qihao']);
  assert.equal(Array.from(controller.state.batchIds).join(','),'regular');
  assert.equal(controller.state.items[1].sel,false);
  host.qihao={list:async()=>({items:[]}),prepare:async()=>({videoId:'qihao'})};
  controller.openPublishingSheet(['regular','qihao']);
  assert.equal(Array.from(controller.state.batchIds).join(','),'regular,qihao');
});

test('旧好麦补交提示更新，原文案也不通过普通交件再登记',async()=>{
  const {controller,host}=fixture(),oldId='old';
  controller.state.items=[{id:oldId,fileKey:'local:returned',product:'杯子',script:'原文',editingQueueReason:queueReason.missingVideoDeliveryReason}];
  controller.itemTab=()=> 'returned';
  host.submit=async()=>{assert.fail('不应调用普通交件');};
  host.bindVideos=async()=>{assert.fail('不应重绑旧任务');};
  for(const copy of [undefined,'修改过的文案'])await assert.rejects(controller.resubmitReturned(oldId,copy),/更新好麦/);
});

test('拖入15条：普通片、made成品和exportMatched均传子文件夹名；重新添加清掉旧文件错误', async () => {
  const {controller, host} = fixture(), data = liuHongmeiPublishFixture();
  const files = data.rows.map((row, index) => ({
    fileKey: 'file-' + index, videoId: row.id, filename: row.file, relativePath: row.folderName + '\\' + row.file,
    ...(index === 5 ? {made: true} : {}), ...(index === 6 ? {exportMatched: true} : {}),
  }));
  controller.folderSelection = {name: '11.12发布', files};
  controller.state.items = data.rows.map((row, index) => ({...row, st: 'pub', fileKey: files[index].fileKey}));
  controller.state.localMissing = {[data.rows[5].id]: failure.FULL_VIDEO_CHANGED_MESSAGE, outside: '保留其他行的错误'};
  let sent: any[] = [];
  controller.registerFiles = async (_origin: string, refs: any[]) => {
    sent = refs;
    return {
      workspace: {items: refs.map((ref, index) => ({...ref, id: data.rows[index].id, st: 'pub'}))},
      accepted: [], restored: [], recognized: [], reposted: [], skipped: new Map(),
    };
  };
  await controller.addFolder();
  assert.deepEqual(Array.from(sent, ref => ref.folderName), data.rows.map(row => row.folderName));
  assert.equal(sent[6].videoId, data.rows[6].id);
  assert.equal(controller.state.localMissing[data.rows[5].id], undefined);
  assert.equal(controller.state.localMissing.outside, '保留其他行的错误');
  assert.equal(controller.state.items.find((row: any) => row.id === data.rows[5].id).folderName, '11.12牛肉丸去重');
  assert.equal(host.capabilities.folderExportMatch, 1);
});

test('桥接的已落库失败原话保留在发布单和最终结果，普通失败不被标成改过文件', async () => {
  const {controller, host} = fixture(), message = failure.FULL_VIDEO_CHANGED_MESSAGE;
  controller.activeJob = {id: 'job', items: ['changed', 'ordinary'].map(video_id => ({video_id, result: 'pending', can_retry: true}))};
  controller.state.run = {order: ['changed', 'ordinary'], st: {changed: 'wait', ordinary: 'wait'}, messages: {}};
  host.publish = async ({onProgress}: any) => {
    await onProgress({videoId: 'changed', status: 'failed', message, persisted: true, notStarted: true});
    await onProgress({videoId: 'ordinary', status: 'failed', message: '上次没发完，已经可以重新发了', persisted: true, notStarted: true});
  };
  await controller.performPublish(host);
  assert.equal(controller.state.localMissing.changed, message);
  assert.equal(controller.state.localMissing.ordinary, undefined);
  assert.equal(controller.state.run.messages.changed, message);
  assert.equal(controller.state.run.st.changed, 'failed');
  assert.deepEqual(Array.from(controller.activeJob.items.filter(capture.canRetryPublication), (item: any) => item.video_id), ['ordinary']);
  assert.equal(capture.publicationFailureSubtitle(0, true, Object.values(controller.state.run.messages)), message);
});
