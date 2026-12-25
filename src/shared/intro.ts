import {z} from 'zod';

export const fixedIntroEvidence=z.object({included:z.boolean(),styleVersion:z.number().int().nonnegative().safe()}).strict();

// 11-17：1.2.32 只带 A2E 修复先推；带“发布时拼开头”的好麦是 1.2.33。
export const INTRO_MIN_VERSION = '1.2.33';
export const INTRO_MAX_BYTES = 2 * 1024 ** 3;
export const INTRO_ACCOUNT_HEAVY = 3;
export const INTRO_TODAY_HEAVY = 8;
export const WORKSPACE_INTRO_BATCH_SIZE = 20;
export const INTRO_ERRORS = {intro_missing:'开头文件不在了',disk_full:'磁盘满了',intro_splice_failed:'开头拼不上',intro_talent_mismatch:'开头和片子达人对不上'} as const;
export type IntroError = keyof typeof INTRO_ERRORS;
export type IntroKind = 'general' | 'talent';
export interface IntroTalent {id:string;name:string;avatarUrl:string|null}
export function introError(code:unknown):code is IntroError { return typeof code==='string' && Object.hasOwn(INTRO_ERRORS,code); }
export function supportsIntro(version:unknown) {
  const match=typeof version==='string' && /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/u.exec(version);
  if(!match)return false;
  const parts=match.slice(1).map(Number),minimum=INTRO_MIN_VERSION.split('.').map(Number);
  for(let i=0;i<3;i++)if(parts[i]!==minimum[i])return parts[i]>minimum[i];
  // 11-18：1.2.33 的测试版（1.2.33-rc.N）也要能真测开头库；同事只装正式版，测试版只在整合机上。
  return true;
}
export interface Intro {
  id:string;name:string;product:string;productGuessed?:boolean;legacyProduct?:boolean;groupId:string;uploadedBy:string;uploadedName:string;createdAt:number;
  kind:IntroKind;talentId:string|null;talentName:string|null;talentAvatarUrl:string|null;talentGuessed?:boolean;
  bytes:number;sha256:string;durationMs:number;width:number;height:number;url:string|null;coverUrl:string|null;
  totalUses:number;todayUses:number;accountUses:number;heavy:boolean;deletedAt:number|null;deletedName:string|null;
}
export interface IntroContext {
  videoId:string;talentId:string|null;talent:IntroTalent|null;product:string;choices?:Intro[];
  fixedIntro:boolean;fixedIntroKnown?:boolean;selected:Intro|null;suggestion:Intro|null;explicit:boolean;
  selectionInvalid?:boolean;override?:Intro|null;
  failure:{code:string;introId:string|null;publicationId:string;name:string|null;message?:string}|null;
}
export type IntroContextResult = IntroContext | {videoId:string;error:{code:string;message:string}};
export interface WorkspaceIntroData {
  enabled:boolean;groups?:{id:string;name:string}[];items:IntroContextResult[];
}
export interface IntroLibraryData {
  items:Intro[];deleted:Intro[];groups:{id:string;name:string;count:number}[];
  people:{id:string;name:string;groupId:string;teamLead:boolean;teamLeadId:string|null;count:number}[];
  products:string[];ownGroupId:string|null;
}
