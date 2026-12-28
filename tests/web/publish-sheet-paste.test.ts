import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planPublishSheetPaste, publishPasteMessages} from '../../src/shared/publish-sheet-paste';
import {publishPastePreview} from '../../src/web/features/publish/publish-sheet-preview';
import {publishColumnsFixture, liuHongmeiPublishFixture} from '../helpers/publish-sheet-paste-fixture.js';

const header = ['日期', '达人', '产品', '链接', 'ai名', '名字', '状态', '视频名称', '发布标题', '账号', '日期', '备注'];
const accounts = [
  {id: 'mine', name: '青禾日常号', ownerId: 'self'},
  {id: 'peer', name: '青禾解读', ownerId: 'coworker'},
];
const row = {id: 'one', file: '11.4-仁和核桃油-青禾-1AI.mp4', product: ''};
const name = '11.4-仁和核桃油-青禾-1ai';
const link = 'weixinstoresubhs/6000000014947532';
const cells = (overrides: Partial<Record<number, string>> = {}) =>
  Object.assign(['10.1', '青禾', ' 仁和DHA核桃油 ', link, '名字', '负责人', '✓', name, '发布描述', '青禾解读', '11.4', ''], overrides);
const grid = (...lines: string[][]) => lines.map(line => line.join('\t')).join('\r\n');
type PasteAccount = Parameters<typeof planPublishSheetPaste>[2][number];
const plan = (text: string, rows: Parameters<typeof planPublishSheetPaste>[1] = [row], channelList: readonly PasteAccount[] = accounts) =>
  planPublishSheetPaste(text, rows, channelList, '2026-10-30', 'self');

test('带货表在十二月粘次年一月，保留显式年份和原有的过去日期提示', () => {
  for (const [input, expected] of [['1.2','2027-01-02'], ['2027/1/2','2027-01-02'], ['2026/1/2','']]) {
    const result = planPublishSheetPaste(grid(header, cells({10:input})), [row], accounts, '2026-12-24', 'self');
    assert.ok('changes' in result);
    assert.equal(result.changes[0].date, expected || undefined);
    assert.deepEqual(result.issues.map(issue=>issue.kind), expected ? [] : ['past']);
  }
});

const folderNames = ['11.7药知堂枇杷秋梨膏 陆远舟1', '11.7药知堂枇杷秋梨膏 陆远舟2'];
const folderRows = folderNames.map((folderName, i) => ({id: 'folder-' + i, file: folderNames[1] + '.mp4', product: '', folderName}));
const folderAccounts = folderNames.map((_, i) => ({id: 'hu-' + i, name: '陆远舟' + (i + 1)}));
const folderPlan = (names = folderNames, rows = folderRows) => {
  const result = plan(grid(header, ...names.map((name, i) => cells({7: name, 9: '陆远舟' + (i + 1)}))), rows, folderAccounts);
  assert.ok('changes' in result);
  return result;
};

test('文件夹：现场同名错名各配各的，账号不参与认片，对照沿用实际配对', () => {
  const result = folderPlan();
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.changes.map(change => [change.row.id, change.accountId, (change as any).matchedByFolder]),
    [['folder-0', 'hu-0', true], ['folder-1', 'hu-1', true]]);
  const text = grid(header, ...folderNames.map((name, i) => cells({7: name, 9: '陆远舟' + (i + 1)})));
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => [line.id, line.status]),
    [['folder-0', '按文件夹认的'], ['folder-1', '按文件夹认的']]);
  const swapped = folderPlan([...folderNames].reverse());
  assert.deepEqual(swapped.changes.map(change => change.row.id), ['folder-1', 'folder-0']);
});

test('文件夹：不能消歧照旧报重名，其他行照常填', () => {
  const result = folderPlan([folderNames[1], '正常片'], [...folderRows.map((row, i) => ({...row, folderName: '程野' + i})),
    {id: 'normal', file: '正常片.mp4', product: '', folderName: '已剪'}]);
  assert.deepEqual(result.changes.map(change => change.row.id), ['normal']);
  assert.equal(result.issues[0].text, '发布单里有重名视频，这条没改');
});

test('文件夹：同片被两行认上，两个号各留一行', () => {
  const result = folderPlan(folderNames, folderRows.slice(0, 1));
  assert.deepEqual(result.changes.map(change=>[change.row.id,change.repeat]), [['folder-0',undefined],['folder-0',true]]);
  assert.deepEqual(result.issues, []);
  const text = grid(header, ...folderNames.map(name => cells({7: name})));
  assert.match(publishPastePreview(text, result).lines[0].problem ?? '', /这个片子排了 2 次/u);
});

