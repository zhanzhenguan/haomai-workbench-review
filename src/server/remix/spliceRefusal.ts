import { SpliceUserError, type SpliceCatalogSentence } from './remix-contracts.js';

export const SPLICE_REFUSAL_FORMAT = `无法完成时返回 JSON，并按真实原因分类，不得把剪辑困难说成产品不同：
{"schemaVersion":3,"decision":"refuse","refusalCode":"no-coherent-plan","reason":"具体哪些原句或要求无法同时满足"}
refusalCode 只能为 different-product（两边有明确互斥的产品身份）、insufficient-boundaries（缺少完整意群边界）、no-coherent-plan（无法形成连贯方案）。
只有 different-product 还必须包含 productEvidence：{"aSentenceId":"a-0001","aQuote":"A 中直接识别产品的原文","bSentenceId":"b-0001","bQuote":"B 中直接识别另一产品的原文"}。证据必须来自指定句子的原文，不能用不同优惠、侧重、工艺介绍或识别错字当成产品不同。`;

export function scriptFusionRefusalError(
  root: Record<string, unknown>,
  catalogA: readonly SpliceCatalogSentence[],
  catalogB: readonly SpliceCatalogSentence[],
): SpliceUserError {
  const invalid = () => new SpliceUserError('模型未返回可核验的拒绝原因，请重新规划');
  const expectedKeys = ['schemaVersion', 'decision', 'reason',
    ...(root.refusalCode === undefined ? [] : ['refusalCode']),
    ...(root.refusalCode === 'different-product' ? ['productEvidence'] : [])];
  if (Object.keys(root).length !== expectedKeys.length
    || !expectedKeys.every(key => Object.hasOwn(root, key))) return invalid();
  if (root.schemaVersion !== 3 || typeof root.reason !== 'string'
    || !root.reason.trim() || [...root.reason].length > 400) return invalid();
  const reason = root.reason.trim();
  if (root.refusalCode === undefined) {
    // Older/generic responses never establish a product mismatch.
    return new SpliceUserError(
      '模型未给出可核验的失败分类，暂未形成合格剪辑方案。请重新规划。',
      '未提供产品差异证据或具体剪辑限制',
    );
  }
  if (root.refusalCode === 'different-product') {
    const evidence = root.productEvidence;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return invalid();
    const data = evidence as Record<string, unknown>;
    if (Object.keys(data).length !== 4
      || !['aSentenceId', 'bSentenceId', 'aQuote', 'bQuote'].every(key => Object.hasOwn(data, key))) return invalid();
    const a = catalogA.find((sentence) => sentence.id === data.aSentenceId);
    const b = catalogB.find((sentence) => sentence.id === data.bSentenceId);
    if (!a || !b || typeof data.aQuote !== 'string' || typeof data.bQuote !== 'string'
      || !data.aQuote.trim() || !data.bQuote.trim()
      || data.aQuote.length > 200 || data.bQuote.length > 200
      || !a.text.includes(data.aQuote) || !b.text.includes(data.bQuote)
      || data.aQuote === data.bQuote) return invalid();
    const detail = `${reason}（A：${data.aQuote}；B：${data.bQuote}）`;
    return new SpliceUserError(`模型判断两条口播的产品存在差异：${detail}。没有生成成片。`, detail);
  }
  if (root.refusalCode === 'insufficient-boundaries') {
    return new SpliceUserError(`缺少可安全替换的完整意群：${reason}。没有生成成片。`, reason);
  }
  if (root.refusalCode === 'no-coherent-plan') {
    return new SpliceUserError(`暂未找到连贯的混剪方案：${reason}。没有生成成片。`, reason);
  }
  return invalid();
}
