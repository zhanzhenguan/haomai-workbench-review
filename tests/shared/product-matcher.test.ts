import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProductMatcher,sameProduct} from '../../src/shared/product-names';

test('catalog matcher keeps exact, normalized, ambiguous and empty alias semantics',()=>{
  const catalogs=[[],[
    {alias:'别名',product:'产品甲'}, {alias:'别-名',product:'产品乙'},
    {alias:'甲别名',product:'产品甲'}, {alias:'甲 别名',product:'产品甲'},
    {alias:'空',product:''}, {alias:'产品甲',product:'产品乙'},
    {alias:'链一',product:'甲别名'}, {alias:'',product:'产品乙'},
  ]];
  const names=['',' ', '别名','别-名','甲别名','产品甲','产品乙','空','链一',
    'ＡＢＣ','abc','a-b c','café','cafe\u0301','豆乳。','豆 乳'];
  for(const aliases of catalogs){
    const matches=createProductMatcher(aliases);
    for(const a of names)for(const b of names)
      assert.equal(matches(a,b),sameProduct(a,b,aliases),JSON.stringify({a,b,aliases}));
  }
});

test('a refreshed catalog gets a fresh matcher without keeping old alias decisions',()=>{
  const old=createProductMatcher([{alias:'旧名',product:'产品甲'}]);
  const next=createProductMatcher([{alias:'旧名',product:'产品乙'}]);
  assert.equal(old('旧名','产品甲'),true);
  assert.equal(next('旧名','产品甲'),false);
  assert.equal(next('旧名','产品乙'),true);
});
