import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {coverCache,missingCover} from '../media/cover-cache.js';
import {registerBenchmarkPreviews} from './benchmark-previews-routes.js';
import {randomUUID} from 'node:crypto';
import {createReadStream,existsSync,lstatSync,mkdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError,DAY,audit} from '../../auth/auth.js';
import {beijingDay} from '../ai/ai-settings.js';
import type {RelayClient} from '../ai/ai-client.js';
import {requireAiBridge,requireNativeAiRequest,runNativeAiAction} from '../ai/native-ai.js';
import {modelResultAction} from '../../../shared/workspace/workspace.js';
import {benchmarkDto,benchmarkRow,benchmarkWorkspace,categories,festivalDate,festivalList,findDuplicate,fingerprint,mayEdit,productCatalog,readSetting,reconcileBenchmarkVideos,writeSetting} from './benchmark-domain.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
declare module 'fastify' {
  interface FastifyInstance {
    /** The benchmark blocks /api/workspace carries (added by the hook below), for its 304 tag. */
    benchmarkWorkspaceBlocks?:(req:FastifyRequest)=>Record<string,unknown>;
    reconcileWorkspaceBenchmarks?:(at:number)=>void;
  }
}
const uuid=z.string().uuid(),category=z.string().trim().min(1).max(100);
const count=z.union([z.number().finite().nonnegative(),z.string().trim().max(40)]).nullable();
const stats=z.object({likes:count.optional(),shares:count.optional(),favorites:count.optional(),comments:count.optional()}).strict();
function normalizedStats(value:z.infer<typeof stats>){return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==null).map(([k,raw])=>{const text=String(raw).replaceAll(',',''),n=Number.parseFloat(text);if(!Number.isFinite(n)||n<0)throw new ApiError(400,'COUNT_INVALID','点赞转发的数不对');const value=Math.round(n*(text.includes('亿')?1e8:text.includes('万')?1e4:1));if(!Number.isSafeInteger(value))throw new ApiError(400,'COUNT_INVALID','点赞转发的数太大了');return [k,{raw:String(raw),value}];}));}
const share=z.string().max(4096).default('').refine(v=>!v||/^https:\/\/(?:[a-z0-9-]+\.)*(?:douyin\.com|iesdouyin\.com|weixin\.qq\.com)\//i.test(v),'请贴抖音或视频号分享链接');
const collectInput=z.object({platform:z.enum(['douyin','wechat','file']),dedupKey:z.string().max(240).nullable().optional(),shareUrl:share,shortUri:z.string().max(160).default(''),title:z.string().trim().max(2000).default(''),author:z.string().max(200).default(''),duration:z.number().finite().nonnegative().max(7200).default(0),coverId:uuid.optional(),text:z.string().trim().min(1).max(100000),category,categorySource:z.enum(['ai','person']).default('person'),originalProduct:z.string().max(200).default(''),why:z.string().max(2000).default(''),stats:stats.default({})}).strict();
export function backgroundTask(db:LedgerDatabase,at:number,ready:boolean){
  if(!ready)return null;
  const products=productCatalog(db,at),old=readSetting(db,'product-categories-v1',{}),hash=fingerprint(products);
  let task=products.length&&old.fingerprint!==hash?{kind:'categories',fingerprint:hash}:null;
  const cats=categories(db),festivalHash=fingerprint({categories:cats,revision:readSetting(db,'festival-rematch-v1',0)});
  if(!task&&cats.length&&readSetting(db,'festival-category-fingerprint-v1')!==festivalHash)task={kind:'festivals',fingerprint:festivalHash};
  const lease=readSetting(db,'benchmark-background-lease-v1',{}),failed=readSetting(db,'benchmark-background-failed-v1',{});
  if(task&&failed.fingerprint===task.fingerprint&&failed.until>at)return null;
  return lease.until>at?null:task;
}
// 11-16 21:07–22:17: the model call for 后台品类 failed on one 好麦 every time, the lease was cleared at once, and that
// 好麦 took the same task again on its next poll: 139 calls in 70 minutes. The same content now waits 10 min, 1 h,
// 6 h, then a day after each failure; a change to products or categories makes a new task that starts at once.
const BACKGROUND_BACKOFF=[10*60000,60*60000,6*60*60000,24*60*60000];
function noteBackgroundFailure(db:LedgerDatabase,task:any,at:number,error:unknown){
  if(!task?.fingerprint)return;
  const old=readSetting(db,'benchmark-background-failed-v1',{}),count=old.fingerprint===task.fingerprint?(Number(old.count)||0)+1:1;
  const wait=BACKGROUND_BACKOFF[Math.min(count,BACKGROUND_BACKOFF.length)-1];
  writeSetting(db,'benchmark-background-failed-v1',{fingerprint:task.fingerprint,kind:task.kind,count,until:at+wait},at);
  console.warn(JSON.stringify({msg:'benchmark background failed',kind:task.kind,code:error instanceof ApiError?error.code:'',count,retryMinutes:wait/60000}));
}
export function registerBenchmarks(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,admin:Guard,ai:RelayClient){
  reconcileBenchmarkVideos(db,now());
  const native:Guard=async req=>{await auth(req);requireNativeAiRequest(req);if(req.auth!.user.role!=='member')throw new ApiError(403,'COLLECT_NATIVE','请由同事在好麦里收进来');};
  const device:Guard=async req=>{await auth(req);requireAiBridge(req);if(req.auth!.user.role!=='member')throw new ApiError(403,'COLLECT_NATIVE','请由同事在好麦里收进来');};
  registerBenchmarkPreviews(app,db,config,now,auth,native,admin);
  const dto=(r:any,req:FastifyRequest,detail=false)=>benchmarkDto(db,r,req.auth!.user,now(),detail);
  const addCollector=(r:any,req:FastifyRequest)=>db.prepare('INSERT OR IGNORE INTO benchmark_collectors VALUES(?,?,?,?)').run(r.id,req.auth!.user.id,req.auth!.user.group_id,now());
  const workspaceBlocks=(req:FastifyRequest)=>({benchmark:benchmarkWorkspace(db,req.auth!.user,now()),benchmarkBackground:req.auth!.session.kind==='token'&&req.auth!.user.role==='member'?backgroundTask(db,now(),ai.settings.ready()):null});
  // 11-09: /api/workspace counts these two blocks in its 304 tag (workspace.ts). Before, a new 组长派的 benchmark or
  // background task changed nothing the tag saw, so open 好麦 kept getting 304 and the old blocks.
  app.decorate('benchmarkWorkspaceBlocks',workspaceBlocks);
  app.decorate('reconcileWorkspaceBenchmarks',(at:number)=>reconcileBenchmarkVideos(db,at));
  app.addHook('preSerialization',async(req,_reply,payload)=>{
    if(req.auth&&req.url.startsWith('/api/')){
      if(!['GET','HEAD'].includes(req.method))reconcileBenchmarkVideos(db,now());
      if(req.url.split('?')[0]==='/api/workspace'&&payload&&typeof payload==='object'){
        reconcileBenchmarkVideos(db,now());
        Object.assign(payload,workspaceBlocks(req));
      }
    }
    return payload;
  });
  app.get('/api/benchmarks',{preHandler:auth},async req=>{
    const q=z.object({q:z.string().max(200).default(''),category:z.string().max(100).optional(),platform:z.enum(['douyin','wechat','file']).optional(),days:z.coerce.number().int().min(0).max(36500).default(30),scope:z.enum(['company','group','mine']).default('company'),sort:z.enum(['new','shares','imitations','hits']).default('new'),cursor:z.coerce.number().int().min(0).default(0),festival:z.string().max(100).optional()}).strict().parse(req.query),u=req.auth!.user,at=now();
    const festival=q.festival?festivalList(db,at).find(f=>f.id===q.festival):null;
    const all=(db.prepare('SELECT * FROM benchmarks WHERE deleted_at IS NULL AND demo=? ORDER BY created_at DESC,id DESC').all(u.demo) as any[]);
    let rows=all.filter(r=>(!q.days||r.created_at>=at-q.days*DAY)&&(!q.category||r.category===q.category)&&(!q.platform||r.platform===q.platform)&&(!q.q||[r.title,r.author,r.text].some(v=>v.toLowerCase().includes(q.q.toLowerCase())))&&(!festival||festival.products.includes(r.category))&&(q.scope==='company'||!!db.prepare('SELECT 1 FROM benchmark_collectors WHERE benchmark_id=? AND '+(q.scope==='mine'?'user_id':'group_id')+'=?').get(r.id,q.scope==='mine'?u.id:u.group_id))).map(r=>dto(r,req));
    if(q.sort!=='new')rows.sort((a,b)=>{const score=(r:any)=>q.sort==='shares'?(r.currentStats.shares?.value??r.initialStats.shares?.value??-1):q.sort==='hits'?r.hits:r.imitations;return score(b)-score(a)||b.createdAt-a.createdAt||b.id.localeCompare(a.id);});
    const total=rows.length,items=rows.slice(q.cursor,q.cursor+60);
    return {categoryCounts:Object.fromEntries([...new Set(all.map(r=>r.category))].map(name=>[name,all.filter(r=>r.category===name).length])),items,total,nextCursor:q.cursor+60<total?q.cursor+60:null,summary:{weekHits:(db.prepare("SELECT COUNT(*) n FROM benchmark_hot_entries h JOIN benchmark_videos bv ON bv.video_id=h.video_id JOIN benchmarks b ON b.id=bv.benchmark_id JOIN videos v ON v.id=h.video_id WHERE b.demo=? AND v.status='published' AND v.published_at>=?").get(u.demo,at-7*DAY) as any).n,total:all.length,weekNew:all.filter(r=>r.created_at>=at-7*DAY).length,mine:(db.prepare('SELECT COUNT(*) n FROM benchmark_collectors c JOIN benchmarks b ON b.id=c.benchmark_id WHERE c.user_id=? AND b.deleted_at IS NULL').get(u.id) as any).n,imitated:(db.prepare('SELECT COUNT(*) n FROM conversations WHERE user_id=? AND benchmark_id IS NOT NULL AND benchmark_first_generated_at IS NOT NULL').get(u.id) as any).n},...benchmarkWorkspace(db,u,at)};
  });
  app.get('/api/benchmarks/ranking',{preHandler:auth},async req=>{
    const q=z.object({period:z.enum(['month','week','all']).default('month'),sort:z.enum(['imitations','plays']).default('imitations')}).parse(req.query),at=now(),date=new Date(at+8*3600000),start=q.period==='all'?0:q.period==='week'?at-7*DAY:Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)-8*3600000;
    const rows=new Map<string,any>();
    for(const b of db.prepare('SELECT * FROM benchmarks WHERE demo=?').all(req.auth!.user.demo) as any[]){
      let r=rows.get(b.first_user_id);if(!r){const who=db.prepare('SELECT u.name,g.name groupName FROM users u LEFT JOIN groups g ON g.id=? WHERE u.id=?').get(b.first_group_id,b.first_user_id) as any;r={id:b.first_user_id,name:who.name,group:who.groupName||'',imitations:0,published:0,hits:0,plays:0};rows.set(b.first_user_id,r);}
      r.imitations+=(db.prepare('SELECT COUNT(*) n FROM conversations WHERE benchmark_id=? AND benchmark_first_generated_at>=?').get(b.id,start) as any).n;
      const details=dto(b,req,true);for(const v of details.videos||[])if(v.published_at>=start&&v.status==='published'){r.published++;r.plays+=v.plays;if(v.hot)r.hits++;}
    }
    return {items:[...rows.values()].filter(r=>r.imitations||r.published).sort((a,b)=>(q.sort==='plays'?b.plays-a.plays:b.imitations-a.imitations)||b.hits-a.hits||a.id.localeCompare(b.id))};
  });
  app.post('/api/benchmarks/check',{preHandler:device},async req=>{
    const i=z.object({dedupKey:z.string().max(240).optional(),shareUrl:share,text:z.string().max(100000).optional(),keys:z.array(z.string().max(240)).max(100).optional(),record:z.boolean().default(false)}).strict().parse(req.body);
    if(i.keys)return {items:(db.prepare('SELECT * FROM benchmarks WHERE deleted_at IS NULL AND demo=?').all(req.auth!.user.demo) as any[]).filter(r=>i.keys!.includes(r.dedup_key)||i.keys!.includes(r.share_url)).map(r=>dto(r,req))};
    const found=findDuplicate(db,i,req.auth!.user.demo);if(found&&i.record)addCollector(found,req);return {duplicate:!!found,item:found?dto(found,req,true):null};
  });
  app.post('/api/benchmarks',{preHandler:device,bodyLimit:500000},async req=>{
    const input=collectInput.parse(req.body),u=req.auth!.user;
    if(input.platform==='file'&&(input.dedupKey||input.shareUrl||Object.keys(input.stats).length))throw new ApiError(400,'FILE_SOURCE','拖进来的视频只收封面和口播，不带平台数');
    const key=input.dedupKey||null;
    if(key&&!new RegExp('^'+input.platform+':[^\\s]{1,220}$').test(key))throw new ApiError(400,'DEDUP_KEY','作品编号和平台对不上');
    if(input.coverId&&!db.prepare('SELECT 1 FROM benchmark_covers WHERE id=? AND user_id=?').get(input.coverId,u.id))throw new ApiError(403,'COVER_SCOPE','只能使用自己提取的封面');
    const result=db.transaction(()=>{
      const prior=findDuplicate(db,{...input,dedupKey:key},u.demo);if(prior){addCollector(prior,req);return {item:dto(prior,req,true),duplicate:true};}
      const id=randomUUID(),at=now(),data=JSON.stringify(normalizedStats(input.stats)),auto=input.platform==='wechat'&&Object.keys(normalizedStats(input.stats)).length>0;
      db.prepare(`INSERT INTO benchmarks(id,platform,dedup_key,share_url,short_uri,title,author,duration,cover_id,text,category,category_source,original_product,why,initial_stats,current_stats,stats_at,refresh_status,first_user_id,first_group_id,created_at,updated_at,demo) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,input.platform,key,input.shareUrl,input.shortUri,input.title||input.text.split(/[。！？\n]/)[0].slice(0,2000),input.author,input.duration,input.coverId||null,input.text,input.category,input.categorySource,input.originalProduct,input.why,data,data,at,auto?'auto':'once',u.id,u.group_id,at,at,u.demo);
      const row=benchmarkRow(db,id);addCollector(row,req);return {item:dto(row,req,true),duplicate:false};
    })();return result;
  });
  app.get('/api/benchmarks/:id',{preHandler:auth},async req=>dto(benchmarkRow(db,uuid.parse((req.params as any).id),req.auth!.user),req,true));
  app.patch('/api/benchmarks/:id',{preHandler:auth},async req=>{
    const row=benchmarkRow(db,uuid.parse((req.params as any).id),req.auth!.user),i=z.object({category:category.optional(),text:z.string().trim().min(1).max(100000).optional()}).strict().parse(req.body);
    if(!mayEdit(db,req.auth!.user,row))throw new ApiError(403,'BENCHMARK_SCOPE','只有收的人、组长和管理员可以改');
    db.prepare('UPDATE benchmarks SET category=?,category_source=?,text=?,updated_at=? WHERE id=?').run(i.category??row.category,i.category?'person':row.category_source,i.text??row.text,now(),row.id);return dto(benchmarkRow(db,row.id),req,true);
  });
  app.delete('/api/benchmarks/:id',{preHandler:auth},async req=>{
    const row=benchmarkRow(db,uuid.parse((req.params as any).id),req.auth!.user),u=req.auth!.user;
    if(!mayEdit(db,u,row))throw new ApiError(403,'BENCHMARK_SCOPE','只能取消自己收的对标');
    return db.transaction(()=>{const n=(db.prepare('SELECT COUNT(*) n FROM benchmark_collectors WHERE benchmark_id=?').get(row.id) as any).n;
      if(u.role==='member'&&n>1){db.prepare('DELETE FROM benchmark_collectors WHERE benchmark_id=? AND user_id=?').run(row.id,u.id);return {removed:true,deleted:false};}
      db.prepare('UPDATE benchmarks SET deleted_at=?,deleted_by=?,updated_at=? WHERE id=?').run(now(),u.id,now(),row.id);audit(db,u,'delete_benchmark',row.id,{},now());return {removed:true,deleted:true};})();
  });
  app.post('/api/benchmarks/:id/assign',{preHandler:auth},async req=>{
    const u=req.auth!.user,row=benchmarkRow(db,uuid.parse((req.params as any).id),req.auth!.user),i=z.object({assigneeId:uuid,note:z.string().max(1000).default('')}).strict().parse(req.body);
    if(u.role!=='leader')throw new ApiError(403,'ASSIGN_ROLE','只有组长可以派人仿写');
    if(!db.prepare("SELECT 1 FROM users WHERE id=? AND group_id=?"+isolatedSql(' AND demo=?')+" AND role='member' AND status='active'").get(i.assigneeId,u.group_id,...isolatedParams(u.demo)))throw new ApiError(403,'ASSIGN_SCOPE','只能派给本组在用的同事');
    const old=db.prepare('SELECT id FROM benchmark_assignments WHERE benchmark_id=? AND assignee_id=? AND removed_at IS NULL').get(row.id,i.assigneeId) as any;
    if(old)db.prepare('UPDATE benchmark_assignments SET created_at=?,note=?,actor_id=? WHERE id=?').run(now(),i.note,u.id,old.id);
    else db.prepare('INSERT INTO benchmark_assignments VALUES(?,?,?,?,?,?,NULL)').run(randomUUID(),row.id,i.assigneeId,u.id,i.note,now());return {assigned:true};
  });
  app.post('/api/workspace/benchmark-cover',{preHandler:native,bodyLimit:4*1024*1024},async req=>{
    const part=await req.file({limits:{files:1,parts:1,fields:0,fileSize:3*1024*1024}});if(!part||!['image/jpeg','image/png'].includes(part.mimetype))throw new ApiError(400,'COVER_IMAGE','封面只收 JPG 或 PNG');
    const bytes=await part.toBuffer();if(part.file.truncated)throw new ApiError(413,'COVER_LIMIT','封面最多3MB');let output:Buffer|undefined;
    try{for(const quality of [85,70,50,30]){const image=await sharp(bytes,{limitInputPixels:24000000,failOn:'error'}).rotate().resize({width:480,height:854,fit:'inside',withoutEnlargement:true}).jpeg({quality}).toBuffer();if(image.length<=150*1024){output=image;break;}}}catch{throw new ApiError(400,'COVER_IMAGE','这张封面读不了');}
    if(!output)throw new ApiError(413,'COVER_LIMIT','封面压缩后仍太大');const dir=resolve(config.dataDir,'media');mkdirSync(dir,{recursive:true});if(lstatSync(dir).isSymbolicLink())throw new ApiError(503,'MEDIA_PATH','媒体目录暂时不可用');
    const id=randomUUID(),filename=id+'.jpg',file=resolve(dir,filename);writeFileSync(file,output,{flag:'wx'});try{db.prepare('INSERT INTO benchmark_covers VALUES(?,?,?,?,?)').run(id,req.auth!.user.id,filename,output.length,now());}catch(e){unlinkSync(file);throw e;}return {coverId:id,coverUrl:'/api/benchmark-covers/'+id};
  });
  app.get('/api/benchmark-covers/:id',{preHandler:auth},async(req,reply)=>{
    const row=db.prepare(permissionFlags.isolateDemo?'SELECT c.* FROM benchmark_covers c JOIN users u ON u.id=c.user_id WHERE c.id=? AND u.demo=?':'SELECT * FROM benchmark_covers WHERE id=?').get(uuid.parse((req.params as any).id),...isolatedParams(req.auth!.user.demo)) as any;
    const missing=()=>{missingCover(reply);throw new ApiError(404,'NOT_FOUND','封面没找到');};
    if(!row||row.user_id!==req.auth!.user.id&&!db.prepare('SELECT 1 FROM benchmarks WHERE cover_id=? AND deleted_at IS NULL AND demo=?').get(row.id,req.auth!.user.demo)&&!db.prepare('SELECT 1 FROM conversations WHERE user_id=? AND source_img=?').get(req.auth!.user.id,'/api/benchmark-covers/'+row.id))return missing();
    const file=resolve(config.dataDir,'media',row.filename);if(!existsSync(file)||lstatSync(file).isSymbolicLink())return missing();return coverCache(reply).type('image/jpeg').send(createReadStream(file));
  });
  app.get('/api/admin/festivals',{preHandler:admin},async()=>({items:festivalList(db,now()),categories:categories(db)}));
  const festivalInput=z.object({name:z.string().trim().min(1).max(80),kind:z.string().max(30),rule:z.string().max(100).regex(/^(?:fixed:\d{1,2}-\d{1,2}|lunar:(?:\d{1,2}-\d{1,2}|eve)|nth:\d{1,2}-[1-5]-[0-6])$/),lead:z.number().int().refine(n=>[3,5,7,10,14].includes(n)).default(7),remind:z.boolean().default(true),theme:z.string().max(2000).default(''),products:z.array(category).max(4).default([])}).strict();
  const festivalPatchInput=festivalInput.extend({lead:festivalInput.shape.lead.unwrap(),remind:festivalInput.shape.remind.unwrap(),theme:festivalInput.shape.theme.unwrap(),products:festivalInput.shape.products.unwrap()}).partial();
  const validateRule=(rule:string)=>{for(let year=new Date(now()).getFullYear();year<new Date(now()).getFullYear()+6;year++)try{festivalDate(rule,year);return;}catch{}throw new ApiError(400,'FESTIVAL_RULE','这个日子算不了，请检查月份和日期');};
  app.post('/api/admin/festivals',{preHandler:admin},async req=>{const i=festivalInput.parse(req.body);validateRule(i.rule);const id=randomUUID();db.prepare("INSERT INTO festivals VALUES(?,?,?,?,?,?,?,?,?,0,1000,?,?)").run(id,i.name,i.kind,i.rule,i.lead,+i.remind,i.theme,JSON.stringify(i.products),'admin',req.auth!.user.id,now());return {id};});
  app.patch('/api/admin/festivals/:id',{preHandler:admin},async req=>{
    const id=z.string().max(100).parse((req.params as any).id),old=db.prepare('SELECT * FROM festivals WHERE id=?').get(id) as any;if(!old)throw new ApiError(404,'NOT_FOUND','节日没找到');
    const i=festivalPatchInput.parse(req.body);if(old.builtin&&(i.rule||i.name||i.kind))throw new ApiError(400,'BUILTIN_FESTIVAL','内置节日只能改提醒和产品');if(i.rule)validateRule(i.rule);
    db.prepare('UPDATE festivals SET name=?,kind=?,rule=?,lead=?,remind=?,theme=?,products_json=?,product_source=?,updated_by=?,updated_at=? WHERE id=?').run(i.name??old.name,i.kind??old.kind,i.rule??old.rule,i.lead??old.lead,i.remind===undefined?old.remind:+i.remind,i.theme??old.theme,JSON.stringify(i.products??JSON.parse(old.products_json)),i.products?'admin':old.product_source,req.auth!.user.id,now(),id);return {saved:true};
  });
  app.delete('/api/admin/festivals/:id',{preHandler:admin},async req=>{const id=z.string().max(100).parse((req.params as any).id),r=db.prepare('SELECT builtin FROM festivals WHERE id=?').get(id) as any;if(!r)throw new ApiError(404,'NOT_FOUND','节日没找到');if(r.builtin)throw new ApiError(400,'BUILTIN_FESTIVAL','内置节日只能关提醒');db.prepare('DELETE FROM festivals WHERE id=?').run(id);return {deleted:true};});
  app.post('/api/admin/festivals/rematch',{preHandler:admin},async()=>{writeSetting(db,'festival-rematch-v1',randomUUID(),now());return {queued:true};});
  app.post('/api/workspace/benchmark-identify',{preHandler:device},async req=>{
    const actor=requireAiBridge(req),result=(req.body as any)?.action==='modelResult'?modelResultAction.parse(req.body):undefined;
    const input=result?null:z.object({title:z.string().max(2000),text:z.string().min(1).max(100000)}).strict().parse(req.body);
    if(!result&&!ai.settings.ready())return {category:'',sure:false,product:''};
    const op=result?ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'benchmark-identify',subjectId:actor.userId}):ai.jobs.begin(actor,'benchmark-identify',actor.userId,fingerprint(input),input,'/workspace/benchmark-identify');
    if(op.cached!==undefined)return op.cached;const data=op.input,names=categories(db).map(c=>c.name);
    if(!ai.settings.ready()){ai.jobs.discard(op);return {category:'',sure:false,product:''};}
    try{const value=await ai.forOperation(op).chat(actor.userId,'认对标品类',[{role:'user',content:`下面是一条抖音或视频号带货短视频的标题和口播文案。判断它在卖哪一类产品。\n只能从【品类表】里挑一个；都不像就写空，不要硬挑。\n【品类表】${names.join('、')}\n【标题】${data.title||'无'}\n【口播】${data.text}\n只输出 JSON：{"category":"品类名或空","sure":true或false,"product":"原片里说的产品名，没说就写空"}`}],v=>z.object({category:z.string(),sure:z.boolean(),product:z.string().max(200)}).parse(v));const checked={...value,category:names.includes(value.category)?value.category:'',sure:names.includes(value.category)&&value.sure};return ai.jobs.complete(op,checked);}catch(e){if((e as any).needModel)return {needModel:(e as any).needModel};ai.jobs.discard(op);throw e;}
  });
  app.post('/api/workspace/benchmark-background',{preHandler:native},async req=>{
    const actor=requireNativeAiRequest(req),result=(req.body as any)?.action==='modelResult'?modelResultAction.parse(req.body):undefined;
    let op;
    if(result)op=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'benchmark-background',subjectId:'company'});
    else{const task=backgroundTask(db,now(),ai.settings.ready());if(!task)return {done:true};op=ai.jobs.begin(actor,'benchmark-background','company',task.fingerprint,task,'/workspace/benchmark-background');writeSetting(db,'benchmark-background-lease-v1',{until:now()+5*60000,operationId:op.id},now());}
    if(op.cached!==undefined)return op.cached;
    try{
      const task=op.input,cats=categories(db),products=productCatalog(db,now());
      const target=festivalList(db,now()).filter(f=>f.source!=='admin');
      const prompt=task.kind==='categories'?`下面是我们公司在卖的产品全名，一行一个。把它们归成品类：\n- 品类名 2 到 6 个字，不带牌子（修正、诺特兰德、诺特、药知堂、九芝堂、仁和、森林季节、牛友约这类都去掉）。\n- 同一种东西归到一起，比如“修正骨胶原维D”“诺特骨胶原”都归“骨胶原”。本来不同的东西不要合并。\n- 已经在用的品类名能用就继续用：${cats.map(c=>c.name).join('、')||'无'}\n${products.join('\n')}\n只输出 JSON：{"categories":[{"name":"骨胶原","products":["修正骨胶原维D","诺特骨胶原"]}]}`:`下面是一年里的节日、节气，每个后面写了这一天能借什么说。再给你我们在卖的产品品类。\n给每个节日挑最适合借这一天来卖的品类，最多 4 个，按合适程度排；没有合适的就给空。只能从品类表里挑。\n按“这一天大家关心什么”来配，不要硬凑；保健食品不能往治病上靠。\n【品类表】${cats.map(c=>c.name).join('、')}\n【节日】\n${target.map(f=>f.id+'｜'+f.name+'｜'+f.theme).join('\n')}\n只输出 JSON：{"matches":[{"id":"lidong","products":["骨胶原","鱼油"]}]}`;
      const value:any=await ai.forOperation(op).chat(actor.userId,task.kind==='categories'?'后台品类':'后台节日',[{role:'user',content:prompt}],v=>{
        if(task.kind==='categories'){
          const value=z.object({categories:z.array(z.object({name:z.string().min(2).max(6),products:z.array(z.string()).min(1)})).max(5000)}).strict().parse(v),used=value.categories.flatMap(c=>c.products);
          if(new Set(used).size!==used.length||used.some(p=>!products.includes(p))||new Set(value.categories.map(c=>c.name)).size!==value.categories.length||value.categories.some(c=>/修正|诺特兰德|诺特|药知堂|九芝堂|仁和|森林季节|牛友约/.test(c.name)))throw Error('category mapping');
          for(const product of products.filter(p=>!used.includes(p))){
            const base=product.replace(/修正|诺特兰德|诺特|药知堂|九芝堂|仁和|森林季节|牛友约/g,'').replace(/[\p{P}\p{Z}\p{S}\s]/gu,'').slice(0,6)||'未分品类';let name=base.length<2?base+'类':base,n=2;
            while(value.categories.some(c=>c.name===name)){const suffix=String(n++);name=base.slice(0,6-suffix.length)+suffix;}
            value.categories.push({name,products:[product]});
          }
          return value;
        }
        const value=z.object({matches:z.array(z.object({id:z.string(),products:z.array(z.string()).max(4)})).max(200)}).strict().parse(v);
        if(value.matches.length!==target.length||new Set(value.matches.map(m=>m.id)).size!==target.length||value.matches.some(m=>!target.some(f=>f.id===m.id)))throw Error('festival mapping');
        value.matches=value.matches.map(m=>({...m,products:[...new Set(m.products.filter(p=>cats.some(c=>c.name===p)))]}));
        return value;
      });
      db.transaction(()=>{
        const lease=readSetting(db,'benchmark-background-lease-v1',{});if(lease.operationId!==op.id)throw new ApiError(409,'BACKGROUND_STALE','这次已由另一台好麦处理');
        if(task.kind==='categories'){
          if(task.fingerprint!==fingerprint(productCatalog(db,now())))throw new ApiError(409,'BACKGROUND_STALE','产品刚有变化');
          writeSetting(db,'product-categories-v1',{categories:value.categories,fingerprint:task.fingerprint},now());
        }else{
          if(task.fingerprint!==fingerprint({categories:cats,revision:readSetting(db,'festival-rematch-v1',0)}))throw new ApiError(409,'BACKGROUND_STALE','品类刚有变化');
          for(const match of value.matches)db.prepare("UPDATE festivals SET products_json=?,product_source='ai',updated_at=? WHERE id=? AND product_source<>'admin'").run(JSON.stringify([...new Set(match.products.filter((p:string)=>cats.some(c=>c.name===p)))]),now(),match.id);
          writeSetting(db,'festival-category-fingerprint-v1',task.fingerprint,now());
        }
        writeSetting(db,'benchmark-background-lease-v1',{},now());writeSetting(db,'benchmark-background-failed-v1',{},now());
      })();return ai.jobs.complete(op,{done:true});
    }catch(e){if((e as any).needModel)return {needModel:(e as any).needModel};const lease=readSetting(db,'benchmark-background-lease-v1',{});if(lease.operationId===op.id)writeSetting(db,'benchmark-background-lease-v1',{},now());
      // 409: another 好麦 took it, the content changed, or the call is still running — not a failure of this task.
      if(!(e instanceof ApiError&&e.status===409))noteBackgroundFailure(db,op.input,now(),e);
      ai.jobs.discard(op);throw e;}
  });
  app.post('/api/workspace/benchmark-capabilities',{preHandler:native},async req=>{const i=z.object({statistics:z.boolean(),stableId:z.boolean(),fields:z.array(z.string().regex(/^[A-Za-z0-9_.]{1,160}$/)).max(200)}).strict().parse(req.body);const old=readSetting(db,'benchmark-cloud-capabilities-v1',{});writeSetting(db,'benchmark-cloud-capabilities-v1',{statistics:!!old.statistics||i.statistics,stableId:!!old.stableId||i.stableId,fields:[...new Set([...(old.fields||[]),...i.fields])].slice(0,200)},now());return {saved:true};});
  app.post('/api/workspace/benchmark-refresh/claim',{preHandler:native},async req=>{
    const {publishing}=z.object({publishing:z.boolean()}).strict().parse(req.body);if(publishing)return {items:[]};const deviceId=req.auth!.session.device_id!,key='benchmark-refresh-device-'+fingerprint(deviceId),day=beijingDay(now()),old=readSetting(db,key,{day,count:0});let count=old.day===day?old.count:0;
    return db.transaction(()=>{const rows=db.prepare("SELECT * FROM benchmarks WHERE platform='wechat' AND refresh_status IN ('auto','missed') AND short_uri<>'' AND deleted_at IS NULL AND created_at>=? AND COALESCE(refresh_at,created_at)<=? AND demo=? AND COALESCE(refresh_claim_at,0)<=? ORDER BY COALESCE(refresh_at,created_at),id LIMIT ?").all(now()-30*DAY,now()-3*DAY,req.auth!.user.demo,now()-5*60000,Math.max(0,10-count)) as any[];for(const r of rows)db.prepare('UPDATE benchmarks SET refresh_claim_at=?,refresh_claim_device=? WHERE id=?').run(now(),deviceId,r.id);count+=rows.length;writeSetting(db,key,{day,count},now());return {items:rows.map(r=>({id:r.id,shareUrl:r.share_url,shortUri:r.short_uri}))};})();
  });
  app.post('/api/workspace/benchmark-refresh/result',{preHandler:native},async req=>{
    const i=z.object({id:uuid,stats:stats.optional(),failed:z.boolean().default(false)}).strict().parse(req.body),row=benchmarkRow(db,i.id,req.auth!.user),deviceId=req.auth!.session.device_id!;
    if(row.refresh_claim_device!==deviceId||!row.refresh_claim_at||row.refresh_claim_at<now()-5*60000)throw new ApiError(409,'REFRESH_CLAIM','这次刷新已经过期');
    const key='benchmark-refresh-last-'+fingerprint(deviceId),last=readSetting(db,key,0);if(last&&now()-last<5000)throw new ApiError(429,'REFRESH_GAP','稍等5秒再交下一条');
    const data=i.stats?normalizedStats(i.stats):{};db.prepare('UPDATE benchmarks SET current_stats=?,refresh_status=?,refresh_at=?,refresh_claim_device=NULL,refresh_claim_at=NULL WHERE id=?').run(!i.failed&&Object.keys(data).length?JSON.stringify(data):row.current_stats,i.failed||!Object.keys(data).length?'missed':'auto',now(),row.id);writeSetting(db,key,now(),now());return {saved:true};
  });
}
