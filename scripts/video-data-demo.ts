import {permissionFlags} from '../src/server/auth/permission-flags.js';
import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../src/server/db.js';
import {DAY} from '../src/server/auth/auth.js';
import {beijingDay} from '../src/server/utils/video-data-time.js';
/** Add read history without changing submission/publication records. Demo accounts only. */
export function seedVideoDataDemo(db:LedgerDatabase,now:number){
  // Historical migration tests seed old schemas before upgrading them.
  if(!(db.pragma('table_info(account_stats)') as {name:string}[]).some(c=>c.name==='yesterday_plays'))return;
  const accounts=db.prepare('SELECT a.*,u.name person FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.demo=1 AND u.demo=1 ORDER BY a.id').all() as any[],today=beijingDay(now);
  const lead=db.prepare("SELECT id,group_id FROM users WHERE demo=1 AND name='同事3' AND role='member'").get() as any;
  if(lead){db.prepare('UPDATE users SET team_lead=1 WHERE id=?').run(lead.id);db.prepare("UPDATE users SET team_lead_id=? WHERE demo=1 AND role='member' AND group_id=? AND id<>? AND team_lead=0").run(lead.id,lead.group_id,lead.id);}
  for(const [index,a] of accounts.entries()){
    const missing=a.person==='同事5'||a.group_id===(permissionFlags.isolateDemo?'demo-g3':'g3'),linked=db.prepare("SELECT * FROM videos WHERE account_id=? AND demo=1 AND status='published' ORDER BY published_at DESC LIMIT 1").get(a.id) as any;
    for(let wi=0;wi<8;wi++){
      const age=[2,12,3,2,2,3,11/24,14][wi],published=now-age*DAY,video=wi===0?linked:null,description=video?.copy||['诺特兰德益生菌粉','活力28洗衣液','叶黄素酸甜蓝莓味','骨胶原无蔗糖配方','叶黄素下午茶嚼两片','维生素B族','酸枣仁片','益生菌餐后一包'][wi]+'，每天照顾好自己';
      for(let day=-7;day<=0;day++)for(const hour of [8,9]){
        const at=today+day*DAY+hour*3600000;if(at>now||at<published||missing&&day===0)continue;
        const base=[1230,640,96,20,34,12,8,6][wi],y=day===0?base:Math.max(1,Math.round(base/(Math.abs(day)+2)));
        db.prepare("INSERT OR IGNORE INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo,extra_json,yesterday_plays) VALUES (?,?,?,?,?,58,?,?,?,?,?,?,?,1,?,?)").run(randomUUID(),a.id,video?.id??null,'video-data-demo-'+wi,description,published,Math.max(y,Math.round(base*(9+day)/3)),18,Math.max(0,Math.round((9+day)*2.1)),4,at,video?'publication':'unmatched',JSON.stringify({favorites:9,fullPlayRate:.31,avgPlayTimeSec:wi===5?8:wi===3?4:21,fastFlipRate:wi===3?.89:wi===4?.72:.37,follows:5,sharesChat:15,sharesSns:6}),y);
      }
    }
    for(let day=-7;day<=0;day++)for(const hour of [8,9]){const at=today+day*DAY+hour*3600000;if(at>now||missing&&day===0)continue;db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,'ok',8,?,'morning',1)").run(randomUUID(),a.id,a.user_id,at,index%3?312:null);}
    if(missing&&today+8*3600000<=now)db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source,demo) VALUES (?,?,?,?,'scan_required',0,'morning',1)").run(randomUUID(),a.id,a.user_id,today+8*3600000);
  }
}
