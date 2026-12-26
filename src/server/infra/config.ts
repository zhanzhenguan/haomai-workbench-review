import { resolve } from "node:path";

export const DEFAULT_LITE_ADMIN_ORIGIN = "https://lite.example.com";
export interface VideoStorage {
  cosOrigin: string;
  secretId: string;
  secretKey: string;
  cdnOrigin: string;
  cdnKey: string;
  /** 播放走哪条路：cdn = 签名 CDN 链接；cos = 存储桶 1 小时签名直链（CDN 没开私有桶回源时用）。 */
  playVia?: "cdn" | "cos";
}
/** 内部工作流专用的独立对象存储桶（WORKFLOW_COS_*），与 VIDEO_COS_* 完全独立。 */
export interface WorkflowStorage {
  bucket: string;
  region: string;
  cosOrigin: string;
  secretId: string;
  secretKey: string;
  /** 开放给哪些组：组编号（g2）或 *；空数组＝桶配好了但谁也不开放。 */
  groups: string[];
  /** 两项都填才走 CDN；不填就用 COS 私有签名直链。 */
  cdnOrigin?: string;
  cdnKey?: string;
}
export interface Config {
  videoStorage?: VideoStorage;
  workflowStorage?: WorkflowStorage;
  /** WORKFLOW_COS_ENABLED=1 但填得不对时的原因（只点名字段，不带值）；启动日志里提醒，功能保持关闭。 */
  workflowStorageProblem?: string;
  qihaoDouyin?: boolean;
  videoPreviewOnlyUsers?: string[];
  dataDir: string;
  sessionSecret: string;
  liteSsoSecret?: string;
  liteAdminOrigin?: string;
  publicOrigin?: string;
  cookieSecure: boolean;
  production: boolean;
  host: string;
  port: number;
  trustProxy: string[] | false;
  minClientVersion: string;
  enableVideoDownload: boolean;
  enableVideoReport: boolean;
  digitalHumanUsers: string[];
  stuckHours: number;
  readyHours: number;
  idleDays: number;
  editorOfflineMinutes: number;
  lowRateDays: number;
  modelProvider: "mock" | "auto";
  settingsKey?: string;
  backupEnabled: boolean;
}
/** 默认关闭。填错时保持关闭并说清是哪一项，不让一个附加功能的笔误拖垮整个网站启动。 */
export function readWorkflowStorage(env: NodeJS.ProcessEnv): Pick<Config, "workflowStorage" | "workflowStorageProblem"> {
  if (env.WORKFLOW_COS_ENABLED?.trim() !== "1") return {};
  const read = (key: string) => env[key]?.trim() || "";
  const bucket = read("WORKFLOW_COS_BUCKET"), region = read("WORKFLOW_COS_REGION");
  const secretId = read("WORKFLOW_COS_SECRET_ID"), secretKey = read("WORKFLOW_COS_SECRET_KEY");
  const cdnOrigin = read("WORKFLOW_COS_CDN_ORIGIN"), cdnKey = read("WORKFLOW_COS_CDN_KEY");
  const groups = [...new Set(read("WORKFLOW_COS_GROUPS").split(",").map(v => v.trim()).filter(Boolean))];
  const bad: string[] = [];
  if (!/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?-\d{5,20}$/.test(bucket)) bad.push("WORKFLOW_COS_BUCKET（要写成 桶名-APPID）");
  if (!/^(?:ap|na|sa|eu|me|af)-[a-z]+(?:-[a-z0-9]+){0,2}$/.test(region)) bad.push("WORKFLOW_COS_REGION（如 ap-nanjing）");
  if (!secretId) bad.push("WORKFLOW_COS_SECRET_ID");
  if (!secretKey) bad.push("WORKFLOW_COS_SECRET_KEY");
  if (!groups.every(group => group === "*" || /^[A-Za-z0-9_-]{1,64}$/.test(group))) bad.push("WORKFLOW_COS_GROUPS（组编号用逗号隔开，或写 *）");
  if (!!cdnOrigin !== !!cdnKey) bad.push("WORKFLOW_COS_CDN_ORIGIN 和 WORKFLOW_COS_CDN_KEY（要么都填，要么都不填）");
  else if (cdnOrigin && !(cdnOrigin.startsWith("https://") && URL.parse(cdnOrigin)?.origin === cdnOrigin))
    bad.push("WORKFLOW_COS_CDN_ORIGIN（只写 https 协议和域名）");
  if (bad.length) return {workflowStorageProblem: "WORKFLOW_COS_ENABLED=1，但这些没填对，云审片保持关闭：" + bad.join("、")};
  return {workflowStorage: {bucket, region, cosOrigin: `https://${bucket}.cos.${region}.myqcloud.com`, secretId, secretKey, groups,
    ...(cdnOrigin ? {cdnOrigin, cdnKey} : {})}};
}
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32)
    throw new Error("请在 .env 中设置至少 32 字符的随机 SESSION_SECRET");
  const liteSsoSecret = env.LITE_SSO_SECRET || undefined;
  if (liteSsoSecret !== undefined && liteSsoSecret.length < 32)
    throw new Error("请在 .env 中设置至少 32 字符的随机 LITE_SSO_SECRET");
  const production = env.NODE_ENV === "production";
  const liteAdminOrigin = env.LITE_ADMIN_ORIGIN || DEFAULT_LITE_ADMIN_ORIGIN;
  const liteAdminUrl = URL.parse(liteAdminOrigin);
  if (liteAdminUrl?.origin !== liteAdminOrigin || !["https:", "http:"].includes(liteAdminUrl.protocol))
    throw new Error("LITE_ADMIN_ORIGIN 只能包含 HTTP 或 HTTPS 协议、域名和端口");
  if (production && liteAdminUrl.protocol !== "https:")
    throw new Error("生产环境 LITE_ADMIN_ORIGIN 必须是 https 地址");
  if (production && env.COOKIE_SECURE === "false")
    throw new Error("生产环境必须开启 Secure cookie");
  if (
    production &&
    (!env.PUBLIC_ORIGIN || !env.PUBLIC_ORIGIN.startsWith("https://"))
  )
    throw new Error("生产环境 PUBLIC_ORIGIN 必须是 https 地址");
  if (
    env.PUBLIC_ORIGIN &&
    new URL(env.PUBLIC_ORIGIN).origin !== env.PUBLIC_ORIGIN
  )
    throw new Error("PUBLIC_ORIGIN 只能包含协议、域名和端口");
  const positive = (key: string, fallback: number) => {
    const n = Number(env[key] || fallback);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${key} 必须是正数`);
    return n;
  };
  const lowRateDays = positive("LOW_RATE_DAYS", 3);
  if (!Number.isInteger(lowRateDays) || lowRateDays > 90)
    throw new Error("LOW_RATE_DAYS 必须是 1 到 90 的整数");
  if (env.MODEL_PROVIDER && !["mock", "auto"].includes(env.MODEL_PROVIDER))
    throw new Error("MODEL_PROVIDER 只能是 auto 或 mock");
  if (env.SETTINGS_KEY && !/^(?:[a-fA-F0-9]{64}|[A-Za-z0-9+/]{43}=)$/.test(env.SETTINGS_KEY))
    throw new Error("SETTINGS_KEY 必须是 32 字节随机密钥的 hex 或 base64");
  const {VIDEO_COS_SECRET_ID:id, VIDEO_COS_SECRET_KEY:key, VIDEO_COS_BUCKET:bucket,
    VIDEO_COS_REGION:region, VIDEO_CDN_ORIGIN:cdnOrigin, VIDEO_CDN_SIGN_KEY:cdnKey}=env;
  const videoStorage=id?.trim()&&key?.trim()&&bucket&&/^[a-z0-9][a-z0-9-]*-[0-9]+$/.test(bucket)&&
    region&&/^[a-z0-9-]+$/.test(region)&&cdnOrigin&&cdnOrigin.startsWith('https://')&&URL.parse(cdnOrigin)?.origin===cdnOrigin&&cdnKey?.trim()?
    {cosOrigin:'https://'+bucket+'.cos.'+region+'.myqcloud.com',secretId:id,secretKey:key,cdnOrigin,cdnKey,playVia:(env.VIDEO_PLAY_VIA==='cos'?'cos':'cdn') as 'cdn'|'cos'}:undefined;
  return {
    qihaoDouyin:env.QIHAO_DOUYIN_ENABLED==="1",
    videoStorage,
    ...readWorkflowStorage(env),
    videoPreviewOnlyUsers: [...new Set((env.VIDEO_PREVIEW_ONLY_USERS || '').split(',').map(value=>value.trim()).filter(Boolean))],
    dataDir: resolve(env.DATA_DIR || "./data"),
    sessionSecret: env.SESSION_SECRET,
    liteSsoSecret,
    liteAdminOrigin,
    publicOrigin: env.PUBLIC_ORIGIN,
    cookieSecure: env.COOKIE_SECURE !== "false",
    production,
    host: env.HOST || "127.0.0.1",
    port: positive("PORT", 8090),
    trustProxy: env.TRUST_PROXY
      ? env.TRUST_PROXY.split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : false,
    minClientVersion: env.MIN_CLIENT_VERSION || "0.2.24",
    enableVideoDownload: env.ENABLE_VIDEO_DOWNLOAD !== "false",
    enableVideoReport: env.ENABLE_VIDEO_REPORT !== "false",
    digitalHumanUsers: (env.DIGITAL_HUMAN_USERS || "").split(",").map(v=>v.trim()).filter(Boolean),
    stuckHours: positive("STUCK_HOURS", 4),
    readyHours: positive("READY_HOURS", 24),
    idleDays: positive("IDLE_DAYS", 3),
    editorOfflineMinutes: positive("EDITOR_OFFLINE_MINUTES", 60),
    lowRateDays,
    modelProvider: (env.MODEL_PROVIDER || "auto") as "auto" | "mock",
    settingsKey: env.SETTINGS_KEY,
    backupEnabled: env.BACKUP_ENABLED !== "false",
  };
}
export const digitalHumanEnabled = (config:Config,phone:string) =>
  config.digitalHumanUsers.includes("*") || config.digitalHumanUsers.includes(phone);

export const videoPreviewEnabled = (config:Config,phone:string) =>
  !!config.videoStorage && (!config.videoPreviewOnlyUsers?.length || config.videoPreviewOnlyUsers.includes(phone.trim()));
