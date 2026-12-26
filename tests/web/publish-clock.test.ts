import assert from 'node:assert/strict';
import test from 'node:test';
import {MainUiController} from '../../src/web/generated/MainUiController';

test('workspace local counters bypass the redundant prototype-wide entrance frames',()=>{
  const names=['setInterval','requestAnimationFrame','matchMedia'],saved=Object.getOwnPropertyDescriptors(globalThis);
  let frames=0;
  try{
    Object.assign(globalThis,{setInterval:()=>1,requestAnimationFrame:()=>{frames++;return 1;},matchMedia:()=>({matches:false})});
    const c:any=new MainUiController();c.today=()=> '2026-11-18';let changes=0;c.onChange=()=>{changes++;};
    c.componentDidMount(true);
    assert.equal(c.state.p,1);assert.equal(frames,0);assert.equal(changes,1);
  }finally{for(const name of names){if(saved[name])Object.defineProperty(globalThis,name,saved[name]);else Reflect.deleteProperty(globalThis,name);}}
});

test('idle workbench and publish editing skip whole-page clock updates, with midnight and progress exceptions',()=>{
  const interval=Object.getOwnPropertyDescriptor(globalThis,'setInterval');
  const media=Object.getOwnPropertyDescriptor(globalThis,'matchMedia');
  let tick:()=>void=()=>{},day='2026-11-06';
  try{
    Object.defineProperty(globalThis,'setInterval',{configurable:true,writable:true,value:(fn:()=>void)=>{tick=fn;return 1;}});
    Object.defineProperty(globalThis,'matchMedia',{configurable:true,writable:true,value:()=>({matches:true})});
    const controller:any=new MainUiController();
    controller.today=()=>day;
    let changes=0;controller.onChange=()=>{changes++;};
    controller.componentDidMount();
    changes=0;
    Object.assign(controller.state,{sheet:'publish',run:null,fold:null});
    tick();tick();assert.equal(changes,0,'editing must not re-render every row each second');
    day='2026-11-07';tick();assert.equal(changes,1,'midnight must refresh the date and scheduling context');
    tick();assert.equal(changes,1,'editing returns to local clock ticks after midnight');
    controller.state.run={phase:'sending'};tick();assert.equal(changes,2,'publishing progress keeps its original clock');
    controller.state.run=null;controller.state.fold={stage:'pick'};tick();assert.equal(changes,3,'folder flow keeps its original clock');
    controller.state.fold=null;controller.state.sheet=null;tick();assert.equal(changes,3,'idle workbench keeps its clock local after closing');
    day='2026-11-08';tick();assert.equal(changes,4,'idle workbench still refreshes at midnight');
  }finally{
    if(interval)Object.defineProperty(globalThis,'setInterval',interval);
    if(media)Object.defineProperty(globalThis,'matchMedia',media);else Reflect.deleteProperty(globalThis,'matchMedia');
  }
});
