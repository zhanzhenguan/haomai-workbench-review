import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {migrations,openDatabase} from '../../src/server/db';
import {buildApp} from '../../src/server/app';
import {readConfig,type Config,type WorkflowStorage} from '../../src/server/infra/config';
import {COOKIE,createSession,digest} from '../../src/server/auth/auth';
import {createEditingAgentKey} from '../../src/server/modules/editing/editing-agent';
import {signCos} from '../../src/server/modules/video/video-preview-storage';
import {headWorkflowObject,newWorkflowKey,signWorkflowCos,signWorkflowPlay,signWorkflowUpload,workflowKeyKind,workflowReviewEnabled} from '../../src/server/modules/review/review-workflow-cos';
import {clipTime} from '../../src/shared/editing/workflow-review';
import {fakeVideoCos,fixtureMp4} from '../helpers/video-preview-fake-cos.js';

const secret=randomUUID()+randomUUID(),MB=1024*1024;
const workflowEnv={WORKFLOW_COS_ENABLED:'1',WORKFLOW_COS_GROUPS:'g1,g2,demo-g1',WORKFLOW_COS_BUCKET:'demo-workflow-1250000000',
 WORKFLOW_COS_REGION:'ap-nanjing',WORKFLOW_COS_SECRET_ID:'fixture-id',WORKFLOW_COS_SECRET_KEY:'fixture-key'};
const env=(extra:Record<string,string>={})=>readConfig({SESSION_SECRET:secret,COOKIE_SECURE:'false',...extra});
type Who='admin'|'leader'|'member'|'mate'|'lead'|'other'|'g3'|'demo';
let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,cos:Awaited<ReturnType<typeof fakeVideoCos>>,config:Config,clock:number;
let headers:Record<string,Record<string,string>>,ids:Record<string,string>;

