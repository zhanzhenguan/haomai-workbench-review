import {createHash} from 'node:crypto';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import type {LedgerDatabase} from '../../db.js';
import {ApiError} from '../../auth/auth.js';
import {categories,fingerprint} from '../benchmark/benchmark-service.js';
import {filenameTalent} from '../../../shared/video-name.js';
import {normalizedProductName} from '../../../shared/product-names.js';
import {createCopyProductMatcher,splitCopyProductScript} from '../../../shared/workspace/copy-product-mismatch.js';
import {copyProductCatalog} from '../product/product-names.js';
import type {CopyCard,CopyCategory,CopyDetail,CopyPage,CopySort,CopyTalent,CopyTier} from '../../../shared/workspace/copy-library.js';

export const copyGroupKey=(text:string)=>Array.from(text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'')).slice(0,40).join('');
type Video={id:string;copy:string;product:string;submitted_at:number;filename:string|null;talent_id:string|null;plays:number|null};
type Group={card:CopyCard;text:string;latestId:string;videos:string[];videoTalents:Map<string,string>;products:Set<string>;categories:Set<string>;correctedProduct?:string};
type ProductUse={name:string;count:number;recent:number;talents:Map<string,number>};
type Snapshot={stamp:string;groups:Map<string,Group>;benchmarks:Map<string,Group>;talents:CopyTalent[];categories:CopyCategory[];productUses:ProductUse[];pages:Map<string,CopyCard[]>};
const idFor=(key:string)=>createHash('sha256').update(key).digest('hex');
const validProduct=(name:string)=>!/^\d{1,2}[.\/月]\d{1,2}/u.test(name)&&!name.includes('-')&&!name.startsWith('待识别');
export function rewriteProductName(uses:ProductUse[],talentId:string,products:readonly string[]){
  const allowed=new Set(products.map(normalizedProductName));
  const valid=uses.filter(p=>allowed.has(normalizedProductName(p.name))&&validProduct(p.name));
  const own=valid.filter(p=>p.talents.has(talentId)).sort((a,b)=>b.talents.get(talentId)!-a.talents.get(talentId)!||b.count-a.count||a.name.localeCompare(b.name));
  const most=[...valid].sort((a,b)=>b.count-a.count||b.recent-a.recent||a.name.localeCompare(b.name));
  let name=(own[0]||most[0])?.name||'';
  const trimmed=name.replace(/\s?1$/u,'').trim();
  if(trimmed!==name&&allowed.has(normalizedProductName(trimmed)))name=products.find(p=>normalizedProductName(p)===normalizedProductName(trimmed))||trimmed;
  return name;
}
export function compareCopies(sort:CopySort){return (a:CopyCard,b:CopyCard)=>
  (sort==='plays'?(b.plays??-1)-(a.plays??-1):sort==='talents'?b.talentIds.length-a.talentIds.length||b.uses-a.uses:0)||b.recent-a.recent||a.id.localeCompare(b.id);}
const numberStat=(value:any):number|null=>typeof value?.value==='number'?value.value:typeof value==='number'?value:null;
// 最高播放走 stats_video_plays（迁移 100）只读索引，不回读数表（11-29：原来文案库打开要 2～6 秒）。
export const COPY_VIDEO_READ_SQL=`SELECT v.rowid row,v.id,v.copy,v.product,v.submitted_at,s.filename,a.talent_id,
      (SELECT MAX(plays) FROM account_stats st WHERE st.video_id=v.id AND st.demo=v.demo) plays
      FROM videos v LEFT JOIN source_files s ON s.video_id=v.id LEFT JOIN accounts a ON a.id=v.account_id AND a.demo=v.demo
      WHERE v.rowid>? AND v.demo=? AND v.merged_into_video_id IS NULL AND v.status<>'discarded' AND length(v.copy)>=40 ORDER BY v.rowid LIMIT 256`;

/** Only connection-local TEMP counters are installed; no persistent schema or migration.
 * Existing writers need no changes, including updates within the same millisecond.
 * data_version invalidates conservatively after a different connection commits.
 */
