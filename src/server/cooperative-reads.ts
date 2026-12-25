import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';

const routes=new Set(['/api/workspace','/api/dashboard','/api/team','/api/video-data','/api/video-data/talents']);
/** Run at most one expensive read calculation per event-loop turn. A poll batch
 * otherwise runs many synchronous calculations before sockets/timers can run.
 * Queue before validation/authentication so every read uses current grants.
 * Release after serialization, before response I/O, so a slow client does not
 * hold the calculation queue. No SQLite snapshot spans a yield.
 */
export function installCooperativeReads(app:FastifyInstance,offloaded:(route:string)=>boolean=()=>false){
  type Entry={request:FastifyRequest;reply:FastifyReply;resolve:()=>void;reject:(error:Error)=>void;done:boolean;close:()=>void};
  const waiting:Entry[]=[],entries=new WeakMap<FastifyRequest,Entry>();
  let active:Entry|undefined,scheduled=false;
  const schedule=()=>{
    if(active||scheduled||!waiting.length)return;
    scheduled=true;setImmediate(()=>{
      scheduled=false;
      while(waiting.length){const entry=waiting.shift()!;if(entry.done)continue;active=entry;entry.resolve();break;}
    });
  };
  const release=(entry:Entry)=>{
    if(entry.done)return;
    entry.done=true;entry.reply.raw.off('close',entry.close);entries.delete(entry.request);
    if(active===entry)active=undefined;
    schedule();
  };
  app.addHook('preValidation',(request,reply)=>{
    const route=request.routeOptions.url||'';
    if(request.method!=='GET'||!routes.has(route)||offloaded(route))return Promise.resolve();
    return new Promise<void>((resolve,reject)=>{
      const entry:Entry={request,reply,resolve,reject,done:false,close:()=>{
        const running=active===entry;release(entry);
        if(!running)reject(new Error('request closed before read'));
      }};
      entries.set(request,entry);reply.raw.once('close',entry.close);waiting.push(entry);schedule();
    });
  });
  app.addHook('onSend',async(request,_reply,payload)=>{const entry=entries.get(request);if(entry)release(entry);return payload;});
  app.addHook('onResponse',async request=>{const entry=entries.get(request);if(entry)release(entry);});
}
