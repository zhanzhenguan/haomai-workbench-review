import {useEffect,useRef,useState} from 'react';
import {api} from '../../utils/api';
import {LibraryImage} from '../library/CompanyLibrary';
import {PrototypeModal} from '../../components/LibraryModal';
import {stylesRead,styleWrite,uploadStyleIntro,type StyleOverview,type TalentStyle,type StyleSample} from '../../utils/talent-style-api';
import {withWebUpload} from '../../utils/build-refresh';
import {styleRows,styleValue,styleLabel,styleTag,styleSteps,ownCover,coverForChoice,sameStyle,type StyleRowKey} from '../../../shared/workspace/talent-style';
import '../../styles/talent/talent-style.css';
import '../../styles/company/company-gemini-4.css';

const date=(value:string)=>new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'}).format(new Date(value)).replace('/','.');
const versionClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const versionTime=(value:string)=>versionClock.format(new Date(value)).slice(5);
function Face({t}:{t:TalentStyle}){return t.avatarUrl?<LibraryImage src={t.avatarUrl} alt=""/>:<span className="ini">{t.name[0]}</span>;}
export function TalentStylePage({theme,company=false}:{theme:string;company?:boolean}){
 const [data,setData]=useState<StyleOverview>(),[selected,setSelected]=useState(()=>new URLSearchParams(location.search).get('styleTalent')??''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[flash,setFlash]=useState<StyleRowKey>(),[published,setPublished]=useState<{id:string;message:string;showSample?:boolean}>(),[zoom,setZoom]=useState<{url:string;name:string}>(),[side,setSide]=useState('new');
 const fileInput=useRef<HTMLInputElement>(null),request=useRef(0),locked=useRef(false),mounted=useRef(true),flashTimer=useRef<ReturnType<typeof setTimeout>>();
 const current=data?.talents.find(t=>t.id===selected),groupId=data?.group.id;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;request.current++;clearTimeout(flashTimer.current);};},[]);
 const load=async(group='')=>{const serial=++request.current;try{const next=await stylesRead(group);if(!mounted.current||serial!==request.current)return;setData(next);setSelected(id=>id==='grp'||next.talents.some(t=>t.id===id)?id:(next.talents.find(t=>t.sample&&['queued','running'].includes(t.sample.status))?.id??next.talents.find(t=>t.overrides.length||t.draft)?.id??next.talents[0]?.id??'grp'));setError('');}catch(e){if(mounted.current&&serial===request.current)setError((e as Error).message);}};
 useEffect(()=>{void load();},[]);
 const update=(t:TalentStyle)=>setData(d=>d&&({...d,talents:d.talents.map(old=>old.id===t.id?t:old)}));
 const run=async(work:()=>Promise<void>)=>{if(locked.current)return;locked.current=true;setBusy(true);setError('');try{await work();}catch(e){if(mounted.current)setError((e as Error).message);}finally{locked.current=false;if(mounted.current)setBusy(false);}};
 useEffect(()=>{
  const sample=current?.sample;if(!sample||sample.status==='cancelled')return;let active=true,timer:ReturnType<typeof setTimeout>|undefined,fetching=false,frames=sample.frames??[];let status:StyleSample['status']=sample.status;
  const poll=async()=>{if(!active||document.hidden||fetching)return;fetching=true;try{
   let offset=frames.length,next=await api<StyleSample>('/library/styles/samples/'+sample.id+'?framesFrom='+offset);
   // An expired lease can reset the same job. Start its new frame sequence from zero.
   if(next.frameCount<offset){offset=0;next=await api<StyleSample>('/library/styles/samples/'+sample.id+'?framesFrom=0');}
   if(!active)return;frames=frames.slice(0,offset).concat(next.frames??[]);status=next.status;const accumulated={...next,frames};
   setData(d=>d&&({...d,talents:d.talents.map(t=>t.id===sample.talentId&&t.sample?.id===next.id?{...t,sample:accumulated}:t)}));
  }catch(e){if(active)setError((e as Error).message);}finally{fetching=false;if(active&&!document.hidden&&['queued','running'].includes(status))timer=setTimeout(()=>void poll(),3000);}};
  const visibility=()=>{clearTimeout(timer);if(!document.hidden)void poll();};document.addEventListener('visibilitychange',visibility);if(!document.hidden)void poll();
  return()=>{active=false;clearTimeout(timer);document.removeEventListener('visibilitychange',visibility);};
 },[current?.id,current?.sample?.id,groupId]);
 const change=(key:StyleRowKey,value:string,introUploadId?:string)=>{
  if(!current||!groupId)return;const t=current;
  if(key==='cover'){
   const card=t.draft??t.active??{};
   if(sameStyle(card.cover,coverForChoice(card,t.lower,value,t.names)))return;
  }else if(styleValue(t.shown,key,t.names)===value)return;
  if(key==='intro'&&value==='clip'&&!t.intro&&!introUploadId){fileInput.current?.click();return;}
  void run(async()=>{const next=await styleWrite(t.id,'',{groupId,key,value,draftVersion:t.draftVersion,...(introUploadId?{introUploadId}:{})},'PATCH');if(!mounted.current)return;update(next);setPublished(undefined);setFlash(key);clearTimeout(flashTimer.current);flashTimer.current=setTimeout(()=>setFlash(undefined),650);});
 };
 const activate=(t:TalentStyle)=>{
  if(!groupId||locked.current||!window.confirm('生效后剪辑几分钟内按新样子出片，设错了可以一键退回。'))return;
  const sampleId=t.sample?.status==='ready'&&t.sample.draftVersion===t.draftVersion?t.sample.id:undefined;
  void run(async()=>{const next=await styleWrite(t.id,'activate',{groupId,draftVersion:t.draftVersion,sampleId});if(mounted.current){update(next);setPublished({id:next.id,message:'✓ 下一条成片起用新样子',showSample:!!sampleId});}});
 };
 const rollback=(t:TalentStyle,version:TalentStyle['history'][number])=>{
  void run(async()=>{const next=await styleWrite(t.id,'rollback',{groupId,activationId:version.id});if(mounted.current){update(next);setPublished({id:next.id,message:`已退回到 ${versionTime(version.at)} 那版`});}});
 };
 const select=(id:string)=>{setSelected(id);setSide('new');setError('');const url=new URL(location.href);url.searchParams.set('styleTalent',id);history.replaceState({},'',url);};
 const special=data?.talents.filter(t=>t.overrides.length||t.draft)??[],followers=data?.talents.filter(t=>!t.overrides.length&&!t.draft)??[];
 return <section className={'talent-style'+(company?' g4':'')} data-theme={theme} aria-label="成片风格">
  {data&&<>
   {data.groups.length>1&&<div className="mini hot-group-switch" role="group" aria-label="切组">{data.groups.map(g=><button type="button" disabled={busy} aria-pressed={groupId===g.id} className={groupId===g.id?'on':''} key={g.id} onClick={()=>{setSelected('');setPublished(undefined);void load(g.id);}}>{g.name}</button>)}</div>}
   <div className="trow">
    <button type="button" className={'tc grp'+(selected==='grp'?' on':'')} onClick={()=>select('grp')}><b>{data.group.name}默认</b><small>跟全公司 · 八样都是标准做法</small></button>
    {special.map(t=><button type="button" className={'tc'+(selected===t.id?' on':'')} key={t.id} aria-label={t.name+'成片风格'} onClick={()=>select(t.id)}><span className="th1"><Face t={t}/><b>{t.name}</b></span><span className="df">{t.draft&&<span className="draft">改了没生效</span>}{t.overrides.map(key=><span key={key}>{styleTag(t.shown,key,t.names)}</span>)}{!t.overrides.length&&<span className="n">跟默认</span>}</span></button>)}
    {followers.length>0&&<div className="tc def"><span className="avs">{followers.map(t=><button type="button" key={t.id} aria-label={t.name+'成片风格'} title={t.name} onClick={()=>select(t.id)}><Face t={t}/></button>)}</span><small>{followers.length} 个达人跟默认</small></div>}
   </div>
   {selected==='grp'?<div className="det group-default"><div className={company?'panel':undefined}><div className="dh"><div><h3>{data.group.name}默认</h3><small>组默认这一版只能看</small></div></div><StyleRows card={data.defaults} names={[]} defaults={true} company={company}/></div></div>:current&&<div className={'det'+(company?' grid-2':'')}>
    <div className={company?'panel':undefined}><div className="dh"><Face t={current}/><div><h3>{current.name}</h3><small>其余跟{data.group.name}默认</small></div></div>
     {current.draft?<div className="live draft"><span className="dot"/>改了 {current.changed.length} 样，还没生效 · 成片照旧</div>:current.since?<div className="live"><span className="dot"/>{date(current.since)} 起用这套{current.recent.some(v=>v.url)&&<> · 最近成片<span className="films">{current.recent.filter(v=>v.url).map(v=><button type="button" key={v.id} aria-label="看成片封面大图" onClick={()=>setZoom({url:v.url!,name:current.name})}><LibraryImage src={v.url} alt="最近成片封面"/></button>)}</span></>}</div>:<div className="live"><span className="dot"/>跟默认走</div>}
     <StyleRows card={current.shown} names={current.names} overrides={current.overrides} busy={busy} flash={flash} change={change} intro={current.intro} company={company}/>
     {company&&<button type="button" className="g4-button" disabled={busy} onClick={()=>fileInput.current?.click()}>{current.intro?'更换开头片':'上传开头片'}</button>}
     <input type="file" hidden ref={fileInput} accept="video/mp4,.mp4" aria-label="开头片文件" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(!file||!groupId)return;const t=current;void run(()=>withWebUpload(async()=>{const uploadId=await uploadStyleIntro(t.id,file);const next=await styleWrite(t.id,'',{groupId,key:'intro',value:'clip',draftVersion:t.draftVersion,introUploadId:uploadId},'PATCH');if(mounted.current){update(next);setPublished(undefined);setFlash('intro');flashTimer.current=setTimeout(()=>setFlash(undefined),650);}}));}}/>
    </div>
    <SampleBench key={current.id} t={current} busy={busy} published={published?.id===current.id?published:undefined} side={side} setSide={setSide} start={()=>void run(async()=>{const sample=await styleWrite<StyleSample>(current.id,'sample',{groupId,draftVersion:current.draftVersion});if(mounted.current)update({...current,sample});})}
     activate={()=>activate(current)} rollback={version=>rollback(current,version)}
     edit={()=>void run(async()=>{const next=await styleWrite(current.id,'edit',{groupId,draftVersion:current.draftVersion});if(mounted.current)update(next);})}
     discard={()=>void run(async()=>{const next=await styleWrite(current.id,'discard',{groupId,draftVersion:current.draftVersion});if(mounted.current){update(next);setPublished(undefined);}})}/>
   </div>}
  </>}
  {error&&<p className="style-error" role="alert">{error}</p>}
  {zoom&&<PrototypeModal title="成片封面" onClose={()=>setZoom(undefined)} overlayClass="company-drawer-mask"><div className="style-zoom"><button aria-label="关闭大图" onClick={()=>setZoom(undefined)}><LibraryImage src={zoom.url} alt={zoom.name+'成片封面'}/></button></div></PrototypeModal>}
 </section>;
}
function StyleRows({card,names,defaults=false,overrides=[],busy=false,flash,change,intro,company=false}:{card:Record<string,any>;names:string[];defaults?:boolean;overrides?:StyleRowKey[];busy?:boolean;flash?:StyleRowKey;change?:(key:StyleRowKey,value:string)=>void;intro?:TalentStyle['intro'];company?:boolean}){
 return <div className="rows">{styleRows.map(row=>{const value=styleValue(card,row.key,names),diff=!defaults&&overrides.includes(row.key);return <div className={'row'+(company?' setting-row':'')+(diff?' diff':'')+(flash===row.key?' flash':'')} data-row={row.key} key={row.key}>
  <span className="k">{row.name}</span><span className="v">{defaults&&row.key==='cover'?'各用各的 · 没有的用安然格式':row.key==='intro'&&value==='clip'?<>{intro?.url&&<video className="mini" src={intro.url} muted preload="metadata"/>}开头片{intro?.seconds!=null?' '+Number(intro.seconds.toFixed(1))+' 秒':''}＋推近</>:styleLabel(card,row.key,names)}{!diff&&!defaults&&<small>· 默认</small>}</span>
  {!(defaults&&row.key==='cover')&&<span className={'opts'+(company?' seg':'')} role="group" aria-label={row.name}>{row.options.filter(o=>defaults||row.key!=='cover'||o[0]!=='own'||!!ownCover(names)).map(([option,label])=><button type="button" key={option} className={value===option?'on':''} aria-pressed={value===option} disabled={defaults||busy} onClick={()=>change?.(row.key,option)}>{label}</button>)}</span>}
 </div>;})}</div>;
}
function SampleBench({t,busy,published,side,setSide,start,activate,rollback,edit,discard}:{t:TalentStyle;busy:boolean;published?:{message:string;showSample?:boolean};side:string;setSide:(v:string)=>void;start:()=>void;activate:()=>void;rollback:(version:TalentStyle['history'][number])=>void;edit:()=>void;discard:()=>void}){
 const sample=t.sample,workerAvailable=sample?.workerAvailable??t.sampleWorkerAvailable;
 const rendering=sample?.status==='running'&&workerAvailable,queued=sample?.status==='queued'&&workerAvailable;
 const ready=sample?.status==='ready'&&sample.draftVersion===t.draftVersion,failed=sample?.status==='failed',before=useRef<HTMLVideoElement>(null),after=useRef<HTMLVideoElement>(null);
 const [applied,setApplied]=useState<{sample:StyleSample;diffs:string[]}>();
 const changedTags=t.changed.map(key=>styleTag(t.shown,key,t.names)),readyDiffs=changedTags.map(tag=>sample?.diffs.find(s=>s.startsWith(tag))??tag);
 useEffect(()=>{if(ready)setApplied({sample:sample!,diffs:readyDiffs});},[ready,sample?.id]);
 const displayed=ready?sample:published?.showSample?applied?.sample:undefined,displayedDiffs=ready?readyDiffs:published?.showSample?applied?.diffs??[]:[];
 useEffect(()=>{if(!displayed)return;const a=before.current,b=after.current;if(!a||!b)return;let stopped=false,started=false;
  const play=()=>{if(stopped||started||a.readyState<2||b.readyState<2)return;started=true;a.currentTime=0;b.currentTime=0;void Promise.all([a.play().catch(()=>{}),b.play().catch(()=>{})]);};
  const ended=()=>{started=false;play();};a.addEventListener('canplay',play);b.addEventListener('canplay',play);a.addEventListener('ended',ended);b.addEventListener('ended',ended);play();
  return()=>{stopped=true;a.removeEventListener('canplay',play);b.removeEventListener('canplay',play);a.removeEventListener('ended',ended);b.removeEventListener('ended',ended);a.pause();b.pause();};
 },[displayed?.id]);
 const cover=t.recent.find(v=>v.url)?.url,elapsed=sample?.elapsedSec??0,eta=sample?.etaSec,progress=sample?((sample.step-1)+(sample.step===3?sample.percent/100:0))/5:0,frames=sample?.frames??[];
 return <aside className="bench" aria-label="样片台">
  <div className="bt"><b>样片台</b><small>先看一眼（可选）</small>{t.draft&&<button type="button" className="bw" disabled={busy||!t.canActivate} onClick={activate}>生效</button>}</div>
  {published&&<div className="doneline stamp" role="status">{published.message}</div>}
  {!t.canActivate&&(t.draft||t.history.length>1)&&<div className="hint">跨组共用达人请由管理员生效或退回</div>}
  {t.history.length>0&&<section className="style-history" aria-label="最近 3 条风格版本">
   <h4>最近 3 条风格版本</h4>
   <ol>{t.history.map((version,i)=><li key={version.id}>
    <time dateTime={version.at}>{versionTime(version.at)}</time>
    {version.by==='跟默认'&&<span className="hint">跟默认</span>}
    {i<2&&<span className="hint">{i===0?'当前版':'上一版'}</span>}
    {i>0&&<button type="button" className="bo" disabled={busy||!t.canActivate} onClick={()=>rollback(version)}>退回到这版</button>}
   </li>)}</ol>
  </section>}
  {sample?.source?.title&&(displayed||rendering)&&<div className="hint">{sample.source.title}</div>}
  {(displayed||rendering||failed)&&<><div className="pair" data-side={side}>
   <div className="ph before" onClick={()=>setSide('new')}>{displayed?.beforeUrl?<video ref={before} src={displayed.beforeUrl} muted playsInline preload="auto"/>:cover?<LibraryImage className="p" src={cover} alt="最近一条成片封面"/>:null}<span className="tag">原来</span></div>
   <div className={'ph after'+(displayed?' reveal':rendering?'':' empty')} onClick={()=>setSide('old')}>
    {rendering?<div className="rend"><div className="strip">{Array.from({length:Math.max(8,frames.length)},(_,i)=><i key={i}>{frames[i]&&<img src={frames[i]} alt={'真帧 '+(i+1)}/>}</i>)}</div>
     <ol>{styleSteps.map((step,i)=><li className={sample.step>i+1?'ok':sample.step===i+1?'now':''} key={step}>{step}{i===2&&sample.step===3?' '+sample.percent+'%':''}</li>)}</ol>
     <div className="ts-bar"><i style={{transform:'scaleX('+progress+')'}}/></div>{(elapsed>0||eta!=null)&&<div className="time">{elapsed>0&&<span>已用 {Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')}</span>}{eta!=null&&<span>还要 {Math.ceil(eta/60)} 分钟</span>}</div>}
    </div>:displayed?.afterUrl?<><video ref={after} src={displayed.afterUrl} muted playsInline preload="auto"/><span className="tag k">新样子</span></>:failed?<span>{sample.reason}</span>:null}
   </div>
  </div>
  <div className="ab"><button type="button" className={side==='old'?'on':''} onClick={()=>setSide('old')}>原来</button><button type="button" className={side==='new'?'on':''} onClick={()=>setSide('new')}>新样子</button></div></>}
  {displayed&&<div className="diffs">{displayedDiffs.map((s,i)=><span key={i}>{s}</span>)}</div>}
  {ready&&sample.checks&&!sample.checks.passed&&sample.checks.notes.map((s,i)=><div className="hint" key={i}>{s}</div>)}
  {t.draft&&<>
   {!ready&&!workerAvailable&&<div className="hint">{t.canActivate?'样片现在出不了，可以直接生效':'样片现在出不了'}</div>}
   {queued&&<div className="hint">等剪辑领样片单，可以先直接生效</div>}
   <div className="acts">
    {ready&&<button type="button" className="bo" disabled={busy} onClick={edit}>接着改</button>}
    {workerAvailable&&!ready&&!rendering&&!queued&&<button type="button" className="bo" disabled={busy} onClick={start}>出一条样片</button>}
    <button type="button" className="bo" disabled={busy} onClick={discard}>不要了</button>
   </div>
  </>}
 </aside>;
}
