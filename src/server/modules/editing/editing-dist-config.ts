import {win32} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {editingPacks} from '../../../shared/editing/editing-dist-ui.js';
import {SETUP_WINDOWS_DEFAULT,SETUP_WINDOWS_MAX,type EditingSetup} from '../../../shared/editing/editing-setup.js';

export type EditingGroup = {id:string; name:string; demo:number};
export const editingHeartbeatTimeout=15*60_000;
export const packName = z.enum(editingPacks);
export const versionName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/);
export const targetInput = z.partialRecord(packName,versionName).refine(value=>Object.keys(value).length>0);
export const controlInput = z.object({paused:z.boolean(),reason:z.string().trim().max(500).nullish()}).strict();
const label = z.string().trim().min(1).max(200);
const localPath = z.string().trim().min(1).max(4096);
const windowInput = z.object({
  name:label, code:z.string().regex(/^[a-z]+$/).max(64), worker:z.uuid().nullish(), instance:z.uuid().nullish(),
  list:label, order:z.enum(['asc','desc']), model:label, effort:label,
}).passthrough();
export const groupConfigInput = z.object({
  schemaVersion:z.literal(1),
  group:z.object({id:label.nullish(),name:label,publishGroup:label}).passthrough(),
  paths:z.object({
    queueRoots:z.array(localPath).min(1), productLibrary:localPath, networkLibraries:z.array(localPath),
    productDirMap:localPath.nullish(), hubDir:localPath, archiveRoot:localPath.nullish(),
  }).passthrough(),
  windows:z.array(windowInput).max(8),
  machine:z.object({
    maxWindows:z.number().int().min(1).max(8).optional(),
    renderSlots:z.number().int().positive().optional(), ocrSlots:z.number().int().positive().optional(),
  }).passthrough().nullish(),
  codex:z.object({projectId:label,hubThreadTitle:label.nullish()}).passthrough(),
  features:z.object({
    renderMp4:z.boolean().optional(),fixedCover:z.boolean().optional(),netMenuWindows:z.array(z.string()).optional(),
  }).passthrough().nullish(),
}).passthrough();
type GroupConfig = z.infer<typeof groupConfigInput>;

export function readGroupConfig(db:LedgerDatabase,id:string){
  const record=db.prepare('SELECT version,json FROM editing_dist_configs WHERE group_id=?').get(id) as {version:number;json:string}|undefined;
  return {version:record?.version??0,json:record?JSON.parse(record.json) as GroupConfig:null};
}

export function renameEditingGroupConfig(db:LedgerDatabase,id:string,name:string){
  db.prepare(`UPDATE editing_dist_configs SET json=json_set(json,'$.group.name',?),version=version+1
    WHERE group_id=? AND json_extract(json,'$.group.name') IS NOT ?`).run(name,id,name);
}

export function saveGroupConfig(db:LedgerDatabase,group:EditingGroup,input:GroupConfig){
  if((input.group.id!=null&&input.group.id!==group.id)||input.group.name!==group.name)
    throw new ApiError(400,'EDITING_GROUP_MISMATCH','配置里的组与正在修改的组不一致');
  if(new Set(input.windows.map(window=>window.code)).size!==input.windows.length)
    throw new ApiError(400,'EDITING_WINDOW_DUPLICATE','窗口英文名不能重复');
  return db.transaction(()=>{
    const previous=readGroupConfig(db,group.id);
    const priorWindows=new Map(previous.json?.windows.map(window=>[window.code,window]));
    const windows=input.windows.map(window=>({
      ...window,worker:window.worker??priorWindows.get(window.code)?.worker??randomUUID(),
      instance:window.instance??priorWindows.get(window.code)?.instance??randomUUID(),
    }));
    for(const field of ['worker','instance'] as const){
      if(new Set(windows.map(window=>window[field].toLowerCase())).size!==windows.length)
        throw new ApiError(400,'EDITING_WINDOW_DUPLICATE','窗口工位不能重复');
    }
    const json={...input,group:{...input.group,id:group.id},windows};
    if(!previous.json&&json.features?.renderMp4===undefined)json.features={...json.features,renderMp4:false};
    const version=previous.version+1;
    db.prepare(`INSERT INTO editing_dist_configs VALUES(?,?,?) ON CONFLICT(group_id)
      DO UPDATE SET version=excluded.version,json=excluded.json`).run(group.id,version,JSON.stringify(json));
    return {version,json};
  }).immediate();
}

