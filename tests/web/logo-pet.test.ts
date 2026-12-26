import {test} from 'node:test';
import assert from 'node:assert/strict';
import {advanceLogoGoal,extractLogoState,hotLogoState,loginLogoState,makeLogoState,workbenchLogoState,logoCaption,logoPeriod,logoTier,type LogoContext,type LogoData,type LogoPage,type LogoState} from '../../src/web/utils/logo-pet-state';
const now=Date.parse('2026-11-13T14:00:00+08:00');
const day:LogoContext={online:true,hour:14,justHitGoal:false,now};
const all:LogoData={connection:'offline',extra:'publish-error',failureAt:now,submitFeedback:{phase:'failed'},run:{phase:'scan',st:{a:'held'}},items:[{st:'make'},{st:'pub'}],count:10};
test('工作台真实数据冲突：断网、失败、扫码、目标、制作、可发、睡觉、已发、空闲',()=>{
  assert.equal(workbenchLogoState(all,{...day,justHitGoal:true}),'off');
  const d={...all,connection:''};assert.equal(workbenchLogoState(d,{...day,justHitGoal:true}),'fail');
  d.extra=null;d.submitFeedback=null;assert.equal(workbenchLogoState(d,{...day,justHitGoal:true}),'need');
  d.run=null;assert.equal(workbenchLogoState(d,{...day,justHitGoal:true}),'party');
  assert.equal(workbenchLogoState(d,day),'work');d.items=[{st:'pub'}];assert.equal(workbenchLogoState(d,day),'ready');
  d.items=[];assert.equal(workbenchLogoState(d,{...day,hour:23}),'sleep');assert.equal(workbenchLogoState(d,day),'pub');
  assert.equal(workbenchLogoState({count:0},day),'idle');
});
test('复刻/AI：失败压过制作，制作压过排队，排队压过成品，最后才睡觉',()=>{
  const d:LogoData={versions:[{status:'failed',completedAt:now},{status:'rendering',createdAt:now-10},{status:'queued',createdAt:now-20},{status:'done',completedAt:now-30}]};
  assert.equal(makeLogoState(d,{...day,online:false}),'off');
  for(const state of ['fail','work','queue','ready']){assert.equal(makeLogoState(d,{...day,hour:1}),state);d.versions=d.versions!.slice(1);}
  assert.equal(makeLogoState(d,{...day,hour:1}),'sleep');assert.equal(makeLogoState(d,day),'idle');
});
test('提取：失败、验证、下载/识别、排队、完成按优先级；识别失败也算失败',()=>{
  const d:LogoData={jobs:[{status:'failed',completedAt:now},{status:'verify'},{status:'transcribing'},{status:'queued'},{status:'done'}]};
  assert.equal(extractLogoState(d,{...day,online:false}),'off');
  for(const state of ['fail','need','work','queue','ready']){assert.equal(extractLogoState(d,{...day,hour:1}),state);d.jobs=d.jobs!.slice(1);}
  assert.equal(extractLogoState({jobs:[{status:'done',transcriptFailed:true,completedAt:now}]},day),'fail');
  assert.equal(extractLogoState(d,{...day,hour:1}),'sleep');assert.equal(extractLogoState(d,day),'idle');
});
test('爆款：断网、写稿失败、写稿或取文案、目标、睡觉、空闲',()=>{
  const c={...day,justHitGoal:true};const d:LogoData={writeFailed:true,failureAt:now,chats:[{busy:true}]};
  assert.equal(hotLogoState(d,{...c,online:false}),'off');assert.equal(hotLogoState(d,c),'fail');d.writeFailed=false;
  assert.equal(hotLogoState(d,c),'work');d.chats=[{srcBusy:true}];assert.equal(hotLogoState(d,c),'work');d.chats=[];
  assert.equal(hotLogoState(d,c),'party');assert.equal(hotLogoState(d,{...day,hour:23}),'sleep');assert.equal(hotLogoState(d,day),'idle');
});
test('登录：断网压过错误，错误压过登录中，所有错误都结束才睡觉',()=>{
  assert.equal(loginLogoState({connection:'offline',error:true,working:true},day),'off');
  assert.equal(loginLogoState({error:true,working:true},{...day,online:false}),'off');
  assert.equal(loginLogoState({error:true,working:true},day),'fail');assert.equal(loginLogoState({working:true},day),'work');
  for(const hour of [23,0,6])assert.equal(loginLogoState({},{...day,hour}),'sleep');
  for(const hour of [7,22])assert.equal(loginLogoState({},{...day,hour}),'idle');
  assert.equal(logoCaption('sleep',0,6,'login'),'还早，等大家来');assert.equal(logoCaption('sleep',0,23,'login'),'晚上了，明天见');
});
test('目标只在首次真实跨越演一次；刷新、回落重跨、初次加载已达标都不重演',()=>{
  let next=advanceLogoGoal(undefined,29,30);assert.equal(next.hit,false);
  next=advanceLogoGoal(next.record,31,30);assert.equal(next.hit,true);
  next=advanceLogoGoal(JSON.parse(JSON.stringify(next.record)),31,30);assert.equal(next.hit,false);
  next=advanceLogoGoal(next.record,2,30);assert.equal(next.hit,false);assert.equal(advanceLogoGoal(next.record,30,30).hit,false);
  assert.equal(advanceLogoGoal(undefined,30,30).hit,false);
});

