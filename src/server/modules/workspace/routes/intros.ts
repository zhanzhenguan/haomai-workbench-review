import { z } from "zod";
import { ApiError } from "../../../auth/auth.js";
import { resolveAccountId } from "../../../auth/account-identity.js";
import { uuid } from "../../../../shared/workspace/workspace.js";
import { WORKSPACE_INTRO_BATCH_SIZE, introError, type IntroContextResult } from "../../../../shared/intro.js";
import { introEnabled, introList, introTalentPortrait, rankIntroChoices, requireSelectableIntro, suggestIntro } from "../../intro/intros.js";
import { introProductCatalog } from "../../intro/intro-products.js";
import { fixedIntroForVideo, introAllowed, introTalentResolver } from "../../intro/intro-talent.js";
import { publishingAccount } from "../../publish/publish-accounts.js";
import { editableRepeat } from "../../publish/publish-repeats.js";
import { ownVideo } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerIntroRoutes(ctx: WorkspaceContext) {
  const { app, db, config, now, auth } = ctx;
  app.post('/api/workspace/intros/context',{preHandler:auth},async (req,reply)=>{
    const u=req.auth!.user,enabled=introEnabled(db,req);
    if(!enabled)return {enabled:false,items:[]};
    const hasMode=req.body!==null&&typeof req.body==='object'&&Object.hasOwn(req.body,'mode');
    const input=z.object({
      mode:z.enum(['summary','picker']).optional(),
      items:z.array(z.object({videoId:uuid,repeat:z.literal(true).optional(),accountId:uuid.nullable().optional(),overrideId:uuid.optional()}).strict()).max(hasMode?WORKSPACE_INTRO_BATCH_SIZE:2000),
    }).strict().parse(req.body);
    const at=now(),cache=new Map<string,ReturnType<typeof introList>>();
    const productCatalog=introProductCatalog(db,u.demo),resolveProduct=productCatalog.forGroup(u.group_id);
    const ranked=new Map<string,{choices:ReturnType<typeof rankIntroChoices>;suggestion:ReturnType<typeof suggestIntro>}>();
    const fixedForVideo=fixedIntroForVideo(db,u.demo),portraits=new Map<string,ReturnType<typeof introTalentPortrait>>(),talents=introTalentResolver(db,u.demo);
    const groups=db.prepare('SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id').all(u.demo) as {id:string;name:string}[];
    const getAccount=db.prepare('SELECT group_id FROM accounts WHERE id=? AND demo=?');
    const getSelection=db.prepare('SELECT intro_id FROM video_intros WHERE video_id=?');
    const getFailure=db.prepare(`SELECT p.intro_error_code code,p.intro_id introId,p.publication_id publicationId,p.message,i.name
      FROM publish_items p LEFT JOIN intros i ON i.id=p.intro_id
      WHERE p.video_id=? AND p.repeat_id IS ? AND (p.account_id=? OR ?='') AND p.result='failed' AND p.intro_error_code IS NOT NULL
      ORDER BY p.updated_at DESC,p.rowid DESC LIMIT 1`);
    reply.header('cache-control','private, no-store');
    const contextFor=(item:typeof input.items[number]):IntroContextResult=>{
      try {
        const repeat=item.repeat?editableRepeat(db,u,item.videoId):undefined;
        const v=ownVideo(db,u,repeat?.video_id??item.videoId);
        if(v.status!=='ready'&&!repeat)throw new ApiError(409,'STATE_CHANGED','这条片子的状态变了，请刷新后再试');
        const accountRef=repeat?item.accountId:item.accountId??v.account_id;
        let accountId=accountRef?resolveAccountId(db,accountRef):'';
        if(accountId){
          try{publishingAccount(db,u,accountId);}
          catch(error){
            // Older callers can still read general choices without using an inaccessible implicit account.
            if(input.mode||item.accountId||!(error instanceof ApiError)||error.status!==403)throw error;
            accountId='';
          }
        }
        const account=accountId?getAccount.get(accountId,u.demo) as {group_id:string}|undefined:undefined;
        const groupId=account?.group_id||u.group_id||'',talentId=talents.forVideo(v.id,accountId||null);
        if(!cache.has(accountId))cache.set(accountId,introList(db,config,u.demo,at,accountId,true,undefined,productCatalog));
        const entries=cache.get(accountId)!,selection=getSelection.get(v.id) as {intro_id:string|null}|undefined;
        const product=resolveProduct(v.product,true);
        const key=JSON.stringify([accountId,talentId,product]);
        if(!ranked.has(key))ranked.set(key,{choices:rankIntroChoices(entries,talentId,product),suggestion:suggestIntro(entries,groupId,product,talentId)});
        const {choices,suggestion}=ranked.get(key)!;
        if(talentId&&!portraits.has(talentId))portraits.set(talentId,introTalentPortrait(db,config,u.demo,talentId,at));
        const fixedIntro=fixedForVideo(v.id);
        const failure=getFailure.get(v.id,repeat?.id??null,accountId,accountId) as {code:string;introId:string|null;name:string|null;publicationId:string;message:string}|undefined;
        const failedIntro=failure&&entries.find(i=>i.id===failure.introId);
        if(failure&&failedIntro&&!introAllowed(failedIntro,talentId)){failure.introId=null;failure.name=null;}
        // Hiding product-specific candidates must not unset an explicit choice.
        const selectable=(id:string|null|undefined)=>id?entries.find(i=>i.id===id&&!i.deletedAt&&introAllowed(i,talentId))??null:null;
        const selected=selectable(selection?.intro_id);
        return {videoId:item.videoId,talentId,talent:talentId?portraits.get(talentId)??null:null,product,
          ...(input.mode==='summary'?{}:{choices}),fixedIntro:fixedIntro===true,fixedIntroKnown:fixedIntro!==undefined,selected,
          ...(item.overrideId?{override:selectable(item.overrideId)}:{}),
          selectionInvalid:!!selection?.intro_id&&!selected,
          explicit:!!selection,suggestion:fixedIntro?null:suggestion,failure:failure||null};
      } catch(error) {
        if(!(error instanceof ApiError))throw error;
        return {videoId:item.videoId,error:{code:error.code,message:error.message}};
      }
    };
    const items:IntroContextResult[]=[];
    for(let start=0;start<input.items.length;start+=WORKSPACE_INTRO_BATCH_SIZE){
      if(start)await new Promise<void>(resolve=>setImmediate(resolve));
      items.push(...input.items.slice(start,start+WORKSPACE_INTRO_BATCH_SIZE).map(contextFor));
    }
    return {enabled:true,groups,items};
  });
  app.patch('/api/workspace/intros/selection',{preHandler:auth},async req=>{
    if(!introEnabled(db,req))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    const u=req.auth!.user,input=z.object({items:z.array(z.object({videoId:uuid,introId:uuid.nullable(),accountId:uuid.nullable().optional()}).strict()).min(1).max(2000)}).strict().parse(req.body);
    db.transaction(()=>{for(const item of input.items){const v=ownVideo(db,u,item.videoId);if(v.status!=='ready')throw new ApiError(409,'STATE_CHANGED','只能给可以发的片子选开头');
      if(item.accountId)publishingAccount(db,u,item.accountId);
      if(item.introId)requireSelectableIntro(db,u.demo,item.introId,v.id,item.accountId??v.account_id);
      db.prepare('INSERT INTO video_intros VALUES(?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET intro_id=excluded.intro_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(v.id,item.introId,u.id,now());
    }}).immediate();return {ok:true};
  });
  app.patch('/api/workspace/publish-records/:publicationId/intro',{preHandler:auth},async req=>{
    if(!introEnabled(db,req))throw new ApiError(409,'INTRO_HOST_OLD','请更新好麦');
    const u=req.auth!.user,input=z.object({introId:uuid.nullable()}).strict().parse(req.body),publicationId=uuid.parse((req.params as any).publicationId);
    db.transaction(()=>{
      const p=db.prepare('SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=? AND j.user_id=?').get(publicationId,u.id) as any;
      if(!p)throw new ApiError(403,'PUBLICATION_SCOPE','发布记录不属于你');
      if(p.result!=='failed'||!p.not_started||!introError(p.intro_error_code))throw new ApiError(409,'INTRO_RETRY_STATE','这条还不能重发');
      if(input.introId)requireSelectableIntro(db,u.demo,input.introId,p.video_id,p.account_id);
      db.prepare('UPDATE publish_items SET intro_id=?,intro_error_code=NULL WHERE id=?').run(input.introId,p.id);
      if(!p.repeat_id)db.prepare('INSERT INTO video_intros VALUES(?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET intro_id=excluded.intro_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(p.video_id,input.introId,u.id,now());
    }).immediate();return {ok:true};
  });
}