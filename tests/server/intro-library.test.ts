import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fakeIntroCos} from '../helpers/intro-fake-cos.js';
import {INTRO_PART_BYTES} from '../../src/server/modules/intro/intro-uploads';
import {failUnstarted} from '../../src/server/modules/publish/publish-service';
import {migrations,openDatabase} from '../../src/server/db';
import {introProductMigration} from '../../src/server/migrations/intro-product-migration';
import {readConfig} from '../../src/server/infra/config';
import {buildApp} from '../../src/server/app';
import {createSession,getUser} from '../../src/server/auth/auth';
import {introList,suggestIntro,cleanupIntros,introProduct} from '../../src/server/modules/intro/intro-service';
import {INTRO_ERRORS,WORKSPACE_INTRO_BATCH_SIZE,supportsIntro} from '../../src/shared/intro';
import {IntroSha256} from '../../src/web/lib/intro-hash.worker';
import {appendWorkspaceEvent} from '../../src/server/modules/workspace/workspace-workspace';
import {projectVideo} from '../../src/server/modules/ingest/ingest-service';
import {accountReferences} from '../../src/server/modules/account/account-merge';

let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,config:ReturnType<typeof readConfig>,clock:number;
let users:string[],accounts:string[],headers:Record<string,string>[],bucket:Awaited<ReturnType<typeof fakeIntroCos>>;
let objects:Map<string,{type:string;data:Buffer}>;
const mp4=Buffer.from('000000186674797069736f6d0000020069736f6d69736f32','hex'),jpeg=Buffer.from('ffd8ffe000104a4649460001ffd9','hex');
beforeEach(async()=>{
  clock=Date.parse('2026-11-17T23:59:50+08:00');db=openDatabase(':memory:');bucket=await fakeIntroCos();objects=bucket.objects;
  config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),COOKIE_SECURE:'false',DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT});config.videoStorage=bucket.storage;
  users=[];accounts=[];headers=[];
  for(let k=0;k<3;k++){const id=randomUUID(),account=randomUUID(),device='intro-test-'+k,group=k===2?'g2':'g1';users.push(id);accounts.push(account);
    db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,?,?,'member','fixture',0,1,?,?)").run(id,'同事'+k,'1390000000'+k,group,clock,clock);
    db.prepare('INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,?,?,?,1)').run(account,'号'+k,id,group);
    const session=createSession(db,config,id,'token',clock,device);headers.push({authorization:'Bearer '+session.token,'x-device-id':device});
    db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),id,device,'1.2.33',clock);
  }
  const product=randomUUID();db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,?,?,?,1)').run(product,'骨胶原',clock,clock);db.prepare('INSERT INTO library_product_aliases VALUES(?,?)').run(product,'胶原小瓶');
  app=await buildApp({db,config,now:()=>clock,staticFiles:false});
});
afterEach(async()=>{await app?.close();await bucket?.close();db?.close();});
const call=(method:string,path:string,body?:object,who=0)=>app.inject({method:method as any,url:'/api/'+path,headers:headers[who],payload:body});
function relay(path:string,data:Buffer,who=0){
  const boundary='intro-fixture-boundary',payload=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="part"\r\nContent-Type: application/octet-stream\r\n\r\n'),data,Buffer.from('\r\n--'+boundary+'--\r\n')]);
  return app.inject({method:'POST',url:'/api/library/intros/uploads/'+path,headers:{...headers[who],'content-type':'multipart/form-data; boundary='+boundary},payload});
}
function prepare(bytes=mp4.length){return ok('POST','library/intros/uploads',{filename:'开头.mp4',mime:'video/mp4',bytes,sha256:'a'.repeat(64),durationMs:1000,width:480,height:272,coverBytes:jpeg.length});}
async function ok(method:string,path:string,body?:object,who=0){const r=await call(method,path,body,who);assert.equal(r.statusCode,200,path+' '+r.statusCode+' '+r.json().code);return r.json();}
function uploadBody(filename:string){
  return {filename,mime:'video/mp4',bytes:mp4.length,sha256:createHash('sha256').update(mp4).digest('hex'),durationMs:125000,width:480,height:272,coverBytes:jpeg.length};
}
async function upload(name='胶原小瓶 开头.mp4',who=0,type?:{kind?:'general'|'talent';talentId?:string|null;guessTalent?:boolean}){
  const grant=await ok('POST','library/intros/uploads',{...uploadBody(name),...type},who);
  assert.equal((await relay(grant.id+'/parts/1',mp4,who)).statusCode,200);
  await ok('POST','library/intros/uploads/'+grant.id+'/complete',{},who);
  assert.equal((await relay(grant.id+'/cover',jpeg,who)).statusCode,200);
  await ok('POST','library/intros/'+grant.id+'/ready',{},who);return grant.id;
}
function film(who=0,product='骨胶原'){const id=randomUUID();db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at,demo) VALUES(?,'talk',?,?,'ready',?,?,1)").run(id,users[who],product,clock,clock);return id;}
function talent(name:string,demo=1){
  const id=randomUUID();
  db.prepare('INSERT INTO library_talents(id,name,created_at,updated_at,demo) VALUES(?,?,?,?,?)').run(id,name,clock,clock,demo);
  return id;
}
function bindTalent(talentId:string,accountId=accounts[0]){
  db.prepare('UPDATE accounts SET talent_id=? WHERE id=?').run(talentId,accountId);
}
const context=async (videoId:string,accountId?:string)=>(await ok('POST','workspace/intros/context',{items:[{videoId,accountId}]})).items[0];
const select=(videoId:string,introId:string|null,accountId?:string)=>call('PATCH','workspace/intros/selection',{items:[{videoId,introId,accountId}]});
async function job(videoId:string,introId?:string|null,scheduled=false){return ok('POST','workspace/publish-jobs',{requestId:randomUUID(),renameAfter:false,items:[{videoId,accountId:accounts[0],scheduledAt:scheduled?clock+3600000:null,productLink:null,productName:'',isOriginal:true,description:'测试文案',...(introId!==undefined?{introId}:{})}]});}
function used(introId:string,accountId:string,at:number){const video=film(),j=randomUUID(),p=randomUUID();db.prepare('INSERT INTO publish_jobs VALUES(?,?,?,?,?,?,1)').run(j,users[0],randomUUID(),randomUUID(),0,clock);
  db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,updated_at,demo,intro_id,result) VALUES(?,?,?,?,?,'',1,'测试','','无需标注',?,1,?,'published')").run(randomUUID(),j,video,accountId,p,clock,introId);
  db.prepare('INSERT INTO intro_uses VALUES(?,?,?,?)').run(p,introId,accountId,at);
}
test('预览按播放源签名、缓存早于签名到期，日志不含票据或签名参数',async()=>{
  const id=await upload(),entry=introList(db,config,1,clock).find(i=>i.id===id)!;
  const ticket=new URL(entry.url!,'http://localhost');
  const until=Number(ticket.searchParams.get('until'));
  let logs='';
  await app.close();
  app=await buildApp({db,config,now:()=>clock,staticFiles:false,logger:{stream:{write:line=>{logs+=line;}}}});
  const storage=config.videoStorage!;
  storage.cdnOrigin='https://video.example.com';
  for(const via of ['cos','cdn'] as const){
    storage.playVia=via;
    for(const remaining of [3605000,19000]){
      clock=until-remaining;
      const response=await app.inject({url:entry.url!});
      assert.equal(response.statusCode,302);
      assert.equal(response.rawPayload.length,0);
      const target=new URL(response.headers.location!);
      assert.equal(target.origin,via==='cos'?storage.cosOrigin:storage.cdnOrigin);
      assert.equal(target.pathname,'/intros/g1/'+id+'/video');
      const end=Number(via==='cos'?target.searchParams.get('q-sign-time')?.split(';')[1]:target.searchParams.get('t'));
      assert.equal(end,Math.floor(Math.min(clock+3600000,until)/1000));
      const cached=Number(/^private, max-age=(\d+)$/.exec(String(response.headers['cache-control']))?.[1]);
      assert.ok(cached>0&&cached<=3600&&clock+cached*1000<=end*1000-5000);
      assert.ok(!logs.includes(response.headers.location!), 'signed location must stay out of logs');
    }
  }
  assert.ok(logs.includes('request completed')&&logs.includes(ticket.pathname),'preview requests must still be logged');
  assert.ok(!/q-signature|q-sign-time|[?&](?:t|sign|proof|until)=/.test(logs),'signing parameters must stay out of logs');
});
test('预览坏票据、过期和已删除均返回 404，显式转发仍支持 Range 和缓存',async()=>{
  const id=await upload(),url=introList(db,config,1,clock)[0].url!;
  const ticket=new URL(url,'http://localhost');
  const request=(value:string)=>app.inject({url:value,headers:{range:'bytes=1-7'}});
  const proxy=await request(url+'&via=proxy');
  assert.equal(proxy.statusCode,206);
  assert.equal(proxy.headers['cache-control'],'private, max-age=3600');
  assert.equal(proxy.headers['content-range'],'bytes 1-7/'+mp4.length);
  assert.deepEqual(proxy.rawPayload,mp4.subarray(1,8));
  assert.equal((await request(ticket.pathname)).statusCode,404);
  const bad=new URL(ticket);bad.searchParams.set('proof','bad-proof');
  assert.equal((await request(bad.pathname+bad.search)).statusCode,404);
  const before=clock;
  clock=Number(ticket.searchParams.get('until'));
  assert.equal((await request(url)).statusCode,404);
  clock=before;
  await ok('DELETE','library/intros/'+id);
  for(const suffix of ['', '&via=proxy'])assert.equal((await request(url+suffix)).statusCode,404);
});
test('迁移50保留、新增51分块状态；版本最低1.2.33；分块SHA256与标准实现一致',()=>{
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=51').pluck().get(),'intro_multipart_uploads');
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=77').pluck().get(),'intro_object_identity_and_confirmed_use');
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=50').pluck().get(),'company_intro_library');assert.notEqual(db.prepare('SELECT name FROM schema_migrations WHERE version=49').pluck().get(),'company_intro_library');
  for(const [version,expected] of [['1.2.31',false],['1.2.32',false],['1.2.33',true],['1.2.34',true],['1.3.0',true],['2.0.0',true],['',false],['1.2.33-beta',true],['1.2.33-rc.3',true],['1.2.32-rc.9',false]] as const)assert.equal(supportsIntro(version),expected);
  for(const size of [0,1,55,56,63,64,65,4097,1024*1024]){const b=Buffer.alloc(size,77),hash=new IntroSha256();for(let p=0;p<size;p+=37)hash.update(b.subarray(p,p+37));assert.equal(hash.digest(),createHash('sha256').update(b).digest('hex'));}
});
test('上传不限规格和时长、产品别名、自己的组、全公司读和改产品',async()=>{
  const id=await upload();assert.equal(introProduct(db,getUser(db,users[0])!,'胶原小瓶片子'),'骨胶原');
  const entry=(await ok('GET','library/intros',undefined,2)).items.find((i:any)=>i.id===id);assert.equal(entry.groupId,'g1');assert.equal(entry.uploadedBy,users[0]);assert.equal(entry.product,'骨胶原');assert.equal(entry.durationMs,125000);assert.equal(entry.width,480);
  await ok('PATCH','library/intros/'+id,{product:''},1);assert.equal((await ok('GET','library/intros')).items[0].product,'');
  const other=await upload('认不出的.mp4',2);assert.equal((await ok('GET','library/intros')).items.find((i:any)=>i.id===other).groupId,'g2');
  const invalid={filename:'x.mp4',mime:'video/mp4',bytes:2**31+1,sha256:'a'.repeat(64),durationMs:1,width:1,height:1,coverBytes:1};assert.equal((await call('POST','library/intros/uploads',invalid)).statusCode,400);assert.equal((await call('POST','library/intros/uploads',{...invalid,bytes:1,mime:'text/html'})).statusCode,400);
});
test('开头只收产品库标准名和不限产品，片子批次名不会进选项或被上传猜中',async()=>{
  const id=await upload();
  const batch='10.26未登记批次1';
  film(0,batch);
  const insert=db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,deleted_at,demo) VALUES(?,?,?,?,?,?)');
  insert.run(randomUUID(),'停用产品',clock,clock,clock,1);
  insert.run(randomUUID(),'异区产品',clock,clock,null,0);
  assert.deepEqual((await ok('GET','library/intros')).products,['骨胶原']);
  for(const product of [batch,'胶原小瓶','停用产品','异区产品']){
    const response=await call('PATCH','library/intros/'+id,{product});
    assert.equal(response.statusCode,400);
    assert.equal(response.json().message,'产品库里没有这个名字，请重新选产品');
  }
  assert.equal((await ok('GET','library/intros')).items[0].product,'骨胶原');
  assert.equal((await ok('POST','library/intros/uploads',uploadBody(batch+'.mp4'))).product,'');
  await ok('PATCH','library/intros/'+id,{product:''});
  assert.equal((await ok('GET','library/intros')).items[0].product,'');
});
test('迁移83只改唯一认出的旧标签，保留原名、猜中标志和产品范围',()=>{
  const dir=mkdtempSync(join(tmpdir(),'intro-upgrade-')),file=join(dir,'ledger.sqlite');
  const index=migrations.indexOf(introProductMigration);
  try{
    migrations.splice(index,1);
    let old:ReturnType<typeof openDatabase>;
    try{old=openDatabase(file);}
    finally{migrations.splice(index,0,introProductMigration);}
    const person=users[0];
    const cases=[
      {name:'10.26小禾骨胶原剧情1',product:'骨胶原',group:'g1'},
      {name:'小瓶批次1',product:'骨胶原',group:'g1'},
      {name:'小瓶批次1',product:'小瓶批次1',group:'g2'},
      {name:'骨胶',product:'骨胶原',group:'g1'},
      {name:'同名别称',product:'同名别称',group:'g1'},
      {name:'骨胶原 鱼油丸',product:'骨胶原 鱼油丸',group:'g1'},
      {name:'10月22日',product:'10月22日',group:'g1'},
      {name:'异区产品',product:'异区产品',group:'g1'},
      {name:'',product:'',group:'g1'},
      {name:'骨胶原',product:'骨胶原',group:'g1'},
    ];
    try{
      old.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at,demo) VALUES(?,'测试','13900000000','g1','member','fixture',?,?,1)").run(person,clock,clock);
      const product=old.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,?,?,?,?)');
      product.run('collagen','骨胶原',clock,clock,1);
      product.run('oil','鱼油丸',clock,clock,1);
      product.run('other','异区产品',clock,clock,0);
      old.prepare("INSERT INTO library_product_aliases VALUES('oil','同名别称')").run();
      const correction=old.prepare("INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES('g1',?,'骨胶原',?,?,1)");
      correction.run('小瓶',person,clock);
      correction.run('同名别称',person,clock);
      const insert=old.prepare(`INSERT INTO intros(id,group_id,uploaded_by,name,product,product_guessed,object_key,cover_key,sha256,bytes,mime,
        duration_ms,width,height,cover_bytes,created_at,ready_at,demo) VALUES(?,?,?,?,?,1,?,?,?,1,'video/mp4',1,1,1,1,1,1,1)`);
      for(const [i,row] of cases.entries())insert.run(String(i),row.group,person,'开头'+i,row.name,'object'+i,'cover'+i,'a'.repeat(64));
    }finally{old.close();}
    for(let i=0;i<2;i++){
      const upgraded=openDatabase(file);
      try{
        assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version=83').pluck().get(),introProductMigration.name);
        assert.deepEqual(upgraded.prepare('SELECT product,product_guessed FROM intros ORDER BY id').all(),
          cases.map(row=>({product:row.product,product_guessed:1})));
      }finally{upgraded.close();}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('发布单和看片候选按产品库归类，旧标签不推荐，改名和合并跟到新产品',async()=>{
  const canonical=await upload(),any=await upload('不限.mp4');
  const owner=talent('测试达人');
  bindTalent(owner);
  const legacy=await upload('旧开头.mp4',0,{kind:'talent',talentId:owner});
  const unknown='10月22日';
  db.prepare('UPDATE intros SET product=? WHERE id=?').run(unknown,legacy);
  const video=film(0,'胶原小瓶'),oldNameFilm=film(),oldBatchFilm=film(0,'11.12小禾骨胶原1'),unresolved=film(0,unknown);
  const picker=async(videoId:string)=>(await ok('POST','workspace/intros/context',{mode:'picker',items:[{videoId,accountId:accounts[0]}]})).items[0];
  let choices=await picker(video);
  assert.equal(choices.product,'骨胶原');
  assert.equal(choices.suggestion.id,canonical);
  assert.equal(choices.choices.find((row:any)=>row.id===legacy).legacyProduct,true);
  assert.equal(choices.choices.find((row:any)=>row.id===legacy).product,unknown);
  choices=await picker(unresolved);
  assert.equal(choices.product,'');
  assert.equal(choices.suggestion.id,any);
  // An unresolved film still lists every allowed intro, with 不限产品 first.
  const order=choices.choices.map((i:any)=>i.id);
  assert.ok(order.includes(any)&&order.includes(canonical));
  assert.ok(order.indexOf(any)<order.indexOf(canonical));
  await ok('PATCH','workspace/intros/selection',{items:[{videoId:video,introId:canonical,accountId:accounts[0]}]});

  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(users[0]);
  const source=db.prepare("SELECT id FROM library_products WHERE name='骨胶原'").pluck().get();
  const version=async()=>(await ok('GET','workspace')).introVersion;
  const first=await version();
  await ok('PATCH','library/products/'+source,{name:'标准骨胶原'});
  assert.notEqual(await version(),first);
  assert.equal((await picker(oldNameFilm)).product,'标准骨胶原');
  assert.equal((await picker(oldBatchFilm)).product,'标准骨胶原');
  assert.equal((await picker(video)).selected.product,'标准骨胶原');
  assert.equal(db.prepare('SELECT product FROM intros WHERE id=?').pluck().get(canonical),'标准骨胶原');

  const target=await ok('POST','library/products',{name:'合并后产品'});
  await ok('DELETE','library/products/'+source);
  assert.equal((await picker(oldNameFilm)).product,'');
  await ok('PATCH','library/products/'+target.id,{aliases:['标准骨胶原','胶原小瓶']});
  assert.equal((await picker(oldNameFilm)).product,'合并后产品');
  assert.equal((await picker(oldBatchFilm)).product,'合并后产品');
  choices=await picker(video);
  assert.equal(choices.product,'合并后产品');
  assert.equal(choices.selected.product,'合并后产品');
  assert.equal(choices.suggestion.id,canonical);
  assert.equal(db.prepare('SELECT product FROM intros WHERE id=?').pluck().get(canonical),'合并后产品');
});
test('秋梨膏批次进同产品，认不出的片子照样列出全部开头（不限产品排前）并保留已明确选过的开头',async()=>{
  db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo) VALUES(?,?,?,?,1)')
    .run(randomUUID(),'药知堂秋梨膏',clock,clock);
  const pear=await upload('药知堂秋梨膏产品开头.mp4'),collagen=await upload('骨胶原产品开头.mp4');
  const general=await upload('不限产品通用开头.mp4');
  const actor=talent('小禾');
  bindTalent(actor);
  const dedicated=await upload('小禾不限产品开头.mp4',0,{kind:'talent',talentId:actor});
  const scoped=await upload('小禾骨胶原产品开头.mp4',0,{kind:'talent',talentId:actor});
  const batch=film(0,'11.12小禾药知堂秋梨膏1'),unknown=film(0,'11.12小禾未收录批次1');
  const rows=[batch,unknown].map(videoId=>({videoId,accountId:accounts[0]}));
  const picker=async()=>(await ok('POST','workspace/intros/context',{mode:'picker',items:rows})).items;
  const [matched,unmatched]=await picker();
  assert.equal(matched.product,'药知堂秋梨膏');
  const talentChoices=[dedicated,scoped].sort((a,b)=>a.localeCompare(b));
  assert.deepEqual(matched.choices.map((i:any)=>i.id),[...talentChoices,pear,general,collagen]);
  assert.equal(unmatched.product,'');
  const otherProducts=[pear,collagen].sort((a,b)=>a.localeCompare(b));
  // An unrecognised film keeps every allowed intro; 不限产品 ones only rank ahead.
  const mine=new Set([dedicated,scoped,pear,collagen,general]);
  assert.deepEqual(unmatched.choices.map((i:any)=>i.id).filter((id:string)=>mine.has(id)),[...talentChoices,general,...otherProducts]);
  assert.equal(unmatched.suggestion.id,dedicated);
  assert.equal((await select(unknown,collagen,accounts[0])).statusCode,200);
  const selected=(await picker())[1];
  assert.equal(selected.selected.id,collagen);
  assert.equal(selected.selectionInvalid,false);
  assert.deepEqual(selected.choices.map((i:any)=>i.id).filter((id:string)=>mine.has(id)),[...talentChoices,general,...otherProducts]);
});
test('迁移56默认通用；文件名只给预选；列表、头像、改归属和权限',async()=>{
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=56').pluck().get(),'intro_talent_kind');
  const alice=talent('阿夏'),bob=talent('小禾'),foreign=talent('异区',0),outfit=randomUUID();
  db.prepare('INSERT INTO library_outfits(id,talent_id,name,avatar_key,created_at) VALUES(?,?,?,?,?)').run(outfit,alice,'主造型','avatars/fixture.jpg',clock);
  db.prepare('UPDATE library_talents SET default_outfit_id=? WHERE id=?').run(outfit,alice);
  const body=uploadBody('阿夏 骨胶原.mp4'),grant=await ok('POST','library/intros/uploads',body);
  assert.deepEqual(grant.guessedTalent,{id:alice,name:'阿夏'});
  assert.equal(grant.kind,'general');assert.equal(grant.talentId,null);
  assert.equal((await call('POST','library/intros/uploads',{...body,kind:'talent'})).json().code,'INTRO_TALENT_REQUIRED');
  assert.equal((await call('POST','library/intros/uploads',{...body,talentId:alice})).json().code,'INTRO_TALENT_UNEXPECTED');
  assert.equal((await call('POST','library/intros/uploads',{...body,kind:'talent',talentId:foreign})).json().code,'INTRO_TALENT_UNKNOWN');
  const general=await upload(),special=await upload('阿夏 胶原小瓶.mp4',0,{kind:'talent',talentId:alice});
  assert.throws(()=>db.prepare("UPDATE intros SET kind='talent' WHERE id=?").run(general),/CHECK/);
  assert.throws(()=>db.prepare("UPDATE intros SET kind='talent',talent_id=? WHERE id=?").run(randomUUID(),general),/FOREIGN KEY/);
  const list=async(query='')=>(await ok('GET','library/intros'+query)).items;
  assert.deepEqual((await list()).map((i:any)=>i.id),[general]);
  assert.deepEqual((await list('?kind=general')).map((i:any)=>i.id),[general]);
  assert.deepEqual(new Set((await list('?kind=all')).map((i:any)=>i.id)),new Set([general,special]));
  const [item]=await list('?talentId='+alice);
  assert.equal(item.kind,'talent');assert.equal(item.talentId,alice);assert.equal(item.talentName,'阿夏');
  assert.match(item.talentAvatarUrl,/avatars\/fixture\.jpg/);
  await ok('PATCH','library/intros/'+special,{talentId:bob},2);
  assert.equal((await list('?kind=talent&talentId='+bob))[0].productGuessed,true);
  await ok('PATCH','library/intros/'+special,{product:''},1);
  assert.equal((await list('?talentId='+bob))[0].talentId,bob);
  await ok('PATCH','library/intros/'+special,{kind:'general'},1);
  assert.equal((await list()).find((i:any)=>i.id===special).talentId,null);
});
test('新版上传认达人并保留小圆点，手动确认清标记，旧版和显式通用保持原样',async()=>{
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=57').pluck().get(),'intro_talent_guess');
  const alice=talent('小禾');
  const guessed=await upload('AI小禾.mp4',0,{guessTalent:true});
  const noMatch=await upload('院里比划啥.mp4',0,{guessTalent:true});
  const legacy=await upload('AI小禾旧接口.mp4');
  const explicit=await upload('AI小禾通用.mp4',0,{guessTalent:true,kind:'general',talentId:null});
  const get=async (id:string)=>(await ok('GET','library/intros?kind=all')).items.find((i:any)=>i.id===id);
  assert.deepEqual((await Promise.all([guessed,noMatch,legacy,explicit].map(get))).map(i=>[i.kind,i.talentId,i.talentGuessed]),[
    ['talent',alice,true],['general',null,false],['general',null,false],['general',null,false],
  ]);
  await ok('PATCH','library/intros/'+guessed,{product:'骨胶原'});assert.equal((await get(guessed)).talentGuessed,true);
  await ok('PATCH','library/intros/'+guessed,{kind:'talent',talentId:alice});assert.equal((await get(guessed)).talentGuessed,false);
});
test('片子写的达人优先；未知时藏起专属；可选开头按五档排序',async()=>{
  const alice=talent('AI-小禾'),bob=talent('小陆');bindTalent(bob);
  const matching=await upload('胶原小瓶 阿夏.mp4',0,{kind:'talent',talentId:alice});
  const untagged=await upload('小禾 通用产品.mp4',0,{kind:'talent',talentId:alice});
  const other=await upload('胶原小瓶 小陆.mp4',0,{kind:'talent',talentId:bob});
  const generalSame=await upload(),generalAny=await upload('通用.mp4'),generalOther=await upload('鱼油.mp4');
  db.prepare("UPDATE intros SET product='鱼油' WHERE id=?").run(generalOther);
  const portrait=randomUUID();
  db.prepare('INSERT INTO library_outfits(id,talent_id,name,thumb_key,created_at) VALUES(?,?,?,?,?)').run(portrait,alice,'测试造型','avatars/context.jpg',clock);
  const video=film(),noTalent=film(),unknownNamed=film(),filenameOnly=film(),unknownFilename=film(),accountOnly=film(),delivered=film();
  db.prepare('UPDATE videos SET account_id=? WHERE id IN (?,?)').run(accounts[0],video,accountOnly);
  const source=db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at,demo) VALUES(?,?,?,?,?,'','folder',?,?,1)");
  source.run(randomUUID(),video,users[0],randomUUID(),'小陆-骨胶原-文案.mp4','{}',clock);
  source.run(randomUUID(),unknownNamed,users[0],randomUUID(),'小陆-骨胶原-文案.mp4',JSON.stringify({talent:'未登记的达人'}),clock);
  source.run(randomUUID(),filenameOnly,users[0],randomUUID(),'AI—小禾 - 骨胶原-文案.mp4','{}',clock);
  source.run(randomUUID(),unknownFilename,users[0],randomUUID(),'未登记达人-骨胶原-文案.mp4','{}',clock);
  const makeJob=randomUUID();
  db.prepare(`INSERT INTO make_jobs(id,user_id,group_id,demo,request_id,payload_hash,batch_id,variant,count,kind,source_type,
    product,account_id,talent,talent_id,content_type,input_json,status,phase,needs_confirmation,created_at,updated_at)
    VALUES(?,?,'g1',1,?,'fixture',?,0,1,'write','text','骨胶原',?,'AI-小禾',?,'video','{}','completed','full',0,?,?)`)
    .run(makeJob,users[0],makeJob,makeJob,accounts[0],alice,clock,clock);
  source.run(randomUUID(),delivered,users[0],randomUUID(),'成片.mp4',JSON.stringify({makeJobId:makeJob}),clock);
  await ok('POST','workspace/video-names',{items:[{videoId:video,taskId:randomUUID(),talent:'AI-小禾'}]});
  const known=await context(video,accounts[0]);
  assert.equal(known.talentId,alice);assert.equal(known.talent.name,'AI-小禾');assert.match(known.talent.avatarUrl,/avatars\/context\.jpg/);assert.equal(known.product,'骨胶原');
  assert.deepEqual(known.choices.map((i:any)=>i.id),[matching,untagged,generalSame,generalAny,generalOther]);
  db.prepare("INSERT INTO groups(id,name,demo,created_at) VALUES('fixture-demo','测试演示组',1,?)").run(clock);
  const {groups}=await ok('POST','workspace/intros/context',{items:[{videoId:video}]});assert.deepEqual(groups,[{id:'fixture-demo',name:'测试演示组'}]);
  assert.equal(known.suggestion.id,matching);assert.equal(known.fixedIntro,false);
  assert.equal((await context(filenameOnly,accounts[0])).talentId,alice);
  assert.equal((await context(delivered,accounts[0])).talentId,alice);
  const fallback=await context(accountOnly);
  assert.equal(fallback.talentId,bob);assert.equal(fallback.suggestion.id,other);
  for(const unresolved of [await context(noTalent),await context(unknownNamed,accounts[0]),await context(unknownFilename,accounts[0])]){
    assert.equal(unresolved.talentId,null);assert.equal(unresolved.talent,null);assert.deepEqual(unresolved.choices.map((i:any)=>i.id),[generalSame,generalAny,generalOther]);
    assert.equal(unresolved.suggestion.id,generalSame);
  }
  assert.equal((await select(video,matching)).statusCode,200);
  const wrong=await select(video,other,accounts[0]);
  assert.equal(wrong.statusCode,409);assert.match(wrong.json().message,/小陆的专属开头，不能用在这条片子上/);
  assert.equal((await select(noTalent,matching)).statusCode,409);
  assert.equal((await context(video)).selected.id,matching);
  await ok('PATCH','library/intros/'+matching,{talentId:bob});
  const refreshed=await context(video);
  assert.equal(refreshed.selected,null);assert.equal(refreshed.suggestion.id,untagged);
  assert.equal((await select(video,matching)).statusCode,409);
});
test('创建、补选和启动发布都按实际发布号复核；失败沿用开头重选',async()=>{
  const alice=talent('小禾'),bob=talent('小陆');bindTalent(alice);
  const changing=await upload(),wrong=await upload('专属.mp4',0,{kind:'talent',talentId:bob});
  const valid=await upload('小禾.mp4',0,{kind:'talent',talentId:alice});
  const video=film();
  assert.equal((await select(video,changing)).statusCode,200);
  await ok('PATCH','library/intros/'+changing,{kind:'talent',talentId:bob});
  const created=await job(video),blocked=created.items[0];
  assert.equal(blocked.result,'failed');assert.equal(blocked.not_started,1);assert.equal(blocked.intro,null);
  assert.equal(blocked.intro_error_code,'intro_talent_mismatch');assert.match(blocked.message,/小陆的专属开头/);
  const after=await context(video,accounts[0]);
  assert.equal(after.selected,null);assert.equal(after.failure.publicationId,blocked.publication_id);assert.equal(after.failure.introId,null);
  const replace='workspace/publish-records/'+blocked.publication_id+'/intro';
  assert.equal((await call('PATCH',replace,{introId:wrong})).json().code,'INTRO_TALENT_MISMATCH');
  await ok('PATCH',replace,{introId:valid});
  const retried=await job(video),pending=retried.items[0];
  assert.equal(pending.intro.id,valid);assert.equal(pending.result,'pending');
  await ok('PATCH','library/intros/'+valid,{talentId:bob});
  assert.equal((await ok('GET','workspace/publish-jobs/'+retried.id)).items[0].intro,null);
  const prepare=await call('POST','workspace/publish-jobs/'+retried.id+'/prepare',{itemId:pending.id});
  assert.equal(prepare.statusCode,409);assert.equal(prepare.json().code,'INTRO_TALENT_MISMATCH');
  assert.equal((await ok('GET','workspace/publish-jobs/'+retried.id)).items[0].result,'failed');
  assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action='publish_prepared' AND target_id=?").pluck().get(pending.publication_id),0);
  await ok('PATCH','workspace/publish-records/'+pending.publication_id+'/intro',{introId:null});
  assert.equal((await job(video)).items[0].intro,null);
  const different=film(),unchanged=film();
  const items=[{videoId:different,introId:wrong},{videoId:unchanged,introId:null}].map(item=>
    ({...item,accountId:accounts[0],scheduledAt:null,productLink:null,productName:'',isOriginal:true,description:'测试文案'}));
  const partial=await ok('POST','workspace/publish-jobs',{requestId:randomUUID(),renameAfter:false,items});
  assert.deepEqual(partial.items.map((i:any)=>i.result),['failed','pending']);
});
test('旧页面一次取 21 行开头，仍按原顺序收到每行候选；新页面按 20 行取',async()=>{
  const general=await upload();
  const items=Array.from({length:21},()=>({videoId:film(),accountId:null}));
  const legacy=await ok('POST','workspace/intros/context',{items});
  assert.deepEqual(legacy.items.map((row:any)=>[row.videoId,row.choices.map((i:any)=>i.id)]),
    items.map(row=>[row.videoId,[general]]));
  const summary=await ok('POST','workspace/intros/context',{mode:'summary',items:items.slice(0,20)});
  assert.deepEqual(summary.items.map((row:any)=>[row.videoId,'choices' in row]),items.slice(0,20).map(row=>[row.videoId,false]));
  for(const mode of ['summary','picker'])
    assert.equal((await call('POST','workspace/intros/context',{mode,items})).statusCode,400);
});
test('开头摘要逐行报错，完整候选只在选开头时返回，显式不加覆盖旧专属',async()=>{
  const alice=talent('小禾'),bob=talent('小陆');bindTalent(alice);
  const dedicated=await upload('小禾.mp4',0,{kind:'talent',talentId:alice}),general=await upload('通用.mp4');
  const normal=film(),retired=film(),gone=film(),foreign=film(1);
  await select(normal,dedicated,accounts[0]);
  db.prepare('UPDATE videos SET account_id=? WHERE id=?').run(accounts[1],retired);
  db.prepare('UPDATE accounts SET retired_at=? WHERE id=?').run(clock,accounts[1]);
  db.prepare("UPDATE videos SET status='published' WHERE id=?").run(gone);
  const items=[{videoId:retired},{videoId:normal,accountId:accounts[0]},{videoId:gone},{videoId:foreign}];
  const summary=await ok('POST','workspace/intros/context',{mode:'summary',items});
  assert.deepEqual(summary.items.map((row:any)=>row.error?.code??row.selected.id),['ACCOUNT_SCOPE',dedicated,'STATE_CHANGED','VIDEO_SCOPE']);
  assert.equal('choices' in summary.items[1],false);
  const picker=await ok('POST','workspace/intros/context',{mode:'picker',items:[items[1]]});
  assert.deepEqual(picker.items[0].choices.map((i:any)=>i.id),[dedicated,general]);
  const oversized=await call('POST','workspace/intros/context',{mode:'summary',items:Array.from({length:WORKSPACE_INTRO_BATCH_SIZE+1},()=>items[1])});
  assert.equal(oversized.statusCode,400);
  bindTalent(bob);
  const changed=await ok('POST','workspace/intros/context',{mode:'summary',items:[{...items[1],overrideId:dedicated}]});
  assert.equal(changed.items[0].selected,null);assert.equal(changed.items[0].selectionInvalid,true);assert.equal(changed.items[0].override,null);
  const stillAllowed=await ok('POST','workspace/intros/context',{mode:'summary',items:[{...items[1],overrideId:general}]});
  assert.equal(stillAllowed.items[0].override.id,general);
  const without=await job(normal,null);
  assert.equal(without.items[0].result,'pending');assert.equal(without.items[0].intro_id,null);
});
test('工作台 304 跟随开头库和本人选择的版本，隔开同事选片',async()=>{
  const video=film(),colleague=film(1),id=await upload();
  const poll=(tag?:string,who=0)=>app.inject({method:'GET',url:'/api/workspace',headers:{...headers[who],...(tag?{'if-none-match':tag}:{})}});
  const first=await poll(),version=first.json().introVersion;
  assert.equal(typeof version,'string');
  assert.equal((await poll(first.headers.etag as string)).statusCode,304);
  assert.equal((await call('PATCH','workspace/intros/selection',{items:[{videoId:colleague,introId:id}]},1)).statusCode,200);
  assert.equal((await poll(first.headers.etag as string)).statusCode,304);
  await select(video,id);
  const picked=await poll(first.headers.etag as string);
  assert.equal(picked.statusCode,200);assert.notEqual(picked.json().introVersion,version);
  const other=await poll(undefined,1);
  await ok('DELETE','library/intros/'+id);
  const deleted=await poll(picked.headers.etag as string);
  assert.equal(deleted.statusCode,200);assert.notEqual(deleted.json().introVersion,picked.json().introVersion);
  assert.equal((await poll(other.headers.etag as string,1)).statusCode,200);
});
test('只有风格配置的历史片仍待确认，并保留建议',async()=>{
  const id=talent('山野日记');bindTalent(id);
  const general=await upload(),video=film(),file='开头_12345678.mp4',hash='a'.repeat(64);
  const style=JSON.stringify({schema:1,talent:'山野日记',intro:{file,asset:{sha256:hash}}});
  db.prepare("INSERT INTO style_layers(demo,layer,layer_id,draft_json) VALUES(1,'talent',?,?)").run(id,style);
  assert.equal((await context(video,accounts[0])).suggestion.id,general);
  db.prepare('UPDATE style_layers SET active_json=draft_json WHERE layer_id=?').run(id);
  assert.equal((await context(video,accounts[0])).fixedIntro,false);
  db.prepare("INSERT INTO style_uploads(id,demo,kind,talent_id,file,object_key,bytes,mime,sha256,uploaded_by,created_at,expires_at,completed_at) VALUES(?,1,'intro',?,?,?,12,'video/mp4',?,?,?,?,?)")
    .run(randomUUID(),id,file,'styles/fixture/intro.mp4',hash,users[0],clock,clock+1000,clock);
  const fixed=await context(video,accounts[0]);
  assert.equal(fixed.fixedIntro,false);assert.equal(fixed.fixedIntroKnown,false);assert.equal(fixed.suggestion.id,general);
  assert.equal((await context(video)).fixedIntro,false);
});
test('服务器核对真实大小和类型；伪装视频拒绝入库；未完成不展示',async()=>{
  const grant=await ok('POST','library/intros/uploads',{filename:'x.mp4',mime:'video/mp4',bytes:mp4.length,sha256:'a'.repeat(64),durationMs:1,width:1,height:1,coverBytes:jpeg.length});
  assert.equal((await call('POST','library/intros/'+grant.id+'/ready')).statusCode,409);
  assert.equal((await relay(grant.id+'/parts/1',Buffer.alloc(mp4.length))).statusCode,200);await ok('POST','library/intros/uploads/'+grant.id+'/complete');assert.equal((await relay(grant.id+'/cover',jpeg)).statusCode,200);
  assert.equal((await call('POST','library/intros/'+grant.id+'/ready')).statusCode,400);assert.equal((await ok('GET','library/intros')).items.length,0);
  const key='/'+(db.prepare('SELECT object_key FROM intros WHERE id=?').get(grant.id) as any).object_key;
  objects.set(key,{type:'video/mp4',data:mp4.subarray(1)});assert.equal((await call('POST','library/intros/'+grant.id+'/ready')).statusCode,400);
  objects.set(key,{type:'text/html',data:mp4});assert.equal((await call('POST','library/intros/'+grant.id+'/ready')).statusCode,400);
});
test('任何人删恢复、记录删除人、七天边界和文件封面每天一起清理',async()=>{
  const id=await upload();await ok('DELETE','library/intros/'+id,{},2);let data=await ok('GET','library/intros');assert.equal(data.items.length,0);assert.equal(data.deleted[0].deletedName,'同事2');assert.equal((db.prepare('SELECT deleted_by FROM intros WHERE id=?').get(id) as any).deleted_by,users[2]);
  await ok('POST','library/intros/'+id+'/restore',{},1);assert.equal((await ok('GET','library/intros')).items.length,1);
  await ok('DELETE','library/intros/'+id,{},1);clock+=7*86400000-1;assert.equal((await cleanupIntros(db,config.videoStorage,clock)).removed,0);clock++;
  assert.equal((await call('POST','library/intros/'+id+'/restore',{},0)).statusCode,409);assert.equal((await cleanupIntros(db,config.videoStorage,clock)).removed,1);assert.equal(objects.size,0);
});
test('建议同产品优先、这个号最少再今天全公司最少、通用兜底、不跨组、空库不建议',async()=>{
  assert.equal(suggestIntro([], 'g1','骨胶原'),null);const a=await upload('骨胶原甲.mp4'),b=await upload('骨胶原乙.mp4'),generic=await upload('通用.mp4'),other=await upload('骨胶原其他组.mp4',2);
  used(a,accounts[0],clock);used(a,accounts[0],clock);used(b,accounts[1],clock);used(generic,accounts[0],clock);
  let list=introList(db,config,1,clock,accounts[0]);assert.equal(suggestIntro(list,'g1','骨胶原')!.id,b);assert.equal(suggestIntro(list,'g1','鱼油')!.id,generic);assert.equal(suggestIntro(list,'g2','骨胶原')!.id,other);assert.equal(suggestIntro(list,'g3','骨胶原'),null);
  used(b,accounts[0],clock);used(b,accounts[0],clock);used(b,accounts[1],clock);list=introList(db,config,1,clock,accounts[0]);assert.equal(suggestIntro(list,'g1','骨胶原')!.id,a);
});
test('默认选择、每行覆盖、任务冻结、每次签六小时；删了仍带元数据且 url=null',async()=>{
  const a=await upload(),b=await upload('通用.mp4'),video=film();await ok('PATCH','workspace/intros/selection',{items:[{videoId:video,introId:a}]});const j=await job(video);assert.equal(j.items[0].intro.id,a);assert.deepEqual(Object.keys(j.items[0].intro).sort(),['id','name','sha256','bytes','durationMs','url','etag','expiresAt'].sort());assert.equal(Date.parse(j.items[0].intro.expiresAt),clock+6*3600000);
  const first=j.items[0].intro.url;clock+=1000;const reread=await ok('GET','workspace/publish-jobs/'+j.id);assert.notEqual(reread.items[0].intro.url,first);
  await ok('PATCH','workspace/intros/selection',{items:[{videoId:video,introId:b}]});assert.equal((await ok('GET','workspace/publish-jobs/'+j.id)).items[0].intro.id,a);
  await ok('DELETE','library/intros/'+a,{},2);assert.equal((await ok('GET','workspace/publish-jobs/'+j.id)).items[0].intro.url,null);
  const second=await job(film(),b);assert.equal(second.items[0].intro.id,b);
});
test('好麦 1.2.41 和 1.2.42 都能读回发布单开头及明确不加',async()=>{
  const defaultIntro=await upload(),override=await upload('发布单指定开头.mp4'),videoId=film();
  await ok('PATCH','workspace/intros/selection',{items:[{videoId,introId:defaultIntro}]});
  const version=(value:string)=>db.prepare('UPDATE clients SET version=? WHERE user_id=?').run(value,users[0]);
  const save=(id:string|null)=>ok('PATCH','workspace/publish-drafts',{rows:[{videoId,changes:{intro:{id}}}]});
  const read=async()=> (await ok('GET','workspace')).items.find((row:{id:string})=>row.id===videoId);
  version('1.2.41');
  await save(override);
  version('1.2.42');
  const draft=(await read()).publishDraft;
  assert.deepEqual(draft.intro,{id:override});
  const {items:[selected]}=await ok('POST','workspace/intros/context',{mode:'summary',items:[{videoId,overrideId:draft.intro.id}]});
  assert.equal(selected.selected.id,defaultIntro);
  assert.equal(selected.override.id,override);
  await save(null);
  version('1.2.41');
  assert.deepEqual((await read()).publishDraft.intro,{id:null});
  assert.equal((await context(videoId)).selected.id,defaultIntro);
});
for(const action of ['prepare','attempt'] as const)test('删除已取单的开头只失败该行，保留同批发布许可：'+action,async()=>{
  const introId=await upload();
  const items=[{videoId:film(),introId},{videoId:film(),introId:null}].map(item=>
    ({...item,accountId:accounts[0],scheduledAt:null,productLink:null,productName:'',isOriginal:true,description:'合成文案'}));
  const j=await ok('POST','workspace/publish-jobs',{requestId:randomUUID(),renameAfter:false,items});
  const [stale,plain]=j.items,route='workspace/publish-jobs/'+j.id;
  const attemptId=randomUUID();
  if(action==='attempt')await ok('POST',route+'/attempt',{action:'begin',attemptId});
  assert.ok(stale.intro.url);
  await ok('DELETE','library/intros/'+introId,{},2);
  assert.equal((await ok('GET',route)).items[0].intro.url,null);
  const prepare=(itemId:string)=>call('POST',route+'/'+action,action==='attempt'?{action:'prepare',attemptId,itemId}:{itemId});
  const rejected=await prepare(stale.id);
  assert.equal(rejected.statusCode,409);assert.equal(rejected.json().code,'INTRO_MISSING');
  assert.equal((await prepare(plain.id)).statusCode,200);
  const fresh=await app.inject({method:'GET',url:'/api/'+route,headers:{...headers[0],'x-haomai-publish-attempt':'1'}});
  assert.equal(fresh.statusCode,200);
  assert.deepEqual(fresh.json().items.map((row:any)=>[row.result,row.intro_error_code,row.not_started]),[['failed','intro_missing',1],['pending',null,0]]);
  assert.equal(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='publish_prepared' AND target_id=?").pluck().get(stale.publication_id),0);
  assert.equal(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='publish_prepared' AND target_id=?").pluck().get(plain.publication_id),1);
  const createdAfter=await job(film(),introId);
  assert.equal(createdAfter.items[0].intro_error_code,'intro_missing');
});

test('同设备已获许可仍复核，删除或清理后拦上传和发表；别的设备无权复核',async()=>{
  const introId=await upload(),attemptId=randomUUID(),j=await job(film(),introId),row=j.items[0],route='workspace/publish-jobs/'+j.id;
  const prepare={action:'prepare',attemptId,itemId:row.id},check={itemId:row.id,introId};
  await ok('POST',route+'/attempt',prepare);
  await ok('POST',route+'/intro-check',check);
  assert.equal((await call('POST',route+'/intro-check',check,1)).statusCode,409);
  assert.equal((await call('POST',route+'/intro-check',{...check,introId:randomUUID()})).statusCode,409);
  db.prepare('UPDATE intros SET purged_at=? WHERE id=?').run(clock,introId);
  for(let i=0;i<2;i++){
    const denied=await call('POST',route+'/intro-check',check);
    assert.equal(denied.statusCode,409);assert.equal(denied.json().code,'INTRO_MISSING');
  }
  assert.equal((await call('POST',route+'/attempt',prepare)).json().code,'PUBLISH_NOT_PENDING');

  const available=await upload(),next=await job(film(),available),nextRoute='workspace/publish-jobs/'+next.id;
  const request={action:'prepare',attemptId,itemId:next.items[0].id};
  await ok('POST',nextRoute+'/attempt',request);
  await ok('DELETE','library/intros/'+available);
  const replay=await call('POST',nextRoute+'/attempt',request);
  assert.equal(replay.statusCode,409);assert.equal(replay.json().code,'INTRO_MISSING');
});
test('旧版设备不放 intro 且不能选；另一台新设备不能冒充',async()=>{
  const id=await upload();db.prepare("UPDATE clients SET version='1.2.31' WHERE user_id=?").run(users[0]);db.prepare('INSERT INTO clients(id,user_id,device_id,version,last_seen_at,demo) VALUES(?,?,?,?,?,1)').run(randomUUID(),users[0],'another-new','1.2.33',clock);
  const video=film();assert.equal((await call('PATCH','workspace/intros/selection',{items:[{videoId:video,introId:id}]})).statusCode,409);assert.equal((await ok('POST','workspace/intros/context',{items:[{videoId:video}]})).enabled,false);
  assert.equal(Object.hasOwn((await job(video,id)).items[0],'intro'),false);assert.equal((db.prepare('SELECT intro_id FROM publish_items WHERE video_id=?').get(video) as any).intro_id,null);
});
test('三种失败码均没开始发、能重建任务；换和不加开头不会自动发',async()=>{
  const id=await upload();for(const code of ['intro_missing','disk_full','intro_splice_failed'] as const){
    const video=film(),j=await job(video,id),item=j.items[0];await ok('POST','workspace/publish-jobs/'+j.id+'/prepare',{itemId:item.id});
    await ok('POST','workspace/publish-jobs/'+j.id+'/results',{results:[{itemId:item.id,eventId:randomUUID(),status:'failed',code,introId:id,message:INTRO_ERRORS[code as keyof typeof INTRO_ERRORS]}]});
    assert.equal((db.prepare('SELECT not_started FROM publish_items WHERE id=?').get(item.id) as any).not_started,1);assert.equal((await ok('GET','workspace/publish-jobs/'+j.id)).items[0].can_retry,true);
    await ok('PATCH','workspace/publish-records/'+item.publication_id+'/intro',{introId:null});const changed=await ok('GET','workspace/publish-jobs/'+j.id);assert.equal(changed.items[0].intro,null);assert.equal(changed.items[0].result,'failed');const retry=await job(video);assert.equal(retry.items[0].intro,null);
  }assert.equal((db.prepare('SELECT COUNT(*) n FROM intro_uses').get() as any).n,0);
});
test('只计已发、结果幂等、北京时间零点和高频提醒',async()=>{
  const id=await upload(),video=film(),j=await job(video,id,true),item=j.items[0],event={itemId:item.id,eventId:randomUUID(),result:'scheduled',introId:id};
  await ok('POST','workspace/publish-jobs/'+j.id+'/results',{results:[event]});await ok('POST','workspace/publish-jobs/'+j.id+'/results',{results:[event]});assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,0);assert.equal(introList(db,config,1,clock,accounts[0])[0].todayUses,0);
  clock+=11000;assert.equal(introList(db,config,1,clock,accounts[0])[0].todayUses,0);
  for(let n=0;n<3;n++)used(id,accounts[0],clock);assert.equal(introList(db,config,1,clock,accounts[0])[0].heavy,true);
  const fresh=await upload('通用.mp4');for(let n=0;n<8;n++)used(fresh,accounts[1],clock);assert.equal(introList(db,config,1,clock,accounts[0]).find(i=>i.id===fresh)!.heavy,true);
});

test('核对后确认成功补记一次；清理发布记录保留使用历史；账号合并认识新外键',async()=>{
  const id=await upload(),video=randomUUID(),owner=getUser(db,users[0])!;
  appendWorkspaceEvent(db,owner,video,'submitted',{line:'talk',product:'骨胶原',copy:'测试'},clock-1000);
  appendWorkspaceEvent(db,owner,video,'ready',{},clock-500);
  const j=await job(video,id),item=j.items[0];
  appendWorkspaceEvent(db,owner,video,'publication_result',{publicationId:item.publication_id,accountId:accounts[0],result:'published',publishedAt:clock,isOriginal:true,description:'测试',externalId:'confirmed-intro-work'},clock);
  projectVideo(db,video,owner,clock+1);
  assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,1);
  assert.ok(accountReferences(db).some(r=>r.table==='intro_uses'));
  db.prepare('DELETE FROM publish_items WHERE id=?').run(item.id);
  assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,1);
});

