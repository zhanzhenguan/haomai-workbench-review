import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyHeader} from '../../hooks/company-header-context';
import '../../styles/company/company-gemini-4.css';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {CurrentUser} from '../../../shared/schema';
import type {Intro,IntroLibraryData,IntroTalent} from '../../../shared/intro';
import {getIntros,getIntroTalents,introWrite,introDuration,uploadIntro} from '../../utils/intro-api';
import {IntroTalentAvatar} from '../intro/IntroTalentAvatar';
import {IntroPreviewVideo} from '../intro/IntroPreviewVideo';
import {CompanyLibraryNav,LibraryHomeButton,stageLight} from '../library/CompanyLibrary';
import '../../styles/workspace/intro-library.css';

const reducedMotion='(prefers-reduced-motion: reduce)';
let stopActiveIntroThumb:(()=>void)|undefined;

function IntroProductLabel({intro}:{intro:Intro}){
  return intro.legacyProduct?<><span>{intro.product}</span><small>旧</small></>:intro.product||'不限产品';
}

export function IntroThumb({intro,hover=false}:{intro:Intro;hover?:boolean}){
  const [playing,setPlaying]=useState(false),ref=useRef<HTMLVideoElement>(null);
  const timer=useRef<number>();
  const stop=useCallback(()=>{
    window.clearTimeout(timer.current);
    timer.current=undefined;
    if(stopActiveIntroThumb===stop)stopActiveIntroThumb=undefined;
    const video=ref.current;
    if(video?.hasAttribute('src')){
      video.removeAttribute('src');
      video.load();
    }
    setPlaying(false);
  },[]);
  useLayoutEffect(()=>{
    if(!hover||!intro.url)return;
    const media=matchMedia(reducedMotion);
    const onVisibility=()=>{if(media.matches||document.hidden)stop();};
    media.addEventListener('change',onVisibility);
    document.addEventListener('visibilitychange',onVisibility);
    return ()=>{
      media.removeEventListener('change',onVisibility);
      document.removeEventListener('visibilitychange',onVisibility);
      stop();
    };
  },[hover,intro.url,stop]);
  const start=()=>{
    if(!hover||!intro.url||document.hidden||matchMedia(reducedMotion).matches)return;
    timer.current=window.setTimeout(()=>{
      timer.current=undefined;
      if(document.hidden||matchMedia(reducedMotion).matches)return;
      stopActiveIntroThumb?.();
      stopActiveIntroThumb=stop;
      setPlaying(true);
    },300);
  };
  return <span className="intro-thumb" onMouseEnter={start} onMouseLeave={stop}>
    {intro.coverUrl&&<img src={intro.coverUrl} alt={intro.name} loading="lazy"/>}
    {hover&&playing&&intro.url&&<IntroPreviewVideo ref={ref} src={intro.url+'#t=0,4'} preload="none" autoPlay muted playsInline onTimeUpdate={e=>{if(e.currentTarget.currentTime>=Math.min(4,intro.durationMs/1000))e.currentTarget.currentTime=0;}} onEnded={e=>{e.currentTarget.currentTime=0;void e.currentTarget.play().catch(()=>{});}}/>}
  </span>;
}

type TalentMenuTarget={intro:Intro;anchor:HTMLButtonElement};
function IntroTalentMenu({target,talents,theme,onPick,onClose}:{target:TalentMenuTarget;talents:IntroTalent[];theme:string;onPick:(talent:IntroTalent|null)=>Promise<void>;onClose:()=>void}){
  const ref=useRef<HTMLDivElement>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    const closeOutside=(event:PointerEvent)=>{
      const node=event.target as Node;
      if(!ref.current?.contains(node)&&!target.anchor.contains(node))onClose();
    };
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')onClose();};
    ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({preventScroll:true});
    document.addEventListener('pointerdown',closeOutside);
    document.addEventListener('keydown',escape);
    window.addEventListener('resize',onClose);
    window.addEventListener('scroll',onClose);
    return ()=>{
      document.removeEventListener('pointerdown',closeOutside);
      document.removeEventListener('keydown',escape);
      window.removeEventListener('resize',onClose);
      window.removeEventListener('scroll',onClose);
      if(document.activeElement===document.body)target.anchor.focus({preventScroll:true});
    };
  },[]);
  const pick=async(talent:IntroTalent|null)=>{
    setBusy(true);setError('');
    try{await onPick(talent);}catch(e){setError((e as Error).message);setBusy(false);}
  };
  const anchor=target.anchor.getBoundingClientRect(),left=Math.max(12,Math.min(anchor.left,window.innerWidth-332));
  const availableBelow=window.innerHeight-anchor.bottom;
  const above=availableBelow<290&&anchor.top>availableBelow;
  return createPortal(<div className="intro-scope intro-overlay" data-theme={theme}>
    <div className="intro-talent-menu" role="dialog" aria-label="改谁出镜" ref={ref} style={{left,top:above?undefined:anchor.bottom+6,bottom:above?window.innerHeight-anchor.top+6:undefined,maxHeight:Math.max(80,(above?anchor.top:availableBelow)-18)}}>
      <button className="intro-general-option" disabled={busy} aria-pressed={target.intro.kind!=='talent'} onClick={()=>void pick(null)}><b>通用</b><span>谁的片子都能配</span></button>
      <div className="intro-talent-menu-title">达人专属 · 选是谁出镜</div>
      <div className="intro-talent-options">{talents.map(talent=><button key={talent.id} disabled={busy} aria-pressed={target.intro.talentId===talent.id} onClick={()=>void pick(talent)}><IntroTalentAvatar name={talent.name} url={talent.avatarUrl}/><span>{talent.name}</span></button>)}</div>
      {error&&<p role="alert">{error}</p>}
    </div>
  </div>,document.body);
}

