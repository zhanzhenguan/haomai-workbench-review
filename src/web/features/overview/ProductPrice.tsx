import {useEffect,useRef,useState} from 'react';
import {libraryWrite,type LibraryProduct} from '../../utils/company-library-api';

export function ProductPrice({product:p,manager,inline=false,autoFocus=false,onSaved,onSaving}:{product:LibraryProduct;manager:boolean;inline?:boolean;autoFocus?:boolean;onSaved:(price:number|null)=>void;onSaving?:(saving:boolean)=>void}){
 const [value,setValue]=useState(p.price==null?'':String(p.price)),[editing,setEditing]=useState(false),[saving,setSaving]=useState(false),[saved,setSaved]=useState(false),[error,setError]=useState('');
 const input=useRef<HTMLInputElement>(null),lock=useRef(false),timer=useRef<ReturnType<typeof setTimeout>>(),dirty=useRef(false),stored=useRef(p.price??null),expectedPrice=useRef(p.price??null);
 useEffect(()=>{stored.current=p.price??null;if(!dirty.current)setValue(p.price==null?'':String(p.price));},[p.price]);
 useEffect(()=>()=>{clearTimeout(timer.current);},[]);
 useEffect(()=>{if(autoFocus||editing)input.current?.focus();},[autoFocus,editing]);
 const save=async()=>{
  if(lock.current)return;
  if(!dirty.current){setEditing(false);return;}
  const raw=value.trim(),price=raw===''?null:Number(raw);
  if(raw!==''&&(!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})?$/.test(raw)||!Number.isFinite(price)||price!==null&&(price<=0||price>100000))){setError('到手价请填大于 0、最多 100000 元的数，最多两位小数');return;}
  if(price===expectedPrice.current){dirty.current=false;setValue(stored.current==null?'':String(stored.current));setError('');setEditing(false);return;}
  lock.current=true;setSaving(true);onSaving?.(true);setError('');setSaved(false);clearTimeout(timer.current);
  try{const result=await libraryWrite<LibraryProduct>('/products/'+p.id,{price,expectedPrice:expectedPrice.current},'PATCH');stored.current=result.price;dirty.current=false;setValue(result.price==null?'':String(result.price));onSaved(result.price);setEditing(false);setSaved(true);timer.current=setTimeout(()=>setSaved(false),1600);}
  catch(e){
   const failure=e as Error&{code?:string;data?:{price?:number|null}};
   if(failure.code==='LIBRARY_PRICE_CHANGED'&&failure.data?.price!==undefined){
    const latest=failure.data.price;stored.current=latest;dirty.current=false;
    setValue(latest==null?'':String(latest));onSaved(latest);setEditing(false);
   }
   setError('没存上：'+failure.message);
  }
  finally{lock.current=false;setSaving(false);onSaving?.(false);}
 };
 const field=<label className={inline?'price-pin':'price-box'}><input ref={input} aria-label="到手价" inputMode="decimal" placeholder={inline?'到手价':'不填'} value={value} disabled={saving} onChange={e=>{if(!dirty.current)expectedPrice.current=stored.current;dirty.current=true;setValue(e.target.value);setSaved(false);}} onBlur={()=>void save()} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.stopPropagation();e.currentTarget.blur();}if(e.key==='Escape'&&inline){e.preventDefault();dirty.current=false;setValue(stored.current==null?'':String(stored.current));setError('');setEditing(false);}}}/><em>元</em></label>;
 if(inline)return <span className="clone-price">{manager&&editing?field:p.price!=null?<span className="price-pill"><small>到手价</small> {p.price}</span>:manager?<button type="button" className="price-pill add" onClick={()=>setEditing(true)}>＋ 填到手价</button>:<span className="price-pill none">没填价格</span>}{error&&<span role="alert" className="price-error">{error}</span>}</span>;
 return <div className="product-price"><div className="price-top"><b>到手价</b>{manager&&<small>可以不填</small>}{manager?field:<span className="price-read">{p.price!=null?<>{p.price} <small>元</small></>:<small>没填 · 找组长填</small>}</span>}{manager&&<span className={'price-saved'+(saved?' show':'')} role="status">{saved?'已存':saving?'正在存…':''}</span>}</div><div className="price-what">{p.price!=null?<>复刻时原片的报价那句<b>照报 {p.price} 元</b></>:<>{manager?'不填':'没填'}：复刻时原片的报价那句<b>换成催单</b>，不报数</>}</div>{error&&<p role="alert" className="price-error">{error}</p>}</div>;
}
