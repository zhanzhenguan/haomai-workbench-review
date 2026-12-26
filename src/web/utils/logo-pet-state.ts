// The order is the approved v4 RULES order. No queued/missing-input work is invented.
export type LogoState = 'idle'|'work'|'queue'|'need'|'ready'|'pub'|'fail'|'off'|'party'|'sleep';
export type LogoPage = 'workbench'|'remix'|'dedup'|'extract'|'hot'|'login';
export const logoGoals: Record<LogoPage,number> = {workbench:30,remix:30,dedup:30,extract:30,hot:30,login:30};
export interface LogoTimes {createdAt?:number;submittedAt?:number;startedAt?:number;updatedAt?:number;completedAt?:number;failedAt?:number}
export interface LogoData {
  completedDates?:{id:string;days:string[]};
  loaded?:boolean; scope?:string; connection?:string; count?:number;
  items?:readonly ({st:string}&LogoTimes)[];
  extra?:string|null; submitFeedback?:{phase:string;failedAt?:number}|null;
  run?:{phase:string;st:Record<string,string>;awaitingConfirmation?:boolean;startedAt?:number;finishedAt?:number}|null;
  jobs?:readonly ({status:string;transcriptFailed?:boolean}&LogoTimes)[];
  versions?:readonly ({status:string}&LogoTimes)[];
  chats?:readonly {busy?:boolean;srcBusy?:boolean;pmSince?:number;pmSourceSince?:number}[];
  writeFailed?:boolean; failureAt?:number;actionAt?:number; error?:boolean; working?:boolean;
}
export interface LogoContext {online:boolean;hour:number;justHitGoal:boolean;now?:number}
const night=(c:LogoContext)=>c.hour>=23||c.hour<7;
const offline=(d:LogoData,c:LogoContext)=>!c.online||d.connection==='offline';
const stamp=(n:number|undefined)=>typeof n==='number'&&Number.isFinite(n)&&n>0?n:0;
const failureTime=(r:LogoTimes)=>stamp(r.failedAt??r.updatedAt??r.completedAt??r.createdAt);
const actionTime=(r:LogoTimes)=>Math.max(stamp(r.startedAt??r.createdAt??r.submittedAt),stamp(r.completedAt));
/** Missing dates describe historical cards, never a new failure. */
function recentFailure(failures:number[],actions:number[],c:LogoContext){
  const now=c.now??Date.now(),lastAction=Math.max(0,...actions);
  return failures.some(at=>at>lastAction&&at<=now&&logoDay(at)===logoDay(now));
}
export function workbenchLogoState(d:LogoData,c:LogoContext):LogoState {
  if(offline(d,c))return 'off';
  const failed=d.extra==='publish-error'||d.submitFeedback?.phase==='failed'||Object.values(d.run?.st||{}).some(s=>s==='failed'||s==='uncertain');
  if(failed&&recentFailure([stamp(d.failureAt),stamp(d.submitFeedback?.failedAt),stamp(d.run?.finishedAt)],[stamp(d.actionAt),stamp(d.run?.startedAt),...(d.items||[]).map(actionTime)],c))return 'fail';
  if(d.run?.phase==='scan'||d.run?.awaitingConfirmation||Object.values(d.run?.st||{}).some(s=>s==='scan'||s==='held'))return 'need';
  if(c.justHitGoal)return 'party';
  if(d.items?.some(i=>i.st==='make')||d.run&&['sending','running'].includes(d.run.phase))return 'work';
  if(d.items?.some(i=>i.st==='pub'))return 'ready';
  if(night(c))return 'sleep';
  return (d.count||0)>0?'pub':'idle';
}
export function makeLogoState(d:LogoData,c:LogoContext):LogoState {
  if(offline(d,c))return 'off';
  if(recentFailure((d.versions||[]).filter(v=>v.status==='failed').map(failureTime),(d.versions||[]).filter(v=>v.status!=='failed').map(actionTime),c))return 'fail';
  if(d.versions?.some(v=>['listening','planning','rendering'].includes(v.status)))return 'work';
  if(d.versions?.some(v=>v.status==='queued'))return 'queue';
  if(d.versions?.some(v=>v.status==='done'))return 'ready';
  return night(c)?'sleep':'idle';
}
export function extractLogoState(d:LogoData,c:LogoContext):LogoState {
  if(offline(d,c))return 'off';
  const failed=(j:NonNullable<LogoData['jobs']>[number])=>j.status==='failed'||j.transcriptFailed;
  if(recentFailure((d.jobs||[]).filter(failed).map(failureTime),(d.jobs||[]).filter(j=>!failed(j)).map(actionTime),c))return 'fail';
  if(d.jobs?.some(j=>j.status==='verify'))return 'need';
  if(d.jobs?.some(j=>['downloading','transcribing'].includes(j.status)))return 'work';
  if(d.jobs?.some(j=>j.status==='queued'))return 'queue';
  if(d.jobs?.some(j=>j.status==='done'))return 'ready';
  return night(c)?'sleep':'idle';
}
export function hotLogoState(d:LogoData,c:LogoContext):LogoState {
  if(offline(d,c))return 'off';
  if(d.writeFailed&&recentFailure([stamp(d.failureAt)],[stamp(d.actionAt),...(d.chats||[]).flatMap(chat=>[chat.busy?stamp(chat.pmSince):0,chat.srcBusy?stamp(chat.pmSourceSince):0])],c))return 'fail';
  if(d.chats?.some(chat=>chat.busy||chat.srcBusy))return 'work';
  if(c.justHitGoal)return 'party';
  return night(c)?'sleep':'idle';
}
export function loginLogoState(d:LogoData,c:LogoContext):LogoState {
  if(offline(d,c))return 'off';
  if(d.error)return 'fail';
  if(d.working)return 'work';
  return night(c)?'sleep':'idle';
}
export const logoStateFor:Record<LogoPage,(d:LogoData,c:LogoContext)=>LogoState>={workbench:workbenchLogoState,remix:makeLogoState,dedup:makeLogoState,extract:extractLogoState,hot:hotLogoState,login:loginLogoState};
export const logoTier=(n:number,goal=30)=>n>=goal||n>=30?4:n>=15?3:n>=5?2:n>=1?1:0;
// Fixed Beijing wall time without constructing Intl formatters during renders.
export const logoDay=(now:number)=>new Date(now+8*3600000).toISOString().slice(0,10);
export const logoHour=(now:number)=>new Date(now+8*3600000).getUTCHours();
export function logoPeriod(page:LogoPage,now:number) {
  if(page!=='hot')return logoDay(now);
  const date=new Date(now+8*3600000);date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
  return date.toISOString().slice(0,10);
}
export interface GoalRecord {last:number;celebrated:boolean}
export function advanceLogoGoal(previous:GoalRecord|undefined,count:number,goal:number):{record:GoalRecord;hit:boolean} {
  const hit=!!previous&&!previous.celebrated&&previous.last<goal&&count>=goal;
  return {record:{last:count,celebrated:!!previous?.celebrated||count>=goal},hit};
}
export function logoCaption<T>(state:LogoState,n:number,hour:number,page:LogoPage,original?:T) {
  switch(state){
    case 'fail':return '这条没做成 · 点开看看';
    case 'need':return '等你处理一下';
    case 'off':return '连不上好麦 · 网好了自己接着';
    case 'sleep':return hour<7?'还早，等大家来':'晚上了，明天见';
    case 'party':{
      const noun=page==='hot'?'全公司这周仿出':page==='extract'?'今天提了':page==='remix'||page==='dedup'?'今天做好':'今天发了';
      return `${noun} ${n} 条 · 到目标了`;
    }
    default:return original;
  }
}
