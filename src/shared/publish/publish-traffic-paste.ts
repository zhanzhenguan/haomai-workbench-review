import {parse} from 'csv-parse/browser/esm/sync';
import {folderFileStem} from '../workspace/folder-label.js';
import {aiLabels} from '../workspace/product-link.js';
import {publishScheduleProblem} from '../publish-schedule.js';
import {
  choosePublishPasteAccount, publicationDate, layoutError, nameKey, normalizeNameWidth, resolvePublishPasteRow, pasteDateLabel, publishPasteOccurrences, pasteLock, lockedPasteIssue,
  type PublishPasteAccount, type PublishPasteChange, type PublishPasteIssue, type PublishPastePlan,
  type PublishPastePlanLine, type PublishPasteRow,
} from '../publish-sheet-paste.js';

const headers = [
  ['视频路径', '路径'], ['视频描述', '描述', '发布标题'], ['定时日期', '日期', '发布日期'],
  ['定时时间', '时间', '发布时间'], ['是否原创', '原创'], ['视频标注', '标注'], ['发布账号', '账号'],
];
// 只用流量表自己的列名认表头：带货表也有“日期”“账号”“发布标题”，不能拿别名认。
const primary = headers.map(aliases => aliases[0]);
const drivePath = /^[A-Za-z]:[\\/]/u;
const videoFile = /\.(?:mp4|mov|m4v|mkv|avi|webm)$/iu;
export interface TrafficPasteChange extends PublishPasteChange {
  traffic: true;
  original: boolean;
  aiLabel?: typeof aiLabels[number];
  time?: string;
  deselect?: boolean;
  sourceStem?: string;
}
/** 表里没写视频路径、按名字顺序对上的那几行，填之前先给同事看。 */
export interface TrafficPasteOrderLine {
  line: number;
  rowId: string;
  name: string;
  when: string;
}

function readGrid(text: string): string[][] {
  return parse(text, {
    delimiter: '\t', record_delimiter: ['\r\n', '\n', '\r'], bom: true,
    relax_column_count: true, relax_quotes: true, trim: true,
  }).map((row: string[]) => row.map(cell => cell.trim())).filter((row: string[]) => row.some(Boolean));
}

function unquote(value: string) {
  const text = value.trim();
  return /^(?:"[\s\S]*"|'[\s\S]*'|“[\s\S]*”)$/u.test(text) ? text.slice(1, -1).trim() : text;
}

function trafficPathParts(value: string) {
  // 先折叠路径语法字符和视频扩展名，保留原片名里的全角标点供预览显示。
  const path = unquote(value.replace(/[／＼：＂＇]/gu, normalizeNameWidth)).replace(/[\\/]+$/u, '');
  return path.replace(/[.．][^./\\．]*$/u, ext => {
    const normalized = normalizeNameWidth(ext);
    return videoFile.test(normalized) ? normalized : ext;
  }).split(/[\\/]/u);
}

function isHeader(row: readonly string[]) {
  return row.includes('路径') || primary.some(label => row.includes(label));
}

export function isTrafficSheet(text: string) {
  try {
    const first = readGrid(text)[0];
    if (!first) return false;
    if (first.includes('视频路径') || first.includes('路径') || primary.filter(label => first.includes(label)).length >= 2) return true;
    const path = unquote(normalizeNameWidth(first[0] || ''));
    // 没表头时：第一格是盘符路径或视频文件名；或者正好 7 列、第 3 列像日期或第 4 列像时间（视频路径那列删空了也认得）。
    return drivePath.test(path) || videoFile.test(path) ||
      first.length === 7 && (!!trafficDate(first[2] || '', '2000-01-01') || !!trafficTime(first[3] || ''));
  } catch {
    return /^﻿?\s*"?[A-Za-z]:[\\/]/u.test(normalizeNameWidth(text));
  }
}

function trafficDate(value: string, today: string) {
  const text = nameKey(value).trim();
  const excel = text.match(/^(\d{1,2})-(\d{1,2})-(\d{2})$/u);
  return publicationDate(excel ? '20' + excel[3] + '-' + excel[1] + '-' + excel[2] : text, today);
}

