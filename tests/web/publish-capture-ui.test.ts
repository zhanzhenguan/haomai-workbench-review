import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readPublicationBatches, refreshPublicationRun, publicationNeedsCheck, publishedTimeText,publicationLoginReason,publicationBridgeRecord,canRetryPublication,publicationFailureSubtitle} from '../../src/web/features/publish/publish-capture';

const now = 1_794_000_000_000;

test('改过文件的发布结果显示原话，单独或混批都不引导这一条重发；普通未开始失败照旧', () => {
  const message = '这条视频文件改过了，重新从文件夹加一次再发';
  const changed = {video_id: 'changed', result: 'failed', not_started: 1, can_retry: true, message};
  const ordinary = {video_id: 'ordinary', result: 'failed', not_started: 1, can_retry: true, message: '上次没发完，已经可以重新发了'};
  const run = refreshPublicationRun({order: ['changed', 'ordinary'], st: {}, messages: {}}, [changed, ordinary]);
  assert.equal(run.st.changed, 'failed');
  assert.equal(run.messages.changed, message);
  assert.equal(publicationNeedsCheck(changed, now), false);
  assert.deepEqual([changed, ordinary].filter(canRetryPublication).map(item => item.video_id), ['ordinary']);
  for (const messages of [[message], [message, ordinary.message]]) {
    const subtitle = publicationFailureSubtitle(0, true, messages);
    assert.equal(subtitle, message);
    assert.doesNotMatch(subtitle, /可以重发|可以重新发/);
  }
  assert.equal(publicationFailureSubtitle(0, true, [ordinary.message]), '确认没开始的片子可以重发');
  assert.match(publicationFailureSubtitle(1, true, [message]), /请别重复发布/);
  assert.match(publicationFailureSubtitle(1, false, [message]), /先别重发/);
});
const records = (count: number) => Array.from({length: count}, (_, k) => ({publicationId: `local-${k}`}));

test('自动核对服从服务器标记，本机先知道扫码时先拦住，新成功读数覆盖旧问题',()=>{
  assert.equal(publicationNeedsCheck({result:'uncertain',autoCheck:false},now),false);
  const item={accountId:'a',accountRead:{lastOkAt:now-1}};
  const state={version:1,status:'scan_required',problems:[{accountId:'a',result:'scan_required'}]};
  assert.equal(publicationLoginReason(item,state,now),'号要先扫码');
  assert.equal(publicationLoginReason({...item,accountRead:{lastOkAt:now+1}},state,now),'');
  assert.equal(publicationLoginReason({accountId:'b'},state,now),'');
  assert.deepEqual(publicationBridgeRecord({...item,publicationId:'p',autoCheck:true,autoCheckReason:'',updatedAt:now}),{accountId:'a',publicationId:'p'});
});

test('整单401条分成200/200/1，中间一批读失败也核对最后一条', async () => {
  const sizes: number[] = [];
  const checked = await readPublicationBatches({readPublishedRecords: async input => {
    sizes.push(input.records.length);
    assert.equal(input.includeUnverified, true);
    if (sizes.length === 2) throw Error('fixture: browser context closed');
    return {reconciled: input.records.map(row => ({publicationId: row.publicationId, externalId: `platform-${row.publicationId}`, publishedAt: now})), unverified: []};
  }}, records(401), now);
  assert.deepEqual(sizes, [200, 200, 1]);
  assert.equal(checked.reconciled.length, 201);
  assert.equal(checked.unverified.size, 200);
  assert.ok(checked.reconciled.some(row => row.publicationId === 'local-400'));
});

test('旧宿主数组只接受实际认回的编号，缺少条目不会变成可以重发', async () => {
  const checked = await readPublicationBatches({readPublishedRecords: async () => [
    {publicationId: 'local-0', externalId: 'platform-one', publishedAt: now},
    {publicationId: 'outside', externalId: 'wrong-account', publishedAt: now},
    {publicationId: 'local-1', externalId: '', publishedAt: now},
    {publicationId: 'local-2', externalId: 'future', publishedAt: now + 3_600_000},
  ]}, records(4), now);
  assert.deepEqual(checked.reconciled, [{publicationId:'local-0',externalId:'platform-one',publishedAt:now}]);
  assert.deepEqual([...checked.unverified.keys()], ['local-1','local-2','local-3']);
});

test('整张表共用90秒，后面的批次和没有回话的旧好麦都留待人工核对',async context=>{
  context.mock.timers.enable({apis:['Date','setTimeout'],now});
  try{
    let calls=0;
    const check=readPublicationBatches({readPublishedRecords:async input=>{
      calls++;
      if(calls===1){context.mock.timers.tick(60_000);return {verified:input.records.map(r=>r.publicationId),unverified:[]};}
      return new Promise(()=>{});
    }},records(401),now);
    await new Promise(resolve=>setImmediate(resolve));
    context.mock.timers.tick(30_000);
    const result=await check;
    assert.equal(calls,2);assert.equal(result.unverified.size,201);
    assert.match(result.unverified.get('local-400')!,/人工/);assert.deepEqual(result.checks,[]);
  }finally{context.mock.timers.reset();}
});

