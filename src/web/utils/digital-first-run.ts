export const gateKeys = ["plugin", "page", "login", "voices"] as const;
export type GateKey = typeof gateKeys[number];
export type GateState = "done" | "doing" | "stuck" | "todo";
type ReadState = "idle" | "waiting-plugin" | "waiting-page" | "waiting-login" | "waiting-human" | "reading" | "ok" | "empty" | "failed";
export interface Voice { id: string; name: string }
export interface A2eStatus {
  firstRun?: {steps: {key: GateKey; state: GateState}[]; current: GateKey | null; since?: number};
  voiceRead?: {state: ReadState; count: number; at?: number; attempt?: number; reason?: string; action?: "openExtensions" | "raiseA2e" | "retry" | null; since?: number};
  voices?: Voice[];
  plugin?: {paired?: boolean};
}
export interface FirstRunProgress {
  steps: Record<GateKey, GateState>;
  current: GateKey | null;
  complete: boolean;
  pairedBefore: boolean;
  read: NonNullable<A2eStatus["voiceRead"]>;
  voices: Voice[];
  gateSince: number;
  readSince: number;
}

const PAGE_WAIT_REASONS = new Set(["", "等 A2E 编辑器打开", "等 A2E 页面连上"]);
export const PAGE_WAIT_TIMEOUT_MS = 20_000;
export function isPageOpenFailure(read?: A2eStatus["voiceRead"]): boolean {
  const reason = read?.reason?.trim() ?? "";
  return read?.state === "waiting-page" && !!reason && !PAGE_WAIT_REASONS.has(reason);
}

export function firstRunProgress(a2e?: A2eStatus, previous?: FirstRunProgress, now = Date.now()): FirstRunProgress | undefined {
  const run = a2e?.firstRun, read = a2e?.voiceRead;
  if (!run || !Array.isArray(run.steps) || !read) return;
  const steps = Object.fromEntries(gateKeys.map(key => [key, run.steps.find(s => s.key === key)?.state ?? "todo"])) as Record<GateKey, GateState>;
  const pairedBefore = !!(previous?.pairedBefore || a2e.plugin?.paired || steps.plugin === "done");
  // Existing 1.2.69 hosts initialize an unpaired PC as idle + all todo; surface install immediately instead of deadlocking.
  if (!pairedBefore && steps.plugin === "todo") steps.plugin = "stuck";
  // Existing 1.2.69 openA2e() catch leaves waiting-page with a concrete error reason while stopped; elevate to stuck so user can retry.
  if (steps.page === "doing" && isPageOpenFailure(read)) steps.page = "stuck";
  // A stale done mark alone must never turn an empty catalog into a successful read.
  if (steps.voices === "done" && !(read.count > 0)) steps.voices = read.state === "empty" || read.state === "failed" ? "stuck" : "todo";
  const complete = gateKeys.every(key => steps[key] === "done") && read.count > 0;
  const current = complete ? null : run.current ?? gateKeys.find(key => steps[key] !== "done") ?? null;
  const sameRead = previous?.read.state === read.state;
  const sameGate = sameRead && current === previous?.current && (!current || steps[current] === previous.steps[current]);
  return {
    steps, current, complete, read: {...read}, voices: a2e.voices ?? [],
    pairedBefore,
    gateSince: run.since ?? read.since ?? (sameGate ? previous!.gateSince : now),
    readSince: read.since ?? run.since ?? (sameRead ? previous!.readSince : now),
  };
}

