import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dedupFileProduct, guessProduct, nameSegments} from '../src/shared/workspace/product-guess.js';

// 11-04 用户定的认产品规则；例子和宿主那边一样。
const catalog = ['诺特兰德益生菌', '诺特益生菌', '诺特兰德骨胶原', '诺特骨胶原', '牛友约牛肉丸', '活力28洗衣液',
  '诺特兰德叶黄素', '诺特兰德血橙', '诺特兰德烟酰胺硒片', '修正水飞蓟籽油葛根片', '药知堂白芸豆'];
const accounts = ['周周见Zhou生活号', '青禾生活号', '小山雀好物', '安然生活号'];

test('11-04 短名对上好几个产品不填，给候选让同事点', () => {
  const guess = guessProduct('11.3-周周见-益生菌(AI)1.mp4', catalog, accounts);
  assert.equal(guess.product, '');
  assert.equal(guess.how, 'none');
  assert.deepEqual(guess.candidates, ['诺特兰德益生菌', '诺特益生菌']);
});

test('11-04 短名只对上一个产品就填', () => {
  assert.equal(guessProduct('11.3-周周见-活力28(AI)4.mp4', catalog, accounts).product, '活力28洗衣液');
  assert.equal(guessProduct('11.3-诺特叶黄素-青禾-2ai.mp4', catalog, accounts).product, '诺特兰德叶黄素');
  assert.equal(guessProduct('10.18-安然-修正葛根片-.mp4', catalog, accounts).product, '修正水飞蓟籽油葛根片');
});

test('11-04 产品表里没有的不填、也没有候选', () => {
  const guess = guessProduct('11.3-周周见-艾脐贴(AI)2.mp4', catalog, accounts);
  assert.equal(guess.product, '');
  assert.deepEqual(guess.candidates, []);
});

test('11-04 好几个对得上时按这个达人最近一次定的', () => {
  const history = [
    {talent: '周周见', product: '诺特兰德骨胶原', at: 2},
    {talent: '青禾', product: '诺特骨胶原', at: 3},
  ];
  const name = '11.3-周周见-骨胶原(AI)1.mp4';
  assert.equal(guessProduct(name, catalog, accounts).product, '');
  const guess = guessProduct(name, catalog, accounts, history, '周周见');
  assert.equal(guess.product, '诺特兰德骨胶原');
  assert.equal(guess.how, 'history');
  assert.equal(guessProduct(name, catalog, accounts, history, '小山雀').product, '');
});

test('11-04 文件名里有全名就用最长的全名；达人和日期不当短名', () => {
  assert.equal(guessProduct('安然-诺特兰德益生菌-不管你晚饭.mp4', catalog, accounts).product, '诺特兰德益生菌');
  assert.deepEqual(nameSegments('11.3-周周见-益生菌(AI)1.mp4', accounts), ['益生菌']);
  assert.deepEqual(nameSegments('11.3-诺特叶黄素-青禾-2ai.mp4', accounts), ['诺特叶黄素']);
});
test('去重片碰到同名不同品牌，目录可缩小范围，只有短名时不沿用无关产品',()=>{
  const cream='贵州百灵VC黄芪霜',lutein='修正叶黄素咀嚼片';
  const catalog={names:['九芝堂黄芪霜','百灵鸟黄芪霜','甲牌黄芪霜',cream,lutein],aliases:[]};
  const name='11月28日 黄芪霜-去重C.mp4';
  assert.equal(dedupFileProduct(name,'达人',lutein,catalog,[]),'');
  assert.equal(dedupFileProduct(name,'贵州百灵vc黄芪霜',lutein,catalog,[]),cream);
  assert.equal(dedupFileProduct(name,'达人',lutein,catalog,[],cream+' 介绍'),cream);
  assert.equal(dedupFileProduct(name,lutein,lutein,catalog,[]),'');
  assert.equal(dedupFileProduct(name,lutein,cream,catalog,[],'',true),cream);
  assert.equal(dedupFileProduct('001.mp4','素材',lutein,catalog,[]),undefined);
  assert.equal(dedupFileProduct(name,'贵州百灵黄芪霜',lutein,{names:[],aliases:[]},[]),'');
});
