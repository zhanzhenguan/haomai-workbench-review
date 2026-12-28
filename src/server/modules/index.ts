// 领域模块集中装配清单：调用顺序、依赖创建时机、传参与重构前 app.ts 注册区逐项等价。
import { resolve } from "node:path";
import type { ServerModule } from "../context.js";
import type { RelayFetch } from "./ai/ai-client.js";
import { videoPreviewEnabled } from "../infra/config.js";
import { DeviceDiagnosticQueue } from "./ops/ops-device-diagnostic-queue.js";
import { AiSettingsStore } from "./ai/ai-settings.js";
import { RelayClient } from "./ai/ai-client.js";
import { registerAvatars } from "./media/media-avatar-routes.js";
import { registerIngest } from "./ingest/ingest-routes.js";
import { registerDashboard } from "./dashboard/dashboard-routes.js";
import { registerBacklog } from "./review/review-backlog-routes.js";
import { registerTeam } from "./staff/staff-team-routes.js";
import { registerHotSettings } from "./hot/hot-settings-routes.js";
import { registerVideoData, registerRiseSettings } from "./video/video-data-routes.js";
import { registerDeviceDiagnostics } from "./ops/ops-device-diagnostics-routes.js";
import { registerDeviceLogPulls } from "./ops/ops-device-log-pulls-routes.js";
import { registerManage } from "./library/library-manage-routes.js";
import { registerLauncher } from "./launcher/launcher-routes.js";
import { registerAiRoutes } from "./ai/ai-routes.js";
import { registerCoverRoutes } from "./media/media-cover-routes.js";
import { registerMobilePublish } from "./publish/publish-mobile-publish-routes.js";
import { registerWorkspace } from "./workspace/workspace-workspace.js";
import { registerMake } from "./producer/producer-make-routes.js";
import { registerProducerJobs } from "./producer/producer-jobs-routes.js";
import { registerAd } from "./ads/ads-ad-routes.js";
import { registerLibrary } from "./library/library-routes.js";
import { registerIntros } from "./intro/intro-routes.js";
import { registerBenchmarks } from "./benchmark/benchmark-routes.js";
import { registerCopyLibrary } from "./library/library-copy-library-routes.js";
import { registerQihao } from "./qihao/qihao-routes.js";

export function createServerModules(options: {
  relayFetch?: RelayFetch;
  relayTimeoutMs?: number;
}): ServerModule[] {
  return [
    // ── 账户 / 头像 ──
    { name: "accounts", register(app, ctx) {
      registerAvatars(app, ctx.db, ctx.config, ctx.auth);
    } },
    // ── 设备诊断 / 数据接入 ──
    { name: "ingest", register(app, ctx) {
      ctx.diagnostics = new DeviceDiagnosticQueue(ctx.db.memory ? ':memory:' : resolve(ctx.config.dataDir,'device-diagnostics.sqlite'));
      registerIngest(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.diagnostics);
    } },
    // ── 看板 / 待办 / 团队 / 热点 / 视频数据 ──
    { name: "dashboard", register(app, ctx) {
      registerDashboard(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.dashboardWorkers);
    } },
    { name: "backlog", register(app, ctx) {
      registerBacklog(app, ctx.db, ctx.now, ctx.auth, ctx.admin, ctx.config);
    } },
    { name: "team", register(app, ctx) {
      registerTeam(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.dashboardWorkers);
    } },
    { name: "hot", register(app, ctx) {
      registerHotSettings(app, ctx.db, ctx.now, ctx.admin);
    } },
    { name: "video-data", register(app, ctx) {
      registerVideoData(app, ctx.db, ctx.now, ctx.auth, actor => videoPreviewEnabled(ctx.config, actor.phone), ctx.signImage);
    } },
    // ── 设备诊断与日志回传 ──
    { name: "device", register(app, ctx) {
      registerDeviceDiagnostics(app, ctx.db, ctx.diagnostics, ctx.now, ctx.systemAuth, ctx.config.minClientVersion);
      registerDeviceLogPulls(app, ctx.db, resolve(ctx.config.dataDir,'device-log-pulls'), ctx.now, ctx.systemAuth, ctx.config);
    } },
    // ── 管理 / 启动器 / 曝光设置 / AI 与封面 ──
    { name: "manage", register(app, ctx) {
      registerManage(app, ctx.db, ctx.now, ctx.auth, ctx.signImage);
    } },
    { name: "launcher", register(app, ctx) {
      registerLauncher(app, ctx.db, ctx.config, ctx.now, ctx.auth);
    } },
    { name: "rise", register(app, ctx) {
      registerRiseSettings(app, ctx.db, ctx.now, ctx.admin);
    } },
    { name: "ai", register(app, ctx) {
      const aiSettings = new AiSettingsStore(ctx.db, ctx.config, ctx.now);
      ctx.relayClient = new RelayClient(aiSettings, options.relayFetch, options.relayTimeoutMs);
      registerAiRoutes(app, aiSettings, ctx.relayClient, ctx.auth, ctx.admin);
      registerCoverRoutes(app, ctx.db, ctx.config, ctx.now, ctx.auth);
    } },
    // ── 发布 / 工作台 / 制作 / 投放 / 素材库 ──
    { name: "publish", register(app, ctx) {
      registerMobilePublish(app, ctx.db, ctx.config, ctx.now, ctx.auth);
    } },
    { name: "workspace", register(app, ctx) {
      registerWorkspace(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.relayClient);
    } },
    { name: "making", register(app, ctx) {
      registerMake(app, ctx.db, ctx.now, ctx.auth, ctx.relayClient);
    } },
    { name: "producer", register(app, ctx) {
      registerProducerJobs(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.admin);
    } },
    { name: "ads", register(app, ctx) {
      registerAd(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.admin);
    } },
    { name: "library", register(app, ctx) {
      registerLibrary(app, ctx.db, ctx.config, ctx.now, ctx.auth);
    } },
    // ── 检索 / 人员 / 发布日历 / 单点登录 ──
    { name: "search", async register(app, ctx) {
      await app.register(import("./search/search-routes.js"), { db: ctx.db, auth: ctx.auth });
    } },
    { name: "staff", async register(app, ctx) {
      await app.register(import("./staff/staff-routes.js"), { db: ctx.db, config: ctx.config, now: ctx.now, auth: ctx.systemAuth });
    } },
    { name: "publish-calendar", async register(app, ctx) {
      await app.register(import("./publish/publish-calendar-routes.js"), { db: ctx.db, now: ctx.now, auth: ctx.systemAuth });
    } },
    { name: "sso", async register(app, ctx) {
      await app.register(import("../auth/lite-sso.js"), { db: ctx.db, config: ctx.config, now: ctx.now, auth: ctx.admin });
    } },
    // ── 片头 / 对标 / 复刻 ──
    { name: "intro", register(app, ctx) {
      registerIntros(app, ctx.db, ctx.config, ctx.now, ctx.auth);
    } },
    { name: "benchmark", register(app, ctx) {
      registerBenchmarks(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.admin, ctx.relayClient);
    } },
    { name: "qihao", register(app, ctx) {
      ctx.copyLibrary = registerCopyLibrary(app, ctx.db, ctx.config, ctx.now, ctx.auth, ctx.relayClient);
      registerQihao(app, ctx.db, ctx.now, ctx.auth, ctx.signImage, ctx.config.videoStorage, ctx.copyLibrary, ctx.config.qihaoDouyin);
    } },
  ];
}
