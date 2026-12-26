import { z } from "../core/zod.js";

export const makePrefs = z.object({
  remixMode: z.enum(["interleave", "fusion"]).default("interleave"),
  remixVersions: z.number().int().min(1).max(3).default(2),
  remixDeco: z.boolean().default(true),
  dedupCopies: z.number().int().min(1).max(3).default(1),
  dedupTraffic: z.boolean().default(false),
  dedupPack: z.enum(["oct7", "cdef"]).default("oct7"),
}).strict();
export type MakePrefs = z.infer<typeof makePrefs>;
export type MakeStatus = "queued" | "listening" | "planning" | "rendering" | "done" | "failed";
export const makeResourceKinds = ["dedup", "remix", "dedupcdef"] as const;
export type MakeResourceKind = (typeof makeResourceKinds)[number];
export const dedupPacks = {
  oct7: {kind: "dedup", schemes: ["1", "2", "3", "4", "5", "6", "7", "8", "9"]},
  cdef: {kind: "dedupcdef", schemes: ["C", "D", "E", "F"]},
} as const;
export type DedupPack = keyof typeof dedupPacks;
export const dedupPackForDecoration = (decoration: string | null): DedupPack =>
  decoration && /^[C-F]$/.test(decoration) ? "cdef" : "oct7";
export { fusionPlanningWait } from "./make-text.js";
export interface MakeSource {
  fileKey: string; filename: string; duration: number; product: string; copy: string;
  videoId?: string; img?: string; missing?: boolean;
}
export interface MakeInfo {
  mode: "dedup" | "interleave" | "fusion"; version: number; decoration: string | null;
  opening: "A" | "B" | null; durationSeconds: number; encoder: string;
  listeningSeconds: number; renderingSeconds: number; totalSeconds: number;
  cpu: string; gpu: string;
}
export const makeInfo = z.object({
  mode: z.enum(["dedup", "interleave", "fusion"]), version: z.number().int().min(1).max(100000),
  decoration: z.string().regex(/^[1-9C-F]$/).nullable(), opening: z.enum(["A", "B"]).nullable(),
  durationSeconds: z.number().positive().max(86400), encoder: z.string().max(40),
  listeningSeconds: z.number().nonnegative().max(86400), renderingSeconds: z.number().nonnegative().max(86400),
  totalSeconds: z.number().nonnegative().max(604800), cpu: z.string().max(300), gpu: z.string().max(300),
}).strict();
export interface MakeVersion {
  id: string; jobId: string; line: "dedup" | "remix"; mode: MakeInfo["mode"];
  sources: MakeSource[]; version: number; decoration: string | null; status: MakeStatus;
  percent: number; message: string; createdAt: number; completedAt?: number; videoId?: string;
  fileKey: string; product: string; copy: string; outputPath?: string; bytes?: number; sha256?: string;
  cover?: string; duration?: number; info?: MakeInfo; downloadedTo?: string; added?: boolean;
  ahead?: number; redo?: boolean;
  opening?: "A" | "B";
  managedCopy?: boolean; outputNumber?: number; publishedAt?: number; expiresInDays?: number;
  traffic?: boolean;
}
export interface MakeProgress {
  type: "version" | "resource"; versionId?: string; jobId?: string; status: MakeStatus;
  percent: number; message: string; kind?: MakeResourceKind;
  downloadedBytes?: number; downloadBytes?: number;
}
export interface MakeResourceState {
  kind: MakeResourceKind; ready: boolean; version?: string; percent: number;
  downloadedBytes: number; downloadBytes: number; message: string;
}
export interface MakeState {
  versions: MakeVersion[]; sources: MakeSource[]; draft: { remix?: unknown; dedup?: unknown; publish?: {videoIds:string[]} };
  resources: MakeResourceState[];
  downloadFolder?: {folderRef:string;path:string};
  retention?: {publishedDays:number;unpublishedDays:number;warningDays:number};
  restored?: boolean;
}
export type MakeDownloadItem = {versionId:string} & ({ok:true;path:string}|{ok:false;code:'missing'|'cover'|'copy'});
export type MakeDownloadProgress = {current:string|null;finished?:MakeDownloadItem};
export type MakeDownloadBatch = {folderPath:string|null;results:MakeDownloadItem[]};
export type MakeDownloadInput = {versionIds:string[];folderRef?:string};
export type MakeDownloadStatus = MakeDownloadBatch & {
  requestId:string;versionIds:string[];phase:'run'|'done'|'error';
  current:string|null;stopping:boolean;message?:string;
};

export interface MakePublishSource {
  videoId: string; sourceStem: string; version: number;
  sourceId?: string; sourceFolderName?: string;
}
export type MakeStateViewInput = {line:'dedup'|'remix';revision?:string;picker?:true};
export type MakeStateView = Omit<MakeState,'versions'> & {
  revision:string; versions?:MakeVersion[]; changed?:MakeVersion[]; order?:string[]; pickerSources?:MakeSource[];
};
export interface MakeBridge {
  makeResources(input: {kind: MakeResourceKind}): Promise<MakeResourceState>;
  dedupStart(input: {items: {fileKey: string}[]; copies: number; traffic?: boolean; pack?: DedupPack}): Promise<{jobId: string; versionIds: string[]}>;
  remixStart(input: {mode: "interleave" | "fusion"; a: {fileKey: string}; b: {fileKey: string}[]; versions: number; dedup: boolean}): Promise<{jobId: string; versionIds: string[]}>;
  onMakeProgress(handler: (event: MakeProgress) => void): () => void;
  makeAgain(input: {versionId: string; dedup?: boolean}): Promise<{jobId: string; versionIds: string[]}>;
  makeCancel(input: {jobId: string; versionId?: string}): Promise<void>;
  makeDelete(input: {versionId: string}): Promise<{deletedMB: number; shared?: true}>;
  makeCleanup(): Promise<{deleted: number; deletedMB: number}>;
  makeState(): Promise<MakeState>;
  makePublishSources?(input: {videoIds: string[]}): Promise<MakePublishSource[]>;
  makeStateView?(input:MakeStateViewInput):Promise<MakeStateView>;
  makeSaveDraft(input: {remix?: unknown; dedup?: unknown; publish?: {videoIds:string[]}}): Promise<void>;
  makeDownload(input: MakeDownloadInput): Promise<{versionId: string; path: string}[]>;
  makeDownloadDetailed?(input: MakeDownloadInput & {requestId:string;onProgress(progress:MakeDownloadProgress):void}): Promise<MakeDownloadBatch>;
  makeDownloadStop?(requestId:string): Promise<void>;
  makeDownloadStatus?(requestId?:string): Promise<MakeDownloadStatus|null>;
  onMakeDownloadChange?(handler:(requestId:string,finished:boolean)=>void):()=>void;
  makePreview(input: {versionId: string}): Promise<{url: string; lines: {source: "A" | "B"; text: string; start: number}[]}>;
}
export const makeMethods = ["makeResources", "dedupStart", "remixStart", "makeAgain", "makeCancel", "makeDelete", "makeCleanup", "makeState", "makeSaveDraft", "makeDownload", "makePreview"] as const;
