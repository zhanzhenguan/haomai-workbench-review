import {testOutput} from '../helpers/test-output';
import {afterEach,before,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {openDatabase} from '../../src/server/db';
import {readConfig} from '../../src/server/infra/config';
import {buildApp} from '../../src/server/app';
import {hashPassword} from '../../src/server/auth/auth';
import {AiSettingsStore} from '../../src/server/modules/ai/ai-settings';
import {NativeAiJobs,NativeModelRequired,runNativeAiAction} from '../../src/server/modules/ai/ai-native-ai';
import {rewriteCloneLines} from '../../src/server/modules/clone/clone-lines';
import {noPriceCallToAction} from '../../src/server/modules/clone/clone-facts';
import {RelayClient} from '../../src/server/modules/ai/ai-client';

const key='synthetic-native-ai-key-1234',token='synthetic-native-sph-token-5678';
const drafts={product:'牛肉丸',cards:[{label:'问句',text:'牛肉丸应该怎么选？'},{label:'场景',text:'一家人吃牛肉丸。'},{label:'结果',text:'牛肉丸煮好就能吃。'}],note:'测试'};
const raw=(value:unknown)=>({choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value)}}]});
let db:ReturnType<typeof openDatabase>,app:Awaited<ReturnType<typeof buildApp>>,settings:AiSettingsStore;
let stamp:number,passwordHash:string,outbound:number;
let users:Record<string,string>,headers:Record<string,Record<string,string>>;
before(async()=>{passwordHash=await hashPassword('NativeFixture2026');});
beforeEach(async()=>{
  db=openDatabase(':memory:');stamp=Date.parse('2026-10-27T23:59:30+08:00');outbound=0;users={};headers={};
  const directory=resolve(testOutput,'native-ai-unit',randomUUID());mkdirSync(directory,{recursive:true});
  const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),SETTINGS_KEY:randomBytes(32).toString('base64'),DATA_DIR:directory,COOKIE_SECURE:'false'});
  app=await buildApp({config,db,now:()=>stamp,staticFiles:false,relayFetch:async()=>{outbound++;throw Error('Management server must not call a provider');}});
  settings=new AiSettingsStore(db,config,()=>stamp);
  for(const [name,role,phone] of [['admin','admin','13800000801'],['member','member','13800000802'],['other','member','13800000803']]){
    const id=randomUUID();users[name]=id;
    db.prepare("INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,?,?,'g1',?,?,0,1,?,?)").run(id,name,phone,role,passwordHash,stamp,stamp);
    const response=await app.inject({method:'POST',url:'/api/auth/token/login',headers:{'x-haomai-request':'web'},payload:{phone,password:'NativeFixture2026',deviceId:'native-'+name,clientVersion:'1.2.0-baokuan.1'}});
    assert.equal(response.statusCode,200,response.body);
    headers[name]={authorization:'Bearer '+response.json().token,'x-device-id':'native-'+name,'x-haomai-ai-bridge':'1'};
  }
});
afterEach(async()=>{assert.equal(outbound,0);await app.close();db.close();});
const native=(who='member')=>({...headers[who],'sec-haomai-native':'1'});
async function request(path:string,body?:unknown,who='member',isNative=false){return app.inject({method:body===undefined?'GET':'POST',url:'/api'+path,headers:isNative?native(who):headers[who],...(body===undefined?{}:{payload:body as any})});}
function ready(){settings.update({key,sph:{token}});const s=settings.read();settings.tested('model',s.revision,true,5);}
async function open(){const r=await request('/workspace/chats/open',{from:'text',text:'朋友来吃牛肉丸。',sourceProduct:'牛肉丸'});assert.equal(r.statusCode,200,r.body);return r.json();}
async function generate(chat:any){return request('/workspace/chats/'+chat.id+'/action',{action:'generate',mode:'rewrite',expectedVersion:chat.version});}
async function claim(need:any,who='member',digest=need.requestHash){return request('/device/ai-jobs/'+need.jobId+'/claim',{requestHash:digest},who,true);}
async function finish(need:any,value:unknown){const c=await claim(need);assert.equal(c.statusCode,200,c.body);assert.deepEqual(c.json().request,need.request);return request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:value});}

