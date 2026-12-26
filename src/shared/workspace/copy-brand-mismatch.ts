// 产品写的牌子和文案正文讲的牌子对不上（11-29）。
// 宋清和 22 条：产品“药知堂氨基丁酸”，正文是别家原稿“诺特兰德氨基丁酸”。数字人照正文念，挂车却是药知堂。
// 11-21 的 copy-product-mismatch 只比产品种类：正文里出现“氨基丁酸”就算对上，所以一条都没提醒到。
// 认法照剪辑中枢 11-29 定的 brand_pick.py：
// - 产品名里带了牌子，正文一次都没提这个牌子，正文又明写“别家牌子＋这款产品”（牌子后面 8 个字以内跟着产品名），才算对不上；
// - 正文提了自己牌子的，只有别家这款写得比自己牌子还多（至少两处）才算（半改的稿子）；
// - 说别家时只提一句牌子名、后面没跟这款产品的，不算；
// - 凡士林既是牌子也是成分名（“凡士林精华成分”），只在产品名里认。

export const copyBrands: readonly string[] = [
  '诺特兰德', '药知堂', '修正', '仁和', '同仁堂', '北京同仁堂', '九芝堂', '汤臣倍健', '李时珍', '百舞艾心', '秦老灶',
  '途阳', '凡士林', '舒亿加', '牛友约', '活力28', '活力二八', '诺特', '森林季节', '怡禧堂', '贵州百灵', '百灵鸟',
  // 11-29 用户：黄芪霜三家之一，原来的牌子表里没有。
  '思真',
];
const aliases: Readonly<Record<string, string>> = {百灵鸟: '贵州百灵', 诺特: '诺特兰德', 北京同仁堂: '同仁堂', 活力二八: '活力28'};
const titleOnly = new Set(['凡士林']);
const nearChars = 8;

export interface CopyBrandMismatch {
  /** 产品名里的牌子 */
  productBrand: string;
  /** 正文里紧跟着这款产品写的牌子 */
  copyBrand: string;
  /** 正文讲的产品，牌子＋产品名去掉牌子后的部分，如“诺特兰德氨基丁酸” */
  copyProduct: string;
  /** 正文里“别家牌子＋这款产品”出现几次 */
  count: number;
}

type Hits = Map<string, {count: number; first: number}>;
const byLength = (names: readonly string[]) => [...new Set(names)].sort((a, b) => b.length - a.length);
const allNames = byLength(copyBrands);
const bodyNames = allNames.filter(name => !titleOnly.has(name));
const escapeRegex = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 长的先认，认过的字不再算给短的（“诺特兰德”不会再算一次“诺特”）。
function scan(text: string, names: readonly string[], keep: (end: number) => boolean = () => true): Hits {
  const taken = new Uint8Array(text.length), found: Hits = new Map();
  for (const name of names) {
    for (const m of text.matchAll(new RegExp(escapeRegex(name), 'gu'))) {
      const start = m.index!, end = start + name.length;
      if (taken.subarray(start, end).some(Boolean)) continue;
      taken.fill(1, start, end);
      if (!keep(end)) continue;
      const canon = aliases[name] ?? name, hit = found.get(canon);
      found.set(canon, {count: (hit?.count ?? 0) + 1, first: Math.min(hit?.first ?? start, start)});
    }
  }
  return found;
}

const normalize = (text: string) => text.normalize('NFKC');
const cache = new Map<string, CopyBrandMismatch | null>();

export function copyBrandMismatch(product: string, body: string): CopyBrandMismatch | undefined {
  if (!product || !body) return;
  const key = product + '\u0000' + body;
  const cached = cache.get(key);
  if (cached !== undefined) return cached ?? undefined;
  const result = compute(normalize(product), normalize(body));
  if (cache.size >= 2000) cache.clear();
  cache.set(key, result ?? null);
  return result;
}

function compute(product: string, body: string): CopyBrandMismatch | undefined {
  const title = scan(product, allNames);
  if (!title.size) return;
  const [productBrand] = [...title].sort((a, b) => a[1].first - b[1].first)[0];
  const own = scan(body, allNames).get(productBrand)?.count ?? 0;
  let core = product;
  for (const name of allNames) core = core.split(name).join('');
  core = core.replace(/[^\p{Script=Han}]/gu, '');
  const grams = Array.from({length: Math.max(0, core.length - 1)}, (_, i) => core.slice(i, i + 2));
  if (!grams.length) return;
  const near = scan(body, bodyNames, end => {
    const after = body.slice(end, end + nearChars);
    return grams.some(gram => after.includes(gram));
  });
  near.delete(productBrand);
  if (!near.size) return;
  // 次数最多；一样多取先出现的
  const [copyBrand, {count}] = [...near].sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)[0];
  // 正文也提了自己的牌子：多半是拿别家比，不报。只有别家这款写得比自己牌子还多（至少两处），才是只改了一两处的半改稿
  // （11-26 林知夏一篇：一处改成药知堂，还有四处是“修正叶黄素”）。
  if (own && (count < 2 || count <= own)) return;
  return {productBrand, copyBrand, copyProduct: copyBrand + core, count};
}

/** 给同事看的一句话 */
export const copyBrandSentence = (product: string, mismatch: CopyBrandMismatch) =>
  `这篇正文讲的是${mismatch.copyProduct}，你选的产品是${product}`;
export const copyBrandWarning = (product: string, mismatch: CopyBrandMismatch) =>
  copyBrandSentence(product, mismatch) + '，挂车前请确认';
