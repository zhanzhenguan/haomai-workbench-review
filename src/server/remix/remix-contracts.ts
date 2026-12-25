import type { VideoDedupPerturbations } from './contracts.js';

export const VIDEO_REMIX_MODES = ['same-script', 'script-splice'] as const;

export const VIDEO_REMIX_TASK_STATUSES = [
  'queued',
  'recognizing-a',
  'recognizing-b',
  'aligning',
  'planning',
  'awaiting-confirm',
  'exporting',
  'deduplicating',
  'recognizing-title',
  'awaiting-title',
  'completed',
  'failed',
  'cancelled',
] as const;

export type VideoRemixSource = 'a' | 'b';
export type VideoRemixMode = (typeof VIDEO_REMIX_MODES)[number];
export type VideoRemixTaskStatus = (typeof VIDEO_REMIX_TASK_STATUSES)[number];

export const VIDEO_REMIX_BOUNDARY_REASONS = [
  'punctuation',
  'pause',
  'max-duration',
  'vad-end',
] as const;

export type VideoRemixBoundaryReason =
  (typeof VIDEO_REMIX_BOUNDARY_REASONS)[number];

export interface RecognizedSentence {
  text: string;
  start: number;
  end: number;
}

export interface RecognizedToken {
  text: string;
  start: number;
}

export interface AsrResult {
  durationSeconds: number;
  sentences: RecognizedSentence[];
  tokens?: RecognizedToken[];
}

export interface AlignedSentence {
  index: number;
  aText: string | null;
  aStart: number | null;
  aEnd: number | null;
  bText: string | null;
  bStart: number | null;
  bEnd: number | null;
  boundaryReason?: VideoRemixBoundaryReason;
}

export interface VideoRemixConstraintWarning {
  code: 'minimum-switches-unreachable';
  actualSwitches: number;
  recommendedSwitches: number;
  aOnlySentences: number;
  bOnlySentences: number;
  oneSidedSentences: number;
  message: string;
}

export interface StartVideoRemixTaskInput {
  mode: VideoRemixMode;
  videoAPath: string;
  videoBPath: string;
  modelDirectory: string;
  outputDirectory: string;
  dedup?: VideoRemixDedupOptions;
}

export interface VideoRemixDedupOptions {
  confirmedTitleRecognition?: true;
  decorationPackDirectory: string;
  perturbations: VideoDedupPerturbations;
}

export interface SaveVideoRemixPublishingDescriptionInput {
  taskId: string;
  reviewId: string;
  expectedRevision: number;
}

export interface SpliceCatalogSentence {
  id: string;
  source: VideoRemixSource;
  index: number;
  text: string;
  start: number;
  end: number;
  durationSeconds: number;
}

export const SPLICE_NARRATIVE_BEATS = [
  'opening',
  'pain',
  'product',
  'proof',
  'usage',
  'cta',
] as const;

export type SpliceNarrativeBeat = (typeof SPLICE_NARRATIVE_BEATS)[number];

export interface SpliceNarrativeUnderstanding {
  product: string;
  audience: string;
  sourceASummary: string;
  sourceBSummary: string;
  fusionAngle: string;
}

export interface SpliceQualityChecks {
  completeSentences: true;
  singleOpening: true;
  forwardNarrative: true;
  noDuplicateMeaning: true;
  naturalEnding: true;
}

export type SpliceBeat =
  | 'opening'
  | 'pain'
  | 'product'
  | 'proof'
  | 'cta'
  | 'other';

export type SpliceDropReason =
  | 'duplicate'
  | 'weaker-take'
  | 'off-beat'
  | 'fluency'
  | 'conflict-omitted'
  | 'over-budget';

export interface SplicePlanClip {
  order: number;
  source: VideoRemixSource;
  sentenceIds: string[];
  text: string;
  start: number;
  end: number;
  beat: SpliceBeat;
  narrativeStartBeat?: SpliceNarrativeBeat;
  narrativeEndBeat?: SpliceNarrativeBeat;
}