test('文件夹：只粘重名中的一行也能消歧；根目录、不带文件夹、唯一文件名照旧', () => {
  const single = folderPlan([folderNames[1]]);
  assert.equal(single.changes[0].row.id, 'folder-1');
  assert.equal((single.changes[0] as any).matchedByFolder, true);
  for (const rows of [[{...folderRows[0], folderName: '已剪'}], folderRows.map(({folderName, ...row}) => row) as any]) {
    assert.equal(folderPlan([folderNames[0]], rows).issues[0].kind, 'missing');
  }
  assert.equal(folderPlan([folderNames[1]], folderRows.map(({folderName, ...row}) => row) as any).issues[0].kind, 'ambiguous');
  const unique = folderPlan([folderNames[1]], [folderRows[1]]);
  assert.equal(Object.hasOwn(unique.changes[0], 'matchedByFolder'), false);
  assert.equal(folderPlan([folderNames[0]], [{...folderRows[0], folderName: ' １１．７药知堂枇杷秋梨膏 陆远舟１ '}]).changes.length, 1);
  assert.equal(folderPlan([folderNames[0]], [{...folderRows[0], folderName: folderNames[0].replace(' ', '  ')}]).changes.length, 1);
  assert.equal(folderPlan([folderNames[0]], [{...folderRows[0], publishLock: 'uncertain'}] as any).issues[0].kind, 'locked');
  assert.equal(folderPlan([folderNames[0], folderNames[0]]).changes.length,2);
  assert.equal(folderPlan([folderNames[0]], [{...folderRows[0]}, {...folderRows[0], id: 'also'}]).issues[0].kind, 'ambiguous');
});

test('林知夏11.12发布：15行全部认上，日期后空格忽略，去重混剪按子文件夹认', () => {
  const fixture = liuHongmeiPublishFixture();
  const result = planPublishSheetPaste(fixture.text, fixture.rows, fixture.accounts, '2026-11-12', 'self');
  assert.ok('changes' in result);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.changes.map(change => change.row.id), fixture.rows.map(row => row.id));
  assert.deepEqual(result.changes.filter(change => change.matchedByFolder).map(change => change.row.folderName),
    ['11.12牛肉丸去重', '11.12牛肉丸混剪']);
  assert.ok(result.changes.every(change => change.accountId === fixture.accounts[0].id && change.date === '2026-11-12'));
  assert.equal(publishPastePreview(fixture.text, result).lines.filter(line => line.status === '没对上').length, 0);
});

test('空白：半角空格、全角空格、制表符都忽略；同片同档只填一次，辨不清文件时跳过', () => {
  for (const space of [' ', '\u3000', '\t']) {
    const rows = [{...row, file: '11.12' + space + '诺特兰德益生菌.mp4'}];
    const text = grid(header, cells({7: '11.12诺特兰德益生菌'}));
    const result = plan(text, rows);
    assert.ok('changes' in result);
    assert.equal(result.changes.length, 1);
    const duplicate = plan(text, [...rows, {...row, id: 'two', file: '11.12诺特兰德益生菌.mp4'}]);
    assert.ok('changes' in duplicate);
    assert.deepEqual(duplicate.changes, []);
    assert.equal(duplicate.issues[0].kind, 'ambiguous');
    assert.equal(duplicate.issues[0].text, '发布单里有重名视频，这条没改');
  }
  const duplicate = plan(grid(header, cells({7: '11.12 诺特兰德益生菌'}), cells({7: '11.12诺特兰德益生菌'})),
    [{...row, file: '11.12诺特兰德益生菌.mp4'}]);
  assert.ok('changes' in duplicate);
  assert.equal(duplicate.changes.length, 1);
  assert.deepEqual(duplicate.issues.map(issue => issue.kind), ['repeatedTarget']);
  const folders = plan(grid(header, cells({7: '11.12牛肉丸去重'})),
    ['11.12 牛肉丸去重', '11.12牛肉丸去重'].map((folderName, index) => ({...row, id: 'folder-' + index, file: 'hash-' + index + '.mp4', folderName})));
  assert.ok('changes' in folders);
  assert.deepEqual(folders.changes, []);
  assert.equal(folders.issues[0].kind, 'ambiguous');
  assert.deepEqual(folders.issues[0].ids, ['folder-0', 'folder-1']);
});

