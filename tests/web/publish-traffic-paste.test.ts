import assert from 'node:assert/strict';
import {test} from 'node:test';
import {aiLabels} from '../../src/shared/publish/publication';
import type {PublishPasteRow} from '../../src/shared/publish-sheet-paste';
import {publishPastePreview} from '../../src/web/features/publish/publish-sheet-preview';
import {isTrafficSheet, planTrafficSheetPaste, trafficPasteMessages, trafficScheduleIssue} from '../../src/shared/publish/publish-traffic-paste';
import {trafficCopynameFixture} from '../helpers/traffic-copyname-fixture';
import {trafficRepeatFixture} from '../helpers/traffic-repeat-fixture';

const now = Date.parse('2026-11-06T16:00:00+08:00');
const header = ['视频路径', '视频描述', '定时日期', '定时时间', '是否原创', '视频标注', '发布账号'];
const row = {id: 'one', file: '标题AI.mp4', product: '原来带货产品'};
const accounts = [
  {id: 'peer', name: '青禾解读', ownerId: 'other', lastPublishedAt: 999},
  {id: 'mine', name: '青禾解读', ownerId: 'self'},
  {id: 'peer-only', name: '同事号', ownerId: 'other'},
];
const cells = (overrides: Partial<Record<number, string>> = {}) =>
  Object.assign(['Z:\\成品\\标题AI', '表里的描述', '2026/11/7', '9:00', '是', 'AI', '青禾解读'], overrides);
const quote = (cell: string) => /[\t\r\n"]/u.test(cell) ? '"' + cell.replace(/"/gu, '""') + '"' : cell;
const grid = (...rows: string[][]) => rows.map(row => row.map(quote).join('\t')).join('\r\n');
function plan(text: string, rows:PublishPasteRow[] = [row], selections?: ReadonlyMap<string, string>) {
  const result = planTrafficSheetPaste(text, rows, accounts, now, 'self', undefined, selections);
  assert.ok('changes' in result, JSON.stringify(result));
  return result;
}

const sourceStem = '林小满财经-层层转包吃掉利润，风险却留给最底层打工的人';
const copyOf = (sourceStem: string, sourceVersion: number, index: number) => ({
  id: `copy-${index}`, file: `林小满财经-流量视频-去重-${(9087160 + index).toString(16)}.mp4`,
  product: '', sourceStem, sourceVersion,
});

test('42 行重复写编号副本名，优先精确副本、缺名走原片、锁定保留', () => {
  const {copies, sheet} = trafficCopynameFixture();
  const rows = copies.map(copy => ({
    id: copy.id, file: `${copy.title}.mp4`, folderName: copy.folderName, product: '',
    ...(copy.fromBridge ? {sourceStem: copy.sourceStem, sourceVersion: copy.version, sourceId: copy.sourceId} : {}),
    publishLock: copy.locked ? 'uncertain' : undefined,
  })).reverse();
  const text = grid(header, ...sheet.map(entry => cells({0: entry.path, 1: entry.description})));
  const result = plan(text, rows);
  const preview = publishPastePreview(text, result);
  assert.equal(preview.count, 42);
  assert.equal(preview.matched, 10);
  assert.deepEqual(result.sourceChoices, []);
  assert.equal(new Set(result.changes.map(change => change.row.id)).size, 10);
  sheet.forEach(({copy, sourceStem, description}, index) => {
    const entry = result.lines[index];
    const target=index>=21&&index%21>=2?sheet[index%21].copy:copy;
    if (target?.locked) {
      assert.equal(entry.issue?.kind, 'locked');
      assert.equal(entry.lockedRow?.id, target.id);
    } else if(index>=23){
      assert.equal(entry.issue?.kind,'repeatedTarget');
    } else {
      assert.equal(preview.lines[index].id, target?.id);
      assert.equal(entry.change?.description, description);
    }
  });
  assert.equal(result.issues.length, 32);
});

test('按程野简表的 42 行和 24 个文件配对，每次发布保留日期、号和描述',()=>{
  const {rows,lines,text,accounts}=trafficRepeatFixture();
  const result=planTrafficSheetPaste(text,rows,accounts,Date.parse('2026-11-20T12:00:00+08:00'),'self');
  assert.ok('changes' in result);
  assert.equal(result.changes.length,42);
  assert.equal(result.changes.filter(row=>row.repeat).length,18);
  assert.equal(new Set(result.changes.map(row=>row.row.id)).size,24);
  assert.deepEqual(result.issues,[]);
  for(const [i,change] of result.changes.entries()){
    const expected=lines[i];
    assert.deepEqual([change.row.id,accounts.find(account=>account.id===change.accountId)?.name,change.date,change.time,change.description],
      [expected.id,expected.account,expected.date,expected.time,expected.description]);
  }
  const preview=publishPastePreview(text,result);
  assert.equal(preview.lines[0].problem,'这个片子排了 2 次（11/21 分享号、11/24 分享号）');
  assert.equal(preview.lines[1].problem,'这个片子排了 2 次（11/21 分享号、11/24 日常号）');
});

test('同一个文件、号和时间只填首行；时间或账号不同可以再次填',()=>{
  const result=plan(grid(header,
    cells({1:'先写这行',2:'11/21',3:'05:00'}),cells({1:'不要覆盖',2:'2026-11-21',3:'5点'}),
    cells({1:'同号换时间',2:'11/24',3:'05:00'}),cells({1:'同时间换号',2:'11/21',3:'05:00',6:'同事号'})));
  assert.deepEqual(result.changes.map(change=>[change.description,change.repeat]),[
    ['先写这行',undefined],['同号换时间',true],['同时间换号',true],
  ]);
  assert.deepEqual(result.issues.map(issue=>[issue.line,issue.kind]),[[2,'repeatedTarget']]);
  assert.match(result.lines[1].issue?.text||'',/第 1 行/u);
});

test('单行编号副本有精确文件就保留，没有才按原片找；普通原片单行照旧', () => {
  const copies = [
    {id: 'first', file: '晨光-去重-1.mp4', product: ''},
    {id: 'second', file: '晨光-去重-2.mp4', product: ''},
  ];
  const text = grid(header, cells({0: '晨光-去重-2.mp4'}), cells({0: '晨光-去重-３.mp4'}), cells());
  const result = plan(text, [...copies, row]);
  assert.deepEqual(result.changes.map(c => [c.row.id, c.sourceStem]),
    [['second', undefined], ['first', '晨光'], ['one', undefined]]);
  assert.deepEqual(result.issues, []);

  const absent = plan(grid(header, cells({0: '晨光-去重-3.mp4'})), [{...row, file: '晨光.mp4'}]);
  assert.deepEqual(absent.changes, []);
  assert.match(absent.issues[0].text!, /「晨光」表里写了 1 行，发布单里只有 0 份去重片/u);
});

test('重复或缺失编号副本照旧保留跨目录点选，甲的文案不会被乙的猜测副本抢走', () => {
  const first = {id: 'b', file: '街景-去重-1.mp4', product: '', folderName: '乙组'};
  const second = {id: 'a', file: '街景-去重-2.mp4', product: '', folderName: '甲组'};
  const text = grid(header, cells({0: '甲组/街景-去重-1.mp4', 1: '甲文案'}),
    cells({0: '乙组/街景-去重-1.mp4', 1: '乙文案'}));
  const pending = plan(text, [first, second]);
  assert.equal(publishPastePreview(text, pending).matched, 1);
  assert.deepEqual(pending.sourceChoices.map(choice => choice.requestedDirectory), ['甲组']);
  const selected = new Map(pending.sourceChoices.map(choice => [choice.key, 'a']));
  assert.deepEqual(plan(text, [first, second], selected).changes.map(c => [c.row.id, c.description]),
    [['a', '甲文案'], ['b', '乙文案']]);

  const known = {...second, sourceId: '甲原片', sourceStem: '街景', sourceVersion: 2, sourceFolderName: '甲组'};
  const missing = grid(header, cells({0: '甲组/街景-去重-9.mp4', 1: '甲文案'}));
  assert.deepEqual(plan(missing, [first, known]).changes.map(c => [c.row.id, c.description]), [['a', '甲文案']]);
});

test('42 行原片重复 4～6 次：旧去重文件按版本分给每行，预览同时显示去重片和原片', () => {
  const versions = [1, 2, 3, 4, 10, 11];
  let index = 0;
  const groups = [4, 5, 5, 5, 5, 6, 6, 6].map((count, group) =>
    versions.slice(0, count).map(version => copyOf(`${sourceStem}-${group + 1}`, version, ++index)));
  const expected = versions.flatMap((_, offset) => groups.flatMap(group => group[offset] ? [group[offset]] : []));
  const rows = groups.flat().reverse();
  const text = grid(header, ...expected.map((copy, i) => cells({0: `D:\\昊哥出品\\林小满流量视频11.18\\${copy.sourceStem}.mp4`,
    1: `第 ${i + 1} 条描述`, 2: `11/${7 + i % 15}`, 3: `9:${String(i).padStart(2, '0')}`, 6: i % 2 ? '同事号' : '青禾解读'})));
  const result = plan(text, rows);
  assert.equal(result.changes.length, 42);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.order, []);
  assert.deepEqual(result.changes.map(change => change.row.id), expected.map(copy => copy.id));
  assert.equal(new Set(result.changes.map(change => change.row.id)).size, 42);
  result.changes.forEach((change, i) => {
    assert.equal(change.sheetLine, i + 1);
    assert.equal(change.description, `第 ${i + 1} 条描述`);
    assert.equal(change.time, `09:${String(i).padStart(2, '0')}`);
    assert.equal(change.accountId, i % 2 ? 'peer-only' : 'mine');
  });
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => [line.id, line.name]),
    expected.map(copy => [copy.id, `${copy.file.slice(0, -4)}（原片：${copy.sourceStem}）`]));
});

