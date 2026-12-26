import {queueCover} from './cover-queue';
import {configurePerf,stopPerf,measuredFetch,perfMetadata} from './perf';
import type { CurrentUser } from "../../shared/schema";
import { nativeAuthBridge, type NativeSession } from "./bridge";
import {isAiResultPath,nativeAiMessages,type NeedModelResponse} from '../../shared/native-ai';
import {clearLocalCovers} from './workspace-media';
import {WEB_BUILD_HEADER} from '../../shared/web-build';
import {noteServerBuild,withWebUpload} from './build-refresh';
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
export async function loginRequest(
  phone: string,
  password: string,
  remember: boolean,
) {
  const host = nativeAuthBridge();
  if (host) {
    const device = await host.getDevice?.();
    if (!device) throw new Error("好麦没有提供设备编号");
    const result = await api<LoginResult>("/auth/token/login", {
      method: "POST",
      body: { phone, password, remember, ...device },
    });
    await acceptNativeSession(result, remember);
    return result;
  }
  return api<LoginResult>("/auth/login", {
    method: "POST",
    body: { phone, password, remember },
  });
}
export async function logoutRequest() {
  await api("/auth/logout", { method: "POST" });
  await invalidateSession();
}
export async function invalidateSession() {
  stopPerf();
  nativeSession = null;
  csrfToken = "";
  clearConditional();
  await clearPrivateMedia();
  clearLocalCovers();
  await nativeAuthBridge()?.clearSession?.();
}
function authHeaders(): Record<string, string> {
  return nativeSession
    ? {
        authorization: "Bearer " + nativeSession.token,
        "x-device-id": nativeSession.deviceId,
      }
    : {};
}
function noteApiResponse(response: Response) {
  noteServerBuild(response.headers.get(WEB_BUILD_HEADER));
}
const mediaCache = new Map<string, Promise<string>>();
export async function downloadPrivateFile(path:string,filename:string){
  await api(path+'-ticket',{method:'POST',timeoutMs:10_000});
  const link=document.createElement('a');
  link.href='/api'+path;
  link.download=filename;
  link.click();
}
function filenameFromDisposition(header:string|null,fallback:string){
  if(!header)return fallback;
  const utf8=/filename\*=UTF-8''([^;\s]+)/i.exec(header);
  if(utf8){
    try{return decodeURIComponent(utf8[1]);}catch{/* fall through */}
  }
  const plain=/filename="([^"]+)"/i.exec(header);
  return plain?.[1]||fallback;
}
export async function downloadPostFile(path:string,body:unknown,fallbackFilename:string){
  const headers:Record<string,string>={
    'x-haomai-request':'web',
    'Content-Type':'application/json',
    ...authHeaders(),
  };
  if(csrfToken)headers['x-haomai-csrf']=csrfToken;
  let response:Response;
  try{
    response=await measuredFetch('/api'+path,{
      method:'POST',
      headers,
      body:JSON.stringify(body??{}),
      credentials:'same-origin',
    });
  }catch{
    throw new HttpError(0,'NETWORK','连不上服务器，请稍后再试');
  }
  noteApiResponse(response);
  if(!response.ok){
    let data:any={};
    try{data=await response.json();}catch{/* ignore */}
    throw new HttpError(response.status,data.code||'DOWNLOAD_FAILED',data.message||'安装包下载失败，请稍后再试',data);
  }
  const filename=filenameFromDisposition(response.headers.get('content-disposition'),fallbackFilename);
  const blob=await response.blob();
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=url;
  link.download=filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),10_000);
  return {
    filename,
    headers:response.headers,
  };
}
const mediaPriorities = new Map<string, Set<()=>number>>();
let mediaGeneration=0;
export function peekPrivateMedia(url:string){return mediaCache.has(url)||/^(data:|blob:)/.test(url);}
export function privateMedia(url: string, cover=false, priority:()=>number=()=>0): Promise<string> {
  // Public external images keep native <img> loading; fetching them as blobs
  // would add a CORS requirement that the original image URLs never had.
  if (!url || /^(data:|blob:)/.test(url) || !cover && (!nativeSession || !url.startsWith("/api/"))) return Promise.resolve(url);
  if(cover&&(!mediaCache.has(url)||mediaPriorities.has(url))){let interests=mediaPriorities.get(url);if(!interests){interests=new Set();mediaPriorities.set(url,interests);}interests.add(priority);}
  if (!mediaCache.has(url))
  {
    const generation=mediaGeneration;
    const run=()=>{
      if(generation!==mediaGeneration)return Promise.reject(new Error("登录状态已变，请重新打开"));
      if(cover&&!url.startsWith('/api/'))return new Promise<string>((resolve,reject)=>{
        const image=new Image();image.src=url;image.decode().then(()=>generation===mediaGeneration?resolve(url):reject(new Error('登录状态已变，请重新打开')),reject);
      });
      return measuredFetch(url, { headers: url.startsWith('/api/')?authHeaders():{}, credentials: nativeSession&&url.startsWith('/api/')?"omit":"same-origin" })
        .then(async (r) => {
          if (url.startsWith('/api/')) noteApiResponse(r);
          if (!r.ok) throw new HttpError(r.status,'MEDIA',"媒体暂时打不开");
          const blob=await r.blob();
          if(generation!==mediaGeneration)throw new Error('登录状态已变，请重新打开');
          return URL.createObjectURL(blob);
        })
    };
    const pending=(cover?queueCover(run,()=>Math.min(...[...(mediaPriorities.get(url)||[])].map(p=>p()),1)):run())
        .catch((e) => {
          // Missing/forbidden covers stay failed for this page session. A new
          // version URL can still load; transient network failures may retry.
          if(mediaCache.get(url)===pending&&!(cover&&e instanceof HttpError&&[403,404].includes(e.status))){mediaCache.delete(url);mediaPriorities.delete(url);}
          throw e;
        }).finally(()=>{if(mediaCache.get(url)===pending)mediaPriorities.delete(url);});
    mediaCache.set(url,pending);
  }
  return mediaCache.get(url)!;
}
export async function clearPrivateMedia() {
  mediaGeneration++;
  for (const p of mediaCache.values())
    p.then(URL.revokeObjectURL).catch(() => {});
  mediaCache.clear();
  mediaPriorities.clear();
}
export function forgetPrivateMedia(url:string){
  mediaPriorities.delete(url);
  const cached=mediaCache.get(url);mediaCache.delete(url);
  cached?.then(URL.revokeObjectURL).catch(()=>{});
}
export function setCsrf(value: string) {
  csrfToken = value;
}
// The player owns video blobs so leaving can abort a native-auth body transfer.
export async function privateVideoSource(url: string, signal: AbortSignal): Promise<string> {
  if (!nativeSession || !url.startsWith('/api/')) return url;
  const response = await measuredFetch(url, {headers: authHeaders(), credentials: 'omit', signal});
  noteApiResponse(response);
  if (!response.ok) throw new HttpError(response.status, 'MEDIA', '媒体暂时打不开');
  const blob = await response.blob();
  signal.throwIfAborted();
  return URL.createObjectURL(blob);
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
type ApiOptions = { method?: string; body?: unknown; file?: File; files?: File[]; timeoutMs?: number; onUploadProgress?: (percent: number) => void; onModelProgress?:(step:string)=>void; signal?: AbortSignal; keepalive?: boolean };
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
export interface LoginResult {
  user: CurrentUser;
  csrfToken: string;
  mustChangePassword?: boolean;
}
const beijingDateText = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
const beijingClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
export const dateText = (date: Date) =>
  beijingDateText.format(date)
    .replace("星期", "周")
    .replace("日", "日 ");
export function clockParts(date: Date) {
  return beijingClock.format(date)
    .split(":");
}
// 11-09: inside 好麦 the async clipboard asks for "clipboard-sanitized-write" and the host denies every
// permission, so every copy button failed. The legacy copy command needs no permission (checked in
// Electron with the same deny-all handler), so it is the fallback.
function legacyCopy(value: string) {
  if (typeof document === "undefined" || !document.body) return false;
  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  const active = document.activeElement as HTMLElement | null;
  // 11-10: a modal window pulls focus back inside, so a field outside it loses the selection and the copy
  // command copies nothing yet says it did. Put the field inside the window that has focus.
  const host = active?.closest<HTMLElement>('[role="dialog"],[role="alertdialog"],dialog') || document.body;
  host.appendChild(field);
  field.focus({ preventScroll: true });
  field.select();
  let copied = false;
  // Only copy when the whole text is really selected; otherwise say it did not copy.
  if (document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length) {
    try { copied = document.execCommand("copy"); } catch { copied = false; }
  }
  field.remove();
  active?.focus?.({ preventScroll: true });
  return copied;
}
export async function copyText(value: string) {
  if (navigator.clipboard) {
    try { await navigator.clipboard.writeText(value); return; } catch { /* fall back below */ }
  }
  if (!legacyCopy(value)) throw new Error("这次没复制上，请选中文字复制");
}
