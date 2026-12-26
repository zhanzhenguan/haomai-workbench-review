import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rewriteCloneLines,sourceLines} from '../../src/server/modules/clone/clone-lines';
import {applyClonePrice,noPriceCallToAction,unpricedCloneQuoteWarning,validateCloneFacts,validateClonePrice} from '../../src/server/modules/clone/clone-facts';

// Adapted from ui-rewrite-repro.mts: AI acceptance and source ordering.
const source=[{sourceLine:1,text:'这款很好。',start:0,end:2}];
const draft=(text:string)=>({chat:async(_u:any,_a:any,_m:any,validate:any)=>validate({lines:[{sourceLine:1,original:source[0].text,text}],changed:[1]})});
test('quote amounts use the frozen price and ordinary quantities still need evidence',async()=>{
 for(const text of ['只要9元。','只要九元。','只要９元。','只要十二元。','净含量两斤。','半斤装。','净含量九 克。','净含量三两。','净含量两斤半。'])await assert.rejects(rewriteCloneLines(draft(text) as any,'test',{sourceLines:source,price:59,facts:[]}));
 for(const text of ['只要九元。','只要９元。'])assert.equal((await rewriteCloneLines(draft(text) as any,'test',{sourceLines:source,price:9})).lines[0].text,text);
 await assert.rejects(rewriteCloneLines(draft('只要九元。') as any,'test',{sourceLines:source,price:59,facts:['净含量9克','旧售价9元']}));
 assert.equal((await rewriteCloneLines(draft('只要九元。') as any,'test',{sourceLines:source,price:null})).lines[0].text,noPriceCallToAction);
 assert.equal((await rewriteCloneLines(draft('一起来尝尝。') as any,'test',{sourceLines:source,facts:[]})).lines[0].text,'一起来尝尝。');
 assert.equal((await rewriteCloneLines(draft('净含量三两。') as any,'test',{sourceLines:source,facts:['净含量150克']})).lines[0].text,'净含量三两。');
 await assert.rejects(rewriteCloneLines(draft('净含量两斤半。') as any,'test',{sourceLines:source,facts:['净含量1000克']}));
});
test('source line identifiers strictly increase and time never runs backwards',()=>{
 assert.equal(sourceLines.safeParse([{sourceLine:2,text:'后句',start:2,end:4},{sourceLine:1,text:'前句',start:0,end:2}]).success,false);
 assert.equal(sourceLines.safeParse([{sourceLine:1,text:'前句',start:2,end:4},{sourceLine:2,text:'后句',start:1,end:3}]).success,false);
 assert.equal(sourceLines.safeParse([{sourceLine:1,text:'前句',start:0,end:2},{sourceLine:2,text:'后句',start:2,end:4}]).success,true);
});

// Rules v3 section 2: what the source video already said may be said again (rc.5 real test, 11-09).
test('numbers already in the source lines are allowed; only numbers added in the rewrite need product facts',async()=>{
 const lines=[
  {original:'今天用一条视频讲清楚b族到底怎么吃更合理。',text:'今天咱们聊聊B族到底怎么吃更合理。'},
  {original:'从源头工厂直接买之前一瓶的价格，现在。',text:'从源头工厂直接买之前一瓶的价格，现在。'},
 ];
 assert.doesNotThrow(()=>validateCloneFacts(lines,[]),'the untouched source line keeps 一瓶 and the edited one drops 一条');
 assert.throws(()=>validateCloneFacts([{original:'之前一瓶的价格。',text:'现在买三瓶只要19.9元。'}],[]),{code:'MAKE_FACTS'});
 assert.throws(()=>validateCloneFacts([{original:'这个药很好。',text:'这个药很好。'}],[]),{code:'MAKE_FACTS'},'药 and 治 are still never allowed');
 assert.throws(()=>validateCloneFacts([{original:'原价89元。',text:'有89颗。'}],[]),{code:'MAKE_FACTS'},'旧报价不能给普通数字背书');
});

