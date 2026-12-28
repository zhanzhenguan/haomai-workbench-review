import {useEffect,useState} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {api} from '../../utils/api';
import {LibraryImage} from './CompanyLibrary';
import {approvedImage,isLibraryManager,type LibraryProduct,type LibraryTalent} from '../../utils/company-library-api';
import {companyPaths} from '../../utils/company-navigation';
import {goPage} from '../../hooks/video-read';
import '../../styles/company/company-gemini-4.css';

type Category={name:string;products:string[]};
type Assignment={talentId:string|null;groupName:string|null;ownerName:string};
type Props={
  user:CurrentUser;theme:string;kind:'products'|'talents';products:LibraryProduct[];talents:LibraryTalent[];
  allTalents:LibraryTalent[];totalProducts:number;missing:number;loading:boolean;tab:string;
  setTab:(tab:string)=>void;openProduct:(id:string,focusPrice?:boolean)=>void;openTalent:(id:string)=>void;
};

export function CompanyAssetRows({user,theme,kind,products,talents,allTalents,totalProducts,missing,loading,tab,setTab,openProduct,openTalent}:Props){
  const [categories,setCategories]=useState<Category[]>([]);
  const [assignments,setAssignments]=useState<Assignment[]>([]);
  const [error,setError]=useState('');
  const manager=isLibraryManager(user);
  useEffect(()=>{
    setError('');
    let active=true;
    const fail=()=>{if(active)setError(kind==='products'?'类目暂时读不到':'组和运营暂时读不到');};
    if(kind==='products'){
      api<{categories:Category[]}>('/benchmarks').then(data=>{if(active)setCategories(data.categories??[]);},fail);
    }else if(manager){
      api<{items:Assignment[]}>('/library/account-talents').then(data=>{if(active)setAssignments(data.items);},fail);
    }
    return ()=>{active=false;};
  },[kind,manager,allTalents]);
  const categoryNames=new Map(categories.flatMap(c=>c.products.map(name=>[name,c.name] as const)));
  if(kind==='products')return <div className="g4 g4-products">
    <div className="seg" aria-label="产品库筛选" role="group">
      {([['all','全部',totalProducts],['missing','缺图',missing]] as const).map(([key,label,count])=>
        <button key={key} type="button" aria-pressed={tab===key} onClick={()=>setTab(key)}>{label} <b>{count}</b></button>)}
    </div>
    {error&&<p role="status">{error}</p>}
    <section className="panel" aria-label="产品列表">
      <div className="table-wrap"><table className="data-table">
        <thead><tr>{['商品','类目','到手价','三张图','操作'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{products.map(p=><tr key={p.id}>
          <th scope="row"><div className="g4-product">
            <LibraryImage src={(approvedImage(p,'front')||approvedImage(p,'detail')||approvedImage(p,'back'))?.thumbUrl} alt={p.name}/>
            <div><b>{p.name}</b>{p.aliases.length>0&&<small>也叫 {p.aliases.join('、')}</small>}</div>
          </div></th>
          <td>{categoryNames.get(p.name)??p.aliases.map(alias=>categoryNames.get(alias)).find(Boolean)??'—'}</td>
          <td>{p.price!=null?'¥'+p.price:manager?<button type="button" className="g4-text-button" onClick={()=>openProduct(p.id,true)}>＋ 到手价</button>:'—'}</td>
          <td><span className={'tag '+(p.missing.length?'red':'green')}>{p.missing.length?'缺 '+p.missing.length+' 张':'三张齐'}</span></td>
          <td><button type="button" className="g4-button" onClick={()=>openProduct(p.id)} aria-label={(manager?'编辑':'查看')+p.name}>{manager?'编辑':'查看'}</button></td>
        </tr>)}</tbody>
      </table></div>
      {!loading&&!products.length&&<p className="panel-body">没有找到产品</p>}
    </section>
  </div>;
  return <div className="g4 g4-roles">
    {error&&<p role="status">{error}</p>}
    <div className="role-grid">{talents.map(t=>{
      const outfit=t.outfits.find(o=>o.id===t.defaultOutfitId)||t.outfits[0];
      const rows=assignments.filter(a=>a.talentId===t.id);
      const groups=[...new Set(rows.map(a=>a.groupName).filter(Boolean))];
      const owners=[...new Set(rows.map(a=>a.ownerName))];
      const accountCount=t.accounts.filter(a=>user.role==='admin'||a.groupId===user.groupId).length;
      return <article className="role-card panel" key={t.id}>
        <button className="role-photo" type="button" aria-label={(manager?'编辑':'查看')+t.name} onClick={()=>openTalent(t.id)}>
          <LibraryImage src={outfit?.thumbUrl} alt={t.name}/>
          {groups.length>0&&<span className="tag amber">{groups.join(' · ')}</span>}
        </button>
        <div className="role-body"><div className="g4-toolbar">
          <button className="g4-text-button" type="button" onClick={()=>openTalent(t.id)}><b>{t.name}</b></button>
          {manager&&!t.voice&&<span className="tag red">缺声音</span>}
        </div>
        {owners.length>0&&<small>运营 · {owners.join('、')}</small>}
        <div className="g4-toolbar"><small>{t.outfits.length} 套衣服</small>{manager&&<button type="button" className="g4-text-button"
          onClick={()=>goPage(companyPaths.people+'?'+new URLSearchParams({accountTalent:t.id,theme})+'#account-talents')}>{accountCount} 个号</button>}</div>
        </div>
      </article>;
    })}</div>
    {!loading&&!talents.length&&<p>没有找到达人</p>}
  </div>;
}
