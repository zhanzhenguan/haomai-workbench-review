import {parentPort,workerData} from 'node:worker_threads';
import {openDiagnosticDatabase,runDiagnosticJob,type DiagnosticJob} from './ops-device-diagnostic-store.js';

const port=parentPort!;
const db=openDiagnosticDatabase(workerData.file);
port.on('message',({id,job}:{id:number;job:DiagnosticJob|'close'})=>{
  try{
    if(job==='close'){db.close();port.postMessage({id});port.close();}
    else port.postMessage({id,result:runDiagnosticJob(db,job)});
  }catch{port.postMessage({id,failed:true});}
});
