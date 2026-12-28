// Synthetic data only. Shared by API and loopback browser acceptance tests.
import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../src/server/db';
import {DAY} from '../../src/server/auth/auth';
import {beijingDay} from '../../src/server/modules/video/video-service';
export const videoFixtureNow=Date.parse('2026-11-02T09:30:00+08:00');
export function videoFixture(db:LedgerDatabase,hash:string,now=videoFixtureNow){
  const people=[['admin','管理员','13800000000','admin',null],['leader','组长','13800000001','leader','g1'],['otherLeader','二组长','13800000002','leader','g2'],['lead','同事3','13800138003','member','g1'],['member','同事4','13800138004','member','g1'],['missing','同事5','13800138005','member','g1'],['peer','同事8','13800138008','member','g1'],['outside','没分小组','13800138010','member','g1'],['other','二组员','13800138012','member','g2'],['third','三组员','13800138013','member','g3'],['fourth','四组员','13800138014','member','g4']].map((a,i)=>({key:a[0]!,id:randomUUID(),name:a[1]!,phone:a[2]!,role:a[3]!,groupId:a[4],created:now-50*DAY+i}));
  const ids=Object.fromEntries(people.map(p=>[p.key,p.id]));
  for(const p of people)db.prepare('INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?)').run(p.id,p.name,p.phone,p.role,p.groupId,hash,p.created,now);
  db.prepare('UPDATE users SET team_lead=1 WHERE id=?').run(ids.lead);
  for(const key of ['member','missing','peer'])db.prepare('UPDATE users SET team_lead_id=? WHERE id=?').run(ids.lead,ids[key]);
  const accounts:Record<string,string[]>={},videos:Record<string,string[]>={};
  const today=beijingDay(now);
  for(const p of people.filter(p=>p.role==='member')){
    accounts[p.key]=[];videos[p.key]=[];
    for(let ai=0;ai<(p.key==='lead'||p.key==='member'?5:2);ai++){
      const aid=randomUUID();accounts[p.key].push(aid);
      db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,?,?,?)').run(aid,ai===0&&p.key==='lead'?'样例1602':p.name+'分享'+(ai+1),p.id,p.groupId);
      const ys=ai===0?[1230,640,96,20,34,12,8,6]:[100+ai*10];
      for(let wi=0;wi<ys.length;wi++){
        const y=ys[wi],age=ai===0?[2,12,3,2,2,3,11/24,14][wi]:4,published=now-age*DAY,external=(p.key==='lead'&&ai===0?'':p.key+'-'+ai+'-')+'work-'+wi,linked=wi!==2,vid=linked?randomUUID():null;
        const product=['益生菌','洗衣液','叶黄素','骨胶原','叶黄素','维生素B','酸枣仁','益生菌'][wi]||'叶黄素',copy='诺特兰德'+product+'，每天记得照顾自己。产品口播文案。';
        if(vid){videos[p.key].push(vid);db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,cover_path,status,submitted_at,published_at,updated_at) VALUES (?,'talk',?,?,?,?,58,?,'published',?,?,?)").run(vid,p.id,aid,product,copy,'/demo/缩略图/t'+[3,5,7,9,11,12,14,1][wi]+'.jpg',published,published,now);}
        for(let d=-7;d<=0;d++)for(const hour of [8,9]){
          const at=today+d*DAY+hour*3600000;if(at<published||at>now||p.key==='missing'&&d===0||p.key==='third'&&d===0||p.key==='fourth'&&ai===1&&d===0)continue;
          const daily=d===0?y:Math.max(1,Math.round(y/(Math.abs(d)+2))),plays=Math.max(daily,Math.round(y*(9+d)/3));
          const flip=wi===3?.89:wi===4?.72:.37,avg=wi===3?4:wi===5?8:21;
          db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,extra_json,yesterday_plays) VALUES (?,?,?,?,?,58,?,?,?,?,?,?,?, ?,?)").run(randomUUID(),aid,vid,external,copy,published,plays,18,Math.round((9+d)*2.1),4,at,vid?'publication':'unmatched',JSON.stringify({favorites:9,fullPlayRate:.31,avgPlayTimeSec:avg,fastFlipRate:flip,follows:5,sharesChat:15,sharesSns:6,product:{id:'p-'+wi,title:product}}),daily);
        }
      }
      const batchSize=db.prepare('SELECT COUNT(*) FROM account_stats WHERE account_id=? AND captured_at=?').pluck();
      for(let d=-7;d<=0;d++)for(const hour of [8,9]){const at=today+d*DAY+hour*3600000;if(at>now||p.key==='missing'&&d===0||p.key==='third'&&d===0||p.key==='fourth'&&ai===1&&d===0)continue;db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source) VALUES (?,?,?,?,'ok',?,312,'morning')").run(randomUUID(),aid,p.id,at,batchSize.get(aid,at));}
      if(p.key==='missing')db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES (?,?,?,?,'scan_required',0,'morning')").run(randomUUID(),aid,p.id,today+9*3600000);
    }
  }
  return {people,ids,accounts,videos,now};
}
// A member who operates a colleague's account without owning a registered account.
export function addDelegatedMember(db:LedgerDatabase,fixture:ReturnType<typeof videoFixture>,hash:string,demo=0){
  const id=randomUUID(),phone='13800138019',accountId=fixture.accounts.outside[0],job=randomUUID(),now=fixture.now;
  db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at,demo) VALUES (?,'替发同事',?,'member','g1',?,0,?,?,?)").run(id,phone,hash,now,now,demo);
  db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at,demo) VALUES (?,?,?,?,0,?,?)").run(job,id,job,'fixture',now,demo);
  db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at,demo) VALUES (?,?,?,?,?,'',0,'夹具','','','published',?,?)")
    .run(randomUUID(),job,fixture.videos.outside[0],accountId,randomUUID(),now,demo);
  return {id,phone,accountId,job};
}
