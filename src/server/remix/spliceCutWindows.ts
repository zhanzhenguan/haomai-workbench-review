import {
  SpliceUserError,
  type SpliceCatalogSentence,
  type SpliceCutWindow,
  type SplicePlanClip,
  type VideoRemixSource,
} from './remix-contracts.js';
// Same precision as the desktop/legacy planner; no media code runs on the server.
const CUT_TIME_PRECISION = 1_000_000;

const MAX_SPLICE_CUT_PADDING_SECONDS = 0.08;

function roundCutTime(value: number): number {
  return Math.round(value * CUT_TIME_PRECISION) / CUT_TIME_PRECISION;
}

function requireDuration(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new SpliceUserError('口播音频时长无效，请重新识别');
  }
  return value;
}

function sentenceMap(
  catalog: readonly SpliceCatalogSentence[],
  source: VideoRemixSource,
): Map<string, SpliceCatalogSentence> {
  const mapped = new Map<string, SpliceCatalogSentence>();
  for (const sentence of catalog) {
    if (sentence.source !== source || mapped.has(sentence.id)) {
      throw new SpliceUserError('口播句子目录无效，请重新识别');
    }
    mapped.set(sentence.id, sentence);
  }
  return mapped;
}

function safeSentence(
  id: string | undefined,
  source: VideoRemixSource,
  mapped: ReadonlyMap<string, SpliceCatalogSentence>,
): SpliceCatalogSentence {
  const sentence = id ? mapped.get(id) : undefined;
  if (!sentence || sentence.source !== source) {
    throw new SpliceUserError(
      '规划用到了识别结果里不存在的句子，已拒绝导出，请重新规划。',
    );
  }
  return sentence;
}

function surroundingGapBefore(
  catalog: readonly SpliceCatalogSentence[],
  first: SpliceCatalogSentence,
): number {
  let previous: SpliceCatalogSentence | undefined;
  for (const sentence of catalog) {
    if (
      sentence.start < first.start
      && (!previous || sentence.start >= previous.start)
    ) {
      previous = sentence;
    }
  }
  return Math.max(0, first.start - (previous?.end ?? 0));
}

function surroundingGapAfter(
  catalog: readonly SpliceCatalogSentence[],
  last: SpliceCatalogSentence,
  sourceDuration: number,
): number {
  let next: SpliceCatalogSentence | undefined;
  for (const sentence of catalog) {
    if (
      sentence.start > last.start
      && (!next || sentence.start < next.start)
    ) {
      next = sentence;
    }
  }
  return Math.max(0, (next?.start ?? sourceDuration) - last.end);
}

export function computeSpliceCutWindows(input: {
  clips: readonly SplicePlanClip[];
  catalogA: readonly SpliceCatalogSentence[];
  catalogB: readonly SpliceCatalogSentence[];
  durationA: number;
  durationB: number;
}): SpliceCutWindow[] {
  const durationA = requireDuration(input.durationA);
  const durationB = requireDuration(input.durationB);
  const maps = {
    a: sentenceMap(input.catalogA, 'a'),
    b: sentenceMap(input.catalogB, 'b'),
  };
  const catalogs = { a: input.catalogA, b: input.catalogB };
  const durations = { a: durationA, b: durationB };
  const previousWindowEnd: Record<VideoRemixSource, number> = { a: 0, b: 0 };

  return input.clips.map((clip, index) => {
    if (clip.source !== 'a' && clip.source !== 'b') {
      throw new SpliceUserError(`第 ${index + 1} 段口播来源无效`);
    }
    const first = safeSentence(clip.sentenceIds[0], clip.source, maps[clip.source]);
    const last = safeSentence(clip.sentenceIds.at(-1), clip.source, maps[clip.source]);
    const duration = durations[clip.source];
    const gapBefore = surroundingGapBefore(catalogs[clip.source], first);
    const gapAfter = surroundingGapAfter(catalogs[clip.source], last, duration);
    const lead = Math.min(MAX_SPLICE_CUT_PADDING_SECONDS, 0.5 * gapBefore);
    const trail = Math.min(MAX_SPLICE_CUT_PADDING_SECONDS, 0.5 * gapAfter);
    const paddedStart = Math.max(
      0,
      first.start - lead,
      previousWindowEnd[clip.source],
    );
    const paddedEnd = Math.min(duration, last.end + trail);
    const start = Math.max(
      previousWindowEnd[clip.source],
      Math.min(duration, roundCutTime(paddedStart)),
    );
    const end = Math.min(duration, Math.max(0, roundCutTime(paddedEnd)));

    if (
      !Number.isFinite(start)
      || !Number.isFinite(end)
      || start < 0
      || end > duration
      || end <= start
    ) {
      throw new SpliceUserError(`第 ${index + 1} 段切点无法安全切开`);
    }
    previousWindowEnd[clip.source] = end;
    return { source: clip.source, start, end };
  });
}
