import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,mock,test} from 'node:test';
import Database from 'better-sqlite3';
import {fromBuffer as openZipBuffer,type Entry,type ZipFile} from 'yauzl';
import {buildApp} from '../../src/server/app';
import {COOKIE,createSession} from '../../src/server/auth/auth';
import {readConfig} from '../../src/server/infra/config';
import {migrations,openDatabase} from '../../src/server/db';
import {editingOverview} from '../../src/server/modules/editing/editing-dist-events';
import type {EditingGroupAlert} from '../../src/server/modules/editing/editing-dist-alerts';

const MINUTE=60_000;
const HOUR=60*MINUTE;
const distBase='/api/editing/dist';
const agentBase='/api/editing/agent';
const sha256=(text:string)=>createHash('sha256').update(text).digest('hex');

type Role='admin'|'leader1'|'leader2'|'member1'|'demoAdmin';

let app:Awaited<ReturnType<typeof buildApp>>;
let db:ReturnType<typeof openDatabase>;
let config:ReturnType<typeof readConfig>;
let root:string;
let clock:number;
let headers:Record<Role,Record<string,string>>;

const call=(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,role:Role,payload?:unknown)=>
  app.inject({method,url,headers:headers[role],payload:payload as object|undefined});

async function ok(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,role:Role,payload?:unknown){
  const res=await call(method,url,role,payload);
  assert.equal(res.statusCode,200,`${method} ${url} failed (${res.statusCode}): ${res.body}`);
  return res.json();
}

function sampleHeartbeat(at:number,overrides:Record<string,unknown>={}){
  return {
    schemaVersion:1,
    agentVersion:'1.0.0',
    machineId:'win-pc-01',
    hostName:'PC-QIHANG',
    at:new Date(at).toISOString(),
    uptimeSeconds:3600,
    packRoot:'D:\\HmEdit',
    appVersion:'1.0.21',
    resVersions:{v5:'1.1.0',render:'1.1.0',ocr:'1.0.1',asr:'1.1.0'},
    disks:{packFreeBytes:120*1024**3,systemFreeBytes:45*1024**3},
    share:{
      queueRoots:[{path:'\\\\192.168.1.10\\共享文件夹\\启航\\剪辑协作',reachable:true,latencyMs:12,error:null}],
      hubDir:{path:'\\\\192.168.1.10\\共享文件夹\\启航\\剪辑中枢',reachable:true,error:null},
    },
    haomaiHost:{
      running:true,pidCount:2,outboxPendingLines:0,outboxDeadLetterLines:0,lastDeadLetterReason:null,
      lastSentAt:new Date(at-30_000).toISOString(),controlPaused:false,controlSource:null,controlReason:null,upgradeStuckMinutes:null,
    },
    roguePacks:[],
    codex:{
      processRunning:true,approvalConfigured:true,missingApprovalTools:[],quotaUsedPercent:38,quotaExhausted:false,
      recentHttpErrors:0,recentApprovalDenied:0,lastErrorSnippet:null,
      hubAutomation:{status:'ACTIVE',id:'hub-1',threadId:'t-hub',lastActivityAt:new Date(at-60_000).toISOString()},
      windows:[{name:'甲',automationStatus:'ACTIVE',automationId:'w-1',threadId:'t-1',
        lastSessionActivityAt:new Date(at-60_000).toISOString(),checkpointBusy:false,checkpointTaskId:null,
        checkpointStage:null,checkpointUpdatedAt:null,lastIssue:null}],
    },
    hub:{working:true,stoppedWindows:[],unansweredQuestions:[],recentTodos:[],lastFeedbackAt:new Date(at-60_000).toISOString()},
    queue:{queued:1,held:1,deliveredToday:10,returnedToday:0,oldestQueuedMinutes:15,activeClaims:[],scanError:null},
    ...overrides,
  };
}

beforeEach(async()=>{
  root=await mkdtemp(join(tmpdir(),'hm-agent-server-'));
  clock=Date.parse('2026-12-08T17:00:00+08:00');
  db=openDatabase(':memory:');
  config=readConfig({
    SESSION_SECRET:'test-secret-0123456789abcdef0123456789abcdef',
    DATA_DIR:root,
    PUBLIC_ORIGIN:'https://haomai.test.invalid',
    COOKIE_SECURE:'false',
  });
  db.prepare('INSERT INTO groups(id,name,demo,created_at) VALUES(?,?,1,?)').run('demo-g1','演示一组',clock);
  const addUser=(id:string,name:string,phone:string,role:'admin'|'leader'|'member',groupId:string|null,demo=0)=>{
    db.prepare(`INSERT INTO users(id,name,phone,role,group_id,status,password_hash,must_change_password,demo,created_at,updated_at)
      VALUES(?,?,?,?,?,'active','hash',0,?,?,?)`).run(id,name,phone,role,groupId,demo,clock,clock);
    const s=createSession(db,config,id,'web',clock);
    return {cookie:`${COOKIE}=${s.token}`,'x-haomai-csrf':s.csrfToken,'x-haomai-request':'web'};
  };
  headers={
    admin:addUser('u-admin','张总','13800001001','admin',null,0),
    leader1:addUser('u-leader1','李组长','13800001002','leader','g1',0),
    leader2:addUser('u-leader2','王组长','13800001003','leader','g2',0),
    member1:addUser('u-member1','小赵','13800001004','member','g1',0),
    demoAdmin:addUser('u-demo-admin','演示管理员','13800001005','admin',null,1),
  };
  app=await buildApp({db,config,now:()=>clock,staticFiles:false});
});

