import {timedBridge} from './perf';
import type {DigitalHumanBridge} from "../features/digital/digital-types";
import {MockDigitalBridge} from "../features/digital/mock-digital";
import type { FileReference } from "../../shared/workspace/workspace";
import {shareLinks,type ExtractApi,type ExtractJob} from "../../shared/extract";
import { fixtures } from "../generated/MockFixtures";
import { MockExtract } from "../features/digital/mock-extract";
import {MockVideoReadBridge} from '../hooks/video-read';
import type {NativeAiBridge} from '../../shared/native-ai';
import type {QihaoBridge} from '../../shared/core/qihao';
import type {ExportRecognition,ExportChoice} from '../../shared/editing/workflow';
import type { MakeBridge } from "../../shared/editing/make";
import { MakeMock } from "../features/make/MakeMock";
export interface NativeSession {
  token: string;
  deviceId: string;
  expiresAt?: number;
}
export interface LocalFile extends FileReference {
  exportMatched?: boolean;
  exportChoice?: ExportChoice;
  img?: string;
  video?: string;
  dur?: string;
  relativePath?: string;
}
export interface FolderSelection {
  name: string;
  path: string;
  folderRef?:string;
  files: LocalFile[];
  skipped: string[];
  unreadable?: {name:string;reason:string}[];
  skippedCounts?: {namedPublished:number;alreadyPublished:number};
}
export interface PublishProgress {
  videoId: string;
  status:
    | "sending"
    | "intro_splicing"
    | "scan"
    | "held"
    | "scheduled"
    | "published"
    | "failed"
    | "uncertain";
  publishedAt?: number;
  externalId?: string;
  notStarted?: boolean;
  message?: string;
  persisted?: boolean;
  eventId?: string;
  awaitingConfirmation?: boolean;
  runState?: PublishRunState;
  code?: 'stopped'|'intro_missing'|'disk_full'|'intro_splice_failed';
  introId?:string|null;
  stage?:string;
  progress?:number;
}
export type PublishRunState = 'running' | 'pausing' | 'paused' | 'stopping';
export interface LibraryState {path: string; source: 'local' | 'group' | 'legacy' | 'none'; error?: string}
export interface HaomaiBridge extends Partial<MakeBridge> {
  editDist?: import('./editing-dist-bridge').EditingBridge;
  localVideo?(input:{videoId:string}):Promise<{playable:true;url:string}|{playable:false;code:string;reason:string}>;
  downloadFolder?():Promise<{folderRef:string;path:string}|null>;
  openDownloadFolder?():Promise<{opened:true;path:string}|{opened:false;code:'DOWNLOAD_FOLDER_UNAVAILABLE'|'DOWNLOAD_FOLDER_OPEN_FAILED';reason:string}>;
  downloadVideos?(input:{items:{videoId:string;fileKey:string;suggestedName:string}[];folderRef?:string}):Promise<{
    folder:{folderRef:string;path:string}|null;cancelled:boolean;
    results:({videoId:string;fileKey:string}&({ok:true;path:string;code?:never;reason?:never}|{ok:false;code:string;reason:string;partialPath?:string}))[];
  }>;
    perf?: {take():Promise<unknown>;ready?():Promise<void>};
  capabilities?: {editingRecut?:1;openDownloadFolder?:1;localVideo?:1;downloadVideos?:1;unifiedNaming?: 1; publicationCapture?:1; publishControl?: 1; appearance?: 1; motion?: 1; library?: 1; activity?: 1; trafficDedup?: 1; dedupPacks?: 1; trafficRepost?: 1; folderProgress?: 1; folderExportMatch?: 1; stuckAlerts?:1; draftReimport?: 1; recycleMake?:1; shareDelete?:1; benchmarkPreview?:1; cloneResolution?:1};
  /** 1.2.21 (capabilities.activity === 1): busy while 好麦 hands in, imports, publishes or works on local files; reason is plain words. */
  activity?: {get(): Promise<{busy: boolean; reason?: string}>};
  appearance?: {get?():Promise<'system'|'light'|'dark'>; set(source:'system'|'light'|'dark'):Promise<void>};
  motion?: {get():Promise<'full'|'low'>; set(mode:'full'|'low'):Promise<void>};
  /** 11-04: the folder 好麦 hands videos to 「剪辑协作」 in. choose() resolves null when the person cancels. */
  library?: {get():Promise<LibraryState>; choose():Promise<LibraryState|null|void>; clear():Promise<LibraryState|void>};
  publishControl?(input: {action: 'pause' | 'resume' | 'stop'}): Promise<{runState: PublishRunState}>;
  editing?:{resubmit?(input:{videoId:string;copy?:string;requirements?:string;mode?:'recut';sourceTaskId?:string}):Promise<{fileKey:string;videoId:string;taskId:string}>;status(input:{videoIds:string[];includeBatch?:boolean}):Promise<{rows:{videoId:string;eligible:boolean;batchCount?:number}[]}>;withdraw(input:{videoId:string;batch?:boolean}):Promise<{withdrawnVideoIds:string[];refused:number;message:string}>;duplicates(input:{files:{fileKey:string}[];localOnly?:boolean}):Promise<{duplicates:{hash:string;name:string;at:number}[];count?:number;incomplete?:boolean;ownActive?:{fileKey:string;at:number;canWithdraw:boolean;taskId?:string;videoId?:string;state?:'queued'|'editing'|'completed'|'received'|'returned'|'failed'|'unknown'}[]}>};
  benchmark?:import('../../shared/workspace/benchmark').BenchmarkBridge;
  videoData?:import('../hooks/video-read').VideoReadBridge;
  commentSelection?:import('../../shared/publish/comment-selection').CommentSelectionBridge;
  recoverUnstarted?(input:{records:unknown[]}):Promise<{failed:unknown[]}>;
  drafts?:import('../../shared/publish/draft-storage').DraftStorageBridge;
  ai?:NativeAiBridge;
  digitalHuman?:DigitalHumanBridge;
  qihao?: QihaoBridge;
  extract?: ExtractApi;
  extractVerify?():Promise<void>;
  isMock?: boolean;
  getDevice?(): Promise<{
    deviceId: string;
    deviceName?: string;
    clientVersion: string;
  }>;
  getSession?(): Promise<NativeSession | null>;
  setSession?(value: NativeSession & { remember: boolean }): Promise<void>;
  clearSession?(): Promise<void>;
  selectFolder(input: {
    folderExportMatch?: true;
    purpose: "submit" | "publish" | "remix" | "dedup" | "download";
    maxDepth: 2;
    skipPublished: true;
    document?: unknown;
    droppedFiles?: File[];
    chooseFolder?: boolean;
  }): Promise<FolderSelection | null>;
  submit(input: {
    files: LocalFile[];
    requirements: string;
    document: unknown;
  }): Promise<{ acceptedFileKeys: string[]; contentHashes?:Record<string,string>; replacementVideoIds?:string[] }>;
  bindVideos?(input: {
    files: { fileKey: string; videoId: string }[];
    allowMissing?:boolean;
  }): Promise<void|{missingVideoIds:string[]}>;
  importDrafts(input: {
    items: any[];
    requireJianyingClosed: true;
    reimport?: true;
    naming?: {videoId:string;product:string;filename?:string;copy?:string;talent?:string}[];
  }): Promise<{ importedVideoIds: string[];failures?:{videoId:string;code?:string;message:string}[];launch?:{started:boolean;message:string} }>;
  exports?: {identify(input:{files:File[];videoId?:string}):Promise<ExportRecognition>;choose(input:{token:string;videoId:string}):Promise<ExportRecognition>;pending?():Promise<ExportChoice[]>};
  downloadVideo(input: {
    videoId: string;
    fileKey: string;
    folderRef: string;
    url?: string;
    suggestedName: string;
  }): Promise<{ path: string }>;
  publish(input: {
    job: any;
    onProgress: (event: PublishProgress) => Promise<void>;
  }): Promise<void>;
  readPublishedRecords?(input: {
    records: any[];
    now: number;
    includeUnverified?: true;
  }): Promise<
    { publicationId: string; externalId: string; publishedAt: number }[] |
    {reconciled: {publicationId: string; externalId: string; publishedAt: number}[];
      unverified: {publicationId: string; reason: string}[];checks?:{publicationId:string;complete:true;windowFrom:number;windowTo:number;checkedAt:number}[]}
  >;
  reopenLogin(input: { accountId: string }): Promise<void>;
  scanDone?(): Promise<void>;
  renameFolders(input: {
    folderRefs: string[];
    suffix: string;
  }): Promise<{ renamed: string[]; failed: string[] }>;
  extractHot?(input: {
    files?: File[];link?:string;
  }): Promise<{ text: string; product?: string;from?:"link"|"video"|"shots";platform?:"douyin"|"wechat";title?:string;author?:string;coverUrl?:string;coverId?:string;duration?:number }>;
  onEvent?(handler: (event: any) => void): () => void;
}
declare global {
  interface Window {
    haomaiBridge?: HaomaiBridge;
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
class MockBridge extends MakeMock implements HaomaiBridge { digitalHuman=new MockDigitalBridge();
  videoData=new MockVideoReadBridge();
  isMock = true;
  private listeners = new Set<(event: any) => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private submitted = new Map<string, LocalFile>();
  private scanResolve?: () => void;
  private folderSequence = 0;
  extract=new MockExtract(event=>{for(const listener of this.listeners)listener(event);});
  protected override makeChanged() {for (const listener of this.listeners) listener({type: "video_updated"});}
  async selectFolder(
    input: Parameters<HaomaiBridge["selectFolder"]>[0],
  ): Promise<FolderSelection> {
    if (["remix", "dedup", "download"].includes(input.purpose)) return this.makeFolderSelection(input);
    this.folderSequence++;
    if (input.purpose === "publish")
      return {
        name: fixtures.folder.name,
        path: "mock://" + fixtures.folder.name,
        skipped: fixtures.folder.skipped,
        files: fixtures.folder.files.map((f: any) => ({
          fileKey: "mock-publish:" + f.file,
          filename: f.file,
          folderRef: "mock://" + f.file,
          relativePath: f.file,
          product: "",
          copy: "",
          duration: 60,
          img: f.img,
          dur: f.dur,
          video: "/demo/视频/t14.mp4",
        })),
      };
    const one = !!input.document;
    const products = ["诺特兰德益生菌", "诺特兰德骨胶原", "修正Omega-3鱼油"];
    return {
      name: "原片与文案",
      path: "mock://原片与文案",
      skipped: [],
      files: products.slice(0, one ? 1 : 3).map((product, k) => ({
        fileKey: "mock-submit:" + this.folderSequence + ":" + k,
        filename: product + "原片.mp4",
        folderRef: "mock://原片与文案",
        product,
        duration: 62 + k * 6,
        copy:
          fixtures.items.find((i) => i.product === product && i.script)
            ?.script || "",
        img:
          fixtures.items.find((i) => i.product === product && i.img)?.img ||
          fixtures.items[k].img,
        dur: "1:" + String(2 + k * 6).padStart(2, "0"),
      })),
    };
  }
  async submit(input: Parameters<HaomaiBridge["submit"]>[0]) {
    await wait(250);
    input.files.forEach((f) => this.submitted.set(f.fileKey, f));
    return { acceptedFileKeys: input.files.map((f) => f.fileKey) };
  }
  async bindVideos({
    files,
  }: Parameters<NonNullable<HaomaiBridge["bindVideos"]>>[0]) {
    const ready = files
      .filter((f) => this.submitted.has(f.fileKey))
      .map((f) => ({
        ...f,
        cover:
          fixtures.items.find(
            (i) =>
              i.product === this.submitted.get(f.fileKey)?.product && i.img,
          )?.img || "/demo/封面/t14.jpg",
      }));
    if (!ready.length) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      for (const notify of this.listeners)
        notify({ type: "mock_ready", files: ready });
    }, 10000);
    this.timers.add(timer);
  }
  previewAsset(fileKey: string, product: string) {
    return (
      fixtures.items.find(
        (i) =>
          i.product === (this.submitted.get(fileKey)?.product || product) &&
          i.video,
      )?.video || "/demo/视频/t14.mp4"
    );
  }
  onEvent(handler: (event: any) => void) {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
      if (!this.listeners.size) {
        for (const t of this.timers) clearTimeout(t);
        this.timers.clear();
      }
    };
  }
  async importDrafts(input: Parameters<HaomaiBridge["importDrafts"]>[0]) {
    await wait(250);
    return { importedVideoIds: input.items.map((i) => i.id) };
  }
  async downloadVideo(input: Parameters<HaomaiBridge["downloadVideo"]>[0]) {
    await wait(100);
    return { path: "mock://桌面/" + input.suggestedName };
  }
  async publish({ job, onProgress }: Parameters<HaomaiBridge["publish"]>[0]) {
    const scanned = new Set<string>();
    for (let k = 0; k < job.items.length; k++) {
      const i = job.items[k];
      await onProgress({ videoId: i.video_id, status: "sending" });
      if (k === 0 && new URLSearchParams(location.search).get("mockHeld") === "1") {
        await onProgress({ videoId: i.video_id, status: "held", message: "旧好麦正在用这个号发片，它发完这条自动接着发" });
        await wait(2500);
        await onProgress({ videoId: i.video_id, status: "sending" });
      }
      await wait(450);
      if (
        !scanned.has(i.account_id) &&
        (i.account.includes("日常") || k === 1)
      ) {
        scanned.add(i.account_id);
        const signal = new Promise<void>((r) => {
          this.scanResolve = r;
        });
        await onProgress({ videoId: i.video_id, status: "scan" });
        await signal;
        await onProgress({ videoId: i.video_id, status: "sending" });
        await wait(250);
      }
      await onProgress({
        videoId: i.video_id,
        ...(k === 0 && ["failed", "uncertain"].includes(new URLSearchParams(location.search).get("mockResult") || "")
          ? { message: new URLSearchParams(location.search).get("mockResult") === "failed" ? "演示：平台没有接收这条，请检查后再发" : "演示：没有读到发表返回，请先去视频号看一眼" } : {}),
        status:
          k === 0 &&
          ["failed", "uncertain"].includes(
            new URLSearchParams(location.search).get("mockResult") || "",
          )
            ? (new URLSearchParams(location.search).get("mockResult") as
                | "failed"
                | "uncertain")
            : i.scheduled_at === null
              ? "published"
              : "scheduled",
      });
    }
  }
  async reopenLogin() {
    await wait(100);
  }
  async readPublishedRecords({
    records,
    now,
  }: {
    records: any[];
    now: number;
  }) {
    return records
      .filter((r) => r.result === "scheduled" && r.scheduledAt <= now)
      .map((r) => ({
        publicationId: r.publicationId,
        externalId: "mock-works-" + r.publicationId,
        publishedAt: r.scheduledAt,
      }));
  }
  async scanDone() {
    this.scanResolve?.();
    this.scanResolve = undefined;
  }
  async renameFolders({
    folderRefs,
  }: Parameters<HaomaiBridge["renameFolders"]>[0]) {
    return { renamed: [...new Set(folderRefs)], failed: [] };
  }
  async extractHot(input:{link?:string;files?:File[]}={}) {
    await wait(250);
    return { text: fixtures.hots[0].text, product: fixtures.hots[0].product,from:input.link?"link" as const:"video" as const,...(input.link?{platform:shareLinks(input.link).find(l=>l.platform)?.platform||"douyin" as const,title:fixtures.hots[0].product,author:"演示作者",coverUrl:""}:{}) };
  }
}
let fake: MockBridge | undefined;
export function bridge(mockAllowed = false): HaomaiBridge | undefined {
  if (mockAllowed && new URLSearchParams(location.search).get("mock") === "1") {
    fake ||= new MockBridge();
    if (!window.haomaiBridge || window.haomaiBridge.isMock)
      window.haomaiBridge = fake;
    return timedBridge(fake);
  }
  return window.haomaiBridge?.isMock ? undefined : timedBridge(window.haomaiBridge);
}
export function qihaoPreparationBridge(host=bridge()): QihaoBridge | undefined {
  const qihao=host?.qihao;
  return typeof qihao?.list==='function'&&typeof qihao.prepare==='function'?qihao:undefined;
}
export const nativeAuthBridge = () =>
  new URLSearchParams(location.search).get("mock") === "1" ||
  window.haomaiBridge?.isMock
    ? undefined
    : timedBridge(window.haomaiBridge);
