import test from 'node:test';
import assert from 'node:assert/strict';
import {folderFileStem, workspaceVideoLabels} from '../../src/shared/workspace/folder-label';
import {publishAccountAssignments, publishTalent} from '../../src/shared/publish/publish-sheet-choices';
import {videoListNames} from '../../src/shared/video-name';

test('达人识别跳过日期和没有对应号的产品段', () => {
  const accounts = ['安然生活号', '周周见Zhou号', '小山雀日常号'];
  const cases = [
    ['11.3-周周见-益生菌(AI)4.mp4', '周周见'],
    ['安然-诺特兰德益生菌1-不管你晚饭.mp4', '安然'],
    ['11.3-牛肉丸-小山雀-1ai.mov', '小山雀'],
    ['11.3米老诺特骨胶原1.mp4', ''],
    ['11月3日-安然-牛肉丸.mp4', '安然'],
    ['2026-11-03 安然-牛肉丸.mp4', '安然'],
    ['11.03.安然-牛肉丸.mp4', '安然'],
    ['1103 安然-牛肉丸.mp4', '安然'],
    ['牛肉丸-益生菌-1.mp4', ''],
  ];
  for (const [filename, talent] of cases) assert.equal(publishTalent(undefined, filename, accounts), talent, filename);
  assert.equal(publishTalent(' 青禾 ', cases[0][0], accounts), '青禾');
  assert.equal(publishTalent(undefined, 'IMG安然-VID周周见-1.mp4', ['IMG安然号', 'VID周周见号']), '');
});

test('分号优先使用已有达人，再试文件夹名，最后试文件名', () => {
  const accounts = ['安然生活号', '周周见Zhou号'];
  const unnamedFile = '11.3米老诺特骨胶原1.mp4';
  const namedFile = '11.3-周周见-益生菌.mp4';
  assert.equal(publishTalent(undefined, unnamedFile, accounts, '安然'), '安然');
  assert.equal(publishTalent(undefined, namedFile, accounts, '11.03-选片—安然'), '安然');
  assert.equal(publishTalent(' 青禾 ', namedFile, accounts, '安然'), '青禾');
  assert.equal(publishTalent(undefined, namedFile, accounts, '11.03-待分组'), '周周见');
  assert.equal(publishTalent(undefined, namedFile, accounts), '周周见');
});

test('文件夹标签原样去路径和后缀，重名加视频短号，混剪和去重保留命名', () => {
  const file = 'C:\\素材\\11.3米老诺特骨胶原1.MP4';
  const product = '诺特兰德骨胶原';
  const rows = [
    {id: 'abcdef01-1', file, product, fromFolder: true},
    {id: 'abcdef02-2', file, product, fromFolder: true},
    {id: 'abcdef03-3', file: '安然-胶原.mp4', product, script: '今天跟你聊胶原。', fromFolder: true, line: 'remix'},
    {id: 'abcdef04-4', file: '青禾-胶原.mp4', product, script: '喜欢分享生活。', fromFolder: true, line: 'dedup'},
  ];
  const standard = videoListNames(rows.map(row => ({id: row.id, filename: row.file, product, copy: row.script})));
  assert.equal(folderFileStem(file), '11.3米老诺特骨胶原1');
  assert.equal(folderFileStem('A/ 11.3 安然 — 产品 .mov'), ' 11.3 安然 — 产品 ');
  assert.deepEqual(workspaceVideoLabels(rows), [
    '11.3米老诺特骨胶原1-abcdef01', '11.3米老诺特骨胶原1-abcdef02', ...standard.slice(2),
  ]);
});

test('按传入的屏幕顺序轮流，20条4号各5条，可保留已选的号', () => {
  const rows = Array.from({length: 20}, (_, index) => ({id: 'row-' + (20-index), accountId: null as string | null}));
  const accounts = ['A','B','C','D'];
  const planned = publishAccountAssignments(rows, accounts, true);
  assert.deepEqual(planned.map(row => row.videoId), rows.map(row => row.id));
  assert.deepEqual(planned.map(row => row.after), Array.from({length: 20}, (_, index) => accounts[index % 4]));
  for (const id of accounts) assert.equal(planned.filter(row => row.after === id).length, 5);
  rows[0].accountId = '原来的号';
  assert.equal(publishAccountAssignments(rows, accounts, true)[0].videoId, rows[1].id);
  assert.equal(publishAccountAssignments(rows, accounts, false)[0].before, '原来的号');
  assert.deepEqual(publishAccountAssignments(rows, [], false), []);
});
