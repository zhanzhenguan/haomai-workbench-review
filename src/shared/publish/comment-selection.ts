export const commentSelectionReasons = {
  login: '登录掉了，扫码后自动开精选',
  identityPending: '好麦稍后自动开精选',
  missing: '视频还在审核，好麦稍后自动开',
  closed: '没开成：评论关着，先去视频号打开',
  unsupported: '这个号没有精选评论功能',
  mismatch: '没开成：视频号页面对不上',
} as const;

export type CommentSelectionReason = keyof typeof commentSelectionReasons;
export interface CommentSelectionRow {
  publicationId: string;
  videoId: string;
  name: string;
  account: string;
  status: 'scheduled' | 'waiting' | 'opened' | 'failed';
  reason?: CommentSelectionReason;
  accountId?: string;
  externalId?: string;
  scheduledAt?: number | null;
  dueAt?: number | null;
  running?: boolean;
}

export interface CommentSelectionBridge {
  getState(input?: {publicationIds?: string[]; recent?: boolean}): Promise<{failed: CommentSelectionRow[]; rows: CommentSelectionRow[]}>;
  retry(input: {publicationId: string}): Promise<void>;
  scan?(input: {publicationId: string}): Promise<void>;
}

export function commentSelectionTime(at?:number|null,now=Date.now()) {
  if(!at||!Number.isFinite(at))return '';
  const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(at);
  const day=(value:number)=>Math.floor((value+8*60*60*1000)/86400000);
  return day(at)===day(now)?clock:new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'}).format(at)+' '+clock;
}
export function commentSelectionMessage(row: CommentSelectionRow,now=Date.now()) {
  if (row.status === 'opened') return '精选已开';
  if (row.running) return '正在开精选…';
  if (row.status === 'scheduled') return (commentSelectionTime(row.scheduledAt,now) ? commentSelectionTime(row.scheduledAt,now)+' ' : '')+'发出后自动开精选';
  if (row.status === 'waiting') return row.reason && row.reason in commentSelectionReasons
    ? commentSelectionReasons[row.reason] : (commentSelectionTime(row.dueAt,now) ? commentSelectionTime(row.dueAt,now)+' 自动开精选' : '稍后自动开精选');
  if (row.status === 'failed' && row.reason === 'missing') return '没开成：视频号上没找到这条';
  if (row.status === 'failed' && row.reason === 'identityPending') return '没开成：没认出是哪条视频';
  return commentSelectionReasons[row.reason ?? 'mismatch'];
}
