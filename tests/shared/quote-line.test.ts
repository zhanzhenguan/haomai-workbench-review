import {test} from 'node:test';
import assert from 'node:assert/strict';
import {firstQuoteLine} from '../../src/shared/publish/quote-line';

test('认报价句：真台词、关键词、首句和选段原句号',()=>{
 const neutral='咱们选维生素，尽量选这种复合型的维生素B，种类更多，营养更好';
 assert.equal(firstQuoteLine([{sourceLine:1,text:neutral}]),undefined);
 for(const text of ['从源头工厂直接买，之前一瓶的价格，现在能……','现在两位数直接到手五瓶','9元','十块','¥59','￥59','到手','价格','原价','现价','几位数','五折','优惠','活动价','一瓶的价']){
  const quote={sourceLine:20,text};assert.deepEqual(firstQuoteLine([{sourceLine:19,text:neutral},quote,{sourceLine:21,text:'只要99元'}]),quote);
 }
 const plain={sourceLine:18,text:'这块面料折起来很小，图案的设计元素很有意思'};
 const quote={sourceLine:20,text:'现在只要29.90元'};
 assert.deepEqual(firstQuoteLine([plain,quote]),quote);
 assert.equal(firstQuoteLine([plain]),undefined);
 assert.equal(firstQuoteLine([]),undefined);
});
