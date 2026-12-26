import {createHash} from 'node:crypto';
import type {AccountReading, AccountStats} from '../../../shared/workspace/ingest.js';
import {ApiError} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';

export const videoReadUploadMigration={
  version:71,name:'video_read_uploads',sql:`
CREATE TABLE video_read_uploads(
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  captured_at INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receipt_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','failed','complete')),
  PRIMARY KEY(account_id,captured_at)
) WITHOUT ROWID;
CREATE INDEX video_read_upload_time ON video_read_uploads(captured_at);
CREATE INDEX video_read_upload_visible ON video_read_uploads(account_id,captured_at) WHERE state<>'complete';
CREATE TABLE video_read_upload_batches(
  account_id TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  batch_index INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  items_json TEXT,
  PRIMARY KEY(account_id,captured_at,batch_index),
  FOREIGN KEY(account_id,captured_at) REFERENCES video_read_uploads(account_id,captured_at)
    ON UPDATE CASCADE ON DELETE CASCADE
) WITHOUT ROWID;`,
};

type Upload={user_id:string;receipt_json:string;state:'pending'|'failed'|'complete'};
type Batch={sha256:string;items_json:string|null};
const conflict=(message:string)=>new ApiError(409,'READ_UPLOAD_CONFLICT',message);
const getUpload=(db:LedgerDatabase,accountId:string,at:number)=>
  db.prepare('SELECT user_id,receipt_json,state FROM video_read_uploads WHERE account_id=? AND captured_at=?').get(accountId,at) as Upload|undefined;

export function requireLegacyRead(db:LedgerDatabase,id:string,at:number){
  if(getUpload(db,id,at))throw conflict('这次读数正在按批次上传');
}

export function stageReadReceipt(db:LedgerDatabase,id:string,userId:string,reading:AccountReading){
  const {accountId:_accountId,uploadFailed:_uploadFailed,...receipt}=reading;
  const key=[id,reading.capturedAt] as const;
  const json=JSON.stringify(receipt), old=getUpload(db,...key);
  if(reading.uploadFailed){
    // Ingest has checked current membership. A shared reader can only fail their own pending upload.
    if(old?.user_id===userId&&old.receipt_json===json&&old.state==='pending'){
      db.prepare("UPDATE video_read_uploads SET state='failed' WHERE account_id=? AND captured_at=?").run(...key);
      db.prepare('DELETE FROM video_read_upload_batches WHERE account_id=? AND captured_at=?').run(...key);
      return true;
    }
    return false;
  }
  if(old){
    if(old.user_id!==userId||old.receipt_json!==json)throw conflict('同一次读数的批次清单不能更改');
    return false;
  }
  db.prepare("INSERT INTO video_read_uploads VALUES(?,?,?,?,'pending')").run(...key,userId,json);
  return true;
}

export function stageReadBatch<T>(db:LedgerDatabase,id:string,userId:string,input:AccountStats,index:number,
  publish:(input:AccountStats,reading:AccountReading)=>T){
  const key=[id,input.capturedAt] as const;
  const upload=getUpload(db,...key);
  if(!upload||upload.user_id!==userId||upload.state==='failed')throw conflict('找不到这次待上传的读数');
  const reading={...JSON.parse(upload.receipt_json),accountId:id} as AccountReading;
  if(index>=reading.batchCount!||input.observations||input.items.length!==Math.min(30,reading.works-30*index))
    throw conflict('作品批次和读数清单不一致');
  const json=JSON.stringify(input.items), sha=createHash('sha256').update(json).digest('hex');
  const previous=db.prepare('SELECT sha256,items_json FROM video_read_upload_batches WHERE account_id=? AND captured_at=? AND batch_index=?')
    .get(...key,index) as Batch|undefined;
  if(previous){
    if(previous.sha256!==sha)throw conflict('已收到的作品批次不能更改');
    return {duplicate:true,complete:upload.state==='complete'};
  }
  if(upload.state==='complete')throw conflict('这次读数已经传齐');
  db.prepare('INSERT INTO video_read_upload_batches VALUES(?,?,?,?,?)').run(...key,index,sha,json);
  const rows=db.prepare('SELECT items_json FROM video_read_upload_batches WHERE account_id=? AND captured_at=? ORDER BY batch_index')
    .all(...key) as Batch[];
  if(rows.length!==reading.batchCount)return {duplicate:false,complete:false};
  const items=rows.flatMap(row=>JSON.parse(row.items_json!) as AccountStats['items']);
  if(new Set(items.map(item=>item.externalId)).size!==reading.works)throw conflict('读数批次有重复作品');
  const published=publish({...input,items},reading);
  db.prepare("UPDATE video_read_uploads SET state='complete' WHERE account_id=? AND captured_at=?").run(...key);
  db.prepare('UPDATE video_read_upload_batches SET items_json=NULL WHERE account_id=? AND captured_at=?').run(...key);
  return {duplicate:false,complete:true,published};
}