test('分块顺序、缺块、重复块、单块超限、非本人、过期全部拒绝；完成后才能ready',async()=>{
  const grant=await prepare(INTRO_PART_BYTES+mp4.length),base='library/intros/uploads/'+grant.id;
  assert.equal(grant.partBytes,INTRO_PART_BYTES);assert.equal(Object.hasOwn(grant,'video'),false);
  assert.equal((await relay(grant.id+'/parts/2',mp4)).json().code,'INTRO_PART_ORDER');
  assert.equal((await call('POST',base+'/complete')).json().code,'INTRO_PART_MISSING');
  assert.equal((await relay(grant.id+'/parts/1',mp4,1)).statusCode,404);
  assert.equal((await call('GET',base,undefined,1)).statusCode,404);
  assert.equal((await call('POST',base+'/abort',{},1)).statusCode,404);
  assert.equal((await relay(grant.id+'/parts/1',Buffer.alloc(INTRO_PART_BYTES+1))).statusCode,413);
  assert.equal((await relay(grant.id+'/parts/1',Buffer.alloc(INTRO_PART_BYTES+65536))).statusCode,413);
  const first=Buffer.alloc(INTRO_PART_BYTES);mp4.copy(first);
  assert.equal((await relay(grant.id+'/parts/1',first)).statusCode,200);
  assert.equal((await relay(grant.id+'/parts/1',first)).json().code,'INTRO_PART_ORDER');
  await app.close();app=await buildApp({db,config,now:()=>clock,staticFiles:false});
  assert.equal((await ok('GET',base)).nextPart,2);
  assert.equal((await call('POST',base+'/complete')).json().code,'INTRO_PART_MISSING');
  assert.equal((await relay(grant.id+'/parts/2',mp4)).statusCode,200);
  assert.equal((await relay(grant.id+'/parts/3',mp4)).json().code,'INTRO_PART_ORDER');
  await ok('POST',base+'/complete');await ok('POST',base+'/complete');
  assert.equal((await relay(grant.id+'/cover',jpeg)).statusCode,200);
  await ok('POST','library/intros/'+grant.id+'/ready');
  assert.equal((await relay(grant.id+'/cover',jpeg)).json().code,'INTRO_UPLOAD_CLOSED');
  await ok('POST',base+'/abort');await ok('POST','library/intros/'+grant.id+'/ready');
  assert.deepEqual(objects.get((db.prepare('SELECT object_key FROM intros WHERE id=?').get(grant.id) as any).object_key.replace(/^/,'/'))!.data,Buffer.concat([first,mp4]));
  assert.equal(bucket.uploads.size,0);
  const expired=await prepare();clock+=6*3600000;
  for(const suffix of ['parts/1','cover'])assert.equal((await relay(expired.id+'/'+suffix,mp4)).json().code,'INTRO_UPLOAD_EXPIRED');
  assert.equal((await call('POST','library/intros/uploads/'+expired.id+'/complete')).json().code,'INTRO_UPLOAD_EXPIRED');
  assert.equal((await call('GET','library/intros/uploads/'+expired.id)).json().code,'INTRO_UPLOAD_EXPIRED');
});

