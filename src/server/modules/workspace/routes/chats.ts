import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { ApiError } from "../../../auth/auth.js";
import { editorialProduct, submitProduct } from "../../../../shared/editorial-product.js";
import { chatAction, modelResultAction, uuid } from "../../../../shared/workspace/workspace.js";
import { checkDraft, MockEditorialProvider, type Draft } from "../../ai/editorial.js";
import { PRODUCT } from "../../ai/editorial-prompts.js";
import { beijingDay } from "../../ai/ai-settings.js";
import { NativeModelRequired, requireAiBridge, type NativeAiOperation } from "../../ai/native-ai.js";
import { productOutput, RelayEditorialProvider, withImages } from "../../ai/relay-editorial.js";
import { benchmarkRow } from "../../benchmark/benchmark-domain.js";
import { readClonePriceReview } from "../../clone/clone-price-review.js";
import { rewriteCloneLines, sourceLines as cloneSourceLines } from "../../clone/clone-lines.js";
import { visibleHot } from "../../hot/hot-ranking.js";
import { libraryProduct } from "../../library/library-domain.js";
import { videoDataRewriteSource } from "../../video/video-data.js";
import { activeChat, chatContext, chatDto, chatSource, chatVisibleSql, emptyImage, hash, photos, productFacts } from "../domain.js";
import type { WorkspaceContext } from "./context.js";

