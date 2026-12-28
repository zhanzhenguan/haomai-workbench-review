import {compareVideoPlays} from '../../../shared/video-data-ranking';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {VideoData,talentRanking} from '../../../server/modules/video/video-data';
import {api,copyText,privateMedia} from '../../utils/api';
import {DataWatch,requestVideoPreview} from '../data/DataWatch';
import {goPage} from '../../hooks/video-read';
import {talentMarkup,type BoardAccount} from '../../utils/talent-board-markup';
import {mountTalentEffects} from '../../utils/talent-board-effects';
import type {CurrentUser} from '../../../shared/schema';
import {useAccountTalents,UnassignedTalents} from './AccountTalent';
import {useMotionPreference} from '../../hooks/motion-preference';
import '../../styles/talent/talent-board.css';

type Ranking=ReturnType<typeof talentRanking>;
type Talent=Ranking['talents'][number];
type Film=VideoData['films'][number];
// 角色库形象图 is often two panels in one picture: portrait on the left, full body on the right.
// Live thumbnails (11-13): a single picture is tall 9:16 (240x427); a two-panel one is square (240x240)
// or landscape (240x170). Only legacy thumbnails use the left-half fallback;
// the server's dedicated square avatars must remain whole.
const markSplit=(img:HTMLImageElement)=>{if(img.closest('.av,.pt'))img.classList.toggle('split',img.dataset.avatarCropped!=='true'&&img.naturalWidth>=img.naturalHeight*0.9);};
const escape=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
// Image URLs are validated before entering reference style/HTML attributes.
const image=(s:string|null|undefined)=>s&&/^(\/api\/|\/demo\/|https:\/\/|data:image\/(?:png|jpeg|webp);base64,)/.test(s)?escape(s).replace(/[()\\\s]/g,c=>encodeURIComponent(c)):'';
const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
function boardNumbers(t:Pick<Talent,'yesterdayPlays'|'previousPlays'|'week'|'month'|'coverage'|'comparable'>){
  return {y:t.yesterdayPlays,p:t.previousPlays,w:t.week.coverage.hasValues?t.week.plays:null,m:t.month.coverage.hasValues?t.month.plays:null,
    coverage:{day:t.coverage,week:t.week.coverage,month:t.month.coverage},comparable:t.comparable};
}
function filmUI(f:Film){return {id:f.id,cv:f.id,product:escape(f.product||f.title),at:date.format(f.publishedAt),y:f.yesterdayPlays,total:f.plays,label:f.label,
  likes:f.likes,shares:f.shares,comments:f.comments,canRewrite:f.canRewrite,person:escape(f.person),
  fullPlayRate:typeof f.extra.fullPlayRate==='number'?f.extra.fullPlayRate:null,avgPlayTimeSec:typeof f.extra.avgPlayTimeSec==='number'?f.extra.avgPlayTimeSec:'—'};}