test('宿主不支持或没有唯一作品时保留待核对，不把空列表当成未发', async () => {
  assert.equal((await readPublicationBatches({}, records(1), now)).unavailable, true);
  const checked=await readPublicationBatches({readPublishedRecords:async()=>({reconciled:[],unverified:[{publicationId:'local-0',reason:'两个候选，不能唯一确认'}]})},records(1),now);
  assert.equal(checked.reconciled.length,0);
  assert.equal(checked.unverified.get('local-0'),'两个候选，不能唯一确认');
});

test('1.2.22严格旧桥拒绝新可选参数时降级，读取失败不会误触降级', async () => {
  const shapes: unknown[]=[];
  const old=await readPublicationBatches({readPublishedRecords:async input=>{
    shapes.push(Object.keys(input));
    if(input.includeUnverified)throw Object.assign(Error('本机操作参数不完整'),{code:'INVALID_INPUT'});
    return [{publicationId:'local-0',externalId:'old-host-work',publishedAt:now}];
  }},records(2),now);
  assert.deepEqual(shapes,[['records','now','includeUnverified'],['records','now']]);
  assert.equal(old.reconciled[0].externalId,'old-host-work');
  assert.equal(old.unverified.size,1);
  let attempts=0;
  const offline=await readPublicationBatches({readPublishedRecords:async()=>{attempts++;throw Error('browserContext.newPage: Target page has been closed');}},records(1),now);
  assert.equal(attempts,1);
  assert.equal(offline.unverified.size,1);
});

test('收到漏掉的最终结果后更新全部行，编号换号后的定时片进入已发', () => {
  const run={order:['a','b','c'],st:{a:'uncertain',b:'ok',c:'sending'},messages:{a:'没有读到明确的发表返回',b:'已排'},phase:'review'};
  const items=[{video_id:'a',result:'published',external_id:'found-1',published_at:now,message:'已发'},
    {video_id:'b',result:'published',external_id:'changed-after-schedule',published_at:now,message:'已发'},
    {video_id:'c',result:'published',external_id:'found-3',published_at:now,message:'已发'}];
  const next=refreshPublicationRun(run,items);
  assert.deepEqual(next.st,{a:'ok',b:'ok',c:'ok'});
  assert.equal(next.phase,'done');
  assert.deepEqual(next.messages,{a:'已发',b:'已发',c:'已发'});
  assert.equal(next.publishedTimes.b,now);
});

test('Chrome中途没了，未知条和整单遗漏条均留待核对，明确未开始才显示失败', () => {
  const next=refreshPublicationRun({order:['a','b','c'],st:{a:'sending',b:'wait',c:'wait'},messages:{}},[
    {video_id:'a',result:'uncertain',message:'正在去作品列表核对'},
    {video_id:'b',result:'failed',not_started:1,message:'没开始，可以重发'},
  ]);
  assert.deepEqual(next.st,{a:'uncertain',b:'failed',c:'uncertain'});
  assert.equal(next.phase,'review');
  assert.match(next.messages.c,/还没收到最终结果/);
});

test('没有发表时间不填当前时间；定时只在到点后自动查', () => {
  const next=refreshPublicationRun({order:['a'],st:{a:'uncertain'},messages:{}},[{video_id:'a',result:'published'}]);
  assert.equal(next.publishedTimes.a,undefined);
  assert.equal(publicationNeedsCheck({result:'scheduled',scheduledAt:now+1},now),false);
  assert.equal(publicationNeedsCheck({result:'scheduled',scheduledAt:now},now),true);
  assert.equal(publicationNeedsCheck({result:'uncertain'},now),true);
  assert.equal(publicationNeedsCheck({result:'published',externalId:null},now),true);
  assert.equal(publicationNeedsCheck({result:'published',external_id:'platform-1'},now),false);
  assert.equal(publicationNeedsCheck({result:'failed',not_started:0},now),true);
  assert.equal(publicationNeedsCheck({result:'failed',notStarted:true},now),false);
});

test('按排期推定的时间明确标记，不冒充平台实际发表时刻',()=>{
  assert.equal(publishedTimeText({scheduled_at:now},now,'14:30'),'已发 · 按原定时间 14:30');
  assert.equal(publishedTimeText({scheduled_at:now},now+1_000,'14:30'),'14:30 发出');
  assert.equal(publishedTimeText({},undefined,''),'发出 · 时间待核对');
});

test('R1：完整覆盖证明才回传服务端，部分读取、外部条目和倒置时间窗不放行',async()=>{
  const checked=await readPublicationBatches({readPublishedRecords:async()=>({reconciled:[],unverified:[],checks:[
    {publicationId:'local-0',complete:true,windowFrom:now-60000,windowTo:now,checkedAt:now},
    {publicationId:'local-1',complete:false,windowFrom:now-60000,windowTo:now,checkedAt:now},
    {publicationId:'local-2',complete:true,windowFrom:now+1,windowTo:now,checkedAt:now},
    {publicationId:'outside',complete:true,windowFrom:now-60000,windowTo:now,checkedAt:now},
  ]})},records(3),now);
  assert.deepEqual(checked.checks,[{publicationId:'local-0',complete:true,windowFrom:now-60000,windowTo:now,checkedAt:now}]);
  assert.equal(checked.unverified.size,3);
});
