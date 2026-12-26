import {createHash,randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../db.js';
import {matchPublication} from '../publish/publication-match.js';

const planAccountTables=['ad_plan_packages','ad_read_requests','ad_suggestions'];
const known=new Set([...planAccountTables,'intro_uses','account_sales','make_jobs','publications','publish_items','videos','account_reads','account_stats','account_work_flags','channel_notifications','stats_covers','video_previews','video_preview_requests','video_share_links','video_media_attempts','account_habits','account_users','account_merges','account_finder_seen','video_read_uploads','qihao_accounts','qihao_auto_login_notices']);
const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"';
export const sha256=(value:string)=>createHash('sha256').update(value).digest('hex');
export function accountReferences(db:LedgerDatabase){
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[];
  const refs=tables.flatMap(({name})=>(db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all() as {table:string;from:string}[]).filter(r=>r.table==='accounts').map(r=>({table:name,column:r.from})));
  const unknown=refs.filter(r=>!known.has(r.table)||r.column!==(r.table==='account_merges'?'new_id':'account_id'));
  if(unknown.length)throw Error('未知 accounts 外键，未执行：'+JSON.stringify(unknown));
  return refs;
}
export function databaseFingerprint(db:LedgerDatabase){
  const tables=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string;sql:string}[];
  return sha256(JSON.stringify(tables.map(t=>({name:t.name,sql:t.sql,rows:(db.prepare(`SELECT * FROM ${quote(t.name)}`).all()).map(r=>JSON.stringify(r)).sort()}))));
}
type Account={id:string;name:string;user_id:string;group_id:string;demo:number;finder_id:string|null;talent_id?:string|null;outfit_id?:string|null;retired_at?:number|null;registered_at?:number|null;avatar_filename?:string|null;avatar_at?:number|null;rowid:number;owner:string;publications:number;items:number;works:number};
type Binding={talent_id:string|null;outfit_id:string|null};
type Group={keep:Account;remove:Account[];members:string[];memberNames:string[];evidence:string[];counts:Record<string,Record<string,number>>;conflicts:string[];binding:Binding;bindingConflicts:string[]};
export type MergePlan={version:2;fingerprint:string;references:ReturnType<typeof accountReferences>;groups:Group[];backfills:{accountId:string;externalId:string;videoId:string}[]};
function mergeBinding(rows:Account[]){
  const talent_id=rows.find(a=>a.talent_id)?.talent_id??null;
  // Never attach another talent's outfit to the retained talent.
  const outfit_id=rows[0].outfit_id??rows.find(a=>a.outfit_id&&a.talent_id===talent_id)?.outfit_id??null;
  const binding={talent_id,outfit_id};
  const bindingConflicts=rows.slice(1).flatMap(a=>(['talent_id','outfit_id'] as const)
    .filter(k=>a[k]&&a[k]!==binding[k]).map(k=>`${k}: ${a.id}=${a[k]}；保留 ${binding[k]??'空'}`));
  return {binding,bindingConflicts};
}
/** Pure reads; the CLI opens with readonly:true, fileMustExist:true. No migrations. */
export function planAccountMerge(db:LedgerDatabase):MergePlan{
  const references=accountReferences(db);
  const accounts=db.prepare(`SELECT a.rowid,a.*,u.name owner,
    (SELECT COUNT(*) FROM publications p WHERE p.account_id=a.id) publications,
    (SELECT COUNT(*) FROM publish_items p WHERE p.account_id=a.id) items,
    (SELECT COUNT(DISTINCT external_id) FROM account_stats s WHERE s.account_id=a.id) works
    FROM accounts a JOIN users u ON u.id=a.user_id ORDER BY a.rowid`).all() as Account[];
  const parent=new Map(accounts.map(a=>[a.id,a.id]));
  const root=(id:string):string=>{const p=parent.get(id)!;if(p===id)return id;const r=root(p);parent.set(id,r);return r;};
  const union=(a:string,b:string)=>parent.set(root(b),root(a));
  const keys=new Map<string,string>(),evidence=new Map<string,string[]>();
  for(const a of accounts){
    const seen=(db.prepare('SELECT finder_id FROM account_finder_seen WHERE account_id=? ORDER BY finder_id').all(a.id) as {finder_id:string}[]).map(r=>r.finder_id);
    const signals=['name:'+a.name.trim(),...[...new Set([a.finder_id,...seen].filter(Boolean))].map(x=>'finder:'+x)];evidence.set(a.id,signals);
    for(const signal of signals){const key=JSON.stringify([a.group_id,a.demo,signal]),other=keys.get(key);if(other)union(other,a.id);else keys.set(key,a.id);}
  }
  const partitions=new Map<string,Account[]>();for(const a of accounts){const key=root(a.id);if(!partitions.has(key))partitions.set(key,[]);partitions.get(key)!.push(a);}
  const groups:Group[]=[];
  for(const rows of partitions.values()){
    if(rows.length<2)continue;
    rows.sort((a,b)=>Number(a.retired_at!=null)-Number(b.retired_at!=null)||b.publications-a.publications||b.items-a.items||b.works-a.works||a.rowid-b.rowid);
    const [keep,...remove]=rows,ids=rows.map(a=>a.id),marks=ids.map(()=>'?').join(','),members=new Set<string>();
    for(const a of remove){
      const direct=a.items+a.works+(db.prepare('SELECT COUNT(*) n FROM account_reads WHERE account_id=?').get(a.id) as {n:number}).n;
      // Empty duplicate owners who actually published/read via a colleague's
      // registration are users too (the reviewed 30-group reference has these).
      const used=direct||db.prepare(`SELECT 1 FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.account_id IN (${marks}) AND j.user_id=? UNION SELECT 1 FROM account_reads WHERE account_id IN (${marks}) AND user_id=? LIMIT 1`).get(...ids,a.user_id,...ids,a.user_id);
      if(used&&a.retired_at==null)members.add(a.user_id);
    }
    for(const r of db.prepare(`SELECT user_id FROM account_users WHERE account_id IN (${marks})`).all(...ids) as {user_id:string}[])members.add(r.user_id);
    members.delete(keep.user_id);
    const counts=Object.fromEntries(rows.map(a=>[a.id,Object.fromEntries(references.map(r=>[r.table,(db.prepare(`SELECT COUNT(*) n FROM ${quote(r.table)} WHERE ${quote(r.column)}=?`).get(a.id) as {n:number}).n]))]));
    const conflicts=(db.prepare(`SELECT job_id,video_id,COUNT(*) n FROM publish_items WHERE account_id IN (${marks}) GROUP BY job_id,video_id HAVING COUNT(*)>1`).all(...ids) as {job_id:string;video_id:string}[]).map(r=>'publish_items UNIQUE: '+r.job_id+'/'+r.video_id);
    groups.push({keep,remove,...mergeBinding(rows),members:[...members].sort(),memberNames:[...members].sort().map(id=>(db.prepare('SELECT name FROM users WHERE id=?').get(id) as {name:string}).name),evidence:[...new Set(rows.flatMap(a=>evidence.get(a.id)!))].sort(),counts,conflicts});
  }
  groups.sort((a,b)=>a.keep.rowid-b.keep.rowid);
  const related=new Map<string,string[]>();for(const g of groups){const ids=[g.keep.id,...g.remove.map(a=>a.id)];for(const id of ids)related.set(id,ids);}
  const backfills:MergePlan['backfills']=[];
  const latest=db.prepare(`SELECT s.* FROM account_stats s WHERE s.rowid=(SELECT s2.rowid FROM account_stats s2 WHERE s2.account_id=s.account_id AND s2.external_id=s.external_id ORDER BY captured_at DESC,rowid DESC LIMIT 1) ORDER BY account_id,external_id`).all() as {account_id:string;external_id:string;description:string;published_at:number;demo:number;video_id:string|null}[];
  for(const s of latest){if(s.video_id)continue;const match=matchPublication(db,s.account_id,s.demo,{externalId:s.external_id,description:s.description,publishedAt:s.published_at},related.get(s.account_id));if(match)backfills.push({accountId:s.account_id,externalId:s.external_id,videoId:match.video_id});}
  return {version:2,fingerprint:databaseFingerprint(db),references,groups,backfills};
}
export const planJson=(plan:MergePlan)=>JSON.stringify(plan,null,2)+'\n';
/** Stable human-approved choices only. Live row counts, backfills, labels and
 * database fingerprints may change before the short maintenance window. */