const call=(method:string,path:string,payload?:any,who:string='member')=>app.inject({method:method as any,url:'/api/'+path,headers:headers[who],payload});
const ok=async(method:string,path:string,payload?:any,who:string='member')=>{const r=await call(method,path,payload,who);assert.equal(r.statusCode,200,path+': '+r.body.replace(/https?:[^" ]+/g,'<url>'));return r.json();};
const refused=async(status:number,code:string,method:string,path:string,payload?:any,who:string='member')=>{
 const r=await call(method,path,payload,who);assert.equal(r.statusCode,status,`${who} ${method} ${path}: ${r.body}`);assert.equal(r.json().code,code);return r.json();
};
const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
const upload=async(kind:'preview'|'final',data=fixtureMp4(randomUUID()),who='worker',extra:object={})=>{
 const ticket=await ok('POST','editing/cloud-delivery/upload-prepare',{groupId:'g1',kind,bytes:data.length,sha256:sha(data),...extra},who);
 const put=await fetch(ticket.url,{method:ticket.method,headers:ticket.headers,body:new Uint8Array(data)});assert.equal(put.status,200);return ticket;
};
const deliver=async(taskId:string,extra:Record<string,any>={},who='worker')=>{
 const preview=await upload('preview',undefined,who,extra.groupId?{groupId:extra.groupId}:{});
 return ok('POST','editing/cloud-delivery/register',{groupId:'g1',previewKey:preview.key,taskId,title:'叶黄素软糖 第一条',talent:'林夏',durationSec:62.4,...extra},who);
};
const video=(owner:string,taskId:string,status='ready')=>{
 const id=randomUUID();
 db.prepare("INSERT INTO videos(id,line,user_id,product,status,submitted_at,ready_at,updated_at) VALUES(?,'talk',?,'夹具',?,?,?,?)").run(id,ids[owner],status,clock,clock,clock);
 db.prepare("INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at) VALUES(?,?,?,?,'a.mp4','a','submit',?,?)").run(randomUUID(),id,ids[owner],id,JSON.stringify({taskId}),clock);
 return id;
};
const start=async(settings:Record<string,string>)=>{
 await app?.close();
 config=env(settings);
 if(config.workflowStorage)config.workflowStorage.cosOrigin=cos.origin;
 app=await buildApp({db,config,now:()=>clock,staticFiles:false});
};

beforeEach(async()=>{
 clock=Date.parse('2026-12-23T10:00:00+08:00');db=openDatabase(':memory:');cos=await fakeVideoCos();headers={};ids={};
 config=env(workflowEnv);
 db.prepare("INSERT INTO groups(id,name,demo,created_at) VALUES('demo-g1','演示组',1,?)").run(clock);
 const people:[Who,string,string|null,number][]=[['admin','admin',null,0],['leader','leader','g1',0],['lead','member','g1',0],['member','member','g1',0],['mate','member','g1',0],['other','leader','g2',0],['g3','leader','g3',0],['demo','admin',null,1]];
 for(const [i,[name,role,group,demo]] of people.entries()){
  const id=ids[name]=randomUUID();
  db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,?,?,?,'fixture',0,?,?,?)").run(id,name,'1390000000'+i,group,role,demo,clock,clock);
  const s=createSession(db,config,id,'web',clock);headers[name]={cookie:`${COOKIE}=${s.token}`,'x-haomai-csrf':s.csrfToken,'x-haomai-request':'web'};
 }
 db.prepare('UPDATE users SET team_lead=1 WHERE id=?').run(ids.lead);
 db.prepare('UPDATE users SET team_lead_id=? WHERE id=?').run(ids.lead,ids.mate);
 for(const [name,groups,demo] of [['worker',['g1'],0],['multi',['g1','g2'],0],['worker3',['g3'],0],['demoWorker',['demo-g1'],1]] as const){
  const key=randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO editing_queue_readers(id,name,key_hash,created_by,demo,created_at,group_ids) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),name,digest(config,key),ids[demo?'demo':'admin'],demo,clock,JSON.stringify(groups));
  headers[name]={authorization:'Bearer '+key};
 }
 await start(workflowEnv);
});
afterEach(async()=>{await app.close();await cos.close();db.close();app=undefined as any;});

test('配置：默认关闭、地域不写死、填错保持关闭并点名字段、绝不影响 VIDEO_COS_*',()=>{
 for(const extra of [{},{...workflowEnv,WORKFLOW_COS_ENABLED:'0'},{...workflowEnv,WORKFLOW_COS_ENABLED:'true'},{...workflowEnv,WORKFLOW_COS_ENABLED:''}]){
  const c=env(extra);assert.equal(c.workflowStorage,undefined);assert.equal(c.workflowStorageProblem,undefined);
 }
 const c=env(workflowEnv);
 assert.deepEqual(c.workflowStorage,{bucket:'demo-workflow-1250000000',region:'ap-nanjing',cosOrigin:'https://demo-workflow-1250000000.cos.ap-nanjing.myqcloud.com',
  secretId:'fixture-id',secretKey:'fixture-key',groups:['g1','g2','demo-g1']} satisfies WorkflowStorage);
 for(const region of ['ap-guangzhou','ap-shanghai-fsi','ap-beijing-1','na-siliconvalley','eu-frankfurt'])assert.ok(env({...workflowEnv,WORKFLOW_COS_REGION:region}).workflowStorage,region);
 for(const [key,value] of [['WORKFLOW_COS_REGION','nanjing'],['WORKFLOW_COS_REGION','ap-nanjing.evil.com/'],['WORKFLOW_COS_REGION',''],['WORKFLOW_COS_BUCKET','haomai'],['WORKFLOW_COS_BUCKET','a/b-1250000000'],
  ['WORKFLOW_COS_SECRET_ID',' '],['WORKFLOW_COS_SECRET_KEY',''],['WORKFLOW_COS_GROUPS','g1,二组'],['WORKFLOW_COS_CDN_ORIGIN','https://cdn.example.com']]){
  const bad=env({...workflowEnv,[key]:value});assert.equal(bad.workflowStorage,undefined,key+'='+value);
  assert.match(bad.workflowStorageProblem!,new RegExp(key));assert.ok(!bad.workflowStorageProblem!.includes('fixture-key'),'提示里不能带出钥匙');
 }
 assert.match(env({...workflowEnv,WORKFLOW_COS_CDN_ORIGIN:'http://cdn.example.com',WORKFLOW_COS_CDN_KEY:'k'}).workflowStorageProblem!,/https/);
 assert.equal(env({...workflowEnv,WORKFLOW_COS_CDN_ORIGIN:'https://cdn.example.com',WORKFLOW_COS_CDN_KEY:'k'}).workflowStorage!.cdnOrigin,'https://cdn.example.com');
 // 组名单空着＝谁也不开放
 const none=env({...workflowEnv,WORKFLOW_COS_GROUPS:''});assert.deepEqual(none.workflowStorage!.groups,[]);
 assert.equal(workflowReviewEnabled(none,{role:'admin',group_id:null}),false);assert.equal(workflowReviewEnabled(none,{role:'leader',group_id:'g1'}),false);
 const all=env({...workflowEnv,WORKFLOW_COS_GROUPS:'*'});assert.equal(workflowReviewEnabled(all,{role:'member',group_id:'g4'}),true);assert.equal(workflowReviewEnabled(all,{role:'admin',group_id:null}),true);
 // 旧桶：不管新桶怎么配，读出来都和原来一样
 const video={VIDEO_COS_SECRET_ID:'old-id',VIDEO_COS_SECRET_KEY:'old-key',VIDEO_COS_BUCKET:'demo-video-1250000000',VIDEO_COS_REGION:'ap-guangzhou',VIDEO_CDN_ORIGIN:'https://video.example.com',VIDEO_CDN_SIGN_KEY:'old-cdn'};
 const plain=env(video).videoStorage;assert.ok(plain);
 for(const extra of [workflowEnv,{...workflowEnv,WORKFLOW_COS_REGION:'x'},{...workflowEnv,WORKFLOW_COS_ENABLED:'0'}])assert.deepEqual(env({...video,...extra}).videoStorage,plain);
 assert.equal(env({...video,VIDEO_COS_REGION:'bad region!',...workflowEnv}).videoStorage,undefined,'旧桶地域非法仍被拒');
});

test('对象名只认三个前缀；签名和现有算法逐字一致；上传最长 1 小时、播放 30 分钟、大小分类型封顶',async()=>{
 const storage=env(workflowEnv).workflowStorage!,now=clock;
 for(const kind of ['raw','final','preview'] as const){const key=newWorkflowKey(kind,'g2',now);assert.match(key,new RegExp(`^${kind}/g2/202612/[0-9a-f-]{36}\\.mp4$`));assert.equal(workflowKeyKind(key),kind);}
 assert.match(newWorkflowKey('raw','二组/../x',now),/^raw\/x[0-9a-f]{12}\/202612\//,'组编号不规矩时用摘要，不拼进路径');
 for(const bad of ['','a.mp4','raw','raw/','/raw/a.mp4','raw//a.mp4','raw/../final/a.mp4','raw/a/..','raw/a..b.mp4','other/a.mp4','raw\\a.mp4','raw/a b.mp4','raw/成片.mp4','raw/a.mp4\n','raw/%2e%2e/a','C:/raw/a.mp4','https://x/raw/a.mp4','RAW/a.mp4','raw/.hidden','raw/'+'a'.repeat(101),'raw/a/b/c/d/e/f.mp4',null,5]){
  assert.equal(workflowKeyKind(bad),undefined,String(bad));
  if(typeof bad==='string')for(const run of [()=>signWorkflowPlay(storage,bad,now),()=>signWorkflowUpload(storage,bad,now,10),()=>signWorkflowCos(storage,'HEAD',bad,now,{until:now+1000})])assert.throws(run,/对象名不合规/);
 }
 const key='preview/g2/202612/a.mp4',old={cosOrigin:storage.cosOrigin,secretId:storage.secretId,secretKey:storage.secretKey,cdnOrigin:'',cdnKey:''};
 assert.deepEqual(signWorkflowCos(storage,'PUT',key,now,{until:now+3600_000,bytes:123,mime:'video/mp4'}),signCos(old,'PUT',key,now,123,'video/mp4',undefined,now+3600_000));
 assert.deepEqual(signWorkflowCos(storage,'GET',key,now,{until:now+1800_000}),signCos(old,'GET',key,now,undefined,undefined,undefined,now+1800_000));
 assert.deepEqual(signWorkflowCos(storage,'HEAD',key,now,{until:now+60_000}),signCos(old,'HEAD',key,now,undefined,undefined,undefined,now+60_000));
 const put=signWorkflowUpload(storage,key,now,50*MB,9*3600_000);
 assert.equal(put.expiresAt,now+3600_000);assert.deepEqual(put.headers,{'content-type':'video/mp4','content-length':String(50*MB)});
 assert.equal(new URL(put.url).searchParams.get('q-header-list'),'content-length;content-type;host');
 assert.throws(()=>signWorkflowUpload(storage,key,now,50*MB+1),/超限/);
 signWorkflowUpload(storage,'final/g2/202612/a.mp4',now,1024*MB);signWorkflowUpload(storage,'raw/g2/202612/a.mp4',now,1024*MB);
 for(const bytes of [1024*MB+1,0,-1,1.5,NaN])assert.throws(()=>signWorkflowUpload(storage,'final/g2/202612/a.mp4',now,bytes),/超限/);
 const play=signWorkflowPlay(storage,key,now,86_400_000);assert.equal(play.expiresAt,now+30*60_000);
 assert.equal(new URL(play.url).searchParams.get('q-sign-time'),`${now/1000-60};${now/1000+1800}`);
 const cdn=signWorkflowPlay({...storage,cdnOrigin:'https://cdn.example.com',cdnKey:'k'},key,now),t=(now+30*60_000)/1000;
 assert.equal(cdn.url,`https://cdn.example.com/${key}?t=${t}&sign=${createHash('md5').update('k/'+key+t).digest('hex')}`);
 const head=(status:number,h:Record<string,string>={})=>headWorkflowObject(storage,key,now,{bytes:9},(async()=>new Response(null,{status,headers:h})) as any);
 assert.equal(await head(200,{'content-length':'9','content-type':'video/mp4'}),'ok');
 assert.equal(await head(200,{'content-length':'8','content-type':'video/mp4'}),'missing');assert.equal(await head(200,{'content-length':'9','content-type':'text/html'}),'missing');
 assert.equal(await head(404),'missing');assert.equal(await head(403),'missing');assert.equal(await head(503),'unavailable');
 assert.equal(await headWorkflowObject(storage,key,now,{bytes:9},(async()=>{throw Error('断网');}) as any),'unavailable');
 assert.equal(clipTime(75.9),'1:15');assert.equal(clipTime(0),'0:00');
});

test('页面安全策略：启用才放行新桶，关闭时和以前一字不差',async()=>{
 const policy=async(settings:Record<string,string>)=>{const a=await buildApp({db,config:env(settings),now:()=>clock,staticFiles:false});const h=(await a.inject('/api/health')).headers;await a.close();return [h['content-security-policy'],h['content-security-policy-report-only']] as string[];};
 const off=await policy({}),disabledOnly=await policy({...workflowEnv,WORKFLOW_COS_ENABLED:'0'}),on=await policy(workflowEnv),origin='https://demo-workflow-1250000000.cos.ap-nanjing.myqcloud.com';
 assert.deepEqual(disabledOnly,off);
 for(const i of [0,1]){
  assert.ok(!off[i].includes('myqcloud'));
  const media=on[i].split(';').map(v=>v.trim()).find(v=>v.startsWith('media-src'))!;assert.ok(media.endsWith(' '+origin),media);
  assert.equal(on[i].replace(' '+origin,''),off[i],'除了视频来源，其它策略不变');
 }
 const cdn=await policy({...workflowEnv,WORKFLOW_COS_CDN_ORIGIN:'https://cdn.example.com',WORKFLOW_COS_CDN_KEY:'k'});assert.match(cdn[0],/media-src [^;]*https:\/\/cdn\.example\.com/);
});

test('闭环：申请上传 → HEAD 核对 → 待审 → 打回带秒数 → 剪辑拉意见 → 交新版顶掉旧版 → 通过',async()=>{
 const videoId=video('member','batch.1');
 const data=fixtureMp4('成片'),preview=await upload('preview'),final=await upload('final',data);
 assert.match(preview.key,/^preview\/g1\/202612\//);assert.equal(preview.expiresAt,clock+3600_000);
 const body={groupId:'g1',previewKey:preview.key,finalKey:final.key,taskId:'batch.1',title:'叶黄素软糖 第一条',talent:'林夏',durationSec:62.4};
 const first=await ok('POST','editing/cloud-delivery/register',body,'worker');
 assert.deepEqual({...first,reviewId:'x'},{reviewId:'x',status:'pending_review',revision:1,videoId,submitterUserId:ids.member,repeated:false});
 const again=await ok('POST','editing/cloud-delivery/register',body,'worker');assert.equal(again.reviewId,first.reviewId);assert.equal(again.repeated,true);
 await refused(409,'WORKFLOW_ASSET_USED','POST','editing/cloud-delivery/register',{...body,taskId:'batch.2'},'worker');
 const other=await upload('preview');await refused(409,'WORKFLOW_ASSET_USED','POST','editing/cloud-delivery/register',{...body,previewKey:other.key,taskId:'batch.2'},'worker');

 const list=await ok('GET','workflow/reviews');
 assert.deepEqual(list.counts,{pending_review:1,approved:0,rejected:0});assert.equal(list.total,1);assert.deepEqual(list.talents,[{name:'林夏',count:1}]);
 const item=list.items[0];assert.equal(item.id,first.reviewId);assert.equal(item.submitterName,'member');assert.equal(item.hasFinal,true);assert.equal(item.bytes,data.length);assert.equal(item.canDecide,true);assert.equal(item.previewExpiresAt,clock+30*60_000);
 assert.ok(!JSON.stringify(list).includes(final.key),'成片对象名不下发给网页');
 const played=await fetch(item.previewUrl,{headers:{range:'bytes=0-3'}});assert.equal(played.status,206);

 const path='workflow/reviews/'+first.reviewId;
 for(const [bad,field] of [[{},'原因'],[{reason:'随便'},'原因'],[{reason:'other'},'备注'],[{reason:'voice',atSec:-1},''],[{reason:'voice',note:'长'.repeat(301)},'300']] as const){
  const r=await call('POST',path+'/reject',bad);assert.equal(r.statusCode,400,JSON.stringify(bad));assert.ok(r.json().message.includes(field),r.body);
 }
 await refused(400,'WORKFLOW_REVIEW_TIME','POST',path+'/reject',{reason:'subtitle',atSec:99});
 db.prepare('INSERT INTO workspace_review_marks VALUES(?,?,?)').run(ids.member,videoId,clock);
 const rejected=await ok('POST',path+'/reject',{expected:'pending_review',reason:'subtitle',atSec:12.345,note:'“叶黄素”写成“叶黄数”'});
 assert.equal(rejected.changed,true);assert.equal(rejected.workspaceReturned,true);
 assert.deepEqual(rejected.item.reject,{reason:'subtitle',label:'字幕有错',atSec:12.3,note:'“叶黄素”写成“叶黄数”'});
 assert.equal(db.prepare('SELECT count(*) FROM workspace_review_marks').pluck().get(),0,'打回的片不能还留在“已审”里');
 assert.equal((await ok('POST',path+'/reject',{reason:'subtitle',atSec:12.345,note:'“叶黄素”写成“叶黄数”'})).changed,false);

 const feedback=await ok('GET','editing/cloud-delivery/feedback?groupId=g1',undefined,'worker');
 assert.deepEqual(feedback.items,[{reviewId:first.reviewId,taskId:'batch.1',revision:1,videoId,submitterUserId:ids.member,talent:'林夏',title:'叶黄素软糖 第一条',
  reason:'subtitle',reasonLabel:'字幕有错',atSec:12.3,note:'“叶黄素”写成“叶黄数”',reviewer:'member',rejectedAt:clock,recut:true}]);
 assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback?since='+clock,undefined,'worker')).items,[],'since 之后没有新意见');

 clock+=60_000;const second=await deliver('batch.1');assert.equal(second.revision,2);
 assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items,[],'交了新版，旧意见就不再催');
 await refused(409,'WORKFLOW_REVIEW_SUPERSEDED','POST',path+'/approve',{});
 const old=(await ok('GET','workflow/reviews?status=rejected')).items[0];assert.equal(old.superseded,true);assert.equal(old.canDecide,false);

 const approve='workflow/reviews/'+second.reviewId+'/approve';
 assert.equal((await ok('POST',approve,{expected:'pending_review'})).changed,true);assert.equal((await ok('POST',approve,{expected:'pending_review'})).changed,false,'连点两下只算一次');
 const conflict=await refused(409,'WORKFLOW_REVIEW_CHANGED','POST','workflow/reviews/'+second.reviewId+'/reject',{expected:'pending_review',reason:'pace'},'leader');assert.match(conflict.message,/member改成已通过/);
 assert.equal((await ok('POST','workflow/reviews/'+second.reviewId+'/reject',{expected:'approved',reason:'pace'},'leader')).item.status,'rejected','看清楚以后可以改判');
 assert.equal((await ok('POST',approve,{expected:'rejected'},'leader')).item.reject,null);
 assert.deepEqual(db.prepare('SELECT action,actor_name,reason,at_sec FROM workflow_cloud_review_events ORDER BY id').all(),[
  {action:'registered',actor_name:'剪辑机',reason:null,at_sec:null},{action:'rejected',actor_name:'member',reason:'subtitle',at_sec:12.3},
  {action:'registered',actor_name:'剪辑机',reason:null,at_sec:null},{action:'superseded',actor_name:'剪辑机',reason:null,at_sec:null},
  {action:'approved',actor_name:'member',reason:null,at_sec:null},{action:'rejected',actor_name:'leader',reason:'pace',at_sec:null},{action:'approved',actor_name:'leader',reason:null,at_sec:null}]);
 assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action LIKE 'workflow_review_%'").pluck().get(),4);
 assert.throws(()=>db.prepare("UPDATE workflow_cloud_review_events SET note='改'").run(),/只能追加/);
});

test('上传没传完、大小不符、别组的上传单、超限和非法参数都登记不了',async()=>{
 const data=fixtureMp4('x'),ticket=await ok('POST','editing/cloud-delivery/upload-prepare',{kind:'preview',bytes:data.length,sha256:sha(data)},'worker');
 const body={previewKey:ticket.key,taskId:'t1',title:'片',talent:'周叔'};
 await refused(409,'WORKFLOW_UPLOAD_INCOMPLETE','POST','editing/cloud-delivery/register',body,'worker');
 cos.objects.set('/'+ticket.key,{type:'video/mp4',data:data.subarray(1)});await refused(409,'WORKFLOW_UPLOAD_INCOMPLETE','POST','editing/cloud-delivery/register',body,'worker');
 cos.objects.set('/'+ticket.key,{type:'text/html',data});await refused(409,'WORKFLOW_UPLOAD_INCOMPLETE','POST','editing/cloud-delivery/register',body,'worker');
 const origin=config.workflowStorage!.cosOrigin;config.workflowStorage!.cosOrigin='http://127.0.0.1:9';
 await refused(503,'WORKFLOW_STORAGE_BUSY','POST','editing/cloud-delivery/register',body,'worker');config.workflowStorage!.cosOrigin=origin;
 cos.objects.set('/'+ticket.key,{type:'video/mp4',data});
 await refused(404,'WORKFLOW_ASSET_MISSING','POST','editing/cloud-delivery/register',{...body,groupId:'g2'},'multi');
 await refused(403,'WORKFLOW_SUBMITTER_GROUP','POST','editing/cloud-delivery/register',{...body,submitterUserId:ids.other},'worker');
 await refused(404,'WORKFLOW_VIDEO_MISSING','POST','editing/cloud-delivery/register',{...body,videoId:randomUUID()},'worker');
 await refused(403,'WORKFLOW_GROUP_FORBIDDEN','POST','editing/cloud-delivery/register',{...body,videoId:video('other','zz')},'worker');
 for(const bad of [{previewKey:'final/g1/202612/a.mp4'},{previewKey:'../x'},{finalKey:ticket.key},{title:''},{talent:'a\nb'},{durationSec:0},{unknown:1}])
  assert.equal((await call('POST','editing/cloud-delivery/register',{...body,...bad},'worker')).statusCode,400,JSON.stringify(bad));
 assert.equal(db.prepare('SELECT count(*) FROM workflow_cloud_reviews').pluck().get(),0,'以上都没留下半条审片记录');
 const prepare={kind:'preview',bytes:10,sha256:'a'.repeat(64)};
 for(const bad of [{bytes:50*MB+1},{kind:'final',bytes:1024*MB+1},{kind:'raw'},{sha256:'A'.repeat(64)},{mime:'text/html'},{bytes:0}])
  assert.equal((await call('POST','editing/cloud-delivery/upload-prepare',{...prepare,...bad},'worker')).statusCode,400,JSON.stringify(bad));
 await ok('POST','editing/cloud-delivery/upload-prepare',{...prepare,kind:'final',bytes:1024*MB},'worker');
 // 领了地址不登记的记录 7 天后清掉，已登记的不动
 await ok('POST','editing/cloud-delivery/register',{...body,submitterUserId:ids.mate},'worker');clock+=8*86_400_000;
 await ok('POST','editing/cloud-delivery/upload-prepare',prepare,'worker');
 assert.equal(db.prepare('SELECT count(*) FROM workflow_cloud_assets').pluck().get(),2);
});

test('剪辑机钥匙：两种都能用，只管自己的组；没开放的组、演示钥匙、没钥匙都进不来',async()=>{
 const p={kind:'preview',bytes:10,sha256:'a'.repeat(64)},path='editing/cloud-delivery/upload-prepare';
 await refused(400,'WORKFLOW_GROUP_REQUIRED','POST',path,p,'multi');await ok('POST',path,{...p,groupId:'g2'},'multi');
 await refused(403,'WORKFLOW_GROUP_FORBIDDEN','POST',path,{...p,groupId:'g2'},'worker');await refused(403,'WORKFLOW_GROUP_FORBIDDEN','GET','editing/cloud-delivery/feedback?groupId=g3',undefined,'multi');
 await refused(403,'WORKFLOW_GROUP_OFF','POST',path,p,'worker3');
 await refused(403,'WORKFLOW_GROUP_FORBIDDEN','POST',path,{...p,groupId:'g1'},'demoWorker');await ok('POST',path,p,'demoWorker');
 assert.equal((await app.inject({method:'POST',url:'/api/'+path,payload:p})).statusCode,403);
 assert.equal((await app.inject({method:'POST',url:'/api/'+path,payload:p,headers:{authorization:'Bearer '+'x'.repeat(43)}})).statusCode,401);
 assert.equal((await call('POST',path,p,'leader')).statusCode,401,'网页登录不能冒充剪辑机');
 assert.equal((await call('GET','workflow/reviews',undefined,'worker')).statusCode,401,'剪辑机钥匙不能审片');
 // HmAgent 监工钥匙：组由钥匙定，不用写 groupId
 const {token}=createEditingAgentKey(db,{id:'g1',name:'一组',demo:0},{id:ids.admin,name:'admin',demo:0},{label:'一号机'},'https://haomai.example.com',clock);
 headers.agent={authorization:'Bearer '+token,'x-hm-agent-id':'pc-1'};
 await ok('POST',path,p,'agent');await refused(403,'WORKFLOW_GROUP_FORBIDDEN','POST',path,{...p,groupId:'g2'},'agent');
 const done=await deliver('agent.1',{groupId:undefined},'agent');assert.equal(done.revision,1);assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback',undefined,'agent')).items,[]);
 assert.equal((await app.inject({method:'POST',url:'/api/'+path,payload:p,headers:{authorization:'Bearer '+token}})).statusCode,401,'少了机器编号不认');
 // 生产环境：演示钥匙一律不认
 await start({...workflowEnv,NODE_ENV:'production',PUBLIC_ORIGIN:'https://haomai.example.com',COOKIE_SECURE:'true'});
 assert.equal((await call('POST',path,p,'demoWorker')).statusCode,401);await ok('POST',path,p,'worker');
});

test('组权限：组员看自己的和没认出人的，小组长多看自己带的人但不能代审，组长看全组，管理员看全公司，跨组 403，演示分开',async()=>{
 video('member','m.1');video('mate','t.1');
 const mine=await deliver('m.1',{title:'我的'}),mates=await deliver('t.1',{title:'同事的',talent:'陈晨'}),nobody=await deliver('n.1',{title:'没认出人'});
 clock+=1000;const two=await deliver('o.1',{groupId:'g2',title:'二组的',talent:'周叔'},'multi');
 const demoPreview=await upload('preview',undefined,'demoWorker',{groupId:'demo-g1'});
 const demo=await ok('POST','editing/cloud-delivery/register',{previewKey:demoPreview.key,taskId:'d.1',title:'演示',talent:'演示'},'demoWorker');
 const titles=async(who:string,query='')=>(await ok('GET','workflow/reviews'+query,undefined,who)).items.map((i:any)=>i.title).sort();
 assert.deepEqual(await titles('member'),['我的','没认出人'].sort());assert.deepEqual(await titles('mate'),['同事的','没认出人'].sort());
 assert.deepEqual(await titles('lead'),['同事的','没认出人'].sort());assert.deepEqual(await titles('leader'),['同事的','我的','没认出人'].sort());
 assert.deepEqual(await titles('other'),['二组的']);assert.deepEqual(await titles('admin'),['二组的','同事的','我的','没认出人'].sort());assert.deepEqual(await titles('demo'),['演示']);
 await refused(404,'WORKFLOW_REVIEW_DISABLED','GET','workflow/reviews',undefined,'g3');
 // 筛选与分页
 assert.deepEqual(await titles('admin','?groupId=g2'),['二组的']);assert.deepEqual(await titles('admin','?talent='+encodeURIComponent('陈晨')),['同事的']);assert.deepEqual(await titles('leader','?userId='+ids.member),['我的']);
 assert.deepEqual(await titles('leader','?status=approved'),[]);
 const paged=await ok('GET','workflow/reviews?pageSize=1&page=2',undefined,'admin');assert.equal(paged.total,4);assert.equal(paged.items.length,1);
 assert.deepEqual(paged.groups.map((g:any)=>g.id),['g1','g2']);assert.deepEqual((await ok('GET','workflow/reviews')).submitters,[],'组员不需要提交人名单');
 assert.deepEqual((await ok('GET','workflow/reviews',undefined,'leader')).submitters.map((s:any)=>s.name).sort(),['mate','member']);
 for(const q of ['?status=x','?page=0','?pageSize=51','?x=1','?userId=1'])assert.equal((await call('GET','workflow/reviews'+q)).statusCode,400,q);
 await refused(403,'FORBIDDEN','GET','workflow/reviews?groupId=g2',undefined,'leader');
 // 跨人、跨组、跨演示
 const act=async(who:string,id:string)=>[(await call('GET','workflow/reviews/'+id,undefined,who)).statusCode,(await call('POST','workflow/reviews/'+id+'/approve',{},who)).statusCode,(await call('POST','workflow/reviews/'+id+'/reject',{reason:'voice'},who)).statusCode];
 assert.deepEqual(await act('member',mates.reviewId),[403,403,403]);assert.deepEqual(await act('leader',two.reviewId),[403,403,403]);assert.deepEqual(await act('other',mine.reviewId),[403,403,403]);
 assert.deepEqual(await act('lead',mates.reviewId),[200,403,403],'小组长能看不能代审');assert.equal((await ok('GET','workflow/reviews/'+mates.reviewId,undefined,'lead')).item.canDecide,false);
 assert.deepEqual(await act('admin',demo.reviewId),[404,404,404]);assert.deepEqual(await act('demo',mine.reviewId),[404,404,404]);assert.deepEqual(await act('member',randomUUID()),[404,404,404]);
 assert.deepEqual(await act('member',nobody.reviewId),[200,200,200]);assert.deepEqual(await act('leader',mates.reviewId),[200,200,200]);assert.deepEqual(await act('admin',two.reviewId),[200,200,200]);
 // 网页写操作仍要过原来的跨站校验
 const {['x-haomai-csrf']:_csrf,...noCsrf}=headers.member;assert.equal((await app.inject({method:'POST',url:`/api/workflow/reviews/${mine.reviewId}/approve`,headers:noCsrf,payload:{}})).statusCode,403);
 assert.equal((await app.inject({method:'GET',url:'/api/workflow/reviews'})).statusCode,401);
});

test('打回只撤“已审”标记，已定时、正在发和已发的不动；同一任务号对到两个人时不猜提交人',async()=>{
 const account=randomUUID();db.prepare("INSERT INTO accounts(id,name,user_id,group_id) VALUES(?,?,?,'g1')").run(account,'号',ids.member);
 const scheduled=video('member','s.1'),job=randomUUID();
 db.prepare('INSERT INTO publish_jobs(id,user_id,request_id,payload_hash,rename_after,created_at) VALUES(?,?,?,?,0,?)').run(job,ids.member,'r','h',clock);
 db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,product_name,is_original,description,short_title,ai_label,result,updated_at) VALUES(?,?,?,?,?,'p',1,'','','','scheduled',?)").run(randomUUID(),job,scheduled,account,randomUUID(),clock);
 db.prepare('INSERT INTO workspace_review_marks VALUES(?,?,?)').run(ids.member,scheduled,clock);
 const review=await deliver('s.1');assert.equal(review.videoId,scheduled);
 const result=await ok('POST','workflow/reviews/'+review.reviewId+'/reject',{reason:'voice'});assert.equal(result.workspaceReturned,false);
 assert.equal(db.prepare('SELECT count(*) FROM workspace_review_marks').pluck().get(),1);
 assert.equal(db.prepare('SELECT status FROM videos WHERE id=?').pluck().get(scheduled),'ready');
 video('member','dup');video('mate','dup');const unsure=await deliver('dup');assert.equal(unsure.videoId,null);assert.equal(unsure.submitterUserId,null);
});

test('WORKFLOW_COS_ENABLED=0：接口全部 404、登录态不带开关字段、不写任何数据；组名单决定谁看得到入口',async()=>{
 const flag=async(who:string)=>(await ok('GET','auth/me',undefined,who)).user.workflowCloudReviewEnabled;
 assert.deepEqual([await flag('member'),await flag('leader'),await flag('admin'),await flag('other')],[true,true,true,true]);
 assert.equal('workflowCloudReviewEnabled' in (await ok('GET','auth/me',undefined,'g3')).user,false,'没开放的组看不到入口');
 const review=await deliver('z.1');
 for(const settings of [{},{...workflowEnv,WORKFLOW_COS_ENABLED:'0'},{...workflowEnv,WORKFLOW_COS_SECRET_KEY:''}]){
  await start(settings as Record<string,string>);
  for(const who of ['member','leader','admin'])assert.equal('workflowCloudReviewEnabled' in (await ok('GET','auth/me',undefined,who)).user,false);
  await refused(404,'WORKFLOW_REVIEW_DISABLED','POST','editing/cloud-delivery/upload-prepare',{kind:'preview',bytes:10,sha256:'a'.repeat(64)},'worker');
  await refused(404,'WORKFLOW_REVIEW_DISABLED','POST','editing/cloud-delivery/register',{previewKey:'preview/g1/202612/a.mp4',taskId:'t',title:'t',talent:'t'},'worker');
  await refused(404,'WORKFLOW_REVIEW_DISABLED','GET','editing/cloud-delivery/feedback',undefined,'worker');
  for(const who of ['member','leader','admin']){
   await refused(404,'WORKFLOW_REVIEW_DISABLED','GET','workflow/reviews',undefined,who);await refused(404,'WORKFLOW_REVIEW_DISABLED','GET','workflow/reviews/'+review.reviewId,undefined,who);
   await refused(404,'WORKFLOW_REVIEW_DISABLED','POST','workflow/reviews/'+review.reviewId+'/approve',{},who);await refused(404,'WORKFLOW_REVIEW_DISABLED','POST','workflow/reviews/'+review.reviewId+'/reject',{reason:'voice'},who);
  }
 }
 assert.equal(db.prepare('SELECT status FROM workflow_cloud_reviews').pluck().get(),'pending_review');assert.equal(db.prepare('SELECT count(*) FROM workflow_cloud_assets').pluck().get(),1);
 await start(workflowEnv);assert.equal((await ok('GET','workflow/reviews')).total,1,'重新打开，之前的记录还在');
});

// Pin the historical schema assertions to their migration boundary.
function open110(file:string){
 const boundary=migrations.findIndex(m=>m.version===111);
 assert.ok(boundary>0);
 const later=migrations.splice(boundary);
 try{return openDatabase(file)}finally{migrations.push(...later)}
}

test('迁移 111：带旧审片的 110 库重复升级，仍可用旧程序读回',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mobile-111-')),file=join(dir,'ledger.sqlite');
 const old=open110(file);
 try{
   old.prepare("INSERT INTO workflow_cloud_reviews(id,group_id,task_id,revision,talent,title,preview_key,sha256,bytes,registered_at,updated_at) VALUES('r','g1','t',1,'达人','样片','preview/g1/1',?,1,1,1)").run('a'.repeat(64));
 }finally{old.close()}
 for(let i=0;i<2;i++){
   const upgraded=openDatabase(file);
   try{
     assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version=111').pluck().get(),'mobile_publish_sheets');
     assert.equal(upgraded.prepare('SELECT count(*) FROM mobile_publish_sheet_items').pluck().get(),0);
     assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);
   }finally{upgraded.close()}
 }
 const back=open110(file);
 try{assert.equal(back.prepare("SELECT title FROM workflow_cloud_reviews WHERE id='r'").pluck().get(),'样片')}finally{back.close()}
});