export type GuideAction = "extensions" | "front" | "again";
export interface ActionCopy {
  title: string; why?: string; instruction: string; button: string; action: GuideAction; note: string; timer: boolean;
}
export const LOGIN: ActionCopy = {
  title: "等你登录 A2E", instruction: "在弹出来的 A2E 页面，用你们组共用的号登录",
  button: "把 A2E 页面调到前面", action: "front", note: "登录好了不用回来点，好麦自己往下走", timer: true,
};
export const STUCK: Partial<Record<ReadState, ActionCopy>> = {
  "waiting-plugin": {title:"A2E 助手没打开", why:"Chrome 里的“A2E 助手”被关掉了", instruction:"到扩展页，把“A2E 助手”的开关打开",
    button:"打开扩展页", action:"extensions", note:"打开后不用回来点，好麦自己接着连", timer:true},
  "waiting-human": {title:"A2E 页面被弹窗挡住了", why:"页面上有弹窗或真人验证，好麦点不掉", instruction:"到 A2E 页面关掉弹窗，或做完验证",
    button:"把 A2E 页面调到前面", action:"front", note:"弄完不用回来点，好麦自己接着走", timer:true},
  empty: {title:"这个号里还没有克隆声音", why:"好麦看了声音列表，一个都没有", instruction:"先在 A2E 的“声音克隆”里做一个，或换成组里共用的号",
    button:"再读一次", action:"again", note:"做好或换好号以后点一下，好麦再看一眼", timer:false},
  failed: {title:"读了 3 次没读到", why:"A2E 页面可能还在转圈", instruction:"等 A2E 页面停下来，再读一次",
    button:"再读一次", action:"again", note:"只看列表，不点生成、不花金币", timer:true},
};
export function pageOpenFailureCopy(reason?: string): ActionCopy {
  return {
    title: "A2E 页面还没打开",
    why: reason?.trim() || "A2E 页面还没连上，好麦暂时打不开",
    instruction: "点下面打开或切到 Chrome 里的 A2E 页面，连上后好麦自己往下走",
    button: "把 A2E 页面调到前面",
    action: "front",
    note: "打开后不用回来点，好麦自己接着连",
    timer: true,
  };
}
export const WAIT_FALLBACK: Record<GateKey, ActionCopy> = {
  plugin: STUCK["waiting-plugin"]!,
  page: {
    title: "还没打开 A2E 页面",
    why: "A2E 助手连上了，但还没有打开 A2E 页面",
    instruction: "点下面打开 Chrome 里的 A2E 页面，好麦接着看登录和声音",
    button: "把 A2E 页面调到前面",
    action: "front",
    note: "打开后不用回来点，好麦自己往下走",
    timer: false,
  },
  login: LOGIN,
  voices: {
    title: "还没读到声音列表",
    why: "好麦还没读到这个号里的克隆声音",
    instruction: "点下面重新看一眼声音列表",
    button: "再读一次",
    action: "again",
    note: "只看列表，不点生成、不花金币",
    timer: false,
  },
};

export const gateDoing = {plugin: "好麦在连 Chrome 里的 A2E 助手…", page: "好麦在开 Chrome 最左边的 A2E 标签…", login: "", voices: "好麦在看号里的声音… 只看列表，不点生成、不花金币"};

export function missingVoiceHint(name: string, progress?: FirstRunProgress) {
  const state = progress?.read.state;
  if (progress?.current === "login") return name + "还没声音 · A2E 没登录";
  if (state === "reading") return name + "的声音还在读";
  if (state === "waiting-login") return name + "还没声音 · A2E 没登录";
  if (state === "empty") return name + "还没声音 · 号里没有克隆声音";
  const stuck = state && STUCK[state];
  if (stuck) return name + "还没声音 · " + stuck.title;
  const gate = progress?.current;
  return gate && progress.steps[gate] === "doing" && gateDoing[gate] ? name + "还没声音 · " + gateDoing[gate] : "";
}

export interface VoicePickerModel {
  progress: FirstRunProgress; selected?: string; label: string; open: boolean;
  options: Voice[]; toggle(): void; pick(voice: Voice): void;
  act(action: GuideAction): void;
}
export interface GuideTalent { name: string; image: string; voice?: string }
export interface FirstRunModel {
  progress: FirstRunProgress; group: string; talentReady: boolean; talents: GuideTalent[];
  hiflyReady: boolean; hiflyName?: string; hiflyTag: string; hiflyHelp: string;
  installLabel: string; install(): void; checkInstall?(): void; loginHifly(): void; pickTalents(): void; enter(): void;
  act(action: GuideAction): void;
}
