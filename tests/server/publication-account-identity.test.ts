import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase,type LedgerDatabase} from '../../src/server/db';
import {matchPublication} from '../../src/server/modules/publish/publication-match';
import {planAccountMerge,applyAccountMerge,planJson,sha256,decisionSha256,databaseFingerprint} from '../../src/server/modules/account/account-merge';
import {resolveAccountId} from '../../src/server/auth/account-identity';

const now=Date.parse('2026-11-05T09:30:00+08:00'),sent=now-86400000;
function fixture(){
  const db=openDatabase(':memory:'),users=[randomUUID(),randomUUID()],accounts=[randomUUID(),randomUUID()];
  for(let i=0;i<2;i++){
    db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,'member','g1','fixture',0,?,?)")
      .run(users[i],'离线同事'+i,'1398200000'+i,now,now);
    db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,'同一个合成号',?,'g1')").run(accounts[i],users[i]);
  }
  return {db,users,accounts};
}
function publication(db:LedgerDatabase,userId:string,accountId:string,description:string,result='uncertain'){
  const video=randomUUID(),job=randomUUID(),pub=randomUUID(),item=randomUUID();
  db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,status,submitted_at,updated_at) VALUES (?,'talk',?,?,'夹具','ready',?,?)").run(video,userId,accountId,sent-60000,now);
  db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,'fixture',0,?)").run(job,userId,job,sent-60000);
  db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,description,result,updated_at,product_name,is_original,short_title,ai_label) VALUES (?,?,?,?,?,?,?,?,?,'',0,'','')")
    .run(item,job,video,accountId,pub,result==='scheduled'?sent:null,description,result,now);
  db.prepare("INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json) VALUES (?,?,?,?,'publication_result',?,?,?)")
    .run(randomUUID(),randomUUID(),video,userId,sent,sent,JSON.stringify({data:{publicationId:pub,result}}));
  return {video,job,pub,item};
}
function stat(db:LedgerDatabase,accountId:string,externalId:string,description:string,videoId:string|null=null,capturedAt=now){
  db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,captured_at,match_method) VALUES (?,?,?,?,?,?,?,?)")
    .run(randomUUID(),accountId,videoId,externalId,description,sent,capturedAt,videoId?'publication':'unmatched');
}

test('account capture: a pending merge matches the whole caption across registrations and backfills every snapshot without changing publications',()=>{
  const {db,users,accounts}=fixture();try{
    const caption='合并计划完整文案一二三四五六 #话题',p=publication(db,users[0],accounts[0],caption,'scheduled');
    stat(db,accounts[1],'same-work',caption,null,now-100);stat(db,accounts[1],'same-work',caption);
    const before=databaseFingerprint(db),plan=planAccountMerge(db);
    assert.equal(databaseFingerprint(db),before,'planning is read only');
    assert.equal(plan.groups.length,1);assert.deepEqual(plan.backfills,[{accountId:accounts[1],externalId:'same-work',videoId:p.video}]);
    const result=applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now);
    assert.equal(result.backfilledRows,2);
    const history=db.prepare('SELECT account_id,video_id,match_method FROM account_stats ORDER BY captured_at').all() as any[];
    assert.equal(history.length,2);for(const s of history){assert.equal(s.account_id,plan.groups[0].keep.id);assert.equal(s.video_id,p.video);assert.equal(s.match_method,'publication');}
    assert.equal((db.prepare('SELECT result FROM publish_items WHERE id=?').get(p.item) as any).result,'scheduled');
    assert.equal((db.prepare('SELECT COUNT(*) n FROM publications').get() as any).n,0);
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
  }finally{db.close();}
});

test('account capture: a pending merge counts candidates in every registration instead of guessing one local hit',()=>{
  const {db,users,accounts}=fixture();try{
    const caption='两条合并登记同文同窗不得猜一二三四五六';
    publication(db,users[0],accounts[0],caption);publication(db,users[1],accounts[1],caption);
    assert.equal(matchPublication(db,accounts[0],0,{externalId:'ambiguous',description:caption,publishedAt:sent},accounts),undefined);
    stat(db,accounts[0],'ambiguous',caption);
    assert.equal(planAccountMerge(db).backfills.length,0);
  }finally{db.close();}
});