test('一条原片的副本少两份时仅填已有份数，多出的副本保持原样', () => {
  const other = '另一条原片';
  const rows = [copyOf(other, 2, 4), copyOf(sourceStem, 10, 2), copyOf(other, 1, 3), copyOf(sourceStem, 2, 9)];
  const names = [sourceStem, other, sourceStem, sourceStem, sourceStem];
  const text = grid(header, ...names.map(name => cells({0: `D:/原片/${name}`})));
  const result = plan(text, rows);
  assert.deepEqual(result.changes.map(change => change.row.id), ['copy-9', 'copy-3', 'copy-2']);
  const shortage = '这条原片的去重片不够，少 2 份';
  assert.deepEqual(result.issues.map(issue => [issue.kind, issue.line, issue.text]),
    [['sourceShortage', 4, shortage], ['sourceShortage', 5, shortage]]);
  assert.deepEqual(trafficPasteMessages(result.issues), [`${shortage}：${sourceStem}`]);
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => [line.id, line.status]),
    [['copy-9', ''], ['copy-3', ''], ['copy-2', ''], ['', shortage], ['', shortage]]);
});

test('指定去重文件、原片和空路径混填时各用一份，普通重名仍沿用旧规则', () => {
  const first = copyOf(sourceStem, 1, 1), second = copyOf(sourceStem, 2, 2);
  const rows = [second, row, first];
  const text = grid(header, cells({0: sourceStem}), cells({0: first.file}), cells({0: ''}));
  const result = plan(text, rows);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.changes.map(change => change.row.id), [second.id, first.id, row.id]);
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => line.id), [second.id, first.id, row.id]);
  assert.deepEqual(plan(grid(header, cells({0: first.file}), cells({0: first.file})), rows).issues.map(issue => issue.kind),
    ['repeatedTarget']);
});

const folderNames = ['11.7药知堂枇杷秋梨膏 陆远舟1', '11.7药知堂枇杷秋梨膏 陆远舟2'];

const homonyms = [
  {...copyOf('成片', 1, 1), sourceId: '原片乙', sourceFolderName: '乙目录'},
  {...copyOf('成片', 2, 2), sourceId: '原片甲', sourceFolderName: '甲目录'},
];
const crossFolderSheet = (a: string, b: string) => grid(header,
  cells({0: a, 1: '甲文案', 2: '11/21', 6: '青禾解读'}),
  cells({0: b, 1: '乙文案', 2: '11/22', 6: '同事号'}), cells());
const reviewSheet = crossFolderSheet('E:/甲目录/成片.mp4', 'E:/乙目录/成片.mp4');

