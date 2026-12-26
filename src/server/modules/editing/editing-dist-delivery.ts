import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {editingDeliveryModes,type EditingDeliveryMode,type EditingDeliveryRule,type EditingDeliverySettings} from '../../../shared/editing/editing-dist-ui.js';
import {ApiError} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {EditingGroup} from './editing-dist-config.js';
import {downloadLifetime} from './editing-dist-storage.js';

const mode=z.enum(editingDeliveryModes);
const groupId=z.string().min(1).max(200);
export const deliveryChange=z.union([
  z.object({default:mode}).strict(),
  z.object({senderId:z.string().min(1).max(200),mode:mode.nullable()}).strict(),
]);

function readDelivery(db:LedgerDatabase,id:string){
  const group=db.prepare('SELECT default_mode,revision FROM editing_dist_delivery WHERE group_id=?').get(id) as
    {default_mode:EditingDeliveryMode;revision:number}|undefined;
  const overrides=db.prepare('SELECT sender_id,mode FROM editing_dist_delivery_senders WHERE group_id=? ORDER BY sender_id')
    .all(id) as {sender_id:string;mode:EditingDeliveryMode}[];
  const rule:EditingDeliveryRule={schemaVersion:1,default:group?.default_mode??'draft',
    bySender:Object.fromEntries(overrides.map(row=>[row.sender_id,row.mode]))};
  return {rule,revision:group?.revision??0};
}

export function deliverySettings(db:LedgerDatabase,group:EditingGroup):EditingDeliverySettings{
  return db.transaction(()=>{
    const members=db.prepare(`SELECT id,name FROM users WHERE group_id=? AND demo=? AND status='active' ORDER BY name,id`)
      .all(group.id,group.demo) as EditingDeliverySettings['members'];
    return {...readDelivery(db,group.id),members};
  })();
}

export function changeDelivery(db:LedgerDatabase,group:EditingGroup,change:z.infer<typeof deliveryChange>){
  return db.transaction(()=>{
    db.prepare('INSERT INTO editing_dist_delivery(group_id) VALUES(?) ON CONFLICT DO NOTHING').run(group.id);
    if('default' in change){
      db.prepare(`UPDATE editing_dist_delivery SET default_mode=?,revision=revision+1
        WHERE group_id=? AND default_mode<>?`).run(change.default,group.id,change.default);
    }else{
      if(!db.prepare("SELECT 1 FROM users WHERE id=? AND group_id=? AND demo=? AND status='active'").get(change.senderId,group.id,group.demo))
        throw new ApiError(400,'EDITING_SENDER_NOT_IN_GROUP','请选择本组在用的组员');
      if(change.mode===null){
        db.prepare('DELETE FROM editing_dist_delivery_senders WHERE group_id=? AND sender_id=?').run(group.id,change.senderId);
      }else{
        db.prepare(`INSERT INTO editing_dist_delivery_senders(group_id,sender_id,mode) VALUES(?,?,?)
          ON CONFLICT(group_id,sender_id) DO UPDATE SET mode=excluded.mode WHERE mode<>excluded.mode`).run(group.id,change.senderId,change.mode);
      }
    }
    return deliverySettings(db,group);
  }).immediate();
}

const filePath='/api/editing/dist/delivery';
const downloadQuery=z.object({
  groupId,revision:z.coerce.number().int().nonnegative(),at:z.coerce.number().int().nonnegative(),
  sha256:z.string().regex(/^[a-f0-9]{64}$/),sig:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
type Download=Omit<z.infer<typeof downloadQuery>,'sig'>;
function signature(secret:string,{groupId,revision,at,sha256}:Download){
  return createHmac('sha256',secret).update(JSON.stringify([filePath,groupId,revision,at,sha256])).digest('hex');
}
function document(db:LedgerDatabase,id:string){
  const {rule,revision}=db.transaction(()=>readDelivery(db,id))();
  const json=JSON.stringify(rule);
  return {json,revision,sha256:createHash('sha256').update(json).digest('hex')};
}
export function deliveryFile(db:LedgerDatabase,id:string,origin:string,secret:string,at:number){
  const {json,revision,sha256}=document(db,id);
  const url=new URL(filePath,origin);
  const sig=signature(secret,{groupId:id,revision,at,sha256});
  url.search=new URLSearchParams({groupId:id,revision:String(revision),at:String(at),sha256,sig}).toString();
  return {revision,file:{path:'delivery.json',sha256,bytes:Buffer.byteLength(json),url:url.href}};
}
export function downloadDelivery(db:LedgerDatabase,secret:string,query:unknown,now:number){
  const ticket=downloadQuery.parse(query);
  if(!timingSafeEqual(Buffer.from(ticket.sig,'hex'),Buffer.from(signature(secret,ticket),'hex')))
    throw new ApiError(403,'EDITING_DELIVERY_FORBIDDEN','交付规则下载地址无效');
  const changed=()=>new ApiError(409,'EDITING_STATE_CHANGED','请重新读取剪辑状态后下载交付规则');
  if(ticket.at>now||ticket.at+downloadLifetime<=now)throw changed();
  if(!db.prepare('SELECT 1 FROM groups WHERE id=?').get(ticket.groupId))throw changed();
  const {json,sha256,revision}=document(db,ticket.groupId);
  if(sha256!==ticket.sha256||revision!==ticket.revision)throw changed();
  return json;
}
