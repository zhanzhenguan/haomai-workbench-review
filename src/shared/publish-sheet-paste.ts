import {parse} from 'csv-parse/browser/esm/sync';
import {folderFileStem} from './workspace/folder-label.js';
import {isProductLink} from './workspace/product-link.js';

export const layoutError = '表格的列和预想的不一样，请连表头一起复制再粘';
const columns = ['产品', '链接', '状态', '视频名称', '发布标题', '账号', '发布日期'] as const;
const positions = [2, 3, 6, 7, 8, 9, 10];
/** 发布标题那列表头的常见别名（同事表里有写成"文案""描述"的）。 */
const titleAliases = ['视频描述', '发布描述', '发布文案', '文案', '描述'];

type PasteField = 'name' | 'account' | 'description' | 'cart' | 'date' | 'original' | 'aiLabel' | 'publishLock';
type IssueKind = 'pending' | 'missingName' | 'missing' | 'published' | 'duplicate' | 'ambiguous' | 'locked' |
  'account' | 'longTitle' | 'link' | 'product' | 'past' | 'tooSoon' | 'date' | 'time' | 'original' | 'aiLabel' |
  'extraBlank' | 'layout' | 'sourceShortage' | 'sourceAmbiguous' | 'repeatedTarget';
export interface PublishPasteIssue {
  kind: IssueKind;
  label: string;
  field?: PasteField;
  text?: string;
  ids?: readonly string[];
  line?: number;
  rowStart?: string;
  reason?: string;
}
export interface PublishPasteAccount {
  id: string;
  name: string;
  ownerId?: string;
  lastPublishedAt?: number | null;
  workCount?: number;
  registrationOrder?: number;
}
export interface PublishPasteRow {
  id: string;
  file: string;
  /** 卡片和发布单上显示的名字（按达人-产品-文案开头生成）。成片直接交 MP4 时文件名跟它不一样，粘表也要认它。 */
  displayName?: string;
  folderName?: string;
  sourceStem?: string;
  sourceVersion?: number;
  sourceId?: string;
  sourceFolderName?: string;
  product: string;
  img?: string;
  traffic?: boolean;
  publishLock?: string | null;
  publishMetadataLock?: string | null;
  publishLockReason?: string;
  accountId?: string | null;
}
export function pasteLock(row:PublishPasteRow) {
  return row.publishLock || row.publishMetadataLock;
}
export function pasteLockText(lock:string) {
  switch(lock){
    case 'published': return '这条已经发过，粘表会跳过，要另排一次请点“再发一次”';
    case 'scheduled': return '这条已经定时，粘表会跳过，改时间请先去视频号看原来的定时';
    case 'uncertain': return '这条可能已经发出，粘表会跳过，请先去视频号核对';
    case 'pending': return '这条已交给好麦发布，粘表会跳过，请先等发布结果';
    case 'recut': return '这条正在重剪，粘表会跳过，请等新版收件';
    default: return '这条已交给发布流程，粘表会跳过，请先核对结果';
  }
}
export function lockedPasteIssue(row:PublishPasteRow,label:string,line:number):PublishPasteIssue {
  return {kind:'locked',label,line,ids:[row.id],field:'publishLock',text:pasteLockText(pasteLock(row)!)};
}
export interface PublishPasteChange {
  row: PublishPasteRow;
  accountId?: string;
  description?: string;
  cart?: {product: string; name: string; url: string; pasted: true};
  date?: string;
  matchedByFolder?: true;
  /** 文件夹和原片配对需要明确是表里的哪一行。 */
  sheetLine?: number;
  repeat?: true;
}

export interface PublishPastePlanLine<Change extends PublishPasteChange = PublishPasteChange> {
  line: number;
  name: string;
  change?: Change;
  issue?: PublishPasteIssue;
  lockedRow?: PublishPasteRow;
  repeatNotice?: string;
}

export interface PublishPastePlan<Change extends PublishPasteChange = PublishPasteChange> {
  changes: Change[];
  issues: PublishPasteIssue[];
  lines: PublishPastePlanLine<Change>[];
}