test('B 混合表：无来源记录也按目录和原片对上，真正重复只保留一行', () => {
  const downloads = [10, 2, 1].map(version => ({
    id: `morning-${version}`, file: `窗边晨光-去重-${version}.mp4`, folderName: `窗边晨光-去重-${version}`, product: '',
  }));
  const rows = [...downloads,
    {id:'orange', file:'蓝色文件夹.mp4', folderName:'橙色文件夹', product:''},
    {id:'blue', file:'蓝色文件夹.mp4', folderName:'蓝色文件夹', product:''},
    {id:'solo', file:'单独点名.mp4', folderName:'独立', product:''},
    {id:'repeat', file:'重复指向.mp4', product:''},
  ];
  const text = grid(header,
    cells({0:'主片\\窗边晨光.mp4', 1:'混合一，按原片'}),
    cells({0:'橙色文件夹\\蓝色文件夹.mp4', 1:'混合二，按文件夹'}),
    cells({0:'单独点名.mp4', 1:'混合三，按文件名'}),
    cells({0:'没有搬进来的片.mp4'}),
    cells({0:'重复指向.mp4'}),
    cells({0:'重复指向.mp4'}));
  const result = plan(text, rows);
  const preview = publishPastePreview(text, result);
  assert.equal(preview.lines.length, 6);
  assert.equal(preview.matched, 4);
  assert.deepEqual(result.sourceChoices, []);
  assert.deepEqual(result.changes.map(change => [change.row.id, change.description]), [
    ['morning-1','混合一，按原片'], ['orange','混合二，按文件夹'], ['solo','混合三，按文件名'], ['repeat','表里的描述'],
  ]);
  assert.deepEqual(result.issues.map(issue => [issue.line, issue.kind]), [
    [4, 'missing'], [6, 'repeatedTarget'],
  ]);
  const morningOnly = grid(header, cells({0:'主片\\窗边晨光.mp4'}));
  assert.equal(plan(morningOnly, [downloads[0]]).changes[0].row.id, 'morning-10');
  const oneSourceDirectory = [downloads[0], {...downloads[2], folderName:'主片'}];
  assert.equal(plan(morningOnly, oneSourceDirectory).changes[0].row.id, 'morning-1');
});

test('无来源记录时，裸文件名和目录同名行待逐份点选，不能先按版号填', () => {
  const first = {id:'b', file:'街景-去重-1.mp4', product:'', folderName:'11月21日'};
  const second = {...first, id:'a', file:'街景-去重-2.mp4'};
  const rows = [first, second, row];
  const text = grid(header, cells({0:'街景.mp4', 1:'甲文案'}), cells({0:'乙组\\街景.mp4', 1:'乙文案'}), cells({0:''}));
  const pending = plan(text, rows);
  assert.deepEqual(pending.changes.map(change => change.row.id), [row.id]);
  assert.deepEqual(pending.sourceChoices.map(choice => [choice.lines, choice.candidates.map(copy => copy.id)]), [
    [[1], ['b','a']], [[2], ['b','a']],
  ]);
  const preview = publishPastePreview(text, pending);
  assert.equal(preview.matched, 1);
  assert.equal(preview.pendingSourceLines, 2);
  assert.equal(preview.lines[1].name, '乙组/街景');
  const [a, b] = pending.sourceChoices;
  const half = plan(text, rows, new Map([[a.key,'a']]));
  assert.deepEqual(half.sourceChoices[1].candidates.map(copy => copy.id), ['b']);
  const chosen = plan(text, rows, new Map([[a.key,'a'], [b.key,'b']]));
  assert.deepEqual(chosen.changes.map(change => [change.row.id, change.description]),
    [['a','甲文案'], ['b','乙文案'], [row.id,'表里的描述']]);
  const oneLeft = plan(text, rows, new Map([[b.key,'b']]));
  assert.deepEqual(oneLeft.changes.map(change => change.row.id), ['a','b',row.id]);
  const duplicate = plan(text, rows, new Map([[a.key,'a'], [b.key,'a']]));
  assert.deepEqual(duplicate.changes.map(change => change.row.id), ['a',row.id]);
  assert.equal(plan(grid(header, cells({0:'街景.mp4'})), [first]).changes[0].row.id, 'b');
  const differentParents = grid(header, cells({0:'E:/甲组/当天/街景.mp4'}), cells({0:'E:/乙组/当天/街景.mp4'}));
  const bothPending = publishPastePreview(differentParents, plan(differentParents, rows));
  assert.deepEqual(bothPending.lines.map(line => line.name), ['E:/甲组/当天/街景','E:/乙组/当天/街景']);
  assert.equal(bothPending.matched, 0);
});

test('发布单里真有两个来源目录：只写一个目录或裸文件名也要先点选', () => {
  const first = {id:'b', file:'街景-去重-1.mp4', product:'', folderName:'乙组'};
  const second = {id:'a', file:'街景-去重-2.mp4', product:'', folderName:'甲组'};
  for (const name of ['街景.mp4', '甲组/街景.mp4']) {
    const text = grid(header, cells({0:name, 1:'甲文案'}));
    const pending = plan(text, [first, second]);
    assert.equal(publishPastePreview(text, pending).matched, 0);
    const [choice] = pending.sourceChoices;
    assert.deepEqual(choice.candidates.map(copy => copy.id), ['b','a']);
    assert.deepEqual(plan(text, [first, second], new Map([[choice.key,'a']])).changes.map(change => change.row.id), ['a']);
  }
  const pending = plan(grid(header, cells({0:'街景.mp4'}), cells({0:first.file})), [first, second]);
  assert.deepEqual(pending.changes.map(change => change.row.id), ['b']);
  assert.deepEqual(pending.sourceChoices[0].candidates.map(copy => copy.id), ['a']);
});

test('桥已认出甲目录时，从乙文件名猜出的第 1 版不会抢甲第 2 版', () => {
  const known = {id:'known', file:'桥返回的成片.mp4', product:'', sourceId:'甲原片', sourceStem:'成片', sourceVersion:2, sourceFolderName:'甲目录'};
  const inferred = {id:'inferred', file:'成片-去重-1.mp4', product:'', folderName:'乙目录'};
  const rows = [known, inferred];
  const a = cells({0:'甲目录/成片.mp4', 1:'甲文案'});
  const exact = plan(grid(header, a), rows);
  assert.deepEqual(exact.changes.map(c => [c.row.id,c.description]), [['known','甲文案']]);
  assert.deepEqual(exact.issues, []);
  const b = cells({0:'乙目录/成片.mp4', 1:'乙文案'});
  const pending = plan(grid(header, b, a, cells({0:''})), rows);
  assert.deepEqual(pending.changes.map(c => c.row.id), ['known']);
  assert.deepEqual(pending.sourceChoices[0].lines, [1]);
  assert.deepEqual(pending.order, []);
  const unresolved = grid(header, cells({0:'成片.mp4'}));
  const manual = plan(unresolved, rows);
  assert.equal(publishPastePreview(unresolved, manual).pendingSourceLines, 1);
  const [choice] = manual.sourceChoices;
  assert.deepEqual(plan(unresolved, rows, new Map([[choice.key,'甲原片']])).changes.map(c => c.row.id), ['known']);
  const namedText = grid(header, a, cells({0:'乙目录/成片-去重-1.mp4', 1:'乙文案'}));
  assert.deepEqual(plan(namedText, rows).changes.map(c => [c.row.id,c.description]), [['known','甲文案'],['inferred','乙文案']]);
});

