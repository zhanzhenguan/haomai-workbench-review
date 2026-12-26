import test from 'node:test';
import assert from 'node:assert/strict';
import {unreadVideoAccountIds} from '../../src/web/utils/video-data-roster';

test('今日读过但本机登录过期也算未读；与服务器缺数合并去重并排除移走的号',()=>{
 const data={accounts:[{id:'a',missingAccountIds:[]},{id:'b',missingAccountIds:['b']},{id:'c',missingAccountIds:[]}]} as any;
 assert.deepEqual(unreadVideoAccountIds(data,[{accountId:'a'},{accountId:'a'},{accountId:'b'},{accountId:'removed'}]),['b','a']);
 assert.deepEqual(unreadVideoAccountIds(data),['b']);
 assert.deepEqual(unreadVideoAccountIds({accounts:[]},[{accountId:'removed'}]),[]);
});