export interface SpliceDroppedSentence {
  sentenceId: string;
  source: VideoRemixSource;
  text: string;
  reason: SpliceDropReason;
  message: string;
}

export interface SpliceConflict {
  code: 'factual-conflict';
  topic: string;
  aSentenceIds: string[];
  bSentenceIds: string[];
  aText: string;
  bText: string;
  keptSource: VideoRemixSource | null;
  message: string;
}

export type SpliceModelDecision = 'splice' | 'refuse';

export interface SpliceCutWindow {
  source: VideoRemixSource;
  start: number;
  end: number;
}

export interface SplicePreviewLine {
  order: number;
  source: VideoRemixSource;
  beat: SpliceBeat;
  text: string;
  durationSeconds: number;
  narrativeStartBeat?: SpliceNarrativeBeat;
  narrativeEndBeat?: SpliceNarrativeBeat;
  sourceStartSeconds?: number;
  sourceEndSeconds?: number;
  sourceRanges?: Array<{ start: number; end: number }>;
}

export interface ValidatedSplicePlan {
  topic: string;
  clips: SplicePlanClip[];
  droppedSentences: SpliceDroppedSentence[];
  conflicts: SpliceConflict[];
  previewScript: SplicePreviewLine[];
  previewDurationSeconds: number;
  cutWindows: SpliceCutWindow[];
  sourceSequence: VideoRemixSource[];
  actualSwitches: number;
}

export interface ValidatedScriptFusionPlan extends ValidatedSplicePlan {
  understanding: SpliceNarrativeUnderstanding;
  qualityChecks: SpliceQualityChecks;
  minimumDurationSeconds: number;
  timelineFingerprint: string;
}

export class SpliceUserError extends Error {
  constructor(
    message: string,
    readonly refuseReason: string | null = null,
  ) {
    super(message);
    this.name = 'SpliceUserError';
  }
}

export interface VideoRemixTaskSnapshot {
  id: string;
  parentTaskId: string | null;
  mode: VideoRemixMode;
  dedup?: VideoRemixDedupOptions;
  outputDirectory?: string;
  publishingDescription?: string;
  titleRecognition?: { text: string; uncertainCharacters: string[] };
  titleRecognitionError?: string;
  status: VideoRemixTaskStatus;
  videoAPath: string;
  videoBPath: string;
  createdAt: string;
  seed: string;
  sourceSequence: VideoRemixSource[] | null;
  actualSwitches: number | null;
  recommendedSwitches: number | null;
  maximumPossibleSwitches: number | null;
  warning: VideoRemixConstraintWarning | null;
  outputPath: string | null;
  error: string | null;
  previewScript: SplicePreviewLine[] | null;
  previewDurationSeconds: number | null;
  droppedSentences: SpliceDroppedSentence[] | null;
  conflicts: SpliceConflict[] | null;
  transcriptA: string | null;
  transcriptB: string | null;
  transcriptDurationASeconds: number | null;
  transcriptDurationBSeconds: number | null;
  understanding: SpliceNarrativeUnderstanding | null;
  qualityChecks: SpliceQualityChecks | null;
  minimumDurationSeconds: number | null;
  timelineFingerprint: string | null;
  refuseReason: string | null;
  exportRequested: boolean;
  modelName: string | null;
  cleanup?: VideoRemixCleanupSummary;
}

export interface VideoRemixCleanupSummary {
  silenceRemovedSeconds: number;
  shortShotRemovedSeconds: number;
  alignmentRemovedSeconds: number;
  affectedClipOrders: number[];
  speechMayBeTrimmed: boolean;
}

export type VideoRemixResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

export interface VideoRemixPathSelection {
  path: string | null;
}