function trafficTime(value: string) {
  let text = nameKey(value).trim();
  const prefix = text.match(/^(上午|下午)\s*/u), suffix = text.match(/\s*(am|pm)$/u);
  if (prefix && suffix) return '';
  const period = prefix ? (prefix[1] === '下午' ? 'pm' : 'am') : suffix?.[1];
  text = text.replace(/^(上午|下午)\s*/u, '').replace(/\s*(am|pm)$/u, '');
  const match = text.match(/^(\d{1,2})(?::(\d{1,2})(?::(\d{2}))?|点(?:(\d{1,2})分?)?)$/u);
  if (!match || (match[3] && Number(match[3]) !== 0)) return '';
  let hour = Number(match[1]);
  const minute = Number(match[2] || match[4] || 0);
  if (minute > 59 || hour > 23 || period && (hour < 1 || hour > 12)) return '';
  if (period) hour = hour % 12 + (period === 'pm' ? 12 : 0);
  return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
}

export function trafficScheduleIssue(schedule: {date: string; time: string}, now: number) {
  const timestamp = Date.parse(schedule.date + 'T' + schedule.time + ':00+08:00');
  const problem = publishScheduleProblem(timestamp, now);
  if (problem?.code === 'PAST_SCHEDULE') return {
    kind: timestamp > now ? 'tooSoon' as const : 'past' as const,
    text: timestamp > now ? '定时离现在不足一分钟，这条先没勾，改好时间再勾' :
      '定时 ' + schedule.date.slice(5) + ' ' + schedule.time + ' 已经过了，这条先没勾，改好时间再勾',
  };
}

// 按名字顺序：和资源管理器默认一样，“2”排在“10”前面。
const byName = new Intl.Collator('zh-CN', {numeric: true, sensitivity: 'base'});
const stemOf = (row: PublishPasteRow) => folderFileStem(row.file);
type TrafficPasteRow = PublishPasteRow & {sel?: boolean; sourceVideoId?: string};

type SourceLine = {name: string; folder: string; directory: string; line: number; copyName?: string};
type SourceGroup = {copies: PublishPasteRow[]; lines: SourceLine[]};
export interface TrafficPasteSourceChoice {
  key: string;
  lines: number[];
  candidates: {id: string; copies: PublishPasteRow[]}[];
  selected?: string;
  matchCopy?: true;
  requestedDirectory?: string;
}

export interface TrafficPastePlan extends PublishPastePlan<TrafficPasteChange> {
  order: TrafficPasteOrderLine[];
  sourceChoices: TrafficPasteSourceChoice[];
}

type SourceCopy = PublishPasteRow & {fromFilename?: true};
// 日期下载用版本号，部分成品用八位十六进制尾号；撞名时还会追加 (N)。
const versionedCopySuffix = /^(.+)-去重-(?:([1-9]\d*)|[\da-fA-F]{8})(?:\([1-9]\d*\))?$/u;
const decoratedCopySuffix = /^(.+)-去重[1-9C-F](?:\([1-9]\d*\))?$/u;

function filenameSource(row: PublishPasteRow, originalNames: ReadonlySet<string>): SourceCopy | undefined {
  const stem = stemOf(row);
  const match = versionedCopySuffix.exec(stem) || decoratedCopySuffix.exec(stem);
  if (!match) return;
  const key = nameKey(match[1]);
  // 旧成品的「达人-流量视频-去重-哈希」只含通用标题，原片来源由宿主提供。
  if (key.endsWith('-流量视频') && /-去重-[\da-fA-F]{8}(?:\([1-9]\d*\))?$/u.test(stem)) return;
  if (originalNames.has(key) || key === nameKey(row.product)) return;
  return {...row, sourceStem: match[1], sourceId: '', sourceVersion: match[2] ? Number(match[2]) : undefined, fromFilename: true};
}