test('account capture: prior claim still blocks a second platform work for the same video',()=>{
  const {db,users,accounts}=fixture();try{
    const caption='已经被另一作品认走不得重复一二三四五六',p=publication(db,users[0],accounts[0],caption);
    stat(db,accounts[0],'claimed','其他完整文案',p.video);
    assert.equal(matchPublication(db,accounts[0],0,{externalId:'another',description:caption,publishedAt:sent}),undefined);
    assert.equal(matchPublication(db,accounts[0],0,{externalId:'another',description:caption,publishedAt:sent,publicationId:p.pub}),undefined);
  }finally{db.close();}
});

test('account capture: merged aliases retain scheduled, immediate and uncertain matches and every historical snapshot',()=>{
  const {db,users,accounts}=fixture();try{
    const aliases=[randomUUID(),randomUUID()];for(const id of aliases)db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(id,accounts[0],now,'fixture');
    const items=['scheduled','published','uncertain'].map((result,i)=>{
      const description='多个旧编号仍认同一完整作品'+i,p=publication(db,users[0],accounts[0],description,result);
      for(const id of [accounts[0],...aliases]){
        assert.equal(resolveAccountId(db,id),accounts[0]);
        assert.equal(matchPublication(db,id,0,{externalId:'work'+i,description,publishedAt:sent})?.video_id,p.video);
      }
      stat(db,accounts[0],'work'+i,description,null,now-100);stat(db,accounts[0],'work'+i,description);
      return p;
    });
    const before=items.map(p=>(db.prepare('SELECT result FROM publish_items WHERE id=?').get(p.item) as any).result);
    const plan=planAccountMerge(db),result=applyAccountMerge(db,plan,sha256(planJson(plan)),decisionSha256(plan),now);
    assert.equal(result.backfilledRows,6);
    for(const p of items)assert.equal((db.prepare('SELECT COUNT(*) n FROM account_stats WHERE video_id=?').get(p.video) as any).n,2);
    assert.deepEqual(items.map(p=>(db.prepare('SELECT result FROM publish_items WHERE id=?').get(p.item) as any).result),before);
    assert.equal((db.prepare('SELECT COUNT(*) n FROM publications').get() as any).n,0);
  }finally{db.close();}
});

test('account capture: legacy publication ID and recorded platform ID work through merged aliases without text or minute guesses',()=>{
  const {db,users,accounts}=fixture();try{
    const p=publication(db,users[0],accounts[0],'原完整文案'),legacy=randomUUID(),alias=randomUUID();
    db.prepare('INSERT INTO account_merges VALUES(?,?,?,?)').run(alias,accounts[0],now,'fixture');
    db.prepare("INSERT INTO publications(id,video_id,account_id,result,published_at,created_at,description,is_original,client_publication_id,external_id) VALUES (?,?,?,'published',?,?,'原完整文案',0,?,?)")
      .run(legacy,p.video,accounts[0],sent,sent,p.pub,'known-platform');
    const before=databaseFingerprint(db);
    for(const publicationId of [legacy,p.pub])assert.equal(matchPublication(db,alias,0,{externalId:'unbound-'+publicationId,description:'无关',publishedAt:now,publicationId})?.video_id,p.video);
    assert.equal(matchPublication(db,alias,0,{externalId:'known-platform',description:'无关',publishedAt:now})?.video_id,p.video);
    assert.equal(matchPublication(db,alias,0,{externalId:'new-id',description:'无关',publishedAt:sent+1000}),undefined);
    assert.equal(databaseFingerprint(db),before,'matching never creates or updates a publication');
  }finally{db.close();}
});

test('account capture: strict caption, time, unrelated account and demo boundaries remain intact',()=>{
  const {db,users,accounts}=fixture();try{
    const description='前十二字相同不能乱认的完整文案甲 #话题',p=publication(db,users[0],accounts[0],description);
    const work={externalId:'strict',description,publishedAt:sent};
    assert.equal(matchPublication(db,accounts[0],0,work)?.video_id,p.video);
    for(const wrong of [description+'额外文字',description.replace('甲','乙'),description.replace(' #话题','')])
      assert.equal(matchPublication(db,accounts[0],0,{...work,description:wrong}),undefined);
    assert.equal(matchPublication(db,accounts[0],0,{...work,publishedAt:sent+300001}),undefined);
    assert.equal(matchPublication(db,accounts[1],0,work),undefined);
    assert.equal(matchPublication(db,accounts[0],1,work),undefined);
  }finally{db.close();}
});
