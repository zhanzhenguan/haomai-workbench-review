import { scriptFusionRefusalError } from './spliceRefusal.js';
import { createHash } from 'node:crypto';

import {
  SpliceUserError,
  type SpliceBeat,
  type SpliceCatalogSentence,
  type SpliceConflict,
  type SpliceDropReason,
  type SpliceDroppedSentence,
  type SplicePlanClip,
  type SpliceNarrativeUnderstanding,
  type SpliceQualityChecks,
  type ValidatedScriptFusionPlan,
  type ValidatedSplicePlan,
  type VideoRemixSource,
} from './remix-contracts.js';
import { computeSpliceCutWindows } from './spliceCutWindows.js';
import {
  MAX_SCRIPT_FUSION_CLIPS,
  MAX_SCRIPT_FUSION_CLIP_SECONDS,
  MAX_SCRIPT_FUSION_REPLACEMENTS,
  MIN_SCRIPT_FUSION_CLIPS,
  MIN_SCRIPT_FUSION_CLIPS_PER_SOURCE,
  MIN_SCRIPT_FUSION_REPLACEMENTS,
  MIN_SCRIPT_FUSION_SOURCE_RATIO,
} from './splicePlanner.js';

const MAX_SHORT_TEXT_CODE_POINTS = 200;
const MAX_LONG_TEXT_CODE_POINTS = 20_000;
const MAX_MERGED_CLIPS = 40;
const MAX_DURATION_RATIO = 1.15;

const SPLICE_BEATS = new Set<SpliceBeat>([
  'opening',
  'pain',
  'product',
  'proof',
  'cta',
  'other',
]);

const SPLICE_DROP_REASONS = new Set<SpliceDropReason>([
  'duplicate',
  'weaker-take',
  'off-beat',
  'fluency',
  'conflict-omitted',
  'over-budget',
]);

interface CatalogLookup {
  a: Map<string, SpliceCatalogSentence>;
  b: Map<string, SpliceCatalogSentence>;
  all: Map<string, SpliceCatalogSentence>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalidFormat(): never {
  throw new SpliceUserError('模型返回的口播规划格式无效，请重新规划。');
}

function requireKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): void {
  if (keys.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
    invalidFormat();
  }
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) invalidFormat();
  return value;
}

function requireArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalidFormat();
  return value;
}

function requireLimitedString(
  value: unknown,
  maximumCodePoints: number,
): string {
  if (
    typeof value !== 'string'
    || value.trim().length === 0
    || [...value].length > maximumCodePoints
  ) {
    invalidFormat();
  }
  return value;
}

function requireSource(value: unknown): VideoRemixSource {
  if (value !== 'a' && value !== 'b') invalidFormat();
  return value;
}

function createCatalogLookup(
  catalogA: readonly SpliceCatalogSentence[],
  catalogB: readonly SpliceCatalogSentence[],
): CatalogLookup {
  const lookup: CatalogLookup = {
    a: new Map(),
    b: new Map(),
    all: new Map(),
  };
  for (const [source, catalog] of [
    ['a', catalogA],
    ['b', catalogB],
  ] as const) {
    catalog.forEach((sentence, index) => {
      if (
        sentence.source !== source
        || sentence.index !== index
        || typeof sentence.id !== 'string'
        || typeof sentence.text !== 'string'
        || sentence.text.trim().length === 0
        || !Number.isFinite(sentence.start)
        || !Number.isFinite(sentence.end)
        || !Number.isFinite(sentence.durationSeconds)
        || sentence.start < 0
        || sentence.end <= sentence.start
        || Math.abs(sentence.durationSeconds - (sentence.end - sentence.start)) > 1e-6
        || lookup.all.has(sentence.id)
      ) {
        throw new SpliceUserError('口播句子目录无效，请重新识别');
      }
      lookup[source].set(sentence.id, sentence);
      lookup.all.set(sentence.id, sentence);
    });
  }
  return lookup;
}

