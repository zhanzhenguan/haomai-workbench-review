import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {CompanyAssetRows} from './CompanyAssetLibrary';
import {useEffect,useReducer,useRef,useState,type ReactNode,type PointerEvent} from 'react';
import {ProductPrice} from '../overview/ProductPrice';
import {CoverImage} from '../../components/CoverImage';
import {PrototypeModal} from '../../components/LibraryModal';
import type {CurrentUser} from '../../../shared/schema';
import {approvedImage,getProducts,getTalents,imageLabels,imageMetadata,isLibraryManager,libraryWrite,requiredImages,uploadLibraryFile,uploadProductImage,visibleImage,voiceMetadata,type ImageKind,type LibraryAccount,type LibraryProduct,type LibraryTalent,type LibraryOutfit,type UploadState} from '../../utils/company-library-api';
import '../../styles/company/company-library.css';
import {ACCOUNT_TALENTS_CHANGED,TalentAccountCount} from '../talent/AccountTalent';
import {nativeAuthBridge} from '../../utils/bridge';
import {supportsIntro} from '../../../shared/intro';
import {companyPaths} from '../../utils/company-navigation';
import {currentMotion} from '../../hooks/motion-preference';
import {useBuildNavigation} from '../../utils/build-refresh';
import {goPage} from '../../utils/navigation';

