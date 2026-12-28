import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../src/server/db';
import {DAY} from '../../src/server/auth/auth';
import {beijingDay} from '../../src/server/utils/video-data-time';
import {adDate} from '../../src/server/modules/ads/ads-ad-data';
export const manageNow=Date.parse('2026-11-15T10:00:00+08:00');
// Synthetic amounts, actual supplied organization/names. Never a production seed.
const definitions=[
 ['安然',['安然生活号','安然频道','安然解读','安然日常生活','安然趣闻','安然日常号','安然好物分享','安然说事','安然好物号','安然选集','安然爱生活','安然好好说','安然聊点啥','安然闲谈','安然新视界','安然分享号','安然有话说'],'苏禾','林知夏','顾川','av_anran'],
 ['周周见',['周周见Zhou分享','周周见Zhou日常号','周周见Zhou生活号','周周见Zhou博闻','周周见Zhou讲故事'],'沈一鸣','沈一鸣','何以宁','av_wang'],
 ['青禾',['青禾选集','青禾生活号','青禾日常号','青禾解读','青禾分享号'],'许诺','许诺','何以宁','av_qinghe'],
 ['小山雀',['小山雀日常号'],'许诺','许诺','何以宁','av_yan'],
 ['小禾',['姐妹们的日常生活','样例1602','海边小林旅行号','许多多解读','多多来了166','伙伴们的农村生活日常','姐妹们的生活日常'],'方舟','方舟','子墨','av_xia'],
 ['山野日记',['山野日记日常号','山野日记生活号'],'方舟','方舟','子墨','av_mi'],
 ['陆远舟',['陆远舟谈家庭成长','陆远舟聊家庭'],'程野','程野','子墨','av_hu'],
 ['懂车小陆',['懂车小陆分享','懂车小陆生活号','懂车小陆日常号'],'程野','程野','子墨','av_xiaolu'],
] as const;
export function manageFixture(db:LedgerDatabase,groups=1,perGroup=42,now=manageNow){
 const today=beijingDay(now),users=new Map<string,string>(),accounts:string[]=[],videos:string[]=[],talents:string[]=[],groupIds:string[]=[],externalIds:string[]=[],images=new Map<string,string>();let phone=15100000000;
 const addUser=(name:string,role:string,group:string|null,lead?:string)=>{const id=randomUUID();db.prepare('INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,team_lead,team_lead_id,created_at,updated_at,demo) VALUES(?,?,?,?,?,?,0,?,?,?,?,1)').run(id,name,String(phone++),role,group,'',lead===name?1:0,lead&&lead!==name?users.get(group+':'+lead)||null:null,now,now);users.set((group||'')+':'+name,id);return id;};
 const admin=addUser('管理员','admin',null);
 for(let gi=0;gi<groups;gi++){
  const group='g'+(gi+1);groupIds.push(group);db.prepare('UPDATE groups SET name=?,demo=1 WHERE id=?').run(gi===0?'爆发组':['二组','三组','四组'][gi-1]||'测试组',group);
  addUser('周予安','leader',group);
  for(const lead of ['何以宁','顾川','子墨'])addUser(lead,'member',group,lead);
  for(const [name,lead]of [['沈一鸣','何以宁'],['许诺','何以宁'],['林知夏','顾川'],['苏禾','顾川'],['方舟','子墨'],['程野','子墨']])addUser(name,'member',group,lead);
  let index=0;
  for(const [ti,[name,names,first,second,,image]]of definitions.entries()){
   let talent=talents[ti];if(!talent){talent=randomUUID();talents.push(talent);const outfit=randomUUID();db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at,demo) VALUES(?,?,?,?,1)').run(talent,name,now,now);db.prepare("INSERT INTO library_outfits(id,talent_id,name,created_at) VALUES(?,?,'常服',?)").run(outfit,talent,now);db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(outfit,talent);images.set(talent,image);}
   for(const [ai,accountName]of names.entries()){
    const id=randomUUID(),owner=users.get(group+':'+(ai<8?first:second))!;accounts.push(id);
    db.prepare('INSERT INTO accounts(id,name,user_id,group_id,talent_id,demo) VALUES(?,?,?,?,?,1)').run(id,accountName,owner,group,talent);
    for(let wi=0;wi<3;wi++){
     const vid=randomUUID(),key=('manage-'+gi+'-'+index+'-'+wi).padEnd(26,'x'),external='export/'+key+'a'.repeat(24),published=now-(wi+1)*DAY;
     videos.push(vid);externalIds.push(external);
     db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,cover_path,status,submitted_at,published_at,updated_at,demo) VALUES(?,'talk',?,?,'益生菌','每天照顾自己',58,?,'published',?,?,?,1)").run(vid,owner,id,'/__manage-cover/'+(3+wi)+'.jpg',published,published,now);
     const job=randomUUID();db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at,demo) VALUES(?,?,?,'fixture',0,?,1)").run(job,owner,job,published);
     db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at,published_at,product_link,external_id,demo) VALUES(?,?,?,?,?,'益生菌',1,'口播','','','published',?,?, 'weixinstorehs/123',?,1)").run(randomUUID(),job,vid,id,randomUUID(),published,published,external);
     const file=name+'-益生菌-每天照顾自.mp4';db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo) VALUES(?,?,?,?,?,'','submit',1,'{}',?,1)").run(randomUUID(),vid,owner,vid,file,published);
     for(let d=-15;d<=0;d++){
      const captured=today+d*DAY+9*3600000;if(captured<published)continue;
      db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,yesterday_plays,extra_json,demo) VALUES(?,?,?,?,?,58,?,?,18,12,3,?,'publication',?, ?,1)").run(randomUUID(),id,vid,external,file,published,40000+(d+15)*800,captured,500+index*3,JSON.stringify({product:{id:'p1',title:'益生菌'},favorites:5}));
     }
     db.prepare("INSERT INTO ad_video_days VALUES('haitun:fixture',?,?,?,?,?,'p1','益生菌',?,1,50000,?,?,3,?,3,?)").run(key,adDate(today-DAY),external,accountName,'sphFixture',published,wi===0?10000:5000,ti===3?(wi===0?6500:3250):wi===0?Math.round((ti===0?400000:80000)/(ai+1)):10000,wi===0?400000:10000,now);
    }
    for(let d=-15;d<=0;d++)db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source,demo) VALUES(?,?,?,?,'ok',3,'morning',1)").run(randomUUID(),id,owner,today+d*DAY+9*3600000);
    const amount=ai===names.length-1?0:Math.round((ti===0?1100000:ti===1?280000:190000)/(ai+1));
    db.prepare('INSERT INTO account_sales VALUES(?,?,1,?,?,3,3,0,1)').run(id,adDate(today-DAY),now,amount);
    // Today: some have >5 posts, one schedule is still waiting.
    for(let n=0;n<(index===0?7:4);n++){
     const job=randomUUID(),vid=videos[videos.length-1],pub=n<3||index===0;db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at,demo) VALUES(?,?,?,'today',0,?,1)").run(job,owner,job,today+3600000);
     db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at,published_at,scheduled_at,demo) VALUES(?,?,?,?,?,'益生菌',1,'今天','','',?,?,?,?,1)").run(randomUUID(),job,vid,id,randomUUID(),pub?'published':'scheduled',now,pub?today+2*3600000:null,pub?null:today+21*3600000);
    }
    if(accountName==='周周见Zhou讲故事')db.prepare('INSERT INTO channel_notifications VALUES(?,?,?,?,?,?,1)').run(randomUUID(),id,owner,now-DAY,JSON.stringify({messages:[{text:'作品优化',time:'11-14'}]}),'fixture-'+gi);
    index++;
   }
  }
  while(index<perGroup){const old=accounts[accounts.length-1],id=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id,talent_id,demo) SELECT ?,name||?,user_id,group_id,talent_id,demo FROM accounts WHERE id=?").run(id,'压测'+index,old);accounts.push(id);db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,captured_at,match_method,extra_json,demo) VALUES(?,?,'stress','压测',?,100,?,'unmatched','{\"product\":{\"id\":\"p\"}}',1)").run(randomUUID(),id,now-DAY,now);index++;}
 }
 return {now,admin,users,accounts,videos,talents,groupIds,externalIds,images};
}
