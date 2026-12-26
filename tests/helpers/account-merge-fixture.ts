import {createHash} from 'node:crypto';
import type {LedgerDatabase} from '../../src/server/db';
import {DAY} from '../../src/server/auth/auth';
export const mergeNow=Date.parse('2026-11-05T09:30:00+08:00');
export const stableId=(key:string)=>{const h=createHash('sha256').update(key).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
export const referenceGroups:[string,string,string[],string[]][]=[
 ['安然生活号','chx',['顾川','苏禾'],['顾川','苏禾']],['安然日常号','顾川',['林知夏','chx'],['林知夏','chx']],
 ...['安然好物分享','安然说事','安然趣闻'].map(n=>[n,'顾川',['林知夏'],['林知夏']] as [string,string,string[],string[]]),
 ...['安然频道','安然解读','安然日常生活'].map(n=>[n,'顾川',['苏禾'],['苏禾']] as [string,string,string[],string[]]),
 ['姐妹们的日常生活','chx',['方舟','子墨'],['方舟']],
 ...['山野日记日常号','山野日记生活号','样例1602','海边小林旅行号','许多多解读'].map(n=>[n,'方舟',['子墨'],[]] as [string,string,string[],string[]]),
 ...['青禾日常号','青禾解读','小山雀日常号'].map(n=>[n,'何以宁',['许诺'],['许诺']] as [string,string,string[],string[]]),
 ...['青禾选集','青禾生活号','青禾分享号'].map(n=>[n,'许诺',['何以宁'],[]] as [string,string,string[],string[]]),
 ...['周周见Zhou分享','周周见Zhou生活号','周周见Zhou博闻','周周见Zhou讲故事'].map(n=>[n,'何以宁',['沈一鸣'],['沈一鸣']] as [string,string,string[],string[]]),
 ['周周见Zhou日常号','何以宁',['沈一鸣'],[]],
 ...['懂车小陆分享','懂车小陆生活号','懂车小陆日常号'].map(n=>[n,'子墨',['程野'],['程野']] as [string,string,string[],string[]]),
 ['陆远舟谈家庭成长','子墨',['程野'],['程野']],['陆远舟聊家庭','程野',['子墨'],[]],
];
/** All identities/media are synthetic. Names reproduce the reviewed table only.
 * large=true has exactly 3500 account/work pairs and 30 daily snapshots each. */
export function mergeFixture(db:LedgerDatabase,large=false){
 const names=[...new Set(referenceGroups.flatMap(g=>[g[1],...g[2]]))],users=new Map<string,string>();
 const user=db.prepare("INSERT INTO users(id,name,phone,role,group_id,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,'member','g1','fixture',0,?,?)");
 for(const [i,name] of names.entries()){const id=stableId('person:'+name);users.set(name,id);user.run(id,name,'1398000'+String(i).padStart(4,'0'),mergeNow-40*DAY,mergeNow);}
 const account=db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES (?,?,?,\'g1\')');
 const stat=db.prepare("INSERT INTO account_stats(id,account_id,external_id,description,published_at,plays,shares,captured_at,match_method,yesterday_plays) VALUES (?,?,?,?,?,?,?,?,'unmatched',?)");
 const read=db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,source) VALUES (?,?,?,?,'ok',?,'morning')");
 const video=db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,status,submitted_at,updated_at) VALUES (?,'talk',?,?,'夹具','离线夹具文案','ready',?,?)");
 const pub=db.prepare("INSERT INTO publications(id,video_id,account_id,result,published_at,created_at,description,is_original) VALUES (?,?,?,'published',?,?,'离线夹具文案',0)");
 const job=db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES (?,?,?,'fixture',0,?)");
 const item=db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,description,result,updated_at,product_name,is_original,short_title,ai_label) VALUES (?,?,?,?,?,'离线夹具文案','published',?,'',0,'','')");
 const groups:{keep:string;old:string[];members:string[];name:string}[]=[];
 let duplicateBudget=large?1100:40;
 db.transaction(()=>{for(const [gi,[name,owner,others,members]] of referenceGroups.entries()){
   const ids=[owner,...others].map(person=>{const id=stableId('account:'+name+':'+person);account.run(id,name,users.get(person));return id;});groups.push({keep:ids[0],old:ids.slice(1),members:members.map(n=>users.get(n)!),name});
   const vid=stableId('video:'+name);video.run(vid,users.get(owner),ids[0],mergeNow-2*DAY,mergeNow);
   if(name!=='周周见Zhou日常号'){pub.run(stableId('pub:'+name),vid,ids[0],mergeNow-2*DAY,mergeNow-2*DAY);}
   for(const [ai,aid] of ids.entries()){
     const count=ai===0?(large?80:3):members.includes(others[ai-1])&&duplicateBudget>0?Math.min(large?80:3,duplicateBudget):0;if(ai>0)duplicateBudget-=count;
     for(let d=0;d<(large?30:3);d++){const at=mergeNow-d*DAY;
       if(count)read.run(stableId('read:'+aid+':'+d),aid,users.get([owner,...others][ai]),at,count);
       for(let w=0;w<count;w++)stat.run(stableId('stat:'+aid+':'+w+':'+d),aid,'platform-'+gi+'-'+w,'测试作品 '+gi+' '+w,mergeNow-29*DAY,(30-d)*(20+w),30-d,at,20+w);
     }
   }
   for(const person of members){const jid=stableId('job:'+name+':'+person);job.run(jid,users.get(person),jid,mergeNow);item.run(stableId('item:'+jid),jid,vid,ids[0],stableId('publication:'+jid),mergeNow);}
 }} )();
 if(large&&duplicateBudget!==0)throw Error('3500 fixture allocation incomplete '+duplicateBudget);
 return {users,groups};
}
