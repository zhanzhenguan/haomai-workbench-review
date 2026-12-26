export interface DraftStorageRow {videoId:string;title:string;state:'可以发'|'已发';importedAt:string;bytes:number;presence:'present'|'missing'|'cleaned';error?:string}
export interface DraftStorageSnapshot {drive:string;freeBytes:number;lowSpace:boolean;rows:DraftStorageRow[]}
export interface DraftCleanupResult {cancelled:boolean;cleaned:number;freedBytes:number;freeBytes:number;results:{videoId:string;cleaned:boolean;freedBytes:number;message:string}[]}
export interface DraftStorageBridge {list(input?:{details?:boolean}):Promise<DraftStorageSnapshot>;clean(input:{videoIds:string[];requireJianyingClosed:true}):Promise<DraftCleanupResult>}

/** 1.2.21: a task's draft package stays on the shared drive this many days after it was cut (completedAt), then the
 * cleanup script deletes it and 「导入剪映」 can no longer work. 好麦宿主 has a constant with the same name; keep both equal. */
export const DRAFT_KEEP_DAYS = 3;
const DAY_MS = 86400000;
export type DraftKeep = {state:'days';days:number;text:string}|{state:'today';text:string}|{state:'expired';text:string};
/** How long a cut draft can still be imported, counted from completedAt (ms), never from the submit time.
 * Whole days are rounded down so the page never promises more time than is left. */
export function draftKeep(completedAt:number|null|undefined, now:number, keepDays=DRAFT_KEEP_DAYS):DraftKeep|null {
  if (typeof completedAt !== 'number' || !Number.isFinite(completedAt) || completedAt <= 0) return null;
  const left = completedAt + keepDays * DAY_MS - now;
  if (left <= 0) return {state:'expired', text:`剪好超过 ${keepDays} 天，共享盘上已清掉，要的话重新交给剪辑`};
  if (left < DAY_MS) return {state:'today', text:'今天内导入'};
  const days = Math.floor(left / DAY_MS);
  return {state:'days', days, text:`还剩 ${days} 天导入`};
}
/** 好麦宿主 refuses to import a draft the cleanup already removed with this code; its message is shown as is. */
export const DRAFT_CLEANED = 'DRAFT_CLEANED';