/** The approved markup is an isolated island; React owns data, navigation and DataWatch. */
export function TalentBoard({theme,refreshKey,onNumbers,canUseRewrite,user,accountStats,onReady,onCount}:{theme:string;refreshKey:number;onNumbers:(film:Film)=>void;canUseRewrite:boolean;user:CurrentUser;accountStats?:{id:string;yesterdayPlays:number|null}[];onReady?:()=>void;onCount?:(count:number)=>void}){
  const accountTalents=useAccountTalents(user,refreshKey);
  const [ranking,setRanking]=useState<Ranking>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  const [period,setPeriod]=useState<'day'|'week'|'month'>('day'),[level,setLevel]=useState(0),[selected,setSelected]=useState<Talent>();
  const [detail,setDetail]=useState<VideoData>(),[account,setAccount]=useState<string>(),[loading,setLoading]=useState(false);
  const [watch,setWatch]=useState<Film>(),[toast,setToast]=useState('');
  const root=useRef<HTMLElement>(null),track=useRef<HTMLDivElement>(null),viewport=useRef<HTMLDivElement>(null);
  const generation=useRef(0),mounted=useRef(true),played=useRef(false),origin=useRef<HTMLElement>();
  const low=useMotionPreference()==='low';
  useEffect(()=>{if(ranking||error)onReady?.();},[ranking,error,onReady]);
  useEffect(()=>{if(ranking)onCount?.(ranking.talents.length);},[ranking,onCount]);
  const fly=useRef<{rect:DOMRect;src:string;split:boolean}>(),timer=useRef<ReturnType<typeof setTimeout>>();
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;clearTimeout(timer.current);};},[]);
  useEffect(()=>{
    let live=true;const serial=generation.current;setError('');
    const clearDetail=()=>{setDetail(undefined);setAccount(undefined);setWatch(undefined);};
    void api<Ranking>('/video-data/talents').then(async d=>{
      if(!live)return;setRanking(d);
      if(!selected||serial!==generation.current)return;
      const current=d.talents.find(t=>t.id===selected.id);
      if(!current){generation.current++;clearDetail();setSelected(undefined);setLevel(0);return;}
      try{
        const fresh=await api<VideoData>('/video-data?talent='+encodeURIComponent(current.id));
        if(!live||serial!==generation.current)return;
        setSelected(current);setDetail(fresh);
        setWatch(old=>old?fresh.films.find(f=>f.id===old.id):undefined);
      }catch(e){
        if(live&&serial===generation.current){clearDetail();setLevel(1);setError((e as Error).message||'达人详情暂时没拿到');}
      }
    }).catch(e=>{if(live)setError(e.message||'达人榜暂时没拿到');});
    return()=>{live=false;};
  },[refreshKey,retry]);
  useEffect(()=>{
    if(account&&detail&&!detail.accounts.some(a=>a.id===account)){setAccount(undefined);setLevel(1);}
  },[account,detail]);
  const say=(s:string)=>{setToast(s);clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(''),2600);};
  const model=useMemo(()=>{
    const IMG:Record<string,string>={},croppedAvatars=new Set<string>();
    const talents=(ranking?.talents||[]).map(t=>{
      const portrait=detail?.talent?.id===t.id?detail.talent:t;
      IMG['av_'+t.id]=image(portrait.avatarUrl);if(portrait.avatarCropped&&portrait.avatarUrl)croppedAvatars.add(portrait.avatarUrl);const best=t.best;
      const hit={cv:best?.filmId||'',y:best?.filmPlays??null,product:escape(best?.film||'暂无带量片子')};
      if(best?.filmId)IMG[best.filmId]=image(best.coverUrl);
      return {id:t.id,name:escape(t.name),...boardNumbers(t),rise:t.riseCount,
        accts:Array.from({length:t.accountCount}),accounts:[] as BoardAccount[],hit,bestAccount:escape(best?.account||'')};
    });
    const t=talents.find(t=>t.id===selected?.id);
    if(t&&detail){t.accounts=detail.accounts.map(a=>{const fs=detail.films.filter(f=>f.accountId===a.id).sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||a.id.localeCompare(b.id));
      fs.forEach(f=>{IMG[f.id]=image(f.coverUrl);});
      return {id:a.id,name:escape(a.name),person:escape(a.person),...boardNumbers(a),films:fs.map(f=>({...filmUI(f),canRewrite:canUseRewrite&&f.canRewrite}))};})
      .sort((a,b)=>compareVideoPlays(period==='day'?a.y:period==='week'?a.w:a.m,period==='day'?b.y:period==='week'?b.w:b.m)||a.id.localeCompare(b.id));}
    const S={per:period,dir:'push' as const,openA:new Set<string>(),openT:new Set<string>()};
    const markup=talentMarkup(talents,S,IMG);
    const lazy=(html:string)=>html.replaceAll('<img src=','<img data-src=');
    const chosen=t?.accounts.find(a=>a.id===account);
    return {ranking:talents.length?lazy(markup.ranking):'',accounts:lazy(t&&detail?markup.accounts(t):''),films:lazy(t&&chosen?markup.films(t,chosen):''),talents,croppedAvatars};
  },[ranking,selected?.id,detail,account,period,canUseRewrite]);
  // Small raster, generated once per cover. The large source is never blurred.
  useEffect(()=>{const pv=(t:Talent)=>period==='day'?t.yesterdayPlays:t[period].plays;const host=root.current,src=ranking?.talents.slice().sort((a,b)=>(pv(b)??-1)-(pv(a)??-1))[0]?.best?.coverUrl;
    if(!host||!src)return;let live=true;const img=new Image();img.crossOrigin='anonymous';img.onload=()=>{if(!live)return;try{const c=document.createElement('canvas');c.width=32;c.height=48;c.getContext('2d')!.drawImage(img,0,0,32,48);const url=c.toDataURL('image/jpeg',.65);host.querySelector<HTMLElement>('.c1 .bgc')?.style.setProperty('background-image',`url("${url}")`);}catch{ /* Keep the approved neutral background when an external image has no CORS. */ }};void privateMedia(src,true).then(url=>{if(live)img.src=url;}).catch(()=>{});return()=>{live=false;};
  },[model.ranking,ranking,selected?.id,period]);
  useEffect(()=>{
    const el=root.current;if(!el)return;let live=true;
    const io=new IntersectionObserver(es=>{for(const e of es){if(!e.isIntersecting)continue;const img=e.target as HTMLImageElement;io.unobserve(img);const src=img.dataset.src;if(src)void privateMedia(src,true).then(url=>{if(!live)return;img.dataset.avatarCropped=String(model.croppedAvatars.has(src));img.addEventListener('load',()=>markSplit(img),{once:true});img.src=url;if(img.complete&&img.naturalWidth)markSplit(img);}).catch(()=>{});}},{rootMargin:'150px'});
    el.querySelectorAll<HTMLImageElement>('img[data-src]').forEach(img=>io.observe(img));return()=>{live=false;io.disconnect();};
  },[model.ranking,model.accounts,model.films]);
  useLayoutEffect(()=>{
    const el=root.current;if(!el)return;
    const top=el.querySelector('.top3'),list=el.querySelector('.list');if(!top||!list)return;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)'),timers:ReturnType<typeof setTimeout>[]=[];
    const final=()=>{top.classList.remove('prep','tb-go');top.classList.add('done');list.classList.remove('prep','tb-go');};
    const roll=(animate:boolean)=>el.querySelectorAll<HTMLElement>('.oc').forEach((c,i)=>{const strip=c.firstElementChild as HTMLElement;strip.style.transition=animate?'':'none';strip.style.transitionDelay=animate?(.35+(i%10)*.07)+'s':'0s';strip.style.transform=`translateY(-${Number(c.dataset.d)}em)`;});
    let start=false,frame=0;
    const run=()=>{if(start)return;start=true;const anim=!low&&!played.current&&!reduced.matches;played.current=true;top.classList.remove('prep');list.classList.remove('prep');if(anim){top.classList.add('tb-go');list.classList.add('tb-go');frame=requestAnimationFrame(()=>roll(true));timers.push(setTimeout(final,2700));}else{final();roll(false);}};
    const io=new IntersectionObserver(es=>{for(const e of es){el.classList.toggle('paused',!e.isIntersecting||document.hidden);if(e.isIntersecting)run();}},{threshold:0});io.observe(el);
    const visibility=()=>{el.classList.toggle('paused',document.hidden||el.getBoundingClientRect().bottom<0||el.getBoundingClientRect().top>innerHeight);};
    const reduce=()=>{if(reduced.matches){final();roll(false);}};
    document.addEventListener('visibilitychange',visibility);reduced.addEventListener('change',reduce);
    if(low||reduced.matches)run();return()=>{cancelAnimationFrame(frame);io.disconnect();timers.forEach(clearTimeout);document.removeEventListener('visibilitychange',visibility);reduced.removeEventListener('change',reduce);};
  },[model.ranking,low]);
  useLayoutEffect(()=>!low&&root.current?mountTalentEffects(root.current):undefined,[model.ranking,low]);
  useLayoutEffect(()=>{
    const el=root.current,vp=viewport.current;if(!el||!vp)return;
    const panes=el.querySelectorAll<HTMLElement>('.pane');panes.forEach((p,i)=>{p.inert=i!==level;p.setAttribute('aria-hidden',String(i!==level));});
    const fit=()=>{vp.style.height=panes[level].scrollHeight+'px';};fit();const ro=new ResizeObserver(fit);ro.observe(panes[level]);
    const captured=fly.current;fly.current=undefined;
    if(captured&&level===1&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      const target=el.querySelector<HTMLImageElement>('.thead .av img');if(target){const r=target.getBoundingClientRect(),f=document.createElement('div');f.className='fly';Object.assign(f.style,{position:'fixed',left:captured.rect.left+'px',top:captured.rect.top+'px',width:captured.rect.width+'px',height:captured.rect.height+'px',zIndex:'60'});const img=document.createElement('img');img.src=captured.src;if(captured.split)img.className='split';f.append(img);el.append(f);
        const motion=f.animate([{transform:'none',opacity:1},{transform:`translate(${r.left-level*vp.clientWidth-captured.rect.left}px,${r.top-captured.rect.top}px) scale(${r.width/captured.rect.width})`,opacity:1}],{duration:550,easing:'cubic-bezier(.16,1,.3,1)'});motion.finished.then(()=>f.remove()).catch(()=>f.remove());}
    }
    return()=>ro.disconnect();
  },[level,model.accounts,model.films]);
  const loadTalent=async(t:Talent,openBest=false)=>{
    const serial=++generation.current;setLoading(true);setError('');
    try{const d=await api<VideoData>('/video-data?talent='+encodeURIComponent(t.id));if(!mounted.current||serial!==generation.current)return;
      setSelected(t);setDetail(d);setAccount(undefined);setLevel(1);
      if(openBest){
        // A newer capture can move the same work to another registration
        // between these two requests. externalId is choose()'s work identity.
        const f=d.films.find(f=>f.id===t.best?.filmId)||d.films.find(f=>!!t.best?.externalId&&f.externalId===t.best.externalId);
        if(f)setWatch(f);else say('这条片子已更新，先看这位达人的号');
      }
    }catch(e){if(mounted.current&&serial===generation.current){fly.current=undefined;setError((e as Error).message);}}
    finally{if(mounted.current&&serial===generation.current)setLoading(false);}
  };
  const rewrite=(f:Film)=>{if(canUseRewrite&&f.canRewrite&&f.videoId)goPage('/workspace/hot?dataVideo='+encodeURIComponent(f.videoId));};
  const copy=async(f:Film)=>{try{const p=await requestVideoPreview(f);if(p.shareUrl){await copyText(p.shareUrl);say('链接已复制');}else say('分享链接下次拿数据时带回来');}catch(e){say((e as Error).message);}};
  const onClick=(e:React.MouseEvent<HTMLElement>)=>{
    const node=e.target as HTMLElement;if(node.closest('button[data-go]')){generation.current++;setLoading(false);setLevel(Number(node.closest<HTMLElement>('[data-go]')!.dataset.go));return;}
    const card=node.closest<HTMLElement>('.tcw,.rk');if(card){const t=ranking?.talents.find(t=>t.id===card.dataset.t);if(!t)return;origin.current=card;
      const best=!!node.closest('.hit .cv,.mcv,.lead-mini .cv');if(!best){const avatar=card.querySelector<HTMLImageElement>('.av img,.pt img');if(avatar)fly.current={rect:avatar.getBoundingClientRect(),src:avatar.src,split:avatar.classList.contains('split')};}void loadTalent(t,best);return;}
    const ac=node.closest<HTMLElement>('.ac');if(ac){const a=detail?.accounts.find(a=>a.id===ac.dataset.a);if(a){setAccount(a.id);setLevel(2);}return;}
    const fm=node.closest<HTMLElement>('.f-hero,.fm');if(fm){const fs=detail?.films.filter(f=>f.accountId===account).sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||a.id.localeCompare(b.id));const f=fs?.[Number(fm.dataset.f)];if(!f)return;origin.current=fm;
      if(node.closest('[data-rewrite]'))rewrite(f);else if(node.closest('[data-copylink]'))void copy(f);else setWatch(f);}
  };
  const closeWatch=()=>{setWatch(undefined);requestAnimationFrame(()=>origin.current?.focus({preventScroll:true}));};
  return <><section className="talent-board lb paused" data-theme={theme} ref={root} aria-label="达人榜" aria-busy={loading} onClick={onClick} onKeyDown={e=>{if((e.key==='Enter'||e.key===' ')&&(e.target as HTMLElement).matches('[role="button"]')){e.preventDefault();(e.target as HTMLElement).click();}}}>
    <div className="lb-hd">{level===0?<h2>达人榜</h2>:<nav className="crumb" aria-label="达人榜面包屑"><button data-go="0">达人榜</button><i>›</i>{level===1?<b>{selected?.name}</b>:<><button data-go="1">{selected?.name}</button><i>›</i><b>{detail?.accounts.find(a=>a.id===account)?.name}</b></>}</nav>}
      {level===0&&<><div className="seg" aria-label="达人榜周期"><button aria-pressed={period==='day'} onClick={()=>setPeriod('day')}>昨天</button><button aria-pressed={period==='week'} onClick={()=>setPeriod('week')}>近 7 天</button><button aria-pressed={period==='month'} onClick={()=>setPeriod('month')}>本月</button></div><span>全公司 {ranking?.talents.length??'—'} 位达人 · 点一位看他的号</span></>}<span className="sp"/><span className="fresh">{loading?'正在拿数据':ranking?'数据 '+new Date(ranking.now).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'}):'正在拿达人榜'}</span>
    </div>
    {error&&<p className="tb-note" role="alert">{error} <button onClick={()=>setRetry(n=>n+1)}>再试一次</button></p>}
    <div className="vp" ref={viewport}><div className="track" ref={track} style={{transform:`translateX(-${level*100/3}%)`}}>
      <div className="pane" dangerouslySetInnerHTML={{__html:model.ranking}}/>
      <div className="pane" dangerouslySetInnerHTML={{__html:model.accounts}}/>
      <div className="pane" dangerouslySetInnerHTML={{__html:model.films}}/>
    </div></div>
    {level===0&&ranking&&!ranking.talents.length&&<p className="tb-note">还没有配好达人的号</p>}
    {level===0&&<UnassignedTalents model={accountTalents} theme={theme} onSaved={()=>setRetry(n=>n+1)} accountStats={accountStats}/>}
    {toast&&<div className="tb-note" role="status">{toast}</div>}
  </section>{watch&&<DataWatch key={watch.id} film={watch} onClose={closeWatch} onNumbers={()=>{onNumbers(watch);setWatch(undefined);}} onMissing={()=>{}} onRewrite={canUseRewrite&&watch.canRewrite?()=>rewrite(watch):undefined}/>}
  </>;
}