test('迁移 109、110：从 108 升级只新增审片的四张表，旧表结构和数据不变，重复打开不再执行',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'workflow-109-')),file=join(dir,'ledger.sqlite'),raw=new Database(file);
 try{
  raw.pragma('foreign_keys = ON');raw.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  for(const m of migrations.filter(m=>m.version<=108)){
   if(m.foreignKeysOff)raw.pragma('foreign_keys=OFF');
   raw.transaction(()=>{raw.exec(m.sql);m.applyData?.(raw);raw.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(m.version,m.name,createHash('sha256').update(m.sql).digest('hex'),1);})();
   raw.pragma('foreign_keys=ON');
  }
  raw.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,created_at,updated_at) VALUES('u','老用户','13800000000','g1','member','x',1,1)").run();
  const schema=(d:any)=>d.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE '%workflow_cloud%' AND name<>'sqlite_sequence' ORDER BY type,name").all();
  const before=schema(raw);raw.close();
  for(let i=0;i<2;i++){
   const upgraded=open110(file);
   try{
    assert.deepEqual(schema(upgraded),before);assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);
    assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version=109').pluck().get(),'workflow_cloud_reviews');
    assert.equal(upgraded.prepare('SELECT count(*) FROM schema_migrations').pluck().get(),migrations.filter(m=>m.version<=110).length);
    assert.equal(upgraded.prepare("SELECT name FROM users WHERE id='u'").pluck().get(),'老用户');
    assert.deepEqual(upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'workflow_cloud%' ORDER BY name").pluck().all(),['workflow_cloud_assets','workflow_cloud_replacements','workflow_cloud_review_events','workflow_cloud_reviews']);
   }finally{upgraded.close();}
  }
 }finally{if(raw.open)raw.close();await rm(dir,{recursive:true,force:true});}
});

