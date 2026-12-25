export interface ProductAlias {alias: string; product: string}
export const normalizedProductName = (value: string) => value.normalize('NFC').replace(/[\p{P}\p{Z}\s]/gu, '').toLocaleLowerCase();
/** Exact product names or an unambiguous registered alias; never a substring. */
export function sameProduct(expected: string, actual: string, aliases: readonly ProductAlias[] = []): boolean {
  const left=normalizedProductName(expected||''),right=normalizedProductName(actual||'');
  if(!left||!right)return false;
  if(left===right)return true;
  const resolve=(name:string)=>{
    const matches=new Set(aliases.filter(a=>normalizedProductName(a.alias)===name).map(a=>normalizedProductName(a.product)).filter(Boolean));
    return matches.size?matches:new Set([name]);
  };
  const a=resolve(left),b=resolve(right);return a.size===1&&b.size===1&&[...a][0]===[...b][0];
}
/** One immutable catalog snapshot, reused for the many comparisons in a sheet. */
export function createProductMatcher(aliases: readonly ProductAlias[] = []) {
  const names = new Map<string, string>();
  const normalize = (value: string) => {
    if (!names.has(value)) names.set(value, normalizedProductName(value || ''));
    return names.get(value)!;
  };
  const targets = new Map<string, Set<string>>();
  for (const row of aliases) {
    const alias = normalize(row.alias), product = normalize(row.product);
    if (!product) continue;
    if (!targets.has(alias)) targets.set(alias, new Set());
    targets.get(alias)!.add(product);
  }
  const resolve = (name: string) => {
    const matches = targets.get(name);
    return matches ? matches.size === 1 ? matches.values().next().value : undefined : name;
  };
  return (expected: string, actual: string): boolean => {
    const left = normalize(expected), right = normalize(actual);
    if (!left || !right) return false;
    if (left === right) return true;
    const a = resolve(left), b = resolve(right);
    return a !== undefined && a === b;
  };
}
export const productMismatch = (actual: string, expected: string) => `这个链接是「${actual}」，这条片子是「${expected}」，对不上`;
