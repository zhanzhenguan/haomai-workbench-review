import type {LedgerDatabase} from '../../db.js';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';

export const CAPTURE_DAYS=7*86400000;
// 11-10 (沈一鸣、程野): a row cut off mid-publish waited for 好麦's own 作品列表 check (1, 10 and 40 minutes after,
// and at restart). When none of them cleared it, it stayed locked for 7 days. After an hour the colleague may look
// at 视频号 and say it is not there; who said so is kept.
export const MANUAL_CONFIRM_AFTER=3600000;
// Office computers' clocks drift from the server's; a check a few minutes off still covers the time it was sent.
const CLOCK_SLACK=5*60000;
export type CaptureAccountRead={result:string|null;capturedAt:number|null;lastOkAt:number|null;loginRequiredAt:number|null};
// A later generic read failure does not prove that a previous login problem was fixed.
export function captureAccountRead(db:LedgerDatabase,accountId:string,at:number):CaptureAccountRead{
  const latest=db.prepare('SELECT result,captured_at FROM account_reads WHERE account_id=? AND captured_at<=? ORDER BY captured_at DESC,rowid DESC LIMIT 1').get(accountId,at) as any;
  const auth=db.prepare("SELECT result,captured_at FROM account_reads WHERE account_id=? AND captured_at<=? AND result!='failed' ORDER BY captured_at DESC,rowid DESC LIMIT 1").get(accountId,at) as any;
  const ok=db.prepare("SELECT MAX(captured_at) at FROM account_reads WHERE account_id=? AND captured_at<=? AND result='ok'").get(accountId,at) as any;
  return {result:latest?.result??null,capturedAt:latest?.captured_at??null,lastOkAt:ok?.at??null,
    loginRequiredAt:auth&&auth.result!=='ok'?auth.captured_at:null};
}
export function captureChecked(db:LedgerDatabase,p:any){
  return !!db.prepare("SELECT 1 FROM audit_logs WHERE action='publish_capture_checked' AND target_id=? AND created_at>=? AND json_extract(changes_json,'$.itemUpdatedAt')=? LIMIT 1").get(p.publication_id,p.updated_at,p.updated_at);
}
export function publicationAutoCheck(db:LedgerDatabase,p:any,at:number,accountRead=captureAccountRead(db,p.account_id,at)){
  let autoCheckReason='';
  const needs=['pending','uncertain'].includes(p.result)||p.result==='published'&&!p.external_id||p.result==='failed'&&p.not_started===0||p.result==='scheduled'&&p.scheduled_at<=at;
  if(!needs)return {autoCheck:false,autoCheckReason,accountRead};
  const sentAt=reviewSentAt(db,p),captureAt=Math.max(sentAt,p.scheduled_at??sentAt);
  const checkStart=p.scheduled_at>at?sentAt:captureAt;
  if(captureAt<at-CAPTURE_DAYS)autoCheckReason='超过 7 天，去视频号看一眼';
  else if(captureChecked(db,p))autoCheckReason='已核对，去视频号看一眼';
  else if(accountRead.loginRequiredAt!==null)autoCheckReason='号要先扫码';
  else if(['uncertain','failed'].includes(p.result)&&checkStart<at-MANUAL_CONFIRM_AFTER)autoCheckReason='自动核对没做成，去视频号看一眼';
  return {autoCheck:!autoCheckReason,autoCheckReason,accountRead};
}
// Same sentAt as reviewWindow, without its payload scan: getWorkspace runs this for every unresolved row on every 15 s poll.
function reviewSentAt(db:LedgerDatabase,p:any):number{
  const job=db.prepare('SELECT created_at FROM publish_jobs WHERE id=?').get(p.job_id) as any;
  const event=db.prepare("SELECT MIN(occurred_at) at FROM video_events WHERE video_id=? AND type='publishing' AND occurred_at>=? AND occurred_at<=?").get(p.video_id,job.created_at,p.updated_at) as any;
  return event?.at??job.created_at;
}
export type CaptureCheck={publicationId:string;complete:true;windowFrom:number;windowTo:number;checkedAt:number};
export function reviewWindow(db:LedgerDatabase,p:any,at:number){
  const job=db.prepare('SELECT created_at FROM publish_jobs WHERE id=?').get(p.job_id) as any;
  const event=db.prepare("SELECT MIN(occurred_at) at FROM video_events WHERE video_id=? AND type='publishing' AND occurred_at>=? AND occurred_at<=?").get(p.video_id,job.created_at,p.updated_at) as any;
  const first=db.prepare("SELECT MIN(occurred_at) at FROM video_events WHERE type='publication_result' AND json_extract(payload_json,'$.data.publicationId')=?").get(p.publication_id) as any;
  const sent=event?.at??first?.at??job.created_at;
  return {windowFrom:Math.min(sent,p.scheduled_at??sent)-60000,windowTo:Math.min(at,Math.max(sent,p.scheduled_at??sent)+300000),sentAt:event?.at??job.created_at};
}
export function canConfirmAbsent(db:LedgerDatabase,p:any,at:number){
  if(p.scheduled_at>at||!['uncertain','failed'].includes(p.result)||p.not_started===1||p.external_id)return false;
  // Only sentAt is needed here. reviewWindow also scans publication_result JSON
  // for windowFrom/windowTo; that full event scan used to run for every poll row.
  if(reviewSentAt(db,p)<at-MANUAL_CONFIRM_AFTER)return true;
  return captureChecked(db,p);
}
export function legacyCaptureDevice(db:LedgerDatabase,userId:string,deviceId:string|null){
  if(!deviceId)return false;
  const client=db.prepare('SELECT version FROM clients WHERE user_id=? AND device_id=?').get(userId,deviceId) as any;
  return /^1\.2\.(?:[0-9]|1[0-9]|2[0-3])(?:$|[-.])/u.test(client?.version||'');
}
/** Why a reported check does not cover this row, or null when it does. */
export function captureCheckProblem(db:LedgerDatabase,p:any,check:CaptureCheck,at:number):string|null{
  const expected=reviewWindow(db,p,check.checkedAt),s=(ms:number)=>Math.round(ms/1000)+'s';
  if(check.checkedAt>at+CLOCK_SLACK)return 'checked '+s(check.checkedAt-at)+' ahead of the server';
  if(check.checkedAt<p.updated_at-CLOCK_SLACK)return 'checked '+s(p.updated_at-check.checkedAt)+' before the row last changed';
  if(check.windowFrom>expected.windowFrom+CLOCK_SLACK)return 'window starts '+s(check.windowFrom-expected.windowFrom)+' after the send';
  if(check.windowTo<expected.windowTo-CLOCK_SLACK)return 'window ends '+s(expected.windowTo-check.windowTo)+' early';
  if(check.windowTo>check.checkedAt)return 'window ends after the check';
  return null;
}
export function recordCaptureCheck(db:LedgerDatabase,user:UserRow,p:any,check:CaptureCheck,at:number){
  if(captureCheckProblem(db,p,check,at))throw new ApiError(400,'CAPTURE_WINDOW','还没有完整核对这条的时间窗');
  audit(db,user,'publish_capture_checked',p.publication_id,{...check,itemUpdatedAt:p.updated_at},at);
}
export function confirmAbsent(db:LedgerDatabase,user:UserRow,p:any,at:number,legacy=false){
  const prior=db.prepare("SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?").get(p.publication_id);
  if(prior&&p.result==='failed'&&p.not_started===1)return;
  if(!canConfirmAbsent(db,p,at)&&!(legacy&&!(p.scheduled_at>at)&&['uncertain','failed'].includes(p.result)&&!p.external_id&&p.not_started===0))
    throw new ApiError(409,'CAPTURE_REQUIRED','正在核对，完整核对后才能确认重发');
  if(db.prepare("SELECT 1 FROM publications WHERE client_publication_id=? AND (result IN ('published','scheduled') OR external_id IS NOT NULL)").get(p.publication_id))
    throw new ApiError(409,'PUBLICATION_FOUND','已经认回作品，请刷新发布单');
  audit(db,user,'publish_absent_confirmed',p.publication_id,{jobId:p.job_id,itemId:p.id,videoId:p.video_id,accountId:p.account_id,confirmedBy:user.id,confirmedName:user.name,confirmedAt:at,legacyHost:legacy},at);
  db.prepare("UPDATE publish_items SET result='failed',not_started=1,message='已确认视频号上没有，可以重发',updated_at=? WHERE id=?").run(at,p.id);
  db.prepare("UPDATE publications SET result='failed' WHERE client_publication_id=? AND result='uncertain'").run(p.publication_id);
}
