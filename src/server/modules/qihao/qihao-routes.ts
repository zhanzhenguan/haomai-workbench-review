import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {LedgerDatabase} from '../../db.js';
import {ApiError} from '../../auth/auth.js';
import {requireNativeAiRequest} from '../ai/ai-native-ai.js';
import {registerQihaoSources} from './qihao-sources-routes.js';
import type {VideoStorage} from '../../infra/config.js';
import {signCos} from '../video/video-preview-storage.js';
import {uuid} from '../../../shared/workspace/workspace.js';
import {qihaoBeijingDay} from '../../../shared/core/qihao.js';
import type {CopyLibrary} from '../library/library-copy-library.js';
import {qihaoPage,updateQihaoTalent,updateQihaoGate,excludeQihaoSource,removeQihaoAccount,qihaoPreparations,qihaoMadeNeeds,qihaoMainCandidates,recordQihaoMadeReport} from './qihao-qihao.js';

export function registerQihao(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,photo:(key:string|null)=>string|null,storage:VideoStorage|undefined,library?:CopyLibrary,douyinEnabled=false){
  const native=async(req:FastifyRequest)=>{await auth(req);requireNativeAiRequest(req);};
  registerQihaoSources(app,db,now,auth,native,storage,douyinEnabled);
  const signOriginal=(key:string)=>storage?signCos(storage,'GET',key,now()).url:null;
  const context=z.object({groupId:z.string().min(1).max(100),talentId:uuid});
  app.get('/api/qihao',{preHandler:auth},async req=>qihaoPage(db,req.auth!.user,now(),photo));
  app.patch('/api/qihao/talent',{preHandler:auth},async req=>{
    const input=context.extend({mainAccount:z.string().max(4000).optional(),selected:z.array(uuid).max(500),autoPublish:z.array(uuid).max(500).optional()}).strict().parse(req.body);
    updateQihaoTalent(db,req.auth!.user,now(),input);
    return qihaoPage(db,req.auth!.user,now(),photo);
  });
  app.patch('/api/qihao/gate',{preHandler:auth},async req=>{
    const input=z.object({groupId:z.string().min(1).max(100),gate:z.number().int().positive().max(1_000_000_000)}).strict().parse(req.body);
    updateQihaoGate(db,req.auth!.user,now(),input.groupId,input.gate);
    return qihaoPage(db,req.auth!.user,now(),photo);
  });
  app.post('/api/qihao/exclude',{preHandler:auth},async req=>{
    const input=context.extend({sourceId:uuid}).strict().parse(req.body);
    excludeQihaoSource(db,req.auth!.user,now(),input);
    return qihaoPage(db,req.auth!.user,now(),photo);
  });
  app.post('/api/qihao/remove',{preHandler:auth},async req=>{
    const {accountId}=z.object({accountId:uuid}).strict().parse(req.body);
    removeQihaoAccount(db,req.auth!.user,now(),accountId);
    return qihaoPage(db,req.auth!.user,now(),photo);
  });
  app.get('/api/qihao/preparations',{preHandler:native},async req=>{
    const query=z.object({days:z.enum(['1','2']).optional()}).strict().parse(req.query);
    return {items:qihaoPreparations(db,req.auth!.user,now(),undefined,query.days==='2')};
  });
  app.get('/api/qihao/auto-ready',{preHandler:native},async req=>({
    items:qihaoPreparations(db,req.auth!.user,now(),undefined,false,undefined,true).filter(slot=>slot.videoId),
  }));
  app.post('/api/qihao/auto-login-notice',{preHandler:native},async req=>{
    const {accountId}=z.object({accountId:uuid}).strict().parse(req.body);
    const day=qihaoBeijingDay(now());
    const claimed=db.prepare(`INSERT OR IGNORE INTO qihao_auto_login_notices(account_id,day)
      SELECT a.id,? FROM accounts a WHERE a.id=? AND a.user_id=? AND a.retired_at IS NULL
      AND EXISTS(SELECT 1 FROM qihao_slots s JOIN publish_items p ON p.qihao_slot_id=s.id
        WHERE s.account_id=a.id AND s.day=? AND p.qihao_auto=1
          AND (p.result='pending' OR (p.result='failed' AND p.message='要扫码')))`)
      .run(day,accountId,req.auth!.user.id,day);
    return {notify:claimed.changes===1};
  });
  app.get('/api/qihao/preparations/:id',{preHandler:native},async (req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {id}=z.object({id:uuid}).parse(req.params);
    const slot=qihaoPreparations(db,req.auth!.user,now(),id,true,signOriginal)[0];
    if(!slot)throw new ApiError(404,'QIHAO_SLOT','这条起号排片已变化');
    // The 1.2.41 host used previewUrl for its signed-only download branch.
    return slot.originalUrl?{...slot,previewUrl:slot.originalUrl,shareUrl:''}:slot;
  });
  app.get('/api/qihao/made-needs',{preHandler:native},async req=>{
    const actor=req.auth!.user,at=now(),needs=qihaoMadeNeeds(db,actor,at);
    if(!library||!needs.dailyLimit||!needs.items.some(item=>item.missing))return needs;
    const snapshot=await library.snapshot(actor.demo);
    return {...needs,items:needs.items.map(item=>{
      const candidates=[];
      if(item.missing){
        const usable=(kind:'benchmark'|'ours',id:string)=>{
          const source=(kind==='benchmark'?snapshot.benchmarks:snapshot.groups).get(id);
          const length=source?.text.trim().length??0;
          return source&&length>0&&length<=12000&&!!library.product(snapshot,item.talentId,'',source);
        };
        for(const {id} of qihaoMainCandidates(db,actor,at,item.talentId))
          if(usable('benchmark',id))candidates.push({kind:'benchmark',id,category:''});
        let cursor:number|null=0;
        while(cursor!==null){
          const page=library.page(snapshot,item.talentId,'','plays','own',cursor);
          for(const {id,plays} of page.items)
            if(plays&&plays>0&&usable('ours',id))candidates.push({kind:'ours',id,category:''});
          cursor=page.nextCursor;
        }
      }
      return {...item,candidates};
    })};
  });
  const report=z.object({
    id:uuid,talentId:uuid,status:z.enum(['made','skipped','failed']),message:z.string().max(4000),
    candidateId:z.string().min(1).max(100).optional(),kind:z.enum(['benchmark','ours']).optional(),
    videoId:uuid.optional(),stop:z.string().max(4000).optional(),
  }).strict();
  app.post('/api/qihao/made-report',{preHandler:native},async req=>{
    recordQihaoMadeReport(db,req.auth!.user,now(),report.parse(req.body));
    return {ok:true};
  });
}