afterEach(async()=>{
  mock.restoreAll();
  await app.close();
  db.close();
  await rm(root,{recursive:true,force:true});
});

test('迁移 107：从 106 平滑升级且幂等，建表索引和约束完整',async()=>{
  const file=join(root,'upgrade-106.sqlite');
  const raw=new Database(file);
  raw.pragma('foreign_keys = ON');
  raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  for(const m of migrations.filter(item=>item.version<=106)){
    const checksum=sha256(m.sql);
    if('foreignKeysOff' in m&&m.foreignKeysOff)raw.pragma('foreign_keys=OFF');
    raw.transaction(()=>{
      raw.exec(m.sql);
      m.applyData?.(raw);
      raw.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,checksum,clock);
    })();
    raw.pragma('foreign_keys=ON');
  }
  assert.equal(raw.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),106);
  raw.close();

  const upgraded=openDatabase(file);
  try{
    assert.equal(upgraded.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);
    assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);
    const tables=(upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'editing_agent_%' ORDER BY name").all() as {name:string}[]).map(r=>r.name);
    assert.deepEqual(tables,['editing_agent_commands','editing_agent_keys','editing_agent_machines']);
    const indexes=(upgraded.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_editing_agent_%' ORDER BY name").all() as {name:string}[]).map(r=>r.name);
    assert.deepEqual(indexes,['idx_editing_agent_commands_poll','idx_editing_agent_keys_group','idx_editing_agent_machines_group']);
    assert.throws(()=>{
      upgraded.prepare(`INSERT INTO editing_agent_commands VALUES('c1',0,'g1',NULL,'arbitrary_shell','{}','pending',1,'admin',NULL,NULL,NULL,NULL)`).run();
    },/CHECK constraint failed/);
  }finally{upgraded.close();}

  // 二次打开保持幂等
  const again=openDatabase(file);
  try{
    assert.equal(again.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);
  }finally{again.close();}
});

