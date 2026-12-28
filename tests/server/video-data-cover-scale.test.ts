import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../../src/server/db';
import {getUser} from '../../src/server/auth/auth';
import {canReadPersonalVideoCover,getVideoData} from '../../src/server/modules/video/video-service';
import {addDelegatedMember,videoFixture,videoFixtureNow} from '../helpers/video-data-fixture.js';

test('多作品共用账号的封面只查一次授权，下一次请求立即跟随小组权限变化',()=>{
 const db=openDatabase(':memory:');
 try{
  const f=videoFixture(db,'LOCAL_NONLOGIN'),at=videoFixtureNow,account=f.accounts.member[0];
  db.prepare('UPDATE videos SET cover_path=NULL WHERE account_id=?').run(account);
  const works=db.prepare('SELECT DISTINCT external_id FROM account_stats WHERE account_id=?').all(account) as {external_id:string}[];
  for(const w of works)db.prepare('INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES (?,?,?,100,?)').run(account,w.external_id,randomUUID()+'.jpg',at);
  let ownerLookups=0;const prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>{if(sql==='SELECT u.* FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=?')ownerLookups++;return prepare(sql);}) as typeof db.prepare;
  const actor=getUser(db,f.ids.lead)!,read=()=>getVideoData(db,actor,at,{scope:'team'});
  const before=read(),films=before.films.filter(v=>v.accountId===account);
  assert.ok(films.length>=6);assert.ok(films.every(v=>v.coverUrl?.startsWith('/api/stats-covers/'+account)));
  assert.equal(ownerLookups,1,'same-account film count must not multiply account permission SQL');
  db.prepare('UPDATE users SET team_lead_id=NULL WHERE id=?').run(f.ids.member);
  assert.ok(read().films.every(v=>v.accountId!==account));
  db.prepare('UPDATE users SET team_lead_id=? WHERE id=?').run(f.ids.lead,f.ids.member);
  assert.equal(JSON.stringify(read()),JSON.stringify(before),'restored permission must restore identical bytes');
 }finally{db.close();}
});

test('共用号的多个媒体封面共用一次本人账号范围，取消共用立即撤销个人权限',()=>{
 const db=openDatabase(':memory:');
 try{
  const f=videoFixture(db,'LOCAL_NONLOGIN'),{id,accountId}=addDelegatedMember(db,f,'LOCAL_NONLOGIN'),at=videoFixtureNow;
  db.prepare('INSERT INTO account_users(account_id,user_id,added_at) VALUES(?,?,?)').run(accountId,id,at);
  db.prepare("UPDATE videos SET cover_path='/api/media/'||id WHERE account_id=?").run(accountId);
  const actor=getUser(db,id)!,prepare=db.prepare.bind(db);
  let rosterQueries=0,linkStatements=0;
  db.prepare=((sql:string)=>{
    if(sql.includes('SELECT a.* FROM accounts a JOIN users u')&&sql.includes('FROM account_users au'))rosterQueries++;
    if(sql.includes('SELECT DISTINCT s.account_id FROM account_stats s JOIN videos v'))linkStatements++;
    return prepare(sql);
  }) as typeof db.prepare;
  const read=()=>getVideoData(db,actor,at,{scope:'me'}).films.filter(film=>film.accountId===accountId);
  const films=read().filter(film=>film.videoId);
  assert.ok(films.length>=6);
  assert.ok(films.every(film=>film.coverUrl==='/api/media/'+film.videoId));
  assert.equal(rosterQueries,1);
  assert.equal(linkStatements,1);
  const film=films[0];
  assert.equal(canReadPersonalVideoCover(db,actor,film.videoId!,film.coverUrl!,at),true);
  assert.equal(canReadPersonalVideoCover(db,actor,film.videoId!,'/api/media/wrong',at),false);
  db.prepare('DELETE FROM account_users WHERE account_id=? AND user_id=?').run(accountId,id);
  assert.equal(read().length,0);
  assert.equal(canReadPersonalVideoCover(db,actor,film.videoId!,film.coverUrl!,at),false);
 }finally{db.close();}
});