/** 文件名唯一时优先；重名先看流量路径的 F，再看 N；缺失时只用 N 找文件夹。 */
export function resolvePublishPasteRow(name: string, rows: readonly PublishPasteRow[], named: readonly PublishPasteRow[], folder = '') {
  if (named.length === 1) return {row: named[0]};
  const key = nameKey(name.trim()), folderKey = nameKey(folder.trim());
  if (named.length > 1 && folderKey) {
    const exactFolder = named.filter(row => nameKey((row.folderName || '').trim()) === folderKey);
    if (exactFolder.length === 1) return {row: exactFolder[0], matchedByFolder: true as const};
    if (exactFolder.length > 1) return {kind: 'ambiguous' as const, matches: named};
  }
  const matches = (named.length ? named : rows).filter(row => {
    const candidate = nameKey((row.folderName || '').trim());
    return candidate && candidate === key;
  });
  if (matches.length === 1) return {row: matches[0], matchedByFolder: true as const};
  return {kind: named.length || matches.length > 1 ? 'ambiguous' as const : 'missing' as const, matches: named.length ? named : matches};
}

export function publishPasteOccurrences() {
  const used = new Map<string, number>(), byVideo = new Map<string, {line:number;when:string;time:string}[]>();
  return {
    add(row:PublishPasteRow, account:string, date:string, time:string, when:string, line:number) {
      const key=JSON.stringify([row.id,account,date,time]),first=used.get(key);
      if(first!==undefined)return {duplicate:`同一个片子、同一个号和时间，只填第 ${first} 行`};
      used.set(key,line);
      const runs=byVideo.get(row.id)||[];
      runs.push({line,when,time});
      byVideo.set(row.id,runs);
      return {repeat:runs.length>1};
    },
    summarize(lines:PublishPastePlanLine[]) {
      const byLine=new Map(lines.map(line=>[line.line,line]));
      for(const runs of byVideo.values()) {
        if(runs.length<2)continue;
        const first=byLine.get(runs[0].line);
        const labels=runs.map(run=>run.when);
        const details=runs.map(({when,time})=>time&&labels.indexOf(when)!==labels.lastIndexOf(when)?when+' '+time:when);
        if(first)first.repeatNotice=`这个片子排了 ${runs.length} 次（${details.join('、')}）`;
      }
    },
  };
}

export const pasteDateLabel=(date:string)=>date?date.replace(/^\d{4}-0?(\d+)-0?(\d+)$/u,'$1/$2'):'马上发';

export function normalizeNameWidth(value: string) {
  // Normalize width variants only: ① and 1 are distinct filenames.
  return value.replace(/[\u3000\uFF01-\uFFEF]+/gu, part => part.normalize('NFKC'));
}

export function nameKey(value: string) {
  return normalizeNameWidth(value).replace(/\s+/gu, '').toLowerCase();
}

export function choosePublishPasteAccount(accounts: readonly PublishPasteAccount[], name: string, ownerId: string) {
  return accounts.filter(item => item.name === name).sort((a, b) =>
    Number(b.ownerId === ownerId) - Number(a.ownerId === ownerId) ||
    (b.lastPublishedAt ?? 0) - (a.lastPublishedAt ?? 0) ||
    (b.workCount ?? 0) - (a.workCount ?? 0) ||
    (a.registrationOrder ?? Number.MAX_SAFE_INTEGER) - (b.registrationOrder ?? Number.MAX_SAFE_INTEGER) ||
    a.id.localeCompare(b.id))[0];
}

export function publicationDate(value: string, today: string) {
  const parts = nameKey(value).match(/^(?:(\d{4})(?:[./-]|年))?(\d{1,2})(?:[./-]|月)(\d{1,2})日?$/u);
  if (!parts) return '';
  const [, explicitYear, month, day] = parts;
  // A yearless January in a December sheet is next month. Explicit years take precedence.
  const nextJanuary = today.slice(5, 7) === '12' && Number(month) === 1;
  const year = explicitYear || (nextJanuary ? String(Number(today.slice(0, 4)) + 1) : today.slice(0, 4));
  const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const timestamp = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(iso + 'T') ? iso : '';
}

