const recordCaughtError = (..._args: unknown[]) => {};
const diagnosticStep = <T>(_area: string, _key: string, work: () => T): T => work();
const diagnosticRejection = (_area: string, _key: string, work?: (error: unknown) => unknown) => (error: unknown) => work?.(error);
import {
  parseRecognizedSentences,
  parseRecognizedTokens,
  SpliceUserError,
  type AsrResult,
  type RecognizedSentence,
  type RecognizedToken,
  type SpliceCatalogSentence,
  type VideoRemixSource,
} from './remix-contracts.js';

const MAX_SPLICE_SENTENCES_PER_SOURCE = 200;
const SAFE_PAUSE_SECONDS = 0.32;
const NEXT_UTTERANCE_LEAD_SECONDS = 0.08;
const TIMING_EPSILON = 0.000_001;
const TIME_PRECISION = 1_000_000;

function roundTime(value: number): number {
  return Math.round(value * TIME_PRECISION) / TIME_PRECISION;
}

function sourceName(source: VideoRemixSource): string {
  if (source === 'a') return '视频 A';
  if (source === 'b') return '视频 B';
  throw new SpliceUserError('口播来源无效，请重新开始混剪');
}

interface SpokenUnit {
  text: string;
  start: number;
  end: number;
}

function canonicalText(tokens: readonly RecognizedToken[]): string {
  return tokens.map((token) => token.text).join('');
}

function takeSentenceTokens(
  sentence: RecognizedSentence,
  tokens: readonly RecognizedToken[],
  startIndex: number,
): { sentenceTokens: RecognizedToken[]; nextIndex: number } {
  const expected = sentence.text.trim();
  const sentenceTokens: RecognizedToken[] = [];
  let actual = '';
  let index = startIndex;

  while (actual.length < expected.length && index < tokens.length) {
    const token = tokens[index];
    if (!expected.startsWith(actual + token.text)) break;
    sentenceTokens.push(token);
    actual += token.text;
    index += 1;
  }
  if (
    actual !== expected
    || sentenceTokens.length === 0
    || sentenceTokens.some((token) => (
      token.start + TIMING_EPSILON < sentence.start
      || token.start >= sentence.end
    ))
  ) {
    throw new Error('sentence-token-mismatch');
  }
  return { sentenceTokens, nextIndex: index };
}

function splitAtSafePauses(
  sentence: RecognizedSentence,
  tokens: readonly RecognizedToken[],
): SpokenUnit[] {
  const units: SpokenUnit[] = [];
  let unitStartIndex = 0;
  let unitStartTime = sentence.start;

  for (let index = 0; index < tokens.length - 1; index += 1) {
    const gap = tokens[index + 1].start - tokens[index].start;
    if (gap + TIMING_EPSILON < SAFE_PAUSE_SECONDS) continue;
    const boundary = roundTime(
      tokens[index + 1].start
      - Math.min(NEXT_UTTERANCE_LEAD_SECONDS, gap / 3),
    );
    if (boundary <= unitStartTime || boundary >= sentence.end) continue;
    units.push({
      text: canonicalText(tokens.slice(unitStartIndex, index + 1)),
      start: unitStartTime,
      end: boundary,
    });
    unitStartIndex = index + 1;
    unitStartTime = boundary;
  }

  units.push({
    text: canonicalText(tokens.slice(unitStartIndex)),
    start: unitStartTime,
    end: sentence.end,
  });
  return units;
}

function buildSpokenUnits(
  sentences: readonly RecognizedSentence[],
  tokens: readonly RecognizedToken[],
): SpokenUnit[] {
  const units: SpokenUnit[] = [];
  let tokenIndex = 0;
  for (const sentence of sentences) {
    const taken = takeSentenceTokens(sentence, tokens, tokenIndex);
    units.push(...splitAtSafePauses(sentence, taken.sentenceTokens));
    tokenIndex = taken.nextIndex;
  }
  if (tokenIndex !== tokens.length) throw new Error('unassigned-tokens');
  return units;
}

export function buildSpliceCatalog(
  asr: AsrResult,
  source: VideoRemixSource,
): SpliceCatalogSentence[] {
  const name = sourceName(source);
  let sentences;
  try {
    sentences = parseRecognizedSentences(asr?.sentences, asr?.durationSeconds);
  } catch (__haomaiDiagnosticError124) { recordCaughtError("videoRemix", "src/main/videoRemix/spliceCatalog.ts:124", __haomaiDiagnosticError124);
    throw new SpliceUserError(`${name} 识别结果无效，请重试识别`);
  }

  if (sentences.length === 0) {
    throw new SpliceUserError(`${name} 没有识别出完整口播句子`);
  }

  let units: SpokenUnit[] = sentences.map((sentence) => ({ ...sentence }));
  if (asr.tokens !== undefined) {
    try {
      const tokens = parseRecognizedTokens(asr.tokens, asr.durationSeconds);
      const sentenceText = sentences.map((sentence) => sentence.text).join('').trim();
      const tokenText = canonicalText(tokens).trim();
      if (sentenceText !== tokenText) throw new Error('transcript-mismatch');
      units = buildSpokenUnits(sentences, tokens);
    } catch (__haomaiDiagnosticError140) { recordCaughtError("videoRemix", "src/main/videoRemix/spliceCatalog.ts:140", __haomaiDiagnosticError140);
      throw new SpliceUserError(`${name} 识别文本和时间对不上，请换一条录制或重试识别`);
    }
  }

  if (units.length > MAX_SPLICE_SENTENCES_PER_SOURCE) {
    throw new SpliceUserError('口播句子太多，请换更短的录制');
  }

  return units.map((sentence, index) => ({
    id: `${source}-${String(index + 1).padStart(4, '0')}`,
    source,
    index,
    text: sentence.text,
    start: sentence.start,
    end: sentence.end,
    durationSeconds: roundTime(sentence.end - sentence.start),
  }));
}
