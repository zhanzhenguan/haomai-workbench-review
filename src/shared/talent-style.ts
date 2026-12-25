// schema 1 stays an open JSON document. Only the eight controls below may edit it.
export type StyleCard = Record<string, any>;
export const styleRows = [
  {key:'intro',name:'片头',options:[['off','不加'],['clip','开头片＋推近']]},
  {key:'frameBand',name:'上下框',options:[['on','加'],['off','不加']]},
  {key:'templates',name:'文字模板',options:[['on','加'],['off','不加']]},
  {key:'sfx',name:'音效',options:[['on','加'],['off','不加']]},
  {key:'bgm',name:'背景音乐',options:[['on','加'],['off','不加']]},
  {key:'effect',name:'全片特效',options:[['on','跟默认浓淡'],['light','再淡些'],['off','不加']]},
  {key:'captions',name:'字幕',options:[['h','横排'],['v','竖排']]},
  {key:'cover',name:'封面',options:[['anran','安然格式'],['own','达人自己那款']]},
] as const;
export type StyleRowKey = typeof styleRows[number]['key'];
export const styleSteps=['拿最近交的一条','按新样子重拼','出片','检查（字幕、露字）','传回来'];
const formats:Record<string,string>={'山野日记':'山野日记','AI小禾':'AI-小禾','小禾':'AI-小禾','陆远舟':'陆远舟','懂车小陆':'懂车小陆','周周见':'周周见','安然':'安然','青禾':'青禾','小山雀':'小山雀','九哥':'九哥'};
const coverShortNames:Partial<Record<string,string>>={'九哥':'noBrand','青禾':'noBrand','周周见':'coreName'};
export const ownCover=(names:string[])=>names.map(n=>Object.hasOwn(formats,n)?formats[n]:undefined).find(Boolean);
export const object=(v:any):v is StyleCard=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function coverForChoice(card:StyleCard,lower:StyleCard,value:string,names:string[]):StyleCard|undefined{
 const own=ownCover(names),format=value==='own'?own:'安然';
 if(!format)throw Error('这个达人没有自己的封面款式');
 const cover=object(card.cover)?{...card.cover}:{};
 const shortName=value==='own'?coverShortNames[format]:undefined;
 // 剪辑接口分层发卡，这两项要一起写到达人卡上。
 if(shortName!==undefined){
  cover.format=format;
  cover.shortName=shortName;
 }else{
  if(format===(lower.cover?.format??own??'安然'))delete cover.format;
  else cover.format=format;
  if(value==='anran')delete cover.shortName;
 }
 return Object.keys(cover).length?cover:undefined;
}
export function mergeStyle(...layers:StyleCard[]):StyleCard{
 const result:StyleCard={};
 for(const layer of layers)for(const [k,v] of Object.entries(layer)){
  if(['__proto__','constructor','prototype'].includes(k))continue;
  result[k]=object(v)?mergeStyle(object(result[k])?result[k]:{},v):structuredClone(v);
 }
 return result;
}
function stable(v:any):any{return Array.isArray(v)?v.map(stable):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;}
export const sameStyle=(a:any,b:any)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
export function styleValue(card:StyleCard,key:StyleRowKey,names:string[]):string{
 const v=card[key];
 if(key==='intro')return object(v)&&v.file?'clip':'off';
 if(key==='effect')return v===false||v?.use===false?'off':v?.extraScale===0.6?'light':'on';
 if(key==='captions')return v?.orientation==='vertical'?'v':'h';
 if(key==='cover')return (v?.format??ownCover(names)??'安然')==='安然'?'anran':'own';
 return v===false||v?.use===false||(key==='sfx'&&v?.templatePairs===false)?'off':'on';
}
export function rowDifferent(card:StyleCard,lower:StyleCard,key:StyleRowKey,names:string[]){
 if(key==='intro')return !sameStyle(card.intro??null,lower.intro??null);
 if(key==='cover'){
  const autoFormat=ownCover(names)??'安然';
  const fallback=coverShortNames[autoFormat]===undefined?autoFormat:null;
  return (card.cover?.format??fallback)!==(lower.cover?.format??fallback)||
    (card.cover?.shortName??null)!==(lower.cover?.shortName??null);
 }
 return styleValue(card,key,names)!==styleValue(lower,key,names);
}
export function styleLabel(card:StyleCard,key:StyleRowKey,names:string[]){
 const value=styleValue(card,key,names);
 return styleRows.find(r=>r.key===key)!.options.find(o=>o[0]===value)?.[1]??card.cover?.format??'';
}
export function styleTag(card:StyleCard,key:StyleRowKey,names:string[]){
 const value=styleValue(card,key,names),tags:Record<string,Record<string,string>>={intro:{clip:'有片头'},frameBand:{off:'无上下框'},templates:{off:'无模板'},sfx:{off:'无音效'},bgm:{off:'无音乐'},effect:{light:'特效淡',off:'无特效'},captions:{v:'竖排字'},cover:{own:'自己那款',anran:'安然格式'}};
 return tags[key]?.[value]??styleRows.find(r=>r.key===key)!.name+' '+styleLabel(card,key,names);
}
/** Retain object siblings when a control has to use the protocol's literal false.
 * The retained object is stored separately, never injected into a rendering card. */
export function patchStyle(card:StyleCard,lower:StyleCard,key:StyleRowKey,value:string,names:string[],retained:StyleCard={},intro?:StyleCard){
 const next=structuredClone(card),saved=structuredClone(retained);
 if(key==='cover'){
  const cover=coverForChoice(next,lower,value,names);
  if(cover)next.cover=cover;else delete next.cover;
  delete saved.cover;
  return {card:next,retained:saved};
 }
 if(object(next[key]))saved[key]=mergeStyle(saved[key]??{},next[key]);
 const siblings=()=>object(next[key])?structuredClone(next[key]):structuredClone(saved[key]??{});
 const nested=(field:string,v:any)=>{const part=siblings();delete part[field];if(v!==undefined)part[field]=v;if(Object.keys(part).length)next[key]=part;else delete next[key];};
 if(key==='intro'){if(value==='clip'){if(!intro)throw Error('请先上传开头片');if(sameStyle(intro,lower.intro))delete next.intro;else next.intro=structuredClone(intro);}else if(lower.intro==null)delete next.intro;else next.intro=null;}
 else if(key==='captions')nested('orientation',value===styleValue(lower,key,names)?undefined:value==='v'?'vertical':'horizontal');
 else if(key==='effect'){
  if(value==='off'&&styleValue(lower,key,names)!=='off')next.effect=false;
  else {const part=siblings();delete part.extraScale;delete part.use;if(value==='light'&&styleValue(lower,key,names)!=='light')part.extraScale=0.6;if(value==='on'&&styleValue(lower,key,names)==='off')part.use=true;if(Object.keys(part).length)next.effect=part;else delete next.effect;}
 }else{
  if(value==='off'&&styleValue(lower,key,names)!=='off')next[key]=false;
  else {const part=siblings();delete part.use;if(key==='sfx')delete part.templatePairs;
   if(value==='on'&&styleValue(lower,key,names)==='off')part[key==='sfx'?'templatePairs':'use']=true;
   if(Object.keys(part).length)next[key]=part;else delete next[key];}
 }
 return {card:next,retained:saved};
}
