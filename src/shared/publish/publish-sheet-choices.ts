import {folderFileStem} from '../workspace/folder-label.js';

const datePrefix = /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\.\d{1,2}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?!\d)[.\s-]*/u;

export function publishTalent(talent: string | undefined, filename: string, accounts: readonly string[], folderName?: string) {
  return talent?.trim() || recognizeTalent(folderName || '', accounts) || recognizeTalent(folderFileStem(filename), accounts);
}

function recognizeTalent(label: string, accounts: readonly string[]) {
  const name = label.normalize('NFKC').replace(/[‐‑‒–—﹘﹣－]/gu, '-').trim();
  return name.replace(datePrefix, '').split('-').map(part => part.trim()).find(part =>
    part && Array.from(part).length <= 8 &&
    !/^[a-z\d\s_]+$/iu.test(part) && !/^(?:IMG|VID|DSC|MOV|PXL|SCREEN)/iu.test(part) &&
    accounts.some(account => account.includes(part))) || '';
}

export function publishAccountAssignments(
  rows: readonly {id: string; accountId?: string | null}[],
  accountIds: readonly string[],
  keepAssigned: boolean,
) {
  if (!accountIds.length) return [];
  return rows.filter(row => !keepAssigned || !row.accountId).map((row, index) => ({
    videoId: row.id,
    before: row.accountId || null,
    after: accountIds[index % accountIds.length],
  }));
}
