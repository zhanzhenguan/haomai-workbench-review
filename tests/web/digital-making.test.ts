import test from 'node:test';
import assert from 'node:assert/strict';
import {makingState,elapsedProduction,batchMaking,prepareMakingView} from '../../src/web/features/motion/digital-making';

test('four steps use real stages and never count handoff as editing completed',()=>{
  assert.deepEqual(makingState({status:'queued'}).steps,['','','','']);
  assert.deepEqual(makingState({status:'voicing'}).steps,['now','','','']);
  assert.deepEqual(makingState({status:'hifly',audioId:'audio'}).steps,['done','now','','']);
  assert.deepEqual(makingState({status:'hifly',audioId:'audio'},{status:'download'}).steps,['done','done','now','']);
  for(const status of ['folder','handed'])assert.deepEqual(makingState({status,hasVideo:true,audioId:'audio'}).steps,['done','done','done','']);
  assert.deepEqual(makingState({status:'waiting_login',audioId:'audio'}).steps,['done','wait','','']);
  assert.deepEqual(makingState({status:'failed'}).steps,['bad','','','']);
  assert.deepEqual(makingState({status:'failed',audioId:'audio'}).steps,['done','bad','','']);
  assert.equal(makingState({status:'waiting_hifly',audioId:'audio'}).kind,'queue');
});
test('human waits and document confirmation are not running or complete',()=>{
  assert.equal(makingState({status:'queued'}, {},true).kind,'wait');
  const changed=makingState({status:'folder',hasVideo:true,documentEdited:true});
  assert.equal(changed.needsPerson,true);assert.equal(changed.steps[3],'');
  assert.equal(makingState({status:'failed',hasVideo:true,audioId:'audio'}).steps[3],'');
  const summary=batchMaking([{id:'1',status:'voicing'},{id:'2',status:'folder',hasVideo:true},{id:'3',status:'waiting_login'},{id:'4',status:'failed'}],new Map());
  assert.deepEqual([summary.done,summary.making,summary.wait,summary.allDone],[1,1,2,false]);
  assert.equal(batchMaking([],new Map()).allDone,false);
  assert.equal(batchMaking([{id:'1',status:'handed'}],new Map()).allDone,true);
});
test('elapsed uses real timestamp, no queue rank or download percentage is fabricated',()=>{
  const now=1_800_000_000_000;
  assert.equal(elapsedProduction(undefined,now),'');assert.equal(elapsedProduction(now+1,now),'');
  assert.equal(elapsedProduction(now-61_000,now),'已做 1 分钟 · 一般 2–4 小时');
  assert.equal(elapsedProduction(now-7_500_000,now),'已做 2 小时 5 分 · 一般 2–4 小时');
  const v:any={batches:[{id:'b',groups:[{rows:[{id:'i',track:['配音','飞影','下载','剪辑'].map(l=>({l})),label:'旧',sub:''}]}]}]};
  prepareMakingView(v,{items:[{id:'i',batchId:'b',status:'hifly',audioId:'a'}],hiflyTasks:[{itemId:'i',status:'download'}]},new Map());
  assert.equal(v.batches[0].groups[0].rows[0].binding.current.label,'正在下载');
  assert.doesNotMatch(JSON.stringify(v),/%|第.*位|预计/);
});
test('only a remote hifly task may replace host subtext with elapsed production time',()=>{
  const item={status:'hifly',audioId:'audio'},submittedAt=1_800_000_000_000;
  assert.equal(makingState(item,{status:'remote',submittedAt}).since,submittedAt);
  for(const status of ['submitting','submitted','confirming','waiting_login','failed',undefined]){
    const state=makingState(item,{status,submittedAt,firstSubmittedAt:submittedAt-60000});
    assert.equal(state.kind,'hifly');assert.equal(state.since,undefined);
  }
  assert.equal(makingState(item,{status:'remote'}).since,undefined);
});
test('bindings and unchanged signatures survive refresh; actions use latest closure',()=>{
  const bindings=new Map(),dto:any={items:[{id:'i',batchId:'b',status:'queued'}],hiflyTasks:[]};let clicked='';
  const view=(value:string)=>({batches:[{id:'b',groups:[{rows:[{id:'i',track:[{l:'配音'}],acts:[{label:'去掉',go:()=>{clicked=value;}}]}]}]}]});
  const first=view('old');prepareMakingView(first,dto,bindings);const a:any=first.batches[0].groups[0].rows[0];
  const second=view('new');prepareMakingView(second,dto,bindings);const b:any=second.batches[0].groups[0].rows[0];
  assert.equal(a.binding,b.binding);assert.equal(a.signature,b.signature);a.binding.current.acts[0].go();assert.equal(clicked,'new');
  prepareMakingView({batches:[]},dto,bindings);assert.equal(bindings.size,0);
});