export function registerChatRoutes(ctx: WorkspaceContext) {
  const { app, db, config, now, auth, ai, log } = ctx;
  app.post("/api/workspace/chats/open", { preHandler: auth }, async (req) => {
    const i = z
        .object({
          benchmarkId:uuid.optional(),
          videoId: uuid.optional(),
          videoData: z.boolean().optional(),
          sourceKey: z.string().max(200).optional(),
          text: z.string().trim().max(12000).optional(),
          sourceProduct: z.string().max(200).optional(),
          product: z.string().max(200).optional(),
          from: z.enum(["link","video","shots","text"]).optional(),
          platform:z.enum(["douyin","wechat"]).optional(),
          author:z.string().max(200).optional(),
          title:z.string().max(2000).optional(),
          coverUrl:z.string().max(4096).refine(s=>!s || /^https:\/\//.test(s)).optional(),
          coverId:uuid.optional(),
        })
        .strict()
        .parse(req.body),
      u = req.auth!.user;
    if(i.benchmarkId&&i.videoId)throw new ApiError(400,'SOURCE_CONFLICT','一次只能打开一条来源');
    const benchmark=i.benchmarkId?benchmarkRow(db,i.benchmarkId,u):null;
    if(benchmark){i.text=benchmark.text;i.sourceProduct=benchmark.category;i.title=benchmark.title;i.author=benchmark.author;i.platform=benchmark.platform==='file'?undefined:benchmark.platform;}
    const hot = i.videoId
      ? (i.videoData?videoDataRewriteSource(db,u,now(),i.videoId):visibleHot(db,u,now(),i.videoId))
      : undefined;
    if (i.videoId && !hot)
      throw new ApiError(403, "HOT_SCOPE", "只能打开本组或全公司近7天榜单里的爆款");
    // A ranked video can have no copy at all; without text there is nothing to write from (and source_text must not be undefined).
    if (hot && !String(hot.text || "").trim() && !i.text)
      throw new ApiError(400, "SOURCE_TEXT_MISSING", "这条爆款没登记文案，没法照着写");
    if(i.coverId&&(hot||!db.prepare('SELECT 1 FROM hot_source_covers WHERE id=? AND user_id=?').get(i.coverId,u.id)))throw new ApiError(403,'COVER_SCOPE','只能使用自己上传的外来爆款封面');
    if (!hot && !i.text)
      throw new ApiError(
        400,
        "SOURCE_REQUIRED",
        "先贴爆款原文，截图或视频请由好麦提取文字",
      );
    const key = benchmark?'benchmark:'+benchmark.id:hot?.id || i.sourceKey || "external-" + hash(JSON.stringify([i.from||"text",i.platform||"",i.author||"",i.title||"",i.text])),
      sourceProduct = editorialProduct(hot?.product || i.sourceProduct);
    const existing = activeChat(db,u.id,key,i.product);
    if (existing) return chatDto(db, existing);
    const id = randomUUID(),
      product = editorialProduct(i.product || sourceProduct);
    const state = {
      sourceKey:key,
      videoData:!!i.videoData,
      mode: null,
      product,
      detected: product,
      talent: "安然",
      cards: [],
      facts: [],
      sourceProductOverride:benchmark?sourceProduct:undefined,
      from:benchmark?'benchmark':hot?"group":i.from||"text",
      platform:i.platform||"",author:i.author||"",title:i.title||"",
      msgs: [
        {
          role: "ai",
          text: "爆款文案已经放在左边了。\n换产品：把产品截图拖进左边，点“仿写 3 篇”。\n不换产品：直接点“改写 3 篇”。",
        },
      ],
    };
    const recent = db
        .prepare("SELECT MAX(updated_at) t FROM conversations WHERE user_id=?")
        .get(u.id) as any,
      at = Math.max(now(), (recent.t || 0) + 1);
    db.prepare(
      "INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)",
    ).run(
      id,
      u.id,
      key+'#'+id,
      hot?.id || null,
      sourceProduct,
      hot?.text || i.text,
      benchmark?.cover_id?'/api/benchmark-covers/'+benchmark.cover_id:hot?.img || (i.coverId?'/api/hot-source-covers/'+i.coverId:'') || i.coverUrl || emptyImage,
      product,
      JSON.stringify(state),
      at,
      at,
      u.demo,
    );
    if(benchmark)db.prepare('UPDATE conversations SET benchmark_id=? WHERE id=?').run(benchmark.id,id);
    log(u, "open_editorial", id);
    return chatDto(
      db,
      db.prepare("SELECT * FROM conversations WHERE id=?").get(id),
    );
  });
  app.delete("/api/workspace/chats/:id", {preHandler:auth}, async(req)=>{
    const u=req.auth!.user,id=uuid.parse((req.params as any).id);
    const row=db.prepare("SELECT state_json FROM conversations WHERE id=? AND user_id=?").get(id,u.id) as any;
    if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
    if(JSON.parse(row.state_json).hiddenAt==null){
      db.prepare("UPDATE conversations SET state_json=json_set(state_json,'$.hiddenAt',?),version=version+1 WHERE id=? AND user_id=?").run(now(),id,u.id);
      log(u,"hide_editorial",id);
    }
    return {ok:true};
  });
  app.post(
    "/api/workspace/chats/:id/action",
    { preHandler: auth, bodyLimit:3*1024*1024 },
    async (req) => {
      const u = req.auth!.user,
        id = uuid.parse((req.params as any).id);
      let row = db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(id,u.id) as any;
      if(!row)throw new ApiError(404,"NOT_FOUND","对话没找到");
      const hidden=JSON.parse(row.state_json).hiddenAt!=null;
      const sourceKey=chatSource(row),originId=row.id,originVersion=row.version;
      let flow:NativeAiOperation|undefined;
      let input;
      if((req.body as any)?.action==='modelResult'){
        const result=modelResultAction.parse(req.body),actor=requireAiBridge(req);
        flow=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'chat-action',subjectId:id});
        if(flow.kind!=='chat-action'||flow.subjectId!==id)throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到');
        if(hidden){if(flow.cached===undefined)ai.jobs.discard(flow);throw new ApiError(404,'NOT_FOUND','对话没找到');}
        if(flow.cached!==undefined)return flow.cached;
        input=chatAction.parse(flow.input);
      }else {if(hidden)throw new ApiError(404,'NOT_FOUND','对话没找到');input=chatAction.parse(req.body);}
      if (row.version !== input.expectedVersion){
        if(flow)ai.jobs.discard(flow);
        throw new ApiError(409, "CHAT_CHANGED", "这篇刚在别处改过，请重新打开");
      }
      const contextHash=chatContext(db,u.id,sourceKey);
      if(flow&&flow.contextHash!==contextHash){ai.jobs.discard(flow);throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');}
      if(!flow&&ai.settings.ready()&&['generate','revise','clone-lines'].includes(input.action))flow=ai.jobs.begin(requireAiBridge(req),'chat-action',id,contextHash,input,'/workspace/chats/'+id+'/action');
      const actionAi=flow?ai.forOperation(flow):ai;
      if(input.action==='clone-lines'){
        if(!flow)throw new ApiError(503,'AI_NOT_READY','模型还没准备好，请找管理员');
        try{
          const product=input.product??(input.cloneRequestId?'':row.product);let facts=JSON.parse(productFacts(db,u.id,product)?.facts_json||'[]'),detected:string|undefined;
          if(input.productImages?.length&&!facts.length){const recognized=await actionAi.chat(u.id,'认产品',[{role:'user',content:withImages(PRODUCT+'\n目标产品：'+product,input.productImages)}],v=>productOutput.parse(v));facts=recognized.facts;detected=recognized.product;}
          const review=input.cloneRequestId?readClonePriceReview(db,u.id,input.cloneRequestId,now()):undefined;
          const cents=review?review.price_cents:libraryProduct(db,product,u.demo)?.price_cents;
          const result=await rewriteCloneLines(actionAi,u.id,{...input,facts,price:cents==null?null:cents/100,sourceLines:cloneSourceLines.parse(input.sourceLines)});
          // Native results replay the complete operation. Persisting earlier skips
          // recognition on replay and changes the request occupying its first slot.
          if(detected!==undefined)db.prepare('INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at').run(u.id,product,detected,JSON.stringify(facts),now());
          return ai.jobs.complete(flow,{...result,facts});
        }
        catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};ai.jobs.discard(flow);throw e;}
      }
      let state = JSON.parse(row.state_json);
      if(input.supplement!==undefined){state.supplement=input.supplement;if(input.action==="talent")state.msgs.push({role:"me",text:input.supplement},{role:"ai",text:"补充的信息记住了，准备好后点左边出稿。"});}
      const known=productFacts(db,u.id,input.action==="product"?row.product:input.product||row.product);
      if(known){state.facts=JSON.parse(known.facts_json);state.detected=known.detected;}
      const images=()=>photos(db,u.id,input.product||row.product).map((p:any)=>{
        const shot=db.prepare("SELECT filename,mime FROM product_shots WHERE id=? AND user_id=?").get(p.id,u.id) as any;
        return /^[-a-f0-9]{36}\.(?:jpg|png)$/.test(shot.filename)?`data:${shot.mime};base64,${readFileSync(resolve(config.dataDir,"media",shot.filename)).toString("base64")}`:"";
      }).filter(Boolean);
      const makeProvider=()=>ai.settings.ready()?new RelayEditorialProvider(actionAi,u.id,{source:row.source_text,facts:(input.mode||state.mode)==='rewrite'?[]:state.facts||[],rewriteProduct:row.source_video_id?editorialProduct(row.source_product):editorialProduct(state.sourceProductOverride),supplement:input.supplement||state.supplement,images:input.action==="generate"&&!state.realGeneratedOnce?images():[],msgs:state.msgs,cards:state.cards,talent:state.talent}):new MockEditorialProvider();
      let provider=makeProvider();
      let renamedFrom="";
      let failed=false;
      let newConversation:any[]|undefined;
      let recognizedToSave:{product:string;detected:string;facts:string[]}|undefined;
      try {
      if (input.action === "generate") {
        const mode = input.mode || "rewrite";
        let product =
            mode === "rewrite"
              ? editorialProduct(state.sourceProductOverride || row.source_product)
              : input.product || row.product;
        if (mode === "imitate" && !photos(db, u.id, product).length)
          throw new ApiError(
            400,
            "SHOTS_REQUIRED",
            "先把要仿写的产品截图拖进左边",
          );
        if (product !== row.product) {
          const found = activeChat(db,u.id,sourceKey,product);
          if (found) {
            row = found;
            state = JSON.parse(row.state_json);
          } else {
            const nextId = randomUUID();
            newConversation=[
              nextId,
              u.id,
              sourceKey+'#'+nextId,
              row.source_video_id,
              row.source_product,
              row.source_text,
              row.source_img,
              product,
              JSON.stringify({...state,sourceKey,product,cards:[],generatedOnce:false,realGeneratedOnce:false}),
              now(),
              now(),
              u.demo,
            ];
            row = { ...row, id: nextId, source_key:sourceKey+'#'+nextId, product, version: 0 };
            state={...state,sourceKey,product,cards:[],generatedOnce:false,realGeneratedOnce:false};
          }
        }
        const recognized=productFacts(db,u.id,product);
        if(recognized?.detected){state.facts=JSON.parse(recognized.facts_json);state.detected=recognized.detected;}
        if(mode==="imitate"&&ai.settings.ready()&&!recognized?.detected&&!state.realGeneratedOnce){
          const result=await actionAi.chat(u.id,"认产品",[{role:"user",content:withImages(PRODUCT,images())}],v=>productOutput.parse(v));
          state.facts=result.facts;state.detected=result.product;
          recognizedToSave={product,detected:result.product,facts:result.facts};
        }
        provider=makeProvider();
        const drafts = await provider.generate({
          source: row.source_text,
          sourceProduct: row.source_product,
          product,
          mode,
          talent: input.talent || state.talent,
        });
        if(mode==='rewrite'&&!row.source_video_id){
          product=editorialProduct(state.sourceProductOverride ?? provider.lastProduct ?? row.source_product);
          const conflict=activeChat(db,u.id,sourceKey,product,row.id);
          if(conflict)throw new ApiError(409,'PRODUCT_CHAT_EXISTS','这个产品已有对话，请从我的仿写里接着改');
          row.product=product;row.source_product=product;
        }
        state = {
          ...state,
          mode,
          product,
          detected: mode==='rewrite'?product:state.detected || product,
          generatedOnce:true,
          realGeneratedOnce:provider instanceof RelayEditorialProvider || !!state.realGeneratedOnce,
          supplement:input.supplement || state.supplement || "",
          draftDays:{...state.draftDays,[String(beijingDay(now()))]:(state.draftDays?.[String(beijingDay(now()))]||0)+3},
          talent: input.talent || state.talent,
          cards: drafts.map((d, k) => ({
            n: k + 1,
            label: d.label,
            versions: [d.text],
            v: 0,
            checks: checkDraft(d.text, row.source_text, product),
          })),
          msgs: [
            ...state.msgs.map((m: any) => ({ ...m, cards: false })),
            {
              role: "me",
              text:
                (mode === "imitate" ? "仿写" : "改写") +
                " 3 篇 · " +
                [product,input.talent || state.talent].filter(Boolean).join(' · '),
            },
            {
              role: "ai",
              text: provider instanceof MockEditorialProvider?"写好了3篇示例稿，开头各不一样。点哪一句，就只改那一句。":((provider as RelayEditorialProvider).lastNote || "写好了3篇，开头各不一样。点哪一句，就只改那一句。"),
              cards: true,
            },
          ],
        };
      } else if (input.action === "talent") {
        state.talent = input.talent || state.talent;
      } else if(input.action === "source") {
        if(row.source_video_id || !sourceKey.startsWith("external-"))throw new ApiError(403,"SOURCE_READ_ONLY","本组爆款的原文不能改");
        if(!input.text)throw new ApiError(400,"SOURCE_REQUIRED","先把爆款原文给我");
        row.source_text=input.text;
        state.cards.forEach((card:Draft)=>card.checks=checkDraft(card.versions[card.v],row.source_text,row.product));
      } else if (input.action === "product") {
        if(!submitProduct(input.product))throw new ApiError(400,"PRODUCT_REQUIRED","先填产品全名");
        const sourceRole=input.productRole==='source'||input.productRole===undefined&&state.mode==='rewrite'&&!row.source_video_id;
        if(sourceRole&&row.source_video_id)throw new ApiError(403,'SOURCE_READ_ONLY','本组爆款使用已知的产品名');
        const other=activeChat(db,u.id,sourceKey,input.product,row.id);
        if(other)throw new ApiError(409,"PRODUCT_CHAT_EXISTS","这个产品已有对话，请从我的仿写里接着改");
        if(!sourceRole)renamedFrom=row.product;
        row.product=input.product;state.product=input.product;state.detected=input.product;
        if(sourceRole){row.source_product=input.product;state.sourceProductOverride=input.product;}
        state.cards.forEach((card:Draft)=>card.checks=checkDraft(card.versions[card.v],row.source_text,row.product));
      } else {
        const m = input.instruction.match(/第\s*([123一二三])\s*篇/),
          index = m
            ? (Number(m[1]) || ({ 一: 1, 二: 2, 三: 3 } as any)[m[1]]) - 1
            : input.card || 0;
        const card = state.cards[index] as Draft | undefined;
        if (!card)
          throw new ApiError(400, "DRAFT_REQUIRED", "先点“仿写3篇”或“改写3篇”");
        if (input.action === "undo") {
          card.v = Math.max(0, card.v - 1);
          card.checks = checkDraft(
            card.versions[card.v],
            row.source_text,
            row.product,
          );
        } else {
          if (!input.instruction.trim())
            throw new ApiError(400, "INSTRUCTION_REQUIRED", "先说说哪里要改");
          const kind =
            input.sentence !== undefined
              ? "sent"
              : input.kind ||
                (/开头|狠|钩子/.test(input.instruction)
                  ? "hook"
                  : /短|精简|删/.test(input.instruction)
                    ? "short"
                    : "oral");
          let revised;
          try {
            revised = await provider.revise({
              text: card.versions[card.v],
              sourceProduct: row.source_product,
              product: row.product,
              mode: state.mode,
              index,
              kind,
              sentence: input.sentence,
              instruction: input.instruction,
            });
          } catch (e) { throw e; }
          card.versions = card.versions
            .slice(0, card.v + 1)
            .concat(revised.text)
            .slice(-30);
          card.v = card.versions.length - 1;
          card.checks = checkDraft(revised.text, row.source_text, row.product);
          state.revisionCount=(state.revisionCount||0)+1;
          state.msgs.push(
            { role: "me", text: input.instruction },
            { role: "ai", text: revised.note },
          );
        }
      }
      } catch(e) {
        if(e instanceof NativeModelRequired)return {needModel:e.needModel};
        if(e instanceof ApiError && (e.status<500 || e.code==="AI_DAILY_LIMIT")){if(flow)ai.jobs.discard(flow);throw e;}
        if(!["generate","revise"].includes(input.action))throw e;
        failed=true;
        state.msgs.push({role:"me",text:input.instruction||(input.action==="generate"?"出 3 篇":"改稿")},{role:"ai",text:e instanceof ApiError&&['AI_NETWORK','AI_TIMEOUT','AI_CANCELED','AI_FORMAT'].includes(e.code)?e.message:"这次没写出来，再点一次"});
      }
      const recent = db
        .prepare("SELECT MAX(updated_at) t FROM conversations WHERE user_id=?")
        .get(u.id) as any;
      let nativeResponse:unknown;
      const saved = db.transaction(()=>{
        if(!db.prepare(`SELECT 1 FROM conversations WHERE id=? AND user_id=? AND version=? AND ${chatVisibleSql}`).get(originId,u.id,originVersion))throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');
        if(flow&&flow.contextHash!==chatContext(db,u.id,sourceKey))throw new ApiError(409,'CHAT_CHANGED','这篇刚在别处改过，请重新打开');
        if(newConversation){db.prepare('INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)').run(...newConversation);if(row.benchmark_id)db.prepare('UPDATE conversations SET benchmark_id=? WHERE id=?').run(row.benchmark_id,row.id);}
        if(db.prepare('SELECT 1 FROM conversations WHERE user_id=? AND source_key=? AND product=? AND id<>?').get(u.id,row.source_key,row.product,row.id)){
          row.source_key=sourceKey+'#'+row.id;state.sourceKey=sourceKey;
        }
        if(recognizedToSave)db.prepare('INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at').run(u.id,recognizedToSave.product,recognizedToSave.detected,JSON.stringify(recognizedToSave.facts),now());
        const result = db
        .prepare(
          `UPDATE conversations SET state_json=?,source_key=?,source_text=?,product=?,source_product=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND ${chatVisibleSql}`,
        )
        .run(
          JSON.stringify(state),
          row.source_key,
          row.source_text,
          row.product,
          row.source_product,
          Math.max(now(), (recent.t || 0) + 1),
          row.id,
          u.id,
          row.version,
        );
        if(!result.changes)throw new ApiError(409,"CHAT_CHANGED","这篇刚在别处改过，请重新打开");
        if(row.benchmark_id&&state.cards?.length){db.prepare('UPDATE conversations SET benchmark_first_generated_at=COALESCE(benchmark_first_generated_at,?) WHERE id=?').run(now(),row.id);db.prepare('UPDATE benchmark_assignments SET removed_at=? WHERE benchmark_id=? AND assignee_id=? AND removed_at IS NULL').run(now(),row.benchmark_id,u.id);}
        if(renamedFrom && known){
          db.prepare("UPDATE product_facts SET detected=?,updated_at=? WHERE user_id=? AND (product=? OR detected=?)").run(row.product,now(),u.id,renamedFrom,renamedFrom);
          db.prepare("INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at").run(u.id,row.product,row.product,known.facts_json,now());
        }
        if(flow)nativeResponse=ai.jobs.complete(flow,{...chatDto(db,db.prepare('SELECT * FROM conversations WHERE id=?').get(row.id)),provider:ai.settings.ready()?'auto':'mock',failed});
        return result;
      })();
      if (!saved.changes)
        throw new ApiError(409, "CHAT_CHANGED", "这篇刚在别处改过，请重新打开");
      log(u, "edit_editorial", row.id, { action: input.action });
      if(nativeResponse!==undefined)return nativeResponse;
      return {
        ...chatDto(
          db,
          db.prepare("SELECT * FROM conversations WHERE id=?").get(row.id),
        ),
        provider: ai.settings.ready()?"auto":"mock", failed,
      };
    },
  );
}