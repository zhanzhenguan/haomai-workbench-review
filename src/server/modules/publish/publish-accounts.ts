import {permissionFlags} from '../../auth/permission-flags.js';
import type {LedgerDatabase} from '../../db.js';
import {ApiError,type AuthContext,type UserRow} from '../../auth/auth.js';
import {accountUserSql,accountMembershipSql,resolveAccountId,mergedAccountIds} from '../../auth/account-identity.js';
import {accountWorkCounts} from '../account/account-stats-cache.js';
const samePublishingGroup='(? IS NOT NULL AND a.group_id=? AND u.group_id=?)';
const publishingScope = `${accountUserSql()} OR ${samePublishingGroup}`;

/** Current ownership and explicit sharing, without historical reads or jobs. */
export function currentStatsAccountIds(db:LedgerDatabase,actor:UserRow){
  return (db.prepare(`SELECT a.id FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.demo=? AND u.demo=? AND ${accountUserSql()} ORDER BY a.id`)
    .all(actor.demo,actor.demo,actor.id,actor.id) as {id:string}[]).map(a=>a.id);
}

export function personalStatsAccounts(db:LedgerDatabase,actor:UserRow,includeRetired=false){
  // Historical totals can include a retired registration still attributed to this person.
  const membership=includeRetired?accountMembershipSql():accountUserSql();
  return db.prepare(`SELECT a.* FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.demo=? AND u.demo=? AND ${membership} ORDER BY a.id`)
    .all(actor.demo,actor.demo,actor.id,actor.id) as {id:string;name:string;user_id:string;group_id:string;retired_at:number|null}[];
}
export function publishingAccounts(db:LedgerDatabase,user:UserRow){
  const workCount=accountWorkCounts(db);
  return (db.prepare(`SELECT a.id,a.name,a.user_id ownerId,u.name ownerName,
    COALESCE(h.is_original,1) isOriginal,COALESCE(h.comment_selection,0) commentSelection,
    a.last_published_at lastPublishedAt,a.rowid registrationOrder
    FROM accounts a JOIN users u ON u.id=a.user_id LEFT JOIN account_habits h ON h.account_id=a.id
    WHERE a.retired_at IS NULL AND a.demo=? AND u.demo=? AND (${publishingScope})
    ORDER BY CASE WHEN ${accountUserSql()} THEN 0 ELSE 1 END,u.name,u.id,a.rowid`)
    .all(user.demo,user.demo,user.id,user.id,user.group_id,user.group_id,user.group_id,user.id,user.id) as {
      id: string; name: string; ownerId: string; ownerName: string; isOriginal: number; commentSelection: number;
      lastPublishedAt: number | null; registrationOrder: number;
    }[]).map(row=>({...row,workCount:workCount(row.id,user.demo),mergedIds:mergedAccountIds(db,row.id)}));
}
export function publishingAccount(db:LedgerDatabase,user:UserRow,id:string){
  const found = db.prepare(`SELECT 1 FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.retired_at IS NULL AND a.id=? AND a.demo=? ${permissionFlags.isolateDemo?"AND u.demo=a.demo ":""}AND (${publishingScope})`).get(resolveAccountId(db,id),user.demo,user.id,user.id,user.group_id,user.group_id,user.group_id);
  if(!found)throw new ApiError(403,'ACCOUNT_SCOPE','只能选择自己或本组同事的视频号');
}

export type StatsAccount = {id:string;user_id:string;group_id:string;demo:number;retired_at:number|null};
export function requireStatsAccount(db:LedgerDatabase,actor:UserRow,accountId:string):StatsAccount {
  const row=db.prepare(`SELECT a.* FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.id=? AND a.demo=? AND u.demo=? AND ${accountUserSql()}`)
    .get(resolveAccountId(db,accountId),actor.demo,actor.demo,actor.id,actor.id) as StatsAccount|undefined;
  if(!row)throw new ApiError(403,'ACCOUNT_SCOPE','只能回报本人负责或共用的在用视频号');
  return row;
}

export function accountOwnerDevice(db:LedgerDatabase,auth:AuthContext,account:StatsAccount){
  const {session,user}=auth;
  if(account.demo!==user.demo||account.user_id!==user.id||account.retired_at!==null||session.kind!=='token'||!session.device_id)return null;
  const client=db.prepare('SELECT id FROM clients WHERE user_id=? AND device_id=? AND demo=?').get(user.id,session.device_id,user.demo) as {id:string}|undefined;
  return client ? {id:client.id,deviceId:session.device_id} : null;
}

export function requireSalesSource(db:LedgerDatabase,auth:AuthContext,id:string){
  const account=db.prepare('SELECT * FROM accounts WHERE id=? AND demo=?').get(resolveAccountId(db,id),auth.user.demo) as StatsAccount|undefined;
  const source=account&&accountOwnerDevice(db,auth,account);
  if(!account||!source)throw new ApiError(403,'ACCOUNT_SALES_SOURCE','成交请由这个号的登记负责人在好麦设备上报');
  return {account,source};
}
