import {ApiError} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';

// 个月/个小时 before 个: 一个月 is a duration and stays a claim; a bare 一个 is not (see claims()).
const units='个月|个小时|元|块\\s*钱|块|人民币|公斤|千克|毫克|克|斤|两|kg|mg|g|毫升|升|ml|l|%|成|折|厘米|毫米|米|cm|mm|m|岁|年|月|天|小时|分钟|秒|倍|颗|粒|包|袋|盒|瓶|片|支|件|个|条|份';
const digit:Record<string,number>={'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
function numberValue(raw:string):number{
 if(raw==='半')return .5;
 if(raw.endsWith('半'))return numberValue(raw.slice(0,-1))+.5;
 if(raw.includes('点')){const [whole,part]=raw.split('点');return numberValue(whole)+Number('0.'+[...part].map(c=>digit[c]??c).join(''));}
 if(/^[\d.]+$/.test(raw))return Number(raw);
 if(!/[十百千万亿]/.test(raw))return Number([...raw].map(c=>digit[c]??c).join(''));
 let total=0,section=0,current=0;
 for(const token of raw.match(/[\d.]+|./g)||[]){if(token in digit||/^[\d.]+$/.test(token)){current=digit[token]??Number(token);continue;}
  const scale=({'十':10,'百':100,'千':1000,'万':10000,'亿':100000000} as Record<string,number>)[token];
  if(!scale)return NaN;if(scale<10000){section+=(current||1)*scale;}else{total+=(section+current||1)*scale;section=0;}current=0;
 }return total+section+current;
}
export function normalizeClaimNumbers(value:string){
 let text=value.normalize('NFKC').toLowerCase();
 text=text.replace(/百分之([零〇一二两三四五六七八九十百千万亿点半\d.]+)/g,(_,n)=>numberValue(n)+'%');
 // Match the unit separately: 两 can be either the numeral two or a mass unit.
 // Consume a trailing 半 as part of the quantity, rather than silently dropping it.
 // 11-10 live: 四大瓶 in the source is the same claim as 4瓶 in the rewrite, so a 大/小 between them is dropped.
 text=text.replace(new RegExp('([零〇一二两三四五六七八九十百千万亿点半\\d.]+?)\\s*(?:[大小]\\s*)?('+units+')(半)?','g'),(raw,n,unit,half)=>{
  const numeric=numberValue(n);return Number.isFinite(numeric)?String(numeric+(half ? 0.5 : 0))+unit:raw;
 });
 return text.replace(new RegExp('('+quotePrefix+'|买|送|减|满|直降|¥|人民币|'+qualifiedPrice+')('+gap+')([零〇一二两三四五六七八九十百千万亿点半]+)(?![几多])','gu'),(raw,prefix,gap,n)=>{
  const value=numberValue(n);return Number.isFinite(value)?prefix+gap+value:raw;
 });
}
function claims(value:string){
 const text=normalizeClaimNumbers(value),result:string[]=[];
 const pattern=new RegExp('(\\d+(?:\\.\\d+)?)\\s*('+units+')?','g');
 for(const match of text.matchAll(pattern)){
  let n=Number(match[1]),unit=match[2]||'number';
  // 11-10 live: 这一个视频 was turned down as an unsupported 1个. One of a plain counter says nothing about the product.
  if(n===1&&['个','条','件','份','块'].includes(unit))continue;
  if(/^块\s*钱$/u.test(unit)||unit==='人民币'||/[¥￥]$/.test(text.slice(0,match.index)))unit='元';
  if(['公斤','千克','kg'].includes(unit)){n*=1000;unit='克';}else if(unit==='斤'){n*=500;unit='克';}else if(unit==='两'){n*=50;unit='克';}
  else if(['毫克','mg'].includes(unit)){n/=1000;unit='克';}else if(unit==='g')unit='克';
  else if(unit==='升'||unit==='l'){n*=1000;unit='毫升';}else if(unit==='ml')unit='毫升';
  result.push(n+':'+unit);
 }return result;
}
const amount='\\d+(?:\\.\\d+)?';
const currency='元|块\\s*钱|人民币';
const quotePrefix='到手(?:价|只要)?|成交价|入手价|只要|只需|低至|仅需|售价|价格|原价|现价|活动价|优惠价|券后(?:价)?|折后(?:价)?|实付|实收';
const gap='\\s*(?:就是|只需|为|是|仅|[:：])?\\s*';
const qualifiedPrice='(?:不到|不超过|不满|最低|低于|高于|低至|起步|约|大约|至少|最多|再减|原价|满|减|省|立省|优惠(?!价)|补贴|返现|领券|直降|立减)';
const vagueNumber='[零〇一二两三四五六七八九十百千万亿\\d]*[几多来][十百千万]?[零〇一二两三四五六七八九十百千万亿\\d]*';
const blockAmount='(?:'+vagueNumber+'|'+amount+')\\s*块(?!\\s*钱)';
const rangeSeparator='\\s*(?:到|至|[-~～])\\s*';
const blockCountRange=rangeSeparator+blockAmount;
// A noun can follow a count of any product. Recognize price endings and continuations instead of listing product nouns.
const sentenceEnd='(?:[\\p{P}\\p{S}]|$)';
const priceContinuation='[啊呀吧嘛呢哦啦吗了]|左右|上下|以上|以下|多(?![\\p{L}\\p{N}])|起(?:售|步|(?=[^\\p{L}\\p{N}]|$))|就(?:能|可|好|够|行|买|拿|带|送|包|发|给)|(?:也|才|都)?能(?:买|拿|带|得)|可以(?:买|拿|带)|包邮|买到|带回|拿下|贵吗';
const fractionTail='[0-9零〇一二两三四五六七八九](?:\\s*[角毛分](?:\\s*[0-9零〇一二两三四五六七八九]\\s*分)?)?';
const blockPriceTail='(?=\\s*(?:(?:'+fractionTail+'\\s*)?(?:'+sentenceEnd+'|'+priceContinuation+')|(?:到|至)\\s*[0-9零〇一二两三四五六七八九十几]))';
const blockGap='\\s*(?:(?:就是|只需|为|是|仅|[:：])\\s*)?(?:(?:只要|才)\\s*)?';
const perPackage='\\s*(?:每|一|1)\\s*(?:盒|袋|瓶)';
const quotedBlocks=new RegExp('((?:'+quotePrefix+'|才|一共|合计|总共|'+qualifiedPrice+'|¥|人民币|满\\s*'+amount+'\\s*减)'+blockGap+
 '(?:'+amount+rangeSeparator+')?'+blockAmount+')(?:'+perPackage+'|'+blockPriceTail+')','gu');
const uncertainBlocks=new RegExp('(?<![零〇一二两三四五六七八九十百千万亿几多来\\d.])'+blockAmount+blockPriceTail,'gu');
const priceText=new RegExp([
 '(?:满\\s*'+amount+'\\s*减\\s*|立减\\s*|直降\\s*)'+amount+'(?![\\d.]|\\s*(?:'+units+'))',
 '¥\\s*'+amount+rangeSeparator+amount,
 '(?:'+quotePrefix+')'+gap+amount+rangeSeparator+amount+'(?!\\d|\\.\\d|\\s*块(?!\\s*钱))',
 amount+'\\s*(?:'+currency+')\\s*(?:到|至|[-~～])\\s*'+amount,
 // Check both ends of ranges, and spoken 元/块 followed by 角、毛 or 分.
 '(?:'+qualifiedPrice+'\\s*)?(?:人民币\\s*|¥\\s*)?('+amount+')\\s*(?:'+currency+')(?:\\s*(\\d)(?!\\d)(?:\\s*(角|毛|分)(?:\\s*(\\d)\\s*分)?|(?!\\s*(?:'+units+'))))?(?:\\s*(左右|上下|以上|以下|起|多))?',
 '(?:¥|人民币)\\s*('+amount+')',
 '(?:'+quotePrefix+')'+gap+'('+amount+')(?![\\d.]|\\s*(?:'+units+'|[量万])|'+blockCountRange+')',
 vagueNumber+'\\s*(?:'+currency+')',
 '[几两二三四五六七八九一十百\\d]+\\s*位数|多少钱|(?:一|1)瓶的价(?:格)?',
 amount+'\\s*折',
 '('+amount+')\\s*(?:到|至|[-~～])\\s*(?='+amount+'\\s*(?:'+currency+'))',
].join('|'),'gu');
const vagueAmount=new RegExp('(?:'+quotePrefix+')'+gap+'(?!'+blockAmount+')'+
 '(?:[几十百千万多]+(?:块\\s*钱|元)?|'+qualifiedPrice+'\\s*(?!'+blockAmount+')'+amount+')','gu');

function splitQuote(value:string){
 const amounts:(number|null)[]=[];
 let uncertain=false;
 const text=normalizeClaimNumbers(value.normalize('NFKC').replace(/\d{1,3}(?:,\d{3})+(?!\d)/g,value=>value.replaceAll(',','')))
 // Canonicalize only the recognized prices in the parser's working text.
 .replace(quotedBlocks,(_raw,quote)=>quote+'钱')
 .replace(/(元|块\s*钱|角|毛)([零〇一二两三四五六七八九])(?=[角毛分，。！？、；,.!?;\s]|$)/gu,(_,unit,n)=>unit+digit[n])
 .replace(priceText,(raw,whole,fraction,unit,cents,approx,prefixed,bare,range)=>{
  const quote=prefixed??bare??whole;
  const qualified=approx||range||new RegExp('^(?:'+qualifiedPrice+')').test(raw);
  amounts.push(quote===undefined||qualified?null:Number(quote)+(fraction?Number(fraction)/(unit==='分'?100:10):0)+(cents?Number(cents)/100:0));
  return ' ';
 }).replace(vagueAmount,()=>{amounts.push(null);return ' ';})
 .replace(uncertainBlocks,()=>{uncertain=true;return ' ';});
 return {amounts,text,uncertain};
}

export const noPriceCallToAction='想要的现在就下单。';
const badQuote=(price:number|null)=>new ApiError(400,'MAKE_QUOTE_PRICE',price===null
 ?'产品库没填到手价，请把报价句改成不带金额的催单'
 :'报价请只用这条任务的到手价 '+price+' 元');

export function validateClonePrice(lines:readonly {text:string}[],price:number|null){
 if(lines.some(line=>splitQuote(line.text).amounts.some(amount=>amount===null||price===null||Math.abs(amount-price)>1e-9)))
  throw badQuote(price);
}

export function applyClonePrice<T extends {text:string}>(lines:T[],price:number|null):T[]{
 if(price!==null){validateClonePrice(lines,price);return lines;}
 return lines.map(line=>splitQuote(line.text).amounts.length?{...line,text:noPriceCallToAction}:line);
}

export function unpricedCloneQuoteWarning(lines:readonly {text:string;sourceLine?:number}[]){
 const uncertain=lines.flatMap((line,index)=>line.text.includes('块')&&splitQuote(line.text).uncertain?[line.sourceLine??index+1]:[]);
 return uncertain.length?'产品库没填到手价，第 '+uncertain.join('、')+' 句里的“块”可能是报价，台词已保留，请组长核对。':undefined;
}

/** Ordinary numeric claims may use product facts and original lines as evidence. */
export function unsupportedClaims(lines:{text:string;original?:string}[],facts:string[]){
 const ordinary=(value:string)=>claims(splitQuote(value).text);
 const allowed=new Set([...facts,...lines.map(line=>line.original||'')].flatMap(ordinary));
 const label=(claim:string)=>{const [n,unit]=claim.split(':');return unit==='number'?n:n+unit;};
 return lines.map((line,index)=>({index,claims:[...new Set(ordinary(line.text).filter(claim=>!allowed.has(claim)).map(label))]})).filter(line=>line.claims.length);
}
export function validateCloneFacts(lines:{text:string;original?:string}[],facts:string[]){
 if(lines.some(line=>/[药治]/u.test(line.text)))throw new ApiError(400,'MAKE_FACTS','台词不能含药、治');
 if(unsupportedClaims(lines,facts).length)throw new ApiError(400,'MAKE_FACTS','台词里的数字或单位没有产品资料依据');
}
export function verifiedProductFacts(db:LedgerDatabase,userId:string,product:string):string[]{
 const row=db.prepare('SELECT facts_json FROM product_facts WHERE user_id=? AND (product=? OR detected=?) ORDER BY CASE WHEN product=? THEN 0 ELSE 1 END,updated_at DESC LIMIT 1').get(userId,product,product,product) as {facts_json:string}|undefined;
 return row?JSON.parse(row.facts_json):[];
}