test('旧报价、折扣、模糊金额与口语小数均按冻结价处理',()=>{
 for(const text of ['原来89元现在59元','59元到89元','59元到89','到手59-89','今天就一瓶的价格','到手八十九','原价五十九','省59元','五折','到手几十块','两位数','不到59元','只要59块九','到手价59.001元']){
  assert.throws(()=>validateClonePrice([{text}],59),{code:'MAKE_QUOTE_PRICE'},text);
  assert.equal(applyClonePrice([{text}],null)[0].text,noPriceCallToAction,text);
 }
 for(const text of ['到手五十九元','59元，有89粒','券后价59','５９块钱','只要59分钟'])assert.doesNotThrow(()=>validateClonePrice([{text}],59),text);
 assert.doesNotThrow(()=>validateClonePrice([{text:'到手五十九块九'}],59.9));
 assert.doesNotThrow(()=>validateClonePrice([{text:'到手¥1,059'}],1059));
 assert.deepEqual(applyClonePrice([{text:'只要59分钟，买两盒'}],null),[{text:'只要59分钟，买两盒'}]);
});

test('普通的“块”在有价和无价时均保留，明确金额继续核价',()=>{
 for(const text of ['每盒装有三块饼干。','我们一块儿去试试。','一块香皂能用一个月。','这块面料很软。',
  '一块儿','三块饼干','一块香皂','这块面料','我们一块去。','那块蛋糕','只要三块蛋糕','一共39块肉',
  '到手有三块披萨','到手三到五块饼干','到手几十块饼干','只要不到三块饼干','只要三块毛巾','只要三块多层板']){
  const lines=[{text}];
  for(const price of [59,null]){
   assert.doesNotThrow(()=>validateClonePrice(lines,price),text);
   assert.deepEqual(applyClonePrice(lines,price),lines,text);
  }
  assert.equal(unpricedCloneQuoteWarning(lines),undefined,text);
 }
 for(const [text,price] of [['到手只要59块钱。',59],['59 块钱',59],['五十九块钱',59],['到手只要五十九块',59],
  ['券后 39 块',39],['合计59块就能买',59],['一共59块',59],['才59块',59],['到手59块9毛',59.9],
  ['到手59元',59],['到手¥59',59],['到手￥59',59]] as const){
  const lines=[{text}];
  assert.deepEqual(applyClonePrice(lines,price),lines,text);
  assert.throws(()=>validateClonePrice(lines,price+1),{code:'MAKE_QUOTE_PRICE'},text);
  assert.throws(()=>validateClonePrice(lines,null),{code:'MAKE_QUOTE_PRICE'},text);
  assert.equal(applyClonePrice(lines,null)[0].text,noPriceCallToAction,text);
 }
});

test('按盒、袋或瓶报的块价按冻结价校验，饼干块数仍是商品数量',()=>{
 for(const text of ['到手只要三十九块一盒。','原价三十九块每盒。','券后三十九块一袋。','只需 39 块每袋。','到手39块一瓶。','券后39块每瓶。']){
  const lines=[{original:text,text}];
  assert.throws(()=>validateClonePrice(lines,99),{code:'MAKE_QUOTE_PRICE'},text);
  assert.throws(()=>validateClonePrice(lines,null),{code:'MAKE_QUOTE_PRICE'},text);
  assert.equal(applyClonePrice(lines,null)[0].text,noPriceCallToAction,text);
 }
 for(const text of ['到手只要三十九块一盒。','只需 39 块每袋。','券后39块每瓶。']){
  const lines=[{original:'现在有活动。',text}];
  assert.doesNotThrow(()=>validateClonePrice(lines,39),text);
  assert.doesNotThrow(()=>validateCloneFacts(lines,[]),text);
 }
 for(const text of ['三块饼干','到手三块饼干','只要三块一口脆饼干']){
  const lines=[{original:text,text}];
  assert.doesNotThrow(()=>validateClonePrice(lines,99),text);
  assert.deepEqual(applyClonePrice(lines,null),lines,text);
  assert.equal(unpricedCloneQuoteWarning(lines),undefined,text);
 }
});