const register='editing/cloud-delivery/register';

// Phone plans use the real workflow registration/decision path against the fake COS above.
const mobile='mobile-publish';
async function readyClip(owner='member',task=randomUUID() as string,group='g1'){
 const worker=group==='g1'?'worker':group==='g2'?'multi':'demoWorker';
 const final=await upload('final',undefined,worker,{groupId:group});
 const {reviewId}=await deliver(task,{groupId:group,finalKey:final.key,...(owner?{submitterUserId:ids[owner]}:{})},worker);
 await ok('POST','workflow/reviews/'+reviewId+'/approve',{},group==='demo-g1'?'demo':'admin');
 return reviewId as string;
}
function phoneAccount(id='a',owner='member',group='g1',demo=0){
 db.prepare('INSERT INTO accounts(id,user_id,group_id,name,demo) VALUES(?,?,?,?,?)').run(id,ids[owner],group,'账号'+id,demo);
}
const entry=(id:string,time='2026-12-23T11:00',account='a')=>({id,account,description:'测试文案',link:'weixinstorehs/123',original:true,scheduled:true,time,label:'无需标注'});
async function draftRef(who='member',group='g1'){
 const {draft:{id,version}}=await ok('GET',mobile+'?group='+group,undefined,who);
 return {id,version,group};
}
async function storeRows(rows:ReturnType<typeof entry>[],who='member',group='g1'){
 const ref=await draftRef(who,group);
 return {...ref,...await ok('POST',mobile+'/draft',{...ref,rows},who)};
}
test('手机单：部分填写可恢复，版本锁防覆盖，重试确认不重复，不产生执行记录',async()=>{
 phoneAccount();
 const id=await readyClip();
 const ref=await storeRows([{...entry(id),account:'',link:'',description:''}]);
 assert.equal((await ok('GET',mobile)).draft.rows[0].id,id);
 await refused(409,'MOBILE_CHECK','POST',mobile+'/confirm',ref);
 const saved=await storeRows([entry(id)]);
 await refused(409,'MOBILE_STALE','POST',mobile+'/draft',{...ref,rows:[]});
 const plan=await ok('POST',mobile+'/confirm',saved);
 assert.equal(plan.items[0].scheduledAt,clock+3600000);
 assert.deepEqual(await ok('POST',mobile+'/confirm',saved),plan);
 await refused(409,'MOBILE_STALE','POST',mobile+'/draft',{...saved,rows:[]});
 assert.deepEqual((await ok('GET',mobile)).plans,[plan]);
 for(const table of ['publish_items','publish_jobs','publications'])assert.equal(db.prepare('SELECT count(*) FROM '+table).pluck().get(),0);
 await refused(403,'MOBILE_SCOPE','POST',mobile+'/cancel',{id:plan.id,group:'g1'},'mate');
 await ok('POST',mobile+'/cancel',{id:plan.id,group:'g1'});
 assert.deepEqual((await ok('GET',mobile)).plans,[]);
});
test('手机单：组员不能用同事、未认领或跨组成片，组长本组，管理员切组，禁止跨组共享号',async()=>{
 phoneAccount();phoneAccount('other','other','g2');
 db.prepare("INSERT INTO account_users(account_id,user_id,added_at) VALUES('other',?,?)").run(ids.member,clock);
 const mine=await readyClip(),mate=await readyClip('mate'),unassigned=await readyClip(''),other=await readyClip('','other.group','g2');
 const list=await ok('GET',mobile);
 assert.deepEqual(list.clips.map((c:any)=>c.id),[mine]);
 assert.deepEqual(list.accounts.map((a:any)=>a.id),['a']);
 assert.equal((await ok('GET',mobile,undefined,'lead')).clips.length,0);
 assert.equal((await ok('GET',mobile,undefined,'leader')).clips.length,3);
 assert.equal((await ok('GET',mobile+'?group=g2',undefined,'admin')).clips[0].id,other);
 await refused(403,'MOBILE_SCOPE','GET',mobile+'?group=g2',undefined,'leader');
 for(const id of [mate,unassigned,other])await refused(409,'MOBILE_CLIP','POST',mobile+'/draft',{...await draftRef(),rows:[entry(id)]});
 await refused(403,'MOBILE_SCOPE','POST',mobile+'/draft',{...await draftRef(),rows:[{...entry(mine),account:'other'}]});
 const saved=await storeRows([entry(mate)],'leader');
 await refused(403,'MOBILE_SCOPE','POST',mobile+'/confirm',saved);
 db.prepare("UPDATE accounts SET retired_at=? WHERE id='a'").run(clock);
 await refused(403,'MOBILE_SCOPE','POST',mobile+'/confirm',saved,'leader');
});
test('手机单：后端演示与真实环境双向隔离，禁用存储时拒绝访问',async()=>{
 ids.demoOwner=randomUUID();
 db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,'样例','13512345678','demo-g1','member','fixture',0,1,1,1)").run(ids.demoOwner);
 phoneAccount('d','demoOwner','demo-g1',1);phoneAccount();
 const real=await readyClip(),demo=await readyClip('demoOwner','sample.1','demo-g1');
 const ref=await storeRows([entry(demo,undefined,'d')],'demo','demo-g1');
 await ok('POST',mobile+'/confirm',ref,'demo');
 await refused(403,'MOBILE_SCOPE','GET',mobile+'?group=demo-g1',undefined,'admin');
 await refused(403,'MOBILE_SCOPE','GET',mobile+'?group=g1',undefined,'demo');
 await refused(409,'MOBILE_CLIP','POST',mobile+'/draft',{...await draftRef(),rows:[entry(demo)]});
 await refused(403,'MOBILE_SCOPE','POST',mobile+'/draft',{...await draftRef(),rows:[entry(real,undefined,'d')]});
 await refused(400,'VALIDATION','POST',mobile+'/draft',{...await draftRef(),demo:1,rows:[]});
 await start({});
 await refused(403,'MOBILE_DISABLED','GET',mobile);
});
test('手机单：未审、缺高清、被顶替、保存后打回，整单拒绝并脱敏',async()=>{
 phoneAccount();
 const incomplete=await deliver('missing',{submitterUserId:ids.member});
 const trySave=async()=>refused(409,'MOBILE_CLIP','POST',mobile+'/draft',{...await draftRef(),rows:[entry(incomplete.reviewId)]});
 await trySave();
 await ok('POST','workflow/reviews/'+incomplete.reviewId+'/approve',{});
 await trySave();
 const first=await readyClip('member','first'),second=await readyClip();
 const draft=await storeRows([entry(first),entry(second,'2026-12-23T12:00')]);
 await ok('POST','workflow/reviews/'+second+'/reject',{reason:'voice'});
 await refused(409,'MOBILE_CLIP','POST',mobile+'/confirm',draft);
 await deliver('first',{submitterUserId:ids.member});
 await refused(409,'MOBILE_CLIP','POST',mobile+'/confirm',draft);
 const state=await ok('GET',mobile);
 assert.equal(state.draft.removed,2);assert.deepEqual(state.draft.rows,[]);assert.deepEqual(state.plans,[]);
});
test('手机单：不同创建人同时确认同账号，14 分钟只成功一单，15 分钟放行',async()=>{
 phoneAccount();
 const a=await readyClip(),b=await readyClip('mate');
 const pair=[await storeRows([entry(a)]),await storeRows([entry(b,'2026-12-23T11:14')],'mate')];
 const results=await Promise.all(pair.map((r,i)=>call('POST',mobile+'/confirm',r,i?'mate':'member')));
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
 const failed=results.findIndex(r=>r.statusCode===409);
 assert.equal(results[failed].json().issues[0].field,'conflict');
 const who=failed?'mate':'member';
 const retry=await storeRows([entry(failed?b:a,failed?'2026-12-23T11:15':'2026-12-23T10:59')],who);
 await ok('POST',mobile+'/confirm',retry,who);
});
test('手机单：电脑 pending / scheduled 两种排期均阻止提交，合并前的账号仍占位',async()=>{
 phoneAccount();
 const v=video('mate','desktop');
 db.prepare("INSERT INTO publish_jobs VALUES('job',?,'req','',0,?,0)").run(ids.mate,clock);
 db.prepare("INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_name,is_original,description,short_title,ai_label,result,updated_at) VALUES('item','job',?,'a','pub',?,'产品',1,'','','','pending',?)").run(v,clock+3600001,clock);
 const draft=await storeRows([entry(await readyClip(),'2026-12-23T11:15')]);
 for(const status of ['pending','scheduled']){
   db.prepare('UPDATE publish_items SET result=?').run(status);
   await refused(409,'MOBILE_CHECK','POST',mobile+'/confirm',draft);
 }
 phoneAccount('new');
 db.prepare("INSERT INTO account_merges VALUES('a','new',?,'fixture')").run(clock);

 await refused(409,'MOBILE_CHECK','POST',mobile+'/confirm',draft);
 db.prepare("UPDATE publish_items SET result='failed'").run();
 await ok('POST',mobile+'/confirm',draft);
});
test('手机单：失效释放占位，重新通过不恢复旧占位，拒绝演示网址与同单冲突',async()=>{
 phoneAccount();
 const a=await readyClip(),b=await readyClip();
 await refused(400,'MOBILE_DEMO_LINK','POST',mobile+'/draft',{...await draftRef(),rows:[{...entry(a),link:'https://example.invalid/demo/1'}]});
 await refused(409,'MOBILE_CHECK','POST',mobile+'/confirm',await storeRows([entry(a),entry(b)]));
 await ok('POST',mobile+'/confirm',await storeRows([entry(a)]));
 await ok('POST','workflow/reviews/'+a+'/reject',{reason:'voice'});
 await ok('POST','workflow/reviews/'+a+'/approve',{});
 assert.equal((await ok('GET',mobile)).plans[0].items[0].invalid,true);
 await ok('POST',mobile+'/confirm',await storeRows([entry(b)]));
});

