import type {LedgerDatabase} from '../../db.js';
import {longestProductMatch} from '../product/product-names.js';
import {guessProduct} from '../../../shared/workspace/product-guess.js';
import {normalizedProductName,type ProductAlias} from '../../../shared/product-names.js';
import {aliasLooksWrong} from '../../../shared/workspace/product-word.js';

const spelling=(label:string)=>label.normalize('NFC').toLowerCase();

function exactProducts(aliases:readonly ProductAlias[]){
  const products=new Map<string,string>();
  for(const {alias,product} of aliases){
    const key=normalizedProductName(alias);
    if(!key)continue;
    products.set(key,products.has(key)&&products.get(key)!==product?'':product);
  }
  return (label:string)=>products.get(normalizedProductName(label));
}

export function introProductCatalog(db:LedgerDatabase,demo:number){
  const names=db.prepare("SELECT name FROM library_products WHERE demo=? AND deleted_at IS NULL ORDER BY name")
    .pluck().all(demo) as string[];
  const standards=new Set(names);
  const libraryAliases=db.prepare(`SELECT a.alias,p.name product
    FROM library_product_aliases a JOIN library_products p ON p.id=a.product_id
    WHERE p.demo=? AND p.deleted_at IS NULL`).all(demo) as ProductAlias[];
  const previousNames=db.prepare(`
    SELECT h.name alias,p.name product
    FROM intro_product_previous_names h JOIN library_products p ON p.id=h.product_id
    WHERE p.demo=? AND p.deleted_at IS NULL
    UNION
    SELECT h.name, target.name
    FROM intro_product_previous_names h
    JOIN library_products retired ON retired.id=h.product_id AND retired.deleted_at IS NOT NULL
    JOIN intro_product_previous_names previous ON previous.product_id=retired.id
    JOIN library_product_aliases a ON a.alias=previous.name
    JOIN library_products target ON target.id=a.product_id AND target.deleted_at IS NULL
    WHERE retired.demo=? AND target.demo=retired.demo`).all(demo,demo) as ProductAlias[];
  const canonical=names.map(product=>({alias:product,product}));
  const library=[...canonical,...libraryAliases];
  const exactLibrary=exactProducts(library),exactPrevious=exactProducts(previousNames);
  const fromLibrary=(label:string)=>standards.has(label)?label:exactLibrary(label)??exactPrevious(label);
  const groups=new Map<string|null,(label:string,guess?:boolean)=>string>();

  function forGroup(groupId:string|null){
    const cached=groups.get(groupId);
    if(cached)return cached;
    const accounts=db.prepare('SELECT name FROM accounts WHERE group_id=? AND demo=?')
      .pluck().all(groupId,demo) as string[];
    const corrections=db.prepare('SELECT alias,product FROM product_aliases WHERE group_id=? AND demo=?')
      .all(groupId,demo) as ProductAlias[];
    const aliases=[...library];
    for(const {alias,product} of corrections){
      const target=fromLibrary(product);
      if(target&&!aliasLooksWrong(alias,product)&&!accounts.some(account=>account.includes(alias)))
        aliases.push({alias,product:target});
    }
    const exact=exactProducts(aliases);
    const unclaimedNames=previousNames.filter(row=>exact(row.alias)===undefined);
    const byLength=[...aliases,...unclaimedNames].map(row=>({...row,alias:spelling(row.alias)}))
      .filter(row=>row.alias).sort((a,b)=>b.alias.length-a.alias.length);
    const resolve=(label:string,guess=false)=>{
      if(!label||standards.has(label))return label;
      const match=exact(label)??exactPrevious(label);
      if(match!==undefined)return match;
      return guess?(longestProductMatch(byLength,spelling(label))??guessProduct(label,names,accounts).product):'';
    };
    groups.set(groupId,resolve);
    return resolve;
  }
  return {names,forGroup};
}
