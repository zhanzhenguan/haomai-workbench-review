
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import Fastify from 'fastify';
import {ApiError, DAY, getUser, type UserRow} from '../../src/server/auth/auth';
import {dayStart} from '../../src/server/modules/dashboard/dashboard';
import {openDatabase, type LedgerDatabase} from '../../src/server/db';
import {dashboardPublishDay} from '../../src/server/modules/publish/publish-day';
import register from '../../src/server/modules/publish/publish-calendar-routes';
import {readCalendarDay, readCalendarMonth} from '../../src/server/modules/publish/publish-calendar';
import {openStaffReader} from '../../src/server/modules/staff/staff';

const midnight = Date.parse('2026-12-01T00:00:00+08:00');
const now = midnight + 3600_000;
const counts = ({planned, published, failed}: {planned: number; published: number; failed: number}) => [planned, published, failed];

function fixture(db: LedgerDatabase, groups: number) {
  const user = db.prepare(`INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,created_at,updated_at)
    VALUES(?,?,?,?,?,'',0,0,0)`);
  user.run('admin', '管理员', '00000000000', null, 'admin');
  for (let n = 1; n <= groups; n++) {
    user.run('m'+n, '员工'+n, '1'+String(n).padStart(10,'0'), 'g'+n, 'member');
  }
  user.run('leader', '组长', '00000000001', 'g1', 'leader');
}
function writes(db: LedgerDatabase) {
  return db.prepare('SELECT total_changes()').pluck().get();
}
function insertions(db: LedgerDatabase) {
  const account = db.prepare('INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,?)');
  const job = db.prepare("INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES(?,?,?,'',0,0)");
  const video = db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,updated_at) VALUES(?,'talk',?,'杯子','ready',?,?)");
  const item = db.prepare(`INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_name,is_original,description,short_title,ai_label,result,updated_at)
    VALUES(?,?,?,?,?,?,'杯子',1,'','','',?,?)`);
  const pub = db.prepare(`INSERT INTO publications(id,video_id,account_id,scheduled_at,published_at,result,is_original,client_publication_id,created_at)
    VALUES(?,?,?,?,?,'published',1,?,?)`);
  return {account, job, add(id: string, index: number, account: string, at: number, result: string, published?: number) {
    const owner='m'+index;
    video.run(id, owner, at, at);
    item.run(id, owner, id, account, id, at, result, at);
    if (published !== undefined) pub.run(id, id, account, at, published, id, at);
  }};
}

