import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import sharp from 'sharp';
import {openDatabase} from '../../src/server/db.ts';
import {buildApp} from '../../src/server/app.ts';
import {createSession} from '../../src/server/auth/auth.ts';
import {readConfig} from '../../src/server/infra/config.ts';
import {fakeVideoCos} from '../helpers/video-preview-fake-cos.ts';
import {importLibrary,createLibraryClient} from '../../scripts/library-import.mjs';

test('导入假目录：预演不写、真实接口上传、重跑跳过、冲突不乱配、报告不含凭据和签名',async()=>{
 const root=await mkdtemp(join(tmpdir(),'library-import-')),products=join(root,'products'),talents=join(root,'talents'),mapFile=join(root,'map.json');await mkdir(join(products,'假产品'),{recursive:true});await mkdir(join(talents,'假达人-白衣'),{recursive:true});
 const jpeg=await sharp({create:{width:320,height:480,channels:3,background:'#678'}}).jpeg().toBuffer();for(const kind of ['正面','背面','细节'])await writeFile(join(products,'假产品',kind+'.jpg'),jpeg);await writeFile(join(talents,'假达人-白衣','假达人.jpg'),jpeg);
 const wav=Buffer.alloc(44+96000);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(96000,40);await writeFile(join(talents,'假达人-白衣','假达人.wav'),wav);
 const db=openDatabase(':memory:'),cos=await fakeVideoCos(),config=readConfig({SESSION_SECRET:'import-fixture-not-real-secret-00000000',COOKIE_SECURE:'false'}),uid=randomUUID(),aid=randomUUID(),missing=randomUUID();config.videoStorage={cosOrigin:cos.origin,cdnOrigin:cos.origin,secretId:'fixture',secretKey:'fixture',cdnKey:'fixture',playVia:'cos'};
 db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at) VALUES(?,'管理员','13900000000','g1','admin','fixture',0,1,1)").run(uid);db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,'假号',?,'g1')").run(aid,uid);
 const s=createSession(db,config,uid,'token',Date.now(),'import-fixture'),app=await buildApp({db,config,staticFiles:false});
 const api=async(method,url,payload)=>{const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+s.token,'x-device-id':'import-fixture'}});if(r.statusCode!==200){const e=Error('API failed');e.code=r.json().code;throw e;}return r.json();};
 await writeFile(mapFile,JSON.stringify({[aid]:{name:'假达人',image:'旧盘/假达人.jpg',wav:'旧盘/假达人.wav'},[missing]:null}));
 try{
  const options={productRoot:products,talentRoot:talents,talentMapFile:mapFile},dry=await importLibrary(api,options);assert.equal(dry.dryRun,true);assert.equal((await api('GET','/api/library/products')).items.length,0);assert.equal(cos.objects.size,0);
  const report=await importLibrary(api,{...options,dryRun:false});assert.ok(report.uploaded.length>=5);const p=(await api('GET','/api/library/products')).items[0];assert.equal(p.status,'ready');const t=(await api('GET','/api/library/talents')).items[0];assert.equal(t.voice.seconds,6);assert.equal(t.outfits[0].name,'白衣');assert.equal(t.accounts[0].id,aid);assert.ok(report.issues.some(i=>i.kind==='unmapped_account'));
  // A directory can contain several outfits for an unassigned talent.
  for(const outfit of ['白衣','黑衣']){const extra=join(talents,'未绑达人-'+outfit);await mkdir(extra);await writeFile(join(extra,'随机文件名.jpg'),jpeg);await writeFile(join(extra,'声音.wav'),wav);}const extraAccount=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,'另一个假号',?,'g1')").run(extraAccount,uid);await writeFile(mapFile,JSON.stringify({[aid]:{name:'假达人',image:'假达人-白衣/假达人.jpg',wav:'假达人-白衣/假达人.wav'},[missing]:null,[extraAccount]:{name:'未绑达人',image:'未绑达人-黑衣/随机文件名.jpg',wav:'未绑达人-黑衣/声音.wav'}}));const more=await importLibrary(api,{...options,dryRun:false});assert.equal(more.uploaded.length,3);assert.equal((await api('GET','/api/library/talents')).items.find(t=>t.name==='未绑达人').outfits.length,2);const mapped=(await api('GET','/api/library/talents')).items.find(t=>t.name==='未绑达人');assert.equal(mapped.outfits.find(o=>o.id===mapped.defaultOutfitId).name,'黑衣');assert.equal(mapped.accounts[0].id,extraAccount);
  const repeat=await importLibrary(api,{...options,dryRun:false});assert.equal(repeat.created.length,0);assert.equal(repeat.uploaded.length,0);assert.equal((await api('GET','/api/library/talents')).items.length,2);
  const other=await api('POST','/api/library/talents',{name:'已有配对'});await api('POST','/api/library/account-talents',{accountIds:[aid],talentId:other.id});const conflict=await importLibrary(api,{...options,dryRun:false});assert.ok(conflict.issues.some(i=>i.kind==='account_conflict'));assert.equal((db.prepare('SELECT talent_id FROM accounts WHERE id=?').get(aid)).talent_id,other.id);
  const output=process.env.HAOMAI_TASK_ARTIFACTS||root;await mkdir(output,{recursive:true});await writeFile(join(output,'import-fixture-report.json'),JSON.stringify({dry,report,repeat,conflict},null,2));const text=await readFile(join(output,'import-fixture-report.json'),'utf8');assert.doesNotMatch(text,/q-signature|Bearer|cookie|csrf|https?:/i);
  // Exercise the real web CSRF/cookie transport without handling a user password.
  const web=createSession(db,config,uid,'web',Date.now());let loggedOut=false;
  const client=createLibraryClient('http://127.0.0.1',async(url,options)=>{
   if(url.pathname==='/api/auth/login')return new Response(JSON.stringify({user:{role:'admin'},csrfToken:web.csrfToken}),{headers:{'content-type':'application/json','set-cookie':'haomai_session='+web.token+'; HttpOnly; Path=/'}});
   const response=await app.inject({method:options.method,url:url.pathname,headers:options.headers,payload:options.body});if(url.pathname==='/api/auth/logout')loggedOut=response.statusCode===200;return new Response(response.body,{status:response.statusCode,headers:{'content-type':'application/json'}});
  });await client('POST','/api/auth/login',{});await client('POST','/api/library/talents',{name:'会话测试'});await client.close();assert.equal(loggedOut,true);
 }finally{await app.close();await cos.close();db.close();}
});

