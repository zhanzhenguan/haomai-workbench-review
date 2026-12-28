import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {MakeVersion} from '../../src/shared/editing/make';
import {groupDedupDates} from '../../src/web/features/make/dedup-dates';
import {legacyDownloadSuccesses,legacyDownloadSummary} from '../../src/web/features/make/make-download-results';

function row(id: string, patch: Partial<MakeVersion> = {}): MakeVersion {
  return {
    id,jobId:id,line:'dedup',mode:'dedup',sources:[],version:1,decoration:'1',status:'done',
    percent:100,message:'好了',createdAt:Date.parse('2026-11-17T15:59:00Z'),fileKey:id,product:id,copy:'',...patch,
  };
}

test('去重按北京时间的做好或交给去重日期分夹，旧记录用创建时间',()=>{
  const afterMidnight=Date.parse('2026-11-17T16:01:00Z');
  const dates=groupDedupDates([
    row('finished',{completedAt:afterMidnight}),row('old'),row('failed',{status:'failed',completedAt:afterMidnight}),
    row('working',{status:'rendering',completedAt:afterMidnight}),
  ],'2026-11-18');
  assert.deepEqual(dates.map(({date})=>[date.key,date.today,date.ids,date.pills?.map(pill=>pill.text)]),[
    ['2026-11-18',true,['finished'],['1 份好了']],
    ['2026-11-17',false,['old','failed','working'],['1 份好了','正在做 1','没做成 1']],
  ]);
  assert.deepEqual(dates[1].date.pendingIds,['old']);
});

test('旧宿主按目标目录确认成功，陈旧路径和不确定的行不冒充这批结果',()=>{
  const good='D:\\成片\\11.18\\成功', reused='d:/成片/11.18/原有', old='D:\\成片\\11.17\\过期';
  const before=[row('good'),row('reused',{downloadedTo:reused}),row('expired',{downloadedTo:old})];
  const target='D:\\成片\\11.18';
  const after=[{...before[0],downloadedTo:good},...before.slice(1)];
  assert.deepEqual(legacyDownloadSuccesses(before,after,target,2).map(item=>item.videoId),['good','reused']);
  assert.deepEqual(legacyDownloadSuccesses(before,after,target,1).map(item=>item.videoId),['good']);
  assert.deepEqual(legacyDownloadSuccesses(before,after,target,0),[]);
  const message='2 条下好了，1 条成品找不到（原片过期了，重新做一份）';
  assert.deepEqual(legacyDownloadSummary(new Error(message)),{message,good:2});
  assert.equal(legacyDownloadSummary(new Error('成品找不到了，连好成品所在的盘后再试一次')),null);
});