test('复核粘②：乙版号更小，仍按原片文件夹给甲乙各填自己的号、日期和文案', () => {
  const rows = [...homonyms, row];
  const result = plan(reviewSheet, rows);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.sourceChoices, []);
  assert.deepEqual(result.changes.slice(0, 2).map(c => [c.row.id, c.accountId, c.date, c.description]), [
    ['copy-2', 'mine', '2026-11-21', '甲文案'], ['copy-1', 'peer-only', '2026-11-22', '乙文案'],
  ]);
  assert.deepEqual(publishPastePreview(reviewSheet, result).lines.map(l => l.id), ['copy-2', 'copy-1', 'one']);
  const moreA = {...homonyms[1], id: 'copy-a3', sourceVersion: 3};
  const repeats = plan(grid(header, ...['甲目录','乙目录','甲目录','乙目录'].map(f => cells({0:f+'/成片.mp4'}))), [...rows, moreA]);
  assert.deepEqual(repeats.changes.map(c => c.row.id), ['copy-2','copy-1','copy-a3']);
  assert.deepEqual(repeats.issues.map(i => [i.line,i.text]), [[4,'这条原片的去重片不够，少 1 份']]);
});

test('文件夹缺失、对不上或同名时，只让同事选没认出的原片', () => {
  for (const [text, rows] of [
    [crossFolderSheet('成片.mp4', '乙目录/成片.mp4'), homonyms],
    [crossFolderSheet('别的目录/成片.mp4', '乙目录/成片.mp4'), homonyms],
    [reviewSheet, homonyms.map(copy => ({...copy, sourceFolderName:'甲目录'}))],
    [reviewSheet, homonyms.map((copy, i) => i ? copy : {...copy, sourceFolderName:''})],
  ] as const) {
    const result = plan(text, [...rows, row]);
    const matchedByPath = rows === homonyms;
    assert.deepEqual(result.changes.map(c => c.row.id), matchedByPath ? ['copy-1', 'one'] : ['one']);
    const [choice] = result.sourceChoices;
    assert.deepEqual(choice.lines, matchedByPath ? [1] : [1, 2]);
    assert.deepEqual(choice.candidates.map(c => c.id), ['原片乙', '原片甲']);
    assert.deepEqual(result.issues.map(i => [i.kind, i.line]), choice.lines.map(line => ['sourceAmbiguous', line]));
    assert.match(trafficPasteMessages(result.issues).join(), /成片.*没填/u);
    const preview = publishPastePreview(text, result);
    assert.equal(preview.pendingSourceLines, choice.lines.length);
    for (const line of choice.lines) {
      assert.equal(preview.lines[line - 1].status, '同名两条，点一条选');
      assert.equal(preview.lines[line - 1].sourceChoice?.candidates.length, 2);
    }
  }
});

test('手选的两组各按所选原片的版号分份，副本不足不借用其他原片', () => {
  const text = grid(header, ...['成片.mp4', '另个成片.mp4', '成片.mp4', '成片.mp4'].map((name, i) => cells({0: name, 1: '文案' + i})));
  const rows = [
    ...homonyms, {...homonyms[1], id: 'copy-a1', sourceVersion: 1},
    {...copyOf('另个成片', 1, 3), sourceId: '另一条乙', sourceFolderName: '另乙'},
    {...copyOf('另个成片', 1, 4), sourceId: '另一条甲', sourceFolderName: '另甲'},
  ];
  const pending = plan(text, rows);
  assert.deepEqual(pending.sourceChoices.map(choice => choice.lines), [[1, 3, 4], [2]]);
  const selections = new Map([[pending.sourceChoices[0].key, '原片甲']]);
  const partial = plan(text, rows, selections);
  assert.deepEqual(partial.changes.map(c => [c.row.id, c.description]), [['copy-a1', '文案0'], ['copy-2', '文案2']]);
  assert.deepEqual(partial.issues.map(i => [i.kind, i.line]), [['sourceAmbiguous', 2], ['sourceShortage', 4]]);
  const preview = publishPastePreview(text, partial);
  assert.equal(preview.pendingSourceLines, 1);
  assert.equal(preview.lines[0].status, '已选 · 甲目录');
  assert.equal(preview.lines[3].problem, '这条原片的去重片不够，少 1 份');
  selections.set(pending.sourceChoices[1].key, '另一条乙');
  const full = plan(text, rows, selections);
  assert.deepEqual(full.changes.map(c => c.row.id), ['copy-a1', 'copy-3', 'copy-2']);
  assert.deepEqual(full.sourceChoices.map(c => c.selected), ['原片甲', '另一条乙']);
  assert.deepEqual(full.issues.map(i => [i.kind, i.line]), [['sourceShortage', 4]]);
});

test('同一原片手选和路径匹配混填时，给路径匹配的行保留份数', () => {
  const text = crossFolderSheet('成片.mp4', '乙目录/成片.mp4');
  const rows = [...homonyms, row];
  const [choice] = plan(text, rows).sourceChoices;
  const result = plan(text, rows, new Map([[choice.key, '原片乙']]));
  assert.deepEqual(result.changes.map(c => c.row.id), ['copy-1', 'one']);
  assert.deepEqual(result.issues.map(i => [i.kind, i.line]), [['sourceShortage', 1]]);
});

test('两个已知同名原片按目录或点选配对，只从文件名认出的副本仍可逐份点名', () => {
  const inferred = {id: 'inferred', file: '成片-去重-3.mp4', product: '', folderName: '成片-去重-3'};
  const rows = [...homonyms, inferred, row];
  const text = grid(header, cells({0: '甲目录/成片.mp4'}), cells({0: '成片.mp4'}), cells({0: ''}));
  const pending = plan(text, rows);
  assert.deepEqual(pending.changes.map(c => c.row.id), ['copy-2', 'one']);
  const [choice] = pending.sourceChoices;
  assert.deepEqual(choice.lines, [2]);
  assert.deepEqual(choice.candidates.map(c => c.id), ['原片乙', '原片甲']);
  const selected = plan(text, rows, new Map([[choice.key, '原片乙']]));
  assert.deepEqual(selected.changes.map(c => c.row.id), ['copy-2', 'copy-1', 'one']);
  assert.deepEqual(selected.issues, []);
  const named = plan(grid(header, cells({0: inferred.file})), rows);
  assert.deepEqual(named.changes.map(c => c.row.id), [inferred.id]);
});