export function decisionJson(plan:MergePlan){
  return JSON.stringify({version:plan.version,groups:plan.groups.map(g=>({keep:g.keep.id,
    remove:g.remove.map(a=>a.id).sort(),members:[...g.members].sort(),conflicts:[...g.conflicts].sort(),
    binding:g.binding,bindingConflicts:g.bindingConflicts,
    bindings:[g.keep,...g.remove].map(a=>({id:a.id,talent_id:a.talent_id??null,outfit_id:a.outfit_id??null})).sort((a,b)=>a.id.localeCompare(b.id)),
  })).sort((a,b)=>a.keep.localeCompare(b.keep))})+'\n';
}
export const decisionSha256=(plan:MergePlan)=>sha256(decisionJson(plan));
export function planMarkdown(plan:MergePlan,sha:string){
  return '# 视频号合并计划\n\n计划文件 SHA256: `'+sha+'`\n\n决定摘要 SHA256（用户点头后保留，传给 --approved）: `'+decisionSha256(plan)+'`\n\n决定摘要含各组保留登记、并去登记、一起用的人、达人/装扮原绑定、合并后绑定和冲突；不含行数、补认、指纹。维护窗口需重新生成计划，与已批准决定比较。旧版计划必须重新生成。\n\n只读生成。'+plan.groups.length+' 组；并去 '+plan.groups.reduce((n,g)=>n+g.remove.length,0)+' 条登记；可补认 '+plan.backfills.length+' 条作品。\n\n|号名|保留登记 / 登记人|并去登记 / 登记人|一起用|凭据|补认|冲突|合并后达人 / 装扮|绑定冲突（保留原绑定）|\n|---|---|---|---|---|---:|---|---|---|\n'+plan.groups.map(g=>'|'+[g.keep.name,g.keep.id+' / '+g.keep.owner,g.remove.map(a=>a.id+' / '+a.owner).join('<br>'),g.memberNames.join('、')||'—',g.evidence.join('<br>'),plan.backfills.filter(b=>[g.keep.id,...g.remove.map(a=>a.id)].includes(b.accountId)).length,g.conflicts.join('<br>')||'无',(g.binding.talent_id||'空')+' / '+(g.binding.outfit_id||'空'),g.bindingConflicts.join('<br>')||'无'].join('|')+'|').join('\n')+'\n';
}
/** Every change is one transaction. Direct rows never use REPLACE, which could
 * cascade-delete history. Dedup tables keep the keeper on key collision; shares
 * keep greatest fetched_at. File/object losers are reported, never removed. */
