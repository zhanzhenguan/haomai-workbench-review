import {ApiError} from '../../auth/auth.js';
import {AiSettingsStore} from './ai-settings.js';
import {NativeAiJobs,NativeModelRequired,type NativeAiOperation} from './ai-native-ai.js';
import {nativeAiMessages} from '../../../shared/native-ai.js';

// Source-compatible test option only. The management server never invokes an
// outbound transport; Electron performs model and Worker requests.
export type RelayFetch=typeof fetch;
export function memberAiFailure(error:unknown,message:string):never {
  if(error instanceof NativeModelRequired)throw error;
  if(error instanceof ApiError&&(error.status<500||['AI_NETWORK','AI_TIMEOUT','AI_CANCELED','AI_FORMAT'].includes(error.code)))throw error;
  throw new ApiError(502,'AI_UNAVAILABLE',message);
}
export function relayFailure(status:number){
  const code=status===401?'AI_KEY_INVALID':status===402?'AI_BALANCE':status===403?'AI_PERMISSION':status===429?'AI_BUSY':[400,404,422].includes(status)?'AI_MODEL_INVALID':'AI_UNAVAILABLE';
  return new ApiError(502,code,nativeAiMessages[code]);
}
export async function boundedJson(response:Response,limit=2*1024*1024):Promise<any>{
  if(Number(response.headers.get('content-length'))>limit)throw new ApiError(502,'AI_FORMAT',nativeAiMessages.AI_FORMAT);
  const reader=response.body?.getReader();if(!reader)throw new ApiError(502,'AI_FORMAT',nativeAiMessages.AI_FORMAT);
  const chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>limit)throw Error();chunks.push(r.value);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{await reader.cancel().catch(()=>{});throw new ApiError(502,'AI_FORMAT',nativeAiMessages.AI_FORMAT);}
}
export class RelayClient {
  constructor(readonly settings:AiSettingsStore,_legacyFetch?:RelayFetch,readonly timeoutMs=60000,readonly jobs=new NativeAiJobs(settings),readonly operation?:NativeAiOperation){}
  forOperation(operation:NativeAiOperation){return new RelayClient(this.settings,undefined,this.timeoutMs,this.jobs,operation);}
  async request(_path:string,_init:RequestInit):Promise<any>{throw new ApiError(410,'AI_MOVED_TO_HOST','模型请求已改在好麦里发送，请更新好麦');}
  async publicWorkerRequest(_url:string,_init:RequestInit):Promise<any>{throw new ApiError(410,'SPH_MOVED_TO_HOST','视频号解析已改在好麦里处理，请更新好麦');}
  async used<T>(_userId:string,_action:string,_model:string,_work:()=>Promise<T>):Promise<T>{throw new ApiError(410,'AI_MOVED_TO_HOST','模型请求已改在好麦里发送，请更新好麦');}
  private flow(userId:string){
    if(!this.operation||this.operation.userId!==userId)throw new ApiError(403,'AI_NATIVE_REQUIRED','请在好麦里打开');
    return this.operation;
  }
  async chat<T>(userId:string,action:string,messages:unknown[],parse:(v:any)=>T,options?:{maxAttempts?:number}){return this.jobs.chat(this.flow(userId),action,messages,parse,options);}
  async completeJson(userId:string,input:{purpose:'remix-plan';messages:unknown[];signal?:AbortSignal}){
    if(input.signal?.aborted)throw new ApiError(499,'AI_CANCELED',nativeAiMessages.AI_CANCELED);
    return this.jobs.completeJson(this.flow(userId),input.messages);
  }
}
