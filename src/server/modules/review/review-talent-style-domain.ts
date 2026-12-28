import {isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {mergeStyle,object,sameStyle,patchStyle,rowDifferent,styleRows,type StyleCard,type StyleRowKey} from '../../../shared/workspace/talent-style.js';
export type Row=Record<string,any>;
export const iso=(at:number)=>new Date(at).toISOString();
export const parseCard=(json:string|null):StyleCard|null=>json?JSON.parse(json):null;
export function styleManager(u:UserRow){if(!['admin','leader'].includes(u.role))throw new ApiError(403,'STYLE_FORBIDDEN','成片风格请由组长或管理员查看');}
export function styleGroup(db:LedgerDatabase,u:UserRow,id?:string){
 styleManager(u);if(u.role!=='admin'&&id&&id!==u.group_id)throw new ApiError(403,'STYLE_FORBIDDEN','只能管理本组的成片风格');
 const group=db.prepare('SELECT * FROM groups WHERE demo=? AND id=?').get(u.demo,id??u.group_id) as Row|undefined;
 if(!group)throw new ApiError(404,'STYLE_GROUP_MISSING','找不到这个组');return group;
}
export function styleTalent(db:LedgerDatabase,u:UserRow,id:string,groupId?:string){
 styleManager(u);const talent=db.prepare('SELECT * FROM library_talents WHERE id=? AND demo=? AND deleted_at IS NULL').get(id,u.demo) as Row|undefined;
 if(!talent)throw new ApiError(404,'STYLE_TALENT_MISSING','找不到这个达人');
 if(u.role!=='admin'&&!db.prepare('SELECT 1 FROM accounts WHERE talent_id=? AND demo=? AND group_id=? AND retired_at IS NULL').get(id,u.demo,u.group_id))throw new ApiError(403,'STYLE_FORBIDDEN','只能管理本组账号绑定的达人');
 if(groupId){styleGroup(db,u,groupId);if(!db.prepare('SELECT 1 FROM accounts WHERE talent_id=? AND demo=? AND group_id=? AND retired_at IS NULL').get(id,u.demo,groupId))throw new ApiError(403,'STYLE_FORBIDDEN','这个达人没有绑定本组在用的号');}
 return talent;
}
export function styleLayer(db:LedgerDatabase,demo:number,layer:string,id=''):Row|undefined{return db.prepare('SELECT * FROM style_layers WHERE demo=? AND layer=? AND layer_id=?').get(demo,layer,id) as Row|undefined;}
export const styleDraftId=(talentId:string,groupId:string)=>talentId+'/'+groupId;
export const styleGroups=(db:LedgerDatabase,demo:number,talentId:string)=>db.prepare(
 "SELECT DISTINCT a.group_id FROM accounts a JOIN groups g ON g.id=a.group_id " + isolatedSql("AND g.demo=a.demo ") + "WHERE a.demo=? AND a.talent_id=? AND a.retired_at IS NULL"
).all(demo,talentId) as {group_id:string}[];
export function talentStyleDraft(db:LedgerDatabase,demo:number,talentId:string,groupId:string){
 return styleLayer(db,demo,'talent',styleDraftId(talentId,groupId));
}
export const layerCard=(db:LedgerDatabase,demo:number,layer:string,id='')=>parseCard(styleLayer(db,demo,layer,id)?.active_json??null)??{schema:1};
export function readyStyleIntro(db:LedgerDatabase,demo:number,intro:unknown){
 if(!object(intro)||!intro.file)return true;
 return !!db.prepare("SELECT 1 FROM style_uploads WHERE demo=? AND kind='intro' AND file=? AND sha256=? AND completed_at IS NOT NULL")
  .get(demo,intro.file,intro.asset?.sha256??'');
}
export function publishedTalentStyle(db:LedgerDatabase,demo:number,talentId:string,card:StyleCard){
 return readyStyleIntro(db,demo,card.intro)&&!db.prepare('SELECT 1 FROM style_uploads WHERE demo=? AND talent_id=? AND imported=1 AND completed_at IS NULL LIMIT 1').get(demo,talentId);
}
export function activeTalentStyle(db:LedgerDatabase,demo:number,talentId:string){
 const card=parseCard(styleLayer(db,demo,'talent',talentId)?.active_json??null);
 return card&&publishedTalentStyle(db,demo,talentId,card)?card:null;
}
export const talentNames=(t:Row,card:StyleCard)=>[...new Set([card.talent,t.name].filter((n):n is string=>typeof n==='string'&&!!n))];
export function ensureStyleNames(db:LedgerDatabase,demo:number,t:Row,card:StyleCard){
 const wanted=talentNames(t,card);
 const rows=db.prepare("SELECT t.*,s.active_json FROM style_layers s JOIN library_talents t ON t.id=s.layer_id AND t.demo=s.demo WHERE s.demo=? AND s.layer='talent' AND s.active_json IS NOT NULL AND t.deleted_at IS NULL AND t.id<>?").all(demo,t.id) as Row[];
 for(const other of rows)if(talentNames(other,JSON.parse(other.active_json)).some(n=>wanted.includes(n)))throw new ApiError(409,'STYLE_NAME_CONFLICT','名字跟'+other.name+'撞了');
}
export function bumpStyleVersion(db:LedgerDatabase,demo:number,at:number){db.prepare('INSERT INTO style_versions VALUES(?,1,?) ON CONFLICT(demo) DO UPDATE SET version=version+1,updated_at=excluded.updated_at').run(demo,at);}
export function cancelStyleSamples(db:LedgerDatabase,demo:number,id:string,groupId:string|null,at:number){
 db.prepare("UPDATE style_samples SET status='cancelled',updated_at=?,completed_at=? WHERE demo=? AND talent_id=? AND (? IS NULL OR group_id=?) AND status IN ('queued','running','ready','failed')").run(at,at,demo,id,groupId,groupId);
}
export function sweepStyleLeases(db:LedgerDatabase,demo:number,at:number){
 db.prepare(`UPDATE style_samples SET status='queued',step=1,percent=0,elapsed_sec=0,eta_sec=NULL,source_json=NULL,frames_json='[]',before_key=NULL,after_key=NULL,
 worker=NULL,reader_id=NULL,lease_hash=NULL,lease_expires_at=NULL,updated_at=? WHERE demo=? AND status='running' AND lease_expires_at<=?`).run(at,demo,at);
}
export function editStyle(db:LedgerDatabase,u:UserRow,t:Row,groupId:string,key:StyleRowKey,value:string,at:number,intro?:StyleCard,expectedVersion?:number){
 return db.transaction(()=>{
  const row=talentStyleDraft(db,u.demo,t.id,groupId),version=row?.draft_version??0;
  if(expectedVersion!==undefined&&expectedVersion!==version)throw new ApiError(409,'STYLE_DRAFT_CHANGED','草稿已经变了，请重新读取');
  const active=parseCard(styleLayer(db,u.demo,'talent',t.id)?.active_json??null)??{schema:1,talent:t.name,enabled:true},draft=parseCard(row?.draft_json??null)??active;
  const lower=mergeStyle(layerCard(db,u.demo,'global'),layerCard(db,u.demo,'group',groupId));
  const result=patchStyle(draft,lower,key,value,talentNames(t,draft),parseCard(row?.retained_json??null)??{},intro);
  // Treat a redundant explicit default as equal, but never erase a hidden-field change.
  const hidden=(card:StyleCard)=>{const copy=structuredClone(card);for(const r of styleRows){
   if(r.key==='intro'){delete copy.intro;continue;}
   const value=copy[r.key];if(!value||typeof value!=='object'||Array.isArray(value)){delete copy[r.key];continue;}
   for(const k of r.key==='cover'?['format']:r.key==='captions'?['orientation']:r.key==='effect'?['use','extraScale']:r.key==='sfx'?['templatePairs']:['use'])delete value[k];
   if(!Object.keys(value).length)delete copy[r.key];
  }return copy;};
  const equal=sameStyle(result.card,active)||(!changedRows(active,result.card,lower,talentNames(t,draft)).length&&sameStyle(hidden(active),hidden(result.card)));
  const next=equal?null:JSON.stringify(result.card);
  db.prepare(`INSERT INTO style_layers(demo,layer,layer_id,draft_json,draft_at,draft_by,draft_version,retained_json) VALUES(?,'talent',?,?,?,?,?,?)
   ON CONFLICT(demo,layer,layer_id) DO UPDATE SET draft_json=excluded.draft_json,draft_at=excluded.draft_at,draft_by=excluded.draft_by,draft_version=excluded.draft_version,retained_json=excluded.retained_json`)
   .run(u.demo,styleDraftId(t.id,groupId),next,at,u.name,version+1,JSON.stringify(result.retained));
  cancelStyleSamples(db,u.demo,t.id,groupId,at);
 })();
}
export function changedRows(active:StyleCard|null,draft:StyleCard,lower:StyleCard,names:string[],shown=mergeStyle(lower,draft)){
 const before=active?mergeStyle(lower,active):lower;
 // 即使下层已经给了同款，达人卡从继承改为明确指定仍是一次封面修改。
 return styleRows.filter(({key})=>rowDifferent(shown,before,key,names)||
  (key==='cover'&&rowDifferent(draft,active??{},key,names))).map(({key})=>key);
}
export function importMatches(db:LedgerDatabase,demo:number,items:{folder:string;card:StyleCard}[]){
 const library=db.prepare('SELECT id,name FROM library_talents WHERE demo=? AND deleted_at IS NULL').all(demo) as Row[],used=new Set<string>();
 const talents:Row[]=[],unmatched:string[]=[];
 for(const item of items){const name=typeof item.card.talent==='string'?item.card.talent:item.folder;let found=library.filter(t=>t.name===name),how='同名';if(!found.length){found=library.filter(t=>t.name.includes(name)||name.includes(t.name));how='包含';}
  if(found.length!==1||used.has(found[0].id)){unmatched.push(item.folder);continue;}used.add(found[0].id);talents.push({folder:item.folder,talentId:found[0].id,libraryName:found[0].name,how});
 }return {talents,unmatched};
}
export function splitStyleCard(raw:StyleCard){const {draft,...base}=structuredClone(raw);return {active:base.enabled===true?base:null,draft:base.enabled===true?(draft?mergeStyle(base,draft):null):mergeStyle(base,draft??{})};}