function indexTrafficFiles(rows: readonly PublishPasteRow[]) {
  const named = new Map<string, PublishPasteRow[]>(), bySource = new Map<string, SourceCopy[]>();
  const originalNames = new Set<string>();
  for (const row of rows) {
    const stem = stemOf(row), key = nameKey(stem);
    const matches = named.get(key) || [];
    matches.push(row);
    named.set(key, matches);
    if (!row.sourceStem?.trim() && !versionedCopySuffix.test(stem) && !decoratedCopySuffix.test(stem)) originalNames.add(key);
  }
  // 先收齐原片名，避免排在原片前面的副本抢走它的精确匹配。宿主回包仍按原片分组。
  for (const row of rows) {
    const source = row.sourceStem?.trim() ? row : filenameSource(row, originalNames);
    if (!source?.sourceStem) continue;
    const sourceKey = nameKey(source.sourceStem), copies = bySource.get(sourceKey) || [];
    copies.push(source);
    bySource.set(sourceKey, copies);
  }
  return {named, bySource, originalNames};
}

function hasMultipleSourceDirectories(copies: SourceCopy[], lines: SourceLine[]) {
  const sheetDirectories = new Set(lines.map(line => normalizeNameWidth(line.directory).toLowerCase()).filter(Boolean));
  if (sheetDirectories.size > 1) return true;
  const copyDirectories = new Set<string>();
  for (const copy of copies) {
    const sourceFolder = copy.sourceFolderName?.trim().toLowerCase();
    const folder = copy.folderName?.trim().toLowerCase();
    const stem = stemOf(copy);
    // 日期下载每份自带一个和副本同名的文件夹，登记时只保留前 100 个字符。
    const downloadFolder = /-去重-(?:\d+|[\da-fA-F]{8})(?:\(\d+\))?$/u.test(stem) && folder === stem.slice(0, 100).toLowerCase();
    if (sourceFolder) copyDirectories.add(sourceFolder);
    else if (folder && !downloadFolder) copyDirectories.add(folder);
    if (copyDirectories.size > 1) return true;
  }
  return false;
}

function matchSourceFolders(copies: SourceCopy[], lines: SourceLine[]) {
  const groups = new Map<string, SourceGroup>();
  for (const copy of copies) {
    const id = copy.sourceId || '';
    if (!groups.has(id)) groups.set(id, {copies: [], lines: []});
    groups.get(id)!.copies.push(copy);
  }
  const name = lines[0].name;
  const unknown = copies.filter(copy => !copy.sourceId);
  const hasInferredCopies = unknown.some(copy => copy.fromFilename);
  const separateInferred = groups.size > 1 && unknown.length > 0 && unknown.every(copy => copy.fromFilename);
  if (separateInferred) {
    // 文件名只能推原片名。已有可信来源时，猜出的副本只能逐份点名。
    groups.delete('');
  } else if (unknown.length) {
    if (groups.size > 1 || hasMultipleSourceDirectories(copies, lines)) {
      const names = [...new Set(lines.map(line => line.folder).filter(Boolean))];
      return '「' + name + '」的原片分不清' + (names.length > 1 ? '（' + names.join('、') + '）' : '') +
        '，这几行没填。' + (hasInferredCopies ? '请在表里写去重片自己的文件名' : '请更新好麦后再粘');
    }
    return {groups: new Map([['', {copies, lines}]]), unmatched: [], hasInferredCopies};
  }
  if (groups.size === 1 && !separateInferred) {
    for (const group of groups.values()) group.lines = lines;
    return {groups, unmatched: [], hasInferredCopies};
  }

  const folders = new Map<string, Set<SourceGroup>>();
  let missingFolder = false;
  for (const group of groups.values()) {
    const names = group.copies.map(copy => copy.sourceFolderName?.trim()).filter((value): value is string => !!value);
    if (!names.length) missingFolder = true;
    for (const folder of names) {
      const key = nameKey(folder);
      if (!folders.has(key)) folders.set(key, new Set());
      folders.get(key)!.add(group);
    }
  }
  const unmatched: SourceLine[] = [];
  for (const line of lines) {
    const matches = folders.get(nameKey(line.folder));
    if (missingFolder || matches?.size !== 1) unmatched.push(line);
    else for (const group of matches) group.lines.push(line);
  }
  return {groups, unmatched, hasInferredCopies};
}

