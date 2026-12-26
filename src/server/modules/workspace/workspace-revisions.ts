import type {UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {accountUserSql} from '../../auth/account-identity.js';

type Key=[scope:string,id:string];
export const workspaceQihaoSlotRef="json_extract(CASE WHEN json_valid(s.source_json) THEN s.source_json END,'$.qihao.slotId')";
export const workspaceIntroKeys=(user:UserRow):Key[]=>[['intro-library',String(user.demo)],['intro-person',user.id]];
const readers=new WeakMap<LedgerDatabase,(keys:string,companyAssignments?:boolean)=>string>();

export function workspaceRevisionReader(db:LedgerDatabase) {
  const cached=readers.get(db);
  if(cached)return cached;
  const read=db.prepare(`SELECT COALESCE(r.revision,0) AS revision
    FROM json_each(?) k LEFT JOIN workspace_scope_revisions r
    ON r.scope=json_extract(k.value,'$[0]') AND r.id=json_extract(k.value,'$[1]') ORDER BY k.key`).pluck();
  const company=db.prepare('SELECT revision FROM workspace_input_revision WHERE id=1').pluck();
  const revision=(keys:string,companyAssignments=false)=>JSON.stringify([
    ...read.all(keys),...(companyAssignments?[company.get()]:[]),
  ]);
  readers.set(db,revision);
  return revision;
}

export function workspaceCatalogKeys(groupId:string|null):string {
  return JSON.stringify([['shared',''],['catalog',groupId??'']]);
}

export function workspaceScopeVersions(db:LedgerDatabase,scope:string,ids:readonly string[]) {
  return db.prepare(`SELECT COALESCE(r.revision,0) FROM json_each(?) k LEFT JOIN workspace_scope_revisions r
    ON r.scope=? AND r.id=k.value ORDER BY k.key`).pluck().all(JSON.stringify(ids),scope) as number[];
}

export function workspaceDependencies(db:LedgerDatabase,user:UserRow,background:boolean,at:number) {
  const keys:Key[]=[['shared',''],['person',user.id],['group',user.group_id??''],['catalog',user.group_id??'']];
  if(background)keys.push(['background','']);
  // These sets only change on a roster or publish-job write, which also
  // changes one of the keys above. Retain them with the conditional response.
  const accounts=db.prepare(`
    SELECT 'data' scope,a.id FROM accounts a WHERE ${accountUserSql()}
    UNION SELECT 'data',p.account_id FROM publish_jobs j CROSS JOIN publish_items p ON p.job_id=j.id
      WHERE j.user_id=? AND (p.result IN ('scheduled','pending','uncertain')
        OR (p.result='published' AND p.external_id IS NULL) OR (p.result='failed' AND p.not_started=0))
    UNION SELECT 'publish',a.id FROM accounts a JOIN users u ON u.id=a.user_id
      WHERE a.retired_at IS NULL AND a.demo=? AND u.demo=? AND
        (${accountUserSql()} OR (a.group_id=? AND u.group_id=?))`).all(
    user.id,user.id,user.id,user.demo,user.demo,user.id,user.id,user.group_id,user.group_id,
  ) as {scope:string;id:string}[];
  for(const {scope,id} of accounts)keys.push([scope,id]);
  // Assigned source/benchmark details can include films and metrics from
  // other groups. Keep the company fence for those viewers while assigned.
  const companyAssignments=!!db.prepare(`
    SELECT 1 FROM assignments WHERE assignee_id=?
    UNION ALL SELECT 1 FROM benchmark_assignments a JOIN benchmarks b ON b.id=a.benchmark_id
    WHERE assignee_id=? AND a.removed_at IS NULL AND a.created_at>? AND b.deleted_at IS NULL LIMIT 1
  `).get(user.id,user.id,at-14*86400000);
  return {keys:JSON.stringify(keys),companyAssignments};
}
