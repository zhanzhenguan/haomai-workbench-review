import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {logoFolderSprite} from '../../utils/logo-pet-art';
import type {WorkspaceDownloadResult} from '../../utils/workspace-downloads';
import '../../styles/publish/publish-dates.css';

export type DownloadModel={supported:boolean;canOpen:boolean;folderPath?:string;running:boolean;stopping:boolean;phase:string;done:number;total:number;count:number;folder0?:string;split?:number;
  results:WorkspaceDownloadResult[];download:()=>void;changeFolder:()=>void;stop?:()=>void;resume:()=>void;open:()=>void;jump:()=>void;
  knownProgress?:boolean;resultSummary?:string;disabled?:boolean};
const folderIcon=<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.6h6a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/></svg>;
function DownloadPath({value}:{value:string}){
  const parts=value.split(/[\\/]/).filter(Boolean);
  const separator=value.includes('\\')?'\\':'/';
  const shown=parts.length>2?'…'+separator+parts.slice(-2).join(separator):value;
  return <span className="wf-download-path" title={value}>{shown}</span>;
}
export function DownloadControls({model:m,unit='条'}:{model:DownloadModel;unit?:'条'|'份'}){
  if(!m.supported)return <small className="pub-download-hint">更新好麦后能一次下载</small>;
  const good=m.results.filter(row=>row.ok).length,failed=m.results.filter(row=>!row.ok).length,remaining=m.total-m.done;
  const finished=m.phase==='done',full=m.phase==='full',paused=m.phase==='stop',run=m.phase==='run';
  const label=run?(m.knownProgress===false?'下载中':'下载中 '+m.done+'/'+m.total):paused?'接着下（还剩 '+remaining+'）':full?'换文件夹接着下':finished?'打开文件夹':'下载（'+m.count+'）';
  return <span className="pub-download">
    {(!finished||m.canOpen)&&<button className="bs" type="button" data-feedback-result="inline" disabled={m.disabled||run||(!m.count&&!m.total)} onClick={finished?m.open:full||paused?m.resume:m.download}>
      {run&&m.knownProgress!==false&&<i className="pub-download-fill" style={{transform:'scaleX('+(m.done/Math.max(1,m.total))+')'}}/>}{finished&&folderIcon}<span>{label}</span></button>}
    <span className="pub-download-text" key={m.phase} aria-live="polite">
      {run?m.stopping?<span>下完这{unit}就停</span>:m.stop&&<button type="button" className="pub-download-link" onClick={m.stop}>停下</button>:
       paused?<>{m.resultSummary||'停了'} · <b>✓ 下好了 {good} {unit}</b></>:
       full?<><b>✓ 下好了 {good} 条</b> · {(m.folder0||m.folderPath||'D')[0]} 盘满了，还有 {remaining} 条没下</>:
       finished?(m.resultSummary||<><b>✓ 下好了 {good} {unit}</b>{!m.canOpen&&m.folderPath?<> · 在 {unit==='条'&&m.folderPath?<DownloadPath value={m.folderPath}/>:m.folderPath}</>:null}{failed?<> · <button type="button" className="pub-download-jump" onClick={m.jump}>{failed} {unit}{unit==='份'&&m.results.every(row=>row.ok||row.code==='missing')?'成品找不到':'没下好'} <i>›</i></button></>:m.canOpen&&m.split?<> · 后 {m.split} 条在 {unit==='条'&&m.folderPath?<DownloadPath value={m.folderPath}/>:m.folderPath}</>:null}</>):
       m.folderPath?<>下到 {unit==='条'&&m.folderPath?<DownloadPath value={m.folderPath}/>:m.folderPath} · <button type="button" className="pub-download-link" disabled={m.disabled} onClick={m.changeFolder}>换文件夹</button></>:'第一次会让你选放哪'}
    </span></span>;
}
export function DaySelect({selected,all,toggle,disabled}:{selected:number;all:boolean;toggle:()=>void;disabled:boolean}){
  return <button type="button" className="pub-date-select" role="checkbox" aria-checked={all?'true':selected?'mixed':'false'} onClick={toggle} disabled={disabled}>
    <span className={'pub-check '+(all?'on':selected?'part':'')}/>全选</button>;
}
export function PublishDayControls({children,selected,total,filtered,all,toggle,download,reviewCount,reviewAction,disabled}:{children?:ReactNode;selected:number;total:number;filtered?:boolean;all:boolean;toggle:()=>void;download:DownloadModel;reviewCount:ReactNode;reviewAction:ReactNode;disabled:boolean}){
  return <><DaySelect selected={selected} all={all} toggle={toggle} disabled={disabled}/>
    <span className="pub-date-selection">{selected?'已选 '+selected+' 条':reviewCount||
      (filtered&&!total?'':'没选 · 就是'+(filtered?'筛出来的':'这天全部')+' '+total+' 条')}</span>
    <span className="pub-date-actions">{children}<DownloadControls model={download}/>{reviewAction}</span></>;
}
export function DownloadCardResult({result,current,retry,disabled,retryLabel='再下'}:{result?:WorkspaceDownloadResult;current:boolean;retry:()=>void;disabled:boolean;retryLabel?:string}){
  if(!result&&!current)return null;
  return <span className="pub-download-card">
    {result&&<span key={result.ok?'got':'miss'} className={'pub-download-badge '+(result.ok?'got':'miss')}>
      {result.ok?<><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 6.2 5 8.6l4.6-5"/></svg>已下</>:'没下好'}</span>}
    {current&&<i className="pub-download-progress"/>}
    {result&&!result.ok&&<span className="pub-download-why"><b>{result.reason}</b>{result.fix&&<small>{result.fix}</small>}
      {result.retry&&<button type="button" disabled={disabled} onClick={retry}>{retryLabel}</button>}</span>}
  </span>;
}
export function PublishDateEmpty({day,count,onPublished}:{day:string;count:number;onPublished:()=>void}){
  return <div className="pub-date-empty"><span className="pub-empty-pet" aria-hidden="true" dangerouslySetInnerHTML={{__html:logoFolderSprite('ready')}}/>
    <div><b>{Number(day.slice(-2))||'这天'} 号交的 {count} 条都发了</b><small>发出去的在“已发”里，能看播放</small></div><button className="link" type="button" onClick={onPublished}>去“已发”看 ›</button></div>;
}

export function FolderCelebration({days,onFinish}:{days:string[];onFinish:()=>void}){
  const root=useRef<HTMLSpanElement>(null),[pixels,setPixels]=useState(true),[sign,setSign]=useState(true);
  useLayoutEffect(()=>{
    const node=root.current!,folder=node.closest<HTMLButtonElement>('.draft-folder')!,nav=folder.closest('.draft-date-navigation')!;
    const effects:Animation[]=[],timers:ReturnType<typeof setTimeout>[]=[];
    const animate=(target:Element|null,frames:Keyframe[],timing:KeyframeAnimationOptions)=>{if(target)effects.push(target.animate(frames,timing));};
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    if(media.matches){onFinish();return;}
    folder.scrollIntoView({inline:'nearest',block:'nearest'});
    folder.querySelectorAll('.draft-folder-stack>*').forEach((image,i)=>animate(image,[{opacity:.55},{transform:'translateY(70px) rotate('+((i-1)*4)+'deg)',opacity:0}],{duration:420,delay:i*60,fill:'forwards'}));
    const sprite=node.querySelector('.pub-pet-sprite');
    animate(sprite,[{transform:'translateY(110px)'},{transform:'translateY(-14px)',offset:.55},{transform:'translateY(5px)',offset:.8},{transform:'none'}],{duration:620,delay:500,easing:'cubic-bezier(.2,1.4,.4,1)',fill:'both'});
    animate(folder.querySelector('.draft-folder-pocket'),[{transform:'none'},{transform:'translateY(3px) scaleY(.96)'},{transform:'none'}],{duration:280,delay:500});
    node.querySelectorAll('.pub-folder-burst i').forEach((pixel,k)=>{
      const angle=-Math.PI*(.12+.76*(k+.5)/22),distance=60+(k*37%70),x=Math.cos(angle)*distance,y=Math.sin(angle)*distance;
      animate(pixel,[{transform:'translate(0,0)',opacity:1},{transform:`translate(${x*.8}px,${y}px) rotate(${k*17}deg)`,opacity:1,offset:.55},{transform:`translate(${x}px,${y+70}px) rotate(${k*29}deg)`,opacity:0}],{duration:1100+k*13%400,delay:500,fill:'both',easing:'cubic-bezier(.2,.7,.4,1)'});
    });
    animate(node.querySelector('.pub-folder-cheer'),[{transform:'translate(-50%,8px) scale(.6)',opacity:0},{transform:'translate(-50%,0) scale(1.06)',opacity:1,offset:.6},{transform:'translate(-50%,0)',opacity:1}],{duration:420,delay:760,fill:'both'});
    timers.push(setTimeout(()=>setPixels(false),2000));
    timers.push(setTimeout(()=>{
      setSign(false);
      for(const day of days){const other=nav.querySelector('.draft-folder[data-day="'+day+'"]');other?.setAttribute('data-pub-stamped','true');
        animate(other?.querySelector('.pub-folder-seal')||null,[{transform:'rotate(-12deg) scale(2.2)',opacity:0},{transform:'rotate(-12deg) scale(.92)',opacity:1,offset:.7},{transform:'rotate(-12deg)',opacity:1}],{duration:360,easing:'cubic-bezier(.3,1.6,.5,1)'});
      }
      const lift=folder.getAttribute('aria-pressed')==='true'?-6:0;
      animate(folder,[{transform:`translateY(${lift}px)`},{transform:`translate(-2px,${lift+1}px)`},{transform:`translate(2px,${lift}px)`},{transform:`translateY(${lift}px)`}],{duration:220,delay:100});
      animate(sprite,[{transform:'none'},{transform:'translateY(-10px)',offset:.3},{transform:'translateY(115px)'}],{duration:500,fill:'forwards'});
    },2900));
    timers.push(setTimeout(onFinish,3400));
    const reduce=()=>{if(media.matches)onFinish();};media.addEventListener('change',reduce);
    return()=>{timers.forEach(clearTimeout);effects.forEach(effect=>effect.cancel());media.removeEventListener('change',reduce);nav.querySelectorAll('[data-pub-stamped]').forEach(el=>el.removeAttribute('data-pub-stamped'));};
  },[]);
  return <span ref={root} className="pub-folder-celebration" aria-hidden="true"><span className="pub-folder-pet-slot"><span dangerouslySetInnerHTML={{__html:logoFolderSprite()}}/></span>
    {pixels&&<span className="pub-folder-burst">{Array.from({length:22},(_,i)=><i key={i} style={{background:['#f5a623','#ffd98a','#fbfaf5','#c47c10'][i%4]}}/>)}</span>}
    {sign&&<span className="pub-folder-cheer">发完啦！</span>}</span>;
}