export function readControl(db:LedgerDatabase,id:string){
  const row=db.prepare('SELECT paused,reason,by_name,at FROM editing_dist_controls WHERE group_id=?')
    .get(id) as {paused:number;reason:string|null;by_name:string;at:number}|undefined;
  return {paused:!!row?.paused,reason:row?.reason??null,by:row?.by_name??null,at:row?new Date(row.at).toISOString():null};
}

export type TargetVersions = Partial<Record<z.infer<typeof packName>,string>>;
export function targetVersions(db:LedgerDatabase,id:string):TargetVersions {
  const rows=db.prepare('SELECT name,version FROM editing_dist_targets WHERE group_id=? ORDER BY name').all(id) as {name:string;version:string}[];
  return Object.fromEntries(rows.map(row=>[row.name,row.version]));
}

export function targetHistory(db:LedgerDatabase,id:string,before:number,limit:number){
  const rows=db.prepare(`SELECT id,before_json,after_json,by_name,at FROM editing_dist_target_history
    WHERE group_id=? AND id<? ORDER BY id DESC LIMIT ?`).all(id,before,limit) as
    {id:number;before_json:string;after_json:string;by_name:string;at:number}[];
  return rows.map(row=>({id:row.id,before:JSON.parse(row.before_json) as TargetVersions,
    after:JSON.parse(row.after_json) as TargetVersions,by:row.by_name,at:new Date(row.at).toISOString()}));
}

export function checkLeaderTargets(db:LedgerDatabase,group:EditingGroup,input:TargetVersions){
  const before=targetVersions(db,group.id);
  const assigned=db.prepare(`SELECT 1 FROM editing_dist_target_history h
    JOIN json_each(h.after_json) v ON v.key=? AND v.value=? WHERE h.group_id=? LIMIT 1`);
  for(const [name,version] of Object.entries(input)){
    if(before[name as keyof TargetVersions]!==version&&!assigned.get(name,version,group.id))
      throw new ApiError(404,'EDITING_PACK_MISSING','找不到这个包版本');
  }
}

export function setTargets(db:LedgerDatabase,group:EditingGroup,input:TargetVersions,by:string,at:number){
  return db.transaction(()=>{
    const before=targetVersions(db,group.id);
    const exists=db.prepare('SELECT 1 FROM editing_dist_packs WHERE demo=? AND name=? AND version=?');
    const save=db.prepare(`INSERT INTO editing_dist_targets VALUES(?,?,?,?) ON CONFLICT(group_id,name)
      DO UPDATE SET version=excluded.version`);
    for(const [name,version] of Object.entries(input)){
      if(!exists.get(group.demo,name,version))throw new ApiError(404,'EDITING_PACK_MISSING','找不到这个包版本');
      save.run(group.id,group.demo,name,version);
    }
    const after=targetVersions(db,group.id);
    if(JSON.stringify(before)!==JSON.stringify(after))
      db.prepare('INSERT INTO editing_dist_target_history(group_id,before_json,after_json,by_name,at) VALUES(?,?,?,?,?)')
        .run(group.id,JSON.stringify(before),JSON.stringify(after),by,at);
    return after;
  }).immediate();
}

// 12-01：剪辑页“本组设置”。组长只填素材库、对照表和窗口数，其余按默认值拼成整份组配置，各组不写死。
// 队列根＝本组共享盘\剪辑协作（好麦交剪辑放这里），中枢目录＝本组共享盘\剪辑中枢；备好 8 个窗口，按窗口数出开工语。
const setupWindows=[['jia','甲'],['yi','乙'],['bing','丙'],['ding','丁'],['wu','戊'],['ji','己'],['geng','庚'],['xin','辛']] as const;
const setupModel={model:'gpt-6.2-sol',effort:'high'};
export const setupProjectId='当前项目';

