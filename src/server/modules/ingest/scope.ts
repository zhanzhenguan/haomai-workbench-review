import {permissionFlags} from '../../auth/permission-flags.js';
import {isAccountUser,resolveAccountId} from '../../auth/account-identity.js';
import { ApiError, getUser, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import { assertScope } from "../../auth/access.js";
import {publishingAccount,requireStatsAccount,type StatsAccount as Account} from '../publish/publish-accounts.js';
import type {Video} from './projection.js';

/** 报数入口共用的归属校验：视频号、片子与报数时间。 */
export function account(
  db: LedgerDatabase,
  actor: UserRow,
  accountId: string,
  ownerId?: string,
  mode:'owned'|'publish'|'stats'='owned',
) {
  accountId=resolveAccountId(db,accountId);
  if(mode==='stats')return requireStatsAccount(db,actor,accountId);
  const row = db.prepare("SELECT * FROM accounts WHERE id=?").get(accountId) as
    | Account
    | undefined;
  if(mode==='publish'){
    const publisher=ownerId?getUser(db,ownerId):actor;if(!publisher)throw new ApiError(403,'ACCOUNT_SCOPE','发布同事不存在');
    assertScope(actor,publisher);publishingAccount(db,publisher,accountId);
    return row!;
  }
  if (!row || row.retired_at!=null || (ownerId && !isAccountUser(db,row.id,ownerId)))
    throw new ApiError(403, "ACCOUNT_SCOPE", "视频号不属于这位同事");
  if(row.demo!==actor.demo)throw new ApiError(403,"ACCOUNT_SCOPE","视频号不属于这位同事");
  if(!isAccountUser(db,row.id,actor.id))assertScope(actor, getUser(db, row.user_id));
  return row;
}
export function ownedVideo(db: LedgerDatabase, actor: UserRow, videoId: string) {
  const row = db.prepare("SELECT * FROM videos WHERE id=?").get(videoId) as
    | Video
    | undefined;
  if (!row) throw new ApiError(404, "NOT_FOUND", "还没收到这条片子的提交记录");
  if (permissionFlags.isolateDemo && row.demo !== actor.demo) throw new ApiError(404, "NOT_FOUND", "还没收到这条片子的提交记录");
  assertScope(actor, getUser(db, row.user_id));
  return row;
}
export function future(value: number, now: number) {
  if (value > now + 300000)
    throw new ApiError(400, "FUTURE_TIME", "报数时间不能超过服务器五分钟");
}
export function statsExtra(s: Record<string, unknown>) {
  return JSON.stringify(Object.fromEntries(["favorites","fullPlayRate","avgPlayTimeSec","fastFlipRate","isOriginal","product","follows","sharesChat","sharesSns"].filter(k=>s[k]!==undefined).map(k=>[k,s[k]])));
}