function requireKnownSentences(
  value: unknown,
  source: VideoRemixSource,
  lookup: CatalogLookup,
  allowEmpty: boolean,
): SpliceCatalogSentence[] {
  const ids = requireArray(value);
  if (!allowEmpty && ids.length === 0) {
    throw new SpliceUserError('规划片段没有包含任何句子，请重新规划。');
  }
  return ids.map((id) => {
    if (typeof id !== 'string') invalidFormat();
    const sentence = lookup[source].get(id);
    if (!sentence) {
      throw new SpliceUserError(
        '规划用到了识别结果里不存在的句子，已拒绝导出，请重新规划。',
      );
    }
    return sentence;
  });
}

function requireAnyKnownSentence(
  value: unknown,
  lookup: CatalogLookup,
): SpliceCatalogSentence {
  if (typeof value !== 'string') invalidFormat();
  const sentence = lookup.all.get(value);
  if (!sentence) {
    throw new SpliceUserError(
      '规划用到了识别结果里不存在的句子，已拒绝导出，请重新规划。',
    );
  }
  return sentence;
}

function directText(sentences: readonly SpliceCatalogSentence[]): string {
  return sentences.map((sentence) => sentence.text).join('');
}

function assertNoRewrite(actual: string, expected: string): void {
  if (actual !== expected) {
    throw new SpliceUserError('模型改写了原句，已拒绝使用这次规划。');
  }
}

export function mergeAdjacentSpliceClips(
  clips: readonly SplicePlanClip[],
  catalogA: readonly SpliceCatalogSentence[],
  catalogB: readonly SpliceCatalogSentence[],
): SplicePlanClip[] {
  const lookup = createCatalogLookup(catalogA, catalogB);
  const merged: SplicePlanClip[] = [];

  for (const clip of clips) {
    const candidate: SplicePlanClip = {
      ...clip,
      sentenceIds: [...clip.sentenceIds],
    };
    const previous = merged.at(-1);
    const previousLast = previous
      ? lookup[previous.source].get(previous.sentenceIds.at(-1) ?? '')
      : undefined;
    const candidateFirst = lookup[candidate.source].get(candidate.sentenceIds[0] ?? '');
    if (!candidateFirst) {
      throw new SpliceUserError(
        '规划用到了识别结果里不存在的句子，已拒绝导出，请重新规划。',
      );
    }

    if (
      previous
      && previous.source === candidate.source
      && previousLast
      && candidateFirst.index === previousLast.index + 1
    ) {
      previous.sentenceIds.push(...candidate.sentenceIds);
      const first = lookup[previous.source].get(previous.sentenceIds[0])!;
      const last = lookup[previous.source].get(previous.sentenceIds.at(-1)!)!;
      previous.text = directText(previous.sentenceIds.map(
        (id) => lookup[previous.source].get(id)!,
      ));
      previous.start = first.start;
      previous.end = last.end;
    } else {
      merged.push(candidate);
    }
  }

  if (merged.length > MAX_MERGED_CLIPS) {
    throw new SpliceUserError('规划切段太多，请重新规划。');
  }
  return merged.map((clip, order) => ({ ...clip, order, sentenceIds: [...clip.sentenceIds] }));
}