function useIntroNav(){const host=typeof window==='undefined'?undefined:nativeAuthBridge(),[available,setAvailable]=useState(!host);useEffect(()=>{let alive=true;if(host)void Promise.resolve(host.getDevice?.()).then(d=>{if(alive)setAvailable(supportsIntro(d?.clientVersion));}).catch(()=>{});return()=>{alive=false;};},[]);return available;}
/** 素材库三个入口（开头库要好麦版本够新）；顶栏里收成一个“素材库”下拉。 */
export function useLibraryEntries(){const intro=useIntroNav();return [
  {id:'products',label:'产品库'},{id:'talents',label:'角色库'},...(intro?[{id:'intros',label:'开头库'}]:[]),
].map(({id,label})=>{const path='/library/'+id;return {id,label,path,go:()=>goPage(path)};});}
export function CompanyLibraryNav({active}:{active:'products'|'talents'|'intros'}){
 const entries=useLibraryEntries(),{press,open}=useBuildNavigation();
 return <>{entries.map(({id,label,path,go})=><button key={id} type="button" className={id===active&&active!=='intros'?'on':undefined}
   onPointerDown={press} onClick={event=>open(event,id===active?undefined:path,go)}>{label}</button>)}</>;
}
export function LibraryHomeButton({user}:{user:CurrentUser}){
 const {press,open}=useBuildNavigation(),path=user.role==='member'?'/workspace':'/';
 const target=user.role==='admin'?'/admin':user.role==='leader'?'/?section=overview':
   user.teamLead?'/workspace/workbench':path;
 return <button type="button" onPointerDown={press} onClick={event=>open(event,target,()=>goPage(path))}>好麦 · 返回工作台</button>;
}
export {goPage};
export function stageLight(event:PointerEvent<HTMLElement>){if(currentMotion()==='low'||matchMedia('(prefers-reduced-motion: reduce)').matches)return;const el=event.currentTarget,r=el.getBoundingClientRect();el.style.setProperty('--mx',event.clientX-r.left+'px');el.style.setProperty('--my',event.clientY-r.top+'px');}
export function LibraryImage({src,alt='',...props}:{src?:string|null;alt?:string;[key:string]:any}){const [failed,setFailed]=useState('');return src&&src!==failed?src.startsWith('/api/')?<CoverImage {...props} src={src} alt={alt} onError={()=>setFailed(src)}/>:<img {...props} src={src} alt={alt} loading="lazy" onError={()=>setFailed(src)}/>:<span className="noimg" role="img" aria-label={alt||'暂无图片'}>暂无图片</span>;}
export function UploadSlot({label,note='',image,readOnly=false,upload,className='',children}:{label:string;note?:string;image?:string|null;readOnly?:boolean;upload?:(file:File,onState:(state:UploadState)=>void)=>Promise<unknown>;className?:string;children?:ReactNode}){
 const input=useRef<HTMLInputElement>(null),lock=useRef(false),[state,setState]=useState<UploadState>(),[drag,setDrag]=useState(false),[error,setError]=useState(''),[localImage,setLocalImage]=useState('');
 useEffect(()=>()=>{if(localImage)URL.revokeObjectURL(localImage);},[localImage]);
 const accept=async(file?:File)=>{if(!file||lock.current||readOnly||!upload)return;lock.current=true;setError('');try{await imageMetadata(file);setLocalImage(URL.createObjectURL(file));await upload(file,setState);}catch(e){setLocalImage('');setError((e as Error).message);setState(undefined);}finally{lock.current=false;}};
 const shownImage=localImage||image,busy=state?.phase==='uploading'||state?.phase==='processing';
 return <div className={'upload-cell '+className+(shownImage?' got':' miss')+(drag?' dropping':'')} onDragOver={e=>{if(!readOnly&&!busy){e.preventDefault();setDrag(true);}}} onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);if(!readOnly)void accept(e.dataTransfer.files[0]);}}>
  <button type="button" className="upload-pick" disabled={readOnly||busy} aria-label={readOnly?[label,note].filter(Boolean).join(' · '):label+(shownImage?' · 换图':' · 上传图片')} onClick={()=>input.current?.click()}>{shownImage?<LibraryImage src={shownImage} alt={label}/>:<><b>{readOnly?'':'＋ '}{label}</b>{readOnly?note&&<small>{note}</small>:<small>拖图或点选</small>}</>}<span className="upload-label">{label}</span></button>
  {!readOnly&&<input hidden ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-label={label+'图片文件'} onChange={e=>{void accept(e.target.files?.[0]);e.target.value='';}}/>}
  {state&&<div className={'upload-state '+state.phase} role="status">{busy&&<progress max="100" value={state.percent}/>}<b>{state.phase==='uploading'?state.percent+'% · ':''}{state.message}</b></div>}
  {error&&<small role="alert" className="upload-error">{error}</small>}{children}
 </div>;
}
export class CompanyLibraryController {
 listeners=new Set<()=>void>();products:LibraryProduct[]=[];talents:LibraryTalent[]=[];accounts:LibraryAccount[]=[];groups:{id:string;name:string}[]=[];loading=true;busy=false;error='';notice='';
 changed=()=>{for(const fn of this.listeners)fn();};subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn);};};
 async load(){this.error='';try{const [products,talents]=await Promise.all([getProducts(),getTalents()]);this.products=products.items;this.talents=talents.items;}catch(e){this.error=(e as Error).message;}finally{this.loading=false;this.changed();}}
 async run(work:()=>Promise<unknown>,message='已保存'){if(this.busy)return;this.busy=true;this.error='';this.changed();try{await work();this.notice=message;await this.load();}catch(e){this.error=(e as Error).message;}finally{this.busy=false;this.changed();}}
}
export function CompanyLibraryPage({user,theme,kind}:{user:CurrentUser;theme:string;kind:'products'|'talents'}){
 const [c]=useState(()=>new CompanyLibraryController()),[,redraw]=useReducer(n=>n+1,0);useEffect(()=>{const off=c.subscribe(redraw);void c.load();return off;},[c]);return <CompanyLibraryView c={c} user={user} theme={theme} kind={kind}/>;
}
export function CompanyLibraryView({c,user,theme,kind}:{c:CompanyLibraryController;user:CurrentUser;theme:string;kind:'products'|'talents'}){
 const companyHeader=useCompanyHeader();
 useEffect(()=>{const reload=()=>void c.load();window.addEventListener(ACCOUNT_TALENTS_CHANGED,reload);return()=>window.removeEventListener(ACCOUNT_TALENTS_CHANGED,reload);},[c]);
 const [q,setQ]=useState(''),[tab,setTab]=useState('all'),[drawer,setDrawer]=useState<{kind:'product'|'talent';id:string;focusPrice?:boolean}|null>(null),manager=isLibraryManager(user);
 // 11-10: the data page's 达人跑量 opens a 达人 here with ?talent=.
 useEffect(()=>{setQ('');setTab('all');const id=kind==='talents'?new URLSearchParams(location.search).get('talent'):null;setDrawer(id?{kind:'talent',id}:null);},[kind]);
 const products=c.products.filter(p=>(!q||[p.name,...p.aliases].join(' ').toLowerCase().includes(q.toLowerCase()))&&(tab==='all'||p.missing.length)).sort((a,b)=>Number(!!b.missing.length)-Number(!!a.missing.length));
 const talents=c.talents.filter(t=>t.name.includes(q)),missing=c.products.filter(p=>p.missing.length).length,missingVoice=c.talents.filter(t=>!t.voice).length;
 const p=drawer?.kind==='product'?c.products.find(p=>p.id===drawer.id):undefined,t=drawer?.kind==='talent'?c.talents.find(t=>t.id===drawer.id):undefined;
 const close=()=>setDrawer(null),stats=kind==='products'?[['产品',c.products.length],['三张齐',c.products.length-missing],['缺图',missing]]:[['达人',c.talents.length],['衣服',c.talents.reduce((n,t)=>n+t.outfits.length,0)],...(manager&&missingVoice?[['缺声音',missingVoice]]:[])];
 return <div className={'company-ui'+(companyHeader?' g4-assets':'')} data-theme={theme} aria-busy={c.loading}>
  {!companyHeader&&<header className="company-nav"><LibraryHomeButton user={user}/><nav aria-label="素材库"><CompanyLibraryNav active={kind}/></nav><span>{user.name} · {manager?'管理资料':'浏览资料'}</span></header>}
  <main className="lib">
   {companyHeader&&<CompanyPageHead title={kind==='products'?'产品库':'角色库'} section="资产与系统" description="公司素材库 · 四个组都能用"
     metric={!c.loading&&<><b>{kind==='products'?c.products.length:c.talents.length}</b> {kind==='products'?'个产品':'位达人'}</>}>
     {manager&&<button className="g4-button g4-primary" disabled={c.busy} onClick={()=>setDrawer({kind:kind==='products'?'product':'talent',id:'new'})}>＋ 新增 <span>{kind==='products'?'产品':'达人'}</span></button>}
   </CompanyPageHead>}
   <div className="lhd" onPointerMove={stageLight}>{!companyHeader&&<><div className="eb">公司素材库 · 四个组都能用</div><h2>{kind==='products'?'产品库':'角色库'}</h2><span className="sp"/></>}<label className="search"><input aria-label={kind==='products'?'搜名字或别名':'搜达人'} placeholder={kind==='products'?'搜名字或别名':'搜达人'} value={q} onChange={e=>setQ(e.target.value)}/></label>{!companyHeader&&manager&&<button className="bp" disabled={c.busy} onClick={()=>setDrawer({kind:kind==='products'?'product':'talent',id:'new'})}>＋ {kind==='products'?'新产品':'新达人'}</button>}
   <button className="bs" disabled={c.busy} onClick={()=>void c.load()}>刷新素材</button><div className="kpis">{stats.map(([label,value],i)=><div className={'kpi'+(i>1?' w':'')} key={label}><small>{label}</small><b>{value}</b></div>)}</div>
  </div>
  {c.loading&&<p role="status">正在读素材库…</p>}{c.error&&<div role="alert" className="banner">{c.error}<button className="bs" onClick={()=>void c.load()}>重新读取</button></div>}{c.notice&&<p role="status">{c.notice}</p>}
  {companyHeader?<CompanyAssetRows user={user} theme={theme} kind={kind} products={products} talents={talents} allTalents={c.talents}
    totalProducts={c.products.length} missing={missing} loading={c.loading} tab={tab}
    setTab={setTab} openProduct={(id,focusPrice)=>setDrawer({kind:'product',id,focusPrice})} openTalent={id=>setDrawer({kind:'talent',id})}/>:
  kind==='products'?<><div className="tabs">{[['all','全部',c.products.length],['missing','缺图',missing]].map(([value,label,n])=><button key={value} className={tab===value?'on':''} onClick={()=>setTab(String(value))}>{label} <b>{n}</b></button>)}</div>
   <div className="grid">{products.map(p=><button className="pc" key={p.id} onClick={()=>setDrawer({kind:'product',id:p.id})}><div className="im"><LibraryImage src={(approvedImage(p,'front')||approvedImage(p,'detail')||approvedImage(p,'back'))?.thumbUrl} alt={p.name}/><span className={'tag '+(p.missing.length?'warn':'ok')}>{p.missing.length?'缺 '+p.missing.length+' 张':'三张齐'}</span>{p.price!=null?<span className="product-price-tag"><small>到手价</small> {p.price}</span>:manager&&<span className="product-add-price" role="button" tabIndex={0} onClick={e=>{e.stopPropagation();setDrawer({kind:'product',id:p.id,focusPrice:true});}} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();setDrawer({kind:'product',id:p.id,focusPrice:true});}}}>＋ 到手价</span>}</div><div className="bd"><b>{p.name}</b>{p.aliases.length>0&&<small>也叫 {p.aliases.join('、')}</small>}<div className="mini">{requiredImages.map(k=>{const image=visibleImage(p,k);return <i key={k} className={image?'':'miss'} data-l={imageLabels[k][0]}>{image&&<LibraryImage src={image.thumbUrl} alt={imageLabels[k]}/>}</i>;})}</div></div></button>)}</div>{!c.loading&&!products.length&&<p>没有找到产品</p>}
  </>:<><div className="grid">{talents.map(t=>{const outfit=t.outfits.find(o=>o.id===t.defaultOutfitId)||t.outfits[0];return <article className="tc" key={t.id}><button className="talent-open" onClick={()=>setDrawer({kind:'talent',id:t.id})}><div className="im"><LibraryImage src={outfit?.thumbUrl} alt={t.name}/>{manager&&!t.voice&&<span className="tag warn">缺声音</span>}<div className="stack">{t.outfits.slice(1,4).map(o=><LibraryImage key={o.id} src={o.thumbUrl} alt={o.name}/>)}</div></div><div className="bd"><div><b>{t.name}</b><small>{t.outfits.length} 套衣服</small></div></div></button>{manager&&<div className="bd at-count-row"><button type="button" className="at-count-link" onClick={()=>goPage(companyPaths.people+'?'+new URLSearchParams({accountTalent:t.id,theme})+'#account-talents')}><TalentAccountCount count={t.accounts.filter(a=>user.role==='admin'||a.groupId===user.groupId).length}/></button></div>}</article>;})}</div>{!c.loading&&!talents.length&&<p>没有找到达人</p>}</>}
  </main>
  {drawer&&<PrototypeModal title={drawer.kind==='product'?'产品资料':'达人资料'} onClose={close} overlayClass="company-drawer-mask"><aside className="drawer" onClick={e=>e.stopPropagation()}><div className="dr-hd"><div><h3>{p?.name||t?.name||(drawer.kind==='product'?'新产品':'新达人')}</h3><p>{manager?'资料全公司共用':'资料只读'}</p></div><span className="sp"/><button className="x" aria-label="关闭资料" onClick={close}>×</button></div><div className="dr-bd">{drawer.kind==='product'?<ProductEditor focusPrice={drawer.focusPrice} admin={user.role==='admin'} onDeleted={close} key={drawer.id} c={c} product={p} manager={manager} onCreated={id=>setDrawer({kind:'product',id})}/>:<TalentEditor admin={user.role==='admin'} onDeleted={close} key={drawer.id} c={c} talent={t} manager={manager} onCreated={id=>setDrawer({kind:'talent',id})}/>}</div>{c.error&&<p className="upload-error" role="alert">{c.error}</p>}</aside></PrototypeModal>}
 </div>;
}
function PickImage({label,onPick,disabled}:{label:string;onPick:(file:File)=>void;disabled:boolean}){return <UploadSlot label={label} readOnly={disabled} upload={async(file,onState)=>{onPick(file);onState({phase:'done',percent:100,message:'已选'});}}/>;}
function ProductEditor({c,product:p,manager,onCreated,admin,onDeleted,focusPrice}:{focusPrice?:boolean;c:CompanyLibraryController;product?:LibraryProduct;manager:boolean;onCreated:(id:string)=>void;admin:boolean;onDeleted:()=>void}){
 const [name,setName]=useState(p?.name||''),[aliases,setAliases]=useState(p?.aliases.join('、')||''),[files,setFiles]=useState<Partial<Record<ImageKind,File>>>({}),created=useRef<LibraryProduct>(),done=useRef(new Map<ImageKind,File>());
 const save=()=>c.run(async()=>{
  if(p){await libraryWrite('/products/'+p.id,{name,aliases:aliases.split(/[、,\n]/).map(a=>a.trim()).filter(Boolean)},'PATCH');return;}
  const next=created.current||await libraryWrite<LibraryProduct>('/products',{name});created.current=next;if(next.name!==name){await libraryWrite('/products/'+next.id,{name},'PATCH');next.name=name;}
  for(const kind of requiredImages){const file=files[kind]!;if(done.current.get(kind)!==file){await uploadProductImage(next.id,kind,file,()=>{});done.current.set(kind,file);}}
  c.products=[...c.products.filter(p=>p.id!==next.id),next];onCreated(next.id);
 },p?'已保存':'已加进库');
 return <><form className="library-form" onSubmit={e=>{e.preventDefault();void save();}}>
  <label>名字{manager?<input required value={name} disabled={c.busy} onChange={e=>setName(e.target.value)}/>:<b>{p?.name}</b>}</label>
  {p&&p.aliases.length>0&&!manager&&<p>也叫 {p.aliases.join('、')}</p>}
  {p&&manager&&<label>别名<input value={aliases} disabled={c.busy} onChange={e=>setAliases(e.target.value)}/></label>}
  <div className="big3">{requiredImages.map(kind=>p?<UploadSlot key={kind} label={imageLabels[kind]} image={visibleImage(p,kind)?.url} readOnly={!manager||c.busy} upload={async(file,onState)=>{await uploadProductImage(p.id,kind,file,onState);await c.load();}}/>:<PickImage key={kind} label={imageLabels[kind]} disabled={c.busy} onPick={file=>setFiles(s=>({...s,[kind]:file}))}/>)}</div>
  {p&&<ProductPrice product={p} manager={manager} autoFocus={focusPrice} onSaved={price=>{c.products=c.products.map(item=>item.id===p.id?{...item,price}:item);c.changed();}}/>}
  {manager&&<button className="bp" disabled={c.busy||!name.trim()||!p&&!requiredImages.every(k=>files[k])}>{c.busy?'正在保存…':p?'保存名字和别名':'加进库'}</button>}
 </form>{admin&&p&&<button className="bs" disabled={c.busy} onClick={()=>{if(window.confirm('停用这个产品？历史任务会保留素材。'))void c.run(async()=>{await libraryWrite('/products/'+p.id,{},'DELETE');onDeleted();},'产品已停用');}}>停用产品</button>}</>;
}
function OutfitName({o,c,manager}:{o:LibraryOutfit;c:CompanyLibraryController;manager:boolean}){
 const [editing,setEditing]=useState(false),[name,setName]=useState(o.name);if(!manager)return <small>{o.name}</small>;
 return editing?<input autoFocus className="outfit-name" aria-label="衣服名字" value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}if(e.key==='Escape'){setName(o.name);setEditing(false);}}} onBlur={()=>{setEditing(false);if(name.trim()&&name.trim()!==o.name)void c.run(()=>libraryWrite('/outfits/'+o.id,{name:name.trim()},'PATCH'));}}/>:<button className="mk" disabled={c.busy} onClick={()=>{setName(o.name);setEditing(true);}}>{o.name}</button>;
}
function TalentEditor({c,talent:t,manager,onCreated,admin,onDeleted}:{c:CompanyLibraryController;talent?:LibraryTalent;manager:boolean;onCreated:(id:string)=>void;admin:boolean;onDeleted:()=>void}){
 const [name,setName]=useState(t?.name||''),[file,setFile]=useState<File>(),created=useRef<LibraryTalent>(),firstOutfit=useRef<string>(),addedOutfit=useRef<string>(),[voiceState,setVoiceState]=useState<UploadState>();const voiceInput=useRef<HTMLInputElement>(null);
 const outfitUpload=async(id:string,file:File,onState:(s:UploadState)=>void)=>{const meta=await imageMetadata(file);await uploadLibraryFile('/outfits/'+id+'/image',()=>'/outfits/'+id+'/ready',file,meta,onState);};
 return <><form className="library-form" onSubmit={e=>{e.preventDefault();void c.run(async()=>{
  if(t){await libraryWrite('/talents/'+t.id,{name},'PATCH');return;}
  const next=created.current||await libraryWrite<LibraryTalent>('/talents',{name});created.current=next;if(next.name!==name){await libraryWrite('/talents/'+next.id,{name},'PATCH');next.name=name;}
  const oid=firstOutfit.current||(await libraryWrite('/talents/'+next.id+'/outfits',{name:'衣服 1'})).id;firstOutfit.current=oid;
  await outfitUpload(oid,file!,()=>{});await libraryWrite('/talents/'+next.id,{defaultOutfitId:oid},'PATCH');c.talents=[...c.talents.filter(t=>t.id!==next.id),next];onCreated(next.id);
 },t?'已保存':'已加进库');}}><label>名字{manager?<input required disabled={c.busy} value={name} onChange={e=>setName(e.target.value)}/>:<b>{name}</b>}</label>{!t&&<PickImage label="参考图" disabled={c.busy} onPick={setFile}/>}{manager&&<button className="bp" disabled={c.busy||!name.trim()||!t&&!file}>{c.busy?'正在保存…':t?'保存名字':'加进库'}</button>}</form>
 {t&&<><div className="dr-sec"><h4>衣服 <small>一套一张参考图</small></h4><div className="ofits">{t.outfits.map(o=><div className="of2" key={o.id}><UploadSlot label={o.name} image={o.url} readOnly={!manager||c.busy} upload={async(file,onState)=>{await outfitUpload(o.id,file,onState);await c.load();}}/><OutfitName key={o.name} o={o} c={c} manager={manager}/>{t.defaultOutfitId===o.id?<span className="tag">默认</span>:manager&&<button className="mk" disabled={c.busy} onClick={()=>void c.run(()=>libraryWrite('/talents/'+t.id,{defaultOutfitId:o.id},'PATCH'))}>设成默认</button>}{admin&&<button className="mk" disabled={c.busy} onClick={()=>{if(window.confirm('停用这套衣服？'))void c.run(()=>libraryWrite('/outfits/'+o.id,{},'DELETE'));}}>停用</button>}</div>)}
  {manager&&<UploadSlot label="一套衣服" className="add-outfit" readOnly={c.busy} upload={async(file,onState)=>{let n=t.outfits.length+1;while(t.outfits.some(o=>o.name==='衣服 '+n))n++;const oid=addedOutfit.current||(await libraryWrite('/talents/'+t.id+'/outfits',{name:'衣服 '+n})).id;addedOutfit.current=oid;await outfitUpload(oid,file,onState);if(!t.defaultOutfitId)await libraryWrite('/talents/'+t.id,{defaultOutfitId:oid},'PATCH');addedOutfit.current=undefined;await c.load();}}/>}
 </div></div>{manager&&<div className="voice-line"><small>{t.voice?'声音 '+Number(t.voice.seconds.toFixed(1))+' 秒':'缺声音'} · </small><button type="button" className="mk" disabled={c.busy} onClick={()=>voiceInput.current?.click()}>{t.voice?'换':'传一条'}</button><input hidden ref={voiceInput} type="file" accept="audio/wav,audio/x-wav,.wav" aria-label="声音文件" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void c.run(async()=>{const meta=await voiceMetadata(file);await uploadLibraryFile('/talents/'+t.id+'/voice',()=>'/talents/'+t.id+'/voice/ready',file,meta,setVoiceState);});}}/>{voiceState&&<small role="status">{voiceState.message}</small>}</div>}
 {admin&&<button className="bs" disabled={c.busy} onClick={()=>{if(window.confirm('停用这个达人？'))void c.run(async()=>{await libraryWrite('/talents/'+t.id,{},'DELETE');onDeleted();},'达人已停用');}}>停用达人</button>}</>}
 </>;
}
