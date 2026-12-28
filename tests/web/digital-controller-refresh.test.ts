import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as firstRun from '../../src/web/features/digital/digital-first-run';
import {sameDigitalSnapshot,captureDigitalSnapshot} from '../../src/web/features/digital/digital-snapshot';

// Exercise the actual controller with a clock and bridge; no browser, account or network.
const source=readFileSync(new URL('../../src/web/features/digital/DigitalController.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
class Clock {
  now=1_800_000_000_000;nextId=0;
  tasks=new Map<number,{at:number;work:()=>void;interval:number}>();
  setTimeout=(work:()=>void,ms=0)=>this.add(work,ms,0);
  setInterval=(work:()=>void,ms:number)=>this.add(work,ms,ms);
  clear=(id:number)=>{this.tasks.delete(id);};
  private add(work:()=>void,ms:number,interval:number){const id=++this.nextId;this.tasks.set(id,{at:this.now+ms,work,interval});return id;}
  async tick(ms:number){
    const target=this.now+ms;await flush();
    for(;;){
      const next=[...this.tasks].filter(([,v])=>v.at<=target).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
      if(!next)break;const [id,task]=next;this.now=task.at;
      if(task.interval)task.at+=task.interval;else this.tasks.delete(id);
      task.work();await flush();
    }
    this.now=target;await flush();
  }
}
function fixture({delay=10,hidden=false}={}){
  const clock=new Clock(),listeners=new Set<(e:any)=>void>(),visibility=new Set<()=>void>();
  const state:any={items:[],talents:[],hiflyTasks:[],hiflyAccounts:[],settings:{},a2e:{voices:[],plugin:{paired:true}},revision:0};
  const calls:number[]=[];let inFlight=0,maxInFlight=0,failNext=false;
  const document={hidden,addEventListener:(_:string,fn:()=>void)=>visibility.add(fn),removeEventListener:(_:string,fn:()=>void)=>visibility.delete(fn)};
  const native={getState:()=>{
    calls.push(clock.now);inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);const dto=structuredClone(state),fail=failNext;failNext=false;
    return new Promise((resolve,reject)=>clock.setTimeout(()=>{inFlight--;fail?reject(new Error('合成读取失败')):resolve(dto);},delay));
  },setTalent:async()=>{state.revision++;return state.revision;}};
  const bridge={digitalHuman:native,onEvent:(fn:(e:any)=>void)=>{listeners.add(fn);return()=>listeners.delete(fn);}};
  class Ui {props={};state:any={};onChange=()=>{};setState(p:any){Object.assign(this.state,p);this.onChange();}say(_text:string){}}
  class FakeDate extends Date {static now(){return clock.now;}}
  const exports:any={};
  runInNewContext(compiled,{exports,Date:FakeDate,document,console,Promise,performance:{now:()=>clock.now},
    setTimeout:clock.setTimeout,setInterval:clock.setInterval,clearTimeout:clock.clear,clearInterval:clock.clear,cancelAnimationFrame:()=>{},
    require:(name:string)=>{
      if(name.includes('DigitalHumanUiController'))return {DigitalHumanUiController:Ui};
      if(name==='../../lib/bridge')return {bridge:()=>bridge};
      if(name==='../motion/motion-feedback')return {beginButtonFeedback:()=>()=>{}};
      if(name==='./digital-first-run')return firstRun;
      if(name==='./digital-snapshot')return {sameDigitalSnapshot,captureDigitalSnapshot};
      return {};
    }});
  const controller=new exports.DigitalController('light');let changes=0;controller.onChange=()=>{changes++;};
  return {controller,clock,state,calls,visibility,listeners,native,
    get maxInFlight(){return maxInFlight;},get changes(){return changes;},fail(){failNext=true;},
    emit(){for(const fn of listeners)fn({type:'digital_human_updated'});},
    hide(value:boolean){document.hidden=value;for(const fn of visibility)fn();}};
}

test('setTalent 先核对达人名，空名不写宿主，有名字时只传去掉首尾空白的值',async()=>{
  const f=fixture({hidden:true}),edits:any[]=[];
  Object.assign(f.native,{setTalent:async(input:any)=>{edits.push(input);}});
  for(const talent of [undefined,"","　 "]){
    await assert.rejects(f.controller.call("setTalent",{talent,speed:1}),/先把这篇的达人填上/);
  }
  assert.equal(edits.length,0);
  await f.controller.call("setTalent",{talent:"　安然 ",speed:1.1});
  assert.deepEqual(edits.map(edit=>[edit.talent,edit.speed]),[["安然",1.1]]);
});

test('fallback cadence is one minute for badge and thirty seconds on digital page',async()=>{
  for(const active of [false,true]){
    const f=fixture();f.controller.setPageActive(active);f.controller.start();await f.clock.tick(10);
    const initial=f.calls.length;await f.clock.tick(3_600_000);
    assert.equal(f.calls.length-initial,active?120:60);assert.equal(f.maxInFlight,1);f.controller.stop();
  }
});

test('hidden startup and progress events perform no read; visibility return immediately reads latest state',async()=>{
  const f=fixture({hidden:true});f.controller.start();for(let i=0;i<50;i++)f.emit();await f.clock.tick(3_600_000);
  assert.equal(f.calls.length,0);f.state.revision=50;f.hide(false);assert.equal(f.calls.length,1);await f.clock.tick(10);
  assert.equal(f.controller.dto.revision,50);f.controller.stop();assert.equal(f.visibility.size,0);assert.equal(f.listeners.size,0);
});

test('hiding cancels a pending background read and returning does not duplicate it',async()=>{
  const f=fixture();f.controller.start();await f.clock.tick(10);f.emit();f.hide(true);await f.clock.tick(3_600_000);
  assert.equal(f.calls.length,1);f.hide(false);assert.equal(f.calls.length,2);await f.clock.tick(10);await f.clock.tick(999);
  assert.equal(f.calls.length,2);f.controller.stop();
});

test('fifty events during a read retain one trailing read and obey one start per second',async()=>{
  const f=fixture({delay:1200});f.controller.start();f.state.revision=1;for(let i=0;i<50;i++)f.emit();
  await f.clock.tick(1200);assert.equal(f.calls.length,2);assert.equal(f.maxInFlight,1);await f.clock.tick(1200);
  assert.equal(f.calls.length,2);assert.equal(f.controller.dto.revision,1);assert.ok(f.calls[1]-f.calls[0]>=1000);f.controller.stop();
});

test('continuous synthetic progress is limited to one read per second, final change is retained',async()=>{
  const f=fixture();f.controller.setPageActive(true);f.controller.start();await f.clock.tick(10);
  for(let second=0;second<5;second++)for(let event=0;event<60;event++){
    f.state.revision++;f.emit();await f.clock.tick(1000/60);
  }
  await f.clock.tick(1010);assert.equal(f.controller.dto.revision,300);assert.equal(f.maxInFlight,1);
  for(let i=1;i<f.calls.length;i++)assert.ok(f.calls[i]-f.calls[i-1]>=999.9);assert.ok(f.calls.length<=7);f.controller.stop();
});

test('button completion immediately refreshes even inside the background throttle window',async()=>{
  const f=fixture();f.controller.start();await f.clock.tick(10);const at=f.clock.now;
  const action=f.controller.call('setTalent',{talent:'验证达人',speed:1});await flush();assert.equal(f.calls.length,2);assert.equal(f.calls[1],at);
  await f.clock.tick(10);assert.equal(await action,1);assert.equal(f.controller.dto.revision,1);f.controller.stop();
});

test('a button overlapping an older read waits for a new post-action read',async()=>{
  const f=fixture({delay:200});f.controller.start();let done=false;
  const action=f.controller.call('setTalent',{talent:'验证达人',speed:1}).then(()=>{done=true;});await flush();assert.equal(f.calls.length,1);
  await f.clock.tick(200);assert.equal(f.calls.length,2);assert.equal(done,false);assert.equal(f.maxInFlight,1);
  await f.clock.tick(200);await action;assert.equal(done,true);assert.equal(f.controller.dto.revision,1);f.controller.stop();
});

test('button refresh cancels the delayed event timer and reads immediately',async()=>{
  const f=fixture();f.controller.start();await f.clock.tick(10);f.emit();assert.equal(f.calls.length,1);
  const action=f.controller.call('setTalent',{talent:'验证达人',speed:1});await flush();assert.equal(f.calls.length,2);await f.clock.tick(10);await action;
  await f.clock.tick(1000);assert.equal(f.calls.length,2);assert.equal(f.controller.dto.revision,1);f.controller.stop();
});

test('in-flight completion while hidden cannot start queued reads; hidden action is recovered once',async()=>{
  const f=fixture({delay:200});f.controller.start();f.emit();f.hide(true);const action=f.controller.call('setTalent',{talent:'验证达人',speed:1});
  await f.clock.tick(200);await action;await f.clock.tick(60000);assert.equal(f.calls.length,1);
  f.hide(false);assert.equal(f.calls.length,2);await f.clock.tick(1200);assert.equal(f.calls.length,2);assert.equal(f.controller.dto.revision,1);f.controller.stop();
});

test('repeated start and active-page effects keep a single listener, read, and polling timer',async()=>{
  const f=fixture();f.controller.setPageActive(true);f.controller.start();f.controller.start();f.controller.setPageActive(true);
  await f.clock.tick(10);assert.equal(f.calls.length,1);assert.equal(f.visibility.size,1);assert.equal(f.listeners.size,1);
  await f.clock.tick(30000);assert.equal(f.calls.length,2);f.controller.setPageActive(false);await f.clock.tick(30000);assert.equal(f.calls.length,2);
  await f.clock.tick(30000);assert.equal(f.calls.length,3);f.controller.stop();
});

test('background event storm stores one pending refresh, without accumulating promise waiters',async()=>{
  const f=fixture({delay:5000});f.controller.start();for(let i=0;i<10000;i++)f.emit();
  assert.equal(f.controller.refreshWaiters.length,0);assert.equal(f.calls.length,1);await f.clock.tick(5000);assert.equal(f.calls.length,2);
  await f.clock.tick(5000);assert.equal(f.calls.length,2);assert.equal(f.maxInFlight,1);f.controller.stop();
});

test('a synchronous bridge event inside getState cannot start an overlapping read',async()=>{
  const f=fixture(),read=f.native.getState;let emitted=false;
  f.native.getState=()=>{if(!emitted){emitted=true;f.emit();}return read();};
  f.controller.start();assert.equal(f.calls.length,1);await f.clock.tick(1010);
  assert.equal(f.calls.length,2);assert.equal(f.maxInFlight,1);f.controller.stop();
});

test('stop/start ignores the old result, keeps one in-flight read, and removes queued work',async()=>{
  const f=fixture({delay:200});f.controller.start();f.emit();f.controller.stop();f.state.revision=2;f.controller.start();
  await f.clock.tick(200);assert.equal(f.controller.dto,undefined);assert.equal(f.calls.length,2);assert.equal(f.maxInFlight,1);
  await f.clock.tick(200);assert.equal(f.controller.dto.revision,2);f.emit();f.controller.stop();const count=f.calls.length;
  await f.clock.tick(3_600_000);assert.equal(f.calls.length,count);assert.equal(f.visibility.size,0);assert.equal(f.listeners.size,0);
});

test('failed state read does not block later event refreshes',async()=>{
  const f=fixture();f.fail();f.controller.start();await f.clock.tick(10);assert.equal(f.controller.dto,undefined);
  f.state.revision=3;f.emit();await f.clock.tick(1000);assert.equal(f.controller.dto.revision,3);assert.equal(f.maxInFlight,1);f.controller.stop();
});

test('unchanged host snapshots skip the page commit, but changes and the header minute still render',async()=>{
  const f=fixture();f.controller.start();await f.clock.tick(10);assert.equal(f.changes,1);
  f.emit();await f.clock.tick(1000);assert.equal(f.changes,1);
  f.state.revision=1;f.emit();await f.clock.tick(1000);assert.equal(f.changes,2);
  await f.clock.tick(60000);assert.equal(f.changes,3);f.controller.stop();
});

test('snapshot comparison keeps base64 leaves and detects hosts mutating the same DTO object',()=>{
  const dto:any={items:[{id:'one',avatarThumbnail:'data:image/png;base64,'+'A'.repeat(100000),editing:{stage:'submitted'}}]};
  const saved=captureDigitalSnapshot(dto);assert.equal(saved.items[0].avatarThumbnail,dto.items[0].avatarThumbnail);
  assert.equal(sameDigitalSnapshot(saved,structuredClone(dto)),true);
  dto.items[0].editing.stage='ready';assert.equal(sameDigitalSnapshot(saved,dto),false);
  assert.equal(saved.items[0].editing.stage,'submitted');
  assert.equal(sameDigitalSnapshot({items:[]},{items:{}}),false);
  assert.equal(sameDigitalSnapshot({a:undefined},{b:undefined}),false);
});