test('复核粘②：旧来源桥看见多目录就停，无桥且文件名不含原片名时提示没对上', () => {
  const old = homonyms.map(({sourceId, sourceFolderName, ...copy}) => copy);
  const ordinary = plan(crossFolderSheet('甲目录/成片.mp4', '甲目录/成片.mp4'),
    [...old.map(copy => ({...copy, file:'成片-去重-'+copy.sourceVersion+'.mp4',folderName:'成片-去重-'+copy.sourceVersion})), row]);
  assert.deepEqual(ordinary.changes.map(c => c.row.id), ['copy-1','copy-2','one']);
  assert.deepEqual(ordinary.issues, []);
  for (const [text, rows] of [
    [reviewSheet, old],
    [crossFolderSheet('E:/仓库甲/当天/成片.mp4','E:/仓库乙/当天/成片.mp4'), old],
    [crossFolderSheet('成片.mp4','成片.mp4'), old.map((c,i) => ({...c,folderName:i?'甲目录':'乙目录'}))],
    [reviewSheet, [old[0],homonyms[1]]],
  ] as const) {
    const result = plan(text, [...rows, row]);
    assert.deepEqual(result.changes.map(c => c.row.id), ['one']);
    assert.deepEqual(result.issues.map(i => i.kind), ['sourceAmbiguous','sourceAmbiguous']);
    assert.deepEqual(result.sourceChoices, []);
  }
  const noBridge = plan(reviewSheet,[...old.map(({sourceStem,sourceVersion,...copy}) => copy),row]);
  assert.deepEqual(noBridge.changes.map(c => c.row.id), ['one']);
  assert.deepEqual(noBridge.issues.map(i => i.kind), ['missing','missing']);
  assert.deepEqual(noBridge.sourceChoices, []);
  const withBlank = plan(reviewSheet + '\r\n' + grid(cells({0:''})), [...old,row]);
  assert.deepEqual(withBlank.changes.map(c => c.row.id), ['one']);
  assert.deepEqual(withBlank.issues.map(i => i.line), [1,2,4]);
});
const folderRows = folderNames.map((folderName, i) => ({id: 'folder-' + i, file: folderNames[1] + '.mp4', product: '', folderName}));
const folderPath = (folder: string, name = folderNames[1]) => 'Z:\\示例盘\\成品\\程野\\11月\\11.7\\已剪\\' + folder + '\\' + name + '.mp4';

test('文件夹：同文件名不同文件夹各配各的，同一路径重复会指向同一份', () => {
  const result = plan(grid(header, ...folderNames.map(folder => cells({0: folderPath(folder)}))), folderRows);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.changes.map(change => [change.row.id, (change as any).matchedByFolder]), [['folder-0', true], ['folder-1', true]]);
  assert.deepEqual(plan(grid(header, cells({0: folderPath(folderNames[0])}), cells({0: folderPath(folderNames[0])})), folderRows).issues.map(issue => issue.kind), ['repeatedTarget']);
});

test('文件夹：消歧失败不挡其他行，只有一行时也能按文件夹认', () => {
  const result = plan(grid(header, cells({0: folderNames[1] + '.mp4'}), cells()),
    [...folderRows.map((row, i) => ({...row, folderName: '程野' + i})), row]);
  assert.deepEqual(result.changes.map(change => change.row.id), ['one']);
  assert.equal(result.issues[0].text, '发布单里有重名视频，这条没改');
  const single = plan(grid(header, cells({0: folderNames[1] + '.mp4'})), folderRows);
  assert.equal(single.changes[0].row.id, 'folder-1');
  assert.equal((single.changes[0] as any).matchedByFolder, true);
});

test('文件夹：文件名和文件夹认上同片且同号同时间，保留首行；匹配仍只拿 N', () => {
  const result = plan(grid(header, cells({0: folderNames[0] + '.mp4'}), cells({0: folderNames[1] + '.mp4'})), folderRows.slice(0, 1));
  assert.deepEqual(result.changes.map(change=>change.row.id), ['folder-0']);
  assert.deepEqual(result.issues.map(issue => issue.kind), ['repeatedTarget']);
  assert.equal(plan(grid(header, cells({0: folderPath(folderNames[0], '别的片')})), folderRows.slice(0, 1)).issues[0].kind, 'missing');
  assert.equal(plan(grid(header, cells({0: folderNames[0] + '.mp4'})), [{...folderRows[0], folderName: '已剪'}]).issues[0].kind, 'missing');
  assert.equal(plan(grid(header, cells({0: folderNames[0] + '.mp4'})), folderRows.map(({folderName, ...row}) => row)).issues[0].kind, 'missing');
  const unique = plan(grid(header, cells({0: folderNames[1] + '.mp4'})), [folderRows[1]]);
  assert.equal(Object.hasOwn(unique.changes[0], 'matchedByFolder'), false);
});

test('文件夹：按文件夹认上的、冲突的行都被 taken 保留，不再分给无路径行', () => {
  const result = plan(grid(header, cells({0: folderNames[0] + '.mp4'}), cells({0: ''})), [folderRows[0], row]);
  assert.deepEqual(result.changes.map(change => change.row.id), ['folder-0', 'one']);
  const conflict = plan(grid(header, cells({0: folderNames[0] + '.mp4'}), cells({0: folderNames[1] + '.mp4'}), cells({0: ''})), [folderRows[0], row]);
  assert.deepEqual(conflict.changes.map(change => change.row.id), ['folder-0','one']);
  assert.deepEqual(conflict.issues.map(issue => issue.kind), ['repeatedTarget']);
});

test('表里多个路径写同一名字：区分重复指向一份和发布单里真有多份同名', () => {
  const text = grid(header, cells({0: 'D:/甲/标题AI.mp4'}), cells({0: 'D:/乙/标题AI.mp4'}));
  for (const rows of [[row], [row, {...row, id: 'also'}]]) {
    const result = plan(text, rows);
    assert.equal(result.changes.length,rows.length===1?1:0);
    const kind = rows.length === 1 ? 'repeatedTarget' : 'ambiguous';
    assert.deepEqual(result.issues.map(issue => issue.kind), rows.length===1?[kind]:[kind,kind]);
    assert.deepEqual(publishPastePreview(text,result).lines.map(line=>line.status),
      rows.length===1?['','同一个片子、同一个号和时间，只填第 1 行']:['重名','重名']);
  }
});

test('文件夹：流量对照的锁定和重名按来源行显示，不被同 N 的另一行串走', () => {
  const rows = folderRows.map((row, i) => ({...row, folderName: i ? '别的号' : row.folderName, ...(i ? {} : {publishLock: 'uncertain'})}));
  const text = grid(header, cells({0: folderPath(folderNames[0])}), cells({0: folderPath('没有对应文件夹')}));
  const result = plan(text, rows);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => line.status), ['发到一半，待核对', '重名']);
});