test('排片日历按北京日期、发布位置去重、组别权限和只读范围返回', async () => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(),'calendar-routes-')),'test.sqlite'));
  const app = Fastify();
  try {
    fixture(db, 2);
    const data = insertions(db);
    for (const group of [1,2]) {
      data.account.run('a'+group, '视频号'+group, 'm'+group, 'g'+group);
      data.job.run('m'+group, 'm'+group, 'm'+group);
    }
    data.add('before', 1, 'a1', midnight - 1, 'scheduled');
    data.add('today', 1, 'a1', midnight, 'scheduled');
    data.add('both', 1, 'a1', midnight, 'scheduled', midnight + 1);
    data.add('later', 2, 'a2', midnight, 'published', now + 1);
    data.add('other-group', 2, 'a2', midnight, 'pending');
    data.add('failed', 2, 'a2', midnight, 'failed');
    data.add('after', 2, 'a2', midnight + 31 * DAY, 'pending');
    const beforeAudit = db.prepare('SELECT count(*) FROM audit_logs').pluck().get();
    const beforeChanges = writes(db);
    const reader = openStaffReader(db);
    try {
      assert.equal(reader.pragma('query_only', {simple:true}), 1);
      assert.throws(() => reader.exec('DELETE FROM publish_items'), {code:'SQLITE_READONLY'});
    } finally {reader.close();}
    app.setErrorHandler((error, _, reply) => reply.code(error instanceof ApiError ? error.status : 500).send({message:error instanceof Error ? error.message : String(error)}));
    await app.register(register, {db, now: () => now, auth: async request => {
      const user = getUser(db, String(request.headers['x-fixture-user']))!;
      request.auth = {user} as typeof request.auth;
    }});
    const monthUrl = '/api/manage/publish-calendar?month=2026-12';
    const dayUrl = '/api/manage/publish-calendar/day?day=2026-12-01';
    const read = (path: string, user = 'admin') => app.inject({url:path,headers:{'x-fixture-user':user}});
    for (const url of [monthUrl, dayUrl]) {
      assert.equal((await read(url,'admin')).statusCode, 200);
      assert.equal((await read(url,'leader')).statusCode, 200);
      assert.equal((await read(url+'&group=g1','leader')).statusCode, 200);
      assert.equal((await read(url+'&group=g2','leader')).statusCode, 403);
      assert.equal((await read(url,'m1')).statusCode, 403);
    }
    const month = (await read(monthUrl)).json<ReturnType<typeof readCalendarMonth>>();
    const days = new Map(month.days.map(day => [day.day, day]));
    assert.equal(month.days[0].day,'2026-11-30');
    assert.equal(month.days.at(-1)?.day,'2027-01-03');
    assert.deepEqual(counts(days.get('2026-11-30')!),[1,0,0]);
    assert.deepEqual(counts(days.get('2026-12-01')!),[3,1,1]);
    assert.deepEqual(counts(days.get('2027-01-01')!),[1,0,0]);
    assert.ok(month.festivals.some(festival => festival.day === '2027-01-01' && festival.name === '元旦'));
    const day = (await read(dayUrl)).json<ReturnType<typeof readCalendarDay>>();
    assert.deepEqual(day.groups.map(group => [group.groupId, ...counts(group)]),[['g1',2,1,0],['g2',1,0,1]]);
    assert.deepEqual(day.groups[0].talents[0].accounts[0],{accountId:'a1',name:'视频号1',planned:2,published:1,failed:0});
    assert.deepEqual((await read(monthUrl+'&group=g2')).json<ReturnType<typeof readCalendarMonth>>().days[1].groups,[{groupId:'g2',planned:1,published:0,failed:1}]);
    assert.deepEqual((await read(dayUrl,'leader')).json<ReturnType<typeof readCalendarDay>>().groups.map(g=>g.groupId),['g1']);
    const members = db.prepare('SELECT u.id,u.name,u.group_id,g.name group_name FROM users u JOIN groups g ON g.id=u.group_id').all() as UserRow[];
    const dashboard = dashboardPublishDay(db, members, true, dayStart(now), now);
    assert.equal(dashboard.planned, days.get('2026-12-01')!.planned);
    assert.equal(dashboard.published, days.get('2026-12-01')!.published);
    assert.equal(writes(db),beforeChanges);
    assert.equal(db.prepare('SELECT count(*) FROM audit_logs').pluck().get(),beforeAudit);
  } finally {await app.close(); db.close();}
});

test('4 组、200 个号、90 天、每号每日 5 条，整月低于 300ms', (t) => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(),'calendar-scale-')),'test.sqlite'));
  try {
    fixture(db, 4);
    const data = insertions(db);
    const start = Date.parse('2026-10-01T00:00:00+08:00');
    db.transaction(() => {
      for (let group=1; group<=4; group++) data.job.run('m'+group,'m'+group,'m'+group);
      for (let account=0; account<200; account++) {
        const group = 1 + account % 4, id = 'a'+account;
        data.account.run(id,id,'m'+group,'g'+group);
        for (let day=0;day<90;day++) for (let item=0;item<5;item++) {
          const at = start + day * DAY + 10_000*item;
          const result = item<3 ? 'published' : item===3 ? 'scheduled' : 'failed';
          data.add(id+'d'+day+'i'+item,group,id,at,result,item<3?at:undefined);
        }
      }
    })();
    const reader = openStaffReader(db);
    try {
      const user = getUser(reader,'admin')!;
      const upper = start + 91 * DAY;
      const monthly = [], daily = [];
      for (let i=0;i<3;i++) {
        let time = performance.now();
        const month = readCalendarMonth(reader,user,'2026-11',undefined,upper);
        monthly.push(performance.now()-time);
        time = performance.now();
        const day = readCalendarDay(reader,user,'2026-11-15',undefined,upper);
        daily.push(performance.now()-time);
        assert.deepEqual(counts(month.days.find(d=>d.day==='2026-11-15')!),[800,600,200]);
        assert.equal(day.groups.flatMap(g=>g.talents.flatMap(t=>t.accounts)).length,200);
      }
      t.diagnostic('月历 '+monthly.map(n=>n.toFixed(1)).join(' / ')+' ms，单日 '+daily.map(n=>n.toFixed(1)).join(' / ')+' ms');
      assert.ok(Math.max(...monthly)<300, '整月超出 300ms');
    } finally {reader.close();}
  } finally {db.close();}
});
