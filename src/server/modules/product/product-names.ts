import type {LedgerDatabase} from '../../db.js';
import type {UserRow} from '../../auth/auth.js';
import {normalizedProductName,type ProductAlias} from '../../../shared/product-names.js';
import type {CopyProductEntry} from '../../../shared/workspace/copy-product-mismatch.js';
import {categories} from '../benchmark/benchmark-service.js';

export function copyProductCatalog(db:LedgerDatabase,demo:number):CopyProductEntry[]{
  const rows=db.prepare(`SELECT p.name,a.alias FROM library_products p
    LEFT JOIN library_product_aliases a ON a.product_id=p.id
    WHERE p.demo=? AND p.deleted_at IS NULL ORDER BY p.name,a.alias`).all(demo) as {name:string;alias:string|null}[];
  const products=new Map<string,Set<string>>(),names=new Map<string,Set<string>>();
  const key=(value:string)=>normalizedProductName(value.normalize('NFKC'));
  for(const {name,alias} of rows){
    if(!products.has(name))products.set(name,new Set());
    if(alias)products.get(name)!.add(alias);
    for(const label of [name,alias]){
      if(!label)continue;
      const k=key(label);
      if(!names.has(k))names.set(k,new Set());
      names.get(k)!.add(name);
    }
  }
  // 保存过的文案品类也有旧品名。一个品类只能补到唯一的现用产品。
  if(demo===0)for(const category of categories(db)){
    const legacy=[category.name,...category.products.filter(p=>p.length<=24&&!/^\d|^待|^脚本|[-：:]/u.test(p))];
    if(category.name==='待分类'||legacy.length<2)continue;
    const linked=new Set(legacy.flatMap(label=>[...(names.get(key(label))??[])]));
    if(linked.size>1){
      // 例如同品类下两家维生素 B。正文只说品类名时不足以区分。
      for(const name of linked)products.get(name)!.add(category.name);
      continue;
    }
    if(!linked.size&&!legacy.slice(1).some(label=>key(label).includes(key(category.name))))continue;
    const name=linked.values().next().value??category.name;
    if(!products.has(name))products.set(name,new Set());
    for(const label of legacy)if(label!==name)products.get(name)!.add(label);
  }
  return [...products].map(([name,aliases])=>({name,aliases:[...aliases]}));
}
export function groupProductAliases(db:LedgerDatabase,user:UserRow):ProductAlias[]{
  return user.group_id?db.prepare('SELECT alias,product FROM product_aliases WHERE group_id=?').all(user.group_id) as ProductAlias[]:[];
}
// Recognize only known products / unambiguous aliases from this group's catalogue.
export function productFromDescription(db:LedgerDatabase,user:UserRow,description:string):string {
  return productDescriptionResolver(db,user)(description);
}
// Load a group's catalogue once for a batch of descriptions.
export function productDescriptionResolver(db:LedgerDatabase,user:UserRow):(description:string)=>string {
  const names=db.prepare("SELECT DISTINCT product FROM users u CROSS JOIN videos v INDEXED BY videos_workspace_product ON v.user_id=u.id WHERE u.group_id=? AND u.demo=? AND product<>''").all(user.group_id,user.demo) as {product:string}[];
  const aliases=[...names.map(p=>({alias:p.product,product:p.product})),...groupProductAliases(db,user)]
    .filter(row=>row.alias).sort((a,b)=>b.alias.length-a.alias.length);
  return description=>longestProductMatch(aliases,description)??'';
}

// An empty result is a tie. Undefined leaves room for a short-name guess.
export function longestProductMatch(aliases:readonly ProductAlias[],description:string):string|undefined {
  let product:string|undefined,length=0;
  for(const row of aliases){
    if(row.alias.length<length)break;
    if(!description.includes(row.alias))continue;
    if(product!==undefined&&product!==row.product)return '';
    product=row.product;
    length=row.alias.length;
  }
  return product;
}