test('对照只显示计划真正配上的行，不把带扩展名的缺失行借配到另一行', () => {
  const text = grid(header, cells({7: name}), cells({7: name + '.mp4'}));
  const result = plan(text);
  assert.ok('changes' in result);
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => [line.id, line.status]),
    [['one', ''], ['', '没对上']]);
});

test('有无表头都能读取，第二个日期是发布日期，识别同事的号与文件名宽度和大小写', () => {
  const data = cells({7: ' １１．４－仁和核桃油－青禾－１ａｉ '});
  for (const text of [grid(data), '\uFEFF' + grid(header, data)]) {
    const result = plan(text);
    assert.ok('changes' in result);
    assert.deepEqual({changes: result.changes, issues: result.issues}, {changes: [{
      row, description: '发布描述', accountId: 'peer', date: '2026-11-04',
      cart: {product: '仁和DHA核桃油', name: '仁和DHA核桃油', url: link, pasted: true},
    }], issues: []});
  }
});

test('按重排列的表头取值，还原描述里的换行、Tab 和双引号', () => {
  const order = [7, 4, 0, 3, 2, 6, 9, 10, 8, 11, 1, 5];
  const input = cells({8: '"  每天一勺\r\n搭配\tDHA ""黄金比例""  "'});
  const result = plan(grid(order.map(i => header[i]), order.map(i => input[i])));
  assert.ok('changes' in result);
  assert.equal(result.changes[0].description, '每天一勺\r\n搭配\tDHA "黄金比例"');
  assert.equal(result.changes[0].date, '2026-11-04');
  assert.equal(result.changes[0].accountId, 'peer');
});

test('无表头时单行链接、账号或列数不符只跳过该行，恰好一半也能填', () => {
  for (const bad of [cells({3: '挪错格'}), cells({9: '陌生号'}), cells().slice(0, 10)]) {
    const result = plan(grid(cells(), bad));
    assert.ok('changes' in result);
    assert.equal(result.changes.length, 1);
    assert.equal(result.issues.length, 1);
    assert.equal(result.issues[0].kind, 'layout');
    assert.equal(result.issues[0].line, 2);
    assert.match(result.issues[0].text!, /表里第 2 行的列对不上，没改（10.1 青禾 仁和DHA核桃油）/u);
    const preview = publishPastePreview(grid(cells(), bad), result);
    assert.equal(preview.matched, 1);
    assert.equal(preview.lines[1].id, '');
    assert.equal(preview.lines[1].status, '列对不上');
  }
});

test('全部不合格或超过一半不合格仍整批拦住，坏引号仍提示', () => {
  const error = {error: '表格的列和预想的不一样，请连表头一起复制再粘'};
  assert.deepEqual(plan(grid(cells().slice(0, 10))), error);
  assert.deepEqual(plan(grid(cells(), cells({3: '挪错格'}), cells({9: '陌生号'}))), error);
  assert.ok('error' in plan(grid(header, cells({8: '"没有结束'}))));
});

for (const columns of [12, 11] as const) test('同事形状41行：40行' + columns + '列都填，第23行多一个空格子只报错不改', () => {
  const fixture = publishColumnsFixture(accounts[1].name, columns);
  assert.ok(fixture.good.every(cells => cells.length === columns));
  assert.equal(fixture.bad.length, columns + 1);
  const rows = Array.from({length: 41}, (_, i) => ({...row, id: String(i + 1), file: '同事片' + String(i + 1).padStart(2, '0') + '.mp4'}));
  const result = plan(fixture.text, rows);
  assert.ok('changes' in result);
  assert.equal(result.changes.length, 40);
  for (const [index, change] of result.changes.entries()) {
    assert.equal(change.row.id, String(index + 1));
    assert.equal(change.accountId, 'peer');
    assert.equal(change.description, '同事描述第' + (index + 1) + '条');
    assert.equal(change.date, '2026-11-08');
    assert.equal(change.cart?.name, '诺特兰德叶黄素');
    assert.equal(change.cart?.url, link);
  }
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].kind, 'extraBlank');
  assert.equal(result.issues[0].line, 23);
  assert.equal(result.issues[0].text, '表里第 23 行多了一个空格子，没改（11.6 陆远舟 诺特兰德叶黄素）');
  assert.deepEqual(publishPasteMessages(result.issues), ['1 行多了一个空格子，没改：第 23 行（11.6 陆远舟 诺特兰德叶黄素）']);
  const preview = publishPastePreview(fixture.text, result);
  assert.equal(preview.matched, 40);
  assert.equal(preview.lines[22].status, '多一个空格子');
  assert.equal(preview.lines[22].name, '同事片41');
  assert.equal(preview.lines[22].id, '');
});