test('失败只重传当前块；中断调用Abort；一天后每天维护清理并能重试Abort失败',async()=>{
  const grant=await prepare(),base='library/intros/uploads/'+grant.id;
  bucket.failParts.set(1,1);
  assert.equal((await relay(grant.id+'/parts/1',mp4)).statusCode,502);
  assert.equal((await ok('GET',base)).nextPart,1);
  assert.equal((await relay(grant.id+'/parts/1',mp4)).statusCode,200);
  assert.equal((await ok('GET',base)).nextPart,2);
  await ok('POST',base+'/abort');assert.equal(bucket.uploads.size,0);
  assert.equal((await relay(grant.id+'/parts/1',mp4)).json().code,'INTRO_UPLOAD_EXPIRED');
  assert.equal((await call('POST','library/intros/'+grant.id+'/ready')).statusCode,409);
  await prepare();clock+=86400000-1;assert.equal((await cleanupIntros(db,config.videoStorage,clock)).removed,0);clock++;
  bucket.failAborts=1;await assert.rejects(cleanupIntros(db,config.videoStorage,clock));
  assert.equal(bucket.uploads.size,1);
  assert.equal((await cleanupIntros(db,config.videoStorage,clock)).removed,1);assert.equal(bucket.uploads.size,0);assert.equal(objects.size,0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM intros WHERE purged_at IS NOT NULL').pluck().get(),2);
  assert.ok(bucket.operations.filter(o=>o.kind==='abort').length>=3);
});

test('带开头任务结果省略introId照常计数；仅显式带错才报INTRO_RESULT_MISMATCH',async()=>{
  const id=await upload();
  for(const result of ['published','scheduled']){
    const j=await job(film(),id,result==='scheduled'),item=j.items[0],path='workspace/publish-jobs/'+j.id+'/results';
    const event={itemId:item.id,eventId:randomUUID(),result};
    const mismatch=await call('POST',path,{results:[{...event,introId:randomUUID()}]});
    assert.equal(mismatch.statusCode,409);assert.equal(mismatch.json().code,'INTRO_RESULT_MISMATCH');
    await ok('POST',path,{results:[event]});
  }
  assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,1);
  const plain=await job(film(),null);await ok('POST','workspace/publish-jobs/'+plain.id+'/results',{results:[{itemId:plain.items[0].id,eventId:randomUUID(),result:'published'}]});
  assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,1);
});