export function validateSpliceModelResponse(input: {
  catalogA: readonly SpliceCatalogSentence[];
  catalogB: readonly SpliceCatalogSentence[];
  durationA: number;
  durationB: number;
  raw: unknown;
}): ValidatedSplicePlan {
  if (
    !Number.isFinite(input.durationA)
    || input.durationA <= 0
    || !Number.isFinite(input.durationB)
    || input.durationB <= 0
  ) {
    throw new SpliceUserError('口播音频时长无效，请重新识别');
  }
  const lookup = createCatalogLookup(input.catalogA, input.catalogB);
  const root = requireRecord(input.raw);
  requireKeys(root, ['schemaVersion', 'decision']);
  if (root.schemaVersion !== 1) invalidFormat();

  if (root.decision === 'refuse') {
    requireKeys(root, ['reason']);
    const reason = requireLimitedString(root.reason, MAX_SHORT_TEXT_CODE_POINTS);
    const refuseReason = [...reason].slice(0, MAX_SHORT_TEXT_CODE_POINTS).join('');
    throw new SpliceUserError(
      `这两条口播不像在讲同一件事：${refuseReason}。没有把它们拼在一起。`,
      refuseReason,
    );
  }
  if (root.decision !== 'splice') invalidFormat();
  requireKeys(root, ['topic', 'clips', 'dropped', 'conflicts']);

  const topic = requireLimitedString(root.topic, MAX_SHORT_TEXT_CODE_POINTS);
  const rawClips = requireArray(root.clips);
  if (rawClips.length === 0) {
    throw new SpliceUserError('模型没有给出可导出的句子，请重新规划');
  }

  const selectedIds = new Set<string>();
  const selectedRanges: Record<VideoRemixSource, SpliceCatalogSentence[]> = {
    a: [],
    b: [],
  };
  const previousClipEnd: Record<VideoRemixSource, number | null> = {
    a: null,
    b: null,
  };
  const usedBeats = new Set<SpliceBeat>();
  const clips = rawClips.map((value, order): SplicePlanClip => {
    const rawClip = requireRecord(value);
    requireKeys(rawClip, ['order', 'source', 'sentenceIds', 'text', 'beat']);
    if (!Number.isSafeInteger(rawClip.order) || rawClip.order !== order) invalidFormat();
    const source = requireSource(rawClip.source);
    const sentences = requireKnownSentences(rawClip.sentenceIds, source, lookup, false);
    const text = requireLimitedString(rawClip.text, MAX_LONG_TEXT_CODE_POINTS);
    assertNoRewrite(text, directText(sentences));

    for (let index = 1; index < sentences.length; index += 1) {
      if (sentences[index].index !== sentences[index - 1].index + 1) {
        throw new SpliceUserError(
          '规划把不连续的句子拼成了一段，已拒绝导出，请重新规划。',
        );
      }
    }
    const first = sentences[0];
    const last = sentences.at(-1)!;
    if (previousClipEnd[source] !== null && first.start < previousClipEnd[source]!) {
      throw new SpliceUserError(
        '规划里的句子时间重叠或倒退，已拒绝导出，请重新规划。',
      );
    }

    for (const sentence of sentences) {
      if (selectedIds.has(sentence.id)) {
        throw new SpliceUserError('规划重复使用了同一句，已拒绝导出，请重新规划。');
      }
      if (selectedRanges[source].some((range) => (
        sentence.start < range.end && sentence.end > range.start
      ))) {
        throw new SpliceUserError(
          '规划里的句子时间重叠或倒退，已拒绝导出，请重新规划。',
        );
      }
      selectedIds.add(sentence.id);
      selectedRanges[source].push(sentence);
    }
    previousClipEnd[source] = last.end;

    if (typeof rawClip.beat !== 'string' || !SPLICE_BEATS.has(rawClip.beat as SpliceBeat)) {
      invalidFormat();
    }
    const beat = rawClip.beat as SpliceBeat;
    if (beat !== 'other' && usedBeats.has(beat)) {
      throw new SpliceUserError('同一个口播拍点出现了多次，请重新规划。');
    }
    if (beat !== 'other') usedBeats.add(beat);

    return {
      order,
      source,
      sentenceIds: sentences.map((sentence) => sentence.id),
      text,
      start: first.start,
      end: last.end,
      beat,
    };
  });

  if ([...clips.map((clip) => clip.text).join('')].length > MAX_LONG_TEXT_CODE_POINTS) {
    invalidFormat();
  }

  const droppedIds = new Set<string>();
  const droppedSentences = requireArray(root.dropped).map((value): SpliceDroppedSentence => {
    const rawDropped = requireRecord(value);
    requireKeys(rawDropped, ['sentenceId', 'reason', 'message']);
    const sentence = requireAnyKnownSentence(rawDropped.sentenceId, lookup);
    if (droppedIds.has(sentence.id)) {
      throw new SpliceUserError('同一句被重复标为丢弃，请重新规划。');
    }
    if (selectedIds.has(sentence.id)) {
      throw new SpliceUserError('同一句不能既进成片又被丢弃，请重新规划。');
    }
    if (
      typeof rawDropped.reason !== 'string'
      || !SPLICE_DROP_REASONS.has(rawDropped.reason as SpliceDropReason)
    ) {
      invalidFormat();
    }
    droppedIds.add(sentence.id);
    return {
      sentenceId: sentence.id,
      source: sentence.source,
      text: sentence.text,
      reason: rawDropped.reason as SpliceDropReason,
      message: requireLimitedString(rawDropped.message, MAX_SHORT_TEXT_CODE_POINTS),
    };
  });

  const conflicts = requireArray(root.conflicts).map((value): SpliceConflict => {
    const rawConflict = requireRecord(value);
    requireKeys(rawConflict, [
      'topic',
      'aSentenceIds',
      'bSentenceIds',
      'aText',
      'bText',
      'keptSource',
      'message',
    ]);
    const aSentences = requireKnownSentences(rawConflict.aSentenceIds, 'a', lookup, false);
    const bSentences = requireKnownSentences(rawConflict.bSentenceIds, 'b', lookup, false);
    const aText = requireLimitedString(rawConflict.aText, MAX_LONG_TEXT_CODE_POINTS);
    const bText = requireLimitedString(rawConflict.bText, MAX_LONG_TEXT_CODE_POINTS);
    assertNoRewrite(aText, directText(aSentences));
    assertNoRewrite(bText, directText(bSentences));
    const keptSource = rawConflict.keptSource;
    if (keptSource !== null && keptSource !== 'a' && keptSource !== 'b') invalidFormat();
    const aSelected = aSentences.some((sentence) => selectedIds.has(sentence.id));
    const bSelected = bSentences.some((sentence) => selectedIds.has(sentence.id));
    if (
      (keptSource === null && (aSelected || bSelected))
      || (keptSource === 'a' && bSelected)
      || (keptSource === 'b' && aSelected)
    ) {
      throw new SpliceUserError('模型把互相冲突的说法都拼进去了，已拒绝。');
    }
    return {
      code: 'factual-conflict',
      topic: requireLimitedString(rawConflict.topic, MAX_SHORT_TEXT_CODE_POINTS),
      aSentenceIds: aSentences.map((sentence) => sentence.id),
      bSentenceIds: bSentences.map((sentence) => sentence.id),
      aText,
      bText,
      keptSource,
      message: requireLimitedString(rawConflict.message, MAX_SHORT_TEXT_CODE_POINTS),
    };
  });

  for (const sentence of lookup.all.values()) {
    if (!selectedIds.has(sentence.id) && !droppedIds.has(sentence.id)) {
      droppedIds.add(sentence.id);
      droppedSentences.push({
        sentenceId: sentence.id,
        source: sentence.source,
        text: sentence.text,
        reason: 'off-beat',
        message: '这次没有选进成片',
      });
    }
  }

  const mergedClips = mergeAdjacentSpliceClips(clips, input.catalogA, input.catalogB);
  const cutWindows = computeSpliceCutWindows({
    clips: mergedClips,
    catalogA: input.catalogA,
    catalogB: input.catalogB,
    durationA: input.durationA,
    durationB: input.durationB,
  });
  const windowDurations = cutWindows.map((window) => window.end - window.start);
  const previewDurationSeconds = windowDurations.reduce((total, duration) => (
    total + duration
  ), 0);
  if (previewDurationSeconds > MAX_DURATION_RATIO * Math.max(input.durationA, input.durationB)) {
    throw new SpliceUserError('拼出来的口播比源片长太多，请重新规划。');
  }

  const sourceSequence = mergedClips.flatMap((clip) => (
    clip.sentenceIds.map(() => clip.source)
  ));
  const actualSwitches = mergedClips.reduce((count, clip, index) => (
    index > 0 && clip.source !== mergedClips[index - 1].source ? count + 1 : count
  ), 0);

  return {
    topic,
    clips: mergedClips,
    droppedSentences,
    conflicts,
    previewScript: mergedClips.map((clip, index) => ({
      order: clip.order,
      source: clip.source,
      beat: clip.beat,
      text: clip.text,
      durationSeconds: windowDurations[index],
    })),
    previewDurationSeconds,
    cutWindows,
    sourceSequence,
    actualSwitches,
  };
}