test('11列、12列及两种列数混合都照原位置读取', () => {
  const second = {...row, id: 'two', file: '第二条.mp4'};
  for (const data of [[cells().slice(0, 11)], [cells()], [cells().slice(0, 11), cells({7: '第二条'})]]) {
    const result = plan(grid(...data), [row, second]);
    assert.ok('changes' in result);
    assert.equal(result.changes.length, data.length);
    assert.deepEqual(result.issues, []);
    assert.ok(result.changes.every(change => change.accountId === 'peer' && change.date === '2026-11-04' && change.description === '发布描述' && change.cart?.url === link));
  }
});

test('有表头的超长行只跳过，表头算第1行，13列多一个空格子也能说清', () => {
  const bad = cells();
  bad.splice(3, 0, '');
  for (const [input, kind] of [[cells({11: '原备注'}).concat('多出来的字'), 'layout'], [bad, 'extraBlank']] as const) {
    const result = plan(grid(header, cells(), input));
    assert.ok('changes' in result);
    assert.equal(result.changes.length, 1);
    assert.equal(result.issues[0].kind, kind);
    assert.equal(result.issues[0].line, 3);
    const preview = publishPastePreview(grid(header, cells(), input), result);
    assert.equal(preview.lines[0].line, 2);
    assert.equal(preview.lines[1].line, 3);
    assert.equal(preview.lines[1].id, '');
    assert.equal(preview.lines[1].name, name);
  }
});

test('列错汇总按种类一句，最多显示5行并保留短原因', () => {
  const bad = cells({9: '陌生号'});
  const good = Array.from({length: 7}, (_, i) => cells({7: '合格' + i}));
  const result = plan(grid(...good, ...Array.from({length: 6}, () => bad)));
  assert.ok('changes' in result);
  const messages = publishPasteMessages(result.issues).filter(message => message.includes('列对不上'));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^6 行的列对不上，没改：第 8 行/u);
  assert.match(messages[0], /账号那格“陌生号”不是这里的号/u);
  assert.match(messages[0], /第 12 行.*等 6 行$/u);
  assert.doesNotMatch(messages[0], /第 13 行/u);
});

test('同片同档只填首行；辨不清文件、待审、找不到片子和锁定行都跳过', () => {
  const rows = [row,
    {...row, id: 'two', file: '重名.mp4'}, {...row, id: 'three', file: '重名.MOV'},
    {...row, id: 'locked', file: '发到一半.mp4', publishLock: 'uncertain'},
    {...row, id: 'pending', file: '在审.mp4'}];
  const result = plan(grid(header, cells(), cells({7: name.toUpperCase()}), cells({7: '重名'}),
    cells({7: '发到一半'}), cells({7: '在审', 6: ' 待审 '}), cells({7: '没加'})), rows);
  assert.ok('changes' in result);
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.issues.map(issue => issue.kind), ['repeatedTarget', 'ambiguous', 'locked', 'pending', 'missing']);
  assert.deepEqual(result.issues[1].ids, ['two', 'three']);
  assert.ok(publishPasteMessages(result.issues).includes('这 1 条发布单里没有：没加'));
});

test('待审行在对照里写“待审，跳过”，不写“没对上”（11-09 同事以为片子没认出来）', () => {
  const text = grid(header, cells({6: '待审'}), cells({7: '没加'}));
  const result = plan(text);
  assert.ok('changes' in result);
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => line.status), ['待审，跳过', '没对上']);
});

test('未知账号、日期过了、链接空只跳过各自的格，其他值仍可填', () => {
  const result = plan(grid(header, cells({3: '', 9: '青禾分享号', 10: '10.29'})));
  assert.ok('changes' in result);
  assert.deepEqual(result.changes, [{row, description: '发布描述'}]);
  assert.deepEqual(result.issues.map(issue => [issue.field, issue.ids]), [['account', ['one']], ['date', ['one']]]);
  assert.ok(publishPasteMessages(result.issues).includes('1 条表里的号“青禾分享号”这里没有'));
});