export interface VideoRemixDesktopApi {
  chooseVideoA(): Promise<VideoRemixResult<VideoRemixPathSelection>>;
  chooseVideoB(): Promise<VideoRemixResult<VideoRemixPathSelection>>;
  chooseModelDirectory(): Promise<VideoRemixResult<VideoRemixPathSelection>>;
  chooseOutputDirectory(): Promise<VideoRemixResult<VideoRemixPathSelection>>;
  startTask(
    input: StartVideoRemixTaskInput,
  ): Promise<VideoRemixResult<VideoRemixTaskSnapshot>>;
  listTasks(): Promise<VideoRemixResult<VideoRemixTaskSnapshot[]>>;
  cancelTask(taskId: string): Promise<VideoRemixResult<VideoRemixTaskSnapshot>>;
  reremixTask(taskId: string): Promise<VideoRemixResult<VideoRemixTaskSnapshot>>;
  confirmTask(taskId: string): Promise<VideoRemixResult<VideoRemixTaskSnapshot>>;
  replanTask(taskId: string): Promise<VideoRemixResult<VideoRemixTaskSnapshot>>;
  savePublishingDescription(input: SaveVideoRemixPublishingDescriptionInput): Promise<VideoRemixResult<VideoRemixTaskSnapshot>>;
  onProgress(listener: (tasks: VideoRemixTaskSnapshot[]) => void): () => void;
}

const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const START_INPUT_KEYS = [
  'mode',
  'modelDirectory',
  'outputDirectory',
  'videoAPath',
  'videoBPath',
] as const;

const RECOGNIZED_SENTENCE_KEYS = ['end', 'start', 'text'] as const;
const RECOGNIZED_TOKEN_KEYS = ['start', 'text'] as const;
const ALIGNED_SENTENCE_BASE_KEYS = [
  'aEnd',
  'aStart',
  'aText',
  'bEnd',
  'bStart',
  'bText',
  'index',
] as const;
const ALIGNED_SENTENCE_KEYS = [
  'aEnd',
  'aStart',
  'aText',
  'bEnd',
  'bStart',
  'bText',
  'boundaryReason',
  'index',
] as const;
const CONSTRAINT_WARNING_KEYS = [
  'aOnlySentences',
  'actualSwitches',
  'bOnlySentences',
  'code',
  'message',
  'oneSidedSentences',
  'recommendedSwitches',
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  const actualKeys = Object.keys(value).sort();
  return actualKeys.length === expectedKeys.length
    && actualKeys.every((key, index) => key === expectedKeys[index]);
}

function requireNonEmptyString(value: unknown, description: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(description + '无效');
  }
  return value;
}

function requireFiniteNumber(value: unknown, description: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(description + '无效');
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, description: string): number {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new Error(description + '无效');
  }
  return value as number;
}

export function parseStartVideoRemixTaskInput(value: unknown): StartVideoRemixTaskInput {
  if (!isPlainRecord(value) || (
    !hasExactKeys(value, START_INPUT_KEYS)
    && !hasExactKeys(value, ['dedup', ...START_INPUT_KEYS])
  )) {
    throw new Error('视频混剪输入参数结构无效');
  }

  const mode = VIDEO_REMIX_MODES.find((candidate) => candidate === value.mode);
  if (!mode) throw new Error('视频混剪模式无效');

  const parsed: StartVideoRemixTaskInput = {
    mode,
    videoAPath: requireNonEmptyString(value.videoAPath, '视频 A 路径'),
    videoBPath: requireNonEmptyString(value.videoBPath, '视频 B 路径'),
    modelDirectory: requireNonEmptyString(value.modelDirectory, '模型目录'),
    outputDirectory: requireNonEmptyString(value.outputDirectory, '输出目录'),
  };
  if ('dedup' in value) {
    const dedup = value.dedup;
    const keys = ['colorAdjust', 'cropZoom', 'mirror', 'speed'] as const;
    if (!isPlainRecord(dedup)
      || (!hasExactKeys(dedup, ['decorationPackDirectory', 'perturbations'])
        && !hasExactKeys(dedup, ['confirmedTitleRecognition', 'decorationPackDirectory', 'perturbations']))
      || ('confirmedTitleRecognition' in dedup && dedup.confirmedTitleRecognition !== true)
      || !isPlainRecord(dedup.perturbations)
      || !hasExactKeys(dedup.perturbations, keys)) {
      throw new Error('混剪去重配置无效');
    }
    const perturbations = dedup.perturbations;
    if (keys.some((key) => typeof perturbations[key] !== 'boolean')) {
      throw new Error('混剪去重配置无效');
    }
    parsed.dedup = {
      ...(dedup.confirmedTitleRecognition === true ? { confirmedTitleRecognition: true } : {}),
      decorationPackDirectory: requireNonEmptyString(dedup.decorationPackDirectory, '去重包目录'),
      perturbations: {
        cropZoom: perturbations.cropZoom as boolean,
        mirror: perturbations.mirror as boolean,
        colorAdjust: perturbations.colorAdjust as boolean,
        speed: perturbations.speed as boolean,
      },
    };
  }
  if (parsed.videoAPath.toLowerCase() === parsed.videoBPath.toLowerCase()) {
    throw new Error('视频 A 和视频 B 不能是同一个文件');
  }
  return parsed;
}

