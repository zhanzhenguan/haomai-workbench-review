import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {openDatabase} from '../../src/server/db';
import {getUser,DAY} from '../../src/server/auth/auth';
import {mediaBackfillCandidates,missingMediaMessage} from '../../src/server/modules/video/video-media-backfill';

test('百条作品补预览：保留点播和发布证据的优先级，历史表读取次数不随作品数增长',t=>{
  const db=openDatabase(':memory:'),now=Date.parse('2026-11-13T10:00:00+08:00');
  const user=randomUUID(),otherUser=randomUUID(),account=randomUUID(),other=randomUUID(),video=randomUUID();
  try{
    db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES(?,'合成同事','13999000001','member','g1','',?,?)").run(user,now,now);
    db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES(?,'别组合成同事','13999000002','member','g2','',?,?)").run(otherUser,now,now);
    for(const [id,owner,group] of [[account,user,'g1'],[other,otherUser,'g2']])db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)').run(id,id,owner,group);
    db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at) VALUES(?,'talk',?,'测试产品','published',?,?)").run(video,user,now-DAY,now);
    db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES(?,?,?,?,'ok',120,'manual')").run(randomUUID(),account,user,now);
    const stat=db.prepare("INSERT INTO account_stats(id,account_id,external_id,video_id,description,published_at,captured_at,plays,yesterday_plays,match_method) VALUES(?,?,?,?, '测试作品',?,?,10,0,'unmatched')");
    for(let i=0;i<120;i++)stat.run(randomUUID(),account,'film-'+i,i===2?video:null,now-DAY,now);
    for(const at of [now-1000,now])db.prepare('INSERT INTO video_preview_requests VALUES(?,?,?,?,?)').run(account,'film-0',String(at),user,at);
    const item=db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,external_id,updated_at) VALUES(?,?,?,?,?,'',0,'','','',?,?,?)");
    // Distinct jobs are legitimate retries of a video; the other account's
    // external id must never count as this account's publication evidence.
    for(const [aid,ext,result] of [[account,'film-1','published'],[account,'film-3','scheduled'],[account,'film-5','failed'],[other,'film-4','published']]){
      const jid=randomUUID();db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES(?,?,?,'fixture',0,?)").run(jid,user,jid,now);
      item.run(randomUUID(),jid,video,aid,randomUUID(),result,ext,now);
    }
    // A growing second group must not make every one of the first group's
    // films rescan the entire server's publication history.
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000)
      INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at)
      SELECT 'load-'||i,?,'load-'||i,'fixture',0,? FROM n`).run(otherUser,now);
    db.prepare(`INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at)
      SELECT id,id,?,?,'publication-'||id,'',0,'','','','failed',? FROM publish_jobs WHERE user_id=?`).run(video,other,now,otherUser);
    const prepare=db.prepare.bind(db);let historyReads=0;
    db.prepare=((sql:string)=>{
      const statement=prepare(sql);
      if(/\bFROM\s+(?:video_preview_requests|publish_items)\b/i.test(sql)){
        for(const method of ['get','all','iterate'] as const){
          const execute=statement[method].bind(statement);
          (statement as any)[method]=(...args:any[])=>{historyReads++;return execute(...args);};
        }
      }
      return statement;
    }) as typeof db.prepare;
    const start=performance.now(),films=mediaBackfillCandidates(db,getUser(db,user)!,account,now),elapsed=performance.now()-start;
    const byId=new Map(films.map(f=>[f.externalId,f]));
    assert.equal(films.length,120);
    assert.equal(byId.get('film-0')?.rank,0);assert.equal(byId.get('film-0')?.requested,now-1000);
    for(const id of ['film-1','film-2','film-3'])assert.equal(byId.get(id)?.rank,3,id);
    for(const id of ['film-4','film-5'])assert.equal(byId.get(id)?.rank,4,id);
    t.diagnostic(`120 films: ${historyReads} history reads, ${elapsed.toFixed(1)} ms`);
    assert.ok(historyReads<=4,`120 条片子读了 ${historyReads} 次历史表；一次账号请求应批量取证据`);
  }finally{db.close();}
});

test('分享链接排队时说在取链接，不说预览在上传',()=>{
  const db=openDatabase(':memory:'),now=Date.parse('2026-11-13T10:00:00+08:00'),user=randomUUID(),account=randomUUID();
  try{
    db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,created_at,updated_at) VALUES(?,'合成同事','13999000003','member','g1','',?,?)").run(user,now,now);
    db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)').run(account,account,user,'g1');
    const attempt=db.prepare("INSERT INTO video_media_attempts(account_id,external_id,kind,state,updated_at) VALUES(?,'film-1',?,'queued',?)");
    attempt.run(account,'share',now);attempt.run(account,'preview',now);
    assert.equal(missingMediaMessage(db,account,'film-1','share'),'分享链接正在好麦上取，完成后重新点开即可');
    assert.equal(missingMediaMessage(db,account,'film-1','preview'),'预览正在好麦上压缩上传，完成后重新点开即可');
  }finally{db.close();}
});
