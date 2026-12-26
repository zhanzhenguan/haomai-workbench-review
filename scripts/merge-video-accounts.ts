import Database from 'better-sqlite3';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {planAccountMerge,applyAccountMerge,sha256,planJson,planMarkdown,decisionSha256,type MergePlan} from '../src/server/modules/account/account-merge.js';
const args=process.argv.slice(2),arg=(name:string)=>{const i=args.indexOf('--'+name);return i<0?undefined:args[i+1];};
const file=arg('db');if(!file)throw Error('必须明确 --db 文件路径；不会默认访问任何数据库');
const applying=args.includes('--apply'),planning=!applying&&args.includes('--plan');if(!applying&&!planning)throw Error('请指定 --plan 或 --apply --plan 文件 --sha 值');
const db=new Database(resolve(file),{readonly:planning,fileMustExist:true});db.pragma('foreign_keys=ON');db.pragma('busy_timeout=5000');
try{
  if(planning){const out=arg('out');if(!out)throw Error('--plan 需要 --out 输出前缀');const plan=planAccountMerge(db),json=planJson(plan),sha=sha256(json);writeFileSync(out+'.json',json,{flag:'wx'});writeFileSync(out+'.md',planMarkdown(plan,sha),{flag:'wx'});console.log(JSON.stringify({groups:plan.groups.length,removed:plan.groups.reduce((n,g)=>n+g.remove.length,0),backfills:plan.backfills.length,sha256:sha,decisionSha256:decisionSha256(plan),json:out+'.json',review:out+'.md'}));}
  else{const path=arg('plan'),sha=arg('sha'),approved=arg('approved');if(!path||!sha||!approved)throw Error('--apply 需要 --plan 文件 --sha 值 --approved 已批准的决定摘要');const json=readFileSync(path,'utf8');if(sha256(json)!==sha)throw Error('计划文件 SHA256 不符');console.log(JSON.stringify(applyAccountMerge(db,JSON.parse(json) as MergePlan,sha,approved),null,2));}
}finally{db.close();}