export function parseTaskId(value: unknown): string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) {
    throw new Error('视频混剪任务编号无效');
  }
  return value;
}

export function parseSaveVideoRemixPublishingDescriptionInput(value: unknown): SaveVideoRemixPublishingDescriptionInput {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['expectedRevision', 'reviewId', 'taskId'])) {
    throw new Error('混剪发布描述参数无效');
  }
  return {
    taskId: parseTaskId(value.taskId),
    reviewId: parseTaskId(value.reviewId),
    expectedRevision: requireNonNegativeInteger(value.expectedRevision, '描述版本'),
  };
}

export function parseRecognizedSentences(
  value: unknown,
  durationSeconds: number,
): RecognizedSentence[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('音频时长无效');
  }
  if (!Array.isArray(value)) {
    throw new Error('识别结果必须是句子列表');
  }

  let previousStart = -1;
  return value.map((candidate, index) => {
    if (!isPlainRecord(candidate) || !hasExactKeys(candidate, RECOGNIZED_SENTENCE_KEYS)) {
      throw new Error('第 ' + (index + 1) + ' 句识别结果结构无效');
    }
    const text = requireNonEmptyString(candidate.text, '第 ' + (index + 1) + ' 句文本');
    const start = requireFiniteNumber(
      candidate.start,
      '第 ' + (index + 1) + ' 句开始时间',
    );
    const end = requireFiniteNumber(candidate.end, '第 ' + (index + 1) + ' 句结束时间');
    if (start < 0 || end <= start || end > durationSeconds || start < previousStart) {
      throw new Error('第 ' + (index + 1) + ' 句时间范围无效');
    }
    previousStart = start;
    return { text, start, end };
  });
}

export function parseRecognizedTokens(
  value: unknown,
  durationSeconds: number,
): RecognizedToken[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('音频时长无效');
  }
  if (!Array.isArray(value)) {
    throw new Error('识别结果必须包含字级时间戳列表');
  }

  let previousStart = -1;
  return value.map((candidate, index) => {
    if (!isPlainRecord(candidate) || !hasExactKeys(candidate, RECOGNIZED_TOKEN_KEYS)) {
      throw new Error('第 ' + (index + 1) + ' 个识别字结构无效');
    }
    const text = requireNonEmptyString(candidate.text, '第 ' + (index + 1) + ' 个识别字');
    const start = requireFiniteNumber(
      candidate.start,
      '第 ' + (index + 1) + ' 个识别字开始时间',
    );
    if (start < 0 || start >= durationSeconds || start < previousStart) {
      throw new Error('第 ' + (index + 1) + ' 个识别字时间范围无效');
    }
    previousStart = start;
    return { text, start };
  });
}

interface ParsedAlignedSide {
  text: string;
  start: number;
  end: number;
}

