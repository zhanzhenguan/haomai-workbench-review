import test from 'node:test';
import assert from 'node:assert/strict';
import {observeCover,coverPriority,releaseCover} from '../../src/web/features/publish/cover-queue';

test('queued covers release their entry observer and keep visibility priority until removal',()=>{
  const original=Object.getOwnPropertyDescriptors(globalThis),instances:FakeObserver[]=[];
  class FakeObserver {
    targets=new Set<Element>();
    constructor(public callback:(entries:any[])=>void){instances.push(this);}
    observe(el:Element){this.targets.add(el);}
    unobserve(el:Element){this.targets.delete(el);}
    disconnect(){this.targets.clear();}
  }
  Object.assign(globalThis,{innerWidth:1440,innerHeight:900,IntersectionObserver:FakeObserver});
  try {
    const box=(top:number)=>({top,bottom:top+100,left:0,right:100,width:100,height:100});
    const near={isConnected:true,getBoundingClientRect:()=>box(100)} as Element;
    let starts=0;const cleanNear=observeCover(near,()=>{starts++;});
    assert.equal(starts,1);assert.equal(instances.length,1);
    assert.equal(coverPriority(near),0);
    instances[0].callback([{target:near,isIntersecting:false}]);
    assert.equal(coverPriority(near),1);
    cleanNear();releaseCover(near);assert.equal(instances[0].targets.size,0);

    const far={isConnected:true,getBoundingClientRect:()=>box(3000)} as Element;
    const cleanFar=observeCover(far,()=>{starts++;});
    const entry=instances[1];assert.equal(starts,1);assert.equal(entry.targets.size,1);
    entry.callback([{target:far,isIntersecting:true,boundingClientRect:box(1000)}]);
    assert.equal(starts,2);assert.equal(entry.targets.size,0);
    assert.equal(coverPriority(far),1);
    instances[0].callback([{target:far,isIntersecting:true}]);
    assert.equal(coverPriority(far),0);
    cleanFar();releaseCover(far);assert.equal(instances[0].targets.size,0);
  } finally {
    for(const name of ['innerWidth','innerHeight','IntersectionObserver']){
      if(original[name])Object.defineProperty(globalThis,name,original[name]);else Reflect.deleteProperty(globalThis,name);
    }
  }
});
