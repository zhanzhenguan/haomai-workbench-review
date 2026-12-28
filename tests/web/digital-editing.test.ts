import test from 'node:test';
import assert from 'node:assert/strict';
import {makingState,batchMaking,prepareMakingView,type EditingStage} from '../../src/web/features/motion/digital-making';

const words={submitted:['正在剪辑','剪好后到工作台“剪映里”导入'],ready:['剪好了','去工作台“剪映里”导入'],imported:['去剪映','在剪映里导出后会自动回到“可以发”'],exported:['可以发','到工作台“可以发”安排发布'],published:['已发','已经发出去了']};
const item=(stage:EditingStage)=>({id:stage,batchId:'batch',status:'handed',audioId:'audio',hasVideo:true,editing:{stage,updatedAt:123456}});

test('five editing stages use host facts, workbench words and the fourth step',()=>{
  for(const [stage,[label,sub]] of Object.entries(words)){
    const state=makingState(item(stage as EditingStage));
    assert.deepEqual(state.steps,['done','done','done',stage==='submitted'?'now':'done']);
    assert.deepEqual(state.editing,{stage,label,sub});
    assert.equal(state.kind,stage==='submitted'?'editing':'done');
    assert.doesNotMatch(JSON.stringify(state),/挂起|回传/);
  }
});

test('old host or unknown optional progress keeps legacy display; waits/failures win',()=>{
  const legacy={...item('ready'),editing:undefined},expected=makingState(legacy);
  assert.equal(expected.steps[3],'');assert.equal(expected.kind,'done');
  for(const editing of [null,{},'ready',{stage:'future'},{stage:'constructor'},{stage:'__proto__'}])assert.deepEqual(makingState({...legacy,editing}),expected);
  for(const state of [{status:'failed'},{documentEdited:true},{status:'waiting_login'}]){
    const result=makingState({...item('ready'),...state});
    assert.equal(result.steps[3],'');assert.equal(result.editing,undefined);assert.equal(result.needsPerson,true);
  }
  assert.equal(makingState({...item('ready'),status:'hifly',hasVideo:false}).editing,undefined);
});

test('batch counts known completed editing and submitted, not handoff alone',()=>{
  const items=[item('ready'),item('exported'),item('submitted'),{id:'legacy',status:'handed'},{id:'voice',status:'voicing'}];
  const result=batchMaking(items,new Map());
  assert.equal(result.editingSummary,'2 篇剪好了，1 篇在剪');
  assert.equal(result.editingDone,2);
  assert.equal(batchMaking([item('submitted')],new Map()).editingDone,0);
  assert.deepEqual([result.done,result.making,result.wait,result.allDone],[4,1,0,false]);
  assert.equal(batchMaking([{status:'handed'}],new Map()).editingSummary,undefined);
  const v={batches:[],pastBatches:[{id:'batch',summary:'旧批次提示'},{id:'legacy',summary:'已交给剪辑'}]};
  prepareMakingView(v,{items},new Map());
  assert.equal(v.pastBatches[0].summary,'2 篇剪好了，1 篇在剪');
  assert.equal(v.pastBatches[1].summary,'已交给剪辑');
});

test('refresh updates progress and summary on stable row binding without changing actions',()=>{
  const bindings=new Map();let calls=0;
  const view=()=>({batches:[{id:'batch',groups:[{rows:[{id:'ready',label:'已交给剪辑',sub:'旧提示',track:['配音','飞影','下载','剪辑'].map(l=>({l})),acts:[{label:'查看',go:()=>calls++}]}]}]}]});
  let binding:any;
  for(const stage of Object.keys(words) as EditingStage[]){
    const dto={items:[{...item(stage),id:'ready'}]},v=view();prepareMakingView(v,dto,bindings);
    const row:any=v.batches[0].groups[0].rows[0];
    if(binding)assert.equal(row.binding,binding);binding=row.binding;
    assert.equal(binding.current.label,words[stage][0]);assert.equal(binding.current.sub,words[stage][1]);
    assert.equal(binding.current.subCls,'dm-editing-sub');
    assert.match(binding.current.trackLabel,stage==='submitted'?/剪辑在做/:/剪辑好了/);
  }
  binding.current.acts[0].go();assert.equal(calls,1);
});