/** 送一条、打回，返回登记回执。 */
const rejected=async(taskId:string,extra:Record<string,any>={},who='worker',reviewer='leader')=>{
 const done=await deliver(taskId,extra,who);clock+=1000;await ok('POST','workflow/reviews/'+done.reviewId+'/reject',{reason:'subtitle',atSec:3,note:'错字'},reviewer);clock+=1000;return done;
};
const ledger=()=>({reviews:db.prepare('SELECT * FROM workflow_cloud_reviews ORDER BY id').all(),links:db.prepare('SELECT * FROM workflow_cloud_replacements ORDER BY id').all(),
 events:db.prepare('SELECT * FROM workflow_cloud_review_events ORDER BY id').all()});
/** 带顶替的登记被拒：说得出原因，而且这次什么都没写进去。返回那份没登记成的内容。 */
const refusedReplace=async(status:number,code:string,taskId:string,replacesTaskId:string,words:RegExp,extra:Record<string,any>={},who='worker')=>{
 const preview=await upload('preview',undefined,who,extra.groupId?{groupId:extra.groupId}:{});
 const body={groupId:'g1',previewKey:preview.key,taskId,title:'重剪的',talent:'林夏',replacesTaskId,...extra},before=ledger();
 const reply=await refused(status,code,'POST',register,body,who);assert.match(reply.message,words);assert.deepEqual(ledger(),before,'被拒的登记不能留下任何痕迹');return body;
};

