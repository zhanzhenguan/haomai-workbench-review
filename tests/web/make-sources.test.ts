import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeMakeSources} from '../../src/web/features/make/make-sources';

test('流量重发：挑片列表不把旧历史的 repost key 当作另一份本机素材',()=>{
  const sources=mergeMakeSources([{fileKey:'original',filename:'本机.mp4',product:'',copy:'',duration:12}], [
    {fileKey:'repost:old-1',st:'done',id:'old-1',filename:'旧片一.mp4',duration:12},
    {fileKey:'repost:old-2',st:'done',id:'old-2',filename:'旧片二.mp4',duration:12},
    {fileKey:'original',st:'pub',id:'new',filename:'新片.mp4',duration:12},
  ]);
  assert.equal(sources.length,1);assert.equal(sources[0].fileKey,'original');assert.equal(sources[0].videoId,'new');
});
test('体检14：新工作台资料覆盖旧缓存，清空文案也有效，本机可用性和封面保留',()=>{
  const sources=mergeMakeSources([{fileKey:'same',filename:'old.mp4',product:'旧产品',copy:'旧文案',duration:2,missing:true,img:'local-cover'}],
    [{fileKey:'same',filename:'new.mp4',product:'新产品',script:'',duration:8,st:'pub',id:'video',account:'同事'}]);
  assert.equal(sources.length,1);assert.equal(sources[0].product,'新产品');assert.equal(sources[0].copy,'');
  assert.equal(sources[0].filename,'new.mp4');assert.equal(sources[0].duration,8);assert.equal(sources[0].missing,true);assert.equal(sources[0].img,'local-cover');
});
test('11-10 挑片：时长读工作台的 dur，读不到就不写 1:00；封面用原地址带登录去读',()=>{
  const [local,known,unknown]=mergeMakeSources([{fileKey:'measured',filename:'本机.mp4',product:'产品',copy:'',duration:12.6}],[
    {fileKey:'short',st:'pub',id:'v1',product:'诺特兰德维B',dur:'0:13',img:'blob:resolved',coverSource:'/api/videos/v1/cover'},
    {fileKey:'blank',st:'done',id:'v2',product:'益生菌',dur:'',img:''},
    {fileKey:'measured',st:'pub',id:'v3',product:'产品',dur:'1:30'}]);
  assert.equal(known.duration,13);assert.equal(known.durationUnknown,false);assert.equal(known.img,'/api/videos/v1/cover');
  assert.equal(unknown.durationUnknown,true);assert.equal(unknown.published,true);
  assert.equal(local.duration,12.6,'本机量过的时长优先');assert.equal(local.durationUnknown,false);
});
