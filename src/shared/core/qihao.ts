export type QihaoCover = {coverUrl:string;likes:number|null};
export type QihaoPublication = {
  accountId:string;accountName:string;day:number;period:0|1;isRepeat:boolean;
  status:'published'|'scheduled'|'unpublished';publishedAt:number|null;scheduledAt:number|null;plays:number|null;reading:boolean;
};
export type QihaoSource = QihaoCover & {
  id:string;createdAt:number;good:boolean;today:boolean;restDays:number;sent:string[];title?:string;status?:'downloading'|'ready'|'failed';reason?:string;
  addedBy:{id:string;name:string};restUntil:number|null;
  publications:QihaoPublication[];
  unusedAccounts:{id:string;name:string}[];
  width:number|null;height:number|null;videoKbps:number|null;
};
export type QihaoSlot = QihaoCover & {id:string;sourceId:string;scheduledAt:number;published:boolean;publishedAt?:number|null;repeat?:boolean;publishState?:'scheduled'|'login'|'failed'|'uncertain';reason?:string};
export type QihaoAccount = {
  id:string;name:string;fans:number|null;weekAgo:number|null;growth:number|null;
  enabled:boolean;autoPublish?:boolean;cart:boolean;graduated:boolean;stuck:boolean;violationDays:number;
  average:number|null;maximum:number|null;slots:[QihaoSlot|null,QihaoSlot|null];
};
export type QihaoTalent = {
  id:string;name:string;avatarUrl:string|null;
  accounts:QihaoAccount[];sources:QihaoSource[];unused:number;freshDaysLeft:number;
  firstShortAccount:string|null;repeating:boolean;libraryCount:number;newThisWeek:number;
};
export type QihaoGroup = {id:string;gate:number;cooldownDays:number;repeatDays:number;sourceCount:number;autoPublishCount:number;talents:QihaoTalent[]};
export type QihaoPageData = {day:number;now:number;groups:QihaoGroup[]};
export type QihaoPreparation = {
  id:string;sourceId:string;accountId:string;day:number;scheduledAt:number;
  title:string;description:string;coverUrl:string;originalUrl?:string;madeVideoId:string|null;videoId:string|null;
};
export type QihaoBridge = {
  addSources?(input:{groupId:string;talentId:string;text?:string;files?:File[]}):Promise<{ignored:number;sourceIds?:string[]}>;
  list():Promise<{items:QihaoPreparation[]}>;
  prepare(input:{id:string}):Promise<{videoId:string}>;
};
export type QihaoSourceProgress = {type:'qihao_source_progress';sourceId:string;percent:number};
export const QIHAO_PREVIEW_SHORT_EDGE=720;
export const QIHAO_PREVIEW_VIDEO_KBPS=1000;
export const QIHAO_COVER_SHORT_EDGE=360;
export const QIHAO_COVER_MAX_BYTES=40_000;
export function qihaoPreviewQuality({width,height,videoKbps}:{width:number;height:number;videoKbps?:number|null}){
  return Math.min(width,height)>=QIHAO_PREVIEW_SHORT_EDGE&&(videoKbps??0)>=QIHAO_PREVIEW_VIDEO_KBPS;
}
export const qihaoBeijingDay = (at:number) => Math.floor((at+28_800_000)/86_400_000)*86_400_000-28_800_000;
export function qihaoScheduleMode(at:number,now:number) {
  const month = (time:number) => new Date(time+28_800_000).toISOString().slice(0,7);
  return at>=now+60_000&&month(at)===month(now)?'sched':'now';
}