test('重剪换了任务号：新片顶替被打回的旧片，旧意见不再催，网页看得出前后版，历史一条不少',async()=>{
 video('member','new.1');const old=await rejected('old.1',{submitterUserId:ids.member});
 assert.equal((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items.length,1);
 const next=await deliver('new.1',{replacesTaskId:'old.1'});
 assert.deepEqual({...next,reviewId:'x',videoId:'v'},{reviewId:'x',status:'pending_review',revision:2,videoId:'v',submitterUserId:ids.member,replacesTaskId:'old.1',repeated:false});
 assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items,[],'旧的打回不再挂着');
 const list=await ok('GET','workflow/reviews',undefined,'leader');assert.equal(list.total,1);
 const versions=[{id:old.reviewId,revision:1,status:'rejected',registeredAt:clock-2000,reject:{label:'字幕有错',atSec:3,note:'错字'}},
  {id:next.reviewId,revision:2,status:'pending_review',registeredAt:clock,reject:null}];
 assert.equal(list.items[0].revision,2);assert.deepEqual(list.items[0].versions,versions);
 const before=(await ok('GET','workflow/reviews/'+old.reviewId,undefined,'leader')).item;
 assert.equal(before.revision,1);assert.equal(before.superseded,true);assert.equal(before.canDecide,false);assert.equal(before.reject.note,'错字');assert.deepEqual(before.versions,versions,'从旧的那条也看得到新版');
 await refused(409,'WORKFLOW_REVIEW_SUPERSEDED','POST','workflow/reviews/'+old.reviewId+'/approve',{},'leader');
 assert.deepEqual(db.prepare('SELECT action,actor_name,note FROM workflow_cloud_review_events WHERE review_id=? ORDER BY id').all(old.reviewId),[
  {action:'registered',actor_name:'剪辑机',note:null},{action:'rejected',actor_name:'leader',note:'错字'},{action:'superseded',actor_name:'剪辑机',note:'由任务 new.1 重剪顶替'}]);

 // 再打回、再换号重剪：接着往下数；同一任务号自己交的新版也算在这条线里
 clock+=1000;await ok('POST','workflow/reviews/'+next.reviewId+'/reject',{reason:'pace'},'leader');clock+=1000;
 assert.equal((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items[0].revision,2);
 assert.equal((await deliver('new.1')).revision,3);const third=db.prepare("SELECT id FROM workflow_cloud_reviews WHERE task_id='new.1' AND superseded_at IS NULL").pluck().get() as string;
 clock+=1000;await ok('POST','workflow/reviews/'+third+'/reject',{reason:'voice'},'leader');clock+=1000;
 const last=await deliver('new.2',{replacesTaskId:'new.1'});assert.equal(last.revision,4);
 const item=(await ok('GET','workflow/reviews/'+last.reviewId,undefined,'leader')).item;
 assert.deepEqual(item.versions.map((v:any)=>[v.revision,v.status]),[[1,'rejected'],[2,'rejected'],[3,'rejected'],[4,'pending_review']]);
 await ok('POST','workflow/reviews/'+last.reviewId+'/approve',{},'leader');assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items,[]);
});

