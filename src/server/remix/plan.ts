import type {EditorialProvider} from '../modules/ai/ai-editorial.js';
import type {RemixPlanRequest, RemixPlanReply} from '../../shared/publish/remix.js';
import {buildSpliceCatalog} from './spliceCatalog.js';
import {buildSpliceSegmentationMessages, compileSemanticSpliceCatalogs} from './spliceSemanticCatalog.js';
import {buildSplicePlanningMessages, buildSpliceAuditMessages, MIN_SCRIPT_FUSION_REPLACEMENTS} from './splicePlanner.js';
import {validateScriptFusionModelResponse} from './splicePlanValidator.js';
import {SpliceUserError} from './remix-contracts.js';
import type {CopywritingChatMessage} from './chat.js';

/** Same segmentation, bounded repair, deterministic validation and final audit as ce6c4d93.
 * Only the model transport has changed: it is the workspace's EditorialProvider. */
export async function planRemix(provider: EditorialProvider, input: RemixPlanRequest, signal: AbortSignal): Promise<RemixPlanReply> {
  buildSpliceCatalog(input.a,'a');buildSpliceCatalog(input.b,'b');
  if(!provider.completeJson)throw new Error('混剪排句还没开通，找管理员');
  let modelName='';
  const complete=async(messages:CopywritingChatMessage[])=>{
    signal.throwIfAborted();
    let abort:()=>void=()=>{};
    const stopped=new Promise<never>((_,reject)=>{abort=()=>reject(new Error('aborted'));signal.addEventListener('abort',abort,{once:true});});
    try {
      const result=await Promise.race([provider.completeJson!({purpose:'remix-plan',messages,signal}),stopped]);
      signal.throwIfAborted();const serialized=JSON.stringify(result.raw);
      if(!serialized||Buffer.byteLength(serialized)>256*1024)throw new Error('response too large');
      modelName=(result.modelName||modelName).slice(0,200);return typeof result.raw==='string'?JSON.parse(result.raw):result.raw;
    }finally{signal.removeEventListener('abort',abort);}
  };
  const segmentationMessages=buildSpliceSegmentationMessages({asrA:input.a,asrB:input.b});
  let segmentation=await complete(segmentationMessages),catalogs:ReturnType<typeof compileSemanticSpliceCatalogs>;
  const compile=(raw:unknown)=>{
    const value=compileSemanticSpliceCatalogs({asrA:input.a,asrB:input.b,raw});
    if(value.catalogA.length<MIN_SCRIPT_FUSION_REPLACEMENTS*2+1||value.catalogB.length<MIN_SCRIPT_FUSION_REPLACEMENTS)throw new SpliceUserError('可安全替换的完整意群不足');
    return value;
  };
  try{catalogs=compile(segmentation);}catch(error){
    segmentation=await complete([...segmentationMessages,{role:'assistant',content:JSON.stringify(segmentation)},{role:'user',content:JSON.stringify({reviewTask:'repair-failed-segmentation',validationError:error instanceof Error?error.message:'分句不完整',instruction:'依据原文重新分句，完整覆盖所有 token，不改写，不把完整句子拆散，返回完整 JSON。'})}]);
    catalogs=compile(segmentation);
  }
  const planning={...catalogs,durationA:input.a.durationSeconds,durationB:input.b.durationSeconds,variation:input.variation,targetDurationSeconds:Math.min(input.a.durationSeconds,input.b.durationSeconds)};
  let repairUsed=false;
  const validated=async(raw:unknown,messages:CopywritingChatMessage[])=>{
    try{return {raw,plan:validateScriptFusionModelResponse({...planning,raw})};}
    catch(error){
      if(!(error instanceof SpliceUserError)||repairUsed)throw error;repairUsed=true;
      const serialized=JSON.stringify(raw);
      const repaired=await complete([...messages,...(Buffer.byteLength(serialized)<=64*1024?[{role:'assistant' as const,content:serialized}]:[]),{role:'user',content:JSON.stringify({reviewTask:'repair-failed-fusion',validationError:error.message,instruction:'上一版未通过。依据完整原文和明确的失败原因重新规划或修订，返回完整 JSON。拒绝时重新核对真实原因，不能将边界不足、质量问题或优惠差异归因于产品不同；必须修正具体范围而非只把 qualityChecks 改为 true。'})}]);
      return {raw:repaired,plan:validateScriptFusionModelResponse({...planning,raw:repaired})};
    }
  };
  const messages=buildSplicePlanningMessages(planning),draft=await validated(await complete(messages),messages);
  const audit=buildSpliceAuditMessages({...planning,draftRaw:draft.raw,draftPlan:draft.plan});
  const final=await validated(await complete(audit),audit);
  return {schemaVersion:1,segmentation,plan:final.raw,modelName};
}
