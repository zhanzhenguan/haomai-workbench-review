import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makePort} from '../../scripts/make-port';
test('做片测试端口：保留默认值，也接受隔离端口',()=>{
  assert.equal(makePort(''),18326);assert.equal(makePort('19437'),19437);
  for(const value of ['abc','0','65536','12.5'])assert.throws(()=>makePort(value));
});
