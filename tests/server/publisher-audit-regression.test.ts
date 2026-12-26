import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { openDatabase } from '../../src/server/db';
import { getUser } from '../../src/server/auth/auth';
import { beginPublishAttempt, failUnstarted, preparePublish, recoverNeverPrepared, recoverPublishAttempt } from '../../src/server/modules/publish/publish-start';
import { canConfirmAbsent, confirmAbsent, publicationAutoCheck, reviewWindow } from '../../src/server/modules/publish/publication-review';
import {publishScheduleProblem,publishScheduleRange} from '../../src/shared/publish-schedule';

const stamp = Date.parse('2026-11-19T10:00:00+08:00'), minute = 60_000;
function fixture(t: TestContext, schedules: (number | null)[]) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const userId = randomUUID(), account = randomUUID(), job = randomUUID();
  db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,?,'g1','member','',0,1,?,?)")
    .run(userId, '离线测试成员', '13800000000', stamp, stamp);
  const user = getUser(db, userId)!;
  db.prepare("INSERT INTO accounts(id,name,user_id,group_id,demo) VALUES(?,'离线测试号',?,'g1',1)").run(account, userId);
  db.prepare("INSERT INTO publish_jobs VALUES (?,?,?,?,0,?,1)").run(job, userId, randomUUID(), 'fixture', stamp);
  const items = schedules.map(scheduledAt => {
    const id = randomUUID(), video = randomUUID(), publication = randomUUID();
    db.prepare("INSERT INTO videos(id,line,user_id,account_id,product,status,submitted_at,updated_at,demo) VALUES(?,'talk',?,?,'合成产品','ready',?,?,1)")
      .run(video, userId, account, stamp, stamp);
    db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_name,is_original,description,short_title,ai_label,updated_at,demo) VALUES(?,?,?,?,?,?,'',0,'合成文案','','无需标注',?,1)")
      .run(id, job, video, account, publication, scheduledAt, stamp);
    return {id, video, publication};
  });
  const row = ({id}: typeof items[number]) => db.prepare('SELECT * FROM publish_items WHERE id=?').get(id) as any;
  return {db, user, job, items, row};
}

test('同设备按原编号取回准备结果，也能安全放回没有本机许可的旧行', t => {
  const f = fixture(t, [null]);
  const [item] = f.items;
  const attempt={attemptId:randomUUID(),deviceId:'audit-device'};
  beginPublishAttempt(f.db,f.user,f.job,attempt,stamp);
  preparePublish(f.db,f.user,f.job,item.id,attempt.deviceId,stamp,attempt.attemptId);
  assert.deepEqual(preparePublish(f.db,f.user,f.job,item.id,attempt.deviceId,stamp+500,attempt.attemptId),{ok:true});
  assert.equal(f.db.prepare("SELECT count(*) FROM audit_logs WHERE action='publish_prepared' AND target_id=?").pluck().get(item.publication),1);
  assert.throws(()=>preparePublish(f.db,f.user,f.job,item.id,'other-device',stamp+500,attempt.attemptId),(error:any)=>error.code==='PUBLISHER_RUNNING');
  recoverNeverPrepared(f.db, f.user, stamp + 11 * minute);
  assert.equal(f.row(item).result, 'pending');
  const outcome = failUnstarted(f.db, f.user, [item.publication], '本机没拿到准备回复', stamp + 12 * minute);
  assert.equal(outcome.failed.length, 0);
  assert.equal(outcome.uncertain.length, 0);
  assert.equal(f.row(item).result,'pending');
  assert.equal(recoverPublishAttempt(f.db,f.user,f.job,attempt,[item.publication],'没开始',stamp+13*minute).failed.length,1);
  assert.deepEqual(recoverPublishAttempt(f.db,f.user,f.job,attempt,[item.publication],'重试恢复',stamp+13*minute+1).failed,
    [{publicationId:item.publication,videoId:item.video,message:'没开始'}]);
  assert.equal(f.row(item).not_started,1);
  assert.throws(()=>preparePublish(f.db,f.user,f.job,item.id,attempt.deviceId,stamp+14*minute,attempt.attemptId),(error:any)=>error.code==='PUBLISH_NOT_PENDING');
});