export class CopyLibrary {
  private snapshots=new Map<number,Snapshot>();
  private pending=new Map<number,Promise<Snapshot>>();
  rebuilds=0;lastRebuildMs=0;
  constructor(readonly db:LedgerDatabase,readonly photo:(key:string|null)=>string=()=> ''){
    db.exec('CREATE TEMP TABLE IF NOT EXISTS copy_library_revision(id INTEGER PRIMARY KEY,n INTEGER NOT NULL); INSERT OR IGNORE INTO copy_library_revision VALUES(1,0);');
    for(const table of ['videos','benchmarks','source_files','accounts','account_stats','publish_items','library_talents','library_outfits','library_products','library_product_aliases'])
      for(const op of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS copy_library_${table}_${op} AFTER ${op} ON main.${table} BEGIN UPDATE copy_library_revision SET n=n+1 WHERE id=1; END;`);
  }
  private stamp(){return `${this.db.prepare('SELECT n FROM temp.copy_library_revision WHERE id=1').pluck().get()}:${this.db.pragma('data_version',{simple:true})}:${fingerprint(categories(this.db))}`;}
  async snapshot(demo:number):Promise<Snapshot>{
    // Never share an uncommitted transaction's derivation with later requests.
    if(this.db.inTransaction)throw new ApiError(503,'COPY_BUSY','文案正在更新，过一会儿再试');
    const stamp=this.stamp(),old=this.snapshots.get(demo);
    if(old?.stamp===stamp)return old;
    const pending=this.pending.get(demo);if(pending)return pending;
    const job=(async()=>{
      // 11-17 review: account_stats is written all morning by 读数. Retrying and then failing with COPY_BUSY
      // would show members an error; a copy library a few seconds behind is fine. The snapshot keeps the
      // stamp from before the build, so a write during the build makes the next request rebuild again.
      const started=performance.now(),version=this.stamp(),value=await this.build(demo,version);
      this.lastRebuildMs=performance.now()-started;this.rebuilds++;this.snapshots.set(demo,value);return value;
    })();
    this.pending.set(demo,job);try{return await job;}finally{this.pending.delete(demo);}
  }
  private async build(demo:number,stamp:string):Promise<Snapshot>{
    const cats=categories(this.db).filter(c=>c.name!=='待分类'),byProduct=new Map<string,string[]>();
    const categoryByName=new Map(cats.map(c=>[c.name,c]));
    for(const c of cats)for(const p of c.products){const key=normalizedProductName(p);byProduct.set(key,[...(byProduct.get(key)||[]),c.name]);}
    const matcher=createCopyProductMatcher(copyProductCatalog(this.db,demo));
    const matchedCategories=new Map<string,Set<string>>();
    for(const c of cats)for(const p of c.products){
      const product=matcher.identify(p);
      if(!product)continue;
      if(!matchedCategories.has(product))matchedCategories.set(product,new Set());
      matchedCategories.get(product)!.add(c.name);
    }
    const roster=this.db.prepare(`SELECT t.id,t.name,o.avatar_key,o.thumb_key FROM library_talents t LEFT JOIN library_outfits o ON o.id=COALESCE(
      (SELECT id FROM library_outfits WHERE id=t.default_outfit_id AND deleted_at IS NULL AND talent_id=t.id),
      (SELECT id FROM library_outfits WHERE talent_id=t.id AND deleted_at IS NULL ORDER BY sort,created_at,id LIMIT 1))
      WHERE t.deleted_at IS NULL AND t.demo=? ORDER BY t.created_at,t.id`).all(demo) as any[];
    // Keep object keys internally, sign URLs only when returning a response.
    const talents=roster.map(t=>({id:t.id,name:t.name,avatarUrl:t.avatar_key||t.thumb_key||'',avatarCropped:!!t.avatar_key}));
    const talentByName=new Map(talents.map(t=>[t.name,t.id])),talentIds=new Set(talents.map(t=>t.id));
    const groups=new Map<string,Group>(),benchmarks=new Map<string,Group>(),products=new Map<string,ProductUse>();
    const read=this.db.prepare(COPY_VIDEO_READ_SQL);
    let cursor=0;
    for(;;){
      const rows=read.all(cursor,demo) as (Video&{row:number})[];if(!rows.length)break;
      for(const v of rows){
        cursor=v.row;if(Array.from(v.copy.replace(/\s/gu,'')).length<40)continue;
        const key=copyGroupKey(v.copy),id=idFor(key),talent=talentByName.get(filenameTalent(v.filename||''))||(v.talent_id&&talentIds.has(v.talent_id)?v.talent_id:undefined);
        let g=groups.get(id);
        if(!g){g={card:{id,kind:'ours',product:v.product,preview:'',recent:v.submitted_at,uses:0,talentIds:[],plays:null},text:v.copy,latestId:v.id,videos:[],videoTalents:new Map(),products:new Set(),categories:new Set()};groups.set(id,g);}
        g.card.uses++;g.videos.push(v.id);g.products.add(v.product);
        for(const cat of byProduct.get(normalizedProductName(v.product))||[])g.categories.add(cat);
        if(talent&&!g.card.talentIds.includes(talent))g.card.talentIds.push(talent);
        if(talent)g.videoTalents.set(v.id,talent);
        if(v.plays!==null)g.card.plays=Math.max(g.card.plays??0,v.plays);
        if(v.submitted_at>g.card.recent||(v.submitted_at===g.card.recent&&v.id>g.latestId)){g.card.recent=v.submitted_at;g.text=v.copy;g.card.product=v.product;g.latestId=v.id;}
        let p=products.get(v.product);if(!p){p={name:v.product,count:0,recent:0,talents:new Map()};products.set(v.product,p);}
        p.count++;p.recent=Math.max(p.recent,v.submitted_at);if(talent)p.talents.set(talent,Math.max(p.talents.get(talent)||0,v.submitted_at));
      }
      await yieldTurn();
    }
    const benchRead=this.db.prepare('SELECT rowid row,* FROM benchmarks WHERE rowid>? AND demo=? AND deleted_at IS NULL ORDER BY rowid LIMIT 128');cursor=0;
    for(;;){const rows=benchRead.all(cursor,demo) as any[];if(!rows.length)break;
      for(const b of rows){cursor=b.row;const current=JSON.parse(b.current_stats),initial=JSON.parse(b.initial_stats);
        benchmarks.set(b.id,{card:{id:b.id,kind:'benchmark',product:b.category,preview:'',recent:b.created_at,uses:0,talentIds:[],plays:null,author:b.author,platform:b.platform,
          likes:numberStat(current.likes)??numberStat(initial.likes),shares:numberStat(current.shares)??numberStat(initial.shares)},text:b.text,latestId:b.id,videos:[],videoTalents:new Map(),products:new Set(),categories:new Set([b.category])});}
      await yieldTurn();
    }
    const counts=new Map<string,number>(),appeared=new Set([...products.keys()].map(normalizedProductName));
    const correctedChoices=new Map<string,Set<string>>();
    let visited=0;
    for(const g of [...groups.values(),...benchmarks.values()]){
      const mismatch=g.card.kind==='ours'&&matcher.mismatch(g.card.product,splitCopyProductScript(g.text).body);
      if(mismatch){
        const {product}=mismatch;
        g.card.product=g.correctedProduct=product;
        g.products=new Set([product]);
        const direct=byProduct.get(normalizedProductName(product));
        g.categories=new Set(direct??matchedCategories.get(product)??[product]);
        for(const category of g.categories){
          if(!correctedChoices.has(category))correctedChoices.set(category,new Set());
          correctedChoices.get(category)!.add(product);
        }
      }
      g.card.preview=Array.from(g.text).slice(0,180).join('');
      for(const c of g.categories)counts.set(c,(counts.get(c)||0)+1);
      if(++visited%256===0)await yieldTurn();
    }
    const choices=[...counts].filter(([name])=>categoryByName.has(name)||correctedChoices.has(name)).map(([name,count])=>{
      const prior=categoryByName.get(name)?.products.filter(p=>appeared.has(normalizedProductName(p)))??[];
      return {name,count,products:[...new Set([...prior,...(correctedChoices.get(name)??[])])]};
    }).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
    return {stamp,groups,benchmarks,talents,categories:choices,productUses:[...products.values()],pages:new Map()};
  }
  roster(s:Snapshot){return s.talents.map(t=>({...t,avatarUrl:this.photo(t.avatarUrl)}));}
  product(s:Snapshot,talentId:string,category:string,source?:Group){
    if(source?.correctedProduct&&(!category||source.categories.has(category)))return source.correctedProduct;
    const cats=categories(this.db);
    const sourceCategory=source&&cats.find(c=>c.products.some(p=>normalizedProductName(p)===normalizedProductName(source.card.product)))?.name||source?.categories.values().next().value;
    const selected=category||sourceCategory;
    const products=selected?cats.find(c=>c.name===selected)?.products||[]:source?[...source.products]:s.productUses.map(p=>p.name);
    return rewriteProductName(s.productUses,talentId,products);
  }
  page(s:Snapshot,talentId:string,category:string,sort:CopySort,tier:CopyTier,cursor=0,pin=''):CopyPage{
    const key=JSON.stringify([talentId,category,sort,tier]);let rows=s.pages.get(key);
    if(!rows){rows=[...(tier==='benchmark'?s.benchmarks:s.groups).values()].filter(g=>(!category||g.categories.has(category))&&(tier==='benchmark'||g.card.talentIds.includes(talentId)===(tier==='own'))).map(g=>g.card);
      rows.sort(tier==='benchmark'?(a,b)=>(b.likes??-1)-(a.likes??-1)||b.recent-a.recent||a.id.localeCompare(b.id):compareCopies(sort));
      if(s.pages.size>=96)s.pages.delete(s.pages.keys().next().value!);s.pages.set(key,rows);
    }
    // Pin only within this filtered layer and this viewing session, without changing benchmark timestamps.
    if(pin&&rows.some(r=>r.id===pin))rows=[rows.find(r=>r.id===pin)!,...rows.filter(r=>r.id!==pin)];
    const limit=cursor===0?8:12,end=cursor+limit;return {items:rows.slice(cursor,end),total:rows.length,nextCursor:end<rows.length?end:null};
  }
  source(s:Snapshot,kind:'ours'|'benchmark',id:string){const g=(kind==='ours'?s.groups:s.benchmarks).get(id);if(!g)throw new ApiError(404,'COPY_MISSING','这条文案已经不在库里了');return g;}
  detail(s:Snapshot,kind:'ours'|'benchmark',id:string,demo:number):CopyDetail{
    const g=this.source(s,kind,id);if(kind==='benchmark')return {text:g.text,accounts:[]};
    const rows=this.db.prepare(`SELECT DISTINCT a.name,t.name talent,p.video_id FROM (
      SELECT video_id,account_id FROM publish_items WHERE video_id IN (SELECT value FROM json_each(?)) AND demo=?
      UNION SELECT video_id,account_id FROM account_stats WHERE video_id IN (SELECT value FROM json_each(?)) AND demo=?
      ) p JOIN accounts a ON a.id=p.account_id AND a.demo=? LEFT JOIN library_talents t ON t.id=a.talent_id AND t.demo=a.demo AND t.deleted_at IS NULL ORDER BY t.name,a.name`).all(JSON.stringify(g.videos),demo,JSON.stringify(g.videos),demo,demo) as any[];
    const accounts=new Map<string,Set<string>>();for(const r of rows){const talent=r.talent||s.talents.find(t=>t.id===g.videoTalents.get(r.video_id))?.name||'';if(!accounts.has(talent))accounts.set(talent,new Set());accounts.get(talent)!.add(r.name);}
    return {text:g.text,accounts:[...accounts].map(([talent,names])=>({talent,names:[...names]}))};
  }
}
