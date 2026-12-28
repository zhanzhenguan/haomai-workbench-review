import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {EditingCheckItem} from '../../src/shared/editing/editing-dist-ui';
import {checkCopy} from '../../src/web/features/editing/editing-dist-health';

const share=(value:EditingCheckItem['value'],status:EditingCheckItem['status']='bad',group='四组')=>
  checkCopy({key:'share',status,value},null,null,false,group);

test('交剪辑路径对不上时，列出两边的路径，并给出本组的两种改法',()=>{
  const value={deliveryApp:'旧好麦',deliveryPath:'z:/旧库/剪辑协作',configuredQueues:'z:/四组/甲, //server/share/乙',speedMbps:1000};
  assert.deepEqual(share(value),{result:'交剪辑路径和四组队列对不上',
    detail:'旧好麦交到 z:/旧库/剪辑协作。四组配置的队列是 z:/四组/甲, //server/share/乙。',
    fix:'在网站打开“四组”的设置，把这个交剪辑路径加进队列，或者让旧好麦改交到上面已有的队列。'});
  const empty=share({...value,deliveryApp:'好麦工作台',configuredQueues:''},'bad','三组');
  assert.equal(empty.detail,'好麦工作台交到 z:/旧库/剪辑协作。三组还没配置队列。');
  assert.equal(empty.fix,'在网站打开“三组”的设置，把这个交剪辑路径加进队列，再查一遍。');
});

test('没有交剪辑路径信息时，共享盘连接和网速仍用原有提示',()=>{
  assert.deepEqual(share({speedMbps:1000,reachable:false}),{result:'连不上共享盘',detail:'千兆',
    fix:'确认网线和共享盘连上了，再查一遍。'});
  assert.equal(share({speedMbps:100},'warn').detail,'只有百兆');
  assert.equal(share({speedMbps:1000},'ok').result,'1000M');
});