const SCRIPT_FUSION_UNDERSTANDING_KEYS = [
  'audience',
  'fusionAngle',
  'product',
  'sourceASummary',
  'sourceBSummary',
] as const;

const SCRIPT_FUSION_MAIN_TRACK_KEYS = [
  'endId',
  'startId',
] as const;

const SCRIPT_FUSION_REPLACEMENT_KEYS = [
  'aEndId',
  'aStartId',
  'bEndId',
  'bStartId',
] as const;

const SCRIPT_FUSION_QUALITY_KEYS = [
  'completeSentences',
  'forwardNarrative',
  'naturalEnding',
  'noDuplicateMeaning',
  'singleOpening',
] as const;

function requireExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): void {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (
    actual.length !== sortedExpected.length
    || actual.some((key, index) => key !== sortedExpected[index])
  ) {
    invalidFormat();
  }
}

function parseNarrativeUnderstanding(value: unknown): SpliceNarrativeUnderstanding {
  const record = requireRecord(value);
  requireExactKeys(record, SCRIPT_FUSION_UNDERSTANDING_KEYS);
  return {
    product: requireLimitedString(record.product, 200),
    audience: requireLimitedString(record.audience, 300),
    sourceASummary: requireLimitedString(record.sourceASummary, 800),
    sourceBSummary: requireLimitedString(record.sourceBSummary, 800),
    fusionAngle: requireLimitedString(record.fusionAngle, 500),
  };
}

