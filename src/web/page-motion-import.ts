// UI-only projection of the existing 1.2.1 DraftImportProgress contract.
const labels:Record<string,string>={preparing:'准备导入',copy:'复制中',verify:'核对草稿',rewrite:'更新素材路径',register:'登记草稿箱',done:'已导入',failed:'未完成'};
const nonnegative=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
const mb=(n:number)=>(n/1024/1024).toFixed(1)+' MB';
export function importMotionRows(ids:string[],items:{id:string;product:string}[],progress:Record<string,any>={}) {
 return ids.map(id=>{
  const p=progress[id],stage=p&&labels[p.stage]?p.stage:'preparing',copy=stage==='copy',parts:string[]=[];
  if(copy&&nonnegative(p?.completedBytes))parts.push(nonnegative(p?.totalBytes)&&p.totalBytes>0?mb(p.completedBytes)+' / '+mb(p.totalBytes):'已复制 '+mb(p.completedBytes));
  if(nonnegative(p?.elapsedMs))parts.push('已用 '+Math.floor(p.elapsedMs/1000)+' 秒');
  if(copy&&nonnegative(p?.etaSeconds))parts.push('约剩 '+Math.ceil(p.etaSeconds)+' 秒');
  if(p?.message)parts.push(p.message);
  const percent=copy&&nonnegative(p?.completedBytes)&&nonnegative(p?.totalBytes)&&p.totalBytes>0?Math.min(100,p.completedBytes/p.totalBytes*100):undefined;
  return {id,name:items.find(item=>item.id===id)?.product||'草稿',label:labels[stage],state:stage==='done'?'done':stage==='failed'?'failed':'waiting',progress:percent,detail:parts.join(' · ')};
 });
}