test('混剪/去重/提取：只提示北京时间今天且晚于最近开工/完成的失败，缺日期算旧卡',()=>{
  const midnight=Date.parse('2026-11-13T00:00:00+08:00');
  for(const page of ['remix','dedup','extract'] as const){
    const state=page==='extract'?extractLogoState:makeLogoState;
    const data=(rows:any[]):LogoData=>page==='extract'?{jobs:rows}:{versions:rows};
    const active=page==='extract'?'downloading':'rendering';
    assert.equal(state(data([{status:'failed',completedAt:now-2000},{status:active,createdAt:now-1000}]),day),'work',page);
    assert.equal(state(data([{status:active,createdAt:now-2000},{status:'failed',completedAt:now-1000}]),day),'fail',page);
    assert.notEqual(state(data([{status:'failed',completedAt:midnight-1}]),day),'fail',page);
    assert.equal(state(data([{status:'failed'},{status:active,createdAt:now}]),day),'work',page);
    assert.equal(state(data([{status:'failed',completedAt:now-1000},{status:'done',completedAt:now}]),day),'ready',page);
    assert.equal(state(data([{status:'failed',completedAt:now},{status:active,createdAt:now}]),day),'work','同一毫秒也必须严格更晚');
    assert.equal(state(data([{status:'failed',completedAt:midnight}]),day),'fail','北京时间零点属于今天');
  }
  assert.equal(workbenchLogoState({extra:'publish-error',failureAt:now-2000,items:[{st:'make',createdAt:now-1000}]},day),'work');
  assert.equal(workbenchLogoState({extra:'publish-error',failureAt:now-2000,items:[{st:'make',submittedAt:now-1000}]},day),'work');
  assert.notEqual(workbenchLogoState({extra:'publish-error'},day),'fail');
  assert.notEqual(hotLogoState({writeFailed:true,failureAt:midnight-1},day),'fail');
  assert.equal(hotLogoState({writeFailed:true,failureAt:now-1,actionAt:now,chats:[{busy:true}]},day),'work');
  assert.equal(hotLogoState({writeFailed:true,failureAt:now-1,chats:[{srcBusy:true,pmSourceSince:now}]},day),'work');
});
test('热闹分档、每页目标、北京时间日界和周界',()=>{
  assert.deepEqual([0,1,4,5,14,15,29,30].map(n=>logoTier(n)),[0,1,1,2,2,3,3,4]);
  assert.equal(logoTier(8,8),4);assert.equal(logoTier(30,50),4);
  assert.equal(logoPeriod('workbench',Date.parse('2026-11-13T23:59:00+08:00')),'2026-11-13');
  assert.equal(logoPeriod('hot',Date.parse('2026-11-15T23:59:00+08:00')),'2026-11-09');
  assert.equal(logoPeriod('hot',Date.parse('2026-11-16T00:00:00+08:00')),'2026-11-16');
});
test('五种平常状态原样传说明，五种注意状态覆盖；爆款目标注明全公司',()=>{
  const original='原来的说明 · 全角空格　和换行\n都保留';
  for(const page of ['workbench','hot','extract','login','remix','dedup'] as LogoPage[]){
    for(const state of ['idle','work','queue','ready','pub'] as LogoState[])assert.equal(logoCaption(state,30,14,page,original),original);
    for(const [state,expected] of [['fail','这条没做成 · 点开看看'],['need','等你处理一下'],['off','连不上好麦 · 网好了自己接着'],['sleep','晚上了，明天见']] as const)assert.equal(logoCaption(state,30,23,page,original),expected);
    const goal=logoCaption('party',30,14,page,original);assert.notEqual(goal,original);assert.match(goal!,/30 条 · 到目标了$/);
  }
  assert.equal(logoCaption('party',30,14,'hot',original),'全公司这周仿出 30 条 · 到目标了');
  const node={type:'span',props:{children:original}};
  assert.equal(logoCaption('idle',0,14,'login',node),node);
  assert.equal(logoCaption('work',0,14,'workbench',''),'');
  assert.equal(logoCaption('pub',1,14,'workbench',0),0);
});