test('带表头时未知账号和不完整链接只记 account、link，其他格与正常行照填', () => {
  const rows = [row, {...row, id: 'two', file: '链接坏的片.mp4'}, {...row, id: 'three', file: '正常片.mp4'}];
  const data = [cells({9: '青禾分享号'}), cells({7: '链接坏的片', 3: '不完整链接'}), cells({7: '正常片'})];
  for (const order of [header.map((_, i) => i), [7, 4, 0, 3, 2, 6, 9, 10, 8, 11, 1, 5]]) {
    const text = grid(order.map(i => header[i]), ...data.map(line => order.map(i => line[i])));
    const result = plan(text, rows);
    assert.ok('changes' in result);
    const cart = {product: '仁和DHA核桃油', name: '仁和DHA核桃油', url: link, pasted: true};
    assert.deepEqual(result.changes, [
      {row: rows[0], description: '发布描述', cart, date: '2026-11-04'},
      {row: rows[1], description: '发布描述', accountId: 'peer', date: '2026-11-04'},
      {row: rows[2], description: '发布描述', accountId: 'peer', cart, date: '2026-11-04'},
    ]);
    assert.deepEqual(result.issues.map(issue => [issue.kind, issue.field, issue.ids, issue.text]), [
      ['account', 'account', ['one'], '表里的号“青禾分享号”这里没有'],
      ['link', 'cart', ['two'], '表里的挂车链接不完整，挂车没改'],
    ]);
    const preview = publishPastePreview(text, result);
    assert.equal(preview.matched, 3);
    assert.deepEqual(preview.lines.map(line => line.status), ['', '', '']);
  }
});

test('流量条只填号、描述和日期，现有产品或挂车均不参加匹配', () => {
  const traffic = {...row, traffic: true, product: '现有产品'};
  const result = plan(grid(header, cells({10: '11月5日'})), [traffic]);
  assert.ok('changes' in result);
  assert.deepEqual({changes: result.changes, issues: result.issues}, {changes: [{row: traffic, description: '发布描述', accountId: 'peer', date: '2026-11-05'}], issues: []});
});

test('不会把不合法日期滚到下个月，也不会猜单个日期列', () => {
  const result = plan(grid(header, cells({10: '11.31'})));
  assert.ok('changes' in result);
  assert.equal(result.changes[0].date, undefined);
  assert.equal(result.changes[0].accountId, 'peer');
  assert.deepEqual(result.issues.map(issue => issue.kind), ['date']);
  const partial = plan(grid(['日期', '视频名称', '发布标题', '账号'], ['11.5', name, '', '']));
  assert.ok('changes' in partial);
  assert.deepEqual({changes: partial.changes, issues: partial.issues}, {changes: [{row}], issues: []});
});

const namedAccount = (id: string, ownerId: string, ranking: Partial<PasteAccount> = {}): PasteAccount =>
  ({id, name: '青禾解读', ownerId, ...ranking});

function expectPastedAccount(channelList: PasteAccount[], expected: string) {
  const result = plan(grid(header, cells()), [row], channelList);
  assert.ok('changes' in result);
  assert.equal(result.changes[0].accountId, expected);
  assert.deepEqual(result.issues, []);
}

test('三个同名号中只有一个自己的，优先选择自己的号', () => {
  expectPastedAccount([
    namedAccount('peer-one', 'coworker-1', {lastPublishedAt: 900, workCount: 20, registrationOrder: 1}),
    namedAccount('peer-two', 'coworker-2', {lastPublishedAt: 800, workCount: 18, registrationOrder: 2}),
    namedAccount('mine', 'self', {lastPublishedAt: null, workCount: 0, registrationOrder: 3}),
  ], 'mine');
});

test('没有自己的同名号，只有一个同事名下的匹配时直接填', () => {
  expectPastedAccount([accounts[0], namedAccount('peer', 'coworker')], 'peer');
});

test('自己有两个同名号，按最近发过、作品数、登记顺序依次比较', () => {
  const first = namedAccount('mine-a', 'self', {lastPublishedAt: 30, workCount: 9, registrationOrder: 1});
  const second = namedAccount('mine-b', 'self', {lastPublishedAt: 40, workCount: 7, registrationOrder: 2});
  expectPastedAccount([first, second], 'mine-b');
  expectPastedAccount([{...second, lastPublishedAt: 30}, first], 'mine-a');
  expectPastedAccount([{...second, lastPublishedAt: 30, workCount: 9}, first], 'mine-a');
});