test('Machine Key 管理、鉴权、吊销、越权拒绝与 demo/production 隔离',async()=>{
  // 权限边界
  assert.equal((await call('GET',distBase+'/groups/g1/agent-keys','member1')).statusCode,403);
  assert.equal((await call('POST',distBase+'/groups/g1/agent-keys','member1',{})).statusCode,403);
  assert.equal((await call('GET',distBase+'/groups/g1/agent-keys','leader2')).statusCode,403);
  assert.equal((await call('POST',distBase+'/groups/g1/agent-keys','leader2',{})).statusCode,403);

  // 组长给自己组签发默认名 Key
  const created=await ok('POST',distBase+'/groups/g1/agent-keys','leader1',{});
  assert.match(created.token,/^hma_[a-f0-9]{64}$/);
  assert.equal(created.tokenPrefix,created.token.slice(0,12));
  assert.equal(created.label,'爆发组剪辑电脑');
  assert.equal(created.serverOrigin,'https://haomai.test.invalid');
  assert.deepEqual(created.group,{id:'g1',name:'爆发组'});

  // 数据库只存 sha256 哈希，不存明文
  const stored=db.prepare('SELECT token_hash,token_prefix FROM editing_agent_keys WHERE id=?').get(created.id) as {token_hash:string;token_prefix:string};
  assert.equal(stored.token_hash,sha256(created.token));
  assert.equal(stored.token_prefix,created.tokenPrefix);

  // GET 列表绝不返回明文 token
  const listed=await ok('GET',distBase+'/groups/g1/agent-keys','admin');
  assert.equal(listed.keys.length,1);
  assert.equal('token' in listed.keys[0],false);
  assert.equal(listed.keys[0].tokenPrefix,created.tokenPrefix);

  // 未带鉴权头或格式非法返回 401 EDITING_AGENT_UNAUTHORIZED（不被 web CSRF 拦截成 403）
  const noAuth=await app.inject({method:'POST',url:agentBase+'/heartbeat',payload:sampleHeartbeat(clock)});
  assert.equal(noAuth.statusCode,401);
  assert.equal(noAuth.json().code,'EDITING_AGENT_UNAUTHORIZED');

  const badMachineHeader=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',
    headers:{authorization:`Bearer ${created.token}`,'x-hm-agent-id':'bad space!'},
    payload:sampleHeartbeat(clock),
  });
  assert.equal(badMachineHeader.statusCode,401);
  assert.equal(badMachineHeader.json().code,'EDITING_AGENT_UNAUTHORIZED');

  // 正文 machineId 与请求头不一致拒绝 400
  const mismatch=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',
    headers:{authorization:`Bearer ${created.token}`,'x-hm-agent-id':'win-pc-02'},
    payload:sampleHeartbeat(clock,{machineId:'win-pc-01'}),
  });
  assert.equal(mismatch.statusCode,400);

  // 正常心跳 200
  const hb=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',
    headers:{authorization:`Bearer ${created.token}`,'x-hm-agent-id':'win-pc-01'},
    payload:sampleHeartbeat(clock),
  });
  assert.equal(hb.statusCode,200);

  // 吊销后立即返回 401 EDITING_AGENT_REVOKED
  const revoked=await ok('POST',`${distBase}/groups/g1/agent-keys/${created.id}/revoke`,'leader1',{});
  assert.equal(revoked.id,created.id);
  assert.ok(revoked.revokedAt);

  const afterRevoke=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',
    headers:{authorization:`Bearer ${created.token}`,'x-hm-agent-id':'win-pc-01'},
    payload:sampleHeartbeat(clock+MINUTE),
  });
  assert.equal(afterRevoke.statusCode,401);
  assert.equal(afterRevoke.json().code,'EDITING_AGENT_REVOKED');

  // demo 隔离：demo 管理员看不到正式组 Key，且 demo Key 不能操作正式组
  const demoKey=await ok('POST',distBase+'/groups/demo-g1/agent-keys','demoAdmin',{label:'演示机台'});
  assert.equal((await call('GET',distBase+'/groups/g1/agent-keys','demoAdmin')).statusCode,404);
  assert.equal((await call('GET',distBase+'/groups/demo-g1/agent-keys','admin')).statusCode,404);

  // production 模式下拒绝 demo Machine Key
  const prodApp=await buildApp({
    db,
    config:readConfig({SESSION_SECRET:config.sessionSecret,DATA_DIR:root,NODE_ENV:'production',PUBLIC_ORIGIN:'https://haomai.test.invalid'}),
    now:()=>clock,
    staticFiles:false,
  });
  try{
    const prodReject=await prodApp.inject({
      method:'POST',url:agentBase+'/heartbeat',
      headers:{authorization:`Bearer ${demoKey.token}`,'x-hm-agent-id':'demo-pc'},
      payload:sampleHeartbeat(clock,{machineId:'demo-pc'}),
    });
    assert.equal(prodReject.statusCode,401);
    assert.equal(prodReject.json().code,'EDITING_AGENT_UNAUTHORIZED');
  }finally{await prodApp.close();}
});

