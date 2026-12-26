// 从文件名里取“产品叫法”，给同事选完产品后记住用。
// 11-03：达人名和日期不能当叫法（“安然→白芸豆”“周周见→10月22日”都是这样记错的）。
// 按“-”和空格切段，跳过开头日期、号名里有的段（达人）、太短太长和纯字母数字的段，取第一段。
// 没有“-”也没有空格的整段文件名（如“汽车除味剂1.mp4”）不当叫法。
const datePrefix = /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\.\d{1,2})(?!\d)[.\s-]*/u;
const dateLike = /^\d{1,2}月\d{1,2}日$|^\d+(?:\.\d+)+$/u;

export function productWordFrom(name: string, accountNames: readonly string[]) {
  const file = String(name || '').split(/[\\/]/).pop() || '';
  const base = file.replace(/\.[A-Za-z0-9]{2,4}$/, '').normalize('NFKC').replace(/[‐‑‒–—﹘﹣－]/gu, '-').replace(datePrefix, '').trim();
  if (!/[\s-]/.test(base)) return '';
  for (const part of base.split(/[\s-]+/)) {
    const word = part.replace(/[(][^)]*[)]\d*$/u, '').replace(/\d*ai$/iu, '').trim();
    const length = Array.from(word).length;
    if (length < 2 || length > 12 || /^[a-z\d_]+$/iu.test(word) || dateLike.test(word)) continue;
    if (accountNames.some(account => account.includes(word))) continue;
    return word;
  }
  return '';
}

// 服务器记叫法前再挡一次：叫法像日期、产品像日期或“待…”都不记。达人名由服务器按全组号名挡。
export function aliasLooksWrong(alias: string, product: string) {
  return dateLike.test(alias.trim()) || /^\d{1,2}月\d{1,2}日$|^待/u.test(product.trim());
}
