// 从文件名猜产品（11-04 用户定“一起修好”）。宿主拖文件夹时和网页卡片都用这一份，两个仓库里一字不差。
// 只看文件名，不看文件夹（文件夹是达人名）；去掉开头日期、达人（号名里含它的段）、(AI)1 / 2ai 这类尾巴。
// 顺序：1 文件名里有产品全名 → 用最长的那个；2 短名只对得上产品表里一个产品 → 用它；
// 3 对得上好几个 → 用这个达人最近一次定的那个；4 还定不了 → 不填，给最多 3 个候选让同事点一下。
// 宁可少认，不能认错：产品认错会连带名字、挂车、描述、统计一起错。
const datePrefix = /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\.\d{1,2}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?!\d)[.\s-]*/u;

export function fileStem(name: string) {
  const file = String(name || '').split(/[\\/]/).pop() || '';
  return file.replace(/\.[A-Za-z0-9]{2,4}$/, '').normalize('NFKC').replace(/[‐‑‒–—﹘﹣－]/gu, '-').trim();
}

// 文件名里可能是产品的段：日期、达人、太短、纯字母数字的都去掉。
export function nameSegments(name: string, accountNames: readonly string[]) {
  return fileStem(name).replace(datePrefix, '').split(/[\s-]+/)
    .map(part => part.replace(/[(][^)]*[)]\d*$/u, '').replace(/\d*ai$/iu, '').trim())
    .filter(word => {
      const length = Array.from(word).length;
      return length >= 2 && length <= 20 && !/^[a-z\d_]+$/iu.test(word) && !accountNames.some(account => account.includes(word));
    });
}

// 短名按顺序出现在全名里（“诺特叶黄素”对“诺特兰德叶黄素”），至少 3 个字才这样认，免得太松。
function inOrder(word: string, product: string) {
  const chars = Array.from(word);
  if (chars.length < 3) return false;
  let at = 0;
  for (const char of chars) { at = product.indexOf(char, at); if (at < 0) return false; at += char.length; }
  return true;
}

export interface ProductGuess { product: string; candidates: string[]; how: 'full' | 'short' | 'history' | 'none' }
export interface ProductChoice { talent?: string; product: string; at: number }

export function guessProduct(name: string, catalogNames: readonly string[], accountNames: readonly string[], history: readonly ProductChoice[] = [], talent = '',candidateLimit=3): ProductGuess {
  const stem = fileStem(name), names = [...new Set(catalogNames.map(p => String(p || '').trim()).filter(Boolean))];
  const full = names.filter(product => stem.includes(product));
  if (full.length) {
    const longest = Math.max(...full.map(p => p.length)), top = full.filter(p => p.length === longest);
    if (top.length === 1) return {product: top[0], candidates: top, how: 'full'};
  }
  const candidates: string[] = [];
  for (const word of nameSegments(name, accountNames)) {
    let hits = names.filter(product => product.includes(word));
    if (!hits.length) hits = names.filter(product => inOrder(word, product));
    for (const hit of hits) if (!candidates.includes(hit)) candidates.push(hit);
  }
  if (candidates.length === 1) return {product: candidates[0], candidates, how: 'short'};
  if (candidates.length > 1 && talent) {
    const recent = history.filter(h => h.talent === talent && candidates.includes(h.product)).sort((a, b) => b.at - a.at)[0];
    if (recent) return {product: recent.product, candidates: candidates.slice(0, candidateLimit), how: 'history'};
  }
  return {product: '', candidates: candidates.slice(0, candidateLimit), how: 'none'};
}

export interface FileProductCatalog {names:readonly string[];aliases:readonly {alias:string;product:string}[]}

/** 用原片名和所在目录复核继承的产品。undefined 表示没有线索，空串表示需要同事选。 */
export function dedupFileProduct(filename:string,folder:string,inherited:string,catalog:FileProductCatalog,accounts:readonly string[],copy='',picked=false):string|undefined {
  const key=(name:string)=>name.normalize('NFKC').trim().toLowerCase();
  const names=new Map(catalog.names.map(name=>[key(name),name]));
  const accountNames=accounts.map(key);
  const sourceStem=(label:string)=>key(fileStem(label)).replace(/[\s-]*去重(?:[a-f]|\d{1,2})?(?:\(\d+\))?$/u,'').trim();
  const choices=(label:string)=>{
    const stem=sourceStem(label);
    if(!stem)return [];
    const guess=guessProduct(stem,[...names.keys()],accountNames,[],'',Infinity);
    if(guess.how==='full')return [guess.product];
    const aliases=catalog.aliases.filter(({alias})=>key(alias)&&stem.includes(key(alias))&&!accountNames.some(account=>account.includes(key(alias))));
    if(aliases.length){
      const length=Math.max(...aliases.map(a=>key(a.alias).length));
      return [...new Set(aliases.filter(a=>key(a.alias).length===length).map(a=>key(a.product)))];
    }
    // The UI shows three suggestions. Binding must consider every plausible brand.
    return guess.product?[guess.product]:guess.candidates;
  };
  const fromFile=choices(filename),fromFolder=choices(folder);
  const candidates=fromFile.length&&fromFolder.length?fromFile.filter(name=>fromFolder.includes(name)):
    fromFile.length?fromFile:fromFolder;
  if(!candidates.length){
    if(!fromFile.length&&!fromFolder.length){
      const words=nameSegments(sourceStem(filename),accountNames);
      const folderText=key(folder),copyText=key(copy);
      const corroborated=words.some(word=>folderText.includes(word)||copyText.includes(word));
      return inherited&&corroborated&&!guessProduct(sourceStem(filename),[key(inherited)],accountNames).product?'':undefined;
    }
    return picked&&[...fromFile,...fromFolder].includes(key(inherited))?inherited:'';
  }
  const copyText=candidates.length>1?key(copy):'';
  const inCopy=candidates.filter(name=>copyText.includes(name));
  const chosen=candidates.length===1?candidates[0]:inCopy.length===1?inCopy[0]:
    candidates.includes(key(inherited))?key(inherited):'';
  return chosen===key(inherited)?inherited:names.get(chosen)??catalog.aliases.find(a=>key(a.product)===chosen)?.product??'';
}
