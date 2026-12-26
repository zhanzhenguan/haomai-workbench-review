import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {LedgerDatabase} from '../../src/server/db.js';
import {DAY} from '../../src/server/auth/auth.js';

export const rankingNow=Date.parse('2026-10-28T12:00:00+08:00');
export const rankingPeople=['admin','leader','member','maker1','maker2','maker3','maker4'] as const;
export function rankingFixture(db:LedgerDatabase,now=rankingNow){
  const users:Record<string,string>={},accounts:Record<string,string>={};
  rankingPeople.forEach((name,k)=>{
    const role=name==='admin'?'admin':name==='leader'?'leader':'member';
    const group=name==='admin'?null:name.startsWith('maker')?'g'+name.slice(-1):'g1';
    users[name]=randomUUID();
    db.prepare('INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)')
      .run(users[name],name==='member'?'离线测试员':name,'1390000000'+k,role,group,'synthetic-never-used-password-hash',now-DAY,now);
    if(name.startsWith('maker')){
      accounts[name]=randomUUID();
      db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)').run(accounts[name],name+'测试号',users[name],group);
    }
  });
  function video(shares:number,options:{maker?:string;published?:number;captured?:number;plays?:number;demo?:number;id?:string;external?:string}={}){
    const id=options.id||randomUUID(),maker=options.maker||'maker1',published=options.published??now-3600000;
    db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,status,submitted_at,published_at,updated_at,demo) VALUES(?,'talk',?,?,?, ?,58,'published',?,?,?,?)")
      .run(id,users[maker],accounts[maker],'合成产品'+maker.slice(-1),'这是离线合成的产品文案。只作本机测试。',published-60000,published,now,options.demo??0);
    stat(id,shares,{...options,maker,published});return id;
  }
  function stat(id:string,shares:number,options:{maker?:string;published?:number;captured?:number;plays?:number;demo?:number;external?:string}={}){
    db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo) VALUES(?,?,?,?,'合成产品文案',58,?,?,10,?,1,?,'publication',?)")
      .run(randomUUID(),accounts[options.maker||'maker1'],id,options.external||id,options.published??now-3600000,options.plays??1000,shares,options.captured??now,options.demo??0);
  }
  function media(id:string,kind:'cover'|'preview',dataDir:string,bytes:Buffer){
    const mediaId=randomUUID(),name=mediaId+(kind==='cover'?'.jpg':'.mp4');
    mkdirSync(resolve(dataDir,'media'),{recursive:true});writeFileSync(resolve(dataDir,'media',name),bytes,{flag:'wx'});
    db.prepare('INSERT INTO media_uploads(id,video_id,kind,path,bytes,created_at) VALUES(?,?,?,?,?,?)').run(mediaId,id,kind,name,bytes.length,now);
    const url='/api/media/'+mediaId;
    db.prepare('UPDATE videos SET '+(kind==='cover'?'cover_path':'preview_path')+'=? WHERE id=?').run(url,id);return url;
  }
  return {users,accounts,video,stat,media};
}
