import {afterEach,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {openDatabase,migrations} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig} from '../../src/server/infra/config';
import {createSession,DAY} from '../../src/server/auth/auth';
import {checkLibraryRoot,LIBRARY_ROOT_MAX} from '../../src/shared/workspace/library-root';

const now=Date.parse('2026-11-04T10:00:00+08:00');
const unc='\\\\192.168.1.10\\share\\demo\\团队模块\\团队共享素材库';
let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,dir:string;
let ids:Record<string,string>,headers:Record<string,Record<string,string>>;
beforeEach(async()=>{
  dir=mkdtempSync(join(tmpdir(),'library-'));
  db=openDatabase(':memory:');ids={};headers={};
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),DATA_DIR:dir});
  for(const [i,[name,role,g,lead]] of ([
    ['admin','admin',null,0],['leader','leader','g1',0],['leader2','leader','g2',0],
    ['member','member','g1',0],['teamLead','member','g1',1],['away','member','g2',0],
  ] as const).entries()) {
    ids[name]=randomUUID();
    db.prepare('INSERT INTO users(id,name,phone,role,group_id,team_lead,password_hash,must_change_password,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,?,?)').run(ids[name],name,'138000001'+String(i).padStart(2,'0'),role,g,lead,'unused-test-hash',now-30*DAY,now);
    const session=createSession(db,config,ids[name],'token',now,'library-'+name);
    headers[name]={authorization:'Bearer '+session.token,'x-device-id':'library-'+name};
  }
  app=await buildApp({config,db,now:()=>now,staticFiles:false});
});
afterEach(async()=>{await app.close();db.close();rmSync(dir,{recursive:true,force:true});});
const setLibrary=(who:string,group:string,libraryRoot:unknown)=>app.inject({method:'PATCH',url:'/api/groups/'+group+'/library',headers:headers[who],payload:{libraryRoot}});
const saved=(group:string)=>(db.prepare('SELECT library_root FROM groups WHERE id=?').get(group) as {library_root:string}).library_root;
const workspace=(who:string,etag?:string)=>app.inject({url:'/api/workspace',headers:{...headers[who],...(etag?{'if-none-match':etag}:{})}});

test('迁移 16：groups 加 library_root，默认空串；从 15 升级保留原组',()=>{
  // 1.2.21 added migration 17 (videos.completed_at, tests/draft-keep.test.ts); 16 stays applied as is.
  assert.ok(migrations.some(m=>m.version===16&&m.name==='group_library_root'));
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version=16').get());
  const column=(db.prepare("SELECT * FROM pragma_table_info('groups') WHERE name='library_root'").get() as any);
  assert.equal(column.type,'TEXT');assert.equal(column.notnull,1);assert.equal(column.dflt_value,"''");
  assert.deepEqual(db.prepare('SELECT id,library_root FROM groups ORDER BY rowid').all(),['g1','g2','g3','g4'].map(id=>({id,library_root:''})));
  const file=join(dir,'old.sqlite'),old=new Database(file);
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,checksum TEXT,applied_at INTEGER)');
  for(const m of migrations.filter(m=>m.version<=15)){old.exec(m.sql);old.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),now);}
  old.prepare("UPDATE groups SET name='改过的组名' WHERE id='g2'").run();old.close();
  const upgraded=openDatabase(file);
  try{
    assert.equal((upgraded.prepare('SELECT COUNT(*) n FROM schema_migrations').get() as any).n,migrations.length);
    assert.deepEqual(upgraded.prepare("SELECT name,library_root FROM groups WHERE id='g2'").get(),{name:'改过的组名',library_root:''});
  }finally{upgraded.close();}
});

test('管理员能设任何组，组长只能设本组，组员和小组长不能设；都写审计',async()=>{
  let r=await setLibrary('admin','g2',unc);assert.equal(r.statusCode,200,r.body);
  assert.deepEqual(r.json(),{id:'g2',name:'二组',libraryRoot:unc});assert.equal(saved('g2'),unc);
  r=await setLibrary('leader','g1','Z:\\团队共享素材库');assert.equal(r.statusCode,200,r.body);assert.equal(saved('g1'),'Z:\\团队共享素材库');
  for(const [who,group] of [['leader','g2'],['leader2','g1'],['member','g1'],['teamLead','g1'],['away','g2']]){
    r=await setLibrary(who,group,'Z:\\别处');assert.equal(r.statusCode,403,who+' '+r.body);
  }
  assert.equal(saved('g1'),'Z:\\团队共享素材库');assert.equal(saved('g2'),unc);
  assert.equal((await setLibrary('leader','nope','Z:\\x')).statusCode,403);
  assert.equal((await setLibrary('admin','nope','Z:\\x')).statusCode,404);
  const logs=db.prepare("SELECT actor_id,target_id,changes_json FROM audit_logs WHERE action='set_group_library' ORDER BY rowid").all() as any[];
  assert.deepEqual(logs.map(l=>[l.actor_id,l.target_id,JSON.parse(l.changes_json)]),[
    [ids.admin,'g2',{group:'二组',before:'',after:unc}],
    [ids.leader,'g1',{group:'爆发组',before:'',after:'Z:\\团队共享素材库'}],
  ]);
  // Saving the same value again is not a change and leaves no extra log row.
  assert.equal((await setLibrary('admin','g2','  '+unc+'  ')).statusCode,200);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='set_group_library'").get() as any).n,2);
  const adminGroups=(await app.inject({url:'/api/groups',headers:headers.admin})).json();
  assert.deepEqual(adminGroups.map((g:any)=>[g.id,g.libraryRoot]),[['g1','Z:\\团队共享素材库'],['g2',unc],['g3',''],['g4','']]);
  assert.deepEqual((await app.inject({url:'/api/groups',headers:headers.leader})).json(),[{id:'g1',name:'爆发组',libraryRoot:'Z:\\团队共享素材库'}]);
});

