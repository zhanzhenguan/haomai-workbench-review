import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PerfBuffer} from '../../src/web/lib/perf';
import {ingestHostPerf,hostPerfLabel} from '../../src/web/lib/host-perf';
import {restoreBatch} from '../../src/web/lib/perf-pending';
import {WORKFLOW_PERF_NAMES} from '../../src/shared/editing/workflow-perf';
import {perfBatchSchema,PerfStore} from '../../src/server/modules/perf/perf-service';
import {openDatabase} from '../../src/server/db';

test('交件诊断沿体验缓冲、白名单、重放到服务器入库，不保留额外内容',()=>{
  const at=Date.now(),buffer=new PerfBuffer(()=>at);buffer.enabled=true;
  ingestHostPerf(buffer,WORKFLOW_PERF_NAMES.map(name=>({kind:'host',name,at,ms:2000,ok:true,path:'private-input',message:'private-input'})),'workbench');
  const rows=[...buffer.rows.values()];assert.equal(rows.length,WORKFLOW_PERF_NAMES.length);
  const batch={id:randomUUID(),deviceId:'synthetic',clientVersion:'1.2.29',webVersion:'synthetic',connection:{rtt:null,downlink:null,effectiveType:''},rows,details:[]};
  assert.ok(perfBatchSchema.safeParse(batch).success);assert.deepEqual(restoreBatch(batch),batch);
  assert.doesNotMatch(JSON.stringify(batch),/private-input|message|path/);
  const db=openDatabase(':memory:'),store=new PerfStore(db,()=>at);
  try{
    assert.ok(store.ingest('synthetic-user',batch));
    const hosts=store.report('today').hosts;
    for(const name of WORKFLOW_PERF_NAMES){assert.ok(hosts.some(row=>row.name===name),name);assert.notEqual(hostPerfLabel(name),name);}
  }finally{db.close();}
  rows[0].name='workflow.arbitrary';assert.equal(perfBatchSchema.safeParse(batch).success,false);
});