function parseAlignedSide(
  textValue: unknown,
  startValue: unknown,
  endValue: unknown,
  description: string,
): ParsedAlignedSide | null {
  if (textValue === null && startValue === null && endValue === null) return null;
  if (textValue === null || startValue === null || endValue === null) {
    throw new Error(description + '必须完整存在或全部为空');
  }
  const text = requireNonEmptyString(textValue, description + '文本');
  const start = requireFiniteNumber(startValue, description + '开始时间');
  const end = requireFiniteNumber(endValue, description + '结束时间');
  if (start < 0 || end <= start) {
    throw new Error(description + '时间范围无效');
  }
  return { text, start, end };
}

export function parseAlignedSentences(value: unknown): AlignedSentence[] {
  if (!Array.isArray(value)) {
    throw new Error('句子对齐结果必须是列表');
  }
  return value.map((candidate, index) => {
    if (
      !isPlainRecord(candidate)
      || (
        !hasExactKeys(candidate, ALIGNED_SENTENCE_BASE_KEYS)
        && !hasExactKeys(candidate, ALIGNED_SENTENCE_KEYS)
      )
    ) {
      throw new Error('第 ' + (index + 1) + ' 行句子对齐结构无效');
    }
    if (candidate.index !== index) {
      throw new Error('句子对齐序号必须从 0 连续递增');
    }
    const sideA = parseAlignedSide(
      candidate.aText,
      candidate.aStart,
      candidate.aEnd,
      '第 ' + (index + 1) + ' 行 A 侧',
    );
    const sideB = parseAlignedSide(
      candidate.bText,
      candidate.bStart,
      candidate.bEnd,
      '第 ' + (index + 1) + ' 行 B 侧',
    );
    if (!sideA && !sideB) {
      throw new Error('第 ' + (index + 1) + ' 行没有可用句子');
    }
    const boundaryReason = candidate.boundaryReason;
    if (
      boundaryReason !== undefined
      && !VIDEO_REMIX_BOUNDARY_REASONS.includes(
        boundaryReason as VideoRemixBoundaryReason,
      )
    ) {
      throw new Error('第 ' + (index + 1) + ' 行分句边界原因无效');
    }
    const parsed: AlignedSentence = {
      index,
      aText: sideA?.text ?? null,
      aStart: sideA?.start ?? null,
      aEnd: sideA?.end ?? null,
      bText: sideB?.text ?? null,
      bStart: sideB?.start ?? null,
      bEnd: sideB?.end ?? null,
    };
    if (boundaryReason !== undefined) {
      parsed.boundaryReason = boundaryReason as VideoRemixBoundaryReason;
    }
    return parsed;
  });
}

export function parseVideoRemixConstraintWarning(
  value: unknown,
): VideoRemixConstraintWarning {
  if (!isPlainRecord(value) || !hasExactKeys(value, CONSTRAINT_WARNING_KEYS)) {
    throw new Error('视频混剪约束警告结构无效');
  }
  if (value.code !== 'minimum-switches-unreachable') {
    throw new Error('视频混剪约束警告类型无效');
  }
  const actualSwitches = requireNonNegativeInteger(value.actualSwitches, '实际切换次数');
  const recommendedSwitches = requireNonNegativeInteger(
    value.recommendedSwitches,
    '建议切换次数',
  );
  const aOnlySentences = requireNonNegativeInteger(value.aOnlySentences, '仅 A 句数');
  const bOnlySentences = requireNonNegativeInteger(value.bOnlySentences, '仅 B 句数');
  const oneSidedSentences = requireNonNegativeInteger(value.oneSidedSentences, '单边句数');
  const message = requireNonEmptyString(value.message, '警告说明');
  if (
    actualSwitches >= recommendedSwitches
    || oneSidedSentences !== aOnlySentences + bOnlySentences
  ) {
    throw new Error('视频混剪约束警告计数无效');
  }
  return {
    code: value.code,
    actualSwitches,
    recommendedSwitches,
    aOnlySentences,
    bOnlySentences,
    oneSidedSentences,
    message,
  };
}
