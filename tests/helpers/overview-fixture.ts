
import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../src/server/db';
import {adDate} from '../../src/server/modules/ads/ads-ad-data';
import {beijingDay} from '../../src/server/utils/video-data-time';
import {DAY} from '../../src/server/auth/auth';
import type {manageFixture} from './manage-fixture.js';

export const overviewFixtureNow=Date.parse('2026-11-21T16:50:00+08:00');
export type OverviewCase='paused'|'live'|'need_login'|'midnight'|'midnight_sale'|'unread'|'past_sale'|'paused_old';
type Fixture=ReturnType<typeof manageFixture>;

export function seedOverview(db:LedgerDatabase,f:Fixture,mode:OverviewCase,at?:number){
 const midnight=mode==='midnight'||mode==='midnight_sale';
 const fixtureDay=beijingDay(at??f.now),now=at??(midnight?fixtureDay+12*60_000:f.now);
 const lookback=mode==='paused_old'?15:3;
 const day=adDate(now),previous=adDate(now-lookback*DAY);
 const subjects=f.groupIds.map((_,i)=>({account:f.accounts[42*i],externalId:f.externalIds[126*i]}));
 db.transaction(()=>{
  db.prepare('DELETE FROM account_sales').run();
  db.prepare("DELETE FROM account_stats WHERE id LIKE 'overview-midnight-%'").run();
  db.prepare("DELETE FROM account_stats WHERE id='overview-dense-title'").run();
  db.prepare("DELETE FROM account_reads WHERE id LIKE 'overview-dense-lost-%'").run();
  db.prepare("DELETE FROM ad_video_days WHERE source='haitun:overview'").run();
  db.prepare("DELETE FROM ad_video_snaps WHERE source='haitun:overview'").run();
  db.prepare("DELETE FROM ad_read_log WHERE reader_id='overview-reader'").run();
  db.prepare("DELETE FROM ad_readers WHERE id='overview-reader'").run();
  const readerState=mode==='paused'||mode==='paused_old'?'paused':mode==='need_login'?'need_login':'ok';
  if(mode!=='unread'){
   db.prepare("INSERT INTO ad_readers(id,name,key_hash,created_at,state,state_at,demo) VALUES('overview-reader','大屏测试读数员',?,?,?,?,1)")
    .run(randomUUID(),fixtureDay-10*DAY,readerState,now);
   const last=fixtureDay-lookback*DAY+(16*60+31)*60_000;
   const log=db.prepare("INSERT INTO ad_read_log(reader_id,source,kind,day,started_at,finished_at,state,code,message,rows) VALUES('overview-reader',?,'today',?,?,?,'ok','INGEST_COMPLETE','fixture',?)")
   log.run('haitun:overview',previous,last-1000,last,subjects.length);
   log.run('haitun:fixture',previous,last-1000,last,subjects.length);
  }
  db.prepare("UPDATE accounts SET name='二组测试号' WHERE id=?").run(subjects[1]?.account??'');
  db.prepare("UPDATE account_reads SET captured_at=? WHERE id LIKE 'overview-lost-%'").run(now);
  db.prepare("INSERT OR IGNORE INTO account_reads(id,account_id,user_id,captured_at,result,works,source,demo) SELECT 'overview-lost-'||id,id,user_id,?,'scan_required',0,'manual',1 FROM accounts WHERE id IN (SELECT value FROM json_each(?))")
   .run(now,JSON.stringify(f.accounts.slice(10,13)));
  if(mode==='paused_old'){
   db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source,demo) SELECT 'overview-dense-lost-'||id,id,user_id,?,'scan_required',0,'manual',1 FROM accounts WHERE id IN (SELECT value FROM json_each(?))")
    .run(now,JSON.stringify(f.accounts.slice(13,15)));
   db.prepare(`INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,yesterday_plays,extra_json,demo)
    SELECT 'overview-dense-title',account_id,NULL,external_id,?,duration,published_at,99000000,likes,shares,comments,?,match_method,yesterday_plays,extra_json,demo
    FROM account_stats WHERE account_id=? AND external_id=? ORDER BY captured_at DESC LIMIT 1`)
    .run('超长作品标题：'+('家里有老人和小朋友都想一起看的日常分享').repeat(8),now,f.accounts[0],f.externalIds[0]);
  }
  const snapshot=db.prepare("INSERT INTO ad_video_snaps VALUES('haitun:overview',?,?,?,?,?,?)");
  const ad=db.prepare("INSERT INTO ad_video_days SELECT 'haitun:overview',export_key,?,export_id,nickname,finder_username,product_id,?,published_at,plan_num,quota_fen,?,?,?,net_amount_fen,net_orders,? FROM ad_video_days WHERE source='haitun:fixture' AND export_id=?");
  const sale=db.prepare('INSERT INTO account_sales VALUES(?,?,0,?,?,0,0,0,1)');
  const rate=db.prepare("INSERT OR IGNORE INTO ad_product_params(id,demo,product,commission,refund,refund_source,updated_by,updated_at) VALUES(?,1,?,0.5,0.2,'manual',?,?)");
  for(const [i,subject] of subjects.entries()){
   const {account,externalId}=subject,key=externalId.slice(7,33),product=i===0?'益生菌':'二组测试商品';
   const scale=i===0?1:7;
   rate.run('overview-rate-'+i,product,f.admin,now);
   if(mode!=='unread')for(let hour=0,cost=0,gmv=0,orders=0;hour<=16;hour++){
    cost+=[200,100,40,80,120,160,180,270,325,350,500,760,810,515,650,890,460][hour]*scale;
    gmv+=cost>0?(500+120*hour)*scale:0;
    orders+=hour*scale;
    const read=fixtureDay-lookback*DAY+(hour*60+31)*60_000;
    snapshot.run(key,previous,read,cost,gmv,orders);
    if(mode==='live')snapshot.run(key,day,read+3*DAY,cost*15,gmv*20,orders*2);
   }
   if(mode!=='unread'){
    ad.run(previous,product,20000*scale,43000*scale,15*scale,fixtureDay-lookback*DAY+(16*60+31)*60_000,externalId);
   }
   if(midnight){
    db.prepare(`INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,yesterday_plays,extra_json,demo)
      SELECT 'overview-midnight-'||id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,?,match_method,yesterday_plays,extra_json,demo
      FROM account_stats WHERE account_id=? AND external_id=? AND published_at<=? ORDER BY captured_at DESC LIMIT 1`)
     .run(now-4*60_000,account,externalId,now);
    sale.run(account,day,now-7*60_000,32000*scale);
    const amount=mode==='midnight_sale'?2000*scale:0,orders=amount?1:0;
    ad.run(day,product,3620*scale,amount,orders,now,externalId);
    snapshot.run(key,day,now-2*60_000,3620*scale,amount,orders);
   }
   if(mode==='live'){
    for(let n=0;n<3;n++){
     const id=f.accounts[42*i+n],film=f.externalIds[126*i+3*n];
     sale.run(id,day,now,(5206200-n*1200200)*scale);
     ad.run(day,product,(5300000-n*1600000)*scale,(12400000-n*2800000)*scale,(1916-n*450)*scale,now,film);
    }
   }
   if(mode==='past_sale'||midnight)sale.run(account,adDate(now-DAY),now-1000,2200000*scale);
  }
 })();
 return now;
}
