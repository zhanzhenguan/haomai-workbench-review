import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../src/server/db';
import {writeSetting} from '../../src/server/modules/benchmark/benchmark-service';
export const copyNow=Date.parse('2026-11-17T12:00:00+08:00');
// Eight names verified in the 11-12 local production snapshot; the last four exercise edge cases.
export const qiuliProducts=['药知堂枇杷秋梨膏','药知堂枇杷膏','药治堂枇杷秋梨膏1','药知堂枇杷秋梨膏1','药知堂秋梨膏','修正秋梨膏','枇杷秋梨膏','枇杷秋梨膏古法手工熬制新鲜雪梨滋润爽口泡水喝','药知堂枇杷秋梨膏 1','11.12秋梨膏','青禾-秋梨膏','待识别秋梨膏'];
export function copyFixture(db:LedgerDatabase){
  const user=randomUUID(),other=randomUUID(),t1=randomUUID(),t2=randomUUID(),account=randomUUID();
  for(const [i,id]of [user,other].entries())db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES(?,?,? ,?,'member','',0,?,?)").run(id,i?'二组同事':'写文案同事','1390000000'+i,i?'g2':'g1',copyNow,copyNow);
  for(const [id,name]of [[t1,'青禾'],[t2,'安然']])db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(id,name,copyNow,copyNow);
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,talent_id) VALUES(?,'安然说事',?,'g2',?)").run(account,other,t2);
  writeSetting(db,'product-categories-v1',{categories:[{name:'秋梨膏',products:qiuliProducts},{name:'骨胶原',products:['骨胶原']},{name:'待分类',products:['未分类产品']}]},copyNow);
  const add=(text:string,{name='青禾',product=qiuliProducts[0],at=copyNow,accountId=null,status='ready',demo=0,merged=null}:{name?:string;product?:string;at?:number;accountId?:string|null;status?:string;demo?:number;merged?:string|null}={})=>{
    const id=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,copy,status,submitted_at,updated_at,demo,merged_into_video_id) VALUES(?,'talk',?,?,?,?,?,?,?,?,?)").run(id,user,accountId,product,text,status,at,at,demo,merged);
    if(name)db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at,demo) VALUES(?,?,?,?,?,'','submit','{}',?,?)").run(randomUUID(),id,user,id,name+'-'+product+'-口播.mp4',at,demo);
    return id;
  };
  const text='为什么女人不敢让男人喝秋梨膏呢？老话说，梨膏是个宝，男人少不了。到了这个时候，记得给家里准备一罐药知堂枇杷秋梨膏。温水冲开很方便，每天记得照顾自己。';
  return {user,other,t1,t2,account,add,text};
}
