import 'dotenv/config';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import Database from 'better-sqlite3';
import {readConfig} from '../src/server/infra/config.js';
import {backfillOutfitAvatars,missingOutfitAvatars} from '../src/server/modules/media/media-outfit-avatar-backfill.js';

const args=process.argv.slice(2),write=args.includes('--write'),limitArg=args.find(v=>v.startsWith('--limit='));
if(args.some(v=>v!=='--write'&&v!=='--dry-run'&&!/^--limit=\d+$/.test(v))||write&&args.includes('--dry-run'))throw new Error('参数：--dry-run 或 --write，可选 --limit=10000');
const limit=limitArg?Number(limitArg.split('=')[1]):10000;
if(!Number.isSafeInteger(limit)||limit<1)throw new Error('limit 必须是正整数');
const config=readConfig(),path=resolve(config.dataDir,'ledger.sqlite');
if(!existsSync(path))throw new Error('数据库不存在，请核对 DATA_DIR');
const db=new Database(path,{readonly:!write,fileMustExist:true});
try{
 db.pragma('busy_timeout = 5000');db.pragma('foreign_keys = ON');
 if(!(db.prepare('PRAGMA table_info(library_outfits)').all() as {name:string}[]).some(c=>c.name==='avatar_key'))throw new Error('请先随版本升级执行迁移 34');
 if(!write)console.log(JSON.stringify({mode:'dry-run',pending:missingOutfitAvatars(db,limit).length,limit}));
 else{
  if(!config.videoStorage)throw new Error('未配置现有库图片存储');
  const result=await backfillOutfitAvatars(db,config.videoStorage,{limit,onResult:(id,state)=>console.log(id,state)});
  console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;
 }
}finally{db.close();}
