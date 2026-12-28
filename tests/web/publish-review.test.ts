import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PublishReviewStore} from '../../src/web/features/publish/publish-review';
import {ReviewMarks,nextUnreviewed} from '../../src/web/features/publish/review-marks';
import {deliveryDay,groupDiscardedVideos,selectedDiscardEvents} from '../../src/web/features/workspace/discarded-videos';
import {clearWorkspaceSelection,emptyWorkspaceFilter,WorkspaceFilterCache} from '../../src/web/features/publish/workspace-filter';
import {groupPublishDates} from '../../src/web/lib/publish-dates';

const now = Date.parse('2026-11-17T14:30:00+08:00');
const items = [
  {id:'a', st:'pub', sel:true, submittedAt:now, fileKey:'digital:sample'},
  {id:'b', st:'pub', sel:false, submittedAt:now-86400000, line:'dedup'},
  {id:'c', st:'pub', sel:true, submittedAt:now-86400000},
  {id:'d', st:'pub', sel:false, submittedAt:now},
];
const ready = () => new PublishReviewStore('member', () => {});

test('发布单、勾选、日期和筛选各自独立，计数只算接口给出的范围', () => {
  const store = ready();
  assert.deepEqual(store.add(['a','b','a']),['a','b']);
  const checks = clearWorkspaceSelection(items);
  assert.ok(checks.every(row=>!row.sel));
  assert.deepEqual(groupPublishDates(checks,now).map(day=>store.count(day.ids)),[1,1]);
  const filter = new WorkspaceFilterCache().read(checks,new Map(),new Map(),undefined,{...emptyWorkspaceFilter, source:'digital'});
  assert.equal(store.count([...filter.tabs.pub.ids]),1);
  assert.deepEqual(store.snapshot.ids,['a','b']);
});

test('已审、加单和勾选各自独立，按人保存且批量计数只算传入的片子', (t) => {
  const storage = new Map<string,string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const sheet = ready(), marks = new ReviewMarks('member');
  const observed: string[] = [];
  marks.subscribeRow('a',()=>observed.push('a'));
  marks.subscribeRow('b',()=>observed.push('b'));
  sheet.add(['d']);
  assert.equal(marks.count(['d']),0);
  marks.set(['a','b','a'],true);
  assert.deepEqual(observed,['a','b']);
  assert.deepEqual(sheet.snapshot.ids,['d']);
  assert.equal(nextUnreviewed(['a','b','c','d'],'a',marks),'c');
  assert.equal(nextUnreviewed(['a','b','c','d'],'d',marks),'c');
  const scoped = clearWorkspaceSelection(items);
  assert.deepEqual(groupPublishDates(scoped,now).map(day=>marks.count(day.ids)),[1,1]);
  const filter = new WorkspaceFilterCache().read(scoped,new Map(),new Map(),undefined,{...emptyWorkspaceFilter, source:'digital'});
  assert.equal(marks.count([...filter.tabs.pub.ids]),1);
  assert.equal(new ReviewMarks('member').count(['a','b','d']),2);
  assert.equal(new ReviewMarks('other').count(['a','b']),0);
  marks.set(['a'],false);
  assert.equal(new ReviewMarks('member').has('a'),false);
  assert.equal(new ReviewMarks('member').has('b'),true);
  assert.deepEqual(observed,['a','b','a']);
});

test('本机存储不可用时还能盖章和撤章', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get:()=>{throw Error('disabled');}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const marks = new ReviewMarks('member');
  marks.set(['a'],true);
  assert.equal(marks.has('a'),true);
  marks.set(['a'],false);
  assert.equal(marks.has('a'),false);
});

test('旧已审只补交当前账号还在的片；清空本机后从服务器恢复，取消后只读缓存不重传', async t => {
  const storage = new Map<string,string>([
    ['haomai.review-marks.v1:member',JSON.stringify(['a','b','gone','a'])],
    ['haomai.review-marks.v1:other',JSON.stringify(['c'])],
  ]);
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const first = new ReviewMarks('member');
  const available = [{id:'a',st:'pub'},{id:'b',st:'done',when:'已发'}];
  first.accept({revision:0,ids:[]},available);
  const receipt = {revision:1,ids:['a']};
  await first.flush(async changes=>{
    assert.deepEqual(changes,[{id:'a',marked:true}]);
    return receipt;
  },()=>true,()=>assert.fail('should save'));
  assert.ok(first.has('a'));
  assert.equal(first.has('b'),false);
  assert.equal(first.has('gone'),false);
  assert.equal(first.has('c'),false);
  assert.deepEqual(JSON.parse(storage.get('haomai.review-marks.v1:other')!),['c']);
  const cached = new ReviewMarks('member');
  cached.accept({revision:2,ids:[]},available);
  assert.equal(cached.hasPending,false);
  assert.equal(cached.has('a'),false);
  storage.clear();
  const restarted = new ReviewMarks('member');
  restarted.accept(receipt,available);
  assert.ok(restarted.has('a'));
  assert.equal(restarted.hasPending,false);
});