function groupLibraryRoot(db:LedgerDatabase,id:string){
  const row=db.prepare('SELECT library_root AS root FROM groups WHERE id=?').get(id) as {root:string}|undefined;
  const root=(row?.root??'').trim().replaceAll('/','\\').replace(/\\+$/u,'');
  return /^[A-Za-z]:$/u.test(root)?root+'\\':root;
}

export function readEditingSetup(db:LedgerDatabase,group:EditingGroup):EditingSetup{
  const {json}=readGroupConfig(db,group.id);
  const max=json?.machine?.maxWindows;
  return {libraryRoot:groupLibraryRoot(db,group.id),configured:!!json,
    productLibrary:json?.paths.productLibrary??'',networkLibraries:json?.paths.networkLibraries??[],
    productDirMap:json?.paths.productDirMap??'',
    maxWindows:typeof max==='number'?Math.min(max,SETUP_WINDOWS_MAX):
      json?Math.min(json.windows.length||SETUP_WINDOWS_DEFAULT,SETUP_WINDOWS_MAX):SETUP_WINDOWS_DEFAULT};
}

/** 空白组只继承同环境里，至少两个组正在用的整套目标版本。 */
function adoptDefaultTargets(db:LedgerDatabase,group:EditingGroup,by:string,at:number){
  if(Object.keys(targetVersions(db,group.id)).length)return null;
  const selected=db.prepare(`WITH ranked AS (
    SELECT t.name,t.version,COUNT(*) AS group_count,
      ROW_NUMBER() OVER (PARTITION BY t.name ORDER BY COUNT(*) DESC,p.published_at DESC,t.version DESC) AS rank
    FROM editing_dist_targets t
    JOIN editing_dist_packs p ON p.demo=t.demo AND p.name=t.name AND p.version=t.version
    WHERE t.demo=? AND t.group_id<>?
    GROUP BY t.name,t.version,p.published_at
  )
  SELECT name,version,group_count FROM ranked WHERE rank=1`).all(group.demo,group.id) as
    {name:z.infer<typeof packName>;version:string;group_count:number}[];
  if(!selected.length||selected.some(row=>row.group_count<2))return null;
  return setTargets(db,group,Object.fromEntries(selected.map(({name,version})=>[name,version])),by,at);
}

export type SetupInput={productLibrary:string;networkLibraries:string[];productDirMap:string|null;maxWindows:number};
export function saveEditingSetup(db:LedgerDatabase,group:EditingGroup,actor:Pick<UserRow,'id'|'name'|'demo'>,input:SetupInput,at:number){
  return db.transaction(()=>{
    const root=groupLibraryRoot(db,group.id);
    if(!root)throw new ApiError(409,'EDITING_LIBRARY_MISSING','本组还没填共享盘：请管理员先在管理页给本组填共享素材库，再回来保存');
    const previous=readGroupConfig(db,group.id);
    const json:GroupConfig={
      schemaVersion:1,
      group:{id:group.id,name:group.name,publishGroup:previous.json?.group.publishGroup||group.name},
      paths:{queueRoots:[win32.join(root,'剪辑协作')],productLibrary:input.productLibrary,networkLibraries:input.networkLibraries,
        productDirMap:input.productDirMap,hubDir:win32.join(root,'剪辑中枢')},
      windows:setupWindows.map(([code,name],i)=>({code,name,list:'派活批次.txt',order:i%2?'desc':'asc',...setupModel})),
      machine:{...previous.json?.machine,maxWindows:input.maxWindows},
      codex:{projectId:setupProjectId,hubThreadTitle:'【在用】'+group.name+'剪辑中枢'},
      features:previous.json?.features??{renderMp4:false,fixedCover:false,netMenuWindows:[]},
    };
    const saved=saveGroupConfig(db,group,groupConfigInput.parse(json));
    const targets=adoptDefaultTargets(db,group,actor.name,at);
    // 整份旧配置记进审计，换掉以后还能回看（四组的测试配置就是这样换掉的）。
    audit(db,actor,'set_editing_setup',group.id,{group:group.name,beforeVersion:previous.version,before:previous.json,
      afterVersion:saved.version,after:saved.json,...(targets&&{targets})},at);
    return {...readEditingSetup(db,group),configVersion:saved.version};
  }).immediate();
}
