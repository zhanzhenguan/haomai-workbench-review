type Operation='INSERT'|'UPDATE'|'DELETE';
type Row='OLD'|'NEW';
type Trigger={
  table:string;
  statements:(row:Row,op:Operation)=>string;
  when?:(op:Operation)=>string;
};

// Use SELECT ... WHERE for conditional upserts so SQLite uses the same
// conflict handling from triggers invoked by foreign-key cascades.
export const mark=(scope:string,id:string,condition='1')=>`INSERT INTO workspace_scope_revisions(scope,id,revision)
  SELECT '${scope}',${id},1 WHERE ${id} IS NOT NULL AND (${condition})
  ON CONFLICT(scope,id) DO UPDATE SET revision=revision+1;`;
const shared=()=>mark('shared',"''");
const reconcile=(condition?:string)=>mark('benchmark-reconcile',"''",condition);
const person=(id:string)=>mark('person',id);
const owner=(video:string)=>`(SELECT user_id FROM videos WHERE id=${video})`;
const group=(user:string)=>`(SELECT group_id FROM users WHERE id=${user})`;
const jobOwner=(job:string)=>`(SELECT user_id FROM publish_jobs WHERE id=${job})`;
const changed=(...columns:string[])=>columns.map(c=>`OLD.${c} IS NOT NEW.${c}`).join(' OR ');
const fields=(...columns:string[])=>(op:Operation)=>op==='UPDATE'?changed(...columns):'';
const groupHot=(video:string,groupId=group(owner(video)))=>mark('group',groupId,
  `EXISTS(SELECT 1 FROM account_stats WHERE video_id=${video} AND demo=0 AND shares>0)`);
const groupForStat=(r:Row)=>group(`(SELECT user_id FROM accounts WHERE id=${r}.account_id)`);
const groupCatalog=(r:Row,op:Operation)=>mark('catalog',group(r+'.user_id'),`
  ${op==='UPDATE'?`(${changed('user_id','product')}) AND `:''}${r}.product<>'' AND NOT EXISTS(
  SELECT 1 FROM users u CROSS JOIN videos v ON v.user_id=u.id
  WHERE u.group_id=${group(r+'.user_id')} AND v.product=${r}.product AND v.id<>${r}.id
)`);
const possibleHot=(r:Row)=>`(${r}.demo=0 AND ${r}.video_id IS NOT NULL AND ${r}.shares>0)
  OR EXISTS(SELECT 1 FROM account_stats s WHERE s.account_id=${r}.account_id AND s.external_id=${r}.external_id
    AND s.demo=0 AND s.video_id IS NOT NULL AND s.shares>0)`;
const workSet=(r:Row,op:Operation)=>mark('publish',r+'.account_id',`
  ${op==='UPDATE'?`(${changed('account_id','demo','external_id')}) AND `:''}
  NOT EXISTS(SELECT 1 FROM account_stats s WHERE s.account_id=${r}.account_id AND s.demo=${r}.demo
    AND s.external_id=${r}.external_id AND s.id<>${r}.id)`);