test('断网先显示，失败保留待交，重试后补交；旧回包和在途回执不覆盖新操作', async t => {
  const storage = new Map<string,string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const first = new ReviewMarks('member');
  first.accept({revision:0,ids:[]},items);
  first.set(['a','b'],true);
  assert.equal(first.count(['a','b']),2);
  let warnings = 0;
  const offline=async()=>{throw Error('offline');};
  await first.flush(offline,()=>true,()=>warnings++);
  await first.flush(async()=>({revision:NaN,ids:[]}),()=>true,()=>warnings++);
  assert.equal(warnings,1);
  const retry = new ReviewMarks('member');
  assert.equal(retry.count(['a','b']),2);
  const sent: unknown[] = [];
  await retry.flush(async changes=>{
    sent.push(changes);
    if (sent.length===1) {
      retry.set(['b'],false);
      return {revision:2,ids:['a','b']};
    }
    return {revision:3,ids:['a']};
  },()=>true,()=>assert.fail('should save'));
  assert.deepEqual(sent,[[{id:'a',marked:true},{id:'b',marked:true}],[{id:'b',marked:false}]]);
  retry.accept({revision:2,ids:['a','b']},items);
  assert.ok(retry.has('a'));
  assert.equal(retry.has('b'),false);
  assert.equal(retry.hasPending,false);
});

test('按北京时间收掉日分组，放回请求只引用被勾中的收掉事件，交件日期另算', () => {
  const at = Date.parse('2026-11-18T00:30:00+08:00');
  const delivered = at - 5*86400000;
  const videos = [
    {videoId:'a',eventId:'a-drop',name:'甲',at:at-3600000,submittedAt:delivered,reason:'manual' as const},
    {videoId:'b',eventId:'b-drop',name:'乙',at,submittedAt:delivered,reason:'unwanted' as const},
    {videoId:'c',eventId:'c-drop',name:'丙',at,submittedAt:at,reason:'unwanted' as const},
    {videoId:'d',eventId:'d-drop',name:'丁',at:at-4*86400000,reason:'unwanted' as const},
  ];
  const replaced = {...videos[1],reason:'editing_replaced' as const};
  assert.equal(groupDiscardedVideos([replaced,videos[2]],at)[0].expiry,'7 天后移出列表');
  assert.deepEqual(selectedDiscardEvents([replaced],new Set([replaced.eventId])),[]);
  const groups = groupDiscardedVideos(videos,at);
  assert.deepEqual(groups.map(({title,expiry,rows})=>[title,expiry,rows.length]),[
    ['今天 11.18 收掉的','7 天后清掉',2],['昨天 11.17 收掉的','6 天后清掉',1],['11.14 收掉的','3 天后清掉',1],
  ]);
  assert.equal(deliveryDay(groups[0].rows[0].submittedAt),'2026-11-13');
  assert.equal(deliveryDay(groups[2].rows[0].submittedAt),'unknown');
  assert.deepEqual(selectedDiscardEvents(videos,new Set(['b-drop','old-event','c-drop'])),[
    {videoId:'b',eventId:'b-drop'},{videoId:'c',eventId:'c-drop'},
  ]);
});

test('本机重开恢复发布单和失败原因，按人分开，清空后也保留空单', (t) => {
  const storage = new Map<string,string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const sync: string[][] = [];
  const first = new PublishReviewStore('member',ids=>sync.push([...ids]));
  first.add(['a','b']);
  first.applyResults([{video_id:'b',result:'failed',message:'没找到视频文件'}],value=>value || '');
  const reopened = ready();
  assert.deepEqual(reopened.snapshot.ids,['a','b']);
  assert.equal(reopened.status('b'),'没找到视频文件');
  assert.deepEqual(sync,[['a','b']]);
  assert.deepEqual(new PublishReviewStore('other',()=>{}).snapshot.ids,[]);
  reopened.remove(['a','b']);
  const empty = ready();
  empty.importNative(['a'],items);
  assert.deepEqual(empty.snapshot.ids,[]);
});

