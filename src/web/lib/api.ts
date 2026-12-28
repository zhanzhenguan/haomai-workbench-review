import {queueCover} from '../features/publish/cover-queue';
import {stopPerf,measuredFetch} from './perf';
import type { CurrentUser } from "../../shared/schema";
import { nativeAuthBridge } from "./bridge";
import {clearLocalCovers} from '../features/workspace/workspace-media';
import {api,acceptNativeSession,getCsrfToken,clearHttpAuth,hasNativeSession,HttpError,authHeaders,noteApiResponse} from './http';
// 通用请求封装已下沉到 lib/http.ts，这里保持原有导出面不变（对外只做 re-export）。
export {HttpError,restoreNativeSession,acceptNativeSession,setCsrf,clearConditional,api} from './http';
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
  clearHttpAuth();
  await clearPrivateMedia();
  clearLocalCovers();
  await nativeAuthBridge()?.clearSession?.();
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
  const csrf=getCsrfToken();
  if(csrf)headers['x-haomai-csrf']=csrf;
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
  if (!url || /^(data:|blob:)/.test(url) || !cover && (!hasNativeSession() || !url.startsWith("/api/"))) return Promise.resolve(url);
  if(cover&&(!mediaCache.has(url)||mediaPriorities.has(url))){let interests=mediaPriorities.get(url);if(!interests){interests=new Set();mediaPriorities.set(url,interests);}interests.add(priority);}
  if (!mediaCache.has(url))
  {
    const generation=mediaGeneration;
    const run=()=>{
      if(generation!==mediaGeneration)return Promise.reject(new Error("登录状态已变，请重新打开"));
      if(cover&&!url.startsWith('/api/'))return new Promise<string>((resolve,reject)=>{
        const image=new Image();image.src=url;image.decode().then(()=>generation===mediaGeneration?resolve(url):reject(new Error('登录状态已变，请重新打开')),reject);
      });
      return measuredFetch(url, { headers: url.startsWith('/api/')?authHeaders():{}, credentials: hasNativeSession()&&url.startsWith('/api/')?"omit":"same-origin" })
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
// The player owns video blobs so leaving can abort a native-auth body transfer.
export async function privateVideoSource(url: string, signal: AbortSignal): Promise<string> {
  if (!hasNativeSession() || !url.startsWith('/api/')) return url;
  const response = await measuredFetch(url, {headers: authHeaders(), credentials: 'omit', signal});
  noteApiResponse(response);
  if (!response.ok) throw new HttpError(response.status, 'MEDIA', '媒体暂时打不开');
  const blob = await response.blob();
  signal.throwIfAborted();
  return URL.createObjectURL(blob);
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