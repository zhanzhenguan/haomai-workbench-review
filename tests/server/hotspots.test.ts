import {permissionFlags} from '../../src/server/auth/permission-flags';
import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../../src/server/db';
import {DAY} from '../../src/server/auth/auth';
import {hotRanking} from '../../src/server/modules/hot/hot-ranking';
import {latestStatsFrom} from '../../src/server/utils/latest-stats';
import {nextWorkspaceBoundary} from '../../src/server/modules/workspace/workspace-poll';
import {copyDice,reconcileBenchmarkVideos} from '../../src/server/modules/benchmark/benchmark-domain';
import {captureCandidates} from '../../src/server/modules/publish/publication-capture';
import {referenceCaptureCandidates} from '../helpers/capture-before';

test('发布回查批量化逐字节等同旧版：合并账号、同文歧义、历史冲突、证据优先级和定时窗口',()=>{
 const db=openDatabase(':memory:'),at=1800000000000;
 try{
  db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES ('u','人','19900000000','g1','member','LOCAL_NONLOGIN',?,?)").run(at,at);
  for(const id of ['a','old','related'])db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,?,'u','g1')").run(id,id);
  db.prepare("INSERT INTO account_merges(old_id,new_id,merged_at) VALUES ('old','a',?)").run(at);
  const add=(table:string,row:Record<string,unknown>)=>db.prepare(`INSERT INTO ${table}(${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(()=>'?').join(',')})`).run(...Object.values(row));
  const works=[];
  for(let i=0;i<8;i++){
   const id='v'+i,description=i===2?'文案1':'文案'+i;
   add('videos',{id,line:'talk',user_id:'u',product:'产品',copy:description,status:'ready',submitted_at:at,updated_at:at});
   add('publish_jobs',{id:'j'+i,user_id:'u',request_id:'r'+i,payload_hash:'local',rename_after:0,created_at:at-10000});
   add('publish_items',{id:'p'+i,job_id:'j'+i,video_id:id,account_id:i%2?'old':'a',publication_id:'pub'+i,product_name:'产品',is_original:1,description,short_title:'短标题',ai_label:'声明',result:'pending',scheduled_at:i===5?at+10000:null,published_at:i===0?at:null,updated_at:at});
   add('audit_logs',{id:'audit'+i,actor_name:'人',action:'publish_prepared',target_id:'pub'+i,changes_json:'{}',created_at:at});
   works.push({externalId:'w'+i,description,publishedAt:at});
  }
  // All evidence clocks exist: publishing beats result beats preparation.
  add('video_events',{id:'e1',client_event_id:'ce1',user_id:'u',video_id:'v3',type:'publishing',occurred_at:at+1000,received_at:at,payload_json:'{}'});
  add('video_events',{id:'e2',client_event_id:'ce2',user_id:'u',video_id:'v3',type:'publication_result',occurred_at:at+900000,received_at:at,payload_json:JSON.stringify({data:{publicationId:'pub3'}})});
  // Explicit TEXT affinity matches the old comparison and enables an equality
  // seek on the JSON expression (without it SQLite scans the partial index).
  db.prepare("UPDATE publish_items SET publication_id='7' WHERE id='p7'").run();
  add('video_events',{id:'numeric',client_event_id:'ce-numeric',user_id:'u',video_id:'v7',type:'publication_result',occurred_at:at,received_at:at,payload_json:JSON.stringify({data:{publicationId:7}})});
  const prepare=db.prepare.bind(db);let evidenceSql='',evidenceArgs:unknown[]=[];
  db.prepare=((sql:string)=>{
   const stmt=prepare(sql);
   if(sql.includes('COALESCE((SELECT MIN(e.occurred_at)')){
    const all=stmt.all.bind(stmt);evidenceSql=sql;
    stmt.all=(...args:unknown[])=>{evidenceArgs=args;return all(...args);};
   }
   return stmt;
  }) as typeof db.prepare;
  captureCandidates(db,'a',0,[works[3]],at);db.prepare=prepare;
  assert.deepEqual(evidenceArgs,['["p3"]']);
  const plan=db.prepare('EXPLAIN QUERY PLAN '+evidenceSql).all(...evidenceArgs) as {detail:string}[];
  assert.ok(plan.some(p=>p.detail.includes('events_publication_result_capture')&&p.detail.includes('<expr>=?')),JSON.stringify(plan));
  assert.ok(plan.some(p=>p.detail.includes('events_publishing_capture')&&p.detail.includes('video_id=?')),JSON.stringify(plan));
  db.prepare("UPDATE publish_items SET external_id='w3' WHERE id='p0'").run();
  assert.deepEqual(captureCandidates(db,'a',0,[works[3]],at),[],'不查其它文案的事件，仍保留它们占用的作品编号');
  db.prepare("UPDATE publish_items SET external_id=NULL WHERE id='p0'").run();
  const stat=(id:string,account:string,external:string,description:string,video:string|null,captured:number,demo=0)=>add('account_stats',{id,account_id:account,external_id:external,video_id:video,description,published_at:at,captured_at:captured,match_method:'publication',demo});
  stat('conflict','a','w4','文案4','v0',at-1000);
  stat('historical','old','another','文案6',null,at-1000); // Blocks a second work across batches.
  stat('other-demo','a','another-scope','文案3',null,at-1000);
  stat('other-demo-head','a','another-scope','文案3',null,at,1); // A different demo at the head hides the old row.
  stat('merge-first','a','duplicate','不相同',null,at-1000);
  stat('merge-last','old','duplicate','文案7',null,at); // Keep the old account/external traversal order.
  stat('related','related','w0','文案0','v1',at-1000); // Same-environment related history conflicts.
  const variants=[works,works.slice().reverse(),[works[0],works[0]],[],[{externalId:'newline',description:' 文案3\r\n',publishedAt:at}]];
  for(const observed of [at-1,at,at+10000,at+300000])for(const batch of variants)for(const account of ['a','old'])for(const related of [[],['related']]){
   assert.equal(JSON.stringify(captureCandidates(db,account,0,batch,observed,related)),JSON.stringify(referenceCaptureCandidates(db,account,0,batch,observed,related)));
  }
  stat('related-new-demo','related','w3','文案3','v1',at-1000,1);
  assert.equal(captureCandidates(db,'a',0,[works[3]],at,['related']).some(({item})=>item.id==='p3'),permissionFlags.isolateDemo);
 }finally{db.close();}
});