function wav(seconds){const n=Math.round(seconds*16000),b=Buffer.alloc(44+n);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);return b;}

test('共享盘规则：名字拆分、双图跳过、WAV哈希去重、细节精确优先和空目录跳过',async()=>{
 const root=await mkdtemp(join(tmpdir(),'library-rules-')),products=join(root,'products'),talents=join(root,'talents'),map=join(root,'map.json');
 const img=await sharp({create:{width:100,height:180,channels:3,background:'#678'}}).png().toBuffer();
 for(const folder of ['丸子','操作记录'])await mkdir(join(products,folder),{recursive:true});
 for(const n of ['正面','背面','产品细节','细节','正面副本'])await writeFile(join(products,'丸子',n+'.png'),img);
 await writeFile(join(products,'操作记录','截图.png'),img);
 for(const folder of ['安然-经典白色衬衫','安然-黑衣','AI-小禾灰色半袖长裙','懂车小陆-黑色长袖','单名达人']){
  await mkdir(join(talents,folder),{recursive:true});await writeFile(join(talents,folder,'uuid.png'),img);await writeFile(join(talents,folder,'声音.wav'),wav(12));
 }
 await writeFile(join(talents,'懂车小陆-黑色长袖','第二张.png'),img);await writeFile(join(talents,'安然-黑衣','Thumbs.db'),'ignored');
 await writeFile(map,JSON.stringify({a:{name:'安然',image:'旧盘/安然-黑衣/uuid.png',wav:'旧盘/安然-黑衣/声音.wav'}}));
 const reads=[];const api=async(method,path)=>{reads.push(method);assert.equal(method,'GET');return path.endsWith('import-source')?{aliases:[],accounts:[{id:'a'}]}:{items:[]};};
 const report=await importLibrary(api,{productRoot:products,talentRoot:talents,talentMapFile:map});
 assert.equal(report.created.filter(x=>x.type==='product').length,1);assert.ok(report.skipped.some(x=>x.name==='操作记录'&&x.type==='product_folder'));
 assert.equal(report.uploaded.filter(x=>x.kind==='detail').length,1);assert.ok(report.uploaded.some(x=>x.file==='丸子/产品细节.png'));assert.ok(!report.uploaded.some(x=>x.file==='丸子/细节.png'));
 assert.ok(report.created.some(x=>x.type==='talent'&&x.name==='AI'));assert.ok(report.created.some(x=>x.name==='AI'&&x.outfit==='小禾灰色半袖长裙'));
 assert.ok(report.created.some(x=>x.name==='安然'&&x.outfit==='经典白色衬衫'));assert.ok(report.created.some(x=>x.name==='单名达人'&&x.outfit==='衣服 1'));
 assert.ok(report.issues.some(x=>x.subject==='懂车小陆-黑色长袖'&&x.detail==='2 张图，留一张再导'));assert.ok(!report.created.some(x=>x.name==='懂车小陆'));
 assert.equal(report.uploaded.filter(x=>x.file.startsWith('安然-')&&x.file.endsWith('.wav')).length,1);assert.ok(!report.issues.some(x=>x.kind==='voice_choice'));
 assert.equal(report.checked.filter(x=>x.seconds===12).length,5);assert.ok(report.checked.some(x=>x.width===100&&x.height===180));assert.deepEqual(new Set(reads),new Set(['GET']));
});

