export const NATIVE_AI_HEADER = 'sec-haomai-native';
export const NATIVE_AI_HEADER_VALUE = '1';
export interface AiModelRequest {
  model:string;
  messages:unknown[];
  stream:false;
  max_tokens?:number;
}
export interface NeedModel {
  progress?:string;
  jobId:string;
  request:AiModelRequest;
  requestHash:string;
  expiresAt:number;
  resultPath:string;
}
export interface NeedModelResponse {needModel:NeedModel}
export const isAiResultPath=(path:unknown):path is string=>typeof path==='string'&&/^\/workspace\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path)&&path.length<=240;
export type AiCompleteResult={raw:unknown;error?:never}|{error:{code:string;message?:string};raw?:never};
export interface NativeAiBridge {
  complete(input:{jobId:string;request:AiModelRequest}):Promise<AiCompleteResult>;
  models():Promise<{models:string[];fallback:boolean;message?:string}>;
  test(input:{kind:'model'|'sph'}):Promise<{ok:boolean;ms:number;message:string}>;
}
export const nativeAiMessages:Record<string,string> = {
  AI_KEY_INVALID:'钥匙不对，请管理员重新贴一下',
  AI_BALANCE:'中转站余额不够，请管理员充值后再试',
  AI_PERMISSION:'这把钥匙没有这个模型的权限，请找管理员',
  AI_BUSY:'中转站现在太忙，过一会儿再试',
  AI_MODEL_INVALID:'这个模型或请求暂时不支持，请管理员检查设置',
  AI_NETWORK:'连不上中转站，看看电脑上的代理开着没有',
  AI_TIMEOUT:'等了太久还没回，过一会儿再试',
  AI_FORMAT:'这次没写出来，再点一次',
  AI_CANCELED:'这次已取消，再点一次',
  AI_UNAVAILABLE:'这次没写出来，请稍后再试',
  SPH_UNAVAILABLE:'视频号这条暂时拿不到，过一会儿再试',
  SPH_NETWORK:'连不上云解析，看看电脑上的代理开着没有',
  SPH_TOKEN_INVALID:'视频号解析口令不对，请管理员重新贴一下',
};
export function canonicalAiValue(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(v=>canonicalAiValue(v)).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonicalAiValue(v)).join(',')+'}';
  return JSON.stringify(value);
}
