import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import type {DiagnosticJob,DiagnosticResult} from './ops-device-diagnostic-store.js';
import {ApiError} from '../../auth/auth.js';

const unavailable=()=>new ApiError(429,'DIAGNOSTIC_BUSY','诊断服务正在处理，请稍后重试');
type Work={finish:(result:unknown)=>void;fail:()=>void};
export class DeviceDiagnosticQueue {
  private worker?:Worker;
  private pending=new Map<number,Work>();
  private sequence=0;
  private closed=false;
  constructor(private file:string){}

  private open(){
    if(this.worker)return this.worker;
    const url=new URL(import.meta.url.endsWith('.ts')?'./ops-device-diagnostic-worker.ts':'./ops-device-diagnostic-worker.js',import.meta.url);
    const env=Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','TZ'].map(key=>[key,process.env[key]]));
    const options={workerData:{file:this.file},execArgv:[],env};
    const worker=url.pathname.endsWith('.ts')
      ?new Worker(`require(${JSON.stringify(createRequire(import.meta.url).resolve('tsx/cjs'))});require(${JSON.stringify(fileURLToPath(url))});`,{...options,eval:true})
      :new Worker(url,options);
    this.worker=worker;
    const fail=()=>{
      if(this.worker!==worker)return;
      this.worker=undefined;
      for(const item of this.pending.values())item.fail();
      this.pending.clear();
    };
    worker.on('error',fail);
    worker.once('exit',fail);
    worker.on('message',({id,result,failed})=>{
      const item=this.pending.get(id);
      this.pending.delete(id);
      if(failed)item?.fail();else item?.finish(result);
      if(!this.pending.size)worker.unref();
    });
    worker.unref();
    return worker;
  }

  run<J extends DiagnosticJob>(job:J):Promise<DiagnosticResult[J['type']]>{
    if(this.closed||this.pending.size>=64)return Promise.reject(unavailable());
    return this.send(job) as Promise<DiagnosticResult[J['type']]>;
  }
  private async send(job:DiagnosticJob|'close'){
    const worker=this.open(),id=++this.sequence;
    return new Promise<unknown>((resolve,reject)=>{
      this.pending.set(id,{finish:resolve,fail:()=>reject(unavailable())});
      worker.ref();
      try{worker.postMessage({id,job});}
      catch{this.pending.delete(id);if(!this.pending.size)worker.unref();reject(unavailable());}
    });
  }
  async close(){
    this.closed=true;
    const worker=this.worker;
    if(!worker)return;
    try{await this.send('close');}
    finally{await worker.terminate();}
  }
}
