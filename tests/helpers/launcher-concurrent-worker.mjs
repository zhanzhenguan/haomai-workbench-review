// Separate SQLite connection and application instance. Credentials remain in memory.
import {parentPort,workerData} from 'node:worker_threads';
import {randomUUID} from 'node:crypto';
// Node 22 的 Worker 线程不继承 tsx 的加载钩子（Node 24 会），线程里直接 import .ts 会把
// db.ts 里的 './permission-flags.js' 当成真 .js 找不到。先在线程里注册 tsx，再动态加载。
import {register} from 'tsx/esm/api';
register();
const {openDatabase}=await import('../../src/server/db.ts');
const {buildApp}=await import('../../src/server/app.ts');
const db=openDatabase(workerData.file),app=await buildApp({db,config:workerData.config,now:()=>workerData.at,staticFiles:false});
parentPort.once('message',async()=>{
 try{const response=await app.inject({method:'POST',url:'/api/launcher/reserve',headers:{authorization:workerData.authorization},payload:{leaseId:workerData.leaseId,plans:[{eventId:randomUUID(),talent:'青禾',budgetFen:40,planType:'成交ROI',scheduledAt:null}]}});parentPort.postMessage({status:response.statusCode,code:response.json().code});}
 finally{await app.close();db.close();parentPort.close();}
});
parentPort.postMessage({ready:true});
