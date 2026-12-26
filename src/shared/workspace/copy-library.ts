export const COPY_LIBRARY_FREQUENT_USES = 15;
export type CopySort = 'talents' | 'plays' | 'recent';
export type CopyTier = 'own' | 'company' | 'benchmark';
export interface CopyTalent {id:string;name:string;avatarUrl:string;avatarCropped:boolean}
export interface CopyCategory {name:string;count:number;products:string[]}
export interface CopyCard {
  id:string;kind:'ours'|'benchmark';product:string;preview:string;recent:number;
  uses:number;talentIds:string[];plays:number|null;
  author?:string;platform?:string;likes?:number|null;shares?:number|null;
}
export interface CopyPage {items:CopyCard[];total:number;nextCursor:number|null}
export interface CopyLibraryView {
  talents:CopyTalent[];categories:CopyCategory[];totalOurs:number;talentId:string;category:string;product:string;
  tiers:Record<CopyTier,CopyPage>;
}
export interface CopyDetail {text:string;accounts:{talent:string;names:string[]}[];rewriteProduct?:string}
export interface CopyRewrite {cards:{label:string;text:string}[];product:string}
