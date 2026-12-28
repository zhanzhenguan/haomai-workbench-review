// 通用 HTTP 请求封装：fetch 包装、超时与重试、错误归一、CSRF/请求头、ETag 复用。
// 对外仍由 utils/api.ts 统一 re-export，调用点无需改动。
import {configurePerf,measuredFetch,perfMetadata} from '../utils/perf';
import { nativeAuthBridge, type NativeSession } from '../utils/bridge';
import {isAiResultPath,nativeAiMessages,type NeedModelResponse} from '../../shared/native-ai';
import {WEB_BUILD_HEADER} from '../../shared/web-build';
import {noteServerBuild,withWebUpload} from '../utils/build-refresh';
import {MEDIA_RENEW_MARGIN,responseMediaExpiry} from '../../shared/media-expiry';
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public data: Record<string, any> = {},
  ) {
    super(message);
  }
}
let csrfToken = "";
let nativeSession: NativeSession | null = null;
let nativeRemember = true;
export async function restoreNativeSession() {
  const host = nativeAuthBridge();
  if (host?.getSession) {
    nativeSession = await host.getSession();
    if(nativeSession?.deviceId)configurePerf({deviceId:nativeSession.deviceId});
    try{const metadata=host.getDevice?.();if(metadata)void Promise.resolve(metadata).then(d=>configurePerf(d)).catch(()=>{});}catch{/* Optional metadata never delays or blocks login. */}
    nativeRemember = (nativeSession as (NativeSession & { remember?: boolean }) | null)?.remember ?? true;
  }
}
export async function acceptNativeSession(result: any, remember = nativeRemember) {
  if (!result.token) return;
  nativeRemember = remember;
  const host = nativeAuthBridge(),
    device = await host?.getDevice?.();
  if(device)configurePerf(device);
  if (!device?.deviceId) throw new Error("好麦没有提供设备编号");
  nativeSession = {
    token: result.token,
    expiresAt: result.expiresAt,
    deviceId: device.deviceId,
  };
  await host?.setSession?.({ ...nativeSession, remember });
}
export function getCsrfToken() {
  return csrfToken;
}
export function hasNativeSession() {
  return !!nativeSession;
}
// 登录态失效时清空请求身份与 ETag 缓存，由 api.ts 的登出流程调用。
export function clearHttpAuth() {
  nativeSession = null;
  csrfToken = "";
  clearConditional();
}
export function authHeaders(): Record<string, string> {
  return nativeSession
    ? {
        authorization: "Bearer " + nativeSession.token,
        "x-device-id": nativeSession.deviceId,
      }
    : {};
}
export function noteApiResponse(response: Response) {
  noteServerBuild(response.headers.get(WEB_BUILD_HEADER));
}
export function setCsrf(value: string) {
  csrfToken = value;
}
// 11-04: a GET answered with an ETag (the workspace poll) is kept; the next call sends If-None-Match and a 304 reuses it.
// Retain immutable JSON so a large GET does not parse and then clone thousands
// of films before its first render. Each 304 still returns a fresh object.
const conditional = new Map<string, {tag: string; data: string; at: number; expiresAt:number}>();
let conditionalGeneration = 0;
export function clearConditional() { conditionalGeneration++; conditional.clear(); }
// fetch has no upload progress, so file uploads that show a percentage use XHR and hand back a Response.
function progressFetch(url: string, method: string, headers: Record<string, string>, body: BodyInit | undefined, onProgress: (percent: number) => void, signal?: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.min(100, Math.round(e.loaded / e.total * 100))); };
    xhr.onload = () => {
      const headers = new Headers({ "content-type": xhr.getResponseHeader("content-type") || "text/plain" });
      const build = xhr.getResponseHeader(WEB_BUILD_HEADER);
      if (build) headers.set(WEB_BUILD_HEADER, build);
      const body = [204,205,304].includes(xhr.status) ? null : xhr.responseText;
      resolve(new Response(body, { status: xhr.status, headers }));
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = () => reject(Error("upload failed"));
    const abort=()=>xhr.abort();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, {once:true});
    xhr.addEventListener('loadend',()=>signal?.removeEventListener('abort',abort),{once:true});
    xhr.send(body as XMLHttpRequestBodyInit);
  });
}
export type ApiOptions = { method?: string; body?: unknown; file?: File; files?: File[]; timeoutMs?: number; onUploadProgress?: (percent: number) => void; onModelProgress?:(step:string)=>void; signal?: AbortSignal; keepalive?: boolean };
export async function api<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const upload = !!(options.file || options.files || options.onUploadProgress);
  if (upload) return withWebUpload(() => apiAttempt<T>(path, {...options, method}));
  // 11-14: only idempotent PATCH/PUT get the default 20s (paste-save safety net); POST/DELETE may legitimately run long, so they keep no default.
  const retryable = ['PATCH', 'PUT'].includes(method);
  const timeoutMs = options.timeoutMs ?? (retryable ? 20_000 : undefined);
  const attempts = retryable ? 2 : 1;
  for (let attempt = 0; ; attempt++) {
    try { return await apiAttempt<T>(path, {...options, method, timeoutMs}); }
    catch (error) {
      if (!(error instanceof HttpError) || error.code !== 'TIMEOUT' || attempt + 1 >= attempts) throw error;
    }
  }
}
async function apiAttempt<T = any>(
  path: string,
  options: ApiOptions,
): Promise<T> {
  const controller = options.timeoutMs && options.timeoutMs > 0 ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(new DOMException('后台请求等太久', 'TimeoutError')), options.timeoutMs) : undefined;
  const signal=controller&&options.signal?AbortSignal.any([controller.signal,options.signal]):options.signal||controller?.signal;
  try {
  const method = options.method || "GET";
  const headers: Record<string, string> = {
    "x-haomai-request": "web",
    ...authHeaders(),
  };
  if(nativeAuthBridge()?.ai?.complete)headers['x-haomai-ai-bridge']='1';
  if (!["GET", "HEAD"].includes(method) && csrfToken)
    headers["x-haomai-csrf"] = csrfToken;
  let body: BodyInit | undefined;
  if (options.file || options.files) {
    const form = new FormData();
    for(const file of options.files || [options.file!])form.append("file", file);
    body = form;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const generation = conditionalGeneration;
  const kept = method === "GET" ? conditional.get(path) : undefined;
  if (kept && kept.expiresAt-Date.now()>MEDIA_RENEW_MARGIN) headers["If-None-Match"] = kept.tag;
  let response: Response;
  try {
    response = options.onUploadProgress
      ? await progressFetch("/api" + path, method, headers, body, options.onUploadProgress, signal)
      : await measuredFetch("/api" + path, {
      method,
      headers,
      body,
      credentials: "same-origin",
      signal,
      ...(options.keepalive?{keepalive:true}:{}),
      ...(method === "GET" ? {cache: "no-store" as RequestCache} : {}),
    });
  } catch {
    throw new HttpError(0, "NETWORK", "连不上服务器，请稍后再试");
  }
  noteApiResponse(response);
  if (path.split("?")[0] === "/workspace") {
    if(method==='GET'&&(response.ok||response.status===304))window.dispatchEvent(new Event('haomai:workspace-roster'));
  }
  if (response.status === 304 && kept) {
    const copy = JSON.parse(kept.data);
    if (typeof copy?.now === "number") copy.now += Date.now() - kept.at;
    return copy as T;
  }
  let data:any,raw:string;
  try{raw=await response.text();data=JSON.parse(raw);}catch{throw new HttpError(response.status||502,"BAD_RESPONSE",response.status===413?"文件太大了，请缩小后再试":"服务器暂时没回好，过一会儿再试");}
  if (!response.ok)
    throw new HttpError(response.status, data.code, data.message, data);
  if (data.csrfToken) setCsrf(data.csrfToken);
  if(data.user?.id)configurePerf({userId:data.user.id,enabled:data.perfEnabled!==false},async batch=>{
    const r=await fetch('/api/perf',{method:'POST',keepalive:true,credentials:'same-origin',headers:{...authHeaders(),...perfMetadata(),'x-haomai-request':'web','Content-Type':'application/json',...(csrfToken?{'x-haomai-csrf':csrfToken}:{})},body:JSON.stringify(batch)});noteApiResponse(r);if(r.headers.get('x-haomai-perf-enabled')==='0')configurePerf({enabled:false});return r.ok;
  });
  if(typeof data.config?.perfEnabled==='boolean')configurePerf({enabled:data.config.perfEnabled});
  if(data.needModel)return resolveModel<T>(data,options.onModelProgress);
  const tag = method === "GET" ? response.headers.get("etag") : null;
  if (method === "GET" && generation === conditionalGeneration) {
    // Ad-account expiresAt is the platform login expiry, not a media URL expiry.
    // Offline accounts must not disable ETag reuse for the entire ledger.
    const mediaData=path.split('?')[0]==='/ad/overview'?{...data,accounts:undefined}:data;
    if (tag) conditional.set(path, {tag, data: raw, at: Date.now(),expiresAt:Math.min(Number(response.headers.get('x-haomai-media-expires-at'))||Infinity,responseMediaExpiry(mediaData))});
    else conditional.delete(path);
  }
  return data;
  } catch (error) {
    if (controller?.signal.aborted) throw new HttpError(0, 'TIMEOUT', '网有点慢，正在重试');
    throw error;
  } finally { clearTimeout(timer); }
}
async function resolveModel<T>(initial:NeedModelResponse,onProgress?:(step:string)=>void):Promise<T>{
  const ai=nativeAuthBridge()?.ai;if(!ai?.complete)throw new HttpError(403,'AI_NATIVE_REQUIRED','请在好麦里打开');
  let value:any=initial;
  for(let step=0;value?.needModel&&step<8;step++){
    const need=value.needModel;
    if(need.progress)onProgress?.(need.progress);
    if(!isAiResultPath(need.resultPath))throw new HttpError(502,'AI_FORMAT','这次请求没回好，请重新点一次');
    let body;try{const result=await ai.complete({jobId:need.jobId,request:need.request});body={action:'modelResult',jobId:need.jobId,...(result.error?{error:{code:Object.hasOwn(nativeAiMessages,result.error.code)?result.error.code:'AI_UNAVAILABLE'}}:{raw:result.raw})};}
    catch(e){const code=String((e as any)?.code||'AI_UNAVAILABLE');body={action:'modelResult',jobId:need.jobId,error:{code:Object.hasOwn(nativeAiMessages,code)?code:'AI_UNAVAILABLE'}};}
    // A single HTTP step is used here so the limit also covers malformed or
    // repeated jobs; recursion through api() would reset that limit.
    const response=await measuredFetch('/api'+need.resultPath,{method:'POST',credentials:'same-origin',headers:{...authHeaders(),'x-haomai-request':'web','x-haomai-ai-bridge':'1','Content-Type':'application/json',...(csrfToken?{'x-haomai-csrf':csrfToken}:{})},body:JSON.stringify(body)}).catch(()=>{throw new HttpError(0,'NETWORK','连不上服务器，请稍后再试');});
    noteApiResponse(response);
    try{value=await response.json();}catch{throw new HttpError(502,'BAD_RESPONSE','服务器暂时没回好，过一会儿再试');}
    if(!response.ok)throw new HttpError(response.status,value.code,value.message,value);
  }
  if(value?.needModel)throw new HttpError(502,'AI_FORMAT','这次没写出来，再点一次');return value;
}