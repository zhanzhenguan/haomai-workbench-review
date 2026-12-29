import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { buildApp } from '../../src/server/app';
import { COOKIE, DAY, createSession, getUser } from '../../src/server/auth/auth';
import { readConfig } from '../../src/server/infra/config';
import { getDashboard, dayStart } from '../../src/server/modules/dashboard/dashboard-service';
import { migrations, openDatabase } from '../../src/server/db';
import { openStaffReader } from '../../src/server/modules/staff/staff-access';
import { manageFixture, manageNow } from '../helpers/manage-fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'staff-routes-'));
const db = openDatabase(join(dir, 'ledger.sqlite'));
const config = readConfig({ DATA_DIR: dir, SESSION_SECRET: randomBytes(32).toString('hex'), STUCK_HOURS: '4' });
const origin = Date.UTC(2026, 11, 5, 4), minute = 60_000, hour = 60 * minute;
let at = origin;
let app: Awaited<ReturnType<typeof buildApp>>;
const headers = new Map<string, { cookie: string }>();
const errors: { msg: string; viewer: string; target: string }[] = [];
const publicAccountId = 'b30d1c2a-4e70-45b1-90e2-a15812345678';
const device = 'fixture-员工离线机位', safeCopy = '给这条片子补一个实拍镜头';
const topFields = ['now', 'items', 'publishRepeats', 'reviewMarks', 'reviewQueue', 'accounts', 'filterData',
  'hot', 'catalog', 'publishAccounts', 'publishCommentSelection', 'statsAccountIds', 'videoDataAccountIds',
  'todayDrafts', 'todayPublished', 'publishDay', 'stats', 'assignments'].sort();

type StaffList = { items: { userId: string; recent: { type: string; at: number; text: string }[] }[] };

