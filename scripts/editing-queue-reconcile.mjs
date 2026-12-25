import {readdir,readFile,mkdir,writeFile,lstat,realpath} from 'node:fs/promises';
import {resolve,join,dirname,basename,relative,isAbsolute,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {completionCacheEntry,loadCompletionCache,readCompletion,saveCompletionCache} from './editing-queue-completion.mjs';
import {queueReason} from './editing-queue-reason.mjs';

const states={queued:'queued',pending:'queued',waiting:'queued',running:'running',processing:'running',editing:'running',
  completed:'awaiting_import',done:'awaiting_import',ready:'awaiting_import',success:'awaiting_import',succeeded:'awaiting_import',
  unmatched:'returned',returned:'returned',rejected:'returned',failed:'failed',error:'failed',cancelled:'cancelled',canceled:'cancelled'};
// Old hosts report the batch UUID as part of the task ID.
const batchFor=v=>v.batchId || /^([a-f0-9-]{36})\.\d+$/i.exec(v.taskId)?.[1];
// Roots may be 剪辑协作 or its batches directory. No writes or recursive arbitrary traversal.
export async function readEditingQueues(roots,making,completionCache){
  if(!roots.length||roots.length>2)throw Error('请给一个或两个队列根目录');
  if(roots[1]&&resolve(roots[0]).toLowerCase()===resolve(roots[1]).toLowerCase())throw Error('两个队列根不能相同');
  const tasks=new Map(),warnings=[],unreadableBatches=new Set();
  const previous=completionCache?.entries,verified=new Map();
  let cached=0;
  const wanted=making && new Set(making.items.map(v=>v.taskId).filter(Boolean));
  const named=making?.items.filter(v=>v.taskId);
  const batchesWanted=named?.every(batchFor) ? new Set(named.map(batchFor)) : undefined;
  for(const root of roots){
    if(!(await lstat(resolve(root))).isDirectory())throw Error('队列根不是普通目录');
    let batches=join(resolve(root),'batches');
    try{await lstat(batches);}catch(e){if(e.code!=='ENOENT')throw e;if(basename(resolve(root)).toLowerCase()!=='batches')throw Error('队列根里没有 batches 目录');batches=resolve(root);}
    if((await lstat(batches)).isSymbolicLink())throw Error('队列根不能是符号链接');
    for(const batch of await readdir(batches,{withFileTypes:true})){
      if(batchesWanted&&!batchesWanted.has(batch.name))continue;
      if(!batch.isDirectory()&&!batch.isSymbolicLink())continue;
      const batchDir=join(batches,batch.name),items=join(batchDir,'items');
      let entries;
      try{
        if(batch.isSymbolicLink()||!(await lstat(items)).isDirectory())throw Error('任务目录不是普通目录');
        entries=await readdir(items,{withFileTypes:true});
      }catch(e){
        if(e.code!=='ENOENT')unreadableBatches.add(batch.name);
        continue;
      }
      for(const entry of entries){
        if(wanted&&!wanted.has(entry.name))continue;
        if(!entry.isDirectory()&&!entry.isSymbolicLink())continue;
        const itemDir=join(items,entry.name),path=join(itemDir,'status.json');
        let status,completion,statusAt,state='unknown',reason='任务状态暂时读不到或已损坏';
        try{
          if(entry.isSymbolicLink()||!(await lstat(path)).isFile())throw Error('状态文件不是普通文件');
          status=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));
        }catch{
          // Keep this task in the snapshot even when the file is occupied.
        }
        if(status&&typeof status==='object'){
          const raw=status.status??status.state;
          const withdrawn=status.status==='failed'&&status.cancellation?.schemaVersion===1&&status.cancellation?.effectiveStatus==='cancelled';
          state=withdrawn?'cancelled':Object.hasOwn(states,raw)?states[raw]:'unknown';
          if(state==='running')statusAt=Date.parse(status.updatedAt);
          reason=queueReason(state,status.message);
          if(state==='awaiting_import'){
            state='unknown';
            reason='交件暂未核对通过';
            if(!status.cancellation){
              try{
                const prior=previous?.get(entry.name);
                completion=await readCompletion(dirname(batches),batchDir,itemDir,batch.name,entry.name,status,prior);
                if(completion===prior?.result){
                  cached++;
                  verified.set(entry.name,prior);
                }else if(completionCache){
                  const record=completionCacheEntry(itemDir,status,completion);
                  if(record)verified.set(entry.name,record);
                }
                state='completed';
                reason=queueReason(state);
              }catch{
                // An unreadable or inconsistent delivery must be checked again next round.
              }
            }
          }
        }
        const row={taskId:entry.name,batchId:batch.name,state,reason,...(state==='running'?{statusAt}:{}),...(completion?{completion}:{})};
        if(!tasks.has(entry.name))tasks.set(entry.name,[]);tasks.get(entry.name).push(row);
        if(state==='unknown')warnings.push({taskId:entry.name,batchId:batch.name,reason});
      }
    }
  }
  if(completionCache)completionCache.entries=verified;
  return {tasks,warnings,unreadableBatches,singleRoot:roots.length===1,cached};
}
export function reconcileMaking(making,queues,observedAt=Date.now()){
  if(!Array.isArray(making.items))throw Error('making 清单缺少 items');
  const taskCounts=new Map();
  for(const v of making.items)if(v.taskId)taskCounts.set(v.taskId,(taskCounts.get(v.taskId)??0)+1);
  return {observedAt,items:making.items.map(v=>{
    let matches=v.taskId?queues.tasks.get(v.taskId)||[]:[];
    if(v.batchId)matches=matches.filter(t=>t.batchId===v.batchId);
    const identity={videoId:v.videoId,taskId:v.taskId??null,batchId:v.batchId??null,submittedAt:v.submittedAt,updatedAt:v.updatedAt};
    const unknown=reason=>({...identity,state:'unknown',reason});
    if(!v.taskId)return unknown('服务器缺少任务号，无法对账');
    const batchId=batchFor(v);
    if(batchId?queues.unreadableBatches?.has(batchId):queues.unreadableBatches?.size)return unknown('这批任务的目录暂时读不到');
    if(taskCounts.get(v.taskId)>1 || matches.length>1)return unknown('任务号重复，无法唯一对账');
    if(!matches.length)return {...identity,state:queues.singleRoot?'unknown':'missing',reason:'队列根里找不到这条任务'};
    const {state,statusAt,reason,completion}=matches[0];
    if(completion && completion.userId!==v.userId)return unknown('交件提交人和原卡不一致');
    if(state==='running' && (!Number.isFinite(statusAt)||statusAt>observedAt||statusAt<observedAt-2*3600_000))
      return unknown('缺少近期剪辑进度');
    return {...identity,state,reason,...(completion?{completion}:{})};
  })};
}
class QueueHttpError extends Error {}
export function scopeMaking(making,group){
  if(group===undefined)return making;
  if(!Array.isArray(making?.items)||making.items.some(v=>!Object.hasOwn(v,'groupId')))
    throw new QueueHttpError('按组对账需要带 groupId 的正在做清单');
  return {...making,items:making.items.filter(v=>v.groupId===group)};
}
export async function reconcileWithServer(baseUrl,roots,request=fetch,key,{completionCache,dryRun=false,group}={}){
  const base=new URL(baseUrl);
  if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw Error('服务器地址格式不对');
  if(key && (!/^[A-Za-z0-9_-]{40,100}$/.test(key)||base.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(base.hostname)))throw Error('钥匙格式或服务器地址不对');
  const prefix=key?'/api/editing-queue':'/api/admin/editing-queue';
  const options=key?{headers:{authorization:'Bearer '+key},redirect:'error'}:{credentials:'include'};
  const get=await request(new URL(prefix+'/making',base),{...options,signal:AbortSignal.timeout(60000)});
  if(!get.ok)throw new QueueHttpError(`${key?'对账':'管理员'}清单读取失败（${Number(get.status)}）`);
  const making=scopeMaking(await get.json(),group),observedAt=making.observedAt??Date.now(),queues=await readEditingQueues(roots,making,completionCache);
  const snapshot=reconcileMaking(making,queues,observedAt);
  const result={saved:0,skipped:0};
  const output={snapshot,warnings:queues.warnings,result,cached:queues.cached};
  if(dryRun)return output;
  // Leave room for UTF-8 reasons and manifests under the existing HTTP body limit.
  for(let start=0;start<Math.max(snapshot.items.length,1);start+=200){
    const chunk={observedAt,items:snapshot.items.slice(start,start+200)};
    const post=await request(new URL(prefix+'/snapshot',base),{...options,signal:AbortSignal.timeout(60000),method:'POST',
      headers:{...options.headers,'content-type':'application/json','x-haomai-request':'web'},body:JSON.stringify(chunk)});
    if(!post.ok)throw new QueueHttpError(`对账快照写入失败（${Number(post.status)}）`);
    const counts=await post.json();result.saved+=counts.saved??0;result.skipped+=counts.skipped??0;
  }
  return output;
}
export async function readQueueKey(path,read=readFile){
  const key=(await read(resolve(path),'utf8')).replace(/^\uFEFF/,'').trim();
  if(!/^[A-Za-z0-9_-]{40,100}$/.test(key))throw Error('钥匙文件格式不对');
  return key;
}