test('同账号已打开的两个实例交错加单、盖章和撤销时保留双方操作', (t) => {
  const storage = new Map<string,string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const saved: string[][] = [];
  const first = new PublishReviewStore('member',ids=>saved.push([...ids]));
  const second = new PublishReviewStore('member',ids=>saved.push([...ids]));
  const firstMarks = new ReviewMarks('member'), secondMarks = new ReviewMarks('member');
  first.add(['a']);
  firstMarks.set(['a'],true);
  second.add(['b']);
  secondMarks.set(['b'],true);
  assert.deepEqual(ready().snapshot.ids,['a','b']);
  assert.equal(new ReviewMarks('member').count(['a','b']),2);
  first.remove(['a']);
  firstMarks.set(['a'],false);
  second.add(['c']);
  secondMarks.set(['c'],true);
  assert.deepEqual(ready().snapshot.ids,['b','c']);
  assert.equal(new ReviewMarks('member').has('a'),false);
  assert.equal(new ReviewMarks('member').count(['b','c']),2);
  assert.deepEqual(saved.at(-1),['b','c']);
});

test('兼容旧版浏览器草稿，延迟返回的宿主草稿不会复活另一页已拿出的片', (t) => {
  const storage = new Map<string,string>([
    ['haomai.publish-review.v1:legacy',JSON.stringify({ids:['a'],failures:{a:'本机片子不在'}})],
    ['haomai.review-marks.v1:legacy',JSON.stringify(['a'])],
  ]);
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const legacy = new PublishReviewStore('legacy',()=>{});
  assert.equal(legacy.needsNativeDraft,false);
  assert.equal(legacy.status('a'),'本机片子不在');
  assert.equal(new ReviewMarks('legacy').has('a'),true);

  const first = ready(), second = ready();
  first.add(['c']);
  second.remove(['a']);
  first.importNative(['a','b'],items);
  second.importNative(['a','b'],items);
  assert.deepEqual(ready().snapshot.ids,['b','c']);
});

test('加进发布单时记下哪些已审是顺带打的，刷新后还在，拿出后清掉；旧数据没有这一笔', (t) => {
  const storage = new Map<string,string>([
    ['haomai.publish-review.v1:marks',JSON.stringify({ids:['old'],failures:{}})],
  ]);
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value),
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const sheet = new PublishReviewStore('marks',()=>{});
  assert.deepEqual(sheet.add(['a','b','c'],new Set(['a','c'])),['a','b','c']);
  // 已经在发布单里的再加一次，不改原来那一笔。
  sheet.add(['a'],new Set());
  const reopened = new PublishReviewStore('marks',()=>{});
  assert.deepEqual(reopened.addMarksOf(['a','b','c','old']),{marked:['a','c'],unknown:['old']});
  reopened.remove(['a','old']);
  reopened.add(['a'],new Set());
  assert.deepEqual(new PublishReviewStore('marks',()=>{}).addMarksOf(['a','b','c']),{marked:['c'],unknown:[]});
  assert.deepEqual(Object.keys(JSON.parse(storage.get('haomai.publish-review.v1:marks')!).addMarks).sort(),['a','b','c']);
});

test('同一收掉日的片子按各自的时刻到期，当天显示北京时间', () => {
  const now = Date.parse('2026-11-18T14:30:00+08:00');
  const videos = [-1,0,1,60*60000].map((offset,index)=>({
    videoId:String(index),eventId:'drop-'+index,name:String(index),at:now-7*86400000+offset,reason:'manual' as const,
  }));
  const [group] = groupDiscardedVideos(videos,now);
  assert.deepEqual(group.rows.map(row=>row.eventId),['drop-2','drop-3']);
  assert.equal(group.expiry,'今天 14:30 起到期');
  assert.deepEqual(groupDiscardedVideos(videos,now+60*60000),[]);
});

test('本机存储被禁用时，旧草稿与恢复途中加的视频合并，过滤撤回或过期的行', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get:()=>{throw Error('disabled');}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else Reflect.deleteProperty(globalThis,'localStorage');});
  const store = ready();
  store.add(['c']);
  store.remove(['b']);
  store.importNative(['a','b','missing','c'],items);
  assert.deepEqual(store.snapshot.ids,['a','c']);
});

test('发布成功和定时成功移出单，失败保留原因，撤回也移出，单张订阅只更新被改的行', () => {
  const store = ready();
  const observed: string[] = [];
  store.subscribeRow('a',()=>observed.push('a'));
  store.subscribeRow('b',()=>observed.push('b'));
  store.add(['a','b','c','d']);
  assert.deepEqual(observed.splice(0),['a','b']);
  store.applyResults([
    {video_id:'a',result:'published'},
    {video_id:'b',result:'failed',message:'本机文件不在'},
    {video_id:'d',result:'scheduled'},
  ],value=>value || '没发出去');
  assert.equal(store.status('a'),'sent');
  assert.equal(store.status('d'),'scheduled');
  assert.equal(store.status('b'),'本机文件不在');
  assert.deepEqual(observed,['a','b']);
  store.reconcile([{id:'a',st:'done'},{id:'b',st:'pub'}]);
  assert.deepEqual(store.snapshot.ids,['b']);
  store.remove(['b']);
  assert.equal(store.status('b'),'');
});
