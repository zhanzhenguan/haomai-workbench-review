import {isolatedSql,isolatedParams} from './permission-flags.js';
import {randomUUID} from 'node:crypto';
import {ApiError,audit,type UserRow} from './auth.js';
import type {LedgerDatabase} from '../db.js';

// Historical membership and current management are separate: retirement keeps attribution.
export const accountMembershipSql=(account='a',user='?')=>`(${account}.user_id=${user} OR EXISTS(SELECT 1 FROM account_users au WHERE au.account_id=${account}.id AND au.user_id=${user}))`;
export const accountUserSql=(account='a',user='?')=>`(${account}.retired_at IS NULL AND ${accountMembershipSql(account,user)})`;
export type AccountOwner={id:string;name:string;user_id:string;group_id:string;demo?:number;userIds?:string[];retired_at?:number|null;registered_at?:number|null};
export const isActiveAccount=(a:Pick<AccountOwner,'retired_at'>)=>a.retired_at==null;
export const accountOverlaps=(a:Pick<AccountOwner,'registered_at'|'retired_at'>,start:number,end:number)=>
  (a.registered_at==null||a.registered_at<end)&&(a.retired_at==null||a.retired_at>start);
export function resolveAccountId(db:LedgerDatabase,id:string):string {
  const seen=new Set<string>();let current=id;
  while(!seen.has(current)){
    seen.add(current);const row=db.prepare('SELECT new_id FROM account_merges WHERE old_id=?').get(current) as {new_id:string}|undefined;
    if(!row)return current;current=row.new_id;
  }
  throw new ApiError(409,'ACCOUNT_MERGE_CYCLE','视频号合并映射有循环，请联系管理员');
}
export function mergedAccountIds(db:LedgerDatabase,id:string){
  const canonical=resolveAccountId(db,id);
  return (db.prepare('SELECT old_id FROM account_merges WHERE new_id=? AND old_id<>? ORDER BY old_id').all(canonical,canonical) as {old_id:string}[]).map(r=>r.old_id);
}
export function isAccountUser(db:LedgerDatabase,id:string,userId:string){
  return !!db.prepare(`SELECT 1 FROM accounts a WHERE a.id=? AND ${accountUserSql()}`).get(resolveAccountId(db,id),userId,userId);
}
export function withAccountUsers<T extends AccountOwner>(db:LedgerDatabase,accounts:T[]):(T&{userIds:string[]})[]{
  const users=new Map(accounts.map(a=>[a.id,[a.user_id]]));
  for(const row of db.prepare('SELECT account_id,user_id FROM account_users').all() as {account_id:string;user_id:string}[])users.get(row.account_id)?.push(row.user_id);
  return accounts.map(a=>({...a,userIds:[...new Set(users.get(a.id))]}));
}
export const accountUsedBy=(a:AccountOwner,userId:string)=>a.user_id===userId||!!a.userIds?.includes(userId);
export function userAccounts(db:LedgerDatabase,userId:string){
  return withAccountUsers(db,db.prepare(`SELECT a.* FROM accounts a ${isolatedSql("JOIN users u ON u.id=a.user_id AND u.demo=a.demo")}
    WHERE ${isolatedSql("a.demo=(SELECT demo FROM users WHERE id=?) AND ")}${accountUserSql()} ORDER BY a.rowid`).all(...isolatedParams(userId),userId,userId) as AccountOwner[]);
}
export function accountDisplay(db:LedgerDatabase,userId:string){
  return userAccounts(db,userId).map(a=>({id:a.id,name:a.name,ownerId:a.user_id,
    ownerName:(db.prepare('SELECT name FROM users WHERE id=?').get(a.user_id) as {name:string}).name,
    shared:a.user_id!==userId,
    suspected:(db.prepare(`SELECT DISTINCT b.id,b.name,u.name ownerName FROM accounts b JOIN users u ON u.id=b.user_id
      WHERE b.retired_at IS NULL AND b.id<>? AND b.group_id=? AND b.demo=? ${isolatedSql("AND u.demo=b.demo ")}AND EXISTS(
        SELECT 1 FROM (SELECT finder_id FROM account_finder_seen WHERE account_id=? UNION SELECT finder_id FROM accounts WHERE id=? AND finder_id IS NOT NULL) x
        WHERE x.finder_id=b.finder_id OR EXISTS(SELECT 1 FROM account_finder_seen y WHERE y.account_id=b.id AND y.finder_id=x.finder_id)) ORDER BY b.id`).all(a.id,a.group_id,a.demo??0,a.id,a.id)) as {id:string;name:string;ownerName:string}[],
  }));
}
export function addAccountUser(db:LedgerDatabase,user:Pick<UserRow,'id'|'group_id'|'demo'>,name:string,at:number){
  name=name.trim();
  const own=userAccounts(db,user.id).find(a=>a.group_id===user.group_id&&(a.demo??0)===user.demo&&a.name.trim()===name);
  if(own)return {id:own.id};
  const same=db.prepare('SELECT a.id,a.user_id,a.retired_at,u.name ownerName FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.group_id=? AND a.demo=? AND trim(a.name)=? ORDER BY a.retired_at IS NOT NULL,a.rowid LIMIT 1').get(user.group_id,user.demo,name) as {id:string;user_id:string;retired_at:number|null;ownerName:string}|undefined;
  if(same?.retired_at!=null){
    db.prepare('UPDATE accounts SET retired_at=NULL,user_id=? WHERE id=?').run(user.id,same.id);
    db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(same.id,user.id);
    return {id:same.id};
  }
  if(same){db.prepare('INSERT OR IGNORE INTO account_users VALUES(?,?,?)').run(same.id,user.id,at);return {id:same.id,shared:`${name} 已登记在 ${same.ownerName} 名下，改成两人一起用，不会多出一条`};}
  const id=randomUUID();db.prepare('INSERT INTO accounts(id,name,group_id,user_id,demo,registered_at) VALUES(?,?,?,?,?,?)').run(id,name,user.group_id,user.id,user.demo,at);return {id};
}
export function removeAccountUser(db:LedgerDatabase,userId:string,accountId:string,at=Date.now(),actor?:Pick<UserRow,'id'|'name'|'demo'>){
  const a=db.prepare('SELECT * FROM accounts WHERE id=?').get(accountId) as AccountOwner;
  if(a.user_id!==userId){db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(a.id,userId);return;}
  const next=db.prepare('SELECT user_id FROM account_users WHERE account_id=? AND user_id<>? ORDER BY added_at,user_id LIMIT 1').get(a.id,userId) as {user_id:string}|undefined;
  if(next){
    if(db.prepare('SELECT 1 FROM accounts WHERE user_id=? AND name=? AND id<>?').get(next.user_id,a.name,a.id))throw new ApiError(409,'ACCOUNT_OWNER_CONFLICT','接手的人还有同名登记，请先合并视频号');
    db.prepare('UPDATE accounts SET user_id=? WHERE id=?').run(next.user_id,a.id);
    db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id IN (?,?)').run(a.id,userId,next.user_id);return;
  }
  const history=['ad_plan_packages','ad_read_requests','ad_suggestions','intro_uses','account_sales','videos','publications','publish_items','account_stats','account_reads','account_work_flags','channel_notifications','stats_covers','video_previews','video_preview_requests','video_share_links','video_media_attempts','make_jobs'];
  if(history.some(table=>db.prepare(`SELECT 1 FROM ${table} WHERE account_id=? LIMIT 1`).get(a.id))||db.prepare('SELECT 1 FROM account_merges WHERE new_id=?').get(a.id)){
    const owner=db.prepare('SELECT id,name,demo FROM users WHERE id=?').get(userId) as Pick<UserRow,'id'|'name'|'demo'>;
    db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(at,a.id);
    db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(a.id,userId);
    audit(db,actor??owner,'account_retire',a.id,{userId,retiredAt:at},at);
    return `「${a.name}」有历史记录，已停用：不再算${owner.name}的号，以前的数据留着`;
  }
  db.prepare('DELETE FROM accounts WHERE id=?').run(a.id);
}
export function syncUserAccounts(db:LedgerDatabase,before:UserRow,after:UserRow,names:string[],at:number,actor?:UserRow){
  const wanted=new Set(names.map(n=>n.trim())),existing=userAccounts(db,before.id);
  const leaving=before.group_id!==after.group_id?existing.filter(a=>a.user_id!==before.id):[];
  const ownedNames=new Set(existing.filter(a=>a.user_id===before.id).map(a=>a.name.trim()));
  // The form still contains old shared names when a person changes groups.
  // Remove those relationships without recreating/joining them in the new group.
  for(const a of leaving)if(!ownedNames.has(a.name.trim()))wanted.delete(a.name.trim());
  const notices=leaving.map(a=>`换组以后不再和 ${(db.prepare('SELECT name FROM users WHERE id=?').get(a.user_id) as {name:string}).name} 一起用：${a.name}`);
  for(const a of existing)if(!wanted.has(a.name.trim())){const notice=removeAccountUser(db,before.id,a.id,at,actor);if(notice)notices.push(notice);}
  if(before.group_id!==after.group_id){
    for(const a of userAccounts(db,before.id)){
      if(a.user_id!==before.id){removeAccountUser(db,before.id,a.id);continue;}
      const other=(db.prepare(`SELECT u.name FROM users u WHERE u.id<>? AND (u.id=? OR u.id IN (SELECT user_id FROM account_users WHERE account_id=?)) ORDER BY u.name`).all(before.id,a.user_id,a.id) as {name:string}[]).map(u=>u.name);
      if(other.length)throw new ApiError(409,'ACCOUNT_SHARED_GROUP',`「${a.name}」还有 ${other.join('、')} 在用，先把号交给他，再换组`);
    }
    db.prepare('UPDATE accounts SET group_id=? WHERE user_id=? AND retired_at IS NULL').run(after.group_id,after.id);
  }
  return [...notices,...[...wanted].map(name=>addAccountUser(db,after,name,at)).flatMap(r=>r.shared?[r.shared]:[])];
}
export function recordAccountFinder(db:LedgerDatabase,actor:UserRow,id:string,finderId:string,at:number){
  const a=db.prepare('SELECT * FROM accounts WHERE id=?').get(id) as AccountOwner&{finder_id:string|null};
  db.prepare(`INSERT INTO account_finder_seen VALUES(?,?,?,?) ON CONFLICT(account_id,finder_id) DO UPDATE SET first_seen_at=MIN(first_seen_at,excluded.first_seen_at),last_seen_at=MAX(last_seen_at,excluded.last_seen_at)`).run(id,finderId,at,at);
  if(a.finder_id&&a.finder_id!==finderId){audit(db,actor,'account_finder_changed',id,{changed:true},at);return;}
  if(!a.finder_id&&!db.prepare('SELECT 1 FROM accounts WHERE group_id=? AND demo=? AND finder_id=? AND id<>?').get(a.group_id,a.demo,finderId,id))db.prepare('UPDATE accounts SET finder_id=? WHERE id=?').run(finderId,id);
}