test('没有自己的同名号，两个同事的号用同一排序且不受输入顺序影响', () => {
  const first = namedAccount('peer-a', 'coworker-a', {lastPublishedAt: null, workCount: 3, registrationOrder: 1});
  const second = namedAccount('peer-b', 'coworker-b', {lastPublishedAt: null, workCount: 4, registrationOrder: 2});
  expectPastedAccount([first, second], 'peer-b');
  expectPastedAccount([second, first], 'peer-b');
});

test('发布标题为空或只有空白时，不写描述字段，其他值照填', () => {
  const result = plan(grid(header, cells({8: '   ', 3: ''})));
  assert.ok('changes' in result);
  assert.deepEqual({changes: result.changes, issues: result.issues}, {changes: [{row, accountId: 'peer', date: '2026-11-04'}], issues: []});
});

test('文件名只按原始文件匹配，非宽度的字符差异保留', () => {
  const result = plan(grid(header, cells({7: '第1条'})), [{...row, file: '第①条.mp4'}]);
  assert.ok('changes' in result);
  assert.equal(result.issues[0].kind, 'missing');
  const slash = {...row, file: 'C:\\成片\\片／段.mp4'};
  const width = plan(grid(cells({7: '片/段', 8: '发布标题'})), [slash]);
  assert.ok('changes' in width);
  assert.equal(width.changes[0].row, slash);
});

test('11-13 方舟：今天已发或已定时的片子没进发布单，粘表时说“已经发过”，不说“发布单里没有”', () => {
  const sent = {id: 'sent', file: '11.13小禾诺特益生菌2.mp4', product: ''};
  const fresh = {id: 'fresh', file: '11.13小禾诺特益生菌3.mp4', product: ''};
  const text = grid(header, cells({7: '11.13小禾诺特益生菌2', 10: ''}), cells({7: '11.13小禾诺特益生菌3', 10: ''}), cells({7: '11.13小禾没有这条', 10: ''}));
  const result = planPublishSheetPaste(text, [fresh], accounts, '2026-11-13', 'self', [sent]);
  assert.ok('changes' in result);
  assert.deepEqual(result.changes.map(change => change.row.id), ['fresh']);
  const messages = publishPasteMessages(result.issues);
  assert.ok(messages.includes('这 1 条已经发过或定好时间了，没放进发布单：11.13小禾诺特益生菌2'), messages.join('|'));
  assert.ok(messages.includes('这 1 条发布单里没有：11.13小禾没有这条'), messages.join('|'));
  const preview = publishPastePreview(text, result);
  assert.deepEqual(preview.lines.map(line => line.status), ['已经发过', '', '没对上']);
  // 不传已发列表时照旧。
  const old = planPublishSheetPaste(text, [fresh], accounts, '2026-11-13', 'self');
  assert.ok('changes' in old && publishPasteMessages(old.issues).some(message => message.startsWith('这 2 条发布单里没有')));
});

test('11-13 方舟：对照框里锁着的行说清是正在发、发到一半停了还是待核对', () => {
  const names = ['11.13小禾诺特益生菌2', '11.13小禾诺特益生菌3', '11.13小禾诺特益生菌4', '11.13小禾诺特益生菌5'];
  const rows = [
    {id: 'a', file: names[0] + '.mp4', product: '', publishLock: 'pending', publishLockReason: '好麦正在发这条'},
    {id: 'b', file: names[1] + '.mp4', product: '', publishLock: 'pending', publishLockReason: '上次发到一半停了，先去视频号看看；手动发了或不要了，可以收掉'},
    {id: 'c', file: names[2] + '.mp4', product: '', publishLock: 'uncertain', publishLockReason: '上次发到一半，先去视频号核对'},
    {id: 'd', file: 'AI小禾-系统原名.mp4', folderName: names[3], product: '', publishLock: 'pending', publishLockReason: ''},
  ];
  const text = grid(header, ...names.map(name => cells({7: name, 10: ''})));
  const result = planPublishSheetPaste(text, rows, accounts, '2026-11-13', 'self');
  assert.ok('changes' in result);
  assert.equal(result.changes.length, 0);
  assert.deepEqual(publishPastePreview(text, result).lines.map(line => line.status), ['正在发', '发到一半停了', '发到一半，待核对', '锁着']);
});

