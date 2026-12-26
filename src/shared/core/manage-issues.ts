export const THROTTLE_RATIO=0.2;
export const THROTTLE_USUAL_MIN=50;
export type ManageIssueKind='realname'|'fix'|'limited'|'appeal'|'other';
export type ManageIssue={kind:ManageIssueKind;title:string;at:number|null;videoTitle:string|null;videoPublishedAt:number|null;reason:string|null;action:string;filmExternalId?:string};
export type ManageIssueFlags={realname:boolean;violations:number;throttled:boolean};
export type ManageThrottle={recentMedian:number;usualMedian:number;recentCount:number;usualCount:number};
export type ManageAccountIssues={items:ManageIssue[];throttle:ManageThrottle|null};
export type ParsedManageIssue=ManageIssue&{msgid:string|null;at:number};
const actions:Record<ManageIssueKind,string>={realname:'去手机实名，实名前这个号发不了',fix:'改了重发',limited:'去手机申诉',appeal:'要再申诉，去手机上',other:'去手机看看'};

/** Platform dates without an offset are Beijing time, independent of server TZ. */
export function notificationTime(value:unknown):number|null{
 if(typeof value==='number'||typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)){
  const n=Number(value),at=n<1e12?n*1000:n;return Number.isFinite(at)&&at>=0?at:null;
 }
 if(typeof value!=='string')return null;
 const m=value.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
 if(!m)return null;
 const normalized=m[1]+'T'+m[2]+':'+(m[3]||'00'),at=Date.parse(normalized+'+08:00');
 return Number.isFinite(at)&&new Date(at+28800000).toISOString().slice(0,19)===normalized?at:null;
}
function reasonText(text:string|undefined){
 const clean=text?.split(/(?:轻触下方|如需(?:申诉|再次反馈)|轻触本通知|点击(?:下方|本通知))/)[0].trim();
 return clean?Array.from(clean).slice(0,120).join(''):null;
}
/** Recognize only issue titles; never infer a missing title, date or reason. */
export function parseManageNotification(value:unknown):ParsedManageIssue|null{
 if(!value||typeof value!=='object')return null;
 const row=value as Record<string,unknown>,title=typeof row.title==='string'?row.title.trim():'';
 const kind:ManageIssueKind|null=title.includes('实名')?'realname':title.includes('作品优化')?'fix':title.includes('限制传播')?'limited':title.includes('申诉')?'appeal':/违规|处罚|封|人脸|原创/.test(title)?'other':null;
 const at=notificationTime(row.timestamp);if(!kind||at===null)return null;
 const content=typeof row.content==='string'?row.content.replace(/\r\n?/g,'\n'):'',line=content.match(/作品标题\s*[:：]\s*([^\n]+)/),quoted=content.match(/视频\s*[“「"]([^”」"]+)[”」"]/);
 const time=content.match(/发布时间\s*[:：]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/)?.[1]??content.match(/你在\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s*(?:发表|反馈)/)?.[1];
 const reason=kind==='realname'?reasonText(content):kind==='fix'?reasonText(content.match(/优化建议\s*[:：]?\s*([\s\S]*)/)?.[1]):kind==='limited'?reasonText(content.match(/涉嫌[^。！？\n]*(?:[。！？]|$)/)?.[0]):kind==='appeal'?reasonText(content.match(/经平台核实[^。！？\n]*(?:[。！？]|$)/)?.[0]):null;
 return {kind,title,at,videoTitle:(line?.[1]??quoted?.[1])?.trim()||null,videoPublishedAt:notificationTime(time),reason,action:actions[kind],msgid:typeof row.msgid==='string'||typeof row.msgid==='number'?String(row.msgid):null};
}
/** Call per account: msgids are not necessarily unique across accounts. */
export function parseManageNotifications(rawTexts:readonly string[]):Omit<ParsedManageIssue,'msgid'>[]{
 const seen=new Set<string>(),items:Omit<ParsedManageIssue,'msgid'>[]=[];
 for(const raw of new Set(rawTexts)){let list:unknown;try{list=JSON.parse(raw)?.data?.list;}catch{continue;}if(!Array.isArray(list))continue;
  for(const value of list){const parsed=parseManageNotification(value);if(!parsed)continue;
   const {msgid,...item}=parsed,key=msgid?'id:'+msgid:'content:'+JSON.stringify(item);if(seen.has(key))continue;seen.add(key);items.push(item);
  }
 }
 return items.sort((a,b)=>b.at-a.at||a.title.localeCompare(b.title));
}

export function parseLegacyManageNotification(raw:string):ManageIssue|null{
 if(!raw.includes('作品优化'))return null;
 let value;try{value=JSON.parse(raw);}catch{return null;}
 if(Array.isArray(value?.data?.list)||!Array.isArray(value?.messages))return null;
 const message=value.messages.find((item:unknown)=>{
  const text=(item as {text?:unknown}|null)?.text;
  return typeof text==='string'&&text.includes('作品优化');
 })?.text as string|undefined;
 if(!message)return null;
 const text=message.trim();
 return {kind:'fix',title:'作品优化',at:null,videoTitle:null,videoPublishedAt:null,
  reason:text==='作品优化'?null:Array.from(text).slice(0,120).join(''),action:actions.other};
}
export function throttleMetrics(recent:readonly number[],usual:readonly number[]):ManageThrottle|null{
 if(recent.length<3||usual.length<5)return null;
 const median=(values:readonly number[])=>{const sorted=[...values].sort((a,b)=>a-b),i=Math.floor(sorted.length/2);return sorted.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2;};
 return {recentMedian:median(recent),usualMedian:median(usual),recentCount:recent.length,usualCount:usual.length};
}
export function isThrottled(value:ManageThrottle|null){return !!value&&value.usualMedian>=THROTTLE_USUAL_MIN&&value.recentMedian<value.usualMedian*THROTTLE_RATIO;}