function needsCopyChoice(copies: SourceCopy[], lines: SourceLine[]) {
  if (!copies.every(copy => copy.fromFilename)) return false;
  // 同名的裸文件名行和带目录行可能分别指两个来源，下载后目录可能已经合在一起。
  const mixedPaths = copies.length > 1 && lines.some(line => line.folder) && lines.some(line => !line.folder);
  return mixedPaths || hasMultipleSourceDirectories(copies, lines);
}

function matchUnverifiedCopies(key: string, lines: SourceLine[], copies: SourceCopy[], selections: ReadonlyMap<string, string>) {
  const options = copies.map(row => ({id: row.id, copies: [row]}));
  const remaining = new Map(copies.map(row => [row.id, row]));
  const entries = lines.map(line => {
    const choiceKey = JSON.stringify(['copy', key, line.line]);
    const selected = selections.get(choiceKey);
    const row = selected ? remaining.get(selected) : undefined;
    if (row) remaining.delete(row.id);
    return {line, choiceKey, row};
  });
  const pending = entries.filter(entry => !entry.row);
  const soleBare = entries.length > 1 && pending.length === 1 && !pending[0].line.folder && remaining.size === 1
    ? pending[0] : undefined;
  return entries.map(entry => {
    if (entry === soleBare) return {line: entry.line, row: remaining.values().next().value};
    const {line, row} = entry;
    const candidates = options.filter(option => option.id === row?.id || remaining.has(option.id));
    const choice: TrafficPasteSourceChoice | undefined = candidates.length ? {
      key: entry.choiceKey, lines: [line.line], candidates, selected: row?.id,
      matchCopy: true, requestedDirectory: line.directory,
    } : undefined;
    return {line, row, choice};
  });
}

function sourceSlots(lines: readonly SourceLine[], distinguishDirectories=false) {
  const slots: SourceLine[][] = [];
  const named = new Map<string, SourceLine[]>();
  for (const line of lines) {
    const key = line.copyName && JSON.stringify([line.copyName, distinguishDirectories?normalizeNameWidth(line.directory).toLowerCase():'']);
    const previous = key ? named.get(key) : undefined;
    if (previous) previous.push(line);
    else {
      const slot = [line];
      slots.push(slot);
      if (key) named.set(key, slot);
    }
  }
  return slots;
}

/**
 * 写路径的行从整张发布单认片。空路径只用勾选的发布条目，先对还没粘过的，再对全部可填的（整批重粘改错）。
 */