function request(viewer: string | undefined, url: string, extra: Record<string, string> = {}) {
  return app.inject({ url, headers: { ...headers.get(viewer ?? ''), ...extra } });
}
function workspace(viewer: string | undefined, target: string) {
  return request(viewer, '/api/staff/' + target + '/workspace');
}
function video(id: string, owner: string, status: string, submitted = origin - DAY) {
  db.prepare(`INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at)
    VALUES(?,'talk',?,'茶杯',?,?,?,?)`).run(id, owner, safeCopy, status, submitted, submitted);
}
function event(owner: string, videoId: string | null, type: string, time: number, data: object = {}, demo = 0) {
  const id = randomUUID();
  db.prepare(`INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id, id, videoId, owner, type, time, time, JSON.stringify({ video_id: videoId, data }), demo);
}
function queue(id: string, state: string, observed: number, received = observed) {
  db.prepare(`INSERT INTO editing_queue_snapshots(video_id,state,reason,observed_at,received_at,making_since)
    SELECT id,?,'核对记录',?,?,submitted_at FROM videos WHERE id=?`).run(state, observed, received, id);
}

before(async () => {
  let nextPhone = 13900000000;
  const person = db.prepare(`INSERT INTO users(id,name,phone,group_id,role,demo,password_hash,must_change_password,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'',0,?,?)`);
  function add(id: string, role = 'member', group: string | null = 'g1', demo = 0) {
    person.run(id, id, String(++nextPhone), group, role, demo, at, at);
    const session = createSession(db, config, id, 'web', at - 2 * hour);
    headers.set(id, { cookie: COOKIE + '=' + session.token });
  }
  db.transaction(() => {
    add('admin', 'admin', null); add('leader', 'leader'); add('member'); add('team-lead');
    add('other', 'member', 'g2'); add('west-leader', 'leader', 'g2'); add('silent'); add('audit-target');
    // Legacy demo members can share the group ID of real members.
    add('demo-admin', 'admin', null, 1); add('demo-member', 'member', 'g1', 1);
    db.prepare("UPDATE users SET team_lead=1 WHERE id='team-lead'").run();
    const account = db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,'g1')");
    account.run(publicAccountId, '业务编号号', 'member');
    account.run('a', '茶杯一号', 'member'); account.run('b', '茶杯二号', 'member'); account.run('c', '茶杯三号', 'member');
    db.prepare(`INSERT INTO clients(id,user_id,device_id,name,version,last_seen_at) VALUES('fixture-client','member',?,'机位','1.0',?)`)
      .run(device, at - 2 * hour);

    video('ready', 'member', 'ready'); video('import', 'member', 'in_jianying'); video('done', 'member', 'published');
    db.prepare("UPDATE videos SET account_id='a',ready_at=?,cover_path=?,preview_path=? WHERE id='ready'")
      .run(at - hour, '/api/media/' + publicAccountId, 'E:\\本机成片\\样片.mp4');
    db.prepare("UPDATE videos SET account_id='a',imported_at=? WHERE id='import'").run(at - 3 * minute);
    db.prepare("UPDATE videos SET account_id='a',published_at=? WHERE id='done'").run(at - 2 * minute);
    db.prepare(`INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,created_at)
      VALUES('publication','done','a',?,'published',1,?)`).run(at - 2 * minute, at - 2 * minute);
    db.prepare(`INSERT INTO account_stats(id,account_id,video_id,external_id,description,published_at,plays,likes,shares,captured_at,match_method)
      VALUES('stat','a','done','work','茶杯介绍',?,121,10,8,?,'publication')`).run(at - 2 * minute, at - minute);

    for (const time of [at - 6 * DAY, at - 4 * minute]) event('member', 'ready', 'submitted', time);
    event('member', 'import', 'imported', at - 3 * minute);
    event('member', 'done', 'publication_result', at - 2 * minute, { result: 'published', accountId: 'a' });
    for (const result of ['failed', 'scheduled', 'uncertain']) event('member', 'done', 'publication_result', at - minute, { result });
    event('member', 'ready', 'ready', at - minute); event('member', 'ready', 'exported', at - minute);
    event('member', 'ready', 'problem', at - minute, { kind: 'failed' });
    event('member', 'ready', 'submitted', at + 1);
    event('member', 'ready', 'submitted', at, {}, 1);

    for (const id of ['returned', 'failed', 'missing', 'queued', 'stale', 'stale-receipt', 'no-evidence']) video(id, 'team-lead', 'making');
    video('young', 'team-lead', 'making', at - hour);
    queue('failed', 'failed', at - 4 * minute, at - 3 * minute); queue('missing', 'missing', at - 3 * minute);
    queue('queued', 'queued', at); queue('stale', 'failed', at - 3 * hour, at);
    queue('stale-receipt', 'missing', at, at - 3 * hour); queue('young', 'failed', at);
    event('team-lead', 'returned', 'problem', at - 6 * minute, { kind: 'returned', reason: '对不上文案' });
    const read = db.prepare("INSERT INTO account_reads(id,account_id,user_id,captured_at,result,source,demo) VALUES(?,?,?,?,?,'manual',0)");
    for (const id of ['a','b','c']) read.run(randomUUID(), id, 'team-lead', at - 8 * minute, 'ok');
    read.run(randomUUID(), 'a', 'other', at - DAY, 'failed');
    event('other', null, 'submitted', at - 7 * DAY); event('other', null, 'imported', at - 7 * DAY - 1);

    const member = getUser(db, 'member')!;
    const sessionId = db.prepare("SELECT id FROM sessions WHERE user_id='member'").pluck().get();
    const metadata = { label: '审核正常', phoneNumber: member.phone, DEVICE_ID: device, nested: [
      '给同事看', '路径 C:/Users/示例/Videos/样片.mp4', '\\\\文件机\\素材\\样片', '/Users/示例/Movies',
      '%44%3A%5C%E8%8D%89%E7%A8%BF', '~/Movies/剪映', 'com.lveditor.draft/part', 'x'.repeat(43),
      member.phone, Number(member.phone), '备注 ' + device, sessionId,
      { accessToken: '测试字段', session_id: '测试字段', 设备编号: '未登记示例', 登录凭证: '测试字段', chats: ['测试字段'], keep: '业务备注' },
    ], [member.phone]: '动态键也不能带手机号' };
    db.prepare("UPDATE videos SET make_info=? WHERE id='ready'").run(JSON.stringify(metadata));
    db.prepare(`INSERT INTO workspace_publish_drafts VALUES('ready','member',?)`).run(JSON.stringify({
      shortTitle: '茶杯展示', timing: { mode: 'now' }, cart: { url: 'https://example.invalid/p?access_token=测试字段' },
    }));
    db.prepare(`INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo)
      VALUES('sf','ready','member',?,'茶杯特写.mp4',?,'folder',1,?, ?,0)`)
      .run('工作站-' + device, 'C:\\本机目录', JSON.stringify({ folderName: '茶杯素材' }), at);
    db.prepare(`INSERT INTO workspace_publish_repeats(id,video_id,user_id,metadata_json)
      VALUES('repeat','ready','member',?)`).run(JSON.stringify({ repeatNote: '另发一号', localPath: '本机位置' }));
    db.prepare(`INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at)
      VALUES('pending-job','member','pending-request','fixture',0,?)`).run(at - hour);
    db.prepare(`INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,
      description,short_title,ai_label,result,updated_at) VALUES('pending','pending-job','ready','a','unprepared','茶杯',1,'介绍','','','pending',?)`)
      .run(at - hour);
    const chat = db.prepare(`INSERT INTO conversations(id,user_id,source_key,source_product,source_text,source_img,product,state_json,created_at,updated_at)
      VALUES(?,'member',?,'茶杯','内部原文','','茶杯',?,?,?)`);
    for (const [id, hiddenAt] of [['visible', null], ['hidden', at]] as const) {
      chat.run(id, id, JSON.stringify({ cards: [], hiddenAt, draftDays: { [dayStart(at)]: 2 } }), at, at);
    }
    db.prepare(`INSERT INTO assignments(id,video_id,assignee_id,actor_id,note,created_at)
      VALUES('assignment','done','member','leader','下一版补实拍',?)`).run(at);
  })();
  app = await buildApp({ db, config, now: () => at, staticFiles: false,
    logger: { stream: { write(line) { const log = JSON.parse(line); if (log.level >= 50) errors.push(log); } } } });
});

after(async () => {
  await app?.close(); db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('状态墙按环境、组和角色取人，保留没有操作的人', async () => {
  const url = '/api/staff/activity?period=day';
  for (const [actor, expected] of [
    ['admin', ['audit-target','member','other','silent','team-lead']],
    ['leader', ['audit-target','member','silent','team-lead']],
    ['demo-admin', ['demo-member']],
  ] as const) {
    const response = await request(actor, url);
    assert.equal(response.statusCode, 200);
    const rows = response.json<StaffList>().items;
    assert.deepEqual(rows.map(row => row.userId).sort(), [...expected].sort());
    assert.deepEqual(rows.find(row => row.userId === 'silent')?.recent ?? [], []);
  }
  for (const actor of ['member','team-lead']) assert.equal((await request(actor, url)).statusCode, 403);
  assert.equal((await request(undefined, url)).statusCode, 401);
  assert.equal((await request('admin', '/api/staff/activity?period=week')).statusCode, 400);
});

test('近七天合并六种操作，读数归读的人，三条倒序和看板卡住数量一致', async () => {
  const { items } = (await request('admin', '/api/staff/activity')).json<StaffList>();
  const recent = (userId: string) => items.find(row => row.userId === userId)!.recent;
  for (const row of items) {
    assert.ok(row.recent.length <= 3);
    assert.deepEqual(row.recent.map(x => x.at), row.recent.map(x => x.at).sort((a,b) => b-a));
  }
  assert.deepEqual(recent('member'), [
    { type: 'published', at: origin - 2 * minute, text: '发了 1 条到「茶杯一号」' },
    { type: 'imported', at: origin - 3 * minute, text: '导入了 1 条' },
    { type: 'submitted', at: origin - 4 * minute, text: '交了 1 条' },
  ]);
  const dashboard = getDashboard(db, config, getUser(db,'admin')!, origin, 'day');
  const stuck = dashboard.members.find(member => member.id === 'team-lead')!.stuck;
  assert.equal(stuck, 2);
  assert.deepEqual(recent('team-lead'), [
    { type: 'stuck', at: origin - 3 * minute, text: stuck + ' 条待核对' },
    { type: 'returned', at: origin - 6 * minute, text: '被退回：对不上文案' },
    { type: 'read', at: origin - 8 * minute, text: '拿了 3 个号的数据' },
  ]);
  assert.deepEqual(recent('other'), [
    { type: 'read', at: origin - DAY, text: '1 个号没拿到数据' },
    { type: 'submitted', at: origin - 7 * DAY, text: '交了 1 条' },
  ]);
  video('boundary', 'other', 'making', origin - config.stuckHours * hour);
  queue('boundary', 'missing', origin - minute);
  try {
    const atBoundary = (await request('admin', '/api/staff/activity')).json<StaffList>();
    assert.ok(!atBoundary.items.find(row => row.userId === 'other')!.recent.some(x => x.type === 'stuck'));
    at++;
    const pastBoundary = (await request('admin', '/api/staff/activity')).json<StaffList>();
    assert.deepEqual(pastBoundary.items.find(row => row.userId === 'other')!.recent[0], { type: 'stuck', at, text: '1 条待核对' });
  } finally { at = origin; }
});

test('工作台只允许 GET，目标角色、组和演示环境均受限', async () => {
  for (const [actor, target, status] of [
    ['admin','member',200], ['admin','team-lead',200], ['leader','member',200], ['leader','team-lead',200],
    ['leader','other',403], ['leader','admin',403], ['leader','leader',403], ['admin','leader',403],
    ['admin','admin',403], ['admin','demo-member',403], ['leader','demo-member',403],
    ['demo-admin','demo-member',200], ['demo-admin','member',403], ['member','member',403],
    ['team-lead','member',403], [undefined,'member',401], ['admin','absent',404], ['leader','absent',404],
    ['member','absent',403],
  ] as const) assert.equal((await workspace(actor,target)).statusCode, status, String(actor) + ' / ' + target);
  const demo = (await workspace('demo-admin','demo-member')).json();
  assert.deepEqual(demo.hot, []); assert.ok(!demo.catalog.names.includes('茶杯'));
  for (const method of ['HEAD','POST','PATCH','DELETE'] as const) {
    const response = await app.inject({ method, url: '/api/staff/silent/workspace', headers: { ...headers.get('admin'), 'x-haomai-request':'web' } });
    assert.equal(response.statusCode, 404);
  }
  assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action='view_staff_workspace' AND target_id IN ('absent','admin','leader','silent','other')").pluck().get(), 0);
});

function businessState() {
  return {
    sessions: db.prepare('SELECT * FROM sessions ORDER BY id').all(),
    clients: db.prepare('SELECT * FROM clients ORDER BY id').all(),
    online: db.prepare(`SELECT u.id,u.status,max(c.last_seen_at) AS lastSeenAt,
      coalesce(max(c.last_seen_at)>?,0) AS online FROM users u LEFT JOIN clients c ON c.user_id=u.id GROUP BY u.id ORDER BY u.id`)
      .all(at - hour),
    publishItems: db.prepare('SELECT * FROM publish_items ORDER BY id').all(),
    previews: db.prepare('SELECT id,preview_requested_at FROM videos ORDER BY id').all(),
  };
}

test('快照保留工作台业务，逐列核对会话、设备、在线状态、待发布行和预览均未变', async () => {
  const before = businessState();
  for (const row of [...before.sessions,...before.clients] as { last_seen_at: number }[])
    assert.equal(row.last_seen_at, origin - 2 * hour);
  assert.ok((before.previews as { preview_requested_at: number | null }[]).every(row => row.preview_requested_at === null));
  assert.equal(db.prepare("SELECT result FROM publish_items WHERE id='pending'").pluck().get(), 'pending');
  const result = await workspace('leader', 'member');
  assert.equal(result.statusCode, 200);
  assert.match(result.headers['cache-control'] as string, /no-store/);
  const snap = result.json();
  assert.deepEqual(Object.keys(snap).sort(), topFields);
  const rows = new Map<string, any>(snap.items.map((item: any) => [item.id,item]));
  assert.equal(rows.get('ready').st, 'pub'); assert.equal(rows.get('ready').publishStalled, true);
  assert.equal(rows.get('import').st, 'jy'); assert.equal(rows.get('done').st, 'done');
  assert.equal(rows.get('done').plays, '121'); assert.equal(rows.get('ready').script, safeCopy);
  assert.equal(snap.publishRepeats[0].sourceVideoId, 'ready');
  assert.equal(snap.todayPublished, 1); assert.equal(snap.todayDrafts, 2); assert.equal(snap.publishDay.published, 1);
  assert.equal(snap.stats.plays, 121); assert.equal(snap.stats.series.length, 7);
  assert.equal(snap.hot[0].id, 'done'); assert.equal(snap.assignments[0].note, '下一版补实拍');
  assert.equal(snap.publishAccounts.find((account: any) => account.id === 'a').name, '茶杯一号');
  assert.ok(snap.reviewQueue.readyIds.includes('ready'));
  const teamView = (await workspace('admin', 'team-lead')).json();
  const returned = teamView.items.find((item: any) => item.id === 'returned');
  assert.equal(returned.st, 'make'); assert.equal(returned.editingQueueReason, '对不上文案');
  const after = businessState();
  for (const key of Object.keys(before) as (keyof typeof before)[])
    assert.ok(isDeepStrictEqual(after[key], before[key]), key);
  assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action IN ('publish_unstarted_recovered','request_preview')").pluck().get(), 0);
});

test('快照出口递归过滤敏感字段、自由文本、数组和动态键，保留可用的业务值', async () => {
  const result = await workspace('admin', 'member');
  assert.equal(result.statusCode, 200);
  const row = result.json().items.find((item: any) => item.id === 'ready');
  assert.deepEqual(row.makeInfo, { label: '审核正常', nested: ['给同事看',{ keep:'业务备注' }] });
  assert.deepEqual(row.publishDraft, { shortTitle:'茶杯展示', timing:{mode:'now'}, cart:{} });
  assert.ok(result.json().publishAccounts.some((account: any) => account.id === publicAccountId));
  assert.equal(row.coverPath, '/api/media/' + publicAccountId); assert.equal(row.folderName, '茶杯素材');
  assert.equal(row.file, '茶杯特写.mp4');
  for (const key of ['video','fileKey','folderRef']) assert.ok(!Object.hasOwn(row, key));
  for (const literal of [getUser(db,'member')!.phone,device,'测试字段','本机位置','内部原文','本机目录','本机成片','文件机','~/Movies/剪映','Users/示例','%44%3A']) {
    assert.ok(!result.body.includes(literal));
  }
  assert.ok(!result.body.includes(db.prepare("SELECT id FROM sessions WHERE user_id='member'").pluck().get() as string));
});

test('查看和员工自己的轮询缓存独立，已有 ETag 不会代替目标快照', async () => {
  const poll = await request('team-lead', '/api/workspace');
  assert.equal(poll.statusCode, 200);
  const etag = poll.headers.etag as string, expected = poll.json();
  assert.ok(etag);
  const viewerPoll = await request('admin','/api/workspace');
  const viewerTag = viewerPoll.headers.etag as string;
  assert.ok(viewerTag && viewerTag !== etag);
  const staff = await request('admin', '/api/staff/team-lead/workspace', { 'if-none-match': viewerTag });
  assert.equal(staff.statusCode, 200); assert.equal(staff.headers.etag, undefined);
  for (const item of expected.items) {
    delete item.fileKey;
    delete item.folderRef;
  }
  const actual = staff.json();
  for(const id of ['missing','failed']) {
    const row=actual.items.find((v:any)=>v.id===id);
    assert.equal(row.editingQueueState,'stuck');
    assert.equal(row.editingQueueReason,id==='missing'?'队列里找不到这条任务，需要核对交件':'剪辑没做成，需要重新处理');
  }
  for(const id of ['no-evidence','stale','stale-receipt'])assert.equal(actual.items.find((v:any)=>v.id===id).editingQueueState,undefined);
  for (const key of topFields) assert.deepEqual(actual[key], expected[key], key);
  const again = await request('team-lead','/api/workspace', { 'if-none-match': etag });
  assert.equal(again.statusCode, 304); assert.equal(again.headers.etag, etag);
  assert.equal((await request('admin','/api/workspace', { 'if-none-match': viewerTag })).statusCode, 304);
});

test('管理员和组长按查看双方去重，十分钟到期重记，写失败仍 200 且只记一次错误', async () => {
  const count = (id: string) => db.prepare("SELECT count(*) FROM audit_logs WHERE action='view_staff_workspace' AND actor_id=? AND target_id='audit-target'").pluck().get(id);
  try {
    for (const who of ['admin','leader']) {
      assert.equal(count(who), 0);
      assert.equal((await workspace(who,'audit-target')).statusCode, 200);
      assert.equal(count(who), 1);
      const change = db.prepare("SELECT changes_json FROM audit_logs WHERE actor_id=? AND target_id='audit-target'").pluck().get(who) as string;
      assert.deepEqual(JSON.parse(change), { viewer:who, target:'audit-target', role:who });
    }
    at += 10 * minute - 1;
    await Promise.all([workspace('admin','audit-target'), workspace('admin','audit-target')]);
    assert.equal(count('admin'), 1);
    at += 2;
    await Promise.all([workspace('admin','audit-target'), workspace('admin','audit-target')]);
    assert.equal(count('admin'), 2); assert.equal(count('leader'), 1);
    db.exec(`CREATE TEMP TRIGGER refuse_staff_audit BEFORE INSERT ON audit_logs WHEN NEW.action='view_staff_workspace'
      BEGIN SELECT RAISE(FAIL,'synthetic audit fault'); END`);
    const previous = errors.length;
    try {
      assert.equal((await workspace('leader','audit-target')).statusCode, 200);
      assert.equal(count('leader'), 1);
      assert.deepEqual(errors.slice(previous).map(({msg,viewer,target}) => ({msg,viewer,target})), [
        { msg:'查看员工工作台审计写入失败',viewer:'leader',target:'audit-target' },
      ]);
    } finally { db.exec('DROP TRIGGER refuse_staff_audit'); }
    assert.equal((await workspace('leader','audit-target')).statusCode, 200); assert.equal(count('leader'), 2);
  } finally { at = origin; }
});

test('实际读取连接拒绝写入，迁移 102 只追加两个指定顺序的索引', () => {
  const memory = openDatabase(':memory:');
  try {
    for (const main of [db,memory]) {
      const reader = openStaffReader(main);
      try {
        assert.equal(reader.readonly, true); assert.equal(reader.pragma('query_only',{simple:true}), 1);
        assert.throws(() => reader.prepare("INSERT INTO settings VALUES('staff-write-probe','{}',0)").run(),
          (error: any) => error.code === 'SQLITE_READONLY');
        assert.equal(main.prepare("SELECT count(*) FROM settings WHERE key='staff-write-probe'").pluck().get(), 0);
      } finally { reader.close(); }
    }
  } finally { memory.close(); }
  assert.deepEqual(db.prepare('SELECT count(*) n,max(version) version FROM schema_migrations').get(), { n:migrations.length,version:migrations.at(-1)!.version });
  for (const [index,table,columns] of [
    ['account_reads_user_captured','account_reads',['user_id','captured_at']],
    ['nudges_target_created','nudges',['target_id','created_at']],
  ] as const) {
    assert.equal(db.prepare("SELECT tbl_name FROM sqlite_master WHERE type='index' AND name=?").pluck().get(index), table);
    assert.deepEqual((db.pragma('index_info('+index+')') as {name:string}[]).map(row => row.name), columns);
  }
});


// Four existing manageFixture groups hold 200 accounts but only 36 members. Give its
// remaining 14 fixture members activity too, so the 50-person measurement is meaningful.
test('200 个号、50 人的状态墙和四个工作台走本机 HTTP 实测', async t => {
  const root = mkdtempSync(join(tmpdir(), 'staff-scale-'));
  const ledger = openDatabase(join(root, 'scale.sqlite'));
  let server: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    const fixture = ledger.transaction(() => manageFixture(ledger, 4, 50, manageNow))();
    const insertPerson = ledger.prepare(`INSERT INTO users(id,name,phone,group_id,role,demo,password_hash,must_change_password,created_at,updated_at)
      VALUES(?,?,?,?,'member',1,'',0,?,?)`);
    const eventStatement = ledger.prepare(`INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo)
      VALUES(?,?,?,?,?,?,?,?,1)`);
    const videoStatement = ledger.prepare(`INSERT INTO videos(id,line,user_id,product,copy,status,submitted_at,updated_at,demo)
      VALUES(?,'talk',?,'益生菌','夹具文案',?,?,?,1)`);
    ledger.transaction(() => {
      for (let i = 0; i < 14; i++) {
        const id = 'scale-' + i;
        insertPerson.run(id, '压测组员' + i, String(15990000000 + i), fixture.groupIds[i % 4], manageNow, manageNow);
      }
      const people = ledger.prepare("SELECT id,group_id FROM users WHERE demo=1 AND role='member' ORDER BY id").all() as {id:string;group_id:string}[];
      assert.equal(people.length, 50); assert.equal(fixture.accounts.length, 200);
      for (const [i, person] of people.entries()) {
        const ready = randomUUID(), making = randomUUID(), submitted = manageNow - DAY;
        videoStatement.run(ready, person.id, 'ready', submitted, submitted);
        videoStatement.run(making, person.id, 'making', submitted, submitted);
        ledger.prepare("INSERT INTO editing_queue_snapshots(video_id,state,reason,observed_at,received_at,making_since) VALUES(?,?,'队列反馈',?,?,?)")
          .run(making, i % 4 ? 'queued' : 'failed', manageNow-minute, manageNow-minute, submitted);
        for (let day = 0; day < 7; day++) {
          for (let n = 0; n < 12; n++) {
            const id = randomUUID(), when = manageNow - day * DAY - (n + 1) * minute;
            const type = ['submitted','imported','publication_result','problem'][n % 4];
            const data = type === 'publication_result' ? { result: 'published', accountId: fixture.accounts[i] }
              : type === 'problem' ? { kind: 'returned', reason: '补实拍' } : {};
            eventStatement.run(id, id, ready, person.id, type, when, when, JSON.stringify({ video_id: ready, data }));
          }
        }
      }
    })();
    const scaleConfig = readConfig({ DATA_DIR: root, SESSION_SECRET: randomBytes(32).toString('hex') });
    const session = createSession(ledger, scaleConfig, fixture.admin, 'web', manageNow - hour);
    const cookie = COOKIE + '=' + session.token;
    server = await buildApp({ db: ledger, config: scaleConfig, now: () => manageNow, staticFiles: false });
    let address = '';
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        address = await server.listen({ host: '127.0.0.1', port: randomInt(19000,20000) });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || attempt === 19) throw error;
      }
    }
    async function measure(path: string, samples: number, check: (body:any) => void) {
      const durations: number[] = [];
      for (let i = -8; i < samples; i++) {
        const start = performance.now();
        const response = await fetch(address + path, { headers: { cookie } });
        const body = await response.json();
        const duration = performance.now() - start;
        assert.equal(response.status, 200); check(body);
        if (i >= 0) durations.push(duration);
      }
      durations.sort((a,b) => a-b);
      const percentile = (p: number) => Number(durations[Math.ceil(durations.length * p) - 1].toFixed(2));
      return { samples, p50Ms: percentile(.5), p95Ms: percentile(.95) };
    }
    const activity = await measure('/api/staff/activity?period=day', 100, (body: StaffList) => {
      assert.equal(body.items.length, 50);
      assert.ok(body.items.every(person => person.recent.length === 3));
    });
    const workspaces: Record<string, Awaited<ReturnType<typeof measure>>> = {};
    for (const [label, id] of [
      ['一组多号组员', fixture.users.get('g1:苏禾')!], ['二组组员', fixture.users.get('g2:许诺')!],
      ['三组小组长', fixture.users.get('g3:顾川')!], ['四组补入组员','scale-3'],
    ]) workspaces[label] = await measure('/api/staff/' + id + '/workspace', 40, body => {
      assert.ok(body.items.length >= 2); assert.deepEqual(Object.keys(body).sort(), topFields);
    });
    t.diagnostic('员工状态墙 HTTP 耗时 ' + JSON.stringify({ accounts: 200, people: 50, events: 4200, warmups: 8, activity, workspaces }));
  } finally {
    await server?.close(); ledger.close(); rmSync(root, { recursive: true, force: true });
  }
});