test('重开好麦放开没发出去的条目，再建新单继承这条成片的默认开头',async()=>{
  const intro=await upload(),video=film();
  await ok('PATCH','workspace/intros/selection',{items:[{videoId:video,introId:intro}]});
  const first=await job(video),message='上次没发完，已经可以重新发了';
  failUnstarted(db,getUser(db,users[0])!,[first.items[0].publication_id],message,clock,true);
  const recovered=await ok('GET','workspace/publish-jobs/'+first.id);
  assert.equal(recovered.items[0].can_retry,true);assert.equal(recovered.items[0].message,message);
  const second=await job(video);assert.equal(second.items[0].intro.id,intro);assert.notEqual(second.id,first.id);
});

test('第7条：改名后历史文件仍认同一个达人，重名的新文件保持待认',async()=>{
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(users[0]);
  const id=talent('旧名');bindTalent(id);const opening=await upload('专属.mp4',0,{kind:'talent',talentId:id});
  const register=async (filename:string)=>(await ok('POST','workspace/files',{origin:'folder',files:[{fileKey:randomUUID(),filename,folderRef:'',accountId:accounts[0]}]})).accepted[0];
  const old=await register('旧名-测试.mp4'),legacy=await register('旧名-老片.mp4');
  db.prepare("UPDATE source_files SET source_json=json_remove(source_json,'$.talentId') WHERE video_id=?").run(legacy);
  await ok('PATCH','library/talents/'+id,{name:'新名'});
  assert.equal((await context(old)).choices[0]?.id,opening);
  assert.equal((await context(legacy)).talentId,id);
  assert.equal((await context(await register('旧名-补导.mp4'))).talentId,id);
  const other=talent('旧名');
  assert.equal((await context(await register('旧名-有冲突.mp4'))).talentId,null);
  assert.equal((await context(await register('新名-现名.mp4'))).talentId,id);
  assert.notEqual(other,id);
});
test('第8条：交件已带固定开头，换组与改风格后仍按交件事实',async()=>{
  const id=talent('固定达人');bindTalent(id);const opening=await upload();
  const videos=[film(),film(),film()],owner=getUser(db,users[0])!;
  for(const video of videos.slice(0,2))appendWorkspaceEvent(db,owner,video,'submitted',{line:'talk',copy:'测试',product:'骨胶原'},clock);
  const before=(await ok('GET','workspace')).introVersion;
  for(const [index,included] of [[0,true],[1,false]] as const){
    const video=videos[index];
    await ok('POST','ingest/events',{events:[{client_event_id:randomUUID(),video_id:video,occurred_at:clock+1,type:'ready',data:{fixedIntro:{included,styleVersion:4}}}]});
  }
  assert.notEqual((await ok('GET','workspace')).introVersion,before);
  db.prepare("INSERT INTO style_layers(demo,layer,layer_id,active_json) VALUES(1,'group','g2',?)").run(JSON.stringify({schema:1,intro:{file:'新风格.mp4'}}));
  db.prepare("UPDATE users SET group_id='g2' WHERE id=?").run(users[0]);
  const fixed=await context(videos[0]),plain=await context(videos[1]),unknown=await context(videos[2]);
  assert.equal(fixed.fixedIntro,true);assert.equal(fixed.suggestion,null);
  assert.equal(plain.fixedIntro,false);assert.equal(plain.fixedIntroKnown,true);
  assert.equal(unknown.fixedIntroKnown,false);
  assert.ok(fixed.choices.some((row:any)=>row.id===opening));
});
test('第9条：同长度换对象或丢对象时，预览和待发许可都拒绝旧身份',async()=>{
  config.videoStorage!.playVia='cos';
  for(const change of ['replace','delete']){
    const id=await upload(),j=await job(film(),id);
    const key='/'+db.prepare('SELECT object_key FROM intros WHERE id=?').pluck().get(id);
    const url=introList(db,config,1,clock).find(i=>i.id===id)!.url!;
    const preview=new URL(url,'http://localhost');
    const before=await app.inject({url:preview.pathname+preview.search,headers:{range:'bytes=1-7'}});
    assert.equal(before.statusCode,302);
    const range=await fetch(before.headers.location!,{headers:{range:'bytes=1-7'}});
    assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),mp4.subarray(1,8));
    if(change==='replace')objects.set(key,{type:'video/mp4',data:Buffer.alloc(mp4.length,55)});
    else objects.delete(key);
    const permit=await call('POST','workspace/publish-jobs/'+j.id+'/prepare',{itemId:j.items[0].id});
    assert.equal(permit.statusCode,409);assert.equal(permit.json().code,'INTRO_MISSING');
    const response=await app.inject({url:preview.pathname+preview.search});
    assert.equal(response.statusCode,404);
  }
});
test('第11条：旧设备接到含开头的待发单不能放行，两种准备入口均检查',async()=>{
  const intro=await upload();
  for(const action of ['prepare','attempt'] as const){
    const j=await job(film(),intro),base='workspace/publish-jobs/'+j.id;
    db.prepare("UPDATE clients SET version='1.2.32' WHERE user_id=?").run(users[0]);
    assert.equal((await ok('GET',base)).items[0].intro,undefined);
    db.prepare("UPDATE clients SET version='1.2.6' WHERE user_id=?").run(users[0]);
    const noPrepare=await call('GET',base);assert.equal(noPrepare.statusCode,409);assert.equal(noPrepare.json().code,'INTRO_HOST_OLD');
    db.prepare("UPDATE clients SET version='1.2.32' WHERE user_id=?").run(users[0]);
    const response=await call('POST',base+'/'+action,{itemId:j.items[0].id,...(action==='attempt'?{action:'prepare',attemptId:randomUUID()}:{})});
    assert.equal(response.statusCode,409);assert.equal(response.json().code,'INTRO_HOST_OLD');
    db.prepare("UPDATE clients SET version='1.2.39' WHERE user_id=?").run(users[0]);
    await ok('POST',base+'/prepare',{itemId:j.items[0].id});
  }
});
test('第12条：跨日排期、确认和重复回执只按实际发出日记一次',async()=>{
  const id=await upload(),j=await job(film(),id,true),itemId=j.items[0].id;
  const route='workspace/publish-jobs/'+j.id+'/results';
  const scheduled={itemId,eventId:randomUUID(),result:'scheduled'};
  await ok('POST',route,{results:[scheduled]});
  assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,0);
  const cancelled=await job(film(),id,true),cancelRoute='workspace/publish-jobs/'+cancelled.id+'/results';
  await ok('POST',cancelRoute,{results:[{itemId:cancelled.items[0].id,eventId:randomUUID(),result:'scheduled'}]});
  // Without a confirmed publication, cancelling on the platform leaves nothing to count.
  clock+=3601000;
  const published={itemId,eventId:randomUUID(),result:'published',publishedAt:clock};
  await ok('POST',route,{results:[published]});await ok('POST',route,{results:[published]});
  assert.equal(introList(db,config,1,clock,accounts[0])[0].todayUses,1);
  assert.equal(introList(db,config,1,clock-3601000,accounts[0])[0].todayUses,0);
  assert.equal(introList(db,config,1,clock,accounts[0])[0].totalUses,1);
});