export function planTrafficSheetPaste(
  text: string, rows: readonly TrafficPasteRow[], accounts: readonly PublishPasteAccount[], now: number, ownerId: string,
  filled: ReadonlySet<string> = new Set(),
  selections: ReadonlyMap<string, string> = new Map(),
  defaults?: {date: string; time: string; mode: string},
  selectedRows: readonly TrafficPasteRow[] = rows.filter(row => row.sel !== false),
): {error: string} | TrafficPastePlan {
  let grid: string[][];
  try { grid = readGrid(text); }
  catch { return {error: '这段表格没读出来，请重新复制整行再粘'}; }
  if (!grid.length) return {error: '先把表格里要填的行粘进来'};
  const header = grid[0], hasHeader = isHeader(header);
  const indexes = hasHeader ? headers.map(aliases => header.findIndex(cell => aliases.includes(cell)))
    : headers.map((_, index) => index);
  if (hasHeader && headers.some(aliases => header.filter(cell => aliases.includes(cell)).length > 1))
    return {error: layoutError};
  const data = hasHeader ? grid.slice(1) : grid;
  if (!data.length) return {error: '只粘了表头，请把要填的行也复制过来'};
  if (hasHeader ? data.some(row => row.length > header.length) : data.some(row => row.length !== 7)) return {error: layoutError};
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const sheetRows = data.map((row, index) => {
    const cells = indexes.map(column => column < 0 ? '' : row[column] || '');
    const parts = trafficPathParts(cells[0]);
    const leaf = parts.pop()?.trim() || '', folder = parts.at(-1)?.trim() || '';
    const name = folderFileStem(leaf);
    const key = nameKey(name);
    return {cells, line: index + 1, name, key, folder, directory: parts.join('/')};
  });
  const planLines: PublishPastePlanLine<TrafficPasteChange>[] = sheetRows.map(({line, name}) => ({line, name}));
  const counts = new Map<string, number>();
  for (const {key} of sheetRows) if (key) counts.set(key, (counts.get(key) || 0) + 1);
  const {named, bySource, originalNames} = indexTrafficFiles(rows);
  const sourceLines = new Map<string, SourceLine[]>();
  const sourceLineNumbers = new Set<number>();
  for (const sheetRow of sheetRows) if (sheetRow.key) {
    const {key, name, line} = sheetRow;
    const namedRows = named.get(key) || [];
    const exact = namedRows.length > 0;
    const [ , original, version] = versionedCopySuffix.exec(normalizeNameWidth(name)) || [];
    const exactHere = exact && (!sheetRow.folder || namedRows.some(row => nameKey(row.folderName || '') === nameKey(sheetRow.folder)) ||
      !bySource.get(nameKey(original || ''))?.some(row => nameKey(row.sourceFolderName || row.folderName || '') === nameKey(sheetRow.folder)));
    const fallback = version && !exactHere ? original : undefined;
    const sourceKey = fallback ? nameKey(fallback) : key;
    if (!fallback && (!bySource.has(key) || exact && (version || !originalNames.has(key)))) continue;
    if (!sourceLines.has(sourceKey)) sourceLines.set(sourceKey, []);
    sourceLines.get(sourceKey)!.push(fallback ? {...sheetRow, name: fallback, copyName: key} : sheetRow);
    sourceLineNumbers.add(line);
  }
  const changes: TrafficPasteChange[] = [], issues: PublishPasteIssue[] = [], order: TrafficPasteOrderLine[] = [];
  const sourceChoices: TrafficPasteSourceChoice[] = [];
  const pairs: {cells: string[]; row: PublishPasteRow; label: string; line: number; matchedByFolder?: true; sourceStem?: string}[] = [];
  const taken = new Set<string>(), reserved = new Set<string>();
  // A row naming a specific copy keeps its old match even when another row names the original.
  for (const sheetRow of sheetRows) {
    const {cells, name, key, folder, line} = sheetRow;
    if (!key || sourceLineNumbers.has(line)) continue;
    const matches = named.get(key) || [];
    const match = resolvePublishPasteRow(name, rows, matches, folder);
    if (match.kind === 'missing') {
      const count = counts.get(key)!;
      issues.push({kind: 'missing', label: name, line, ...(count > 1 ? {
        text: '表里「' + name + '」写了 ' + count + ' 行，发布单里没找到它的去重片。请先拖入对应的片子，或在表里写去重片自己的文件名',
      } : {})});
      continue;
    }
    matches.forEach(row => taken.add(row.id));
    if (!match.row) {
      for (const row of match.matches) {
        taken.add(row.id);
        reserved.add(row.id);
      }
      issues.push({kind: 'ambiguous', label: name, ids: match.matches.map(row => row.id), field: 'name', text: '发布单里有重名视频，这条没改', line});
      continue;
    }
    taken.add(match.row.id);
    if (pasteLock(match.row)) {
      planLines[line - 1].lockedRow = match.row;
      issues.push(lockedPasteIssue(match.row,name,line));
      continue;
    }
    pairs.push({cells, row: match.row, label: name, line, ...(match.matchedByFolder ? {matchedByFolder: true} : {})});
  }
  const available = new Map<number, {row?: PublishPasteRow; source: SourceLine; requested: number; copies: number}>();
  for (const [key, lines] of sourceLines) {
    const candidates = bySource.get(key) || [];
    if (!candidates.length) {
      for (const source of lines) available.set(source.line, {source, requested: lines.length, copies: 0});
      continue;
    }
    if (needsCopyChoice(candidates, lines)) {
      const copies = candidates.filter(row => !taken.has(row.id)).sort((a, b) =>
        byName.compare(stemOf(a), stemOf(b)) || a.id.localeCompare(b.id));
      candidates.forEach(row => reserved.add(row.id));
      const slots = sourceSlots(lines,true);
      const matches = matchUnverifiedCopies(key, slots.map(slot => slot[0]), copies, selections);
      for (const [index, {row, choice}] of matches.entries()) {
        const slot = slots[index];
        if (choice) sourceChoices.push({...choice, lines: slot.map(line => line.line)});
        for (const line of slot) {
          if (row || !choice) available.set(line.line, {row, source: line, requested: slots.length, copies: copies.length});
          else issues.push({kind: 'sourceAmbiguous', label: line.name, line: line.line,
            text: '「' + line.name + '」的原片目录分不清，没选去重片的行没填。也可以在表里写去重片自己的文件名'});
        }
      }
      continue;
    }
    const match = matchSourceFolders(candidates, lines);
    if (typeof match === 'string') {
      for (const {name, line} of lines) issues.push({kind: 'sourceAmbiguous', label: name, line, text: match});
      for (const row of candidates) {
        taken.add(row.id);
        reserved.add(row.id);
      }
      continue;
    }
    const {groups, unmatched, hasInferredCopies} = match;
    if (hasInferredCopies && !groups.has('')) {
      candidates.filter(row => !row.sourceId).forEach(row => reserved.add(row.id));
    }
    if (unmatched.length) {
      const options = [...groups].map(([id, group]) => ({id, copies: group.copies}));
      const selected = selections.get(key);
      const chosen = selected && groups.get(selected);
      const choice: TrafficPasteSourceChoice = {key, lines: unmatched.map(item => item.line), candidates: options};
      if (chosen) {
        choice.selected = selected;
        chosen.lines.push(...unmatched);
      } else {
        for (const {name, line} of unmatched) issues.push({
          kind: 'sourceAmbiguous', label: name, line,
          text: '「' + name + '」' + (groups.size > 1 ? '有多条同名原片' : '的原片目录对不上') + '，没选原片的行没填' +
            (hasInferredCopies ? '。原片分不清的去重片，请在表里写去重片自己的文件名' : ''),
        });
      }
      sourceChoices.push(choice);
      // 空路径的行仍不能按名字顺序取走这组有同名歧义的副本。
      candidates.forEach(row => reserved.add(row.id));
    }
    for (const group of groups.values()) {
      const copies = group.copies.slice().sort((a, b) =>
        (a.sourceVersion ?? Number.MAX_SAFE_INTEGER) - (b.sourceVersion ?? Number.MAX_SAFE_INTEGER) ||
        byName.compare(stemOf(a), stemOf(b)) || a.id.localeCompare(b.id));
      const unused = copies.filter(row => !taken.has(row.id)), slots = sourceSlots(group.lines);
      for (const slot of slots) {
        const row = unused.shift() ?? (slot[0].copyName && copies.length === 1 ? copies[0] : undefined);
        for (const source of slot) available.set(source.line, {row, source, requested: slots.length, copies: copies.length});
      }
    }
  }
  for (const {cells, name, line} of sheetRows) {
    const group = available.get(line);
    if (!group) continue;
    const row = group.row;
    if (!row) {
      if (group.source.copyName) {
        const label = group.source.name;
        const detail = `「${label}」表里写了 ${group.requested} 行，发布单里只有 ${group.copies} 份去重片`;
        const help = '请再做一份去重或拖进来';
        issues.push({kind: 'sourceShortage', label, line, text: `${detail}，第 ${line} 行没填，${help}`,
          reason: `${detail}，${help}`});
      } else {
        const shortage = Math.max(1, group.requested - group.copies);
        issues.push({kind: 'sourceShortage', label: name, line, text: '这条原片的去重片不够，少 ' + shortage + ' 份'});
      }
      continue;
    }
    taken.add(row.id);
    if (pasteLock(row)) {
      planLines[line - 1].lockedRow = row;
      issues.push(lockedPasteIssue(row,name,line));
      continue;
    }
    pairs.push({cells, row, label: name, line, sourceStem: row.sourceStem});
  }
  const unnamed = sheetRows.filter(row => !row.key);
  if (unnamed.length) {
    // 路径还分不清的文件，它在发布单里的重复排期也留给同事选。
    const reservedVideos = new Set(rows.filter(row => reserved.has(row.id)).map(row => row.sourceVideoId || row.id));
    const open = selectedRows.filter(row => !pasteLock(row) && !taken.has(row.id) && !reservedVideos.has(row.sourceVideoId || row.id))
      .sort((a, b) => byName.compare(stemOf(a), stemOf(b)));
    const waiting = open.filter(row => !filled.has(row.id));
    const targets = waiting.length === unnamed.length ? waiting : open.length === unnamed.length ? open : undefined;
    if (!targets) {
      const includingFilled = open.length === waiting.length ? '' : '（连已填的共 ' + open.length + ' 条）';
      const error = '表里有 ' + unnamed.length + ' 行没写视频路径，发布单里勾选且还没填的片子有 ' + waiting.length +
        ' 条' + includingFilled + '，对不上。请连视频路径一起复制，或者勾选这 ' + unnamed.length + ' 条片子再粘';
      if (!sourceChoices.length && !issues.some(issue => issue.kind === 'sourceAmbiguous')) return {error};
      for (const {line} of unnamed) issues.push({kind: 'sourceAmbiguous', label: '', line, text: error});
    } else unnamed.forEach((sheetRow, index) => {
      const row = targets[index], [, , date, time] = sheetRow.cells;
      order.push({line: sheetRow.line, rowId: row.id, name: stemOf(row), when: [date, time].filter(Boolean).join(' ')});
      pairs.push({cells: sheetRow.cells, row, label: stemOf(row), line: sheetRow.line});
    });
  }
  pairs.sort((a, b) => a.line - b.line);
  const occurrences=publishPasteOccurrences();
  for (const {cells, row, label: name, matchedByFolder, sourceStem, line} of pairs) {
    const [, description, date, time, original, label, accountName] = cells;
    const account = accountName ? choosePublishPasteAccount(accounts, accountName, ownerId) : undefined;
    const accountId = account?.id || (accountName ? nameKey(accountName) : row.accountId || '');
    const scheduled = date || defaults?.mode !== 'now';
    const slotDate = date ? trafficDate(date, today) || date : defaults?.date || '';
    const slotTime = time ? trafficTime(time) || time : defaults?.time || '';
    const day=scheduled?slotDate:'';
    const occurrence=occurrences.add(row,accountId,day,scheduled?slotTime:'',
      pasteDateLabel(day)+' '+(account?.name||accountName||accounts.find(a=>a.id===accountId)?.name||'待选号'),line);
    if (occurrence.duplicate) {
      issues.push({kind: 'repeatedTarget', label: name, field: 'name', text:occurrence.duplicate, line});
      continue;
    }
    const change: TrafficPasteChange = {row, traffic: true, original: original !== '否', sheetLine: line,
      ...(occurrence.repeat ? {repeat: true} : {}),
      ...(matchedByFolder ? {matchedByFolder} : {}), ...(sourceStem ? {sourceStem} : {})};
    const issue = (kind: PublishPasteIssue['kind'], field: PublishPasteIssue['field'], text: string, value = name) =>
      issues.push({kind, field, text, label: value, ids: [row.id],line});
    if (description.length > 2000) issue('longTitle', 'description', '表里的视频描述超过 2000 字，描述没改');
    else if (description) change.description = description;
    if (accountName) {
      if (account) change.accountId = account.id;
      else issue('account', 'account', '表里的号“' + accountName + '”这里没有', accountName);
    }
    if (original && !['是', '否'].includes(original)) issue('original', 'original', '是否原创“' + original + '”没认出来，已按默认声明原创');
    if (label) {
      const normalized = ['ai', '含ai', 'ai生成'].includes(nameKey(label)) ? '含AI生成内容'
        : ['无', '不标注', '无需标注'].includes(label) ? '无需标注' : label;
      if ((aiLabels as readonly string[]).includes(normalized)) change.aiLabel = normalized as typeof aiLabels[number];
      else issue('aiLabel', 'aiLabel', '视频标注“' + label + '”没认出来，标注没改');
    }
    if (date || time) {
      change.date = date ? trafficDate(date, today) : undefined;
      change.time = time ? trafficTime(time) : undefined;
      if (date && !change.date) {
        issue('date', 'date', '定时日期“' + date + '”没认出来，这条先没勾');
        change.deselect = true;
      } else if (time && !change.time) {
        issue('time', 'date', '定时时间“' + time + '”没认出来，这条先没勾');
        change.deselect = true;
      } else if (change.date) {
        const invalid = trafficScheduleIssue({date: change.date, time: change.time || '23:59'}, now);
        if (invalid) { issue(invalid.kind, 'date', invalid.text); change.deselect = true; }
      }
    }
    changes.push(change);
    planLines[line - 1].change = change;
  }
  occurrences.summarize(planLines);
  for (const issue of issues) if (issue.line != null) planLines[issue.line - 1].issue = issue;
  return {changes, issues, lines: planLines, order, sourceChoices};
}