test('自动认表，原带货表不会误走流量分支', () => {
  assert.ok(isTrafficSheet(grid(header, cells())));
  assert.ok(isTrafficSheet(grid(cells())));
  assert.ok(isTrafficSheet(grid(['路径', '描述'], ['D:/标题AI', '文字'])));
  assert.ok(isTrafficSheet(grid(cells({0: '"d:/标题AI/"'}))));
  assert.equal(isTrafficSheet('日期\t视频名称\t发布标题\t账号\n11.7\t标题AI\t内容\t青禾解读'), false);
});

test('有表头、无表头、重排列和无关列得到同一份计划', () => {
  const expected = plan(grid(header, cells()));
  assert.equal(expected.changes[0].accountId, 'mine');
  assert.equal(expected.changes[0].aiLabel, '含AI生成内容');
  assert.deepEqual(expected.issues, []);
  assert.deepEqual(plan(grid(cells())), expected);
  const order = [6, 3, 4, 1, 0, 5, 2];
  assert.deepEqual(plan(grid([...order.map(i => header[i]), '备注'], [...order.map(i => cells()[i]), '忽略'])), expected);
  assert.deepEqual(plan(grid(['路径', '发布标题', '发布日期', '发布时间', '原创', '标注', '账号'], cells())), expected);
});

test('流量表的原片、文件夹、文件名和缺片逐行对应同一份计划', () => {
  const rows = [row, {...homonyms[1], sourceStem: '原片'}, ...folderRows];
  const data = [
    cells({0: 'D:/原片目录/原片.mov', 1: '原片文案'}),
    cells({0: folderPath(folderNames[0]), 1: '文件夹文案'}),
    cells({0: row.file, 1: '文件名文案'}),
    cells({0: '不在发布单.mov'}),
  ];
  const aliasHeader = ['路径', '发布标题', '发布日期', '发布时间', '原创', '标注', '账号'];
  const order = [5, 2, 1, 4, 6, 0, 3];
  for (const text of [
    grid(...data),
    grid(header, ...data),
    grid(aliasHeader, ...data),
    '\uFEFF' + grid(['备注', ...order.map(i => aliasHeader[i])], ...data.map(line => ['', ...order.map(i => line[i])])),
    grid(['视频路径', '描述', '日期', '时间', '原创', '标注', '账号'], ...data),
  ]) {
    assert.ok(isTrafficSheet(text));
    const result = plan(text, rows);
    const preview = publishPastePreview(text, result);
    assert.equal(preview.count, 4);
    assert.equal(preview.matched, 3);
    assert.deepEqual(preview.lines.map(line => [line.line, line.id, line.status]),
      [[1, 'copy-2', ''], [2, 'folder-0', '按文件夹认的'], [3, 'one', ''], [4, '', '没对上']]);
    assert.deepEqual(result.lines.map(line => line.change?.row.id), ['copy-2', 'folder-0', 'one', undefined]);
    assert.deepEqual(preview.lines.flatMap(line => line.id ? [line.id] : []), result.changes.map(change => change.row.id));
    assert.deepEqual(result.changes.map(change => change.description), ['原片文案', '文件夹文案', '文件名文案']);
  }
});

test('重复列别名和无表头列数错位整体拦住', () => {
  for (const text of [grid([...header, '路径'], [...cells(), 'D:/其他']), grid(cells().slice(0, 6)),
    grid(cells(), [...cells(), '多出一格'])])
    assert.deepEqual(planTrafficSheetPaste(text, [row], accounts, now, 'self'), {error: '表格的列和预想的不一样，请连表头一起复制再粘'});
  assert.ok('error' in planTrafficSheetPaste('视频路径\t视频描述\n"D:/没闭合', [row], accounts, now, 'self'));
});

test('路径只取最后一段，文件、文件夹、引号、斜杠、宽度和大小写均能对上', () => {
  for (const path of ['Z:\\成品\\标题AI', 'd:/成品/标题ai.MP4', '"D:\\成品\\标题ＡＩ\\"', 'D:/标题AI/', '  D:\\标题AI.mov  '])
    assert.equal(plan(grid(header, cells({0: path}))).changes[0].row.id, 'one');
  assert.equal(plan(grid(header, cells({0: '标题AI.mp4'}))).changes[0].row.id, 'one');
  assert.equal(plan(grid(cells({0: '标题AI.mp4'}))).changes[0].row.id, 'one');
  assert.equal(plan(grid(header, cells({0: 'D:/①'})), [{...row, file: '1.mp4'}]).issues[0].kind, 'missing');
});

// 11-06 同事原样的表：视频路径那列删空了，描述每行都是“#科普”，定时 10/28–11/3 都已经过了（今天 11-06）。
const colleagueRows = [
  ['2026/10/28', '5:00'], ['2026/10/29', '16:00'], ['2026/10/30', '5:00'], ['2026/10/31', '16:00'],
  ['2026/11/1', '5:00'], ['2026/11/2', '16:00'], ['2026/11/3', '5:00'],
].map(([date, time]) => ['', '#科普', date, time, '是', '', '安然趣闻']);
const colleagueAccounts = [...accounts, {id: 'anran', name: '安然趣闻', ownerId: 'self'}];
// 拖进来的顺序是乱的，按名字顺序对：2 在 10 前面。
const dragged = ['安然流量10', '安然流量2', '安然流量7', '安然流量1', '安然流量3', '安然流量5', '安然流量4']
  .map(name => ({id: 'id-' + name, file: name + '.mp4', product: ''}));