test('路径校验：UNC、盘符、正反斜杠、空串清掉；相对、..、超长、换行、多余字段都拒',async()=>{
  for(const ok of [unc,unc+'\\','\\\\nas\\share','Z:\\','Z:\\示例盘\\团队共享素材库','D:\\a b\\c.d']){
    const r=await setLibrary('admin','g3',ok);assert.equal(r.statusCode,200,ok+' '+r.body);assert.equal(saved('g3'),ok);
  }
  for(const ok of ['Z:/素材','//nas/share','//nas/share\\素材/']){
    const r=await setLibrary('admin','g3',ok);
    assert.equal(r.statusCode,200,r.body);
    assert.equal(saved('g3'),ok.replaceAll('/','\\'));
  }
  let r=await setLibrary('admin','g3','  '+unc+'\t ');assert.equal(r.statusCode,200);assert.equal(saved('g3'),unc);
  r=await setLibrary('admin','g3','');assert.equal(r.statusCode,200);assert.equal(r.json().libraryRoot,'');assert.equal(saved('g3'),'');
  await setLibrary('admin','g3',unc);
  r=await setLibrary('admin','g3','   ');assert.equal(r.statusCode,200);assert.equal(saved('g3'),'');
  await setLibrary('admin','g3',unc);
  const long='Z:\\'+'长'.repeat(LIBRARY_ROOT_MAX-3);assert.equal(long.length,LIBRARY_ROOT_MAX);
  assert.equal((await setLibrary('admin','g4',long)).statusCode,200);
  for(const bad of [
    '团队共享素材库','爆发\\团队共享素材库','.\\素材','\\素材','/mnt/share','C:素材',
    '\\\\nas','\\\\nas\\','\\\\?\\C:\\素材','\\\\.\\pipe\\x','https://nas/share',
    unc+'\\..\\别的','Z:\\..','Z:\\a\\..\\b','Z:\\a/../b',
    long+'长','Z:\\a\nb','Z:\\a\r\nb','Z:\\a\u0000b','Z:\\a:b','Z:\\a*b','Z:\\a?b','Z:\\a|b','Z:\\a<b>',
  ]){
    r=await setLibrary('admin','g3',bad);assert.equal(r.statusCode,400,JSON.stringify(bad)+' '+r.body);assert.equal(r.json().code,'BAD_LIBRARY_ROOT');assert.ok(r.json().message);
  }
  assert.equal(saved('g3'),unc);
  assert.match((await setLibrary('admin','g3','..\\素材')).json().message,/完整的路径/);
  assert.match((await setLibrary('admin','g3',unc+'\\..')).json().message,/\.\./);
  assert.match((await setLibrary('admin','g3',long+'x')).json().message,/400/);
  assert.match((await setLibrary('admin','g3','Z:\\a\nb')).json().message,/换行/);
  for(const payload of [{},{libraryRoot:12},{libraryRoot:unc,extra:1},{libraryRoot:'Z:\\'+'x'.repeat(5000)}]){
    r=await app.inject({method:'PATCH',url:'/api/groups/g3/library',headers:headers.admin,payload});assert.equal(r.statusCode,400,JSON.stringify(payload).slice(0,40));
  }
  assert.equal(saved('g3'),unc);
  assert.deepEqual(checkLibraryRoot('  Z:\\素材 '),{value:'Z:\\素材',problem:''});
});