test('通道 A 心跳覆写、可空字段兼容、64 KiB 上限与 512 MiB 抗低盘保护',async()=>{
  const created=await ok('POST',distBase+'/groups/g1/agent-keys','admin',{label:'一组主剪辑机'});
  const authHeaders={authorization:`Bearer ${created.token}`,'x-hm-agent-id':'win-pc-01'};

  // 首装最小可空快照必须能过校验
  const minimal=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:authHeaders,
    payload:{
      schemaVersion:1,agentVersion:'1.0.0',machineId:'win-pc-01',hostName:'PC-FRESH',at:new Date(clock).toISOString(),
      uptimeSeconds:null,packRoot:null,appVersion:null,resVersions:null,disks:null,share:null,
      haomaiHost:null,roguePacks:[],codex:null,hub:null,queue:null,
    },
  });
  assert.equal(minimal.statusCode,200,minimal.body);
  assert.equal(minimal.json().ok,true);
  assert.equal(minimal.json().heartbeatIntervalSec,60);

  // 二次完整心跳覆写同一条记录，不新增第二行；同时验证 120 字长 checkpointStage（自然语言断点描述）可正常接收
  clock+=MINUTE;
  const longStage='正在执行字幕对齐与封面合成校验阶段，等待素材渲染节点返回最新成片并核对静音段与首帧黑屏异常检测结果，'.repeat(3).slice(0,120);
  assert.equal([...longStage].length,120);
  const full=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:authHeaders,
    payload:sampleHeartbeat(clock,{
      hostName:'PC-UPDATED',
      codex:{
        ...sampleHeartbeat(clock).codex,
        windows:[{
          ...sampleHeartbeat(clock).codex.windows[0],
          checkpointBusy:true,
          checkpointTaskId:'task-long-stage',
          checkpointStage:longStage,
        }],
      },
    }),
  });
  assert.equal(full.statusCode,200,full.body);
  const rows=db.prepare('SELECT host_name,snapshot_json FROM editing_agent_machines WHERE group_id=?').all('g1') as {host_name:string;snapshot_json:string}[];
  assert.equal(rows.length,1);
  assert.equal(rows[0].host_name,'PC-UPDATED');
  assert.equal(JSON.parse(rows[0].snapshot_json).codex.windows[0].checkpointStage,longStage);

  // 超过 64 KiB 拒收 413
  const big=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:authHeaders,
    payload:{...sampleHeartbeat(clock),extraPad:'x'.repeat(70*1024)},
  });
  assert.equal(big.statusCode,413);

  // 磁盘剩 1 GiB（< 4 GiB 但 >= 512 MiB）：心跳仍可正常覆写
  mock.method(fs,'statfs',async()=>({bavail:256*1024,bsize:4096}) as Awaited<ReturnType<typeof fs.statfs>>);
  const stillOk=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:authHeaders,
    payload:sampleHeartbeat(clock+MINUTE),
  });
  assert.equal(stillOk.statusCode,200);

  // 磁盘剩 256 MiB（< 512 MiB）：心跳拒收 503 EDITING_DISK_LOW
  mock.restoreAll();
  mock.method(fs,'statfs',async()=>({bavail:64*1024,bsize:4096}) as Awaited<ReturnType<typeof fs.statfs>>);
  const diskLow=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:authHeaders,
    payload:sampleHeartbeat(clock+2*MINUTE),
  });
  assert.equal(diskLow.statusCode,503);
  assert.equal(diskLow.json().code,'EDITING_DISK_LOW');
});

