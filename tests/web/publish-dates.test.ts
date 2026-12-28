import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupPublishDates,advanceDateCompletions} from '../../src/web/lib/publish-dates';
import {downloadWorkspaceVideos,downloadFailure} from '../../src/web/features/workspace/workspace-downloads';
import type {HaomaiBridge} from '../../src/web/lib/bridge';
import {CHEER} from '../../src/web/lib/logo-pet-art';

const now=Date.parse('2026-11-17T12:00:00+08:00');
const row=(id:string,day=17,st='pub')=>({id,st,submittedAt:Date.parse('2026-11-'+day+'T10:00:00+08:00'),img:id+'.jpg'});
test('可以发沿用北京交件日期标签：只纳入pub和服务器返回的今天done，三种状态签',()=>{
  const rows=[row('one'),row('two'),row('old',16,'done'),row('draft',15,'jy'),row('making',14,'make')];
  const dates=groupPublishDates(rows,now);
  assert.deepEqual(dates.map(day=>day.key),['2026-11-17','2026-11-16']);assert.equal(dates[0].status.text,'2 条没发');
  assert.equal(dates[1].status.text,'✓ 都发了');assert.equal(dates[1].ids.length,1);assert.equal(dates[0].today,true);
  assert.equal(groupPublishDates(rows,now,{phase:'sending',st:{one:'sending'}})[0].status.text,'正在发 · 还剩 2');
  assert.equal(groupPublishDates([{...row('boundary'),submittedAt:Date.parse('2026-11-16T16:00:00Z')}],now)[0].key,'2026-11-17');
});
test('工作台、发布单和黑卡均用片子状态判断；16、17一起完成记录两天；刷新不重播',()=>{
  for(const source of ['工作台','发布单','黑卡']){
    const items=[row('a',16),row('b',17)];
    const first=advanceDateCompletions({},groupPublishDates(items,now));assert.deepEqual(first.completed,[]);
    const done=groupPublishDates(items.map(item=>({...item,st:'done',source})),now);
    const completed=advanceDateCompletions(first.record,done);assert.deepEqual(completed.completed,['2026-11-16','2026-11-17']);
    assert.deepEqual(advanceDateCompletions(JSON.parse(JSON.stringify(completed.record)),done).completed,[]);
    assert.deepEqual(advanceDateCompletions({},done).completed,[]);
  }
});
test('失败和待确认仍是pub，不庆祝；确认已发或定时的done才完成；删除不能冒充发完',()=>{
  const pending=advanceDateCompletions({},groupPublishDates([row('a'),row('b')],now));
  for(const result of ['failed','uncertain']){
    const dates=groupPublishDates([row('a',17,'done'),{...row('b'),result}],now,{phase:'review',st:{b:result}});
    assert.equal(dates[0].status.text,'1 条没发');assert.deepEqual(advanceDateCompletions(pending.record,dates).completed,[]);
  }
  const confirmed=groupPublishDates([{...row('a',17,'done'),source:'定时'},row('b',17,'done')],now);
  assert.deepEqual(advanceDateCompletions(pending.record,confirmed).completed,['2026-11-17']);
  assert.deepEqual(advanceDateCompletions(pending.record,groupPublishDates([row('a',17,'done')],now)).completed,[]);
});
test('同日新交片重新变为未发，本批完成能再庆祝；次日服务器去掉昨日done，已完夹消失',()=>{
  const first=advanceDateCompletions({},groupPublishDates([row('a')],now));
  const done=advanceDateCompletions(first.record,groupPublishDates([row('a',17,'done')],now));
  const added=advanceDateCompletions(done.record,groupPublishDates([row('a',17,'done'),row('new')],now));
  assert.deepEqual(added.completed,[]);
  assert.deepEqual(advanceDateCompletions(added.record,groupPublishDates([row('a',17,'done'),row('new',17,'done')],now)).completed,['2026-11-17']);
  assert.deepEqual(groupPublishDates([],now+86400000),[]);
  const partially=groupPublishDates([row('remaining',16)],now+86400000);assert.equal(partially[0].ids.length,1);
});
test('文件夹对原片沿用服务器同一个ID：已认出的变done，未认出原片仍pub阻止庆祝',()=>{
  const before=advanceDateCompletions({},groupPublishDates([row('original'),row('unmatched')],now));
  const after=groupPublishDates([row('original',17,'done'),row('unmatched')],now);
  assert.equal(after[0].status.text,'1 条没发');assert.deepEqual(advanceDateCompletions(before.record,after).completed,[]);
});
test('cheer精确8帧，两个脑袋加跳跃均不小于-5',()=>{
  assert.equal(CHEER.length,8);for(const frame of CHEER){assert.ok(frame.dy+frame.hl>=-5);assert.ok(frame.dy+frame.hr>=-5);assert.equal(frame.eyes,'happy');}
});
test('批量下载共用第一次选的目录，逐条成功和失败继续，所有结果保留',async()=>{
  const calls:any[]=[],snapshots:number[]=[],folder={folderRef:'selected',path:'E:/下载'};
  const host={downloadVideos:async(input:any)=>{calls.push(input);const item=input.items[0];return {folder,cancelled:false,results:[{...item,ok:item.videoId!=='draft',path:folder.path+'/a.mp4',code:'FULL_VIDEO_MISSING',reason:'这条只有剪映草稿'}]};}} as unknown as HaomaiBridge;
  const result=await downloadWorkspaceVideos(host,[{id:'video',fileKey:'v',product:'成功'},{id:'draft',fileKey:'d',product:'草稿'},{id:'last',fileKey:'l',product:'继续'}],null,rows=>snapshots.push(rows.length));
  assert.equal(calls[0].folderRef,undefined);assert.equal(calls[1].folderRef,'selected');assert.deepEqual(snapshots,[1,2,3]);
  assert.deepEqual(result.results.map(row=>row.ok),[true,false,true]);assert.equal(result.results[1].reason,'只有剪映草稿');
  assert.equal(result.results[1].retry,false);assert.equal(result.results[1].fix,'导出成片后再下');
});
test('取消第一次目录不造失败标签；旧folderRef重新读共享目录并重试',async()=>{
  const items=[{id:'a',fileKey:'a',product:'A'},{id:'b',fileKey:'b',product:'B'}];let calls=0;
  const cancelled={downloadVideos:async()=>{calls++;return {folder:null,cancelled:true,results:[{ok:false,code:'CANCELLED',reason:'已取消下载'}]};}} as unknown as HaomaiBridge;
  const result=await downloadWorkspaceVideos(cancelled,items,null,()=>{});assert.equal(calls,1);assert.deepEqual(result.results,[]);assert.deepEqual(result.remaining,items);assert.equal(result.stopReason,'cancelled');
  const folder={folderRef:'new',path:'E:/新目录'},seen:string[]=[];
  const stale={downloadFolder:async()=>folder,downloadVideos:async(input:any)=>{seen.push(input.folderRef);return {folder,cancelled:false,results:[seen.length===1?{ok:false,code:'MAKE_DOWNLOAD_FOLDER',reason:'目录换了'}:{ok:true,path:'E:/新目录/A.mp4'}]};}} as unknown as HaomaiBridge;
  assert.equal((await downloadWorkspaceVideos(stale,items.slice(0,1),{folderRef:'old',path:'旧目录'},()=>{})).results[0].ok,true);assert.deepEqual(seen,['old','new']);
});
test('磁盘满立即停整批，保留成功和未下部分；换文件夹只续下剩余',async()=>{
  const items=['a','b','c'].map(id=>({id,fileKey:id,product:id})),calls:string[]=[],folder={folderRef:'old',path:'D:/成片'};
  const host={downloadVideos:async(input:any)=>{const id=input.items[0].videoId;calls.push(id);return {folder,cancelled:false,results:[id==='b'?{ok:false,code:'LOCAL_DISK_FULL'}:{ok:true,path:id}]};}} as unknown as HaomaiBridge;
  const first=await downloadWorkspaceVideos(host,items,folder,()=>{});
  assert.deepEqual(calls,['a','b']);assert.equal(first.stopReason,'full');assert.deepEqual(first.results.map(r=>r.videoId),['a']);assert.deepEqual(first.remaining,items.slice(1));
  const newFolder={folderRef:'new',path:'E:/发布用'},refs:string[]=[];
  host.downloadVideos=async(input:any)=>{refs.push(input.folderRef!);return {folder:newFolder,cancelled:false,results:[{...input.items[0],ok:true,path:'成功'}]};};
  const next=await downloadWorkspaceVideos(host,first.remaining,newFolder,()=>{});
  assert.deepEqual(next.results.map(r=>r.videoId),['b','c']);assert.deepEqual(refs,['new','new']);
});
test('停下等手上的一条完成，不再发下一条；账户切换同样停后续',async()=>{
  const items=['a','b','c'].map(id=>({id,fileKey:id,product:id})),calls:string[]=[],control={stopped:false};
  const host={downloadVideos:async(input:any)=>{calls.push(input.items[0].videoId);return {folder:null,cancelled:false,results:[{ok:true,path:'成功'}]};}} as unknown as HaomaiBridge;
  const first=await downloadWorkspaceVideos(host,items,null,()=>{control.stopped=true;},control);
  assert.deepEqual(calls,['a']);assert.equal(first.stopReason,'stop');assert.equal(first.results.length,1);assert.deepEqual(first.remaining,items.slice(1));
  calls.length=0;host.downloadVideos=async(input:any)=>{calls.push(input.items[0].videoId);return {folder:null,cancelled:false,results:[{...input.items[0],ok:false,code:'ACCOUNT_CHANGED',reason:'账号变了，请重新下载'}]};};
  assert.equal((await downloadWorkspaceVideos(host,items,null,()=>{})).stopReason,'account');assert.deepEqual(calls,['a']);
});
test('甲补：宿主临时读取失败或成片尚未落盘可再下，其他原因不能靠措辞开启再下',()=>{
  assert.deepEqual(downloadFailure('FULL_VIDEO_MISSING'),{reason:'只有剪映草稿',fix:'导出成片后再下',retry:false});
  assert.deepEqual(downloadFailure('LOCAL_VIDEO_MISSING'),{reason:'文件不在了',retry:false});
  for(const reason of ['网络断开了','文件被其他程序占用','本机成片暂时读不了，请检查磁盘连接后再试'])assert.deepEqual(downloadFailure('LOCAL_VIDEO_FAILED',reason),{reason,retry:true});
  assert.deepEqual(downloadFailure('LOCAL_VIDEO_PENDING'),{reason:'成片还没保存到本机',retry:true});
  assert.deepEqual(downloadFailure('LOCAL_VIDEO_PENDING','成片还在往本机下载'),{reason:'成片还在往本机下载',retry:true});
  for(const code of ['LOCAL_FILE_ACCESS','FULL_VIDEO_CHANGED','COPY_CHANGED','VIDEO_MISMATCH','LOCAL_VIDEO_UNAVAILABLE','ACCOUNT_CHANGED','PATH_REQUIRED','DIRECTORY_INVALID','PATH_OUTSIDE','PATH_LINK','CANCELLED','LOCAL_DISK_FULL','MAKE_DOWNLOAD_FOLDER','UNKNOWN','NETWORK_ERROR','FILE_BUSY','']){
    const reason='网络连接或文件占用，需要处理后再试';assert.deepEqual(downloadFailure(code,reason),{reason,retry:false},code);
  }
  assert.deepEqual(downloadFailure('FILE_UNKNOWN'),{reason:'文件不在了',retry:false});
});