export function IntroLibraryPage({user,theme}:{user:CurrentUser;theme:string}){
  const companyHeader=useCompanyHeader();
  const [data,setData]=useState<IntroLibraryData>(),[group,setGroup]=useState(user.groupId||'all'),[who,setWho]=useState('all'),[lead,setLead]=useState(''),[product,setProduct]=useState<string|null>(null),[sort,setSort]=useState('new'),[trash,setTrash]=useState(false),[viewerId,setViewerId]=useState<string|null>(null),[menu,setMenu]=useState(''),[drag,setDrag]=useState(false),[error,setError]=useState(''),[toast,setToast]=useState<{text:string;undoId?:string}|null>(null),[uploads,setUploads]=useState<{id:string;name:string;pct:number;url:string;error?:string}[]>([]);
  const [face,setFace]=useState('all'),[talents,setTalents]=useState<IntroTalent[]>(),[talentMenu,setTalentMenu]=useState<TalentMenuTarget|null>(null);
  const viewer=data?.items.find(i=>i.id===viewerId);
  const input=useRef<HTMLInputElement>(null),depth=useRef(0),timer=useRef<ReturnType<typeof setTimeout>>();
  const lifetime=useRef<AbortController>();
  const rosterRequest=useRef<Promise<IntroTalent[]>>();
  const loadTalents=()=>rosterRequest.current??=(getIntroTalents().then(roster=>{setTalents(roster);return roster;}).catch(error=>{
    rosterRequest.current=undefined;
    throw error;
  }));
  const load=async()=>{
    try{
      const [intros]=await Promise.all([getIntros(),loadTalents().catch(()=>undefined)]);
      setData(intros);
    }catch(e){setError((e as Error).message);}
  };
  useEffect(()=>{lifetime.current=new AbortController();void load();return()=>{lifetime.current?.abort();clearTimeout(timer.current);};},[]);
  const run=async(fn:()=>Promise<unknown>)=>{setError('');try{await fn();await load();}catch(e){setError((e as Error).message);}};
  const people=data?.people||[],leads=people.filter(p=>p.groupId===group&&p.teamLead),members=people.filter(p=>p.groupId===group&&(p.id===lead||p.teamLeadId===lead));
  const groupItems=(data?.items||[]).filter(i=>group==='all'||i.groupId===group);
  const scope=(data?.items||[]).filter(i=>(group==='all'||i.groupId===group)&&(who==='all'?!lead||members.some(p=>p.id===i.uploadedBy):i.uploadedBy===(who==='me'?user.id:who)));
  const faces=new Map<string,IntroTalent&{count:number}>();
  let generalCount=0;
  for(const i of scope){
    if(i.kind!=='talent'){generalCount++;continue;}
    if(!i.talentId||!i.talentName)continue;
    const entry=faces.get(i.talentId);
    if(entry)entry.count++;
    else faces.set(i.talentId,{id:i.talentId,name:i.talentName,avatarUrl:i.talentAvatarUrl,count:1});
  }
  const rosterOrder=new Map(talents?.map((talent,index)=>[talent.id,index]));
  const faceOptions=[...faces.values()].sort((a,b)=>
    (rosterOrder.get(a.id)??rosterOrder.size)-(rosterOrder.get(b.id)??rosterOrder.size)||a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id));
  const currentFace=face==='general'||faces.has(face)?face:'all';
  const faceScope=scope.filter(i=>currentFace==='all'||(currentFace==='general'?i.kind!=='talent':i.talentId===currentFace));
  const products=['',...(data?.products||[])],productCounts=new Map<string,number>();
  for(const intro of faceScope){
    if(!intro.legacyProduct)productCounts.set(intro.product,(productCounts.get(intro.product)??0)+1);
  }
  const filters=products.filter(p=>productCounts.has(p));
  const currentProduct=product!==null&&filters.includes(product)?product:null;
  const items=faceScope.filter(i=>currentProduct===null||(!i.legacyProduct&&i.product===currentProduct)).sort((a,b)=>sort==='new'?b.createdAt-a.createdAt:b.totalUses-a.totalUses||b.createdAt-a.createdAt);
  const own=group===user.groupId&&who==='all'&&!lead||group===user.groupId&&who==='me',groupName=group==='all'?'全公司':data?.groups.find(g=>g.id===group)?.name||user.groupName;
  const leadName=lead?(people.find(p=>p.id===lead)?.name||'')+'小组':'';const whoName=who==='me'?'我传的':who!=='all'?[leadName,(people.find(p=>p.id===who)?.name||'')+'传的'].filter(Boolean).join(' › '):leadName;
  const deleted=(data?.deleted||[]).filter(i=>group==='all'||i.groupId===group);
  const notify=(text:string,undoId?:string)=>{setToast({text,undoId});clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(null),7000);};
  const remove=(i:Intro)=>run(async()=>{await introWrite(i.id,{},'DELETE');setViewerId(null);notify('删了「'+i.name+'」',i.id);});
  const filterFace=(id:string)=>{setFace(id);setProduct(null);};
  const resetFilters=()=>filterFace('all');
  const openTalentMenu=async(intro:Intro,anchor:HTMLButtonElement)=>{
    if(talentMenu?.anchor===anchor){setTalentMenu(null);return;}
    setMenu('');setError('');
    try{
      await loadTalents();
      if(!anchor.isConnected)return;
      setTalentMenu({intro,anchor});
    }catch(e){setError((e as Error).message);}
  };
  const updateTalent=async(talent:IntroTalent|null)=>{
    if(!talentMenu)return;
    const {intro}=talentMenu;
    await introWrite(intro.id,{kind:talent?'talent':'general',talentId:talent?.id??null},'PATCH');
    setTalentMenu(null);
    notify('「'+intro.name+'」改成了'+(talent?' '+talent.name+'专属':'通用'));
    await load();
  };
  const accept=async(files:FileList|File[])=>{if(!own)return;for(const file of Array.from(files)){
    if(lifetime.current?.signal.aborted)break;
    const id=crypto.randomUUID(),url=URL.createObjectURL(file);setUploads(rows=>[{id,name:file.name,pct:0,url},...rows]);
    try{await uploadIntro(file,pct=>setUploads(rows=>rows.map(r=>r.id===id?{...r,pct}:r)),lifetime.current?.signal);setUploads(rows=>rows.filter(r=>r.id!==id));await load();}catch(e){setUploads(rows=>rows.map(r=>r.id===id?{...r,error:(e as Error).message}:r));}finally{URL.revokeObjectURL(url);}
  }};
  return <div className={'intro-scope intro-library'+(companyHeader?' g4-intros':'')} data-theme={theme} aria-busy={!data&&!error} onDragEnter={e=>{if(own&&e.dataTransfer.types.includes('Files')){e.preventDefault();depth.current++;setDrag(true);}}} onDragOver={e=>{if(own)e.preventDefault();}} onDragLeave={()=>{if(--depth.current<=0)setDrag(false);}} onDrop={e=>{e.preventDefault();depth.current=0;setDrag(false);void accept(e.dataTransfer.files);}}>
    {!companyHeader&&<header className="intro-nav"><LibraryHomeButton user={user}/><nav aria-label="素材库"><CompanyLibraryNav active="intros"/></nav><span>{user.name}</span></header>}
    <main className="intro-wrap">
      {companyHeader&&<CompanyPageHead title="开头库" section="资产与系统" description="AI 开头库" metric={data&&<><b>{scope.length}</b> 个开头</>}>
        {user.groupId&&<button type="button" className="g4-button g4-primary" onClick={()=>{
          if(!own){setGroup(user.groupId!);setWho('all');setLead('');resetFilters();}
          input.current?.click();
        }}>＋ 新增开头</button>}
      </CompanyPageHead>}
      <div className="intro-head" onPointerMove={stageLight}><div>{!companyHeader&&<><div className="eb">AI 开头库</div><div className="big"><b>{scope.length}</b><span>个开头</span></div></>}<div className="sub">{[groupName,whoName].filter(Boolean).join(' › ')}{!whoName&&group!=='all'?'传的':''} · 今天一共用了 {scope.reduce((n,i)=>n+i.todayUses,0)} 次</div></div><div className="gseg">{[{id:'all',name:'全公司',count:data?.items.length||0},...(data?.groups||[])].map(g=><button key={g.id} className={group===g.id?'on':''} onClick={()=>{setGroup(g.id);setWho('all');setLead('');resetFilters();}}>{g.name} <em>{g.count}</em></button>)}</div></div>
      <div className="who" role="group" aria-label="谁传的"><span className="wl">谁传的</span>
        <button className={'pc '+(who==='all'&&!lead?'on':'')} onClick={()=>{setWho('all');setLead('');resetFilters();}}>{group==='all'?'全公司':'全组'}{group==='all'&&<em>{groupItems.length}</em>}</button>
        <button className={'pc '+(who==='me'?'on':'')} onClick={()=>{setWho('me');setLead('');resetFilters();}}>我传的 <em>{groupItems.filter(i=>i.uploadedBy===user.id).length}</em></button>
        {group==='all'?<span className="wh">选一个组，就能按小组长、组员看</span>:<><span className="wsep"/>{leads.map(l=><span className={'team '+(lead===l.id?'open':'')} key={l.id}><button className={'pc lead '+(lead===l.id?'half':'')} onClick={()=>{setLead(lead===l.id?'':l.id);setWho('all');resetFilters();}}>{l.name}小组 <em>{people.filter(p=>p.id===l.id||p.teamLeadId===l.id).reduce((n,p)=>n+p.count,0)}</em> <i className="car">›</i></button>{lead===l.id&&<span className="mem">{[l,...members.filter(p=>p.id!==l.id)].map(p=><button key={p.id} className={'pc '+(who===p.id?'on':'')} onClick={()=>{setWho(p.id);resetFilters();}}><span className="av">{p.name.slice(-1)}</span>{p.name}{p.id===l.id&&<small>组长</small>} <em>{p.count}</em></button>)}</span>}</span>)}</>}
      </div>
      <div className="who intro-faces" role="group" aria-label="谁出镜"><span className="wl">谁出镜</span>
        <button className={'pc '+(currentFace==='all'?'on':'')} aria-pressed={currentFace==='all'} onClick={()=>filterFace('all')}>全部 <em>{scope.length}</em></button>
        <button className={'pc '+(currentFace==='general'?'on':'')} aria-pressed={currentFace==='general'} onClick={()=>filterFace('general')}>通用 <em>{generalCount}</em></button>
        {faces.size>0&&<span className="wsep"/>}
        {faceOptions.map(talent=><button key={talent.id} className={'pc '+(currentFace===talent.id?'on':'')} aria-pressed={currentFace===talent.id} onClick={()=>filterFace(talent.id)}><IntroTalentAvatar name={talent.name} url={talent.avatarUrl}/>{talent.name} <em>{talent.count}</em></button>)}
      </div>
      <div className="libbar" role="group" aria-label="产品筛选"><button className={'chip '+(currentProduct===null?'on':'')} onClick={()=>setProduct(null)}>全部 <em>{faceScope.length}</em></button>{filters.map(p=><button className={'chip '+(currentProduct===p?'on':'')} key={p} onClick={()=>setProduct(p)}>{p||'不限产品'} <em>{productCounts.get(p)}</em></button>)}<span className="sp"/><div className="sortseg"><button className={sort==='new'?'on':''} onClick={()=>setSort('new')}>新传的</button><button className={sort==='uses'?'on':''} onClick={()=>setSort('uses')}>用得多</button></div></div>
      {error&&<p role="alert">{error}</p>}
      <div className="lgrid">
        {own&&<button className="drop" onClick={()=>input.current?.click()}><b>＋</b>拖开头进来<small>或点这里选</small></button>}
        {uploads.map(u=><article className="op" key={u.id}><div className="th"><video src={u.url} muted preload="metadata"/><span className="uptxt">{u.error||'上传中'}</span><span className="up"><i style={{transform:'scaleX('+u.pct+')'}}/></span></div><b className="nm">{u.name}</b></article>)}
        {items.map(i=><article className="op" key={i.id}>
          <div className="th">
            <button className="intro-open-preview" aria-label={'看 '+i.name} onClick={()=>{stopActiveIntroThumb?.();setViewerId(i.id);}}><IntroThumb intro={i} hover={!viewer}/><span className="len">{introDuration(i.durationMs)}</span></button>
            <button className={'intro-face-badge '+(i.kind==='talent'?'dedicated':'')} aria-haspopup="dialog" aria-expanded={talentMenu?.intro.id===i.id&&talentMenu.anchor.classList.contains('intro-face-badge')} onClick={e=>void openTalentMenu(i,e.currentTarget)}>
              {i.kind==='talent'?<><IntroTalentAvatar name={i.talentName||''} url={i.talentAvatarUrl}/><b>{i.talentName}</b>{i.talentGuessed&&<i className="intro-face-guess" aria-label="文件名认出的达人"/>}</>:'通用'}
            </button>
            <button className="del" aria-label={'删掉 '+i.name} onClick={()=>void remove(i)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg></button>
          </div>
          <b className="nm">{i.name}</b>
          <div className="ln"><span className="product-menu"><button className={'ptag '+(i.legacyProduct?'legacy':!i.product?'gen':'')} title={i.legacyProduct?i.product:undefined} aria-expanded={menu===i.id} onClick={()=>setMenu(menu===i.id?'':i.id)}>{i.productGuessed&&i.product&&!i.legacyProduct&&<i className="guess"/>}<IntroProductLabel intro={i}/></button>{menu===i.id&&<div className="menu">{products.map(p=><button key={p} onClick={()=>{setMenu('');void run(()=>introWrite(i.id,{product:p},'PATCH'));}}>{p||'不限产品'}</button>)}</div>}</span><span className="n">用了 <b>{i.totalUses}</b> 次</span></div>
          <div className="ln"><span className="av">{i.uploadedName.slice(-1)}</span>{i.uploadedName}<span className="n">{new Date(i.createdAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'})}</span></div>
        </article>)}
      </div>
      <div className={'trash '+(trash?'open':'')}><button onClick={()=>setTrash(!trash)}>› 最近删的 · 7 天内能恢复（{deleted.length}）</button>{trash&&deleted.map(i=><div className="trow" key={i.id}>{i.coverUrl&&<img src={i.coverUrl} alt=""/>}<b className="nm">{i.name}</b><small>{i.deletedName} {new Date(i.deletedAt!).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'})} 删的 · 还剩 {Math.max(0,Math.ceil((i.deletedAt!+7*86400000-Date.now())/86400000))} 天</small><button className="bs" onClick={()=>void run(()=>introWrite(i.id+'/restore'))}>恢复</button></div>)}</div>
    </main><input hidden multiple ref={input} type="file" accept="video/*,.mkv,.mov" aria-label="上传开头" onChange={e=>{if(e.target.files)void accept([...e.target.files]);e.target.value='';}}/>
    {drag&&<div className="dropmask"><div>松手就传到{user.groupName}</div></div>}
    {toast&&<div className="intro-toast" role="status">{toast.text}{toast.undoId&&<button onClick={()=>{void run(()=>introWrite(toast.undoId+'/restore'));setToast(null);}}>撤销</button>}</div>}
    {viewer&&<div className="intro-mask" onClick={()=>setViewerId(null)}><div className="intro-viewer" role="dialog" aria-label={viewer.name} onClick={e=>e.stopPropagation()}>
      <div className="vv"><IntroPreviewVideo src={viewer.url||undefined} controls autoPlay loop playsInline/><button className="x" aria-label="关闭" onClick={()=>setViewerId(null)}>×</button></div>
      <div className="vi"><h4>{viewer.name}</h4><div className="kv"><span className={'ptag '+(viewer.legacyProduct?'legacy':!viewer.product?'gen':'')} title={viewer.legacyProduct?viewer.product:undefined}><IntroProductLabel intro={viewer}/></span><span>{Math.round(viewer.durationMs/1000)} 秒</span></div>
        <div className="kv">谁出镜：<button className="intro-viewer-face" aria-haspopup="dialog" aria-expanded={talentMenu?.intro.id===viewer.id} onClick={e=>void openTalentMenu(viewer,e.currentTarget)}>{viewer.kind==='talent'?<><IntroTalentAvatar name={viewer.talentName||''} url={viewer.talentAvatarUrl}/>{viewer.talentName}专属</>:'通用'} <span aria-hidden="true">▾</span></button></div>
        <div className="bigk"><div><b>{viewer.totalUses}</b><small>一共用了</small></div><div><b>{viewer.todayUses}</b><small>今天用了</small></div></div><p>{viewer.uploadedName} · {new Date(viewer.createdAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})} 传的</p><button className="bs" onClick={()=>void remove(viewer)}>删掉</button>
      </div></div></div>}
    {talentMenu&&<IntroTalentMenu key={talentMenu.intro.id} target={talentMenu} talents={talents||[]} theme={theme} onPick={updateTalent} onClose={()=>setTalentMenu(null)}/>}
  </div>;
}