test('精准根因状态机：全部 9 种新告警触发与恢复、空闲去噪与 90 分钟未答提问补报',async()=>{
  const g1={id:'g1',name:'爆发组',demo:0};
  const readG1=()=>editingOverview(db,g1,clock);

  // 无绑定 Key 与机器时 agent 为 null，connected 为 false
  assert.equal(readG1().agent,null);
  assert.equal(readG1().connected,false);

  const created=await ok('POST',distBase+'/groups/g1/agent-keys','admin',{});
  assert.equal(readG1().agent?.keyCount,1);
  assert.equal(readG1().agent?.machines.length,0);
  assert.equal(readG1().connected,false);

  const postHb=async(overrides:Record<string,unknown>={})=>{
    const res=await app.inject({
      method:'POST',url:agentBase+'/heartbeat',
      headers:{authorization:`Bearer ${created.token}`,'x-hm-agent-id':'win-pc-01'},
      payload:sampleHeartbeat(clock,overrides),
    });
    assert.equal(res.statusCode,200,res.body);
  };
  const kinds=()=>readG1().groupAlerts.map(a=>a.kind);
  const alertOf=(kind:EditingGroupAlert['kind'])=>readG1().groupAlerts.find(a=>a.kind===kind);

  // 正常态：connected 扩展为 true，无 9 种新告警
  await postHb();
  assert.equal(readG1().connected,true);
  assert.equal(readG1().agent?.onlineCount,1);
  assert.deepEqual(kinds(),[]);

  // 1. share_unreachable
  await postHb({
    share:{
      queueRoots:[{path:'Z:\\剪辑协作',reachable:false,latencyMs:null,error:'WinError 64'}],
      hubDir:{path:'Z:\\剪辑中枢',reachable:false,error:'WinError 64'},
    },
  });
  assert.equal(alertOf('share_unreachable')?.tone,'red');
  assert.match(alertOf('share_unreachable')!.text,/WinError 64.*队列\/中枢目录/);

  // 2. rogue_pack_detected
  await postHb({roguePacks:[{path:'D:\\HmEdit-old',version:'1.0.7',reason:'旧包活跃写入'}]});
  assert.equal(alertOf('rogue_pack_detected')?.tone,'red');
  assert.match(alertOf('rogue_pack_detected')!.text,/D:\\HmEdit-old \(1\.0\.7\)/);

  // 3. codex_quota_exhausted（99% 及 quotaExhausted 均触发）
  await postHb({codex:{...sampleHeartbeat(clock).codex,quotaUsedPercent:99,quotaExhausted:false}});
  assert.equal(alertOf('codex_quota_exhausted')?.tone,'red');
  assert.match(alertOf('codex_quota_exhausted')!.text,/99%/);

  // 4. codex_approval_blocked（未配置审批且全部 ACTIVE 不误报；缺审批+心跳异常触发；recentApprovalDenied>0 触发）
  await postHb({codex:{...sampleHeartbeat(clock).codex,approvalConfigured:false,missingApprovalTools:['automation_update'],recentApprovalDenied:0}});
  assert.equal(alertOf('codex_approval_blocked'),undefined);
  await postHb({
    codex:{
      ...sampleHeartbeat(clock).codex,
      approvalConfigured:false,
      missingApprovalTools:['automation_update'],
      recentApprovalDenied:0,
      hubAutomation:{status:'PAUSED',id:'hub-1',threadId:'t-hub',lastActivityAt:null},
    },
  });
  assert.equal(alertOf('codex_approval_blocked')?.tone,'red');
  await postHb({codex:{...sampleHeartbeat(clock).codex,approvalConfigured:true,recentApprovalDenied:3}});
  assert.equal(alertOf('codex_approval_blocked')?.tone,'red');
  assert.equal(alertOf('codex_approval_blocked')?.count,3);

  // 5. codex_http_error（1 次不报，>=2 次报）
  await postHb({codex:{...sampleHeartbeat(clock).codex,recentHttpErrors:1}});
  assert.equal(alertOf('codex_http_error'),undefined);
  await postHb({codex:{...sampleHeartbeat(clock).codex,recentHttpErrors:4}});
  assert.equal(alertOf('codex_http_error')?.tone,'red');
  assert.match(alertOf('codex_http_error')!.text,/4 次/);

  // 6. pack_disk_low（< 10 GiB 报）
  await postHb({disks:{packFreeBytes:Math.round(6.2*1024**3),systemFreeBytes:40*1024**3}});
  assert.equal(alertOf('pack_disk_low')?.tone,'red');
  assert.match(alertOf('pack_disk_low')!.text,/6\.2 G/);

  // 7. outbox_dead_letter（amber）
  await postHb({haomaiHost:{...sampleHeartbeat(clock).haomaiHost,outboxDeadLetterLines:5,lastDeadLetterReason:'WINDOW_NOT_CONFIGURED'}});
  assert.equal(alertOf('outbox_dead_letter')?.tone,'amber');
  assert.equal(alertOf('outbox_dead_letter')?.count,5);
  assert.match(alertOf('outbox_dead_letter')!.text,/WINDOW_NOT_CONFIGURED/);

  // 8. upgrade_stuck（29 分钟不报，>=30 分钟报）
  await postHb({haomaiHost:{...sampleHeartbeat(clock).haomaiHost,controlPaused:true,controlSource:'upgrade',upgradeStuckMinutes:29}});
  assert.equal(alertOf('upgrade_stuck'),undefined);
  await postHb({haomaiHost:{...sampleHeartbeat(clock).haomaiHost,controlPaused:true,controlSource:'upgrade',upgradeStuckMinutes:45}});
  assert.equal(alertOf('upgrade_stuck')?.tone,'red');
  assert.match(alertOf('upgrade_stuck')!.text,/45 分钟/);

  // 全部恢复正常
  await postHb();
  assert.deepEqual(kinds(),[]);

  // 9. agent_offline（超过 3 分钟全部失联 -> 报红，新心跳恢复）
  clock+=3*MINUTE;
  assert.equal(alertOf('agent_offline'),undefined);
  clock+=12*MINUTE;
  const offline=alertOf('agent_offline');
  assert.equal(offline?.tone,'red');
  assert.match(offline!.text,/失联 15 分钟（PC-QIHANG）/);
  await postHb();
  assert.equal(alertOf('agent_offline'),undefined);

  // 监工补报满 90 分钟未答提问（即使没有 outbox window_waiting_answer）
  await postHb({
    hub:{
      working:true,stoppedWindows:[],recentTodos:[],lastFeedbackAt:null,
      unansweredQuestions:[
        {window:'甲',since:new Date(clock-89*MINUTE).toISOString(),excerpt:'还没满 90 分钟'},
        {window:'乙',since:new Date(clock-100*MINUTE).toISOString(),excerpt:'找不到新青年体'},
      ],
    },
  });
  const waiting=alertOf('window_waiting_answer');
  assert.equal(waiting?.tone,'red');
  assert.equal(waiting?.count,1);
  assert.match(waiting!.text,/乙问了.*找不到新青年体/);

  // 去噪规则：在线监工确认 hub.working=true 且 queue.queued=0 && queue.held=0 时，不误报 idle_with_work / no_delivery_today
  db.prepare(`INSERT INTO editing_dist_windows(group_id,window_key,name,worker,seen_at,heartbeat_at,busy,paused,state_at,versions_json)
    VALUES('g1','jia','甲',NULL,?,?,0,0,?,'{}')`).run(clock-3*HOUR,clock-3*HOUR,clock-3*HOUR);
  db.prepare(`INSERT INTO videos(id,user_id,line,product,status,submitted_at,updated_at,demo)
    VALUES('v-making-1','u-member1','talk','测试产品','making',?,?,0)`).run(clock-2*HOUR,clock-2*HOUR);

  // 有活队列时仍会正常报 idle_with_work
  await postHb({queue:{queued:2,held:0,deliveredToday:0,returnedToday:0,oldestQueuedMinutes:90,activeClaims:[],scanError:null}});
  assert.ok(alertOf('idle_with_work'),'真实有活且窗口掉线时应报 idle_with_work');

  // 监工明确确认没活（queued=0, held=0, working=true）时不再误报停工
  await postHb({queue:{queued:0,held:0,deliveredToday:0,returnedToday:0,oldestQueuedMinutes:null,activeClaims:[],scanError:null}});
  assert.equal(alertOf('idle_with_work'),undefined);
  assert.equal(alertOf('no_delivery_today'),undefined);
});