test('重复请求、旧恢复和后台恢复都不影响当前发布单的后续行', t => {
  const f = fixture(t, [null, null]);
  const [first, second] = f.items;
  const attempt={attemptId:randomUUID(),deviceId:'audit-device'};
  beginPublishAttempt(f.db,f.user,f.job,attempt,stamp);
  assert.throws(()=>recoverPublishAttempt(f.db,f.user,f.job,{...attempt,attemptId:randomUUID()},[second.publication],'本机正忙',stamp+500),(error:any)=>error.code==='PUBLISHER_RUNNING');
  assert.throws(()=>preparePublish(f.db,f.user,f.job,first.id,attempt.deviceId,stamp+500),(error:any)=>error.code==='PUBLISHER_RUNNING');
  const outcome=failUnstarted(f.db,f.user,[first.publication,second.publication],'本机正忙',stamp+500);
  assert.deepEqual(outcome,{failed:[],uncertain:[]});
  preparePublish(f.db,f.user,f.job,first.id,attempt.deviceId,stamp,attempt.attemptId);
  recoverNeverPrepared(f.db,f.user,stamp+11*minute);
  assert.deepEqual(preparePublish(f.db,f.user,f.job,second.id,attempt.deviceId,stamp+12*minute,attempt.attemptId),{ok:true});
});

test('已定时八天的片从到点起算核对期限，核对范围仍覆盖提交和到点', t => {
  const at = stamp + 8 * 86_400_000;
  const f = fixture(t, [at]);
  const [item] = f.items;
  f.db.prepare("UPDATE publish_items SET result='scheduled' WHERE id=?").run(item.id);
  const row=f.row(item);
  assert.equal(publicationAutoCheck(f.db,row,at-1).autoCheck,false);
  assert.equal(publicationAutoCheck(f.db,row,at+minute).autoCheck,true);
  assert.equal(publicationAutoCheck(f.db,row,at+7*86_400_000).autoCheck,true);
  assert.match(publicationAutoCheck(f.db,row,at+7*86_400_000+1).autoCheckReason,/超过 7 天/);
  assert.deepEqual(reviewWindow(f.db,row,at+minute),{windowFrom:stamp-minute,windowTo:at+minute,sentAt:stamp});
  assert.equal(publicationAutoCheck(f.db,{...row,result:'uncertain'},at+minute).autoCheck,true);
  assert.equal(publicationAutoCheck(f.db,{...row,result:'uncertain'},at-1).autoCheck,false);
});

test('回执不明的定时片等到原定时间才可确认未发，旧宿主也受时间限制', t => {
  const scheduledAt = stamp + 2 * 86_400_000;
  const f = fixture(t, [scheduledAt]);
  const [item] = f.items;
  f.db.prepare("UPDATE publish_items SET result='uncertain' WHERE id=?").run(item.id);
  assert.equal(canConfirmAbsent(f.db, f.row(item), stamp + 59 * minute), false);
  const early = stamp + 61 * minute;
  assert.ok(early < scheduledAt);
  assert.equal(canConfirmAbsent(f.db, f.row(item), early), false);
  for(const legacy of [false,true])assert.throws(()=>confirmAbsent(f.db,f.user,f.row(item),scheduledAt-1,legacy),(error:any)=>error.code==='CAPTURE_REQUIRED');
  assert.equal(canConfirmAbsent(f.db,f.row(item),scheduledAt),true);
  confirmAbsent(f.db,f.user,f.row(item),scheduledAt);
  assert.equal(f.row(item).not_started, 1);
  assert.equal(f.row(item).result, 'failed');
});

test('定时边界按北京时间和分钟，月底可顺延到下月',()=>{
  const at=Date.parse('2026-11-30T23:57:01+08:00');
  assert.equal(publishScheduleProblem(at+59_999,at)?.code,'PAST_SCHEDULE');
  assert.equal(publishScheduleProblem(at+60_000,at),undefined);
  assert.equal(publishScheduleProblem(Date.parse('2026-12-01T00:00:00+08:00'),at),undefined);
  assert.deepEqual(publishScheduleRange(at),{firstDate:'2026-11-30',firstTime:'23:59'});
  assert.equal(publishScheduleRange(at+60_000).firstDate,'2026-12-01');
});
