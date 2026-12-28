import {CompanyCopyLibrary} from '../library/CompanyCopyLibrary';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {api,copyText} from '../../utils/api';
import {Avatar} from '../../components/Avatar';
import {TopNav} from '../../components/TopNav';
import {memberNav,type MemberRoute} from '../../utils/navigation';
import {goPage} from '../../hooks/video-read';
import type {CurrentUser} from '../../../shared/schema';
import {shareLinks,type ExtractJob} from '../../../shared/extract';
import {COPY_LIBRARY_FREQUENT_USES,type CopyCard,type CopyDetail,type CopyLibraryView,type CopyPage,type CopyRewrite,type CopySort,type CopyTalent,type CopyTier} from '../../../shared/workspace/copy-library';
import '../../styles/clone/copy-library.css';

const num=(n:number)=>n.toLocaleString('en-US');
const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
const day=(at:number)=>date.format(new Date(at)).replace('/','-');
function lines(text:string){return text.split(/\n+/u).filter(l=>l.trim()).flatMap(l=>l.match(/.{1,36}(?:[，。！？；、]|$)|.{1,36}/gu)||[l]);}
/** The model is non-streaming. Only received text is revealed, one paragraph at a time. */
function WrittenLines({text,onDone}:{text:string;onDone?:()=>void}){
  const [visible,setVisible]=useState(0),finished=useRef(onDone);finished.current=onDone;
  const paragraphs=lines(text),count=paragraphs.length;
  useEffect(()=>{setVisible(0);if(!text)return;let n=0;const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    if(reduced){setVisible(count);finished.current?.();return;}
    const timer=setInterval(()=>{setVisible(++n);if(n>=count){clearInterval(timer);finished.current?.();}},110);return()=>clearInterval(timer);
  },[text,count]);
  return <>{paragraphs.slice(0,visible).map((p,i)=><p key={i}>{p}{visible<count&&i===visible-1&&<i className="caret"/>}</p>)}</>;
}
function TalentAvatar({talent,size=24}:{talent:CopyTalent;size?:number}){return <Avatar user={talent} size={size} imageUrl={talent.avatarUrl} avatarCropped={talent.avatarCropped}/>;}
export function CopyLibraryPage({user,theme,navigate,digitalEnabled=false}:{user:CurrentUser;theme:string;navigate?:(route:MemberRoute)=>void;digitalEnabled?:boolean}){
  const companyHeader=useCompanyHeader();
  // Page CSS is shared globally. Avoid body:has() rechecking every DOM update
  // on unrelated long lists, while applying the same body style before paint.
  useLayoutEffect(()=>{document.body.classList.add('copy-library-open');return()=>document.body.classList.remove('copy-library-open');},[]);
  const [data,setData]=useState<CopyLibraryView>(),[talent,setTalent]=useState(''),[category,setCategory]=useState<string|null>(null),[sort,setSort]=useState<CopySort>('talents');
  const [revision,refresh]=useState(0),[pin,setPin]=useState(''),[flash,setFlash]=useState(''),[loading,setLoading]=useState(false),[error,setError]=useState(''),[toast,setToast]=useState('');
  const [expanded,setExpanded]=useState(new Set<string>()),[details,setDetails]=useState<Record<string,CopyDetail>>({}),[drawer,setDrawer]=useState<CopyCard>();
  const [drafts,setDrafts]=useState<CopyRewrite>(),[draft,setDraft]=useState(0),[writing,setWriting]=useState(false),[step,setStep]=useState(''),[written,setWritten]=useState(false),[rewriteError,setRewriteError]=useState('');
  const [adder,setAdder]=useState(false),[link,setLink]=useState(''),[job,setJob]=useState<ExtractJob>(),[extractBusy,setExtractBusy]=useState(false),[extractError,setExtractError]=useState(''),[recognized,setRecognized]=useState(false),[saving,setSaving]=useState(false);
  const mounted=useRef(true),request=useRef(0),rewriteRun=useRef(0),extractRun=useRef(0),detailPending=useRef(new Map<string,Promise<CopyDetail>>()),timer=useRef<ReturnType<typeof setTimeout>>(),paging=useRef(new Set<string>());
  const host=window.haomaiBridge,canRewrite=!!host?.ai?.complete,canExtract=user.role==='member'&&!!host?.extract&&!!host?.ai?.complete;
  const goto=navigate||((r:MemberRoute)=>goPage(r==='manage'?'/manage':'/workspace'+(r==='workbench'?'':'/'+r)));
  const say=(text:string)=>{setToast(text);clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(''),2400);};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;request.current++;rewriteRun.current++;extractRun.current++;clearTimeout(timer.current);};},[]);
  useEffect(()=>{
    let live=true;void api<{talentId:string|null}>('/library/recent-talent').then(r=>{if(live)setTalent(r.talentId||'');}).catch(()=>{});return()=>{live=false;};
  },[user.id]);
  useEffect(()=>{
    const run=++request.current;setLoading(true);setError('');setExpanded(new Set());setDetails({});
    const q=new URLSearchParams({talentId:talent,category:category||'',sort,pin});
    void api<CopyLibraryView>('/workspace/copy-library?'+q).then(d=>{
      if(!mounted.current||run!==request.current)return;
      if(category===null){setCategory(d.categories[0]?.name||'');return;}
      setData(d);
    }).catch(e=>{if(mounted.current&&run===request.current)setError(e.message);}).finally(()=>{if(mounted.current&&run===request.current)setLoading(false);});
  },[talent,category,sort,revision,pin]);
  const selected=data?.talents.find(t=>t.id===data.talentId),talentName=selected?.name||'',categoryName=category||'全部品类',product=data?.product||categoryName;
  const getDetail=(card:CopyCard)=>{
    const key=card.kind+':'+card.id;if(details[key])return Promise.resolve(details[key]);
    const pendingKey=key+':'+request.current;
    let pending=detailPending.current.get(pendingKey);if(!pending){pending=api<CopyDetail>('/workspace/copy-library/detail?'+new URLSearchParams({kind:card.kind,id:card.id,talentId:data?.talentId||talent,category:category||''}));detailPending.current.set(pendingKey,pending);}
    const run=request.current;
    return pending.then(d=>{if(mounted.current&&run===request.current)setDetails(old=>({...old,[key]:d}));return d;}).finally(()=>detailPending.current.delete(pendingKey));
  };
  const copy=async(card:CopyCard)=>{try{const d=await getDetail(card);await copyText(d.text);say('原文已复制，去交文案吧');}catch(e){say((e as Error).message);}};
  const toggle=async(card:CopyCard)=>{const key=card.kind+':'+card.id;if(expanded.has(key)){setExpanded(old=>{const s=new Set(old);s.delete(key);return s;});return;}
    try{await getDetail(card);if(mounted.current)setExpanded(old=>new Set(old).add(key));}catch(e){say((e as Error).message);}
  };
  const more=async(tier:CopyTier)=>{
    if(!data||loading||paging.current.has(tier))return;const cursor=data.tiers[tier].nextCursor;if(cursor===null)return;
    paging.current.add(tier);const run=request.current;
    try{const page=await api<CopyPage>('/workspace/copy-library/page?'+new URLSearchParams({talentId:data.talentId,category:category||'',sort,tier,cursor:String(cursor),pin}));
      if(mounted.current&&run===request.current)setData(old=>old?{...old,tiers:{...old.tiers,[tier]:{...page,items:[...old.tiers[tier].items,...page.items.filter(c=>!old.tiers[tier].items.some(o=>o.id===c.id))]}}}:old);
    }catch(e){say((e as Error).message);}finally{paging.current.delete(tier);}
  };
  const write=async(card:CopyCard)=>{
    const run=++rewriteRun.current;setDrawer(card);setDrafts(undefined);setDraft(0);setWritten(false);setWriting(true);setStep('');setRewriteError('');
    try{
      await getDetail(card);
      const d=await api<CopyRewrite>('/workspace/copy-library/rewrite',{method:'POST',body:{kind:card.kind,id:card.id,talentId:data?.talentId,category:category||''},onModelProgress:s=>{if(mounted.current&&run===rewriteRun.current)setStep(s);}});
      if(mounted.current&&run===rewriteRun.current){setDrafts(d);setStep('');}
    }catch(e){if(mounted.current&&run===rewriteRun.current)setRewriteError((e as Error).message);}
    finally{if(mounted.current&&run===rewriteRun.current)setWriting(false);}
  };
  const closeDrawer=()=>{rewriteRun.current++;setDrawer(undefined);};
  const again=()=>{if(!drawer||writing)return;if(drafts&&draft<drafts.cards.length-1){setWritten(false);setDraft(n=>n+1);}else void write(drawer);};
  useEffect(()=>{if(!drawer)return;const before=document.activeElement as HTMLElement|null,prior=document.body.style.overflow;document.body.style.overflow='hidden';
    const handle=(e:KeyboardEvent)=>{if(e.key==='Escape')closeDrawer();if(e.key==='Tab'){const controls=Array.from(document.querySelectorAll<HTMLElement>('.copy-library .drawer button:not(:disabled)'));if(!controls.length)return;const first=controls[0],last=controls[controls.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}};
    document.addEventListener('keydown',handle);document.querySelector<HTMLElement>('.copy-library .drawer .x')?.focus();return()=>{document.body.style.overflow=prior;document.removeEventListener('keydown',handle);before?.focus();};
  },[!!drawer]);
  const acceptJob=(next:ExtractJob)=>{setJob({...next});if(next.status==='failed'||next.status==='verify'||next.transcriptFailed)setExtractError(next.reason||'这条口播没识别出来，再试一次');};
  useEffect(()=>{
    if(!adder||!job||!['queued','downloading','transcribing'].includes(job.status)||!host?.extract)return;
    let live=true,busy=false;const load=async()=>{if(busy)return;busy=true;try{const jobs=await host.extract!.list();if(live){const next=jobs.find(j=>j.id===job.id);if(next)acceptJob(next);}}catch(e){if(live)setExtractError((e as Error).message);}finally{busy=false;}};
    const off=host.onEvent?.(e=>{if(e.type==='extract_updated')void load();}),interval=setInterval(()=>void load(),1800);
    void load();return()=>{live=false;clearInterval(interval);off?.();};
  },[adder,job?.id,job?.status]);
  const recognize=async()=>{
    if(extractBusy||!host?.extract)return;const valid=shareLinks(link).filter(l=>l.platform);if(valid.length!==1){setExtractError('贴一条视频号或抖音链接');return;}
    const run=++extractRun.current;setExtractBusy(true);setExtractError('');setRecognized(false);
    try{if(job&&['failed','verify'].includes(job.status)){await host.extract.retry({id:job.id});const jobs=await host.extract.list();if(mounted.current&&run===extractRun.current){const next=jobs.find(j=>j.id===job.id);if(next)acceptJob(next);}}
      else{const result=await host.extract.start({text:valid[0].url});if(mounted.current&&run===extractRun.current){if(result.accepted[0])acceptJob(result.accepted[0]);else setExtractError(result.ignored[0]?.reason||'这条链接没认出来，再试一次');}}
    }catch(e){if(mounted.current&&run===extractRun.current)setExtractError((e as Error).message);}finally{if(mounted.current&&run===extractRun.current)setExtractBusy(false);}
  };
  const save=async()=>{
    if(!job?.transcript?.text||saving||!category)return;setSaving(true);setFlash('');
    try{const stats=job.statistics||{};
      const result=await api<{item:{id:string;category:string};duplicate:boolean}>('/benchmarks',{method:'POST',body:{platform:job.platform,shareUrl:job.url,dedupKey:job.dedupKey,title:job.title,author:job.author,duration:job.duration,text:job.transcript.text,category,categorySource:'person',stats}});
      if(!mounted.current)return;
      // 11-17 review: an existing entry in another category is shown where it already lives; its category is not changed.
      const elsewhere=result.duplicate&&!!result.item.category&&result.item.category!==category;
      if(elsewhere)setCategory(result.item.category);
      setPin(result.item.id);setFlash(result.item.id);refresh(n=>n+1);setAdder(false);setJob(undefined);setLink('');say(elsewhere?'对标库里已经有了，在「'+result.item.category+'」':result.duplicate?'对标库里已经有了':'存进库了');
    }catch(e){setExtractError((e as Error).message);}finally{if(mounted.current)setSaving(false);}
  };
  const renderCard=(card:CopyCard)=>{
    const key=card.kind+':'+card.id,open=expanded.has(key),detail=details[key];
    return <article key={key} className={'cc'+(flash===card.id?' flash':'')} data-copy-id={card.id}>
      <div className="hd">{card.kind==='ours'?<><span className="pill">{card.product}</span>{card.uses>=COPY_LIBRARY_FREQUENT_USES&&<span className="pill hot">常用</span>}<span>最近 {day(card.recent)}</span></>:<><span className={'src '+(card.platform==='wechat'?'wx':'dy')}><i>{card.platform==='wechat'?'视':'抖'}</i>{card.author}</span>{card.likes!==null&&card.likes!==undefined&&<span>{num(card.likes)} 赞</span>}{card.shares!==null&&card.shares!==undefined&&<span>{num(card.shares)} 转发</span>}</>}</div>
      <p className={'tx'+(open?'':' clamp')}>{open&&detail?detail.text:card.preview}</p><button className="more" disabled={loading} onClick={()=>void toggle(card)}>{open?'收起':'看全文'}</button>
      {open&&!!detail?.accounts.length&&<div className="accts">{detail.accounts.map(a=><div className="ar1" key={a.talent}>{[a.talent,...a.names].filter(Boolean).join(' · ')}</div>)}</div>}
      <div className="ft">{card.kind==='ours'&&<><span className="faces">{card.talentIds.slice(0,5).map(id=>{const t=data?.talents.find(t=>t.id===id);return t?<TalentAvatar key={id} talent={t}/>:null;})}</span><span className="use"><b>{num(card.uses)}</b> 次{card.talentIds.length>0&&<> · <b>{card.talentIds.length}</b> 个达人</>}</span>{card.plays!==null&&<span className="pl">最高 <b>{num(card.plays)}</b> 播放</span>}</>}<span className="sp"/><button className="bs sm" disabled={loading} onClick={()=>void copy(card)}>用原文</button>{canRewrite&&<button className="bp sm" disabled={loading} onClick={()=>void write(card)}>仿写一版</button>}</div>
    </article>;
  };
  const rewriteDrawer=drawer&&<><div className="scrim" onClick={closeDrawer}/><aside className="drawer" role="dialog" aria-modal="true" aria-label="仿写一版"><div className="wr"><div className="wr-h"><b>仿写一版</b><span className="wr-to">换成 {selected&&<TalentAvatar talent={selected} size={22}/>}<strong>{talentName} · {drafts?.product||details[drawer.kind+':'+drawer.id]?.rewriteProduct||product}</strong></span><button className="x" aria-label="关闭仿写" onClick={closeDrawer}>×</button></div><div className="wr-src"><span>照着：{details[drawer.kind+':'+drawer.id]?.text||drawer.preview}</span></div><div className="wr-out">{drafts?<WrittenLines key={drafts.cards[draft].text+draft} text={drafts.cards[draft].text} onDone={()=>setWritten(true)}/>:<>{step||rewriteError}{writing&&<i className="caret"/>}</>}</div><div className="wr-ft"><span className={'st'+(written?' ok':'')} role="status">{written?'✓ 写好了':rewriteError||step||'…'}</span><span className="sp"/>{written&&<><button className="bs sm" onClick={again}>再写一版</button><button className="bp sm" onClick={()=>void copyText(drafts!.cards[draft].text).then(()=>say('已复制')).catch(e=>say(e.message))}>复制</button></>}</div></div></aside></>;
  if(companyHeader)return <div className={'hb copy-library g3-copy-surface'+(theme==='dark'?' theme-dark':'')}>
    <CompanyCopyLibrary data={data} category={category} sort={sort} loading={loading} error={error} canRewrite={canRewrite}
      onTalent={id=>{setTalent(id);setPin('');}} onCategory={name=>{setCategory(name);setPin('');}} onSort={setSort}
      onMore={tier=>void more(tier)} onCopy={card=>void copy(card)} onRewrite={card=>void write(card)} getDetail={getDetail}>
      {rewriteDrawer}{toast&&<div key={toast} className="toast" role="status">{toast}</div>}
    </CompanyCopyLibrary>
  </div>;
  return <div className={'hb copy-library dA'+(theme==='dark'?' theme-dark':'')} aria-busy={loading}>
    <div className="gridbg" aria-hidden="true"/>
    {!companyHeader&&<header className="top"><div className="logo"><svg width="22" height="26" viewBox="0 0 22 26" aria-hidden="true"><rect x="1" y="10" width="4" height="8" rx="2" fill="currentColor"/><rect x="9" y="4" width="4" height="18" rx="2" fill="currentColor"/><rect x="17" y="9" width="4" height="12" rx="2" fill="#f5a623"/></svg><div><b>好麦</b><small>{user.groupName} · {user.name}</small></div></div><TopNav label="组员导航" items={memberNav('copy',goto,digitalEnabled,!!user.teamLead)}/></header>}
    <main className="wrap">{companyHeader?
      <CompanyPageHead title="文案库" section="爆款复刻" description={selected&&<span className="who">写 <span>{talentName}</span> 的 <span>{category?product:'品类'}</span>，按组长的顺序摆：自己的 → 公司的 → 别人的</span>}
        metric={<><b>{data?num(data.totalOurs):'…'}</b> 条文案</>}>
        {canExtract&&<button className="addbtn" onClick={()=>setAdder(v=>!v)}>＋ 加一条别人的爆款</button>}
      </CompanyPageHead>:<div className="ph"><h1>文案库</h1>{selected&&<span className="who">写 <span>{talentName}</span> 的 <span>{category?product:'品类'}</span>，按组长的顺序摆：自己的 → 公司的 → 别人的</span>}</div>}
      <div className="pick"><span className="lab">写谁</span><div className="tals">{data?.talents.map(t=><button key={t.id} aria-label={t.name} className={'tl'+(data.talentId===t.id?' on':'')} aria-pressed={data.talentId===t.id} onClick={()=>{setTalent(t.id);setPin('');}}><TalentAvatar talent={t} size={32}/>{t.name}</button>)}</div>
        <span className="lab">什么产品</span><div className="fams">{data?.categories.map(c=><button key={c.name} className={'fm'+(category===c.name?' on':'')} title={c.products.join(' / ')} aria-pressed={category===c.name} onClick={()=>{setCategory(c.name);setPin('');}}>{c.name}<small>{num(c.count)}</small></button>)}<button className={'fm'+(category===''?' on':'')} aria-pressed={category===''} onClick={()=>{setCategory('');setPin('');}}>全部</button></div></div>
      <div className="tools"><div className="mini" aria-label="排序">{([['talents','用的达人最多'],['plays','播放最高'],['recent','最新']] as const).map(([id,label])=><button key={id} className={sort===id?'on':''} aria-pressed={sort===id} onClick={()=>setSort(id)}>{label}</button>)}</div>{companyHeader?<span className="note">好麦自己收的，不用交</span>:<span className="note">{data?num(data.totalOurs):'…'} 条文案 · 好麦自己收的，不用交</span>}<span className="sp"/>{!companyHeader&&canExtract&&<button className="addbtn" onClick={()=>setAdder(v=>!v)}>＋ 加一条别人的爆款</button>}</div>
      {adder&&<section className="adder"><input aria-label="爆款链接" placeholder="贴一条视频号或抖音链接" value={link} disabled={!!job&&['queued','downloading','transcribing'].includes(job.status)} onChange={e=>{setLink(e.target.value);setJob(undefined);setExtractError('');setRecognized(false);}}/>{job?.status==='done'&&!job.transcriptFailed&&recognized?<button className="bp" disabled={saving||!category} onClick={()=>void save()}>{category?'存进库':'先选产品再存'}</button>:<button className="bp" disabled={extractBusy||!!job&&['queued','downloading','transcribing'].includes(job.status)||job?.status==='done'&&!extractError} onClick={()=>void recognize()}>{extractError?'再试一次':'识别'}</button>}<button className="bs" onClick={()=>{extractRun.current++;setAdder(false);setExtractBusy(false);}}>取消</button>
        {job&&<div className="steps">{['打开链接','听写口播','加标点'].map((label,i)=>{const phase=job.status==='transcribing'?1:job.status==='done'?3:0;return <span key={label} className={phase>i?'ok':phase===i?'on':''}><i/>{label}</span>;})}</div>}
        {job?.status==='done'&&job.transcript?.text&&!job.transcriptFailed&&<div className="rec"><WrittenLines key={job.id+job.transcript.text} text={job.transcript.text} onDone={()=>setRecognized(true)}/></div>}{extractError&&<div className="rec" role="alert">{extractError}</div>}
      </section>}
      {error&&<div className="empty" role="alert">{error}</div>}{!data&&!error&&<div className="empty" role="status">正在读文案…</div>}
      {data&&<div className="path">{(['own','company','benchmark'] as const).map((tier,i)=>{const page=data.tiers[tier];return <section key={tier} className={'tier t'+(i+1)} aria-label={['自己的文案','公司文案','别人的爆款'][i]}><div className="th"><span className="n">{i+1}</span><h2>{i===0?talentName+'自己的':i===1?'公司别的达人的':'别人的爆款'}</h2><small>{num(page.total)} 条{i===0?' · '+categoryName:i===1?' · 换成'+talentName+'能直接用':''}</small></div>{page.items.length?<div className="grid">{page.items.map(renderCard)}</div>:<div className="empty">{i===0?<><b>{talentName}</b>还没写过{categoryName}，先看公司别的达人写的 ↓</>:i===1?'公司里还没人写过':canExtract?'还没收别人的，点上面“＋ 加一条别人的爆款”':'还没收别人的'}</div>}{page.nextCursor!==null&&<button className="moreall" disabled={loading} onClick={()=>void more(tier)}>再看 12 条<small>· 还有 {num(page.total-page.items.length)}</small></button>}</section>;})}</div>}
    </main>
    {rewriteDrawer}
    {toast&&<div key={toast} className="toast" role="status">{toast}</div>}
  </div>;
}
