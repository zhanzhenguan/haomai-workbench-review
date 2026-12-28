import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {openDatabase,migrations,type LedgerDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,DAY} from '../../src/server/auth/auth';
import {productCatalog,fingerprint} from '../../src/server/modules/benchmark/benchmark-service';
import {backgroundTask} from '../../src/server/modules/benchmark/benchmark-routes';

const at=Date.parse('2026-11-08T12:00:00+08:00');
function person(db:Database.Database,group='g1'){
 const id=randomUUID();db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES(?,'测试同事',?,?,'member','fixture',0,?,?)").run(id,'138'+String(db.prepare('SELECT COUNT(*) FROM users').pluck().get()).padStart(8,'0'),group,at,at);return id;
}
function video(db:Database.Database,userId:string,product:string,time=at,demo=0){db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at,demo) VALUES(?,'talk',?,?,'ready',?,?,?)").run(randomUUID(),userId,product,time,time,demo);}
function addProduct(db:LedgerDatabase,name:string,aliases:string[]=[],demo=0,deleted=false){const id=randomUUID();db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo,deleted_at) VALUES(?,?,?,?,?,?)').run(id,name,at,at,demo,deleted?at:null);for(const alias of aliases)db.prepare('INSERT INTO library_product_aliases VALUES(?,?)').run(id,alias);return id;}
async function fixture(){
 const db=openDatabase(':memory:'),user=person(db),config=readConfig({SESSION_SECRET:'catalog-fixture-not-real-secret-0000000',COOKIE_SECURE:'false'}),session=createSession(db,config,user,'token',at,'catalog-fixture');
 const app=await buildApp({db,config,now:()=>at,staticFiles:false});const request=async(url:string,payload?:object)=>{const r=await app.inject({url,method:payload?'POST':'GET',headers:{authorization:'Bearer '+session.token,'x-device-id':'catalog-fixture'},payload});assert.equal(r.statusCode,200,JSON.stringify({url,status:r.statusCode,code:r.json().code}));return r.json();};
 return {db,user,request,close:async()=>{await app.close();db.close();}};
}
// Execute the actual browser recognizer, without instantiating the controller or opening a browser.
const clientBody=/  recognizeProduct\(name: string\) \{([\s\S]*?)\n  \}/.exec(readFileSync(new URL('../../src/web/features/workspace/WorkspaceController.ts',import.meta.url),'utf8'))?.[1];
assert.ok(clientBody);const recognize=new Function('name',clientBody);

test('空库拖片仍按组内片子、旧别名和 product_shots 识别，合并库以后旧来源不丢',async()=>{
 const f=await fixture();try{
  const peer=person(f.db),other=person(f.db,'g2');video(f.db,peer,'视频鸡蛋',at-120*DAY);video(f.db,other,'隔组麦片');
  f.db.prepare('INSERT INTO product_aliases VALUES(?,?,?,?,?,0)').run('g1','旧坚果叫法','别名坚果',f.user,at);
  f.db.prepare('INSERT INTO product_aliases VALUES(?,?,?,?,?,0)').run('g2','隔组叫法','隔组麦片',other,at);
  f.db.prepare("INSERT INTO product_shots VALUES(?,?,?,'测试图','fixture-catalog.jpg','image/jpeg',1,?,0)").run(randomUUID(),peer,'相册酸奶',at);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM library_products').pluck().get(),0);
  const before=(await f.request('/api/workspace')).catalog;
  assert.deepEqual(before.names,['别名坚果','相册酸奶','视频鸡蛋']);
  for(const [text,product] of [['成片-视频鸡蛋-开场.mp4','视频鸡蛋'],['成片-旧坚果叫法-开场.mp4','别名坚果'],['成片-相册酸奶-开场.mp4','相册酸奶']])assert.equal(recognize.call({dto:{catalog:before}},text),product);
  const registered=await f.request('/api/workspace/files',{origin:'folder',files:[{fileKey:'make:'+randomUUID(),filename:'安然-旧坚果叫法-开场.mp4',product:'安然-旧坚果叫法-开场'}]});
  assert.equal(f.db.prepare('SELECT product FROM videos WHERE id=?').pluck().get(registered.accepted[0]),'别名坚果');
  addProduct(f.db,'云上蜂蜜',['云蜜']);addProduct(f.db,'别名坚果',['旧坚果叫法']);addProduct(f.db,'已删产品',['已删叫法'],0,true);addProduct(f.db,'演示产品',['演示叫法'],1);
  const after=(await f.request('/api/workspace')).catalog;assert.deepEqual(after.names,['云上蜂蜜',...before.names]);
  assert.equal(after.aliases.filter((a:any)=>a.alias==='旧坚果叫法'&&a.product==='别名坚果').length,1);
  assert.equal(recognize.call({dto:{catalog:after}},'安然-云蜜-开场.mp4'),'云上蜂蜜');assert.ok(!after.aliases.some((a:any)=>['隔组叫法','已删叫法','演示叫法'].includes(a.alias)));
 }finally{await f.close();}
});

