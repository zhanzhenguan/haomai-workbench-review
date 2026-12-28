export interface CloneSource {type:'benchmark'|'video'|'job';id:string}
export interface CloneStrip {url:string;width:number;height:number;cellWidth:number;cellHeight:number;columns:number;frames:{index:number;startSec:number;endSec:number;atSec:number;x:number;y:number}[]}
export interface ClonePrepared {token:string;title:string;coverUrl:string;videoUrl?:string;videoOffsetSec?:number;duration:number;phase?:'cover'|'preview'|'ready';ready?:boolean;sourceRange?:{startSec:number;endSec:number}|null;strip?:CloneStrip;lines:{sourceLine:number;text:string;start:number;end:number;frameUrl:string}[]}
export type ClonePreview=ClonePrepared;
export interface CloneProduct {ready:boolean;images:string[];product:import('../../lib/company-library-api').LibraryProduct;missing:import('../../lib/company-library-api').ImageKind[];pending:number;slots:{kind:import('../../lib/company-library-api').ImageKind;url:string|null;status:'approved'|'pending'|'missing'}[];upload?:{id:string;status:'pending'|'approved'}}
export interface CloneBridge {
 prepare(input:{source:CloneSource;rewrite:boolean;sourceRange?:{startSec:number;endSec:number}|null;phase?:'cover'|'preview'|'ready'}):Promise<ClonePrepared>;
 product(input:{productId?:string;product?:string;upload?:{kind:import('../../lib/company-library-api').ImageKind;file:File};files?:File[]}):Promise<CloneProduct>;
 submit(input:any):Promise<{jobs:any[]}>;
 refresh(input:{visible:boolean;jobIds?:string[]}):Promise<{registered:string[];active:number;items?:any[];listFetchedAt?:number}>;
}
export function cloneLibraryHost():CloneBridge|undefined {const bridge=typeof window==='undefined'?undefined:(window.haomaiBridge as any);return bridge?.capabilities?.cloneLibrary===1?bridge.clone:undefined;}