function parseQualityChecks(value: unknown): SpliceQualityChecks {
  const record = requireRecord(value);
  requireExactKeys(record, SCRIPT_FUSION_QUALITY_KEYS);
  for (const key of SCRIPT_FUSION_QUALITY_KEYS) {
    if (record[key] !== true) {
      throw new SpliceUserError('模型自检没有全部通过，已拒绝这版口播，请换一版。');
    }
  }
  return {
    completeSentences: true,
    singleOpening: true,
    forwardNarrative: true,
    noDuplicateMeaning: true,
    naturalEnding: true,
  };
}

function fingerprintScriptFusionTimeline(input: {
  understanding: SpliceNarrativeUnderstanding;
  clips: readonly SplicePlanClip[];
  cutWindows: readonly { source: VideoRemixSource; start: number; end: number }[];
}): string {
  return createHash('sha256').update(JSON.stringify({
    schemaVersion: 3,
    strategy: 'a-main-b-semantic-replacement',
    understanding: input.understanding,
    timeline: input.clips.map((clip, index) => ({
      order: clip.order,
      source: clip.source,
      sentenceIds: clip.sentenceIds,
      text: clip.text,
      cut: input.cutWindows[index],
    })),
  }), 'utf8').digest('hex');
}

export function validateScriptFusionModelResponse(input: {
  catalogA: readonly SpliceCatalogSentence[];
  catalogB: readonly SpliceCatalogSentence[];
  durationA: number;
  durationB: number;
  raw: unknown;
}): ValidatedScriptFusionPlan {
  if (
    !Number.isFinite(input.durationA)
    || input.durationA <= 0
    || !Number.isFinite(input.durationB)
    || input.durationB <= 0
  ) {
    throw new SpliceUserError('口播音频时长无效，请重新识别');
  }

  const lookup = createCatalogLookup(input.catalogA, input.catalogB);
  const root = requireRecord(input.raw);
  if (root.decision === 'refuse') {
    throw scriptFusionRefusalError(root, input.catalogA, input.catalogB);
  }
  requireExactKeys(root, [
    'schemaVersion',
    'decision',
    'understanding',
    'mainTrack',
    'replacements',
    'qualityChecks',
  ]);
  if (root.schemaVersion !== 3 || root.decision !== 'splice') invalidFormat();

  const understanding = parseNarrativeUnderstanding(root.understanding);
  const qualityChecks = parseQualityChecks(root.qualityChecks);
  const mainTrack = requireRecord(root.mainTrack);
  requireExactKeys(mainTrack, SCRIPT_FUSION_MAIN_TRACK_KEYS);
  if (typeof mainTrack.startId !== 'string' || typeof mainTrack.endId !== 'string') {
    invalidFormat();
  }
  const mainStart = lookup.a.get(mainTrack.startId);
  const mainEnd = lookup.a.get(mainTrack.endId);
  if (!mainStart || !mainEnd || mainEnd.index < mainStart.index) {
    throw new SpliceUserError(
      'A 主线范围不存在或发生倒序，已拒绝这版规划。',
    );
  }

  const rawReplacements = requireArray(root.replacements);
  if (
    rawReplacements.length < MIN_SCRIPT_FUSION_REPLACEMENTS
    || rawReplacements.length > MAX_SCRIPT_FUSION_REPLACEMENTS
  ) {
    throw new SpliceUserError(
      `B 至少需要 ${MIN_SCRIPT_FUSION_REPLACEMENTS} 个、最多 ${MAX_SCRIPT_FUSION_REPLACEMENTS} 个语义替换片段。`,
    );
  }

  const replacedAIds = new Set<string>();
  let previousAEndIndex = -1;
  let previousBEndIndex = -1;
  const replacements = rawReplacements.map((value, order) => {
    const replacement = requireRecord(value);
    requireExactKeys(replacement, SCRIPT_FUSION_REPLACEMENT_KEYS);
    if (
      typeof replacement.aStartId !== 'string'
      || typeof replacement.aEndId !== 'string'
      || typeof replacement.bStartId !== 'string'
      || typeof replacement.bEndId !== 'string'
    ) {
      invalidFormat();
    }
    const aFirst = lookup.a.get(replacement.aStartId);
    const aLast = lookup.a.get(replacement.aEndId);
    const bFirst = lookup.b.get(replacement.bStartId);
    const bLast = lookup.b.get(replacement.bEndId);
    if (
      !aFirst || !aLast || aLast.index < aFirst.index
      || !bFirst || !bLast || bLast.index < bFirst.index
    ) {
      throw new SpliceUserError(
        '语义替换使用了不存在或倒序的句子范围，已拒绝这版规划。',
      );
    }
    if (aFirst.index <= mainStart.index || aLast.index >= mainEnd.index) {
      throw new SpliceUserError(
        'B 只能替换 A 主线内部片段，开场与收束必须保留 A。',
      );
    }
    if (order > 0 && aFirst.index <= previousAEndIndex + 1) {
      throw new SpliceUserError(
        '两处 B 增补之间没有保留 A 主线片段，已拒绝名义交叉。',
      );
    }
    if (bFirst.index <= previousBEndIndex) {
      throw new SpliceUserError(
        'B 源画面发生复用、重叠或倒退，已拒绝这版规划。',
      );
    }
    const aSentences = input.catalogA.slice(aFirst.index, aLast.index + 1);
    const bSentences = input.catalogB.slice(bFirst.index, bLast.index + 1);
    if (aSentences.length === 0 || bSentences.length === 0) {
      throw new SpliceUserError('语义替换范围为空，已拒绝这版规划。');
    }
    for (const sentence of aSentences) {
      replacedAIds.add(sentence.id);
    }
    previousAEndIndex = aLast.index;
    previousBEndIndex = bLast.index;
    return { aFirst, aLast, bSentences };
  });

  const compiledRanges: Array<{
    source: VideoRemixSource;
    sentences: readonly SpliceCatalogSentence[];
  }> = [];
  let aCursor = mainStart.index;
  for (const replacement of replacements) {
    compiledRanges.push({
      source: 'a',
      sentences: input.catalogA.slice(aCursor, replacement.aFirst.index),
    });
    compiledRanges.push({ source: 'b', sentences: replacement.bSentences });
    aCursor = replacement.aLast.index + 1;
  }
  compiledRanges.push({
    source: 'a',
    sentences: input.catalogA.slice(aCursor, mainEnd.index + 1),
  });

  const selectedIds = new Set<string>();
  const clips = compiledRanges.map(({ source, sentences }, order): SplicePlanClip => {
    const first = sentences[0];
    const last = sentences.at(-1);
    if (!first || !last) {
      throw new SpliceUserError(
        'A 主线在 B 增补之间出现空段，已拒绝这版规划。',
      );
    }
    for (const sentence of sentences) {
      if (selectedIds.has(sentence.id)) {
        throw new SpliceUserError(
          '规划里的源画面发生复用、重叠或倒退，已拒绝这版规划。',
        );
      }
      selectedIds.add(sentence.id);
    }
    return {
      order,
      source,
      sentenceIds: sentences.map((sentence) => sentence.id),
      text: directText(sentences),
      start: first.start,
      end: last.end,
      beat: order === 0 ? 'opening' : order === compiledRanges.length - 1 ? 'cta' : 'other',
    };
  });

  const clipCount: Record<VideoRemixSource, number> = { a: 0, b: 0 };
  clips.forEach((clip) => { clipCount[clip.source] += 1; });
  if (
    clips.length < MIN_SCRIPT_FUSION_CLIPS
    || clips.length > MAX_SCRIPT_FUSION_CLIPS
    || clipCount.a < MIN_SCRIPT_FUSION_CLIPS_PER_SOURCE
    || clipCount.b < MIN_SCRIPT_FUSION_CLIPS_PER_SOURCE
  ) {
    throw new SpliceUserError(
      `确定性时间线需要 ${MIN_SCRIPT_FUSION_CLIPS}–${MAX_SCRIPT_FUSION_CLIPS} 段，且 A、B 各至少 ${MIN_SCRIPT_FUSION_CLIPS_PER_SOURCE} 段。`,
    );
  }

  const cutWindows = computeSpliceCutWindows({
    clips,
    catalogA: input.catalogA,
    catalogB: input.catalogB,
    durationA: input.durationA,
    durationB: input.durationB,
  });
  const windowDurations = cutWindows.map((window) => window.end - window.start);
  windowDurations.forEach((duration, index) => {
    if (duration > MAX_SCRIPT_FUSION_CLIP_SECONDS + 0.02) {
      throw new SpliceUserError(
        `第 ${index + 1} 段超过 ${MAX_SCRIPT_FUSION_CLIP_SECONDS} 秒，请在完整意群边界重新规划。`,
      );
    }
  });
  const previewDurationSeconds = windowDurations.reduce(
    (total, duration) => total + duration,
    0,
  );
  const minimumDurationSeconds = Math.min(input.durationA, input.durationB);
  if (previewDurationSeconds + 0.05 < minimumDurationSeconds) {
    throw new SpliceUserError(
      `成片约 ${previewDurationSeconds.toFixed(1)} 秒，低于较短源视频 ${minimumDurationSeconds.toFixed(1)} 秒，已拒绝缩水成片。`,
    );
  }
  if (previewDurationSeconds > input.durationA + input.durationB + 0.05) {
    throw new SpliceUserError('拼接范围超过两条源素材的总可用时长，请重新规划。');
  }

  const sourceDurations: Record<VideoRemixSource, number> = { a: 0, b: 0 };
  cutWindows.forEach((window, index) => {
    sourceDurations[window.source] += windowDurations[index];
  });
  const minimumSourceContribution = minimumDurationSeconds
    * MIN_SCRIPT_FUSION_SOURCE_RATIO;
  if (
    sourceDurations.a + 0.02 < minimumSourceContribution
    || sourceDurations.b + 0.02 < minimumSourceContribution
  ) {
    throw new SpliceUserError(
      `A、B 各至少需要贡献 ${minimumSourceContribution.toFixed(1)} 秒，已拒绝名义混合。`,
    );
  }

  const droppedSentences: SpliceDroppedSentence[] = [];
  for (const sentence of lookup.all.values()) {
    if (!selectedIds.has(sentence.id)) {
      const replacedByB = sentence.source === 'a' && replacedAIds.has(sentence.id);
      droppedSentences.push({
        sentenceId: sentence.id,
        source: sentence.source,
        text: sentence.text,
        reason: replacedByB ? 'weaker-take' : 'off-beat',
        message: replacedByB
          ? '此处已用语义匹配的 B 原声原画替换，A 主线位置保持不变'
          : '未进入本版成片，原识别内容仍完整保留',
      });
    }
  }
  const timelineFingerprint = fingerprintScriptFusionTimeline({
    understanding,
    clips,
    cutWindows,
  });

  return {
    topic: understanding.product,
    understanding,
    qualityChecks,
    clips,
    droppedSentences,
    conflicts: [],
    previewScript: clips.map((clip, index) => ({
      order: clip.order,
      source: clip.source,
      beat: clip.beat,
      text: clip.text,
      durationSeconds: windowDurations[index],
      sourceStartSeconds: cutWindows[index].start,
      sourceEndSeconds: cutWindows[index].end,
    })),
    previewDurationSeconds,
    minimumDurationSeconds,
    cutWindows,
    sourceSequence: clips.map((clip) => clip.source),
    actualSwitches: clips.length - 1,
    timelineFingerprint,
  };
}
