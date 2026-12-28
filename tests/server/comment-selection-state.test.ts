import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commentSelectionMessage,commentSelectionTime,type CommentSelectionRow} from '../../src/shared/publish/comment-selection';
import {localSelection,selectionForFilm,selectionProblems} from '../../src/web/features/publish/comment-selection-state';
import {migrations,openDatabase} from '../../src/server/db';
import {getUser} from '../../src/server/auth/auth';
import {calculateVideoData} from '../../src/server/modules/video/video-service';
import {videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';

const row=(extra:Partial<CommentSelectionRow>={}):CommentSelectionRow=>({publicationId:'p',videoId:'v',name:'片子',account:'号',accountId:'a',externalId:'e',status:'waiting',...extra});
test('short state copy, Beijing times, running and unknown time fallbacks',()=>{
  // 固定“现在”在同一天，免得过了 11-05 就多出日期
  const sameDay=Date.parse('2026-11-05T12:00:00+08:00');
  assert.equal(commentSelectionMessage(row({status:'opened'})),'精选已开');
  assert.equal(commentSelectionMessage(row({status:'scheduled',scheduledAt:Date.parse('2026-11-05T16:00:00+08:00')}),sameDay),'16:00 发出后自动开精选');
  assert.equal(commentSelectionMessage(row({status:'scheduled'})),'发出后自动开精选');
  assert.equal(commentSelectionMessage(row({dueAt:Date.parse('2026-11-05T16:10:00+08:00')}),sameDay),'16:10 自动开精选');
  assert.equal(commentSelectionMessage(row()),'稍后自动开精选');
  for(const [reason,text] of Object.entries({login:'登录掉了，扫码后自动开精选',identityPending:'好麦稍后自动开精选',missing:'视频还在审核，好麦稍后自动开',closed:'没开成：评论关着，先去视频号打开',mismatch:'没开成：视频号页面对不上',unsupported:'这个号没有精选评论功能'}))assert.equal(commentSelectionMessage(row({status:['closed','mismatch','unsupported'].includes(reason)?'failed':'waiting',reason:reason as any})),text);
  assert.equal(commentSelectionMessage(row({running:true})),'正在开精选…');
});

for(const [reason,text] of [
  ['missing','没开成：视频号上没找到这条'],
  ['identityPending','没开成：没认出是哪条视频'],
  ['login','登录掉了，扫码后自动开精选'],
] as const)test(`failed ${reason} copy reflects whether automatic retry remains`,()=>{
  assert.equal(commentSelectionMessage(row({status:'failed',reason})),text);
});

test('scheduled times include the Beijing date outside today',()=>{
  const today=Date.parse('2026-10-30T23:30:00+08:00'),tomorrow=Date.parse('2026-10-31T10:00:00+08:00');
  assert.equal(commentSelectionTime(Date.parse('2026-10-30T10:00:00+08:00'),today),'10:00');
  assert.equal(commentSelectionTime(tomorrow,today),'10/31 10:00');
  assert.equal(commentSelectionMessage(row({status:'scheduled',scheduledAt:tomorrow}),today),'10/31 10:00 发出后自动开精选');
});
test('matching uses account plus external id first, then stable video id; server open overrides failures',()=>{
  const film={id:'f',accountId:'a',externalId:'new',videoId:'v'};
  const fallback=row({externalId:'old'}),exact=row({videoId:'other',externalId:'new',publicationId:'exact'});
  assert.equal(localSelection(film,[row({accountId:'other',externalId:'new'}),fallback,exact]),exact);
  assert.equal(localSelection(film,[fallback]),fallback);
  assert.equal(localSelection(film,[row({accountId:undefined})]),undefined);
  assert.equal(selectionForFilm({...film,commentSelectionOpen:true},[row({status:'failed'})])?.status,'opened');
  assert.deepEqual(selectionProblems([row({status:'failed',reason:'unsupported'}),row({status:'scheduled'}),row({status:'waiting',reason:'missing'})],[]),[]);
  assert.equal(selectionProblems([fallback],[]).length,0);
  assert.equal(selectionProblems([row({status:'waiting',reason:'login'})],[]).length,1);
});
test('server flags: 2144 false, 2148 true, latest account/work snapshot wins, absent field stays absent',()=>{
  const db=openDatabase(':memory:');
  try{
    const fixture=videoFixture(db,'test-hash',now),owner=getUser(db,fixture.ids.member)!;
    const films=calculateVideoData(db,[owner],now).films;
    const [first,second,third]=films;
    assert.ok(third);
    const insert=db.prepare('INSERT INTO account_work_flags(account_id,external_id,captured_at,raw_flags_json,demo) VALUES (?,?,?,?,0)');
    insert.run(first.accountId,first.externalId,now-2,JSON.stringify({flag:2144}));
    insert.run(second.accountId,second.externalId,now-2,JSON.stringify({flag:2148}));
    let result=calculateVideoData(db,[owner],now).films;
    assert.equal(result.find(f=>f.id===first.id)?.commentSelectionOpen,false);
    assert.equal(result.find(f=>f.id===second.id)?.commentSelectionOpen,true);
    assert.equal(Object.hasOwn(result.find(f=>f.id===third.id)!,'commentSelectionOpen'),false);
    insert.run(first.accountId,first.externalId,now-1,JSON.stringify({flag:2148}));
    insert.run(second.accountId,second.externalId,now-1,JSON.stringify({flag:2144}));
    insert.run(first.accountId,first.externalId,now+1,JSON.stringify({flag:2144}));
    result=calculateVideoData(db,[owner],now).films;
    assert.equal(result.find(f=>f.id===first.id)?.commentSelectionOpen,true);
    assert.equal(result.find(f=>f.id===second.id)?.commentSelectionOpen,false);
    assert.ok(migrations.at(-1)!.version >= 107);
    assert.equal(db.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get(),migrations.at(-1)!.version);
  }finally{db.close();}
});
