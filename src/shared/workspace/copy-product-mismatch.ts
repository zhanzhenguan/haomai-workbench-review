import {normalizedProductName} from '../product-names.js';

export interface CopyProductEntry {
  name: string;
  aliases: readonly string[];
}

const keyOf = (text: string) => normalizedProductName(text.normalize('NFKC'));
const isKeyword = (word: string) => /\p{L}/u.test(word) && Array.from(word).length >= 2;
const escapeRegex = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const scriptHeading = /^\s*脚本\s*\d*\s*[：:]\s*(.+?)\s*$/u;

export function splitCopyProductScript(text: string) {
  const lines = text.split(/\r?\n/u).filter(line => line.trim());
  for (const [index, line] of lines.slice(0, 2).entries()) {
    const heading = scriptHeading.exec(line)?.[1];
    if (heading) return {heading, body: lines.slice(index + 1).join('\n')};
  }
  return {heading: '', body: text};
}

function keywords(label: string): string[] {
  const word = keyOf(label);
  if (!isKeyword(word)) return [];
  // 膏、霜的口播常把品名缩成最后的主料，或者只留最后一字和剂型。
  const shortForm = /([\p{Script=Han}]{2})([膏霜])$/u.exec(word);
  return shortForm ? [word, shortForm[1], shortForm[0], shortForm[0].slice(-2)] : [word];
}

export function createCopyProductMatcher(catalog: readonly CopyProductEntry[]) {
  const labels = new Map<string, Set<string>>();
  const owners = new Map<string, Set<string>>();
  const ownWords = new Map<string, Set<string>>();
  function add(index: Map<string, Set<string>>, key: string, name: string) {
    if (!index.has(key)) index.set(key, new Set());
    index.get(key)!.add(name);
  }
  for (const {name, aliases} of catalog) {
    const words = new Set<string>();
    const spellings = [name, ...aliases].map(keyOf);
    for (const label of [name, ...aliases]) {
      const parts = keywords(label);
      if (!parts.length) continue;
      add(labels, parts[0], name);
      for (const word of parts) words.add(word);
      // 秋梨膏、枇杷秋梨膏和带品牌的完整写法并存，才把新增的两字也认作简称。
      const compound = /^(\p{Script=Han}{2})(\p{Script=Han}{2}[膏霜])$/u.exec(parts[0]);
      if (compound && spellings.includes(compound[2]) &&
          spellings.some(spelling => spelling.length > parts[0].length && spelling.endsWith(parts[0]))) {
        words.add(compound[1]);
      }
    }
    for (const word of words) {
      add(owners, word, name);
      add(ownWords, name, word);
    }
  }
  const terms = [...owners.keys()].sort((a, b) => b.length - a.length).map(escapeRegex);
  const pattern = terms.length ? new RegExp(terms.join('|'), 'gu') : undefined;

  function identify(heading: string) {
    const key = keyOf(heading);
    const base = key.replace(/\d+$/u, '');
    const matches = labels.get(key) ?? labels.get(base) ?? owners.get(key) ?? owners.get(base);
    return matches?.size === 1 ? matches.values().next().value : undefined;
  }

  function mismatch(heading: string, body: string): {product: string; count: number} | undefined {
    const expected = identify(heading);
    if (!expected || !pattern) return;
    const text = body.normalize('NFKC').toLowerCase().replace(/[()\p{Zs}-]/gu, '');
    if ([...ownWords.get(expected)!].some(word => text.includes(word))) return;

    const counts = new Map<string, number>();
    for (const [word] of text.matchAll(pattern)) {
      const matches = owners.get(word)!;
      if (matches.size !== 1) continue;
      const product = matches.values().next().value!;
      counts.set(product, (counts.get(product) ?? 0) + 1);
    }
    const candidates = [...counts].filter(([, count]) => count >= 2);
    if (candidates.length === 1) {
      const [product, count] = candidates[0];
      return {product, count};
    }
  }

  return {identify, mismatch};
}