test('11-18 成片直接交 MP4：文件名跟显示名不一样，粘表按显示名也能对上；只写日期的分隔行不算没对上', () => {
  const header1118 = ['日期', '达人', '', '链接', 'ai名', '名字', '状态', '视频名称', '发布标题', '账号', '日期'];
  const shown = '林小满-药知堂五黑膏-一到冬天手';
  const delivered = {id: 'mp4', file: 'D:/成片交件/a1b2c3d4-chengpian.mp4', displayName: shown, product: '药知堂黄精五黑膏'};
  const other = {id: 'other', file: 'E:/x/别的片子.mp4', displayName: '周周见-某产品-别的开头', product: ''};
  const text = grid(header1118,
    ['11.18', '', '', '', '', '', '', '', '', '', ''],
    ['11.18', '林小满', '药知堂黄精五黑膏', link, shown, '程野', '已审', shown, '早上梳头掉一把的，别不当回事', '青禾日常号', '11.18']);
  const result = plan(text, [delivered, other]);
  assert.ok('changes' in result);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].row.id, 'mp4');
  assert.equal(result.changes[0].accountId, 'mine');
  assert.ok(!result.issues.some(issue => issue.kind === 'missingName' || issue.kind === 'missing'), JSON.stringify(result.issues));
  const preview = publishPastePreview(text, result);
  assert.equal(preview.count, 2);
  assert.equal(preview.matched, result.changes.length);
  assert.deepEqual(preview.lines.map(line => [line.line, line.id, line.name, line.status]),
    [[2, '', '日期分隔行', ''], [3, 'mp4', shown, '']]);
  // 原来按文件名对的照旧能对上
  const byFile = plan(grid(header, cells()), [row]);
  assert.ok('changes' in byFile && byFile.changes.length === 1);
  // 两条片子显示名一样时不乱填，报重名
  const twin = {...other, id: 'twin', displayName: shown};
  const ambiguous = plan(text, [delivered, twin]);
  assert.ok('changes' in ambiguous && ambiguous.changes.length === 0 && ambiguous.issues.some(issue => issue.kind === 'ambiguous'));
});

test('11-27 同事表文案那列表头空着：视频名称和账号中间那一格当发布标题，照常填；缺列时说清缺哪列', () => {
  const header1127 = ['日期', '达人', '产品', '链接', 'ai名', '名字', '状态', '视频名称', '', '账号', '日期'];
  const shown = '青禾-药知堂叶黄素软糖-价格便宜又-699c8869.1';
  const film = {id: 'film', file: 'Z:/发布/' + shown + '.mp4', product: ''};
  const text = grid(header1127,
    ['11.27', '青禾', '药知堂叶黄素蓝莓软糖', link, shown, '许诺', '已审', shown, '叶黄素软糖，蓝莓味酸甜不齁。 #好物推荐', '青禾日常号', '11.27']);
  const result = planPublishSheetPaste(text, [film], accounts, '2026-11-27', 'self');
  assert.ok('changes' in result, JSON.stringify(result));
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].row.id, 'film');
  assert.equal(result.changes[0].description, '叶黄素软糖，蓝莓味酸甜不齁。 #好物推荐');
  assert.equal(result.changes[0].accountId, 'mine');
  assert.equal(result.changes[0].date, '2026-11-27');
  // 表头写成"文案"也认
  const alias = planPublishSheetPaste(text.replace('视频名称\t\t账号', '视频名称\t文案\t账号'), [film], accounts, '2026-11-27', 'self');
  assert.ok('changes' in alias && alias.changes[0].description === '叶黄素软糖，蓝莓味酸甜不齁。 #好物推荐');
  // 中间空着两格，猜不准就不猜，直接说缺哪一列
  const two = grid(['日期', '视频名称', '', '', '账号'], ['11.27', shown, '描述', '', '青禾日常号']);
  assert.deepEqual(planPublishSheetPaste(two, [film], accounts, '2026-11-27', 'self'),
    {error: '表头里没找到“发布标题”这一列，请在表头那格写上，再连表头一起复制粘贴'});
  // 缺账号列也说清楚
  const noAccount = grid(['日期', '视频名称', '发布标题', '号'], ['11.27', shown, '描述', '青禾日常号']);
  assert.deepEqual(planPublishSheetPaste(noAccount, [film], accounts, '2026-11-27', 'self'),
    {error: '表头里没找到“账号”这一列，请在表头那格写上，再连表头一起复制粘贴'});
});
