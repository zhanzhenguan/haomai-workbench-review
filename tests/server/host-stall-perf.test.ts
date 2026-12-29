import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PerfBuffer} from '../../src/web/lib/perf';
import {ingestHostPerf,hostPerfLabel} from '../../src/web/lib/host-perf';
import {restoreBatch} from '../../src/web/lib/perf-pending';
import {perfBatchSchema,PerfStore} from '../../src/server/modules/perf/perf-service';
import {openDatabase} from '../../src/server/db';
const at=Date.parse('2026-11-13T12:00:00+08:00');
const identity={deviceId:'synthetic',clientVersion:'1.2.27',webVersion:'synthetic',connection:{rtt:null,downlink:null,effectiveType:''}};
test('宿主卡顿沿原有缓冲、校验、重放和汇总上报：两次/最长500ms，隐私词不会进入',()=>{
  const buffer=new PerfBuffer(()=>at);buffer.enabled=true;
  const record=(ms:number)=>({kind:'host',name:'main.stall',ms,ok:false,at,account:'private-input',steps:[{name:'bridge.editing_status',ms,ok:false,path:'private-input'},{name:'private-input',ms,ok:false}]});
  ingestHostPerf(buffer,[record(500),record(400),{kind:'host',name:'private-input',ms:1,ok:true,at}],'workbench');
  const rows=[...buffer.rows.values()];assert.equal(rows.length,2);assert.doesNotMatch(JSON.stringify(rows),/private-input|account|path/);
  const batch={id:randomUUID(),...identity,rows,details:[]};assert.ok(perfBatchSchema.safeParse(batch).success);assert.deepEqual(restoreBatch(batch),batch);
  const db=openDatabase(':memory:'),store=new PerfStore(db,()=>at);
  try{assert.ok(store.ingest('synthetic-user',batch));for(const range of ['today','week'] as const){const report=store.report(range);assert.equal(report.stalls[0].name,'bridge.editing_status');assert.equal(report.stalls[0].count,2);assert.equal(report.stalls[0].max,500);assert.equal(report.hosts[0].name,'main.stall');assert.equal(report.hosts[0].count,2);assert.equal(report.bridges.length,0);}assert.equal(hostPerfLabel('bridge.editing_status'),'剪辑：读进度');}
  finally{db.close();}
});
test('未知名字/非法步骤拒绝，丢失归因固定为其他，坏数字不出缓冲',()=>{
  const buffer=new PerfBuffer(()=>at);buffer.enabled=true;
  ingestHostPerf(buffer,[{kind:'host',name:'main.stall',ms:500,ok:false,at,steps:[{name:'private',ms:2,ok:false}]},{kind:'host',name:'main.stall',ms:NaN,ok:false,at}],'workbench');
  assert.equal([...buffer.rows.values()].find(row=>row.kind==='stall')?.name,'main.other');
  const batch={id:randomUUID(),...identity,rows:[...buffer.rows.values()],details:[]};batch.rows[0].name='private';assert.equal(perfBatchSchema.safeParse(batch).success,false);assert.equal(restoreBatch(batch),undefined);
});