test('5 种白名单远程指令全流程、reply_hub 联动关求助、越权拒绝、终态幂等与 24h 过期',async()=>{
  const key1=await ok('POST',distBase+'/groups/g1/agent-keys','admin',{label:'一组机'});
  const key2=await ok('POST',distBase+'/groups/g2/agent-keys','admin',{label:'二组机'});
  const agent1Headers={authorization:`Bearer ${key1.token}`,'x-hm-agent-id':'pc-g1-a'};
  const agent1Other={authorization:`Bearer ${key1.token}`,'x-hm-agent-id':'pc-g1-b'};
  const agent2Headers={authorization:`Bearer ${key2.token}`,'x-hm-agent-id':'pc-g2-a'};

  // 拒绝非法 kind 与多余字段
  assert.equal((await call('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'exec_shell',payload:{cmd:'whoami'}})).statusCode,400);
  assert.equal((await call('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'unlock_upgrade',payload:{force:true}})).statusCode,400);
  assert.equal((await call('POST',distBase+'/groups/g1/agent-commands','leader2',{kind:'fetch_diag',payload:{}})).statusCode,403);

  // 先在 editing_dist_events 写入一条未关闭求助，测试 reply_hub 联动关闭并截断 200 字
  const helpEventId=randomUUID().toLowerCase();
  db.prepare(`INSERT INTO editing_dist_event_ids(demo,group_id,event_id,received_at,reporter) VALUES(0,'g1',?,?,'user:u-member1')`)
    .run(helpEventId,clock-30*MINUTE);
  db.prepare(`INSERT INTO editing_dist_events(demo,event_id,group_id,at,event,window,task_id,stage,error_code,issue_id,json)
    VALUES(0,?,'g1',?,'question','甲','task-9','build',NULL,NULL,?)`)
    .run(helpEventId,clock-30*MINUTE,JSON.stringify({eventId:helpEventId,window:'甲',extra:{question:'缺字体',severity:'block'}}));
  assert.equal((await ok('GET',distBase+'/help?status=open&groupId=g1','leader1')).requests.length,1);

  const longReply='请改用思源黑体继续渲染，'.repeat(25); // 275 字
  const cmdReply=await ok('POST',distBase+'/groups/g1/agent-commands','leader1',{
    machineId:'pc-g1-a',
    kind:'reply_hub',
    payload:{text:longReply,targetWindow:'甲',helpEventId},
  });
  assert.equal(cmdReply.status,'pending');
  assert.equal(cmdReply.createdBy,'李组长');

  // 校验求助已被同步关闭，关闭原因正好是回复前 200 字
  assert.equal((await ok('GET',distBase+'/help?status=open&groupId=g1','leader1')).requests.length,0);
  const closedHelp=await ok('GET',distBase+'/help?status=closed&groupId=g1','leader1');
  assert.equal(closedHelp.requests.length,1);
  assert.equal(closedHelp.requests[0].closedBy,'李组长');
  assert.equal([...closedHelp.requests[0].reason].length,200);
  assert.equal(closedHelp.requests[0].reason,[...longReply].slice(0,200).join(''));

  // 继续下发其余 4 种指令 + 第 6 条（验证单次心跳最多带回 5 条且按创建时间 FIFO）
  clock+=1000;
  const cmdDiag=await ok('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'fetch_diag',payload:{tailLines:150}});
  clock+=1000;
  const cmdRepair=await ok('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'repair_codex_approval',payload:{}});
  clock+=1000;
  const cmdDead=await ok('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'clear_outbox_deadletter',payload:{}});
  clock+=1000;
  const cmdUnlock=await ok('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'unlock_upgrade',payload:{}});
  clock+=1000;
  const cmdExtra=await ok('POST',distBase+'/groups/g1/agent-commands','admin',{kind:'fetch_diag'});

  // pc-g1-a 心跳拿到最多 5 条（含绑定到 pc-g1-a 的 reply_hub）并将 pending -> delivered
  const hb1=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:agent1Headers,
    payload:sampleHeartbeat(clock,{machineId:'pc-g1-a'}),
  });
  assert.equal(hb1.statusCode,200);
  const pulled=hb1.json().commands;
  assert.equal(pulled.length,5);
  assert.equal(pulled[0].id,cmdReply.id);
  assert.equal(pulled[0].payload.author,'李组长');
  assert.equal(pulled[0].payload.targetWindow,'甲');
  assert.equal(pulled[1].id,cmdDiag.id);
  assert.equal(pulled[1].payload.tailLines,150);
  assert.equal(pulled.some((c:{id:string})=>c.id===cmdExtra.id),false);

  // 跨组 Key 或不匹配 machineId 回传结果必须 403 拒绝
  assert.equal((await app.inject({
    method:'POST',url:`${agentBase}/commands/${cmdReply.id}/result`,headers:agent2Headers,
    payload:{status:'done',result:{writtenPath:'x'}},
  })).statusCode,403);
  assert.equal((await app.inject({
    method:'POST',url:`${agentBase}/commands/${cmdReply.id}/result`,headers:agent1Other,
    payload:{status:'done',result:{writtenPath:'x'}},
  })).statusCode,403);

  // 结果超过 300 KiB 拒收 413
  assert.equal((await app.inject({
    method:'POST',url:`${agentBase}/commands/${cmdDiag.id}/result`,headers:agent1Headers,
    payload:{status:'done',result:{blob:'a'.repeat(320*1024)}},
  })).statusCode,413);

  // 正常回传结果 + 终态幂等
  const res1=await app.inject({
    method:'POST',url:`${agentBase}/commands/${cmdDiag.id}/result`,headers:agent1Headers,
    payload:{
      status:'done',
      result:{collectedAt:new Date(clock).toISOString(),summary:'一切正常',files:{hubTodo:'- 无阻塞'}},
    },
  });
  assert.equal(res1.statusCode,200);
  assert.equal(res1.json().ok,true);

  const resDup=await app.inject({
    method:'POST',url:`${agentBase}/commands/${cmdDiag.id}/result`,headers:agent1Headers,
    payload:{status:'failed',errorText:'duplicate should be ignored'},
  });
  assert.equal(resDup.statusCode,200);
  assert.equal(resDup.json().alreadyFinal,true);

  // 管理端查询列表与单条详情
  const detail=await ok('GET',`${distBase}/groups/g1/agent-commands/${cmdDiag.id}`,'leader1');
  assert.equal(detail.status,'done');
  assert.equal(detail.result.summary,'一切正常');
  assert.equal((await call('GET',`${distBase}/groups/g1/agent-commands/${cmdDiag.id}`,'leader2')).statusCode,403);
  const list=await ok('GET',`${distBase}/groups/g1/agent-commands?limit=10`,'admin');
  assert.equal(list.commands.length,6);

  // 超过 24 小时未完成的指令自动标 expired，不再下发也拒绝晚到结果
  clock+=24*HOUR+MINUTE;
  const hbAfterDay=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',headers:agent1Headers,
    payload:sampleHeartbeat(clock,{machineId:'pc-g1-a'}),
  });
  assert.equal(hbAfterDay.statusCode,200);
  assert.equal(hbAfterDay.json().commands.length,0);

  for(const id of [cmdReply.id,cmdRepair.id,cmdDead.id,cmdUnlock.id,cmdExtra.id]){
    const item=await ok('GET',`${distBase}/groups/g1/agent-commands/${id}`,'admin');
    assert.equal(item.status,'expired');
  }
  const late=await app.inject({
    method:'POST',url:`${agentBase}/commands/${cmdRepair.id}/result`,headers:agent1Headers,
    payload:{status:'done',result:{}},
  });
  assert.equal(late.statusCode,409);
  assert.equal(late.json().code,'EDITING_AGENT_COMMAND_EXPIRED');
});

async function unzipAll(buf:Buffer):Promise<Map<string,{flags:number;content:Buffer}>>{
  return new Promise((resolve,reject)=>{
    openZipBuffer(buf,{lazyEntries:true},(err,zipfile?:ZipFile)=>{
      if(err||!zipfile)return reject(err??new Error('无法打开 ZIP'));
      const files=new Map<string,{flags:number;content:Buffer}>();
      zipfile.on('error',reject);
      zipfile.on('end',()=>resolve(files));
      zipfile.on('entry',(entry:Entry)=>{
        zipfile.openReadStream(entry,(streamErr,stream)=>{
          if(streamErr||!stream)return reject(streamErr??new Error('读取 ZIP 条目失败'));
          const chunks:Buffer[]=[];
          stream.on('data',(chunk:Buffer)=>chunks.push(chunk));
          stream.on('error',reject);
          stream.on('end',()=>{
            files.set(entry.fileName,{flags:entry.generalPurposeBitFlag,content:Buffer.concat(chunks)});
            zipfile.readEntry();
          });
        });
      });
      zipfile.readEntry();
    });
  });
}

test('一键预配双击安装包（ZIP）：权限隔离、UTF-8 中文文件名、内嵌预配 Token 可直接心跳鉴权',async()=>{
  assert.equal((await call('POST',distBase+'/groups/g1/agent-installer','member1',{})).statusCode,403);
  assert.equal((await call('POST',distBase+'/groups/g1/agent-installer','leader2',{})).statusCode,403);
  assert.equal((await call('POST',distBase+'/groups/g1/agent-installer','demoAdmin',{})).statusCode,404);
  assert.equal((await call('POST',distBase+'/groups/demo-g1/agent-installer','admin',{})).statusCode,404);

  const res=await call('POST',distBase+'/groups/g1/agent-installer','leader1',{packRoot:'E:\\HmEdit-三组'});
  assert.equal(res.statusCode,200,res.body);
  assert.equal(res.headers['content-type'],'application/zip');
  assert.equal(res.headers['cache-control'],'no-store');
  const disp=String(res.headers['content-disposition']??'');
  assert.match(disp,/filename="HmAgent-g1-setup\.zip"/);
  assert.ok(disp.includes(encodeURIComponent('好麦剪辑监工_爆发组_双击安装.zip')));

  const keyId=String(res.headers['x-hm-agent-key-id']??'');
  const keyPrefix=String(res.headers['x-hm-agent-key-prefix']??'');
  assert.ok(keyId.length>10);
  assert.match(keyPrefix,/^hma_[a-f0-9]{8}$/);

  const files=await unzipAll(res.rawPayload);
  for(const required of [
    '点我一键安装.bat',
    '点我卸载监工.bat',
    '10秒安装说明.txt',
    'run_agent.py',
    'hm_agent/__init__.py',
    'hm_agent/runner.py',
    'scripts/install-agent.ps1',
    'scripts/uninstall-agent.ps1',
    'install-config.json',
  ]){
    const entry=files.get(required);
    assert.ok(entry,`ZIP 应包含 ${required}`);
    assert.equal(entry.flags&0x0800,0x0800,`${required} 必须置位 UTF-8 标志位 0x0800`);
  }
  for(const name of files.keys()){
    assert.equal(name.includes('__pycache__'),false);
    assert.equal(name.endsWith('.pyc'),false);
    assert.equal(name.startsWith('tests/'),false);
    assert.equal(name.endsWith('.gitattributes'),false);
  }
  // 校验 Windows 批处理始终使用 CRLF（防止 Linux 服务器部署后变为 LF 导致 cmd.exe 异常）
  const batText=files.get('点我一键安装.bat')!.content.toString('utf8');
  assert.ok(batText.includes('\r\n'));
  assert.equal(batText.replaceAll('\r\n','').includes('\n'),false);

  const installCfg=JSON.parse(files.get('install-config.json')!.content.toString('utf8'));
  assert.equal(installCfg.schemaVersion,1);
  assert.equal(installCfg.serverOrigin,'https://haomai.test.invalid');
  assert.equal(installCfg.groupId,'g1');
  assert.equal(installCfg.groupName,'爆发组');
  assert.equal(installCfg.packRoot,'E:\\HmEdit-三组');
  assert.match(installCfg.token,/^hma_[a-f0-9]{64}$/);
  assert.equal(installCfg.token.slice(0,12),keyPrefix);

  // 数据库已创建默认名 Key 且只存哈希
  const listed=await ok('GET',distBase+'/groups/g1/agent-keys','admin');
  const keyRow=listed.keys.find((k:{id:string})=>k.id===keyId);
  assert.ok(keyRow);
  assert.equal(keyRow.label,'爆发组一键安装包');

  // 使用安装包内嵌 Token 直接发心跳应 200 通过
  const hb=await app.inject({
    method:'POST',url:agentBase+'/heartbeat',
    headers:{authorization:`Bearer ${installCfg.token}`,'x-hm-agent-id':'win-installer-pc'},
    payload:sampleHeartbeat(clock,{machineId:'win-installer-pc'}),
  });
  assert.equal(hb.statusCode,200,hb.body);
  assert.deepEqual(hb.json().group,{id:'g1',name:'爆发组'});
});
