import {test} from 'node:test';
import assert from 'node:assert/strict';
import {productWordFrom, aliasLooksWrong} from '../src/shared/workspace/product-word.js';

const accounts = ['安然生活号', '周周见日常', '青禾生活号', '小山雀好物'];

test('11-03 叫法不取达人名和日期，取第一段像产品的', () => {
  assert.equal(productWordFrom('11.3-周周见-益生菌(AI)1.mp4', accounts), '益生菌');
  assert.equal(productWordFrom('11.3-周周见-活力28(AI)4.mp4', accounts), '活力28');
  assert.equal(productWordFrom('11.3-诺特叶黄素-青禾-2ai.mp4', accounts), '诺特叶黄素');
  assert.equal(productWordFrom('11.3-诺特兰德血橙-小山雀-1ai.mp4', accounts), '诺特兰德血橙');
  assert.equal(productWordFrom('10.18-安然-修正葛根片-.mp4', accounts), '修正葛根片');
  assert.equal(productWordFrom('安然-诺特兰德益生菌-不管你晚饭.mp4', accounts), '诺特兰德益生菌');
  assert.equal(productWordFrom('10月24日泡脚液 生活号', accounts), '泡脚液');
  assert.equal(productWordFrom('D:\\片子\\安然\\11.3-牛肉丸-小山雀-1ai.mp4', accounts), '牛肉丸');
});

test('11-03 整段文件名、只有达人和日期的名字不记叫法', () => {
  assert.equal(productWordFrom('汽车除味剂1.mp4', accounts), '');
  assert.equal(productWordFrom('11.3米老诺特骨胶原1.mp4', accounts), '');
  assert.equal(productWordFrom('11.3-周周见-2ai.mp4', accounts), '');
  assert.equal(productWordFrom('10月22日-安然.mp4', accounts), '');
});

test('11-03 服务器挡日期叫法和日期、待选产品', () => {
  assert.equal(aliasLooksWrong('10月22日', '诺特兰德益生菌'), true);
  assert.equal(aliasLooksWrong('11.3', '诺特兰德益生菌'), true);
  assert.equal(aliasLooksWrong('益生菌', '10月22日'), true);
  assert.equal(aliasLooksWrong('益生菌', '待选产品'), true);
  assert.equal(aliasLooksWrong('益生菌', '诺特兰德益生菌'), false);
});