export function planPublishSheetPaste(
  text: string, rows: readonly PublishPasteRow[], accounts: readonly PublishPasteAccount[], today: string, ownerId: string,
  /** 今天已发或已定时的片子：拖文件夹时会被跳过，粘表时要说清是发过了，而不是“发布单里没有”。 */
  finished: readonly (Pick<PublishPasteRow, 'file' | 'displayName'>&{source?:string})[] = [],
  defaults?: {date:string;time:string;mode:string},
): {error: string} | PublishPastePlan {
  let grid: string[][];
  const sourceLines: number[] = [];
  try {
    grid = parse(text, {
      delimiter: '\t', record_delimiter: ['\r\n', '\n', '\r'], bom: true, relax_column_count: true,
      relax_quotes: true, trim: true,
    }).map(row => row.map(cell => cell.trim())).filter((row, index) => {
      if (!row.some(Boolean)) return false;
      sourceLines.push(index + 1);
      return true;
    });
  } catch {
    return {error: '这段表格没读出来，请重新复制整行再粘'};
  }
  if (!grid.length) return {error: '先把表格里要填的行粘进来'};
  const header = grid[0];
  const hasHeader = ['视频名称', '发布标题', '账号'].filter(label => header.includes(label)).length >= 2;
  const dateColumns = header.flatMap((cell, index) => cell === '日期' ? [index] : []);
  const indexes = hasHeader ? columns.map(label => header.indexOf(label)) : positions.slice();
  if (hasHeader) {
    // 11-27：同事表文案那列的表头空着，一批同事粘表都报"列和预想的不一样"。没写"发布标题"时，
    // 先认常见别名；再看视频名称和账号中间是不是正好一格表头空着，是就把它当发布标题。
    if (indexes[4] < 0 && indexes[3] >= 0 && indexes[5] >= 0) {
      const alias = header.findIndex(cell => titleAliases.includes(cell));
      const blank = header.flatMap((cell, index) => index > indexes[3] && index < indexes[5] && !cell ? [index] : []);
      if (alias >= 0) indexes[4] = alias;
      else if (blank.length === 1) indexes[4] = blank[0];
    }
    const missing = [3, 4, 5].filter(index => indexes[index] < 0).map(index => columns[index]);
    if (missing.length) return {error: '表头里没找到“' + missing.join('”“') + '”这一列，请在表头那格写上，再连表头一起复制粘贴'};
    if (columns.some(label => header.indexOf(label) !== header.lastIndexOf(label))) return {error: layoutError};
    if (indexes[6] < 0) indexes[6] = dateColumns[1] ?? -1;
  }
  const data = hasHeader ? grid.slice(1) : grid;
  if (!data.length) return {error: '只粘了表头，请把要填的行也复制过来'};
  const accountNames = new Set(accounts.map(account => account.name));
  const reasonFor = (row: string[]) => {
    if (hasHeader) return row.length > header.length ? '列数不对' : '';
    if (row.length !== 11 && row.length !== 12) return '列数不对';
    const link = row[indexes[1]], account = row[indexes[5]];
    if (link && !isProductLink(link)) return '链接那格不是链接';
    if (account && !accountNames.has(account)) return '账号那格“' + account + '”不是这里的号';
    return '';
  };
  const issues: PublishPasteIssue[] = [];
  // 11-18：成片直接交 MP4 后，文件名不再等于同事文档里写的视频名称；显示名也算一个名字。
  const rowNames = (row: Pick<PublishPasteRow, 'file' | 'displayName'>) =>
    [...new Set([nameKey(folderFileStem(row.file)), nameKey(row.displayName || '')].filter(Boolean))];
  const knownNames = new Set(rows.flatMap(rowNames));
  const lines: PublishPastePlanLine[] = [];
  const sheetRows: {cells: string[]; entry: PublishPastePlanLine}[] = [];
  for (const [index, row] of data.entries()) {
    const line = sourceLines[index + (hasHeader ? 1 : 0)];
    const entry: PublishPastePlanLine = {line, name: folderFileStem(row[indexes[3]])};
    lines.push(entry);
    const reason = reasonFor(row);
    if (!reason) {
      sheetRows.push({cells: indexes.map(index => row[index] || ''), entry});
      continue;
    }
    // 只用去掉一个空格子的结果说明错在哪；绝不拿它来填写。
    const withoutBlank = row.flatMap((cell, index) => cell ? [] : [row.filter((_, at) => at !== index)])
      .find(candidate => !reasonFor(candidate));
    const rowStart = row.slice(0, 3).filter(Boolean).join(' ') || '开头空着';
    const nearName = [row[indexes[3]], row[indexes[3] + 1], row[indexes[3] - 1]].filter((cell): cell is string => !!cell);
    const label = withoutBlank?.[indexes[3]] || nearName.find(cell => knownNames.has(nameKey(folderFileStem(cell)))) ||
      nearName.find(cell => cell && !/^(?:✅|✓|待审)$/u.test(cell)) || '';
    const kind = withoutBlank ? 'extraBlank' : 'layout';
    const text = '表里第 ' + line + ' 行' + (withoutBlank ? '多了一个空格子，没改' : '的列对不上，没改') +
      '（' + rowStart + '）' + (withoutBlank ? '' : '，' + reason);
    entry.issue = {kind, label, line, rowStart, reason, text};
    issues.push(entry.issue);
  }
  if (!sheetRows.length || issues.length > data.length / 2) return {error: layoutError};
  const byName = new Map<string, PublishPasteRow[]>();
  for (const row of rows) {
    for (const key of rowNames(row)) {
      const matches = byName.get(key) ?? [];
      matches.push(row);
      byName.set(key, matches);
    }
  }
  const finishedNames = new Set(finished.flatMap(rowNames));
  const scheduledNames = new Set(finished.filter(row=>row.source==='定时').flatMap(rowNames));
  const changes: PublishPasteChange[] = [];
  const resolved = sheetRows.map(({cells}) => resolvePublishPasteRow(cells[3], rows, byName.get(nameKey(cells[3])) ?? []));
  const occurrences=publishPasteOccurrences();
  for (const [index, {cells, entry}] of sheetRows.entries()) {
    const [product, link, status, name, title, account, date] = cells;
    const skip = (issue: PublishPasteIssue) => {
      entry.issue = issue;
      issues.push(issue);
    };
    // 同事文档里每天开头那行只写日期（例如 11.18），没有要填的东西，不算“没对上”。
    if (!product && !link && !status && !name && !title && !account) {
      entry.name = '日期分隔行';
      continue;
    }
    if (status === '待审') { skip({kind: 'pending', label: name}); continue; }
    if (!name) { skip({kind: 'missingName', label: ''}); continue; }
    const key = nameKey(name);
    const match = resolved[index];
    if (!match.row) {
      skip(match.kind === 'missing' ? {kind: finishedNames.has(key) ? 'published' : 'missing', label: name,
        ...(scheduledNames.has(key)?{text:pasteLockText('scheduled')}:{})} :
        {kind: 'ambiguous', label: name, ids: match.matches.map(row => row.id), field: 'name', text: '发布单里有重名视频，这条没改'});
      continue;
    }
    const {row} = match;
    if (pasteLock(row)) {
      entry.lockedRow = row;
      skip(lockedPasteIssue(row,name,entry.line));
      continue;
    }
    const chosen=account?choosePublishPasteAccount(accounts,account,ownerId):undefined;
    const iso=date?publicationDate(date,today):'';
    const day=iso===today||!iso&&defaults?.mode==='now'?'':iso||defaults?.date||'';
    const occurrence=occurrences.add(row,chosen?.id||(account?nameKey(account):row.accountId||''),day,day?defaults?.time||'':'',
      pasteDateLabel(day)+' '+(account||accounts.find(a=>a.id===row.accountId)?.name||'待选号'),entry.line);
    if(occurrence.duplicate){
      skip({kind:'repeatedTarget',label:name,field:'name',text:occurrence.duplicate,line:entry.line});
      continue;
    }
    const issue = (kind: IssueKind, label: string, field: PasteField, message: string) =>
      issues.push({kind, label, field, text: message, ids: [row.id],line:entry.line});
    const change: PublishPasteChange = {row,
      ...(occurrence.repeat?{repeat:true}:{}),...(match.matchedByFolder ? {matchedByFolder: true} : {})};
    if (title.length > 2000) issue('longTitle', name, 'description', '表里的发布标题超过 2000 字，描述没改');
    else if (title) change.description = title;
    if (account) {
      if (chosen) change.accountId = chosen.id;
      else issue('account', account, 'account', '表里的号“' + account + '”这里没有');
    }
    if (link && !row.traffic) {
      const nameOnCart = product || row.product;
      if (!isProductLink(link)) issue('link', name, 'cart', '表里的挂车链接不完整，挂车没改');
      else if (!nameOnCart || nameOnCart.length > 200)
        issue('product', name, 'cart', '表里的产品名空着或太长，挂车没改');
      else change.cart = {product: row.product || nameOnCart, name: nameOnCart, url: link, pasted: true};
    }
    if (date) {
      if (!iso) issue('date', date, 'date', '表里的发布日期“' + date + '”没认出来，日期没改');
      else if (iso < today) issue('past', date, 'date', '表里的发布日期 ' + date + ' 已经过了，日期没改');
      else change.date = iso;
    }
    changes.push(change);
    entry.change = change;
  }
  occurrences.summarize(lines);
  return {changes, issues, lines};
}