test('credentials are native-token-only; public settings stay write-only; disabled/revoked/wrong devices fail',async()=>{
  ready();
  assert.equal((await request('/device/ai-credentials')).statusCode,403);
  const browser=await app.inject({method:'GET',url:'/api/device/ai-credentials',headers:{...native(),origin:'http://localhost','sec-fetch-site':'same-origin'}});
  assert.equal(browser.statusCode,403);assert.equal(browser.body.includes(key),false);
  const r=await request('/device/ai-credentials',undefined,'member',true);
  assert.equal(r.statusCode,200,r.body);assert.equal(r.json().key,key);assert.equal(r.json().sph.token,token);assert.equal(r.json().expiresAt,stamp+330_000);assert.equal(r.json().remixReasoning,'low');assert.equal(r.headers['cache-control'],'no-store');
  const publicSettings=await request('/admin/ai-settings',undefined,'admin');assert.equal(publicSettings.body.includes(key),false);assert.equal(publicSettings.body.includes(token),false);
  const auditCount=(db.prepare('SELECT COUNT(*) n FROM audit_logs').get() as any).n;
  await request('/device/ai-credentials',undefined,'member',true);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM audit_logs').get() as any).n,auditCount);
  const wrong=await app.inject({method:'GET',url:'/api/device/ai-credentials',headers:{...native(),'x-device-id':'other-device'}});assert.equal(wrong.statusCode,403);
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(users.member);assert.equal((await request('/device/ai-credentials',undefined,'member',true)).statusCode,401);
  db.prepare("UPDATE users SET status='active' WHERE id=?").run(users.member);db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=?').run(stamp,users.member);
  assert.equal((await request('/device/ai-credentials',undefined,'member',true)).statusCode,401);
});

test('one-use jobs bind actor, device and request; results are idempotent and pending work does not mutate a chat',async()=>{
  ready();const c=await open(),pending=await generate(c);assert.equal(pending.statusCode,200,pending.body);const need=pending.json().needModel;assert.ok(need?.jobId);
  assert.equal((db.prepare('SELECT version FROM conversations WHERE id=?').get(c.id) as any).version,c.version);
  assert.equal((await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(drafts)})).statusCode,409);
  assert.equal((await claim(need,'other')).statusCode,404);
  assert.equal((await claim(need,'member','0'.repeat(64))).statusCode,409);
  const claims=await Promise.all([claim(need),claim(need)]);assert.deepEqual(claims.map(r=>r.statusCode).sort(),[200,409]);
  const result=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(drafts)});assert.equal(result.statusCode,200,result.body);assert.equal(result.json().state.cards.length,3);
  const repeat=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(drafts)});assert.equal(repeat.statusCode,200,repeat.body);assert.equal(repeat.json().version,result.json().version);
  const changed=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw({...drafts,note:'changed'})});assert.equal(changed.statusCode,409);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM ai_usage').get() as any).n,1);
  assert.equal((db.prepare('SELECT request_json FROM native_ai_jobs WHERE id=?').get(need.jobId) as any).request_json,'');
});

test('invalid JSON produces one new job; bad format and success are billed once without storing text in usage',async()=>{
  ready();const pending=(await generate(await open())).json();const retry=await finish(pending.needModel,raw('not JSON'));
  assert.equal(retry.statusCode,200,retry.body);assert.ok(retry.json().needModel);assert.notEqual(retry.json().needModel.jobId,pending.needModel.jobId);
  const result=await finish(retry.json().needModel,raw(drafts));assert.equal(result.statusCode,200,result.body);assert.equal(result.json().state.cards.length,3);
  const rows=db.prepare('SELECT * FROM ai_usage ORDER BY rowid').all() as any[];assert.deepEqual(rows.map(r=>r.success),[0,1]);assert.ok(rows.every(r=>r.finished===1&&r.action==='出稿'));
  assert.equal(JSON.stringify(rows).includes('牛肉丸'),false);
});

