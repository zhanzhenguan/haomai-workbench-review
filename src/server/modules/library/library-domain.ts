import type {LedgerDatabase} from '../../db.js';
import {ApiError,type UserRow} from '../../auth/auth.js';

export type LibraryRow=Record<string,any>;
export const imageKinds=['front','back','detail'] as const;
export function libraryProduct(db:LedgerDatabase,value:string,demo:number,byId=false):LibraryRow|undefined{
 return db.prepare(`SELECT p.* FROM library_products p WHERE p.deleted_at IS NULL AND p.demo=? AND ${byId?'p.id=?':'(p.name=? OR EXISTS(SELECT 1 FROM library_product_aliases a WHERE a.product_id=p.id AND a.alias=?))'}`).get(...(byId?[demo,value]:[demo,value,value])) as LibraryRow|undefined;
}
export function libraryTalent(db:LedgerDatabase,id:string,demo:number){
 const t=db.prepare('SELECT * FROM library_talents WHERE id=? AND demo=? AND deleted_at IS NULL').get(id,demo) as LibraryRow|undefined;
 if(!t)throw new ApiError(404,'LIBRARY_TALENT_MISSING','角色库里没有这个达人');return t;
}
export function libraryOutfit(db:LedgerDatabase,id:string,talentId:string){
 const o=db.prepare('SELECT * FROM library_outfits WHERE id=? AND talent_id=? AND deleted_at IS NULL').get(id,talentId) as LibraryRow|undefined;
 if(!o)throw new ApiError(400,'LIBRARY_OUTFIT_MISMATCH','这套衣服不属于选中的达人');return o;
}
export function requireLibraryProduct(db:LedgerDatabase,id:string,demo:number){
 const p=libraryProduct(db,id,demo,true);if(!p)throw new ApiError(404,'LIBRARY_PRODUCT_MISSING','产品库里没有这个产品，请组长先加');return p;
}
export function approvedImages(db:LedgerDatabase,productId:string){return db.prepare('SELECT * FROM library_product_images WHERE product_id=? AND uploaded_at IS NOT NULL ORDER BY kind').all(productId) as LibraryRow[];}
export function libraryManager(u:UserRow){if(!['admin','leader'].includes(u.role))throw new ApiError(403,'LIBRARY_READ_ONLY','请让组长或管理员修改库资料');}
export function libraryAdmin(u:UserRow){if(u.role!=='admin')throw new ApiError(403,'LIBRARY_ADMIN_ONLY','删除只有管理员能做');}

/** Task references are fixed at creation. Refresh URLs without silently using later replacements. */
export function taskLibrary(db:LedgerDatabase,input:LibraryRow,link:(key:string)=>string){
 const snapshot=input.librarySnapshot;if(!snapshot)return undefined;
 return {
  product:snapshot.product?{id:snapshot.product.id,name:snapshot.product.name,brand:'',facts:input.facts||[],price:snapshot.product.price??null,images:snapshot.product.images.map((i:LibraryRow)=>({kind:i.kind,url:link(i.objectKey),bytes:i.bytes}))}:null,
  talent:snapshot.talent?{id:snapshot.talent.id,name:snapshot.talent.name,outfit:snapshot.talent.outfit?{id:snapshot.talent.outfit.id,name:snapshot.talent.outfit.name,url:link(snapshot.talent.outfit.objectKey)}:null,
   voice:snapshot.talent.voice?{url:link(snapshot.talent.voice.objectKey),seconds:snapshot.talent.voice.seconds}:null}:null,
 };
}
export function librarySnapshot(db:LedgerDatabase,p:LibraryRow|undefined,t:LibraryRow|undefined,o:LibraryRow|undefined,facts:string[]=[]){
 return {product:p?{id:p.id,name:p.name,brand:'',facts,price:p.price_cents==null?null:p.price_cents/100,images:approvedImages(db,p.id).map(i=>({kind:i.kind,objectKey:i.object_key,bytes:i.bytes}))}:null,
  talent:t?{id:t.id,name:t.name,outfit:o?.image_key?{id:o.id,name:o.name,objectKey:o.image_key}:null,voice:t.voice_key?{objectKey:t.voice_key,seconds:t.voice_seconds}:null}:null};
}
