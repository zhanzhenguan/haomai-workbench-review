import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PerfBuffer} from '../../src/web/lib/perf';
import {PerfStore,perfBatchSchema} from '../../src/server/modules/perf/perf-service';
import {openDatabase} from '../../src/server/db';
import {addHistogram,type PerfRow,type PerfBatch} from '../../src/shared/core/perf';
const at=Date.parse('2026-11-06T12:00:00+08:00');
const identity={deviceId:'fixture',clientVersion:'1.2.23',webVersion:'index-abcdefgh.js',connection:{rtt:150,downlink:1.75,effectiveType:'4g'}};
function row(kind:PerfRow['kind'],name:string,ms:number,status='ok'):PerfRow{
 const hist:PerfRow['hist']=[];addHistogram(hist,ms);
 return {kind,name,status,page:'workbench',method:'',minute:Math.floor(at/60000)*60000,last:at,count:1,total:ms,max:ms,hist,server:0,road:ms,local:0,bytes:0};
}
test('11-minute API/page/action samples leave no timing or detail; API becomes one path-only timeout',async()=>{
 const b=new PerfBuffer(()=>at);b.enabled=true;
 for(const [kind,name] of [['api','/api/media/:id'],['page','workbench'],['action','save']] as const)b.record({kind,name,page:'workbench',status:'ok'},660000);
 assert.equal(b.details.length,0);assert.equal(b.rows.size,1);
 const error=[...b.rows.values()][0];assert.equal(error.kind,'error');assert.equal(error.name,'/api/media/:id');assert.equal(error.status,'api-timeout');assert.equal(error.max,0);
 b.record({kind:'action',name:'submit',page:'submit',status:'ok'},660000);
 assert.equal([...b.rows.values()].find(r=>r.name==='submit')?.max,660000);
 assert.ok(b.details.some(d=>d.name==='submit'&&d.ms===660000));
 let sent:PerfBatch|undefined;await b.flush(identity,async batch=>{sent=batch;return true;});
 assert.ok(sent);assert.equal(perfBatchSchema.safeParse(sent).success,true);
 assert.doesNotMatch(JSON.stringify(sent),/query|body|message|stack|https?:/);
});
test('waiting action and bridge keep counts but erase all time splits and details',()=>{
 const b=new PerfBuffer(()=>at);b.enabled=true;
 for(const [kind,name] of [['bridge','selectFolder'],['action','choose-folder']] as const)b.record({kind,name,page:'workbench',status:'ok',server:20,road:40,local:299940},300000);
 for(const r of b.rows.values()){assert.equal(r.count,1);assert.equal(r.total+r.max+r.server+r.road+r.local,0);}
 assert.equal(b.details.length,0);
});
test('server filters old waiting times, groups long work, keeps errors and rejects old >10min details',()=>{
 const db=openDatabase(':memory:');try{
 const store=new PerfStore(db,()=>at),rows=[row('bridge','selectFolder',300000),row('action','choose-folder',300000),row('action','submit',660000),row('bridge','submit',660000),row('error','selectFolder',300000,'bridge-fail'),row('action','save',2000)];
 const detail={at,kind:'api' as const,name:'/api/workspace',page:'workbench',status:'200',method:'GET',ms:660000,server:1,road:659999,local:0};
 store.ingest('',{id:randomUUID(),...identity,rows,details:[detail]});
 // Simulate already stored rows from an older tab/server.
 db.prepare('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)').run(at,'','fixture','1.2.23','index-abcdefgh.js',JSON.stringify(detail));
 db.prepare('INSERT INTO perf_details(at,user_id,device_id,client_version,web_version,data_json) VALUES(?,?,?,?,?,?)').run(at,'','fixture','1.2.23','index-abcdefgh.js',JSON.stringify({...detail,kind:'action',name:'choose-folder',status:'ok',ms:300000}));
 for(const range of ['today','week'] as const){const report=store.report(range);
 assert.equal(report.action.count,1);assert.equal(report.action.total,2000);
 assert.ok(!report.top.some(r=>['choose-folder','submit'].includes(r.name)));
 assert.ok(!report.bridges.some(r=>r.name==='selectFolder'));
 assert.equal(report.waitingCount,1);assert.equal(report.longBridges.find(r=>r.name==='submit')?.max,660000);
 assert.equal(report.errors.find(r=>r.name==='selectFolder')?.count,1);assert.equal(report.details.length,0);}
 }finally{db.close();}
});
test('timeout schema accepts fixed route templates and rejects query values and extra payload',()=>{
 const r=row('error','/api/workspace',0,'api-timeout'),batch={id:randomUUID(),...identity,rows:[r],details:[]};
 assert.equal(perfBatchSchema.safeParse(batch).success,true);
 assert.equal(perfBatchSchema.safeParse({...batch,rows:[{...r,name:'/api/workspace?fixture=value'}]}).success,false);
 assert.equal(perfBatchSchema.safeParse({...batch,rows:[{...r,message:'fixture'}]}).success,false);
});