test('one repair job maps multiple bad cards by index and replayed receipts never bill again',async()=>{
  ready();const c=await open(),initial=(await generate(c)).json().needModel;
  const input={...drafts,cards:[{label:'问句',text:'字'.repeat(8)},drafts.cards[1],{label:'结果',text:'牛肉丸'+'字'.repeat(20)}]};
  const repair=(await finish(initial,raw(input))).json().needModel;assert.ok(repair);
  const fixed=raw({cards:[{index:3,text:'牛肉丸煮好就能吃。'},{index:1,text:'牛肉丸应该怎么选？'}]});
  const result=await finish(repair,fixed);assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(result.json().state.cards.map((d:any)=>d.versions[0]),drafts.cards.map(c=>c.text));
  const repeat=await request(repair.resultPath,{action:'modelResult',jobId:repair.jobId,raw:fixed});
  assert.equal(repeat.statusCode,200,repeat.body);assert.equal(repeat.json().version,result.json().version);
  assert.deepEqual((db.prepare('SELECT action,success,finished FROM ai_usage ORDER BY rowid').all() as any[]).map(r=>[r.action,r.success,r.finished]),[['出稿',1,1],['补稿',1,1]]);
});

test('native failures give a Chinese proxy message; changed chats reject stale results',async()=>{
  ready();let c=await open(),need=(await generate(c)).json().needModel;assert.equal((await claim(need)).statusCode,200);
  const failed=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,error:{code:'AI_NETWORK'}});assert.equal(failed.statusCode,200,failed.body);assert.equal(failed.json().failed,true);assert.match(failed.json().state.msgs.at(-1).text,/代理开着没有/);
  c=failed.json();need=(await generate(c)).json().needModel;assert.equal((await claim(need)).statusCode,200);
  const edit=await request('/workspace/chats/'+c.id+'/action',{action:'source',expectedVersion:c.version,text:'刚修改的原文，不能被旧回复覆盖。'});assert.equal(edit.statusCode,200,edit.body);
  const stale=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(drafts)});assert.equal(stale.statusCode,409);
  assert.equal((db.prepare('SELECT source_text FROM conversations WHERE id=?').get(c.id) as any).source_text,'刚修改的原文，不能被旧回复覆盖。');
});

test('第6轮：隐藏时尚未返回的模型结果不能复活稿件，已预留用量不删',async()=>{
  ready();const c=await open(),need=(await generate(c)).json().needModel;assert.equal((await claim(need)).statusCode,200);
  const hidden=await app.inject({method:'DELETE',url:'/api/workspace/chats/'+c.id,headers:headers.member});assert.equal(hidden.statusCode,200,hidden.body);
  const row=db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id);
  const late=await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(drafts)});assert.equal(late.statusCode,404,late.body);
  assert.deepEqual(db.prepare('SELECT * FROM conversations WHERE id=?').get(c.id),row);
  const usage=db.prepare('SELECT * FROM ai_usage').all() as any[];assert.equal(usage.length,1);assert.equal(usage[0].finished,1);
  const next=await open();assert.notEqual(next.id,c.id);assert.equal(next.hotId,c.hotId);
});

test('第6轮：已完成模型回执在隐藏后不可重放旧稿，原费用记录不变',async()=>{
  ready();const c=await open(),need=(await generate(c)).json().needModel,result=await finish(need,raw(drafts));assert.equal(result.statusCode,200,result.body);
  const usage=db.prepare('SELECT * FROM ai_usage').all();assert.equal(usage.length,1);
  assert.equal((await app.inject({method:'DELETE',url:'/api/workspace/chats/'+c.id,headers:headers.member})).statusCode,200);
  assert.equal((await request(need.resultPath,{action:'modelResult',jobId:need.jobId,raw:raw(drafts)})).statusCode,404);
  assert.deepEqual(db.prepare('SELECT * FROM ai_usage').all(),usage);assert.equal((await request('/workspace')).json().chats.length,0);
});

test('ten-minute jobs expire and settings changes prevent an old job from being sent',async()=>{
  ready();let c=await open(),need=(await generate(c)).json().needModel;stamp+=10*60*1000+1;assert.equal((await claim(need)).statusCode,410);
  need=(await generate(c)).json().needModel;settings.update({model:'new-model'});assert.equal((await claim(need)).statusCode,409);
});

