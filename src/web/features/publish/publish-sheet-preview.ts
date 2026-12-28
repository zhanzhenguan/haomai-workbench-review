import {folderFileStem} from '../../../shared/workspace/folder-label';
import {nameKey, pasteLock, type PublishPastePlan, type PublishPastePlanLine} from '../../../shared/publish-sheet-paste';
import type {TrafficPastePlan, TrafficPasteSourceChoice} from '../../../shared/publish/publish-traffic-paste';

function unmatchedStatus({issue, lockedRow}: PublishPastePlanLine) {
 switch (issue?.kind) {
  case 'sourceAmbiguous':
   return issue.text || '没对上';
  case 'sourceShortage': return issue.reason ? '缺去重片' : issue.text || '没对上';
  case 'extraBlank': return '多一个空格子';
  case 'layout': return '列对不上';
  case 'locked':
   if (/正在发/.test(lockedRow?.publishLockReason || '')) return '正在发';
   if (/停了/.test(lockedRow?.publishLockReason || '')) return '发到一半停了';
   switch(lockedRow&&pasteLock(lockedRow)){
    case 'uncertain':return '发到一半，待核对';
    case 'scheduled':return '已经定时';
    case 'published':return '已经发过';
    default:return '锁着';
   }
  case 'pending': return '待审，跳过';
   case 'published': return issue.text?'已经定时':'已经发过';
  case 'repeatedTarget': return issue.text || '这行的号和时间重复';
  case 'duplicate':
  case 'ambiguous': return '重名';
  default: return issue ? '没对上' : '';
 }
}

/** 对照只展示填表计划已经认出的行和目标。 */
export function publishPastePreview(text: string, plan: PublishPastePlan | TrafficPastePlan) {
 const choices = 'sourceChoices' in plan ? plan.sourceChoices : [];
 const candidatesFor = (choice: TrafficPasteSourceChoice) => {
  const candidates = choice.candidates.map(({id, copies}) => {
   const folder = [...new Set(copies.map(copy => copy.sourceFolderName?.trim()).filter(Boolean))].join('、');
   const sample = copies[0];
   return {
    id, folder, selected: choice.selected === id,
    count: copies.length === 1 && sample.sourceVersion != null ? '第 ' + sample.sourceVersion + ' 版' : copies.length + ' 份',
    file: folderFileStem(sample.file),
    img: copies.map(copy => copy.img).find(Boolean),
   };
  });
  return candidates.map(candidate => ({
   ...candidate,
   label: choice.matchCopy ? candidate.file : candidate.folder || '原片文件夹未知',
   detail: choice.matchCopy ? candidate.count + ' · 原片目录未知' : candidate.count +
    (!candidate.folder || candidates.some(other => other.id !== candidate.id && other.folder === candidate.folder)
    ? ' · ' + candidate.file : ''),
  }));
 };
 const choiceByLine = new Map(choices.flatMap(choice => {
  const candidates = candidatesFor(choice);
  const selected = candidates.find(candidate => candidate.selected);
  const count = candidates.length === 2 ? '两' : String(candidates.length);
  const status = selected ? '已选 · ' + selected.label :
   choice.matchCopy ? '原片目录未知，点选去重片' :
   candidates.length === 1 ? '目录待核对，点选原片' : '同名' + count + '条，点一条选';
  return choice.lines.map(line => [line, {
   key: choice.key, label: '第 ' + line + (choice.matchCopy ? ' 行选去重片' : ' 行选原片'),
   candidates, selected: !!selected, status, matchCopy: choice.matchCopy, requestedDirectory: choice.requestedDirectory,
  }] as const);
 }));
 const pendingSourceLines = choices.reduce((count, choice) => count + (choice.selected ? 0 : choice.lines.length), 0);
 const missingNames = new Set<string>();
 const lines = plan.lines.map(entry => {
  const {line, change, issue, name} = entry;
  const sourceChoice = choiceByLine.get(line);
  const row = change?.row;
  const sourceStem = change && 'sourceStem' in change ? change.sourceStem : undefined;
  const status = change ? (change.matchedByFolder ? '按文件夹认的' : '') : unmatchedStatus(entry);
  let displayName = row?.displayName || (row && (sourceStem || !name) ? folderFileStem(row.file) : name);
  let problem = entry.repeatNotice || (sourceChoice && issue?.kind !== 'sourceAmbiguous' ? status : undefined);
  if(issue?.kind==='locked')problem=issue.text;
  if(issue?.kind==='published')problem=issue.text||'粘表会跳过，要另排一次请点“再发一次”';
  if (issue?.kind === 'extraBlank' || issue?.kind === 'layout') {
   displayName = issue.label || issue.rowStart || name;
   problem = issue.text;
  } else if (issue?.kind === 'sourceShortage' && issue.reason) {
   problem = issue.text;
  } else if (issue?.kind === 'sourceAmbiguous') {
   displayName = sourceChoice?.requestedDirectory ? sourceChoice.requestedDirectory + '/' + name : name || '没写视频路径';
  } else if (issue?.kind === 'missing' && issue.text) {
   const key = nameKey(issue.label);
   if (!missingNames.has(key)) problem = issue.text;
   missingNames.add(key);
  }
  return {line, id: row?.id || '', name: sourceStem ? displayName + '（原片：' + sourceStem + '）' : displayName || '没对上',
   sourceChoice, status: sourceChoice?.status || status, problem};
 });
 return {count:lines.length,matched:plan.changes.length,lines,pendingSourceLines,
  signature:JSON.stringify({text,changes:plan.changes.map(({row,...fields})=>({id:row.id,...fields})),order:'order' in plan ? plan.order : [],
   choices:choices.map(({key, lines, selected, candidates}) => ({key, lines, selected, ids: candidates.map(candidate => candidate.id).sort()}))})};
}
