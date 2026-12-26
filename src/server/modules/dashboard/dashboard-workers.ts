import {createRequire} from 'node:module';
import {availableParallelism} from 'node:os';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import type {FastifyReply,FastifyRequest} from 'fastify';
import type {Dashboard,Period,TeamDashboard} from '../../../shared/core/dashboard.js';
import {getUser} from '../../auth/auth.js';
import type {Config} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {workspaceScopeVersions} from '../workspace/workspace-revisions.js';

export type DashboardWorkerOptions={file:string;config:Pick<Config,'stuckHours'|'idleDays'|'minClientVersion'|'readyHours'>};
export type DashboardReadJob={kind:'dashboard'|'team';actorId:string;at:number;period:Period};
export type DashboardReadResult={revision:number;data:Dashboard|TeamDashboard};
type Pending={job:DashboardReadJob;signal:AbortSignal;finish:(value?:DashboardReadResult)=>void};
type Slot={worker:Worker;ready:boolean;pending?:Pending;timeout?:NodeJS.Timeout};

export class DashboardWorkers {
  private slots=new Set<Slot>();
  private waiting:Pending[]=[];
  private closed=false;
  get available(){return !this.closed&&[...this.slots].some(slot=>slot.ready);}

  static async start(db:LedgerDatabase,config:DashboardWorkerOptions['config'],url?:URL) {
    if(db.memory||db.readonly)return undefined;
    const pool=new DashboardWorkers();
    const data={file:db.name,config};
    const count=Math.max(1,Math.min(2,availableParallelism()-1));
    await Promise.all(Array.from({length:count},()=>pool.open(data,url)));
    return pool.available?pool:undefined;
  }

  private async open(data:DashboardWorkerOptions,override?:URL) {
    const url=override??new URL(import.meta.url.endsWith('.ts')?'./dashboard-worker.ts':'./dashboard-worker.js',import.meta.url);
    // Keep credentials and unrelated application configuration on the server thread.
    const env:NodeJS.ProcessEnv={};
    for(const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','TZ','LANG','LC_ALL','NODE_COMPILE_CACHE','HAOMAI_ISOLATE_DEMO_DATA'])
      if(process.env[key]!==undefined)env[key]=process.env[key];
    let worker:Worker;
    try{
      const options={workerData:data,execArgv:[],env};
      worker=url.pathname.endsWith('.ts')
        ?new Worker(`require(${JSON.stringify(createRequire(import.meta.url).resolve('tsx/cjs'))});require(${JSON.stringify(fileURLToPath(url))});`,{...options,eval:true})
        :new Worker(url,options);
    }catch{return;}
    const slot:Slot={worker,ready:false};
    this.slots.add(slot);
    await new Promise<void>(resolve=>{
      const startup=setTimeout(()=>void worker.terminate(),15000);
      const failed=()=>{
        clearTimeout(startup);
        clearTimeout(slot.timeout);
        this.slots.delete(slot);
        slot.pending?.finish();
        if(this.available)this.drain();
        else while(this.waiting.length)this.waiting.shift()!.finish();
        resolve();
      };
      worker.on('error',failed);
      worker.once('exit',failed);
      worker.on('message',(message:{ready?:true;result?:DashboardReadResult})=>{
        if(!this.slots.has(slot))return;
        if(message.ready){clearTimeout(startup);slot.ready=true;resolve();return;}
        clearTimeout(slot.timeout);
        const task=slot.pending;
        slot.pending=undefined;
        task?.finish(message.result);
        this.drain();
      });
    });
  }

  run(job:DashboardReadJob,signal:AbortSignal):Promise<DashboardReadResult|undefined>{
    if(!this.available||signal.aborted||this.waiting.length>=64)return Promise.resolve(undefined);
    return new Promise(resolve=>{
      const abort=()=>finish();
      const finish=(value?:DashboardReadResult)=>{
        signal.removeEventListener('abort',abort);
        resolve(value);
      };
      signal.addEventListener('abort',abort,{once:true});
      this.waiting.push({job,signal,finish});
      this.drain();
    });
  }

  private drain(){
    if(this.closed)return;
    for(const slot of this.slots){
      if(!slot.ready||slot.pending)continue;
      let task=this.waiting.shift();
      while(task?.signal.aborted)task=this.waiting.shift();
      if(!task)return;
      slot.pending=task;
      slot.timeout=setTimeout(()=>void slot.worker.terminate(),12000);
      try{slot.worker.postMessage(task.job);}
      catch{slot.ready=false;void slot.worker.terminate();}
    }
  }

  async close(){
    this.closed=true;
    while(this.waiting.length)this.waiting.shift()!.finish();
    await Promise.all([...this.slots].map(slot=>slot.worker.terminate()));
  }
}

export async function readDashboardInWorker(
  pool:DashboardWorkers|undefined,db:LedgerDatabase,req:FastifyRequest,reply:FastifyReply,
  now:()=>number,kind:DashboardReadJob['kind'],period:Period,at:number,
) {
  if(!pool?.available||db.inTransaction)return undefined;
  const {user,session}=req.auth!;
  const controller=new AbortController(),abort=()=>controller.abort();
  reply.raw.once('close',abort);
  if(req.raw.aborted||reply.raw.destroyed)abort();
  try{
    const value=await pool.run({kind,actorId:user.id,at,period},controller.signal);
    if(!value||controller.signal.aborted)return undefined;
    // A roster update during an asynchronous read may revoke access to another
    // member's rows even when the viewer's own role did not change.
    const allowed=db.transaction(()=>{
      if(value.revision!==workspaceScopeVersions(db,'shared',[''])[0])return false;
      const current=getUser(db,user.id);
      const active=db.prepare('SELECT 1 FROM sessions WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>?')
        .get(session.id,user.id,now());
      return !!active&&!!current&&current.status==='active'&&!current.must_change_password&&
        current.role===user.role&&current.group_id===user.group_id&&current.team_lead===user.team_lead&&
        current.team_lead_id===user.team_lead_id&&current.demo===user.demo&&current.phone===user.phone;
    })();
    return allowed?value.data:undefined;
  }finally{reply.raw.off('close',abort);}
}
