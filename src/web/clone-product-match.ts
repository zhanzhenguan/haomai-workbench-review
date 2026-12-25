// Picks the library product a hot video is about, so the clone dialog starts on the right product.
// Names are compared without case, spaces, punctuation or symbols ("诺特兰德维b-去重" ~ "诺特兰德维B").
// No confident match returns undefined: the dialog then asks the member to choose instead of taking the first product.
type Named={id:string;name:string;aliases:string[]};
const normal=(value:unknown)=>String(value??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');

export function matchLibraryProduct<T extends Named>(products:T[],...sourceNames:unknown[]):T|undefined{
 const keys=sourceNames.map(normal).filter(Boolean);
 const named=products.map(p=>({p,names:[p.name,...p.aliases].map(normal).filter(Boolean)}));
 for(const key of keys){
  const exact=named.filter(x=>x.names.includes(key));
  if(exact.length===1)return exact[0].p;
  if(exact.length>1)return undefined;
 }
 // A source name often carries extra words ("-去重", a batch tag); take the longest library name it contains.
 for(const key of keys){
  let best:{p:T;length:number}|undefined,tie=false;
  for(const x of named)for(const n of x.names){
   if(n.length<3||!key.includes(n))continue;
   if(!best||n.length>best.length){best={p:x.p,length:n.length};tie=false;}
   else if(n.length===best.length&&best.p!==x.p)tie=true;
  }
  if(best&&!tie)return best.p;
 }
 return undefined;
}
