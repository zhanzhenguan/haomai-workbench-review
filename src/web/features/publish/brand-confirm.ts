// 11-29 用户定：文稿牌子和产品对不上时，必须点“确认没错，接着交”才能交；点“回去改”就不交。
// 只在真对不上时弹；一次交多篇合成一个弹窗；同一篇（同产品、同正文）确认过就不再问（存在这台电脑上）。
import {copyBrandMismatch,copyBrandSentence} from '../../../shared/workspace/copy-brand-mismatch';

export interface BrandConfirmRow {label:string;product:string;text:string;sentence:string}
export interface BrandConfirm {rows:BrandConfirmRow[];proceed:()=>void}

const storageKey='haomai.brand-confirmed.v1';
const keyOf=(product:string,text:string)=>{
  // 正文可能很长，只存指纹（FNV-1a）。
  let h=0x811c9dc5;for(const ch of product+'\u0000'+text){h^=ch.codePointAt(0)!;h=Math.imul(h,0x01000193)>>>0;}
  return product+':'+text.length+':'+h.toString(36);
};
let confirmed:Set<string>|undefined;
function store(){
  if(confirmed)return confirmed;
  confirmed=new Set();
  try{const saved=JSON.parse(localStorage.getItem(storageKey)||'[]');if(Array.isArray(saved))for(const k of saved)if(typeof k==='string')confirmed.add(k);}catch{}
  return confirmed;
}
export const brandConfirmed=(product:string,text:string)=>store().has(keyOf(product,text));
export function markBrandConfirmed(rows:readonly {product:string;text:string}[]){
  const set=store();for(const r of rows)set.add(keyOf(r.product,r.text));
  try{localStorage.setItem(storageKey,JSON.stringify([...set].slice(-500)));}catch{}
}
/** 这几篇里牌子对不上、又还没确认过的 */
export function brandConfirmRows(items:readonly {label:string;product:string;text:string}[]):BrandConfirmRow[]{
  return items.flatMap(item=>{
    if(!item.product||!item.text||brandConfirmed(item.product,item.text))return [];
    const m=copyBrandMismatch(item.product,item.text);
    return m?[{...item,sentence:copyBrandSentence(item.product,m)}]:[];
  });
}