test('对标名单和 fingerprint 在 24→25 空库迁移前后一致，导入只增加并去重排序',()=>{
 const file=join(mkdtempSync(join(tmpdir(),'catalog-upgrade-')),'db.sqlite'),old=new Database(file);old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)');
 for(const m of migrations.filter(m=>m.version<=24)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),at);}
 const uid=person(old);for(const name of ['历史燕麦','旧款坚果','历史燕麦'])video(old,uid,name);video(old,uid,'已过九十天',at-91*DAY);video(old,uid,'演示视频',at,1);
 const legacySql=`SELECT DISTINCT product FROM videos WHERE submitted_at>=? AND product<>'' AND demo=0 UNION SELECT p.alias AS product FROM product_aliases p JOIN groups g ON g.id=p.group_id WHERE g.demo=0 AND p.demo=0 ORDER BY product`;
 const names=(old.prepare(legacySql).all(at-90*DAY) as {product:string}[]).map(r=>r.product),hash=fingerprint(names);
 old.prepare('INSERT INTO settings VALUES(?,?,?)').run('product-categories-v1',JSON.stringify({fingerprint:hash,categories:[]}),at);old.close();
 const db=openDatabase(file);try{
  assert.equal(db.prepare('SELECT COUNT(*) FROM library_products').pluck().get(),0);assert.deepEqual(productCatalog(db,at),names);assert.equal(fingerprint(productCatalog(db,at)),hash);assert.equal(backgroundTask(db,at,true),null);
  // Legacy aliases introduced after migration still belong to the daily benchmark catalog.
  db.prepare('INSERT INTO product_aliases VALUES(?,?,?,?,?,0)').run('g1','老别名','历史燕麦',uid,at);
  const withAlias=(db.prepare(legacySql).all(at-90*DAY) as {product:string}[]).map(r=>r.product);assert.deepEqual(productCatalog(db,at),withAlias);assert.equal(fingerprint(productCatalog(db,at)),fingerprint(withAlias));
  addProduct(db,'历史燕麦');assert.deepEqual(productCatalog(db,at),withAlias);
  addProduct(db,'云端新产品',['云端别名']);addProduct(db,'软删品',['软删别名'],0,true);addProduct(db,'演示品',['演示别名'],1);
  assert.deepEqual(productCatalog(db,at),(db.prepare("SELECT product FROM (SELECT '云端新产品' product UNION SELECT '云端别名' UNION SELECT '历史燕麦' UNION SELECT '旧款坚果' UNION SELECT '老别名') ORDER BY product").all() as {product:string}[]).map(r=>r.product));
  assert.ok(withAlias.every(p=>productCatalog(db,at).includes(p)));assert.notEqual(fingerprint(productCatalog(db,at)),fingerprint(withAlias));
 }finally{db.close();}
});

test('/api/make/enabled 始终只列库标准名，不带日常来源、别名、软删和演示产品',async()=>{
 const f=await fixture();try{
  video(f.db,f.user,'仅视频产品');f.db.prepare('INSERT INTO product_aliases VALUES(?,?,?,?,?,0)').run('g1','旧叫法','仅旧别名产品',f.user,at);
  assert.deepEqual((await f.request('/api/make/enabled')).products,[]);
  addProduct(f.db,'库内甲',['库别名甲']);addProduct(f.db,'库内乙');addProduct(f.db,'软删库品',[],0,true);addProduct(f.db,'演示库品',[],1);
  assert.deepEqual((await f.request('/api/make/enabled')).products,['库内乙','库内甲']);assert.ok((await f.request('/api/workspace')).catalog.names.includes('仅视频产品'));
 }finally{await f.close();}
});
