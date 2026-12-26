import {createHash,createHmac,randomUUID} from 'node:crypto';
import type {Config,WorkflowStorage} from '../../infra/config.js';

// 内部工作流桶（WORKFLOW_COS_*）自己的签名和限额。算法与 video-preview-storage.ts 的 signCos 相同，
// 但各管各的桶：这里改任何东西都不会影响广州旧桶的小样、图片和封面。
export type WorkflowObjectKind='raw'|'final'|'preview';
export const workflowObjectKinds=['raw','final','preview'] as const;
export const WORKFLOW_UPLOAD_TTL=3600_000;
export const WORKFLOW_PLAY_TTL=30*60_000;
export const WORKFLOW_OBJECT_LIMIT:Record<WorkflowObjectKind,number>={preview:50*1024*1024,final:1024**3,raw:1024**3};
export const WORKFLOW_MIME='video/mp4';

const KEY=/^(raw|final|preview)(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}){1,5}$/;
/** 只认三个前缀；绝对路径、空段、`..`、反斜杠、中文和控制字符一律不认。 */
export const workflowKeyKind=(key:unknown):WorkflowObjectKind|undefined=>
  typeof key==='string'&&key.length<=400&&!key.includes('..')&&KEY.exec(key)?.[0]===key?key.split('/',1)[0] as WorkflowObjectKind:undefined;
function checkedKey(key:string){
  const kind=workflowKeyKind(key);
  if(!kind)throw new Error('云端对象名不合规，只允许 raw/、final/、preview/ 三个前缀');
  return kind;
}
/** 例：preview/g2/202612/<uuid>.mp4。组编号和月份只为在桶里好找，权限以数据库记录为准。 */
export function newWorkflowKey(kind:WorkflowObjectKind,groupId:string,now:number){
  const month=new Date(now+8*3600_000).toISOString().slice(0,7).replace('-','');
  const group=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(groupId)?groupId:'x'+createHash('sha256').update(groupId).digest('hex').slice(0,12);
  const key=[kind,group,month,randomUUID()+'.mp4'].join('/');
  checkedKey(key);return key;
}

const sha1=(value:string)=>createHash('sha1').update(value).digest('hex');
const hmac=(key:string,value:string)=>createHmac('sha1',key).update(value).digest('hex');
const encode=(value:string)=>encodeURIComponent(value).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());

export function signWorkflowCos(storage:WorkflowStorage,method:'PUT'|'HEAD'|'GET',key:string,now:number,options:{until:number;bytes?:number;mime?:string}){
  checkedKey(key);
  const url=new URL('/'+key,storage.cosOrigin),headers:Record<string,string>={host:url.host};
  if(method==='PUT'){headers['content-type']=options.mime??WORKFLOW_MIME;headers['content-length']=String(options.bytes??0);}
  const names=Object.keys(headers).sort(),canonical=names.map(name=>name+'='+encode(headers[name])).join('&');
  // 播放链接的开始时间往前拨 60 秒：服务器时钟比 COS 快几秒时不至于 403。
  const start=Math.floor(now/1000),interval=(method==='GET'?start-60:start)+';'+Math.floor(options.until/1000);
  const http=method.toLowerCase()+'\n'+url.pathname+'\n\n'+canonical+'\n';
  url.search=new URLSearchParams({
    'q-sign-algorithm':'sha1','q-ak':storage.secretId,'q-sign-time':interval,'q-key-time':interval,
    'q-header-list':names.join(';'),'q-url-param-list':'',
    'q-signature':hmac(hmac(storage.secretKey,interval),'sha1\n'+interval+'\n'+sha1(http)+'\n'),
  }).toString();
  delete headers.host;
  return {url:url.href,headers};
}

/** 上传地址：类型和字节数一起签进去，换文件或超限都会被 COS 拒绝；最长 1 小时。 */
export function signWorkflowUpload(storage:WorkflowStorage,key:string,now:number,bytes:number,ttl=WORKFLOW_UPLOAD_TTL){
  const kind=checkedKey(key);
  if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>WORKFLOW_OBJECT_LIMIT[kind])throw new Error('云端文件大小超限');
  const expiresAt=now+Math.min(Math.max(ttl,60_000),WORKFLOW_UPLOAD_TTL);
  return {...signWorkflowCos(storage,'PUT',key,now,{until:expiresAt,bytes,mime:WORKFLOW_MIME}),method:'PUT' as const,expiresAt};
}

/** 播放／下载地址：默认 30 分钟。配了 CDN 才走 CDN，否则是 COS 私有签名直链。 */
export function signWorkflowPlay(storage:WorkflowStorage,key:string,now:number,ttl=WORKFLOW_PLAY_TTL){
  checkedKey(key);
  const expiresAt=now+Math.min(Math.max(ttl,60_000),WORKFLOW_PLAY_TTL);
  if(!storage.cdnOrigin||!storage.cdnKey)return {url:signWorkflowCos(storage,'GET',key,now,{until:expiresAt}).url,expiresAt};
  const path='/'+key,t=Math.floor(expiresAt/1000),sign=createHash('md5').update(storage.cdnKey+path+t).digest('hex');
  return {url:storage.cdnOrigin+path+'?t='+t+'&sign='+sign,expiresAt};
}

/** HEAD 核对文件真的传完整了。missing＝桶里没有或大小类型不符；unavailable＝桶暂时连不上，可以稍后再试。 */
export async function headWorkflowObject(storage:WorkflowStorage,key:string,now:number,expected:{bytes:number},request:typeof fetch=fetch):Promise<'ok'|'missing'|'unavailable'>{
  const signed=signWorkflowCos(storage,'HEAD',key,now,{until:now+60_000});
  const response=await request(signed.url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(20_000)}).catch(()=>null);
  if(!response||response.status>=500||response.status===429)return 'unavailable';
  return response.ok&&Number(response.headers.get('content-length'))===expected.bytes&&
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()===WORKFLOW_MIME?'ok':'missing';
}

/** 网页安全策略里要放行的视频来源；没启用时是空数组，策略和以前一字不差。 */
export const workflowMediaOrigins=(config:Config)=>config.workflowStorage
  ?[config.workflowStorage.cosOrigin,...(config.workflowStorage.cdnOrigin?[config.workflowStorage.cdnOrigin]:[])]:[];

export const workflowGroupEnabled=(config:Config,groupId:string|null|undefined)=>
  !!config.workflowStorage&&!!groupId&&(config.workflowStorage.groups.includes('*')||config.workflowStorage.groups.includes(groupId));
/** 网页要不要显示「云审片」入口：组员、组长看自己的组开没开；管理员看有没有任何组开了。 */
export const workflowReviewEnabled=(config:Config,user:{role:string;group_id:string|null})=>
  user.role==='admin'?!!config.workflowStorage?.groups.length:workflowGroupEnabled(config,user.group_id);
