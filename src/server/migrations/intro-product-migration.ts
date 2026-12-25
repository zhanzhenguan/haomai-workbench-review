import type {LedgerDatabase} from '../db.js';
import {introProductCatalog} from '../modules/intro/intro-products.js';
import {mark} from './workspace-scopes-migration.js';

export function planIntroProductRepairs(db:LedgerDatabase){
  const catalogues=new Map<number,ReturnType<typeof introProductCatalog>>();
  const rows=db.prepare(`SELECT i.id,i.demo,i.group_id groupId,i.product
    FROM intros i WHERE i.product<>'' AND NOT EXISTS (
      SELECT 1 FROM library_products p WHERE p.name=i.product AND p.demo=i.demo AND p.deleted_at IS NULL
    ) ORDER BY i.product,i.id`).all() as {id:string;demo:number;groupId:string;product:string}[];
  return rows.map(row=>{
    if(!catalogues.has(row.demo))catalogues.set(row.demo,introProductCatalog(db,row.demo));
    const product=catalogues.get(row.demo)!.forGroup(row.groupId)(row.product,true);
    return {id:row.id,previous:row.product,product};
  });
}

const introLibrary=(demo:string)=>mark('intro-library',`CAST(${demo} AS TEXT)`);
const aliasDemo=(row:string)=>`(SELECT demo FROM library_products WHERE id=${row}.product_id)`;
const revisions=[
  {table:'library_products',demo:(row:string)=>row+'.demo',fields:['name','deleted_at','demo']},
  {table:'library_product_aliases',demo:aliasDemo,fields:['alias','product_id']},
  {table:'product_aliases',demo:(row:string)=>row+'.demo',fields:['alias','product','group_id','demo']},
].flatMap(({table,demo,fields})=>['INSERT','UPDATE','DELETE'].map(op=>{
  const when=op==='UPDATE'?'WHEN '+fields.map(f=>`OLD.${f} IS NOT NEW.${f}`).join(' OR '):'';
  const rows=op==='UPDATE'?['OLD','NEW']:op==='INSERT'?['NEW']:['OLD'];
  return `CREATE TRIGGER intro_products_${table}_${op.toLowerCase()} AFTER ${op} ON ${table}
    ${when} BEGIN ${rows.map(row=>introLibrary(demo(row))).join('\n')} END;`;
})).join('\n');

// The product library combines names by retiring the old product and assigning
// its name as an alias of the remaining product.
const mergeAlias=['INSERT','UPDATE OF alias,product_id'].map((op,index)=>`
CREATE TRIGGER intro_products_merge_alias_${index} AFTER ${op} ON library_product_aliases
WHEN EXISTS(
  SELECT 1 FROM intro_product_previous_names h
  JOIN library_products retired ON retired.id=h.product_id AND retired.deleted_at IS NOT NULL
  JOIN library_products target ON target.id=NEW.product_id AND target.deleted_at IS NULL AND target.demo=retired.demo
  WHERE h.name=NEW.alias
)
BEGIN
  UPDATE intros SET product=(SELECT name FROM library_products WHERE id=NEW.product_id)
  WHERE product=NEW.alias AND demo=(SELECT demo FROM library_products WHERE id=NEW.product_id);
END;`).join('\n');

export const introProductMigration={
  version:83,
  name:'intro_library_product_labels',
  sql:`
CREATE TABLE intro_product_previous_names(
  product_id TEXT NOT NULL REFERENCES library_products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  PRIMARY KEY(product_id,name)
) WITHOUT ROWID;
CREATE TRIGGER intro_products_rename AFTER UPDATE OF name ON library_products
WHEN OLD.name<>NEW.name AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NULL AND OLD.demo=NEW.demo
BEGIN
  INSERT INTO intro_product_previous_names(product_id,name) VALUES(OLD.id,OLD.name)
    ON CONFLICT(product_id,name) DO NOTHING;
  UPDATE intros SET product=NEW.name WHERE demo=OLD.demo AND product=OLD.name;
END;
CREATE TRIGGER intro_products_retire AFTER UPDATE OF deleted_at ON library_products
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  INSERT INTO intro_product_previous_names(product_id,name) VALUES(OLD.id,OLD.name)
    ON CONFLICT(product_id,name) DO NOTHING;
END;
${revisions}
${mergeAlias}
`,
  applyData(db:LedgerDatabase){
    const update=db.prepare('UPDATE intros SET product=? WHERE id=?');
    for(const row of planIntroProductRepairs(db)){
      if(row.product)update.run(row.product,row.id);
    }
  },
};