export function trafficPasteOrderLines(order: readonly TrafficPasteOrderLine[]) {
  return order.map(item => '表里第 ' + item.line + ' 行' + (item.when ? '（' + item.when + '）' : '') + ' → ' + item.name);
}

export function trafficPasteMessages(issues: readonly PublishPasteIssue[]) {
  const messages: string[] = [];
  const add = (kind: PublishPasteIssue['kind'], text: string) => {
    const matches = issues.filter(issue => issue.kind === kind && !(kind === 'missing' && issue.text));
    if (!matches.length) return;
    const names = [...new Set(matches.map(issue => issue.label))];
    const detail = names.slice(0, 5).join('、') + (names.length > 5 ? '等 ' + names.length + ' 条' : '');
    messages.push(matches.length + ' 条' + text.replace('{names}', detail));
  };
  add('missing', '发布单里没有：{names}（先把视频拖进来再粘）');
  messages.push(...new Set(issues.filter(issue => issue.kind === 'missing' && issue.text).map(issue => issue.text!)));
  add('repeatedTarget', '和前面一行的片子、号、时间都相同，跳过：{names}');
  add('ambiguous', '在发布单里重名，没改：{names}');
  messages.push(...new Set(issues.filter(issue => issue.kind === 'sourceAmbiguous').map(issue => issue.text!)));
  messages.push(...new Set(issues.filter(issue => issue.kind === 'sourceShortage').map(issue => issue.reason ?? issue.text + '：' + issue.label)));
  add('locked', '粘表已跳过：{names}');
  add('tooSoon', '定时离现在不足一分钟，先没勾：{names}');
  add('past', '定时已经过了，先没勾：{names}');
  add('date', '定时日期没认出来，先没勾：{names}');
  add('time', '定时时间没改，见发布单红字：{names}');
  add('longTitle', '视频描述太长，描述没改：{names}');
  add('original', '原创写法没认出来，已按默认声明原创：{names}');
  add('aiLabel', '视频标注没认出来，标注没改：{names}');
  for (const name of new Set(issues.filter(issue => issue.kind === 'account').map(issue => issue.label)))
    messages.push(issues.filter(issue => issue.kind === 'account' && issue.label === name).length + ' 条表里的号“' + name + '”这里没有');
  return messages;
}