test('同事原样 7 行：路径删空了，按名字顺序对上，描述照填，过了的定时不勾并写“已经过了”', () => {
  for (const text of [grid(header, ...colleagueRows), grid(...colleagueRows)]) {
    assert.ok(isTrafficSheet(text));
    const result = planTrafficSheetPaste(text, dragged, colleagueAccounts, now, 'self');
    assert.ok('changes' in result, JSON.stringify(result));
    assert.deepEqual(result.order.map(item => item.name),
      ['安然流量1', '安然流量2', '安然流量3', '安然流量4', '安然流量5', '安然流量7', '安然流量10']);
    assert.deepEqual(result.order.map(item => item.line), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(result.order[0].when, '2026/10/28 5:00');
    assert.deepEqual(result.changes.map(change => change.row.id), result.order.map(item => item.rowId));
    for (const change of result.changes) {
      assert.equal(change.description, '#科普');
      assert.equal(change.accountId, 'anran');
      assert.equal(change.original, true);
      assert.equal(change.aiLabel, undefined);
      assert.equal(change.deselect, true);
    }
    assert.deepEqual(result.issues.map(issue => issue.kind), Array(7).fill('past'));
    assert.match(result.issues[0].text!, /^定时 10-28 05:00 已经过了/u);
    assert.ok(trafficPasteMessages(result.issues)[0].startsWith('7 条定时已经过了，先没勾：安然流量1'));
  }
});

test('没写路径的行数和发布单对不上就整段不填，填过的行不再参与按顺序对', () => {
  const short = planTrafficSheetPaste(grid(header, ...colleagueRows), dragged.slice(0, 5), colleagueAccounts, now, 'self');
  assert.deepEqual(short, {error: '表里有 7 行没写视频路径，发布单里勾选且还没填的片子有 5 条，对不上。请连视频路径一起复制，或者勾选这 7 条片子再粘'});
  // 前两条已经填过：剩下 5 条正好对上 5 行。
  const rows5 = colleagueRows.slice(0, 5);
  const waiting = planTrafficSheetPaste(grid(header, ...rows5), dragged, colleagueAccounts, now, 'self', new Set(['id-安然流量1', 'id-安然流量2']));
  assert.ok('changes' in waiting);
  assert.deepEqual(waiting.order.map(item => item.name), ['安然流量3', '安然流量4', '安然流量5', '安然流量7', '安然流量10']);
  // 全都填过、再粘一次改错：行数和全部条数一样，照全部按顺序对。
  const again = planTrafficSheetPaste(grid(header, ...colleagueRows), dragged, colleagueAccounts, now, 'self', new Set(dragged.map(row => row.id)));
  assert.ok('changes' in again);
  assert.equal(again.order.length, 7);
  // 锁着的不参与。
  const locked = planTrafficSheetPaste(grid(header, ...colleagueRows), dragged.map((row, i) => i ? row : {...row, publishLock: 'uncertain'}), colleagueAccounts, now, 'self');
  assert.ok('error' in locked);
});

test('空路径只占勾选且没锁的条目，补填和整批改错都跳过未勾选的片子', () => {
  const rows = [
    {id:'ten', file:'片10.mp4', product:'', sel:true},
    {id:'off', file:'片1.mp4', product:'', sel:false},
    {id:'locked', file:'片3.mp4', product:'', sel:true, publishLock:'uncertain'},
    {id:'two', file:'片2.mp4', product:'', sel:true},
  ];
  const filled = new Set(['two']);
  const blank = cells({0:''});
  const mixed = planTrafficSheetPaste(grid(header, blank, cells({0:'片1.mp4'}), cells({0:'片3.mp4'})),
    rows, accounts, now, 'self', filled);
  assert.ok('changes' in mixed);
  assert.deepEqual(mixed.order.map(line => line.rowId), ['ten']);
  assert.deepEqual(mixed.changes.map(change => change.row.id), ['ten','off']);
  assert.equal(mixed.lines[2].issue?.kind, 'locked');

  const retry = planTrafficSheetPaste(grid(header, blank, blank), rows, accounts, now, 'self', filled);
  assert.ok('changes' in retry);
  assert.deepEqual(retry.order.map(line => line.rowId), ['two','ten']);
  const mismatch = planTrafficSheetPaste(grid(header, blank, blank, blank), rows, accounts, now, 'self', filled);
  assert.ok('error' in mismatch);
  assert.match(mismatch.error, /勾选且还没填的片子有 1 条（连已填的共 2 条）/u);
  const none = planTrafficSheetPaste(grid(header, blank), rows.map(row => ({...row, sel:false})), accounts, now, 'self');
  assert.ok('error' in none);
  assert.match(none.error, /勾选且还没填的片子有 0 条/u);
});

test('空路径可填同一文件的另一条勾选排期，遇到未分清的重名文件就留给写路径的行', () => {
  const first = {id:'first', file:'同名.mp4', product:'', folderName:'甲'};
  const repeat = {...first, id:'repeat', sourceVideoId:first.id, sel:true};
  const other = {id:'other', file:'别的片.mp4', product:'', sel:true};
  const rows = [first, {...first, id:'second', folderName:'乙'}, other];
  const blank = cells({0:''});
  const ambiguous = planTrafficSheetPaste(grid(header, cells({0:'同名.mp4'}), blank), rows, accounts, now, 'self',
    undefined, undefined, undefined, [repeat, other]);
  assert.ok('changes' in ambiguous);
  assert.equal(ambiguous.issues[0].kind, 'ambiguous');
  assert.deepEqual(ambiguous.order.map(line => line.rowId), [other.id]);
  const named = planTrafficSheetPaste(grid(header, cells({0:'甲/同名.mp4'}), blank), rows, accounts, now, 'self',
    undefined, undefined, undefined, [first, repeat]);
  assert.ok('changes' in named);
  assert.deepEqual(named.changes.map(change => change.row.id), [first.id, repeat.id]);
});

test('有的行写了名字、有的没写：写了的按名字对，没写的按顺序对剩下的', () => {
  const text = grid(header, cells({0: 'F:\\安然流\\安然流量10.mp4', 6: '安然趣闻'}), ...colleagueRows.slice(0, 6));
  const result = planTrafficSheetPaste(text, dragged, colleagueAccounts, now, 'self');
  assert.ok('changes' in result, JSON.stringify(result));
  assert.equal(result.changes[0].row.id, 'id-安然流量10');
  assert.equal(result.changes[0].description, '表里的描述');
  assert.deepEqual(result.order.map(item => [item.line, item.name]),
    [[2, '安然流量1'], [3, '安然流量2'], [4, '安然流量3'], [5, '安然流量4'], [6, '安然流量5'], [7, '安然流量7']]);
});

test('视频路径那一列整列删掉也认得是流量表', () => {
  const columns = header.slice(1);
  const text = grid(columns, ...colleagueRows.map(cellsOf => cellsOf.slice(1)));
  assert.ok(isTrafficSheet(text));
  const result = planTrafficSheetPaste(text, dragged, colleagueAccounts, now, 'self');
  assert.ok('changes' in result, JSON.stringify(result));
  assert.equal(result.order.length, 7);
  assert.equal(result.changes[0].description, '#科普');
});

test('Excel 引号内的换行、Tab 和双引号完整保留', () => {
  const text = '第一行\r\n第二行\t带 "引号"';
  assert.equal(plan(grid(header, cells({1: text}))).changes[0].description, text);
});

test('规定的日期和 Excel 两位年写法都得到 2026-11-07', () => {
  for (const date of ['2026/11/7', '2026-11-07', '2026.11.7', '2026年11月7日', '11/7', '11-7', '11月7日', '11-07-26'])
    assert.equal(plan(grid(header, cells({2: date}))).changes[0].date, '2026-11-07', date);
});

test('规定的时间写法和 12 小时边界', () => {
  for (const time of ['9:00', '09:00', '9:00:00', '９：００', '9点', '上午 9:00', '9:00 AM'])
    assert.equal(plan(grid(header, cells({3: time}))).changes[0].time, '09:00', time);
  for (const [time, expected] of [['9点30', '09:30'], ['下午6:00', '18:00'], ['9:00 PM', '21:00'], ['12:00 AM', '00:00'], ['下午12:00', '12:00']])
    assert.equal(plan(grid(header, cells({3: time}))).changes[0].time, expected);
});

test('原创是否和默认，标注别名、七个标准标签及空白', () => {
  for (const original of ['是', '否', '', '写错']) {
    const result = plan(grid(header, cells({4: original})));
    assert.equal(result.changes[0].original, original !== '否');
    assert.equal(result.issues.length, original === '写错' ? 1 : 0);
  }
  for (const label of ['AI', '含AI', 'AI生成', '含AI生成内容'])
    assert.equal(plan(grid(header, cells({5: label}))).changes[0].aiLabel, '含AI生成内容');
  for (const label of aiLabels) assert.equal(plan(grid(header, cells({5: label}))).changes[0].aiLabel, label);
  for (const label of ['无', '不标注', '无需标注']) assert.equal(plan(grid(header, cells({5: label}))).changes[0].aiLabel, '无需标注');
  assert.equal(plan(grid(header, cells({5: ''}))).changes[0].aiLabel, undefined);
  assert.equal(plan(grid(header, cells({5: '错字'}))).issues[0].kind, 'aiLabel');
});

test('同名号优先本人，只有同事时直接填，找不到时其余照填', () => {
  assert.equal(plan(grid(header, cells())).changes[0].accountId, 'mine');
  assert.equal(plan(grid(header, cells({6: '同事号'}))).changes[0].accountId, 'peer-only');
  const missing = plan(grid(header, cells({6: '陌生号'})));
  assert.equal(missing.changes[0].accountId, undefined);
  assert.equal(missing.changes[0].description, '表里的描述');
  assert.equal(trafficPasteMessages(missing.issues)[0], '1 条表里的号“陌生号”这里没有');
});

test('表内和发布单重名、锁定行与找不到片子均不改', () => {
  assert.equal(plan(grid(header, cells(), cells())).changes.length,1);
  assert.equal(plan(grid(header, cells()), [row, {...row, id: 'two'}]).issues[0].kind, 'ambiguous');
  assert.equal(plan(grid(header, cells()), [{...row, publishLock: 'uncertain'}]).changes.length, 0);
  const result = plan(grid(header, cells({0: 'Z:/没拖入'})));
  assert.equal(trafficPasteMessages(result.issues)[0], '1 条发布单里没有：没拖入（先把视频拖进来再粘）');
});

test('非法时间日期取消勾选，其余字段照填', () => {
  for (const [date, time, kind] of [['11/5', '9:00', 'past'],
    ['11/6', '16:00', 'past'], ['11/31', '9:00', 'date'], ['没日期', '9:00', 'date'],
    ['11/7', '25:00', 'time'], ['11/7', '9:60', 'time'], ['11/7', '9:00:30', 'time'], ['', '25:00', 'time']]) {
    const result = plan(grid(header, cells({2: date, 3: time})));
    assert.equal(result.changes[0].deselect, true, date + ' ' + time);
    assert.equal(result.changes[0].traffic, true);
    assert.equal(result.changes[0].accountId, 'mine');
    assert.equal(result.issues[0].kind, kind);
  }
});

test('仅日期配顶上时间，仅时间保留表里时间、日期留给顶上', () => {
  const date = plan(grid(header, cells({3: ''}))).changes[0];
  assert.equal(date.date, '2026-11-07');
  assert.equal(date.time, undefined);
  const time = plan(grid(header, cells({2: ''})));
  assert.equal(time.changes[0].date, undefined);
  assert.equal(time.changes[0].time, '09:00');
  assert.equal(time.changes[0].deselect, undefined);
  assert.equal(time.issues.length, 0);
  const empty = plan(grid(header, cells({2: '', 3: ''}))).changes[0];
  assert.equal(empty.date, undefined);
  assert.equal(empty.time, undefined);
});

test('北京时间月边界和至少一分钟，与宿主规则一致', () => {
  const edge = Date.parse('2026-10-31T16:00:00Z');
  assert.equal(trafficScheduleIssue({date: '2026-11-01', time: '00:01'}, edge), undefined);
  assert.equal(trafficScheduleIssue({date: '2026-10-31', time: '23:59'}, edge)?.kind, 'past');
  assert.equal(trafficScheduleIssue({date: '2026-11-01', time: '00:00'}, edge)?.kind, 'past');
  assert.equal(trafficScheduleIssue({date: '2026-12-01', time: '09:00'}, edge), undefined);
  assert.equal(trafficScheduleIssue({date: '2026-11-01', time: '00:01'}, edge+1)?.kind, 'tooSoon');
});

test('次月、跨年及无年份的次年一月都保留勾选和表里的时间', () => {
  const now = Date.parse('2026-12-24T14:00:00+08:00');
  for (const [input, expected] of [['2027/1/1','2027-01-01'], ['1月7日','2027-01-07'], ['03-01-27','2027-03-01']]) {
    const result = planTrafficSheetPaste(grid(header, cells({2: input})), [row], accounts, now, 'self');
    assert.ok('changes' in result);
    assert.deepEqual(result.issues, []);
    assert.equal(result.changes[0].deselect, undefined);
    assert.equal(result.changes[0].date, expected);
    assert.equal(result.changes[0].time, '09:00');
  }
  const past = planTrafficSheetPaste(grid(header, cells({2: '2026/1/7'})), [row], accounts, now, 'self');
  assert.ok('changes' in past);
  assert.equal(past.issues[0].kind, 'past');
  assert.equal(past.changes[0].deselect, true);
});

test('长描述不填、空描述保留，结果列表最多显示五个名字', () => {
  assert.equal(plan(grid(header, cells({1: '字'.repeat(2001)}))).changes[0].description, undefined);
  assert.equal(plan(grid(header, cells({1: ''}))).changes[0].description, undefined);
  const result = plan(grid(header, ...Array.from({length: 8}, (_, i) => cells({0: 'D:/没拖入' + i}))));
  const [message] = trafficPasteMessages(result.issues);
  assert.ok(message.includes('等 8 条'));
  assert.ok(!message.includes('没拖入5'));
});