test('归因复用词对后与原算法相同，保留同分后者、Unicode、过期清理和回滚失效',()=>{
 const db=openDatabase(':memory:'),at=1800000000000;
 try{
  for(const [i,id]of ['owner','other'].entries())db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES (?,?,?,'g1','member','LOCAL_NONLOGIN',?,?)").run(id,id,'1990000000'+i,at,at);
  db.prepare("INSERT INTO benchmarks(id,platform,title,text,category,first_user_id,created_at,updated_at) VALUES ('b','file','对标','文案','产品','owner',?,?)").run(at,at);
  const texts=['ＡＢＢＣ，喝一杯！','abbc 喝一杯','重复重复重复','😀甲😀乙','一','完全不同的内容'];
  const scripts=[{id:'first',user:'owner',texts,created:at},{id:'last',user:'owner',texts:['abbc喝一杯'],created:at-DAY},{id:'expired',user:'other',texts:['旧文案'],created:at-31*DAY},{id:'blank',user:'other',texts:[],created:at}];
  for(const c of scripts)db.prepare("INSERT INTO conversations(id,user_id,source_key,source_product,source_text,source_img,product,state_json,created_at,updated_at,benchmark_id) VALUES (?,?,?,'','','','产品',?,?,?,'b')").run(c.id,c.user,c.id,JSON.stringify({cards:[{versions:c.texts}]}),c.created,at);
  for(const [i,copy]of [...texts,'abababababab','abbc喝一杯多一个字'].entries())db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES (?,'talk','owner','产品',?,'ready',?,?)").run('v'+i,copy,at,at);
  db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES ('stale','talk','other','产品','旧文案','ready',?,?)").run(at,at);
  db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES ('unlinked','talk','other','产品','没有候选文案','ready',?,?)").run(at,at);
  db.prepare("INSERT INTO benchmark_videos VALUES ('stale','b','expired',1,?)").run(at);
  const expected=()=>{
   const rows:any[]=[];
   for(const v of db.prepare("SELECT id,user_id,copy FROM videos WHERE updated_at>=? AND copy<>'' ORDER BY rowid").all(at-30*DAY) as any[]){
    let match:any,score=.8;for(const c of scripts.filter(c=>c.created>=at-30*DAY))if(c.user===v.user_id)for(const text of c.texts){const n=copyDice(v.copy,text);if(n>=score){score=n;match=c;}}
    if(match)rows.push({video_id:v.id,benchmark_id:'b',conversation_id:match.id,similarity:score,matched_at:at});
   }
   return rows.sort((a,b)=>a.video_id.localeCompare(b.video_id));
  };
  const prepare=db.prepare.bind(db),visited:string[]=[];
  db.prepare=((sql:string)=>{
   const stmt=prepare(sql);
   if(sql.includes('WITH targets(rowid) AS')){
    const all=stmt.all.bind(stmt);
    stmt.all=(...args:unknown[])=>{const rows=all(...args) as {id:string}[];visited.push(...rows.map(row=>row.id));return rows;};
   }
   return stmt;
  }) as typeof db.prepare;
  reconcileBenchmarkVideos(db,at);
  assert.ok(visited.includes('stale'));assert.ok(!visited.includes('unlinked'));
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM benchmark_videos ORDER BY video_id').all()),JSON.stringify(expected()));
  assert.equal((db.prepare("SELECT conversation_id FROM benchmark_videos WHERE video_id='v0'").get() as any).conversation_id,'last');
  assert.throws(db.transaction(()=>{db.prepare("UPDATE conversations SET state_json='{\"cards\":[]}'").run();reconcileBenchmarkVideos(db,at);assert.equal((db.prepare('SELECT COUNT(*) n FROM benchmark_videos').get() as any).n,0);throw new Error('rollback');}),/rollback/);
  reconcileBenchmarkVideos(db,at);assert.equal(JSON.stringify(db.prepare('SELECT * FROM benchmark_videos ORDER BY video_id').all()),JSON.stringify(expected()));
 }finally{db.close();}
});