test('跨组禁止同根、父子目录和剪辑队列重叠，目录片段相似可以保存',async()=>{
  assert.equal((await setLibrary('leader','g1','\\\\NAS\\share\\Root\\')).statusCode,200);
  assert.equal((await setLibrary('leader2','g2','//nas/share/Root2')).statusCode,200);
  for(const candidate of [
    '//nas/SHARE/root', '//nas/share', '//nas/share/root/child',
    '//nas/share/./root/剪辑协作/', '//nas/share/root/剪辑协作/batches',
  ]){
    const r=await setLibrary('leader2','g2',candidate);
    assert.equal(r.statusCode,409,r.body);
    assert.equal(r.json().code,'LIBRARY_ROOT_CONFLICT');
    assert.match(r.json().message,/爆发组/);
    assert.equal(saved('g2'),'\\\\nas\\share\\Root2');
  }
  assert.equal((await setLibrary('admin','g3','Z:/二号素材/剪辑协作/')).statusCode,200);
  const blocked=await setLibrary('admin','g4','z:\\二号素材\\其他目录');
  assert.equal(blocked.statusCode,409,blocked.body);
  assert.match(blocked.json().message,/三组/);
  assert.equal((await setLibrary('admin','g4','Z:/')).statusCode,409);
  assert.equal((await setLibrary('admin','g4','//nas/share2/root')).statusCode,200);
  const logged=db.prepare("SELECT target_id FROM audit_logs WHERE action='set_group_library' ORDER BY rowid").pluck().all();
  assert.deepEqual(logged,['g1','g2','g3','g4']);
});

test('旧撞根可以清空；两个组同时保存同一目录时只成功一个',async()=>{
  const writeLegacy=db.prepare('UPDATE groups SET library_root=? WHERE id=?');
  writeLegacy.run('Z:/已配','g1');
  writeLegacy.run('z:\\已配\\子目录','g2');
  assert.equal((await setLibrary('leader2','g2','z:\\已配\\子目录')).statusCode,409);
  assert.equal(saved('g2'),'z:\\已配\\子目录');
  assert.equal((await setLibrary('leader2','g2','')).statusCode,200);

  const results=await Promise.all([
    setLibrary('admin','g3','Z:\\新位置'),
    setLibrary('admin','g4','z:/新位置/'),
  ]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal([saved('g3'),saved('g4')].filter(Boolean).length,1);
});

test('/api/workspace 的 config.libraryRoot 是本组的；改了以后 ETag 变、304 变 200',async()=>{
  let r=await workspace('member');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().config.libraryRoot,'');
  assert.equal(r.json().config.libraryRootConfigured,false);
  const tag=String(r.headers.etag);assert.ok(tag.startsWith('W/"'));
  assert.equal((await workspace('member',tag)).statusCode,304);
  // Another group's change is not this member's business: still 304.
  await setLibrary('admin','g2',unc);
  assert.equal((await workspace('member',tag)).statusCode,304);
  assert.equal((await workspace('member')).json().config.libraryRootConfigured,false);
  const away=(await workspace('away')).json().config;
  assert.equal(away.libraryRoot,unc);
  assert.equal(away.libraryRootConfigured,true);
  const own='Z:\\本组素材';
  assert.equal((await setLibrary('leader','g1',own)).statusCode,200);
  r=await workspace('member',tag);assert.equal(r.statusCode,200);assert.notEqual(r.headers.etag,tag);assert.equal(r.json().config.libraryRoot,own);
  assert.equal(r.json().config.libraryRootConfigured,true);
  const next=String(r.headers.etag);assert.equal((await workspace('member',next)).statusCode,304);
  assert.equal((await workspace('teamLead')).json().config.libraryRoot,own);
  await setLibrary('leader','g1','');
  r=await workspace('member',next);assert.equal(r.statusCode,200);assert.equal(r.json().config.libraryRoot,'');assert.equal(r.headers.etag,tag);
  assert.equal(r.json().config.libraryRootConfigured,false);
  const admin=(await workspace('admin')).json().config;
  assert.equal(admin.libraryRoot,'');
  assert.equal(admin.libraryRootConfigured,false);
});

test('二、三、四组留空时，爆发组的共享素材库照常使用',async()=>{
  const own='Z:\\演示组素材库';
  const savedRoot=await setLibrary('leader','g1',own);
  assert.equal(savedRoot.statusCode,200);
  const list=(await app.inject({url:'/api/groups',headers:headers.admin})).json();
  assert.deepEqual(list.map((group:{id:string;libraryRoot:string})=>[group.id,group.libraryRoot]),
    [['g1',own],['g2',''],['g3',''],['g4','']]);
  const response=await workspace('member');
  assert.equal(response.statusCode,200);
  assert.equal(response.json().config.libraryRoot,own);
  assert.equal(response.json().config.libraryRootConfigured,true);
  const other=await workspace('away');
  assert.equal(other.json().config.libraryRoot,'');
  assert.equal(other.json().config.libraryRootConfigured,false);
  const conflict=await setLibrary('admin','g4','z:/演示组素材库/');
  assert.equal(conflict.statusCode,409);
  assert.match(conflict.json().message,/和爆发组.*有重叠，请换一个文件夹/);
  assert.equal(saved('g4'),'');
});
