import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import { ApiError, DAY } from "../../auth/auth.js";
import { z } from "zod";

export const RELAY_BASE = "https://api.apimart.ai/v1";
export const DEFAULT_SPH = "https://sph-extractor.example.com/api/fetch_video_profile";
const KEY = "ai-settings-v1";
type Cipher = { iv: string; tag: string; data: string };
export interface StoredAiSettings {
  key?: Cipher; keyTail: string; model: string; transcribeModel: string; dailyLimit: number;
  revision: string; testedRevision: string; testMs?: number;
  sph: { url: string; token?: Cipher; tokenTail: string; revision: string; testedRevision: string; testMs?: number };
}
const modelName = z.string().trim().min(1).max(150).regex(/^[A-Za-z0-9._:/-]+$/);
const secret = z.string().trim().min(8).max(4096).refine(s => !/[\u0000-\u001f\u007f]/.test(s), "钥匙或口令格式不对");
export const settingsInput = z.object({
  key: secret.optional(), model: modelName.optional(), transcribeModel: modelName.optional(),
  dailyLimit: z.number().int().min(1).max(100000).optional(),
  sph: z.object({url:z.string().max(2048).optional(),token:secret.optional()}).strict().optional(),
}).strict();
export const beijingDay = (at: number) => Math.floor((at + 8 * 3600000) / DAY) * DAY - 8 * 3600000;
export function beijingMonth(at: number) {
  const d = new Date(at + 8 * 3600000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 8 * 3600000;
}
export function publicHttps(value: string) {
  let u: URL;
  try { u = new URL(value); } catch { throw new ApiError(400,"BAD_URL","地址要是完整的 https 地址"); }
  const h = u.hostname.toLowerCase();
  if(u.protocol!=="https:" || u.username || u.password || u.port && u.port!=="443" || u.hash ||
    !h.includes(".") || /^(?:localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h) ||
    h.includes(":") || /^\d+(?:\.\d+){3}$/.test(h) || /\.(?:local|localhost|internal)$/.test(h))
    throw new ApiError(400,"BAD_URL","解析地址要用公开的 https 地址");
  return u;
}
export class AiSettingsStore {
  constructor(readonly db: LedgerDatabase, readonly config: Config, readonly now:()=>number) {}
  read(): StoredAiSettings {
    const r = this.db.prepare("SELECT value_json FROM settings WHERE key=?").get(KEY) as any;
    return r ? JSON.parse(r.value_json) : {keyTail:"",model:"gemini-3.8-flash",transcribeModel:"whisper-1",dailyLimit:200,revision:"initial",testedRevision:"",sph:{url:DEFAULT_SPH,tokenTail:"",revision:"initial",testedRevision:""}};
  }
  private key() {
    const s=this.config.settingsKey;
    if(!s) throw new ApiError(503,"SETTINGS_KEY_REQUIRED","请管理员先在服务器配置设置加密密钥");
    const key=Buffer.from(s,/^[a-fA-F0-9]{64}$/.test(s)?"hex":"base64");
    if(key.length!==32) throw new ApiError(503,"SETTINGS_KEY_INVALID","服务器设置加密密钥格式不对，请找管理员");
    return key;
  }
  private encrypt(value:string,field:string): Cipher {
    const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",this.key(),iv);
    c.setAAD(Buffer.from(KEY+":"+field));
    const data=Buffer.concat([c.update(value,"utf8"),c.final()]);
    return {iv:iv.toString("base64"),tag:c.getAuthTag().toString("base64"),data:data.toString("base64")};
  }
  secret(field:"key"|"sph"): string {
    const r=this.read(), box=field==="key"?r.key:r.sph.token;
    if(!box) throw new ApiError(503,"AI_NOT_CONFIGURED",field==="key"?"还没贴听写和读图的钥匙，请找管理员":"视频号这条暂时拿不到，过一会儿再试");
    try {
      const d=createDecipheriv("aes-256-gcm",this.key(),Buffer.from(box.iv,"base64"));
      d.setAAD(Buffer.from(KEY+":"+field));d.setAuthTag(Buffer.from(box.tag,"base64"));
      return Buffer.concat([d.update(Buffer.from(box.data,"base64")),d.final()]).toString("utf8");
    } catch { throw new ApiError(503,"SETTINGS_UNREADABLE","服务器暂时读不了已保存的设置，请找管理员检查加密密钥"); }
  }
  private write(value:StoredAiSettings) {
    this.db.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(KEY,JSON.stringify(value),this.now());
  }
  update(value:unknown) {
    const i=settingsInput.parse(value);
    this.db.transaction(()=>{
      const r=this.read();
      if(i.key!==undefined){r.key=this.encrypt(i.key,"key");r.keyTail=i.key.slice(-4);r.revision=randomUUID();r.testedRevision="";}
      if(i.model!==undefined && i.model!==r.model){r.model=i.model;r.revision=randomUUID();r.testedRevision="";}
      if(i.transcribeModel!==undefined && i.transcribeModel!==r.transcribeModel){r.transcribeModel=i.transcribeModel;r.revision=randomUUID();r.testedRevision="";}
      if(i.dailyLimit!==undefined)r.dailyLimit=i.dailyLimit;
      if(i.sph?.url!==undefined){const url=publicHttps(i.sph.url).toString();if(url!==r.sph.url){r.sph.url=url;r.sph.revision=randomUUID();r.sph.testedRevision="";}}
      if(i.sph?.token!==undefined){r.sph.token=this.encrypt(i.sph.token,"sph");r.sph.tokenTail=i.sph.token.slice(-4);r.sph.revision=randomUUID();r.sph.testedRevision="";}
      this.write(r);
    })();
    return this.public();
  }
  tested(kind:"model"|"sph",revision:string,ok:boolean,ms:number) {
    this.db.transaction(()=>{const r=this.read(), current=kind==="model"?r:r.sph;
      if(current.revision!==revision)throw new ApiError(409,"SETTINGS_CHANGED","设置刚换过，请再试一下");
      current.testedRevision=ok?revision:"";current.testMs=ms;this.write(r);
    })();
  }
  ready() { const r=this.read();return this.config.modelProvider!=="mock" && !!r.key && r.testedRevision===r.revision; }
  public() {
    const r=this.read(),day=beijingDay(this.now()),month=beijingMonth(this.now());
    const count=(since:number)=> (this.db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE started_at>=?").get(since) as any).n as number;
    const top=this.db.prepare("SELECT u.name,COUNT(*) count FROM ai_usage a JOIN users u ON u.id=a.user_id WHERE a.started_at>=? GROUP BY u.id ORDER BY count DESC,u.id LIMIT 1").get(day) || null;
    return {relayBase:RELAY_BASE,providerMode:this.config.modelProvider,keySet:!!r.key,keyTail:r.keyTail,model:r.model,transcribeModel:r.transcribeModel,dailyLimit:r.dailyLimit,modelTested:!!r.key&&r.testedRevision===r.revision,modelTestMs:r.testMs||0,usageToday:count(day),usageMonth:count(month),usageTop:top,sph:{url:r.sph.url,tokenSet:!!r.sph.token,tokenTail:r.sph.tokenTail,tested:!!r.sph.token&&r.sph.testedRevision===r.sph.revision,testMs:r.sph.testMs||0,usageToday:(this.db.prepare("SELECT COUNT(*) n FROM sph_usage WHERE started_at>=?").get(day) as any).n}};
  }
  reserve(userId:string,action:string,model:string,quotaExempt=false) {
    return this.db.transaction(()=>{const n=(this.db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE user_id=? AND started_at>=? AND action NOT IN ('后台品类','后台节日')").get(userId,beijingDay(this.now())) as any).n;
      if(!quotaExempt&&n>=this.read().dailyLimit)throw new ApiError(429,"AI_DAILY_LIMIT","今天用得太多了，明天再来，或者找组长");
      const id=randomUUID();this.db.prepare("INSERT INTO ai_usage(id,user_id,action,model,started_at) VALUES(?,?,?,?,?)").run(id,userId,action,model,this.now());return id;
    })();
  }
  finish(id:string,ms:number,ok:boolean) {this.db.prepare("UPDATE ai_usage SET elapsed_ms=?,success=?,finished=1 WHERE id=?").run(Math.max(0,Math.round(ms)),ok?1:0,id);}
}
