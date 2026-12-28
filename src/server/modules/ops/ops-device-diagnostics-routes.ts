import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from '../../../shared/core/zod.js';
import {categories,diagnosticMime,uuidPattern} from '../../../shared/core/device-diagnostics.js';
import {ApiError,DAY} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {deviceLimits} from './ops-device-diagnostic-store.js';
import type {DeviceDiagnosticQueue} from './ops-device-diagnostic-queue.js';
import {deviceHealthList,deviceRows,requireDeviceScope,requireReportingDevice,scope} from './ops-device-diagnostics.js';

export function registerDeviceDiagnostics(app:FastifyInstance,db:LedgerDatabase,queue:DeviceDiagnosticQueue,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,minVersion:string){
  const requests=new Map<string,number[]>();
  let sweepAt=0;
  const timer=setInterval(()=>{
    void queue.run({type:'clean',at:now()}).catch(()=>app.log.warn('同事电脑诊断清理稍后重试'));
  },DAY);timer.unref();
  app.addHook('onClose',async()=>{clearInterval(timer);await queue.close();});
  app.addContentTypeParser(diagnosticMime,{parseAs:'buffer',bodyLimit:deviceLimits.wire},(_req,body,done)=>done(null,body));
  const admitted=new WeakMap<FastifyRequest,{id:string;deviceId:string}>();
  const slow=(code:string,message:string)=>new ApiError(429,code,message);
  app.post('/api/device-diagnostics',{
    bodyLimit:deviceLimits.wire,
    errorHandler(error,_req,reply){
      if(error.statusCode===413){reply.code(429).send({code:'DIAGNOSTIC_SIZE',message:'诊断包超限'});return;}
      throw error;
    },
    onRequest:async(req,reply)=>{
      await auth(req);
      const {id,deviceId}=requireReportingDevice(db,req);
      const {user}=req.auth!;
      if(Number(req.headers['content-length'])>deviceLimits.wire)throw slow('DIAGNOSTIC_SIZE','诊断包超限');
      const at=now();
      if(at-sweepAt>=60000){for(const [key,times] of requests)if(at-times.at(-1)!>=60000)requests.delete(key);sweepAt=at;}
      const within=(key:string)=>(requests.get(key)??[]).filter(time=>at-time<60000);
      const deviceKey='d:'+deviceId,userKey='u:'+user.id,device=within(deviceKey),actor=within(userKey);
      if(device.length>=2||actor.length>=16||requests.size>=20000){
        reply.header('Retry-After','60');throw slow('DIAGNOSTIC_RATE','上报太频繁，请稍后重试');
      }
      device.push(at);actor.push(at);requests.set(deviceKey,device);requests.set(userKey,actor);
      admitted.set(req,{id,deviceId});
    }
  },async req=>{
    if(!Buffer.isBuffer(req.body)||req.headers['content-type']?.split(';')[0]!==diagnosticMime)throw new ApiError(415,'DIAGNOSTIC_FORMAT','只收压缩诊断批次');
    const {id,deviceId}=admitted.get(req)!;
    const result=await queue.run({type:'upload',clientId:id,deviceId,at:now(),wire:req.body});
    if('status' in result)throw new ApiError(result.status,result.code,result.status===429?'诊断包或当天额度超限，请稍后重试':'压缩诊断批次无效');
    return result;
  });
  app.get('/api/manage/device-health',{preHandler:auth},async req=>{
    const actor=req.auth!.user,at=now(),machines=deviceRows(db,actor);
    const signals=await queue.run({type:'signals',ids:machines.map(c=>c.id),at});
    return deviceHealthList(db,actor,at,minVersion,signals,machines);
  });
  app.get('/api/manage/device-health/:id',{preHandler:auth},async req=>{
    const actor=req.auth!.user;
    scope(actor);
    const {id}=z.object({id:z.string().regex(uuidPattern)}).parse(req.params);
    const {kind,before,eventId}=z.object({kind:z.enum(categories).optional(),before:z.coerce.number().int().nonnegative().optional(),eventId:z.string().regex(uuidPattern).optional()}).strict().parse(req.query);
    requireDeviceScope(db,actor,id);
    return queue.run({type:'timeline',id,kind,before,eventId,at:now()});
  });
}