test('工作台所有时间边界走范围索引，保持原有等号和小数时钟语义',()=>{
 const db=openDatabase(':memory:'),prepare=db.prepare.bind(db),plans:string[]=[];
 try{
  db.prepare=((sql:string)=>{
   const stmt=prepare(sql),get=stmt.get.bind(stmt);
   if(sql.includes('MIN('))stmt.get=((...args:any[])=>{
    plans.push(...(prepare('EXPLAIN QUERY PLAN '+sql).all(...args) as {detail:string}[]).map(p=>p.detail));return get(...args);
   }) as any;
   return stmt;
  }) as any;
  nextWorkspaceBoundary(db,1800000000000.5);
  for(const index of ['events_received_boundary','events_publishing_boundary','videos_updated_boundary','videos_submitted_boundary','publish_items_scheduled_boundary','publish_items_updated_boundary','account_reads_captured_boundary','publications_published_boundary','publish_jobs_created_boundary','conversations_created_boundary','benchmark_assignments_created_boundary'])
   assert.ok(plans.some(p=>p.includes(index)&&p.includes('>?')),index+' '+plans.join('\n'));
 }finally{db.close();}
});

test('爆款候选裁剪与全历史最新行逐字节相同，保留降热、改归属、未来、并列和跨组规则',()=>{
 const db=openDatabase(':memory:'),at=1800000000000;
 try{
  for(const [i,group]of ['g1','g2'].entries()){
   db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES (?,? ,?,?,'member','LOCAL_NONLOGIN',?,?)").run('u'+i,'人'+i,'1990000000'+i,group,at,at);
   db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,?,?,?)').run('a'+i,'号'+i,'u'+i,group);
  }
  for(let i=0;i<6;i++)db.prepare("INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at) VALUES (?,'talk',?,'产品','文案','published',?,?)").run('v'+i,'u'+i%2,at,at);
  const add=(id:string,a:string,v:string|null,key:string,shares:number,captured:number,published=at-DAY,demo=0)=>db.prepare('INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,shares,plays,captured_at,demo,match_method) VALUES (?,?,?,?,\'文案\',?,?,100,?,?,\'publication\')').run(id,a,v,key,published,shares,captured,demo);
  add('old-hot','a0','v0','cool',99,at-1000);add('new-cold','a0','v0','cool',0,at);
  add('old-link','a0','v1','unlinked',99,at-1000);add('new-unlink','a0',null,'unlinked',99,at);
  add('past','a0','v2','future',9,at-1000);add('future','a0','v2','future',0,at+1);
  add('tie1','a0','v3','tie-a',10,at);add('tie2','a1','v3','tie-b',10,at);
  add('foreign','a1','v4','foreign',12,at);add('boundary','a0','v5','edge',11,at,at-7*DAY);
  add('demo-old','a0','v0','demo',99,at-1000);add('demo-new','a0','v0','demo',99,at,at-DAY,1);
  for(const now of [at-.5,at,at+.5,at+DAY])for(const group of [undefined,'g1','g2']){
   const ids=(db.prepare('SELECT s.id '+latestStatsFrom()+' ORDER BY s.account_id,s.external_id').all(now) as {id:string}[]).map(r=>r.id);
   assert.equal(JSON.stringify(hotRanking(db,now,group)),JSON.stringify(hotRanking(db,now,group,ids)));
  }
 }finally{db.close();}
});
