/** One naming policy for the server, web workbench and desktop host. */
export interface VideoNameInput {
  product: string;
  filename?: string;
  copy?: string;
  talent?: string;
}
// Old Haomai's external-file parser first normalizes full-width text and dash variants.
const stem = (value = '') => value.normalize('NFKC').replace(/^.*[\\/]/u, '').replace(/\.(?:mp4|mov|m4v|mkv|avi|webm|wav|mp3|m4a)$/iu, '').replace(/[‐‑‒–—﹘﹣－]/gu, '-').replace(/\s+/gu, ' ').trim();
// Keep the existing portable-draft fileName() character policy.
const safe = (value: string) => value.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[. ]+$/u, '');
const skippedLeadCharacter = /[\p{P}\p{Z}\s]/u;
export function copyLead(value = '') {
  let lead = '';
  let count = 0;
  for (const character of value.normalize('NFKC')) {
    if (skippedLeadCharacter.test(character)) continue;
    lead += character;
    if (++count === 5) break;
  }
  return lead;
}
export function filenameTalent(filename = ''): string {
  const name = stem(filename), first = name.split('-')[0].trim();
  if (!name.includes('-') || !first || Array.from(first).length > 8 || /^[a-z\d\s_]+$/iu.test(first) || /^(?:IMG|VID|DSC|MOV|PXL|SCREEN)/iu.test(first)) return '';
  return first;
}
/** Shorten the product to the existing 20 UTF-16-unit path budget.
 * Retained talent/copy are never split; the importer rejects impossible budgets. */
export function videoName(input: VideoNameInput): string {
  const talent = safe(input.talent?.trim() || filenameTalent(input.filename));
  const lead = safe(copyLead(input.copy) || copyLead(stem(input.filename).split('-')[2]));
  const product = safe(input.product?.trim() || '');
  if (!product) return '';
  const reserved = talent.length + lead.length + Number(!!talent) + Number(!!lead);
  let shortened = '';
  for (const char of product) {
    if (shortened.length + char.length > Math.max(1, 20 - reserved)) break;
    shortened += char;
  }
  return [talent, shortened, lead].filter(Boolean).join('-');
}
export const videoPart = (filename = '') => stem(filename).split('-').find(part => /^篇\d+$/u.test(part.trim()))?.trim() || '';
export function shortVideoId(id: string): string {
  const [uuid, ordinal] = id.split('.');
  return uuid.slice(0, 8) + (ordinal ? '.' + ordinal : '');
}
/** 爆款卡片标题：片名 → 产品 → 文案第一句 → 账号名。视频号上没标产品的片子片名是空的。 */
export function hotItemTitle(h: {displayName?: string; title?: string; product?: string; open?: string; account?: string}): string {
  return h.displayName || h.title || h.product || (h.open && h.open !== '未提供文案' ? h.open : '') || h.account || '';
}
/** Disambiguate only collisions in the displayed list; the base stays stable. */
export function videoListNames<T extends VideoNameInput & {id: string; taskId?: string}>(items: readonly T[], names: readonly string[] = items.map(videoName)): string[] {
  // 空名不算重名、不加短号：几条都没产品名时，原来会变成“-88edb8cf”这种，界面又把它当成名字显示。
  // 留空让各列表退回到标题、账号名或文案开头。
  const counts = new Map<string, number>();
  for (const name of names) if (name) counts.set(name, (counts.get(name) || 0) + 1);
  const labels = names.map((name, i) => name && (counts.get(name) || 0) > 1 ? name + '-' + (videoPart(items[i].filename) || shortVideoId(items[i].taskId || items[i].id)) : name);
  const labelCounts = new Map<string, number>();
  for (const label of labels) if (label) labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
  return labels.map((label, i) => label && labelCounts.get(label)! > 1 ? label + '-' + shortVideoId(items[i].taskId || items[i].id) : label);
}