test('不该顶替的都拒绝并写明原因：别的组、别的环境、不存在、没被打回、已通过、自己顶自己、新旧写反',async()=>{
 await rejected('two.1',{groupId:'g2'},'multi','other');
 await refusedReplace(404,'WORKFLOW_REPLACE_MISSING','new.1','two.1',/本组没有任务 two\.1/);
 await refusedReplace(404,'WORKFLOW_REPLACE_MISSING','new.1','two.1',/本组没有任务/,{},'multi');
 await refusedReplace(404,'WORKFLOW_REPLACE_MISSING','new.1','nothing',/本组没有任务 nothing/);
 await rejected('one.1');await refusedReplace(404,'WORKFLOW_REPLACE_MISSING','demo.1','one.1',/本组没有任务/,{groupId:'demo-g1'},'demoWorker');
 await deliver('wait.1');await refusedReplace(409,'WORKFLOW_REPLACE_NOT_REJECTED','new.1','wait.1',/待审.*没被打回/);
 const passed=await deliver('pass.1');await ok('POST','workflow/reviews/'+passed.reviewId+'/approve',{},'leader');
 await refusedReplace(409,'WORKFLOW_REPLACE_NOT_REJECTED','new.1','pass.1',/已通过.*没被打回/);
 await rejected('again.1');await deliver('again.1');await refusedReplace(409,'WORKFLOW_REPLACE_NOT_REJECTED','new.1','again.1',/待审.*没被打回/);
 await refusedReplace(400,'WORKFLOW_REPLACE_SELF','one.1','one.1',/同一个任务号/);
 const good=await refusedReplace(404,'WORKFLOW_REPLACE_MISSING','new.1','nothing',/本组没有任务/);
 for(const bad of ['','a\nb','x'.repeat(201),5])assert.equal((await call('POST',register,{...good,replacesTaskId:bad},'worker')).statusCode,400,String(bad));
 // 去掉这个字段，同一个文件照样能按新片登记
 assert.equal((await ok('POST',register,{...good,replacesTaskId:undefined},'worker')).revision,1);
 // 新旧写反：one.1 → next.1 已经登记，再让旧的反过来顶新的
 await rejected('next.1',{replacesTaskId:'one.1'});
 await refusedReplace(409,'WORKFLOW_TASK_REPLACED','one.1','next.1',/已经被任务 next\.1 顶替/);
 const first=db.prepare("SELECT preview_key FROM workflow_cloud_reviews WHERE task_id='one.1'").pluck().get();
 assert.match((await refused(409,'WORKFLOW_REPLACE_LOOP','POST',register,{groupId:'g1',previewKey:first,taskId:'one.1',title:'x',talent:'x',replacesTaskId:'next.1'},'worker')).message,/写反/);
 assert.equal(db.prepare('SELECT count(*) FROM workflow_cloud_replacements').pluck().get(),1);
});

test('一个旧任务只能被顶一次，一条新片只能顶一个；被顶替的任务不能再自己交新版',async()=>{
 await rejected('old.1');await rejected('old.2');await deliver('new.1',{replacesTaskId:'old.1'});
 await refusedReplace(409,'WORKFLOW_REPLACE_TAKEN','new.2','old.1',/已经被任务 new\.1 顶替/);
 await refusedReplace(409,'WORKFLOW_REPLACE_OTHER','new.1','old.2',/已经登记为顶替任务 old\.1/);
 const late=await upload('preview');await refused(409,'WORKFLOW_TASK_REPLACED','POST',register,{groupId:'g1',previewKey:late.key,taskId:'old.1',title:'x',talent:'x'},'worker');
 assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items.map((i:any)=>i.taskId),['old.2']);
 // 绕过接口直接写库也写不进第二条
 const row=db.prepare('SELECT demo,group_id,old_task_id,old_review_id,new_task_id,new_review_id,source,actor_name,at FROM workflow_cloud_replacements').get() as any;
 const other=db.prepare("SELECT id FROM workflow_cloud_reviews WHERE task_id='old.2'").pluck().get();
 const insert=(r:any)=>db.prepare('INSERT INTO workflow_cloud_replacements(demo,group_id,old_task_id,old_review_id,new_task_id,new_review_id,source,actor_name,at) VALUES(@demo,@group_id,@old_task_id,@old_review_id,@new_task_id,@new_review_id,@source,@actor_name,@at)').run(r);
 assert.throws(()=>insert({...row,new_task_id:'new.9',new_review_id:other}),/UNIQUE/);assert.throws(()=>insert({...row,old_task_id:'old.2',old_review_id:other}),/UNIQUE/);
});