test('无价时保留疑似报价并在逐句仿写提示组长，原片数量仍可以复述',async()=>{
 for(const text of ['59块。','几十块']){
  const lines=[{sourceLine:2,text}];
  assert.deepEqual(applyClonePrice(lines,null),lines,text);
  assert.doesNotThrow(()=>validateClonePrice(lines,null),text);
  assert.match(unpricedCloneQuoteWarning(lines)!,/第 2 句.*请组长核对/);
  const rewrite=await rewriteCloneLines(draft(text) as any,'test',{sourceLines:source,price:null});
  assert.equal(rewrite.lines[0].text,text);
  assert.match(rewrite.note,/第 1 句里的“块”可能是报价.*请组长核对/);
 }
 const originals=['每盒装有三块饼干。','我们一块儿去试试。','一块香皂能用一个月。','这块面料很软。'];
 for(const text of originals){
  const sourceLines=[{...source[0],text}];
  for(const price of [59,null]){
   const rewrite=await rewriteCloneLines(draft(text) as any,'test',{sourceLines,price});
   assert.deepEqual(rewrite.lines,[{sourceLine:1,original:text,text}]);
   assert.deepEqual(rewrite.changed,[]);
  }
 }
 assert.doesNotThrow(()=>validateCloneFacts([{original:'每盒装有三块饼干。',text:'每盒有3块饼干。'}],[]));
 assert.throws(()=>validateCloneFacts([{original:'每盒装有三块饼干。',text:'每盒有4块饼干。'}],[]),{code:'MAKE_FACTS'});
 await assert.rejects(rewriteCloneLines(draft('到手只要39块钱。') as any,'test',{
  sourceLines:[{...source[0],text:'到手只要39块钱。'}],price:59
 }));
});

// 11-10 live: a good 逐句仿写 draft was turned down twice for 「1个」 (这一个视频) and 「4瓶」 (the source said 四大瓶).
test('a plain 一个 is no claim, 四大瓶 in the source covers 4瓶, and doses, durations and new counts still need evidence',async()=>{
 const {validateCloneFacts,unsupportedClaims}=await import('../../src/server/modules/clone/clone-facts');
 assert.doesNotThrow(()=>validateCloneFacts([{original:'今天讲清楚怎么吃。',text:'今天这一个视频把吃法讲明白。'},{original:'选一条好的。',text:'挑一件顺手的。'}],[]));
 assert.doesNotThrow(()=>validateCloneFacts([{original:'之前一瓶的价格，现在能买四大瓶，',text:'现在能直接带走4瓶，'}],[]));
 assert.doesNotThrow(()=>validateCloneFacts([{original:'现在能买4大瓶，',text:'现在能买四瓶，'}],[]));
 assert.deepEqual(unsupportedClaims([{original:'现在能买四大瓶，',text:'现在能买五大瓶，'}],[]).map(l=>l.claims),[['5瓶']]);
 assert.deepEqual(unsupportedClaims([{original:'每瓶七十二粒的大容量，',text:'每瓶七十二片的大容量，'}],[]).map(l=>l.claims),[['72片']],'a changed unit is a new claim');
 assert.deepEqual(unsupportedClaims([{original:'放包里不占地方。',text:'一瓶能吃一个月。'}],[]).map(l=>l.claims),[['1瓶','1个月']],'a duration is still a claim');
 assert.doesNotThrow(()=>validateCloneFacts([{original:'放包里不占地方。',text:'一瓶能吃一个月。'}],['每瓶60粒，每天2粒，可吃1个月','1瓶']));
 assert.deepEqual(unsupportedClaims([{original:'一小时就到。',text:'一小时就送到。'}],[]),[],'小时 is still read as hours');
 assert.throws(()=>validateCloneFacts([{original:'拍一件。',text:'拍一件发两件。'}],[]),{code:'MAKE_FACTS'},'two of a counter is still a claim');
});
