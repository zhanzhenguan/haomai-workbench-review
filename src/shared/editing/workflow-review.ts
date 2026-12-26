export const workflowReviewStatuses=['pending_review','approved','rejected'] as const;
export type WorkflowReviewStatus=typeof workflowReviewStatuses[number];
export const workflowReviewStatusLabel:Record<WorkflowReviewStatus,string>={pending_review:'待审',approved:'已通过',rejected:'已打回'};

/** 打回原因：员工一点就选，剪辑那边按 code 分流。加新原因只往后加，已有 code 不改名。 */
export const workflowRejectReasons=[
  ['subtitle','字幕有错'],['voice','口播口型不对'],['footage','画面不对'],['product','产品不对'],
  ['cover','封面标题不对'],['music','音乐音量不对'],['pace','拖沓或卡顿'],['compliance','说法违规'],['other','其他'],
] as const;
export type WorkflowRejectReason=typeof workflowRejectReasons[number][0];
export const workflowRejectReasonLabel=(code:string|null|undefined)=>workflowRejectReasons.find(([key])=>key===code)?.[1]??'其他';
export const WORKFLOW_NOTE_LIMIT=300;

/** 同一条片的其中一版。重剪换了任务号也算在一起。 */
export interface WorkflowReviewVersion {
  id:string;
  revision:number;
  status:WorkflowReviewStatus;
  registeredAt:number;
  reject:{label:string;atSec:number|null;note:string}|null;
}
export interface WorkflowReviewItem {
  id:string;
  status:WorkflowReviewStatus;
  groupId:string;
  groupName:string;
  taskId:string;
  /** 同一条片第几版；打回重剪后交上来的是下一版，换了任务号也接着数。 */
  revision:number;
  /** 同一条片的前后版，从早到晚，含这一版；只有一版时是空的。不列当前登录的人看不到的。 */
  versions:WorkflowReviewVersion[];
  /** 已经有更新的一版，这版只留记录，不能再审。 */
  superseded:boolean;
  videoId:string|null;
  talent:string;
  title:string;
  submitterId:string|null;
  submitterName:string|null;
  durationSec:number|null;
  bytes:number;
  hasFinal:boolean;
  registeredAt:number;
  decidedAt:number|null;
  decidedBy:string|null;
  reject:{reason:WorkflowRejectReason;label:string;atSec:number|null;note:string}|null;
  /** 当前登录的人能不能审这条。 */
  canDecide:boolean;
  previewUrl:string;
  previewExpiresAt:number;
}
export interface WorkflowReviewPage {
  now:number;
  items:WorkflowReviewItem[];
  page:number;
  pageSize:number;
  total:number;
  counts:Record<WorkflowReviewStatus,number>;
  talents:{name:string;count:number}[];
  submitters:{id:string;name:string;count:number}[];
  groups:{id:string;name:string}[];
}

/** 75.4 → 1:15；审片和打回意见里统一这么写时间点。 */
export const clipTime=(seconds:number)=>{
  const whole=Math.max(0,Math.floor(seconds));
  return Math.floor(whole/60)+':'+String(whole%60).padStart(2,'0');
};