export function publishPasteMessages(issues: readonly PublishPasteIssue[]) {
  const count = (kind: IssueKind) => issues.filter(issue => issue.kind === kind).length;
  const details = (kind: IssueKind) => [...new Set(issues.filter(issue => issue.kind === kind).map(issue => issue.label))].join('、');
  const messages: string[] = [];
  for (const kind of ['extraBlank', 'layout'] as const) {
    const problems = issues.filter(issue => issue.kind === kind);
    if (!problems.length) continue;
    const lines = problems.slice(0, 5).map(issue => '第 ' + issue.line + ' 行（' + issue.rowStart + '）' +
      (kind === 'layout' ? '，' + issue.reason : '')).join('、');
    messages.push(problems.length + (kind === 'extraBlank' ? ' 行多了一个空格子，没改：' : ' 行的列对不上，没改：') +
      lines + (problems.length > 5 ? '等 ' + problems.length + ' 行' : ''));
  }
  const add = (kind: IssueKind, text: string) => { if (count(kind)) messages.push(count(kind) + ' 条' + text); };
  add('pending', '表里是待审，跳过');
  if (count('published')) messages.push('这 ' + count('published') + ' 条已经发过或定好时间了，没放进发布单：' + details('published'));
  if (count('missing')) messages.push('这 ' + count('missing') + ' 条发布单里没有：' + details('missing'));
  add('missingName', '表里没写视频名称，跳过');
  add('duplicate', '在表里重名，没改：' + details('duplicate'));
  add('repeatedTarget', '和前面一行的片子、号、时间都相同，跳过：' + details('repeatedTarget'));
  add('ambiguous', '在发布单里重名，没改：' + details('ambiguous'));
  add('locked', '粘表已跳过：' + details('locked'));
  for (const label of new Set(issues.filter(issue => issue.kind === 'account').map(issue => issue.label))) {
    messages.push(issues.filter(issue => issue.kind === 'account' && issue.label === label).length +
      ' 条表里的号“' + label + '”这里没有');
  }
  add('longTitle', '发布标题太长，描述没改');
  add('link', '挂车链接不完整，挂车没改');
  add('product', '没有可用的商品名，挂车没改');
  add('past', '发布日期已经过了，日期没改');
  add('date', '发布日期没认出来，日期没改');
  return messages;
}