test('预演提前验声音 5–30 秒、坏图，且多声音按账号映射优先并报告选择',async()=>{
 const root=await mkdtemp(join(tmpdir(),'library-preflight-')),products=join(root,'products'),talents=join(root,'talents'),map=join(root,'map.json');await mkdir(products);
 const img=await sharp({create:{width:64,height:96,channels:3,background:'#678'}}).png().toBuffer();
 for(const [n,seconds] of [['甲-一',5],['甲-二',30],['短-衣',4],['长-衣',31]]){await mkdir(join(talents,n),{recursive:true});await writeFile(join(talents,n,'图.png'),img);await writeFile(join(talents,n,'声音.wav'),wav(seconds));}
 await mkdir(join(talents,'坏图-衣'));await writeFile(join(talents,'坏图-衣','图.png'),'broken');
 await writeFile(map,JSON.stringify({a:{name:'甲',image:'甲-二/图.png',wav:'甲-二/声音.wav'}}));
 const api=async(method,path)=>{assert.equal(method,'GET');return path.endsWith('import-source')?{aliases:[],accounts:[{id:'a'}]}:{items:[]};};
 const report=await importLibrary(api,{productRoot:products,talentRoot:talents,talentMapFile:map});
 assert.ok(report.checked.some(x=>x.seconds===5));assert.ok(report.checked.some(x=>x.seconds===30));assert.equal(report.issues.filter(x=>x.kind==='invalid_media').length,3);
 assert.ok(report.issues.some(x=>x.kind==='voice_choice'&&x.detail.includes('甲-二/声音.wav')&&x.detail.includes('账号映射')));assert.ok(report.uploaded.some(x=>x.file==='甲-二/声音.wav'));assert.ok(!report.uploaded.some(x=>/^(短|长)-/.test(x.file)&&x.file.endsWith('.wav')));
 await writeFile(map,'{}');const fallback=await importLibrary(api,{productRoot:products,talentRoot:talents,talentMapFile:map});assert.ok(fallback.issues.some(x=>x.kind==='voice_choice'&&x.detail.includes('文件夹排序第一条')));
});
