import {ApiError} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {editingHeartbeatTimeout,setTargets,targetVersions,type EditingGroup} from './editing-dist-config.js';
import {editingHealthSchema,type EditingHealth} from '../../../shared/editing/editing-dist-ui.js';

const timestamp=(at:number)=>new Date(at).toISOString();

export function saveEditingMachine(db:LedgerDatabase,groupId:string,deviceId:string,input:EditingHealth,now:number){
  const bootAt=typeof input.at==='number'?input.at:Date.parse(input.at);
  const at=Math.min(now,bootAt);
  db.transaction(()=>{
    db.prepare(`INSERT INTO editing_dist_machines VALUES(?,?,?,?,?) ON CONFLICT(group_id,device_id) DO UPDATE
      SET checked_at=excluded.checked_at,received_at=excluded.received_at,json=excluded.json
      WHERE excluded.checked_at>=editing_dist_machines.checked_at`)
      .run(groupId,deviceId,at,now,JSON.stringify({...input,at:timestamp(at)}));
    db.prepare(`DELETE FROM editing_dist_machines WHERE group_id=? AND device_id IN (
      SELECT device_id FROM editing_dist_machines WHERE group_id=?
      ORDER BY received_at DESC,device_id LIMIT -1 OFFSET 8)`).run(groupId,groupId);
  }).immediate();
}

export function editingMachines(db:LedgerDatabase,groupId:string){
  const rows=db.prepare(`SELECT device_id,json FROM editing_dist_machines WHERE group_id=?
    ORDER BY checked_at DESC,received_at DESC,device_id`).all(groupId) as {device_id:string;json:string}[];
  return rows.map(row=>({...editingHealthSchema.parse(JSON.parse(row.json)),deviceId:row.device_id}));
}

type RollbackRow={from_version:string;to_version:string;requested_at:number};
const rollbackRow=(db:LedgerDatabase,id:string)=>db.prepare(`SELECT from_version,to_version,requested_at
    FROM editing_dist_rollbacks WHERE group_id=?`).get(id) as RollbackRow|undefined;
export function editingPackStatus(db:LedgerDatabase,groupId:string,version?:string){
  const pending=rollbackRow(db,groupId);
  const applied=db.prepare('SELECT version,at FROM editing_dist_applied WHERE group_id=?')
    .get(groupId) as {version:string;at:number}|undefined;
  const before=db.prepare(`SELECT json_extract(before_json,'$.app') version FROM editing_dist_target_history
    WHERE group_id=? AND json_extract(after_json,'$.app')=? AND json_extract(before_json,'$.app')<>?
    ORDER BY id DESC LIMIT 1`).get(groupId,version??null,version??null) as {version:string}|undefined;
  return {version:applied?.version??version??null,previousVersion:before?.version??null,
    appliedAt:applied?timestamp(applied.at):null,rollback:pending?
      {from:pending.from_version,to:pending.to_version,at:timestamp(pending.requested_at)}:null};
}

export function changeEditingRollback(db:LedgerDatabase,group:EditingGroup,action:'start'|'cancel',version:string|undefined,by:string,at:number){
  return db.transaction(()=>{
    const current=targetVersions(db,group.id).app;
    const pending=rollbackRow(db,group.id);
    const conflict=()=>new ApiError(409,'EDITING_ROLLBACK_CHANGED','版本状态已变，请刷新再试');
    if(action==='cancel'){
      if(!pending||pending.to_version!==current)throw conflict();
      const packs=setTargets(db,group,{app:pending.from_version},by,at);
      db.prepare('DELETE FROM editing_dist_rollbacks WHERE group_id=?').run(group.id);
      return packs;
    }
    if(pending&&pending.to_version===version&&current===version)return targetVersions(db,group.id);
    if(!current||!version||pending||editingPackStatus(db,group.id,current).previousVersion!==version)throw conflict();
    const packs=setTargets(db,group,{app:version},by,at);
    db.prepare('INSERT INTO editing_dist_rollbacks VALUES(?,?,?,?)').run(group.id,current,version,at);
    return packs;
  }).immediate();
}

export function recordEditingAppVersion(db:LedgerDatabase,groupId:string,now:number){
  const target=targetVersions(db,groupId).app;
  const pending=rollbackRow(db,groupId);
  const rows=db.prepare(`SELECT json_extract(versions_json,'$.app') version,state_at FROM editing_dist_windows
    WHERE group_id=? AND heartbeat_at>=?`).all(groupId,now-editingHeartbeatTimeout) as {version:string|null;state_at:number}[];
  if(!rows.length)return;
  const version=rows[0].version;
  if(!version||rows.some(row=>row.version!==version))return;
  const appliedAt=Math.max(...rows.map(row=>row.state_at));
  const old=db.prepare('SELECT version FROM editing_dist_applied WHERE group_id=?').get(groupId) as {version:string}|undefined;
  if(old?.version!==version)db.prepare(`INSERT INTO editing_dist_applied VALUES(?,?,?) ON CONFLICT(group_id)
    DO UPDATE SET version=excluded.version,at=excluded.at`).run(groupId,version,appliedAt);
  if(pending&&target===version&&version===pending.to_version&&appliedAt>=pending.requested_at)
    db.prepare('DELETE FROM editing_dist_rollbacks WHERE group_id=?').run(groupId);
}
