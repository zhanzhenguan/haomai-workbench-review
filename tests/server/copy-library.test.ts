import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {openDatabase} from '../../src/server/db';
import {CopyLibrary,copyGroupKey,rewriteProductName,compareCopies,COPY_VIDEO_READ_SQL} from '../../src/server/modules/library/library-copy-library';
import {copyFixture,copyNow,qiuliProducts} from '../helpers/copy-library-fixture.js';
import {writeSetting} from '../../src/server/modules/benchmark/benchmark-service';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession} from '../../src/server/auth/auth';
import {AiSettingsStore} from '../../src/server/modules/ai/ai-settings';
import {createCopyProductMatcher} from '../../src/shared/workspace/copy-product-mismatch';

test('前40字按NFKC归组，去标点空白、按Unicode字，保留40字以后不同的全文',()=>{
  const key='ＡＢＣ，'+ '文'.repeat(38);assert.equal(copyGroupKey(key),'ABC'+'文'.repeat(37));
  assert.equal(copyGroupKey('甲， 乙\n丙。'+'丁'.repeat(45)),copyGroupKey('甲乙丙'+'丁'.repeat(50)));
  assert.equal(Array.from(copyGroupKey('😀'.repeat(50))).length,40);
});
test('归组、三条达人归属、最新正文产品、跨组、合并与作废隔离、真实产品别名',async()=>{
  const db=openDatabase(':memory:');try{const f=copyFixture(db),lib=new CopyLibrary(db);
    const first=f.add(f.text),last=f.add(f.text+'第二版',{name:'安然',product:qiuliProducts[2],at:copyNow+1});
    f.add(f.text,{name:'识别不出的',accountId:f.account});f.add(f.text,{name:'',accountId:null});
    f.add(f.text,{status:'discarded'});f.add(f.text,{merged:first});f.add(f.text,{demo:1});f.add('短文案');
    const s=await lib.snapshot(0);assert.equal(s.groups.size,1);const g=[...s.groups.values()][0];
    assert.equal(g.card.uses,4);assert.deepEqual(g.card.talentIds.sort(),[f.t1,f.t2].sort());assert.equal(g.text,f.text+'第二版');assert.equal(g.card.product,qiuliProducts[2]);assert.equal(g.card.plays,null);
    assert.equal(lib.page(s,f.t1,'秋梨膏','talents','own').total,1);assert.equal(lib.page(s,'other','秋梨膏','talents','company').total,1);assert.equal(lib.page(s,f.t1,'骨胶原','talents','own').total,0);
    assert.equal(s.categories[0].name,'秋梨膏');assert.equal(s.categories[0].count,1);assert.deepEqual(s.categories[0].products,[qiuliProducts[0],qiuliProducts[2]]);assert.ok(last);
  }finally{db.close();}
});
test('产品对不上只用唯一的正文证据，同一处相连的别名只算一次',()=>{
  const matcher=createCopyProductMatcher([
    {name:'药知堂西洋参黄芪膏',aliases:['参芪']},
    {name:'药知堂枇杷秋梨膏',aliases:['枇杷秋梨膏','秋梨膏','草本膏']},
    {name:'药知堂黄精五黑膏',aliases:['草本膏','黄精']},
  ]);
  const heading='药知堂（西洋参）黄芪膏';
  assert.equal(matcher.mismatch(heading,'我们这款枇杷秋梨膏去试试。'),undefined);
  assert.deepEqual(matcher.mismatch(heading,'用枇杷熬成的梨膏。'),{product:'药知堂枇杷秋梨膏',count:2});
  for(const body of ['今天是真便宜，刷到的快去看看。','草本膏很好，继续聊草本膏。','参芪正好，秋梨膏是秋梨膏。','秋梨膏秋梨膏。黄精黄精。'])
    assert.equal(matcher.mismatch(heading,body),undefined);
  assert.equal(matcher.mismatch('草本膏','秋梨膏和梨膏。'),undefined);
});
test('文案库纠正最新抬头后更新卡片、品类和仿写，产品库修改使缓存失效',async()=>{
  const db=openDatabase(':memory:');
  try{
    const f=copyFixture(db),lib=new CopyLibrary(db);
    const right=qiuliProducts[0],wrong='药知堂西洋参黄芪膏';
    writeSetting(db,'product-categories-v1',{categories:[{name:'秋梨膏',products:[right]},{name:'黄芪膏',products:[wrong]}]},copyNow);
    const body='为什么女人不敢让男人喝秋梨膏呢？老话说梨膏是个宝，想买好的秋梨膏要等活动。今天在原产地刚做出来，价格比平时合适。';
    f.add(body,{product:right,at:copyNow-1});
    f.add(body,{product:wrong,at:copyNow});
    f.add('完全没有提到产品的正常稿件'+f.text.replace(/秋梨|枇杷|梨膏/gu,''),{product:wrong});
    const s=await lib.snapshot(0);
    const corrected=[...s.groups.values()].find(g=>g.card.uses===2)!;
    assert.equal(corrected.card.product,'秋梨膏');
    assert.equal(lib.page(s,f.t1,'黄芪膏','recent','own').total,1);
    assert.equal(lib.page(s,f.t1,'秋梨膏','recent','own').total,1);
    assert.equal(lib.product(s,f.t1,'',corrected),'秋梨膏');
    db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,?,0,0,0)').run('pear',right);
    db.prepare('INSERT INTO library_product_aliases(product_id,alias) VALUES(?,?)').run('pear','枇杷');
    const again=await lib.snapshot(0);
    assert.notEqual(again,s);
    assert.equal(again.groups.get(corrected.card.id)?.card.product,right);
  }finally{db.close();}
});
test('播放取最大值，真实零保留，展开号名去重',async()=>{
  const db=openDatabase(':memory:');try{const f=copyFixture(db),v=f.add(f.text,{accountId:f.account}),lib=new CopyLibrary(db);
    for(const [i,plays]of [0,2480,860].entries())db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method) VALUES(?,?,?,'work','',?,?,?,'publication')").run(randomUUID(),f.account,v,copyNow,plays,copyNow+i);
    const s=await lib.snapshot(0),g=[...s.groups.values()][0];assert.equal(g.card.plays,2480);
    assert.deepEqual(lib.detail(s,'ours',g.card.id,0).accounts,[{talent:'安然',names:['安然说事']}]);
    f.add(f.text,{name:'安然'});db.prepare('UPDATE accounts SET talent_id=NULL WHERE id=?').run(f.account);
    const refreshed=await lib.snapshot(0);assert.deepEqual(lib.detail(refreshed,'ours',g.card.id,0).accounts,[{talent:'青禾',names:['安然说事']}]);
  }finally{db.close();}
});
// 11-29：线上读数表 26 万行，原来每条文案查最高播放都要回表，文案库打开 2～6 秒。
test('最高播放只读 stats_video_plays 索引，不回读数表；结果和原来一样',async()=>{
  const db=openDatabase(':memory:');try{const f=copyFixture(db),v=f.add(f.text,{accountId:f.account}),lib=new CopyLibrary(db);
    const insert=db.prepare("INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,captured_at,match_method,demo) VALUES(?,?,?,?,'',?,?,?,'publication',?)");
    for(let i=0;i<300;i++)insert.run(randomUUID(),f.account,i%3?v:null,'work'+(i%7),copyNow,i*10,copyNow+i,0);
    insert.run(randomUUID(),f.account,v,'demo-work',copyNow,999999,copyNow,1);// 演示读数不算
    // 线上库没做过 ANALYZE（没有 sqlite_stat1），两种情况都要走这个索引。
    for(const analyzed of [false,true]){
      if(analyzed)db.exec('ANALYZE');
      const plan=(db.prepare('EXPLAIN QUERY PLAN '+COPY_VIDEO_READ_SQL).all(0,0) as {detail:string}[]).map(r=>r.detail);
      assert.ok(plan.some(d=>/COVERING INDEX stats_video_plays/.test(d)),(analyzed?'ANALYZE 后':'没 ANALYZE')+'的查询计划：'+plan.join(' | '));
    }
    const s=await lib.snapshot(0);assert.equal([...s.groups.values()][0].card.plays,2990);
  }finally{db.close();}
});
test('产品全名：达人最近优先、公司次数兜底，跳日期和横线待识别，去末尾1',()=>{
  const uses=qiuliProducts.map((name,i)=>({name,count:10+i,recent:i,talents:new Map<string,number>(i===3?[['t',100]]:[])}));
  assert.equal(rewriteProductName(uses,'t',qiuliProducts),qiuliProducts[0]);
  assert.equal(rewriteProductName(uses,'none',qiuliProducts),qiuliProducts[0]);
  assert.equal(rewriteProductName([{name:'药知堂枇杷秋梨膏1',count:9,recent:1,talents:new Map()}],'t',['药知堂枇杷秋梨膏1']),'药知堂枇杷秋梨膏1');
});
test('三种排序、每层8+12服务器分页、没有播放在后',async()=>{
  const db=openDatabase(':memory:');try{const f=copyFixture(db),lib=new CopyLibrary(db);
    for(let i=0;i<25;i++)f.add('开头'+String(i).padStart(3,'0')+f.text,{at:copyNow+i});
    const s=await lib.snapshot(0),first=lib.page(s,f.t1,'秋梨膏','recent','own'),next=lib.page(s,f.t1,'秋梨膏','recent','own',first.nextCursor!);
    assert.equal(first.items.length,8);assert.equal(next.items.length,12);assert.equal(next.nextCursor,20);assert.equal(first.total,25);assert.equal(new Set([...first.items,...next.items].map(c=>c.id)).size,20);
    const a={...first.items[0],talentIds:['a','b'],uses:1,plays:null},b={...first.items[1],talentIds:['a'],uses:20,plays:0};
    assert.ok(compareCopies('talents')(a,b)<0);assert.ok(compareCopies('plays')(b,a)<0);assert.ok(compareCopies('recent')(a,b)<0);
  }finally{db.close();}
});
test('缓存重用；同毫秒更新、插入、删除、品类指纹失效，无关设置不失效，重算让出执行',async()=>{
  const db=openDatabase(':memory:');try{const f=copyFixture(db),v=f.add(f.text),lib=new CopyLibrary(db);let yielded=false;
    setImmediate(()=>{yielded=true;});const a=await lib.snapshot(0);assert.ok(yielded);assert.equal(await lib.snapshot(0),a);
    writeSetting(db,'unrelated-setting',{},copyNow);assert.equal(await lib.snapshot(0),a);
    db.prepare('UPDATE videos SET copy=? WHERE id=?').run('新开头'+f.text,v);const b=await lib.snapshot(0);assert.notEqual(a,b);
    const another=f.add('另外'+f.text);assert.notEqual(await lib.snapshot(0),b);db.prepare('DELETE FROM videos WHERE id=?').run(another);assert.equal((await lib.snapshot(0)).groups.size,1);
    writeSetting(db,'product-categories-v1',{categories:[]},copyNow);assert.equal((await lib.snapshot(0)).categories.length,0);
    db.exec('BEGIN');const uncommitted=lib.snapshot(0);db.exec('ROLLBACK');await assert.rejects(uncommitted,/正在更新/);
  }finally{db.close();}
});
test('仿写接口真实needModel往返、三篇、无conversations、每日额度；原收库接口撞去重',async t=>{
  const db=openDatabase(':memory:'),f=copyFixture(db);f.add(f.text);const dir='./.tmp/copy-library/tests/api-'+randomUUID();mkdirSync(dir,{recursive:true});
  const config=readConfig({DATA_DIR:dir,COOKIE_SECURE:'false',SESSION_SECRET:randomUUID()+randomUUID()});
  t.mock.method(AiSettingsStore.prototype,'ready',()=>true);
  const app=await buildApp({db,config,now:()=>copyNow,staticFiles:false});
  const session=createSession(db,config,f.user,'token',copyNow,'copy-test');const headers={authorization:'Bearer '+session.token,'x-device-id':'copy-test','x-haomai-ai-bridge':'1','sec-haomai-native':'1'};
  try{
    const get=await app.inject({url:'/api/workspace/copy-library?category=秋梨膏&talentId='+f.t1,headers});assert.equal(get.statusCode,200,get.body);assert.ok(Buffer.byteLength(get.body)<=60*1024);const card=get.json().tiers.own.items[0];
    const payload={kind:'ours',id:card.id,talentId:f.t1,category:'秋梨膏'},path='/api/workspace/copy-library/rewrite';
    const start=await app.inject({method:'POST',url:path,headers,payload});assert.equal(start.statusCode,200,start.body);const need=start.json().needModel;assert.equal(need.progress,'在写');assert.equal(need.request.stream,false);assert.equal(need.resultPath,'/workspace/copy-library/rewrite');
    assert.ok(JSON.stringify(need.request).includes(qiuliProducts[0]));
    const claim=await app.inject({method:'POST',url:'/api/device/ai-jobs/'+need.jobId+'/claim',headers,payload:{requestHash:need.requestHash}});assert.equal(claim.statusCode,200,claim.body);
    const result=await app.inject({method:'POST',url:path,headers,payload:{action:'modelResult',jobId:need.jobId,raw:{choices:[{message:{content:JSON.stringify({product:qiuliProducts[0],cards:[1,2,3].map(n=>({label:'第'+n+'篇',text:f.text})),note:''})}}]}}});
    assert.equal(result.statusCode,200,result.body);assert.equal(result.json().cards.length,3);assert.equal(db.prepare('SELECT COUNT(*) FROM conversations').pluck().get(),0);
    writeSetting(db,'ai-settings-v1',{...new AiSettingsStore(db,config,()=>copyNow).read(),dailyLimit:1},copyNow);
    const limited=await app.inject({method:'POST',url:path,headers,payload});assert.equal(limited.statusCode,429,limited.body);assert.equal(limited.json().message,'今天用得太多了，明天再来，或者找组长');
    const collect={platform:'douyin',dedupKey:'douyin:copy-test',shareUrl:'https://v.douyin.com/copy-test/',text:f.text,category:'秋梨膏',author:'收库测试',stats:{likes:300}};
    const add=await app.inject({method:'POST',url:'/api/benchmarks',headers,payload:collect}),again=await app.inject({method:'POST',url:'/api/benchmarks',headers,payload:collect});assert.equal(add.statusCode,200,add.body);assert.equal(again.json().duplicate,true);assert.equal(add.json().item.id,again.json().item.id);
    const refreshed=(await app.inject({url:'/api/workspace/copy-library?category=秋梨膏',headers})).json();assert.equal(refreshed.tiers.benchmark.total,1);assert.equal(refreshed.categories[0].count,2);
  }finally{await app.close();db.close();}
});