const triggers:Trigger[]=[
  ...['account_merges','library_products','library_product_aliases','library_talents',
    'library_outfits','benchmarks','festivals'].map(table=>({table,statements:shared})),
  {table:'users',statements:shared,when:fields('id','name','group_id','role','status','demo','team_lead','team_lead_id')},
  {table:'users',statements:()=>reconcile(),when:fields('id','group_id','demo')},
  {table:'settings',statements:shared,when:fields('key','value_json')},
  {table:'settings',statements:r=>reconcile(`${r}.key='hot-ranking-v1'`),when:fields('key','value_json')},
  {table:'groups',statements:r=>mark('group',r+'.id')+mark('background',"''"),when:fields('id','name','demo','library_root')},
  {table:'groups',statements:()=>reconcile(),when:fields('id','demo')},
  {table:'accounts',statements:shared,when:fields('id','name','user_id','group_id','demo','retired_at','talent_id')},
  {table:'accounts',statements:()=>reconcile(),when:fields('id','user_id','demo')},
  {table:'accounts',statements:r=>mark('publish',r+'.id'),when:fields('last_published_at')},
  {table:'account_users',statements:r=>person(r+'.user_id'),when:fields('account_id','user_id')},
  {table:'account_habits',statements:r=>mark('data',r+'.account_id')+mark('publish',r+'.account_id'),
    when:fields('account_id','is_original','comment_selection')},
  {table:'account_stats',statements:(r,op)=>mark('data',r+'.account_id')+workSet(r,op)+mark('group',groupForStat(r),possibleHot(r))+
    reconcile(`${r}.demo=0 AND ${r}.video_id IS NOT NULL AND ${r}.shares>0
      AND NOT EXISTS(SELECT 1 FROM benchmark_hot_entries WHERE video_id=${r}.video_id)`)},
  {table:'account_reads',statements:r=>mark('data',r+'.account_id')},
  ...['product_links','product_descriptions','product_facts','publish_jobs'].map(table=>({
    table,statements:(r:Row)=>person(r+'.user_id'),
  })),
  {table:'conversations',statements:r=>person(r+'.user_id')+reconcile(`${r}.benchmark_id IS NOT NULL`)},
  {table:'videos',statements:(r,op)=>person(r+'.user_id')+groupHot(r+'.id',group(r+'.user_id'))+groupCatalog(r,op)+
    reconcile(op==='UPDATE'?`(${changed('id','user_id','copy','updated_at','demo')})`:undefined)+
    mark('background',"''",`${r}.demo=0 AND ${r}.product<>''${op==='UPDATE'?` AND (${changed('demo','product','submitted_at')})`:''}`)},
  {table:'source_files',statements:r=>person(r+'.user_id')+person(owner(r+'.video_id'))+groupHot(r+'.video_id')},
  {table:'video_events',statements:r=>person(r+'.user_id')+person(owner(r+'.video_id')),when:op=>op==='INSERT'?"NEW.type!='heartbeat'":op==='DELETE'?"OLD.type!='heartbeat'":''},
  ...['publications','editing_queue_snapshots'].map(table=>({table,statements:(r:Row)=>person(owner(r+'.video_id'))})),
  {table:'publish_items',statements:r=>person(jobOwner(r+'.job_id'))},
  {table:'audit_logs',statements:r=>mark('person',`(SELECT j.user_id FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
    WHERE p.publication_id=${r}.target_id)`,`${r}.action='publish_capture_checked'`)},
  {table:'product_shots',statements:r=>person(r+'.user_id')+mark('catalog',group(r+'.user_id'))},
  {table:'product_aliases',statements:r=>mark('catalog',r+'.group_id')+mark('background',"''")},
  ...['assignments','benchmark_assignments'].map(table=>({table,statements:(r:Row)=>person(r+'.assignee_id')})),
  {table:'benchmark_videos',statements:r=>groupHot(r+'.video_id')+reconcile(),when:fields('video_id','benchmark_id','conversation_id','similarity')},
  {table:'benchmark_hot_entries',statements:()=>reconcile(),when:fields('video_id')},
  {table:'hot_list_removals',statements:r=>mark('person',r+'.viewer_id',`${r}.scope='mine'`)+
    mark('group',group(owner(r+'.video_id')),`${r}.scope='company'`)},
];

const operations:Operation[]=['INSERT','UPDATE','DELETE'];
export const workspaceScopesMigration={
  version:53,
  name:'workspace_scope_revisions',
  sql:`
CREATE TABLE workspace_scope_revisions(
  scope TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(scope,id)
) WITHOUT ROWID;
CREATE INDEX videos_workspace_product ON videos(user_id,product);
${triggers.flatMap(({table,statements,when},i)=>operations.map(op=>{
  const rows:Row[]=op==='INSERT'?['NEW']:op==='DELETE'?['OLD']:['OLD','NEW'];
  const predicate=when?.(op);
  return `CREATE TRIGGER workspace_scope_${table}_${i}_${op.toLowerCase()} AFTER ${op} ON ${table}
    ${predicate?'WHEN '+predicate:''} BEGIN
    ${rows.map(row=>statements(row,op)).join('\n')} END;`;
})).join('\n')}
CREATE TRIGGER workspace_scope_account_stats_replace BEFORE INSERT ON account_stats
WHEN EXISTS(SELECT 1 FROM account_stats WHERE id=NEW.id
  AND (account_id IS NOT NEW.account_id OR external_id IS NOT NEW.external_id OR demo IS NOT NEW.demo))
BEGIN
  ${mark('data','(SELECT account_id FROM account_stats WHERE id=NEW.id)')}
  ${mark('publish','(SELECT account_id FROM account_stats WHERE id=NEW.id)')}
  ${mark('group',group('(SELECT a.user_id FROM account_stats s JOIN accounts a ON a.id=s.account_id WHERE s.id=NEW.id)'))}
  ${reconcile()}
END;
CREATE TRIGGER workspace_scope_account_stats_replace_hot BEFORE INSERT ON account_stats
WHEN NEW.video_id IS NULL OR NEW.demo<>0 OR NEW.shares<=0
BEGIN
  INSERT INTO workspace_scope_revisions(scope,id,revision)
    SELECT 'group',u.group_id,1 FROM account_stats s JOIN accounts a ON a.id=s.account_id JOIN users u ON u.id=a.user_id
    WHERE (s.id=NEW.id OR (s.account_id=NEW.account_id AND s.external_id=NEW.external_id AND s.captured_at=NEW.captured_at))
      AND s.demo=0 AND s.video_id IS NOT NULL AND s.shares>0 AND u.group_id IS NOT NULL
    GROUP BY u.group_id ON CONFLICT(scope,id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER workspace_scope_account_reads_replace BEFORE INSERT ON account_reads
WHEN EXISTS(SELECT 1 FROM account_reads WHERE id=NEW.id AND account_id IS NOT NEW.account_id)
BEGIN
  ${mark('data','(SELECT account_id FROM account_reads WHERE id=NEW.id)')}
END;
`,
};