test('仅 remix-plan 整次为20分钟，任务继承期限，其他类型及用量回执仍10分钟',async()=>{
  ready();const jobs=new NativeAiJobs(settings),actor={userId:users.member,deviceId:'native-member'};
  const start=stamp,remix=jobs.begin(actor,'remix-plan',randomUUID(),'fixture',{},'/workspace/remix/plan');
  assert.equal(remix.expiresAt,start+20*60_000);
  let need:any;
  await assert.rejects(jobs.chatContent(remix,'混剪排句',[{role:'user',content:'合成'}],text=>text),error=>{
    if(!(error instanceof NativeModelRequired))return false;need=error.needModel;return true;
  });
  assert.equal(need.expiresAt,remix.expiresAt);
  for(const kind of ['chat-action','product-shots','benchmark-background']){
    assert.equal(jobs.begin(actor,kind,randomUUID(),'fixture',{},'/fixture').expiresAt,start+10*60_000);
  }
  const usage=jobs.reserveUsage(actor,randomUUID(),'transcribe',{duration:1,bytes:100});
  assert.equal(usage.expiresAt,start+10*60_000);
  stamp=start+11*60_000;jobs.purge();
  assert.equal(jobs.operation(actor,remix.id).expiresAt,remix.expiresAt);
  assert.equal(jobs.claim(actor,need.jobId,need.requestHash).expiresAt,remix.expiresAt);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM native_ai_operations').get() as any).n,1);
  const returned=jobs.acceptResult(actor,need.jobId,raw('延时成功'));
  assert.equal(await jobs.chatContent(returned,'混剪排句',[{role:'user',content:'合成'}],text=>text),'延时成功');
  jobs.complete(returned,{ok:true});
  const recorded=db.prepare("SELECT success,finished FROM ai_usage WHERE action='混剪排句'").all();
  assert.deepEqual(recorded,[{success:1,finished:1}]);
});

test('延长排句不增加用量预留；20分钟过期时才结算失败并清理，反复清理幂等',async()=>{
  ready();const jobs=new NativeAiJobs(settings),actor={userId:users.member,deviceId:'native-member'},start=stamp;
  const op=jobs.begin(actor,'remix-plan',randomUUID(),'fixture',{},'/workspace/remix/plan');
  let need:any;
  await assert.rejects(jobs.chatContent(op,'混剪排句',[{role:'user',content:'合成'}],text=>text),error=>{
    if(!(error instanceof NativeModelRequired))return false;need=error.needModel;return true;
  });
  const usage=()=>db.prepare('SELECT * FROM ai_usage').all() as any[];
  assert.equal(usage().length,1);assert.equal(usage()[0].finished,0);
  stamp=start+11*60_000;jobs.purge();assert.equal(usage()[0].finished,0);
  stamp=start+20*60_000-1;assert.equal(jobs.operation(actor,op.id).id,op.id);jobs.purge();assert.equal(usage()[0].finished,0);
  stamp++;assert.throws(()=>jobs.claim(actor,need.jobId,need.requestHash),(e:any)=>e.code==='AI_JOB_EXPIRED');
  jobs.purge();assert.equal(usage().length,1);assert.equal(usage()[0].finished,1);assert.equal(usage()[0].success,0);
  assert.equal(usage()[0].elapsed_ms,20*60_000);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM native_ai_jobs').get() as any).n,0);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM native_ai_operations').get() as any).n,0);
  const settled=usage();jobs.purge();assert.deepEqual(usage(),settled);
});

test('usage reservations check quota before work and stable receipts dedupe after an offline day',async()=>{
  ready();settings.update({dailyLimit:1});const id=randomUUID(),reserve={phase:'reserve',id,kind:'transcribe',duration:1,bytes:100};
  const first=await request('/device/ai-usage',reserve,'member',true);assert.equal(first.statusCode,200,first.body);assert.equal(first.json().request.response_format,'verbose_json');
  assert.equal((await request('/device/ai-usage',{...reserve,id:randomUUID()},'member',true)).statusCode,429);
  stamp+=24*60*60*1000;
  assert.equal((await request('/device/ai-usage',reserve,'member',true)).statusCode,409);
  const completed={phase:'complete',id,ok:true,ms:37};assert.equal((await request('/device/ai-usage',completed,'member',true)).statusCode,200);
  assert.equal((await request('/device/ai-usage',completed,'member',true)).statusCode,200);
  assert.equal((await request('/device/ai-usage',{...completed,ms:38},'member',true)).statusCode,409);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM ai_usage').get() as any).n,1);
  assert.equal((db.prepare('SELECT success FROM ai_usage').get() as any).success,1);
  assert.equal((await request('/device/ai-usage',{...reserve,id:randomUUID()},'member',true)).statusCode,200);
});

