import {createHash, randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../db.js';
import {backlogMigration} from '../../migrations/backlog-migration.js';
import {folderFileStem} from '../../../shared/workspace/folder-label.js';

type Row=Record<string,any>;
type Image={videos:Row[];publications:Row[];account_stats:Row[];publish_items:Row[]};
const tables=['videos','publications','account_stats','publish_items'] as const;
const norm=(s:string)=>folderFileStem(s).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
function source(row:Row){try{return JSON.parse(row.source_json||'{}');}catch{return {};}}
function titles(row:Row):string[]{
  const s=source(row);
  // Product names and generated display labels alone are not evidence of identity.
  return [...new Set([s.draftName,s.draftTitle,s.taskTitle,s.title,s.draft?.name,s.draft?.title,row.filename]
    .filter((x):x is string=>typeof x==='string').map(folderFileStem).filter(x=>norm(x).length>=4))];
}
const example=(v:Row)=>({id:v.id,title:titles(v)[0]||v.product,filename:v.filename,duration:v.duration,
  importedAt:v.imported_at,submittedAt:v.submitted_at,folderAddedAt:source(v).folderAddedAt??v.source_created_at});
export function folderBackfillReport(db:LedgerDatabase){
  const hasMerge=(db.pragma('table_info(videos)') as Row[]).some(c=>c.name==='merged_into_video_id');
  const rows=db.prepare(`SELECT v.*,s.filename,s.origin,s.source_json,s.created_at source_created_at,u.name user_name
    FROM videos v JOIN source_files s ON s.video_id=v.id JOIN users u ON u.id=v.user_id ${hasMerge?'WHERE v.merged_into_video_id IS NULL':''} ORDER BY v.id`).all() as Row[];
  const published=new Set((db.prepare("SELECT DISTINCT video_id FROM publications WHERE result='published'").all() as Row[]).map(p=>p.video_id));
  const folders=rows.filter(v=>v.origin==='folder'&&v.status==='published');
  const originals=rows.filter(v=>['ready','in_jianying'].includes(v.status)&&!published.has(v.id));
  const results=folders.map(folder=>{
    const same=originals.filter(o=>o.user_id===folder.user_id&&o.demo===folder.demo);
    const name=norm(folder.filename||'');
    const named=same.filter(o=>titles(o).some(t=>name.includes(norm(t))));
    const timed=named.filter(o=>typeof o.duration==='number'&&o.duration>0&&typeof folder.duration==='number'&&folder.duration>0&&Math.abs(o.duration-folder.duration)<=1);
    const candidates=timed.filter(o=>{
      // Missing import time is insufficient evidence; never substitute submitted/ready time.
      const added=source(folder).folderAddedAt??folder.source_created_at;
      return typeof added==='number'&&typeof o.imported_at==='number'&&added>o.imported_at;
    });
    const active=db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled','uncertain','stalled')").get(folder.id);
    let reason=!published.has(folder.id)?'标成已发但缺少成功发布记录，请先核对发布记录':active?'文件夹这条还有未完的发布单':!same.length?'同一个人名下没有可补认的原片':!named.length?'文件名认不出原片草稿名或任务标题':!timed.length?'时长缺失或相差超过 1 秒':!candidates.length?'原片没有导入时间，或拖入时间不晚于导入时间':candidates.length>1?'多个原片都像，不能唯一确定':'';
    if(!reason&&db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled','uncertain','stalled')").get(candidates[0].id))reason='原片还有未完的发布单';
    if(!reason&&db.prepare('SELECT 1 FROM publish_items f JOIN publish_items o ON o.job_id=f.job_id AND o.account_id=f.account_id WHERE f.video_id=? AND o.video_id=?').get(folder.id,candidates[0].id))reason='同一发布单里已经有这个原片和账号，需先人工对账';
    return {folderId:folder.id,userId:folder.user_id,userName:folder.user_name,originalId:candidates.length===1?candidates[0].id:null,
      matched:!reason,reason,folder:example(folder),candidates:candidates.map(example)};
  });
  const claims=new Map<string,number>();
  for(const r of results)if(r.matched)claims.set(r.originalId!,1+(claims.get(r.originalId!)||0));
  for(const r of results)if(r.matched&&(claims.get(r.originalId!)||0)>1){r.matched=false;r.reason='多个文件夹片子指向同一原片，不能唯一确定';}
  const matched=results.filter(r=>r.matched),unmatched=results.filter(r=>!r.matched);
  const byPerson=[...new Set(results.map(r=>r.userId))].map(userId=>({userId,userName:results.find(r=>r.userId===userId)!.userName,
    matched:matched.filter(r=>r.userId===userId).length,unmatched:unmatched.filter(r=>r.userId===userId).length}));
  return {generatedAt:Date.now(),matchedCount:matched.length,unmatchedCount:unmatched.length,byPerson,results,samples:matched.slice(0,20)};
}
export function folderBackfillMarkdown(report:ReturnType<typeof folderBackfillReport>){
  const stamp=(t:any)=>typeof t==='number'?new Date(t).toISOString():'缺失';
  return ['# 文件夹历史补认清单',`唯一配上 ${report.matchedCount} 条；没有配上 ${report.unmatchedCount} 条。`,
    '## 按人统计',...report.byPerson.map(p=>`- ${p.userName}：配上 ${p.matched}，未配上 ${p.unmatched}`),
    '## 未配上及原因',...report.results.filter(r=>!r.matched).map(r=>`- ${r.userName} / ${r.folder.filename}（${r.folderId}）：${r.reason}；候选 ${r.candidates.map(c=>c.id).join('、')||'无'}`),
    '## 最多 20 条样例',...report.samples.map(r=>`- ${r.userName}：${r.folder.title}（${r.folder.duration} 秒，拖入 ${stamp(r.folder.folderAddedAt)}） → ${r.candidates[0].title}（${r.candidates[0].duration} 秒，导入 ${stamp(r.candidates[0].importedAt)}）`),
    '','完整两边信息和所有候选见同名 JSON。默认只读；只有 --apply 才会写数据库。',''].join('\n\n');
}
function image(db:LedgerDatabase,folderId:string,originalId:string):Image{
  return Object.fromEntries(tables.map(table=>[table,db.prepare(`SELECT * FROM ${table} WHERE ${table==='videos'?'id':'video_id'} IN (?,?) ORDER BY id`).all(folderId,originalId)])) as Image;
}
function log(db:LedgerDatabase,action:string,target:string,changes:Row,at:number,demo:number){
  db.prepare('INSERT INTO audit_logs(id,actor_name,action,target_id,changes_json,created_at,demo) VALUES(?,?,?,?,?,?,?)')
    .run(randomUUID(),'离线补认脚本',action,target,JSON.stringify(changes),at,demo);
}
function ensureMigration(db:LedgerDatabase,at:number){
  const migration=db.prepare('SELECT checksum FROM schema_migrations WHERE version=28').get() as Row|undefined;
  const checksum=createHash('sha256').update(backlogMigration.sql).digest('hex');
  if(migration){if(migration.checksum!==checksum)throw Error('数据库 28 号迁移不一致，已停止');return;}
  const last=db.prepare('SELECT MAX(version) version FROM schema_migrations').get() as Row;
  if(last.version!==27)throw Error('请先把数据库拷贝升级到 27 号迁移');
  db.exec(backlogMigration.sql);
  db.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(28,backlogMigration.name,checksum,at);
}
export function applyFolderBackfill(db:LedgerDatabase,at=Date.now()){
  return db.transaction(()=>{
    ensureMigration(db,at);
    const report=folderBackfillReport(db),runId=randomUUID();
    for(const r of report.results.filter(r=>r.matched)){
      const originalId=r.originalId!,before=image(db,r.folderId,originalId),folder=before.videos.find(v=>v.id===r.folderId)!;
      const id=randomUUID();
      db.prepare('UPDATE publications SET video_id=? WHERE video_id=?').run(originalId,r.folderId);
      db.prepare('UPDATE account_stats SET video_id=? WHERE video_id=?').run(originalId,r.folderId);
      db.prepare('UPDATE publish_items SET video_id=? WHERE video_id=?').run(originalId,r.folderId);
      const pub=db.prepare("SELECT MIN(published_at) at FROM publications WHERE video_id=? AND result='published'").get(originalId) as Row;
      db.prepare("UPDATE videos SET status='published',published_at=?,stuck_reason=NULL,updated_at=? WHERE id=?").run(pub.at??folder.published_at,at,originalId);
      db.prepare("UPDATE videos SET merged_into_video_id=?,stuck_reason='并入原片',updated_at=? WHERE id=?").run(originalId,at,r.folderId);
      const after=image(db,r.folderId,originalId);
      db.prepare('INSERT INTO folder_original_merges VALUES(?,?,?,?,?,?,?,NULL)').run(id,runId,r.folderId,originalId,JSON.stringify(before),JSON.stringify(after),at);
      log(db,'folder_original_merge',r.folderId,{mergeId:id,runId,originalId},at,folder.demo);
    }
    return {runId,applied:report.matchedCount,report};
  }).immediate();
}
export function undoFolderBackfill(db:LedgerDatabase,runId:string,at=Date.now()){
  return db.transaction(()=>{
    const merges=db.prepare('SELECT * FROM folder_original_merges WHERE run_id=? AND undone_at IS NULL ORDER BY id').all(runId) as Row[];
    // Validate every entry before restoring any row. Never overwrite work since apply.
    for(const m of merges)if(JSON.stringify(image(db,m.folder_video_id,m.original_video_id))!==m.after_json)throw Error('补认后数据已变化，不能覆盖：'+m.folder_video_id);
    for(const m of merges){
      const before=JSON.parse(m.before_json) as Image;
      for(const table of tables)for(const row of before[table]){
        const columns=Object.keys(row).filter(c=>c!=='id');
        db.prepare(`UPDATE ${table} SET ${columns.map(c=>c+'=?').join(',')} WHERE id=?`).run(...columns.map(c=>row[c]),row.id);
      }
      db.prepare('UPDATE folder_original_merges SET undone_at=? WHERE id=?').run(at,m.id);
      log(db,'folder_original_merge_undo',m.folder_video_id,{mergeId:m.id,runId},at,before.videos[0].demo);
    }
    return {undone:merges.length};
  }).immediate();
}