test('第9条：新对象版本不会顶替预览和发布锁定的版本，所锁版本失踪才拦',async()=>{
  bucket.versioned=true;
  config.videoStorage!.playVia='cos';
  const id=await upload(),j=await job(film(),id),route='workspace/publish-jobs/'+j.id;
  const pinned=new URL(j.items[0].intro.url),version=pinned.searchParams.get('versionId');
  assert.ok(version);
  objects.set(pinned.pathname,{type:'video/mp4',data:Buffer.alloc(mp4.length,1)});
  await ok('POST',route+'/prepare',{itemId:j.items[0].id});
  assert.deepEqual(Buffer.from(await (await fetch(pinned)).arrayBuffer()),mp4);
  const preview=await app.inject({url:introList(db,config,1,clock)[0].url!});
  assert.equal(preview.statusCode,302);
  assert.equal(new URL(preview.headers.location!).searchParams.get('versionId'),version);
  const proxy=await app.inject({url:introList(db,config,1,clock)[0].url!+'&via=proxy'});
  assert.equal(proxy.statusCode,200);
  assert.deepEqual(proxy.rawPayload,mp4);
  await ok('POST',route+'/intro-check',{itemId:j.items[0].id,introId:id});
  bucket.versions.delete(pinned.pathname+'\n'+version);
  const response=await call('POST',route+'/intro-check',{itemId:j.items[0].id,introId:id});
  assert.equal(response.statusCode,409);assert.equal(response.json().code,'INTRO_MISSING');
});
test('第9条：旧入库记录用 SHA 认回原对象，不能把临时换入的同长度对象认成原件',async()=>{
  for(const matches of [true,false]){
    const id=await upload(),j=await job(film(),id),route='workspace/publish-jobs/'+j.id;
    db.prepare('UPDATE intros SET object_etag=NULL,object_version=NULL WHERE id=?').run(id);
    const key=new URL(j.items[0].intro.url).pathname;
    if(!matches)objects.set(key,{type:'video/mp4',data:Buffer.alloc(mp4.length,1)});
    const response=await call('POST',route+'/prepare',{itemId:j.items[0].id});
    assert.equal(response.statusCode,matches?200:409);
    assert.equal(!!db.prepare('SELECT object_etag FROM intros WHERE id=?').pluck().get(id),matches);
  }
});