test('admin tests are prepared and recorded by native requests; a browser gets a hint, not an error or a bill',async()=>{
  settings.update({key,sph:{token}});
  const browser=await request('/admin/ai-settings/test',{kind:'model'},'admin');assert.equal(browser.statusCode,200,browser.body);assert.equal(browser.json().nativeRequired,true);assert.match(browser.json().message,/好麦里打开/);assert.equal((db.prepare('SELECT COUNT(*) n FROM ai_usage').get() as any).n,0);
  const prepared=await request('/admin/ai-settings/test',{kind:'model'},'admin',true);assert.equal(prepared.statusCode,200,prepared.body);const ticket=prepared.json().nativeTest;
  assert.equal(settings.ready(),false);const success=await request('/admin/ai-settings/test-result',{id:ticket.id,ok:true,ms:10},'admin',true);assert.equal(success.statusCode,200,success.body);assert.equal(settings.ready(),true);
  const another=(await request('/admin/ai-settings/test',{kind:'model'},'admin',true)).json().nativeTest;settings.update({key:key+'-rotated'});
  assert.equal((await request('/admin/ai-settings/test-result',{id:another.id,ok:true,ms:20},'admin',true)).statusCode,409);assert.equal(settings.ready(),false);
});

test('the same job flow supports remix completeJson and records the existing per-user limit as 混剪排句',async()=>{
  ready();const jobs=new NativeAiJobs(settings),actor={userId:users.member,deviceId:'native-member'};
  const input={purpose:'remix-plan' as const,messages:[{role:'user',content:'只输出合成镜头计划JSON'}]};
  const options={kind:'remix-plan',subjectId:'synthetic-plan',contextHash:'unchanged-plan',input,resultPath:'/workspace/synthetic-remix-result'};
  const run=(options:any)=>runNativeAiAction(jobs,actor,options,flow=>new RelayClient(settings,undefined,60000,jobs,flow).completeJson(actor.userId,flow.input));
  const pending=await run(options) as any;assert.ok(pending.needModel);assert.equal((await claim(pending.needModel)).statusCode,200);
  const value=await run({...options,result:{jobId:pending.needModel.jobId,raw:raw({clips:['a','b']})}}) as any;assert.deepEqual(JSON.parse(value.raw),{clips:['a','b']});
  assert.equal((db.prepare('SELECT action FROM ai_usage').get() as any).action,'混剪排句');
});


test('clone recognition and rewrite replay keep request order and persist verified facts only after completion',async()=>{
 ready();const c=await open(),product='测试新产品',sourceLines=[{sourceLine:1,text:'这款很好。',start:0,end:2}];
 const first=await request('/workspace/chats/'+c.id+'/action',{action:'clone-lines',expectedVersion:c.version,product,sourceLines,productImages:['data:image/jpeg;base64,AAAA'],facts:['售价99元'],lineAction:'all'});
 assert.equal(first.statusCode,200,first.body);const recognition=first.json().needModel;assert.ok(recognition);
 const next=await finish(recognition,raw({product,facts:['售价9元']}));assert.equal(next.statusCode,200,next.body);assert.ok(next.json().needModel);
 assert.equal(db.prepare('SELECT facts_json FROM product_facts WHERE user_id=? AND product=?').get(users.member,product),undefined);
 const done=await finish(next.json().needModel,raw({lines:[{sourceLine:1,original:sourceLines[0].text,text:'只要九元。'}],changed:[1]}));
 assert.equal(done.statusCode,200,done.body);assert.equal(done.json().lines[0].text,noPriceCallToAction);
 assert.deepEqual(JSON.parse((db.prepare('SELECT facts_json FROM product_facts WHERE user_id=? AND product=?').get(users.member,product) as any).facts_json),['售价9元']);
});