function within(root,path){
  const rel=relative(root,path);
  return !rel||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
}

// Resolve aliases even when the output file or its parent directory has not been created yet.
async function resolvedPath(path){
  try{return await realpath(path);}
  catch(err){
    if(err.code!=='ENOENT'||dirname(path)===path)throw err;
    return join(await resolvedPath(dirname(path)),basename(path));
  }
}

async function main(){
  const args=process.argv.slice(2),options={};
  const usage='用法：--root-a 路径 [--root-b 路径] [--dry-run] [--group 组号] [--making-json 清单.json | --server 地址 [--key-file 本机钥匙文件]] [--out 快照.json] [--cache 记录.json]';
  for(let i=0;i<args.length;i++){
    const name=args[i];
    if(Object.hasOwn(options,name))throw Error(usage);
    if(name==='--dry-run'){options[name]=true;continue;}
    if(!['--root-a','--root-b','--making-json','--server','--key-file','--out','--cache','--group'].includes(name)||!args[i+1]||args[i+1].startsWith('--'))throw Error(usage);
    options[name]=args[++i];
  }
  const dryRun=Boolean(options['--dry-run']);
  const group=options['--group'];
  if(group&&!options['--making-json']&&!options['--server'])throw Error(usage);
  if(!options['--root-a']||(options['--making-json']&&options['--server'])||(!dryRun&&!options['--making-json']&&!options['--server']))throw Error(usage);
  if(options['--key-file']&&!options['--server'])throw Error('钥匙文件只能和服务器模式一起用');
  const roots=[options['--root-a'],options['--root-b']].filter(Boolean);
  const out=resolve(options['--out']||join(process.env.HAOMAI_TASK_ARTIFACTS||'./.tmp/stats-backlog',`editing-queue-${Date.now()}.json`));
  const cachePath=resolve(options['--cache']||join(dirname(out),'completion-cache.json'));
  const rootPaths=roots.map(root=>resolve(root));
  const realRoots=await Promise.all(rootPaths.map(path=>resolvedPath(path)));
  const queueRoots=[...rootPaths,...realRoots].map(path=>basename(path).toLowerCase()==='batches'?dirname(path):path);
  const [realOut,realCache,...inputs]=await Promise.all([out,cachePath,options['--making-json'],options['--key-file']].filter(Boolean).map(path=>resolvedPath(resolve(path))));
  const outputDirs=await Promise.all([out,cachePath].map(path=>resolvedPath(dirname(path))));
  if(queueRoots.some(root=>[out,cachePath,realOut,realCache,...outputDirs].some(path=>within(root,path))))throw Error('报告和核对记录不能写入队列根');
  if(!relative(realOut,realCache)||inputs.some(path=>!relative(path,realOut)||!relative(path,realCache)))throw Error('报告、核对记录和输入文件必须使用不同路径');
  const completionCache={entries:await loadCompletionCache(cachePath)};
  let result;
  if(options['--server']){
    const key=options['--key-file']?await readQueueKey(options['--key-file']):undefined;
    result=await reconcileWithServer(options['--server'],roots,fetch,key,{completionCache,dryRun,group});
  }else{
    const making=options['--making-json']&&scopeMaking(JSON.parse((await readFile(resolve(options['--making-json']),'utf8')).replace(/^\uFEFF/,'')),group);
    const queues=await readEditingQueues(roots,making,completionCache);
    const snapshot=making?reconcileMaking(making,queues):{observedAt:Date.now(),items:[...queues.tasks.values()].flat()};
    result={snapshot,cached:queues.cached,result:{saved:0,skipped:0}};
  }
  await saveCompletionCache(cachePath,completionCache.entries);
  await mkdir(dirname(out),{recursive:true});await writeFile(out,JSON.stringify(result.snapshot,null,2));
  console.log(JSON.stringify({out,count:result.snapshot.items.length,unverified:result.snapshot.items.filter(i=>i.state==='unknown').length,...result.result,cached:result.cached}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(err=>{console.error(err instanceof QueueHttpError||err.message?.startsWith('用法：')?err.message:'对账未完成，请核对参数、队列目录权限和已有授权。');process.exitCode=1;});