test('重复登记：同一份再交几遍都只有一条；当时没写顶替谁，拿同一个文件再登记能补上',async()=>{
 await rejected('old.1');const preview=await upload('preview'),body={groupId:'g1',previewKey:preview.key,taskId:'new.1',title:'重剪的',talent:'林夏',replacesTaskId:'old.1'};
 const first=await ok('POST',register,body,'worker'),kept=ledger();
 for(const again of [body,{...body,replacesTaskId:null},{...body,replacesTaskId:undefined}])
  assert.deepEqual(await ok('POST',register,again,'worker'),{...first,repeated:true},'不带这个字段重交，已经记下的顶替关系也还在');
 assert.deepEqual(ledger(),kept);
 // 事后补：先按新片登记，再指定
 await rejected('old.2');const second=await upload('preview'),plain={groupId:'g1',previewKey:second.key,taskId:'new.2',title:'重剪的',talent:'林夏'};
 const done=await ok('POST',register,plain,'worker');assert.equal(done.revision,1);assert.equal('replacesTaskId' in done,false);
 await ok('POST','workflow/reviews/'+done.reviewId+'/approve',{},'leader');
 assert.deepEqual(await ok('POST',register,{...plain,replacesTaskId:'old.2'},'worker'),{...done,status:'approved',revision:2,replacesTaskId:'old.2',repeated:true});
 assert.deepEqual((await ok('GET','editing/cloud-delivery/feedback',undefined,'worker')).items,[]);
 // 补的时候写错，也照样拒绝，原来那条不受影响
 const before=ledger();await refused(409,'WORKFLOW_REPLACE_OTHER','POST',register,{...plain,replacesTaskId:'old.1'},'worker');assert.deepEqual(ledger(),before);
});

test('几条新片同时抢同一个旧任务：只有一条成，其余写明被谁顶了，没登记成的不留半条',async()=>{
 await rejected('old.1');const bodies=await Promise.all(Array.from({length:6},async(_,i)=>({groupId:'g1',previewKey:(await upload('preview')).key,taskId:'race.'+i,title:'抢',talent:'林夏',replacesTaskId:'old.1'})));
 const replies=await Promise.all(bodies.map(body=>call('POST',register,body,'worker'))),won=replies.filter(r=>r.statusCode===200);
 assert.equal(won.length,1);const winner=bodies[replies.indexOf(won[0])].taskId;
 for(const r of replies)if(r!==won[0]){assert.equal(r.statusCode,409);assert.equal(r.json().code,'WORKFLOW_REPLACE_TAKEN');assert.ok(r.json().message.includes(winner));}
 assert.deepEqual(db.prepare('SELECT old_task_id,new_task_id FROM workflow_cloud_replacements').all(),[{old_task_id:'old.1',new_task_id:winner}]);
 assert.equal(db.prepare('SELECT count(*) FROM workflow_cloud_reviews').pluck().get(),2);
 // 同一条同时交两遍，也只登记一次
 await rejected('old.2');const twin={groupId:'g1',previewKey:(await upload('preview')).key,taskId:'twin',title:'双',talent:'林夏',replacesTaskId:'old.2'};
 const pair=await Promise.all([call('POST',register,twin,'worker'),call('POST',register,twin,'worker')]);
 assert.deepEqual(pair.map(r=>r.statusCode),[200,200]);assert.equal(pair[0].json().reviewId,pair[1].json().reviewId);assert.deepEqual(pair.map(r=>r.json().repeated).sort(),[false,true]);
});

test('旧版搬运程序不带顶替字段：照常登记，回执也和以前一样；前后版只给看得到的人看',async()=>{
 const plain=await deliver('plain.1');assert.deepEqual(Object.keys(plain).sort(),['repeated','reviewId','revision','status','submitterUserId','videoId']);assert.equal(plain.revision,1);
 assert.deepEqual((await ok('GET','workflow/reviews/'+plain.reviewId)).item.versions,[],'只有一版就不列');
 // 旧版是同事的，新版对到了别人：组员只看得到自己那一版，不顺带露出别人的
 video('mate','mate.1');await rejected('mate.1');video('member','mine.1');const mine=await deliver('mine.1',{replacesTaskId:'mate.1'});
 const item=(await ok('GET','workflow/reviews/'+mine.reviewId)).item;assert.equal(item.revision,2);assert.deepEqual(item.versions.map((v:any)=>v.id),[mine.reviewId]);
 assert.equal((await ok('GET','workflow/reviews/'+mine.reviewId,undefined,'leader')).item.versions.length,2);
});

test('迁移 110：已经有审片数据的 109 旧库升级，旧表和旧数据一字不变，重复打开不再执行；退回旧程序也照常开',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'workflow-110-')),file=join(dir,'ledger.sqlite'),index=migrations.findIndex(m=>m.version===110);assert.equal(migrations[index+1].version,111);
 const older=<T>(run:()=>T)=>{const later=migrations.splice(index);try{return run();}finally{migrations.push(...later);}};
 const tables=['workflow_cloud_reviews','workflow_cloud_assets','workflow_cloud_review_events','users','groups','schema_migrations'];
 const dump=(d:any)=>Object.fromEntries(tables.map(name=>[name,d.prepare('SELECT * FROM '+name+(name==='schema_migrations'?' WHERE version<110':'')+' ORDER BY 1').all()]));
 const schema=(d:any)=>d.prepare("SELECT type,name,sql FROM sqlite_master WHERE tbl_name<>'workflow_cloud_replacements' ORDER BY type,name").all();
 const live=db;let dumped:any,shaped:any;
 try{
  await rejected('old.1');await deliver('old.1');await rejected('old.2');
  const source={reviews:live.prepare('SELECT * FROM workflow_cloud_reviews').all() as any[],assets:live.prepare('SELECT * FROM workflow_cloud_assets').all() as any[],
   events:live.prepare('SELECT * FROM workflow_cloud_review_events ORDER BY id').all() as any[],users:live.prepare('SELECT * FROM users').all() as any[]};
  const v109=older(()=>openDatabase(file));
  try{
   assert.equal(v109.prepare('SELECT max(version) FROM schema_migrations').pluck().get(),109);
   const copy=(table:string,rows:any[])=>{for(const row of rows)v109.prepare(`INSERT OR REPLACE INTO ${table}(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(k=>'@'+k).join(',')})`).run(row);};
   v109.transaction(()=>{v109.pragma('defer_foreign_keys=ON');copy('users',source.users.filter(u=>!u.demo));copy('workflow_cloud_reviews',source.reviews);copy('workflow_cloud_assets',source.assets);copy('workflow_cloud_review_events',source.events);})();
   dumped=dump(v109);shaped=schema(v109);assert.equal(dumped.workflow_cloud_reviews.length,3);
  }finally{v109.close();}
  for(let i=0;i<2;i++){
   const upgraded=open110(file);
   try{
    assert.deepEqual(dump(upgraded),dumped);assert.deepEqual(schema(upgraded),shaped);assert.deepEqual(upgraded.pragma('foreign_key_check'),[]);
    assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version=110').pluck().get(),'workflow_cloud_replacements');
    assert.equal(upgraded.prepare('SELECT count(*) FROM workflow_cloud_replacements').pluck().get(),0);
   }finally{upgraded.close();}
  }
  const back=older(()=>openDatabase(file));try{assert.deepEqual(dump(back),dumped,'上线后退回旧程序，库照样打得开');}finally{back.close();}
 }finally{await rm(dir,{recursive:true,force:true});}
});