test('11-10 逐句仿写: the original comes from the source, extra keys are ignored, and a draft that breaks a rule is retried with what to fix',async()=>{
 ready();const c=await open(),productId=randomUUID(),product='牛肉丸';
 const sourceLines=[{sourceLine:1,text:'朋友来吃牛肉丸。',start:0,end:2},{sourceLine:2,text:'今天报89元。',start:2,end:4}];
 db.prepare('INSERT INTO library_products(id,name,created_at,updated_at,demo,price_cents) VALUES(?,?,?,?,1,5900)').run(productId,product,stamp,stamp);
 const review=await request('/library/products/'+productId+'/clone-price-review',{expectedPrice:59});assert.equal(review.statusCode,200,review.body);
 const first=await request('/workspace/chats/'+c.id+'/action',{action:'clone-lines',cloneRequestId:review.json().requestId,expectedVersion:c.version,product,sourceLines,lineAction:'all'});assert.equal(first.statusCode,200,first.body);
 db.prepare('UPDATE library_products SET price_cents=7900 WHERE id=?').run(productId);
 const retry=await finish(first.json().needModel,raw({lines:[{sourceLine:1,original:'朋友来吃牛肉丸',text:'朋友来了就煮牛肉丸。'},{sourceLine:2,text:'今天只要89元，带回家。'}],changed:[1,2]}));
 assert.equal(retry.statusCode,200,retry.body);const ask=retry.json().needModel;assert.ok(ask);
 const last=ask.request.messages.at(-1).content;assert.match(last,/刚才那版没通过检查/);assert.match(last,/到手价 59 元/);
 // Echoed originals that differ in punctuation, a missing changed list and extra keys no longer sink a good draft.
 const done=await finish(ask,raw({lines:[{sourceLine:1,original:'朋友来吃牛肉丸',text:'朋友来了就煮牛肉丸。',why:'更口语'},{sourceLine:2,text:'今天只要59元，带回家。'}],note:'改好了'}));
 assert.equal(done.statusCode,200,done.body);assert.deepEqual(done.json().lines.map((l:any)=>l.original),sourceLines.map(l=>l.text));assert.deepEqual(done.json().changed,[1,2]);
});

test('clone lines use the existing native AI roundtrip, preserve mappings and leave ordinary drafts unchanged',async()=>{
 ready();const c=await open(),sourceLines=[{sourceLine:1,text:'朋友来吃牛肉丸。',start:0,end:2},{sourceLine:2,text:'趁活动带回家。',start:2,end:4}];
 const first=await request('/workspace/chats/'+c.id+'/action',{action:'clone-lines',expectedVersion:c.version,sourceLines,lineAction:'replace',sourceLine:1,targetLines:sourceLines.map(l=>({sourceLine:l.sourceLine,original:l.text,text:l.text}))});assert.equal(first.statusCode,200,first.body);const need=first.json().needModel;assert.ok(need);assert.ok(JSON.stringify(need.request).includes('逐句仿写'));
 const result=await finish(need,raw({lines:[{sourceLine:1,original:sourceLines[0].text,text:'朋友来了，就煮牛肉丸。'},{sourceLine:2,original:sourceLines[1].text,text:sourceLines[1].text}],changed:[1]}));assert.equal(result.statusCode,200,result.body);assert.deepEqual(result.json().changed,[1]);assert.equal(result.json().lines[1].text,sourceLines[1].text);assert.equal((db.prepare('SELECT version FROM conversations WHERE id=?').get(c.id) as any).version,c.version);
});

 test('clone line guards reject unverified numbers, medical words and edits outside the selected sentence',async()=>{
 const sourceLines=[{sourceLine:1,text:'朋友来吃牛肉丸。',start:0,end:2},{sourceLine:2,text:'趁活动带回家。',start:2,end:4}],targetLines=sourceLines.map(l=>({sourceLine:l.sourceLine,original:l.text,text:l.text}));
 for(const text of ['只要9元','这款能治病','吃这个药']){const ai={chat:async(_u:any,_a:any,_m:any,validate:any)=>validate({lines:[{...targetLines[0],text},targetLines[1]],changed:[1]})};await assert.rejects(rewriteCloneLines(ai as any,'fixture',{sourceLines,targetLines,price:59,facts:['90元'],sourceLine:1}));}
 // 11-10: a sentence that was not asked for keeps its text instead of throwing the whole draft away.
 const ai={chat:async(_u:any,_a:any,_m:any,validate:any)=>validate({lines:[{...targetLines[0],text:'朋友来了，煮一锅牛肉丸。'},{...targetLines[1],text:'偷偷改了另一句'}],changed:[1,2]})};const kept=await rewriteCloneLines(ai as any,'fixture',{sourceLines,targetLines,sourceLine:1});
 assert.equal(kept.lines[1].text,targetLines[1].text);assert.deepEqual(kept.changed,[1]);
 });
