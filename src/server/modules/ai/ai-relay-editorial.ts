import { z } from "zod";
import { checkDraft, draftLengthRange, type EditorialProvider } from "./ai-editorial.js";
import { RelayClient } from "./ai-client.js";
import * as P from "./ai-editorial-prompts.js";
import { ApiError } from "../../auth/auth.js";
import {editorialProduct} from '../../../shared/editorial-product.js';

export type EditorialContext = {source:string;facts:string[];rewriteProduct?:string;talent?:string;supplement?:string;images?:string[];msgs?:{role:string;text:string}[];cards?:{versions:string[];v:number}[]};
const text=z.string().trim().min(1).max(12000);
export const shotsOutput=z.object({text});
export const productOutput=z.object({product:z.string().trim().min(1).max(200),facts:z.array(z.string().trim().min(1).max(1000)).max(100)});
export const withImages=(content:string,images:string[]=[])=>images.length ? [{type:"text",text:content},...images.map(url=>({type:"image_url",image_url:{url}}))] : content;
const fill=(template:string,values:Record<string,string>)=>template.replace(/\{([^{}]+)\}/g,(whole,key)=>Object.hasOwn(values,key)?values[key]:whole);
export class RelayEditorialProvider implements EditorialProvider {
  lastNote="";
  lastProduct:string|undefined;
  constructor(readonly client:RelayClient,readonly actorId:string,readonly context:EditorialContext){}
  completeJson(input:{purpose:'remix-plan';messages:unknown[];signal?:AbortSignal}){return this.client.completeJson(this.actorId,input);}
  async generate(i:Parameters<EditorialProvider["generate"]>[0]) {
    const template=i.mode==="rewrite"?P.GENERATE.replace(/【产品资料】[\s\S]*?(?=【达人】)/,P.REWRITE_PRODUCT+"\n\n").replace(/写 3 篇，换成这个产品。输出：[\s\S]*$/,'写 3 篇，产品不换，换个说法。\n'+P.REWRITE_OUTPUT):P.GENERATE;
    const range=draftLengthRange(i.source),knownProduct=this.context.rewriteProduct||editorialProduct(i.product);
    const productRule='每篇都要原样写出产品全名「{产品名}」，至少一次。';
    const prepared=i.mode==='rewrite'&&!knownProduct?template.replace(productRule,'先照原文识别产品全名，每篇都原样写出识别出的全名，至少一次；原文没说清就写空，不能编造。'):template;
    const prompt=fill(prepared,{"下限":String(range.min),"上限":String(range.max),"原文字数":String(range.reference),"原文":i.source,"产品名":knownProduct,"产品信息，一条一行":this.context.facts.join("\n")||"无","补充，没有就写“无”":this.context.supplement||"无","达人名":i.talent});
    const result=await this.client.chat(this.actorId,"出稿",[{role:"system",content:P.SYSTEM},{role:"user",content:withImages(prompt,i.mode==="imitate"?this.context.images:[])}],v=>{
      const common=z.object({cards:z.array(z.object({label:z.string().max(100),text})).length(3),note:z.string().max(1000)});
      return (i.mode==='rewrite'?common.extend({product:z.string().trim().max(200)}):common.extend({product:z.string().trim().max(200).optional()})).parse(v);
    });
    this.lastProduct=i.mode==='rewrite'?editorialProduct(result.product):undefined;
    this.lastNote=result.note;
    const product=i.mode==='rewrite'?(this.context.rewriteProduct||this.lastProduct||''):knownProduct;
    // An unknown source product keeps the existing name prompt; do not invent one.
    const invalid=result.cards.flatMap((card,index)=>{
      const checks=checkDraft(card.text,i.source,product),reasons:string[]=[];
      if(!checks.lengthOk)reasons.push(`这篇 ${checks.chars} 字，要写 ${range.min}–${range.max} 字`);
      if(product&&!checks.productOk)reasons.push(`没写产品全名「${product}」`);
      return reasons.length?[{index:index+1,text:card.text,reasons}]:[];
    });
    if(!invalid.length)return result.cards;
    const repair='只修下面列出的稿件，没列出的篇目不要输出或改动。保留各篇开头风格，只用原文和产品资料中的事实，一句一行。'+
      (product?`每篇都要原样写出产品全名「${product}」，至少一次。`:'原文没说清产品名就不编造。')+
      '\n'+invalid.map(card=>`第 ${card.index} 篇：${card.reasons.join('；')}。`).join('\n')+
      '\n只输出 JSON：{"cards":[{"index":原篇序号,"text":"改好的全文"}]}。只输出列出的篇目，每篇一次。';
    try{
      const fixed=await this.client.chat(this.actorId,'补稿',[
        {role:'system',content:P.SYSTEM},{role:'user',content:prompt},
        {role:'assistant',content:JSON.stringify({cards:invalid.map(({index,text})=>({index,text}))})},
        {role:'user',content:repair},
      ],v=>z.object({cards:z.array(z.object({index:z.number().int().min(1).max(3),text})).length(invalid.length)
        .refine(cards=>new Set(cards.map(c=>c.index)).size===invalid.length&&cards.every(c=>invalid.some(w=>w.index===c.index)))}).parse(v),{maxAttempts:1});
      return result.cards.map((card,index)=>({...card,text:fixed.cards.find(c=>c.index===index+1)?.text??card.text}));
    }catch(error){
      // Preserve usable first drafts if the one repair fails or quota is exhausted.
      // NativeModelRequired must propagate so Electron can execute this step.
      if(!(error instanceof ApiError)||(error.status<500&&error.code!=='AI_DAILY_LIMIT'))throw error;
      return result.cards;
    }
  }
  async revise(i:Parameters<EditorialProvider["revise"]>[0]) {
    const sentence=i.sentence,lines=i.text.split("\n");
    if(i.kind==="sent" && (sentence===undefined || lines[sentence]===undefined))throw new ApiError(400,"SENTENCE_REQUIRED","先选要改的那一句");
    const prompt=i.kind==="sent"?fill(P.SENTENCE,{N:String(i.index+1),K:String(sentence!+1),"那一句":lines[sentence!],"同事的话，没说就写“换个说法”":i.instruction||"换个说法"}):fill(P.REVISE,{N:String(i.index+1),"同事的话":i.instruction});
    const history=this.context.msgs||[],requirements=history.filter(m=>m.role==="me"),long=requirements.length>12;
    const context="【爆款原文】\n"+this.context.source+"\n【产品资料】\n产品全名："+i.product+"\n"+this.context.facts.join("\n")+"\n同事补充："+(this.context.supplement||"无")+
      "\n【达人】\n"+(this.context.talent||"")+"\n【当前3篇】\n"+(this.context.cards||[]).map((c,k)=>`第 ${k+1} 篇：\n${c.versions[c.v]}`).join("\n\n");
    const messages=[{role:"system",content:P.SYSTEM},{role:"user",content:context},...(long?requirements.slice(-6):history).map(m=>({role:m.role==="me"?"user":"assistant",content:m.text})),{role:"user",content:prompt}];
    if(i.kind==="sent"){
      const r=await this.client.chat(this.actorId,"改稿",messages,v=>z.object({sentence:text.refine(s=>!/[\r\n]/.test(s))}).parse(v));
      lines[sentence!]=r.sentence;return {text:lines.join("\n"),note:"只改了你选中的这一句。"};
    }
    return this.client.chat(this.actorId,"改稿",messages,v=>z.object({text,note:z.string().max(1000)}).parse(v));
  }
}