export function applyAccountMerge(db:LedgerDatabase,plan:MergePlan,sha:string,approved?:string,at=Date.now()){
  if(sha256(planJson(plan))!==sha)throw Error('计划 SHA256 不符，未执行');
  if(!approved||!/^[a-f0-9]{64}$/i.test(approved))throw Error('必须提供 --approved 决定摘要 SHA256，未执行');
  if(decisionSha256(plan)!==approved.toLowerCase())throw Error('决定摘要与用户批准的决定不一致，整份未执行');
  const report:{groups:number;skipped:Record<string,number>;abandoned:{table:string;file:string}[];backfilledRows:number}={groups:0,skipped:{},abandoned:[],backfilledRows:0};
  db.transaction(()=>{
    const refs=accountReferences(db);
    if(databaseFingerprint(db)!==plan.fingerprint)throw Error('数据库已变化或计划已执行，整份未执行');
    if(JSON.stringify(refs)!==JSON.stringify(plan.references)||plan.version!==2)throw Error('计划结构不匹配，请重新生成包含达人/装扮绑定的计划');
    const verified=planAccountMerge(db);if(planJson(verified)!==planJson(plan))throw Error('计划不再匹配当前登记');
    if(plan.groups.some(g=>g.conflicts.length))throw Error('publish_items UNIQUE 冲突，整份未执行：'+plan.groups.flatMap(g=>g.conflicts).join('；'));
    for(const g of plan.groups){
      const keep=g.keep.id,oldIds=g.remove.map(a=>a.id),all=[keep,...oldIds];
      // Clear losing finder uniqueness before filling the keeper.
      const latest=(db.prepare(`SELECT MAX(last_published_at) at FROM accounts WHERE id IN (${all.map(()=>'?').join(',')})`).get(...all) as {at:number|null}).at;
      db.prepare(`UPDATE accounts SET finder_id=NULL WHERE id IN (${oldIds.map(()=>'?').join(',')})`).run(...oldIds);
      db.prepare('UPDATE accounts SET last_published_at=?,finder_id=COALESCE(finder_id,?) WHERE id=?').run(latest,g.keep.finder_id||g.remove.find(a=>a.finder_id)?.finder_id||null,keep);
      if('talent_id' in g.keep)db.prepare('UPDATE accounts SET talent_id=?,outfit_id=? WHERE id=?').run(g.binding.talent_id,g.binding.outfit_id,keep);
      // Also supports a readonly plan/apply against an older, unmigrated database.
      if('retired_at' in g.keep)db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run([g.keep,...g.remove].some(a=>a.retired_at==null)?null:g.keep.retired_at,keep);
      if('registered_at' in g.keep){
        const dates=[g.keep,...g.remove].map(a=>a.registered_at);
        db.prepare('UPDATE accounts SET registered_at=? WHERE id=?').run(dates.every(at=>at!=null)?Math.min(...dates):null,keep);
      }
      if('avatar_filename' in g.keep){const avatar=[g.keep,...g.remove].filter(a=>a.avatar_filename).sort((a,b)=>(b.avatar_at??0)-(a.avatar_at??0))[0];if(avatar)db.prepare('UPDATE accounts SET avatar_filename=?,avatar_at=? WHERE id=?').run(avatar.avatar_filename,avatar.avatar_at,keep);}
      for(const old of oldIds){
        for(const table of planAccountTables.filter(t=>refs.some(r=>r.table===t)))db.prepare(`UPDATE ${table} SET account_id=? WHERE account_id=?`).run(keep,old);
        if(refs.some(r=>r.table==='video_read_uploads')){
          db.prepare(`DELETE FROM video_read_uploads AS old WHERE account_id=? AND EXISTS(
            SELECT 1 FROM video_read_uploads kept WHERE kept.account_id=? AND kept.captured_at=old.captured_at)`).run(old,keep);
          db.prepare('UPDATE video_read_uploads SET account_id=? WHERE account_id=?').run(keep,old);
        }
        for(const table of [...(refs.some(r=>r.table==='intro_uses')?['intro_uses']:[]),'publications','publish_items','videos','account_reads','make_jobs'])db.prepare(`UPDATE ${table} SET account_id=? WHERE account_id=?`).run(keep,old);
        for(const table of [...(refs.some(r=>r.table==='account_sales')?['account_sales']:[]),'account_stats','account_work_flags','video_preview_requests','channel_notifications','stats_covers','video_previews','video_share_links','account_habits',...(refs.some(r=>r.table==='video_media_attempts')?['video_media_attempts']:[])]){
          for(const row of db.prepare(`SELECT rowid _rowid,* FROM ${table} WHERE account_id=? ORDER BY rowid`).all(old) as any[]){
            const keys=table==='account_sales'?['day']:table==='account_stats'||table==='account_work_flags'?['external_id','captured_at']:table==='video_preview_requests'?['external_id','day']:table==='video_media_attempts'?['external_id','kind']:table==='channel_notifications'?['captured_at','raw_sha256']:table==='account_habits'?[]:['external_id'];
            const existing=db.prepare(`SELECT rowid _rowid,* FROM ${table} WHERE account_id=?${keys.map(k=>' AND '+k+'=?').join('')}`).get(keep,...keys.map(k=>row[k])) as any;
            if(existing){
              if(table==='account_sales'&&(row.final>existing.final||row.final===existing.final&&row.captured_at>existing.captured_at))db.prepare('UPDATE account_sales SET final=?,captured_at=?,amount_fen=?,orders=?,buyers=?,refund_fen=? WHERE rowid=?').run(row.final,row.captured_at,row.amount_fen,row.orders,row.buyers,row.refund_fen,existing._rowid);
              if(table==='video_share_links'&&row.fetched_at>existing.fetched_at)db.prepare('UPDATE video_share_links SET share_url=?,fetched_at=? WHERE rowid=?').run(row.share_url,row.fetched_at,existing._rowid);
              if(table==='video_media_attempts'&&row.updated_at>existing.updated_at)db.prepare('UPDATE video_media_attempts SET state=?,updated_at=? WHERE rowid=?').run(row.state,row.updated_at,existing._rowid);
              if(table==='stats_covers'||table==='video_previews')report.abandoned.push({table,file:row.filename||row.object_key});
              report.skipped[table]=(report.skipped[table]||0)+1;db.prepare(`DELETE FROM ${table} WHERE rowid=?`).run(row._rowid);
            }else db.prepare(`UPDATE ${table} SET account_id=? WHERE rowid=?`).run(keep,row._rowid);
          }
        }
        for(const r of db.prepare('SELECT * FROM account_finder_seen WHERE account_id=?').all(old) as any[])db.prepare('INSERT INTO account_finder_seen VALUES(?,?,?,?) ON CONFLICT(account_id,finder_id) DO UPDATE SET first_seen_at=MIN(first_seen_at,excluded.first_seen_at),last_seen_at=MAX(last_seen_at,excluded.last_seen_at)').run(keep,r.finder_id,r.first_seen_at,r.last_seen_at);
        db.prepare('DELETE FROM account_finder_seen WHERE account_id=?').run(old);
        for(const r of db.prepare('SELECT * FROM account_users WHERE account_id=?').all(old) as any[])db.prepare('INSERT INTO account_users VALUES(?,?,?) ON CONFLICT DO NOTHING').run(keep,r.user_id,r.added_at);
        db.prepare('DELETE FROM account_users WHERE account_id=?').run(old);
        if(refs.some(r=>r.table==='qihao_accounts')){
          db.prepare(`INSERT OR IGNORE INTO qihao_accounts(account_id,group_id,talent_id,enabled)
            SELECT a.id,q.group_id,q.talent_id,q.enabled FROM qihao_accounts q JOIN accounts a
            ON a.id=? AND a.group_id=q.group_id AND a.talent_id=q.talent_id WHERE q.account_id=?`).run(keep,old);
          db.prepare('DELETE FROM qihao_accounts WHERE account_id=?').run(old);
        }
        if(refs.some(r=>r.table==='qihao_auto_login_notices')){
          db.prepare(`INSERT OR IGNORE INTO qihao_auto_login_notices(account_id,day)
            SELECT ?,day FROM qihao_auto_login_notices WHERE account_id=?`).run(keep,old);
          db.prepare('DELETE FROM qihao_auto_login_notices WHERE account_id=?').run(old);
        }
        db.prepare('UPDATE account_merges SET new_id=? WHERE new_id=?').run(keep,old);
        db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(old,keep,at,'approved offline merge');
        for(const ref of refs)if(db.prepare(`SELECT 1 FROM ${quote(ref.table)} WHERE ${quote(ref.column)}=? LIMIT 1`).get(old))throw Error('旧登记仍被引用：'+ref.table+'/'+old);
        db.prepare('DELETE FROM accounts WHERE id=?').run(old);
      }
      for(const member of g.members)db.prepare('INSERT INTO account_users VALUES(?,?,?) ON CONFLICT DO NOTHING').run(keep,member,at);
      db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(keep,g.keep.user_id);
      db.prepare('INSERT INTO audit_logs(id,actor_id,actor_name,action,target_id,changes_json,created_at,demo) VALUES(?,NULL,?,?,?,?,?,?)').run(randomUUID(),'离线合并脚本','account_merge',keep,JSON.stringify({oldIds,members:g.members,binding:g.binding,bindingConflicts:g.bindingConflicts,planSha256:sha,approvedDecisionSha256:approved.toLowerCase()}),at,g.keep.demo);
      report.groups++;
    }
    for(const b of plan.backfills){const target=(db.prepare('SELECT new_id FROM account_merges WHERE old_id=?').get(b.accountId) as {new_id:string}|undefined)?.new_id||b.accountId;
      report.backfilledRows+=db.prepare("UPDATE account_stats SET video_id=?,match_method='publication' WHERE account_id=? AND external_id=? AND (video_id IS NULL OR video_id=?)").run(b.videoId,target,b.externalId,b.videoId).changes;
    }
    // account_stats UPDATE/DELETE fires both OLD and NEW TEMP dirty-day triggers.
    // Other connections detect data_version; their next history read rebuilds.
    if((db.pragma('foreign_key_check') as unknown[]).length)throw Error('外键核验失败，整份回滚');
    if(db.prepare('SELECT 1 FROM account_merges a JOIN account_merges b ON a.new_id=b.old_id LIMIT 1').get())throw Error('发现合并链，整份回滚');
  })();return report;
}
