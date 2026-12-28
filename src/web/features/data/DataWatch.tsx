import {ManagedVideo} from '../make/ManagedVideo';
import {useEffect,useRef,useState} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type {VideoData} from '../../../server/modules/video/video-data';
import {api,copyText} from '../../utils/api';
import {useCover} from '../../components/CoverImage';
import {videoNumber as num} from '../../hooks/video-read';
import '../../styles/data/data-watch.css';
import {AdWatchNumbers,useAdConnected} from '../talent/AdLedger';

export type PreviewResult=({state:'ready';url:string}|{state:'missing'|'disabled'})&{shareUrl?:string;message?:string;shareMessage?:string};
type Film=VideoData['films'][number];
/** The manage page's selected period; the server authorizes the account against that period's rows. */
export type ManagePeriod={period:string;day?:string};
type Props={film:Film;onClose:()=>void;onNumbers?:()=>void;onMissing:(state:'missing'|'disabled')=>void;onRewrite?:()=>void;previewScope?:'manage';managePeriod?:ManagePeriod};

export function requestVideoPreview(film:Pick<Film,'accountId'|'externalId'>,scope?:'manage',period?:ManagePeriod){
  return api<PreviewResult>(scope==="manage"?'/manage/preview':'/video-data/preview',{method:'POST',body:{accountId:film.accountId,externalId:film.externalId,
    ...(scope==='manage'&&period?{period:period.period,...(period.day?{day:period.day}:{})}:{})}});
}

const icons=[
  ['点赞','M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z'],
  ['转发','M14 5l6 6-6 6M20 11H9a5 5 0 0 0-5 5v2'],
  ['评论','M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4A8 8 0 1 1 20 12z'],
  ['收藏','M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.4 7.2 18.9l.9-5.4-3.9-3.8 5.4-.8z'],
] as const;

export function DataWatch({film,onClose,onNumbers,onMissing,onRewrite,previewScope,managePeriod}:Props){
  const connected=useAdConnected(film.externalId),hasAd=connected&&!!(film.ad||film.adToday);
  const [attempt,setAttempt]=useState(0),[url,setUrl]=useState(''),[error,setError]=useState(false);
  const [unavailable,setUnavailable]=useState<''|'missing'|'disabled'>('');
  const [shareUrl,setShareUrl]=useState(film.shareUrl||''),[toast,setToast]=useState('');
  const [missingMessage,setMissingMessage]=useState(''),[shareMessage,setShareMessage]=useState('');
  const toastTimer=useRef<ReturnType<typeof setTimeout>>();
  const retry=useRef(0),position=useRef(0),sound=useRef({muted:false,volume:1});
  const video=useRef<HTMLVideoElement>(null),close=useRef<HTMLButtonElement>(null);
  const missing=useRef(onMissing);
  missing.current=onMissing;
  const poster=useCover(film.coverUrl||undefined,video,!!url)||'';
  const fail=()=>{
    if(retry.current!==attempt)return;
    setUrl('');
    if(attempt===0){retry.current=1;setAttempt(1);}
    else{retry.current=2;setError(true);}
  };
  useEffect(()=>{
    let active=true;
    void requestVideoPreview(film,previewScope,managePeriod).then(result=>{
      if(!active)return;
      setShareUrl(result.shareUrl||film.shareUrl||'');
      setMissingMessage(result.message||'');setShareMessage(result.shareMessage||'');
      if(result.state==='ready')setUrl(result.url);
      else if(attempt===0){setUnavailable(result.state);missing.current(result.state);}
      else fail();
    }).catch(()=>{if(active)fail();});
    return()=>{active=false;};
  },[film.accountId,film.externalId,attempt,previewScope,managePeriod?.period,managePeriod?.day]);
  useEffect(()=>()=>clearTimeout(toastTimer.current),[]);
  const copyShare=async()=>{
    let message:string;
    try{await copyText(shareUrl);message='链接已复制';}
    catch{message='这次没复制上';}
    clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current=setTimeout(()=>setToast(''),1800);
  };
  useEffect(()=>{
    const player=video.current;
    return()=>{player?.pause();};
  },[url,attempt]);
  const start=(player:HTMLVideoElement)=>{
    player.muted=sound.current.muted;
    player.volume=sound.current.volume;
    if(position.current>0)player.currentTime=Math.min(position.current,Math.max(0,player.duration-.05));
    void player.play().catch((reason:DOMException)=>{
      if(reason.name==='NotAllowedError'&&player.isConnected){
        player.muted=true;
        void player.play().catch(()=>{});
      }
    });
  };

  const who=film.person+' · '+film.account;
  const description=film.description||film.title;
  const yesterday=film.yesterdayPlays==null?'—':(film.yesterdayPlaysEstimated?'约 ':'')+(film.yesterdayPlays>=0?'+':'')+num(film.yesterdayPlays);
  const values=[film.likes,film.shares,film.comments,film.extra.favorites];
  const {fullPlayRate,avgPlayTimeSec}=film.extra;
  const numbersButton=onNumbers?<button type="button" onClick={onNumbers}>全部数字 ›</button>:null;
  const stats=(mobile:boolean)=>icons.map(([label,path],i)=><div key={label} className={mobile?undefined:'stat'}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path}/></svg>
    {mobile?<span aria-label={label+' '+num(values[i])}>{num(values[i])}</span>:<div><em>{label}</em><b>{num(values[i])}</b></div>}
  </div>);
  return <Dialog.Root open onOpenChange={open=>{if(!open)onClose();}}><Dialog.Portal>
    <Dialog.Content className={'vd-watch'+(hasAd?' has-ad':'')} aria-modal="true" aria-describedby={undefined}
      onOpenAutoFocus={event=>{event.preventDefault();close.current?.focus();}}
      onCloseAutoFocus={event=>event.preventDefault()}
      onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
      <Dialog.Title className="sr-only">看这条片子</Dialog.Title>
      <div className={hasAd?'ad-watch-inner':'vd-watch-contents'}>
      <button className="close" type="button" ref={close} aria-label="关闭" onClick={onClose}>×</button>
      <div className="stage" aria-busy={!url&&!error&&!unavailable}>
        {!unavailable&&<ManagedVideo key={attempt} ref={video} src={url||undefined} poster={poster||undefined} controls autoPlay playsInline
          onLoadedMetadata={event=>start(event.currentTarget)}
          onTimeUpdate={event=>{if(!event.currentTarget.error)position.current=event.currentTarget.currentTime;}}
          onVolumeChange={event=>{sound.current={muted:event.currentTarget.muted,volume:event.currentTarget.volume};}}
          onError={()=>{if(url)fail();}}/>}
        {unavailable&&<p className="failure" role="status">{unavailable==='missing'?(missingMessage||'这条没有存片子'):'看片暂未开启'}</p>}
        {error&&<p className="failure" role="status">这会儿放不了，过会儿再点</p>}
        <div className="rail">{stats(true)}{shareUrl&&<button type="button" onClick={()=>void copyShare()}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>
          <span>复制链接</span>
        </button>}</div>
        <div className="foot"><div className="who">{who}</div><p className="desc">{description}</p>
          <div className="mini">昨天涨了 <b>{yesterday}</b> · 总播放 {num(film.plays)} · {numbersButton}</div></div>
      </div>
      <aside className="panel">
        <div className="who">{who}</div><p className="desc">{description}</p>
        {hasAd?<AdWatchNumbers film={film}/>:<><div className="big"><b>{yesterday}</b><span>昨天涨的播放</span></div>
        <div className="plays">总播放 {num(film.plays)}</div>
        <div className="stats">{stats(false)}</div>
        <div className="rate">看完的人 {typeof fullPlayRate==='number'?Math.round(fullPlayRate*100)+'%':'—'} · 平均看 {typeof avgPlayTimeSec==='number'?num(avgPlayTimeSec)+' 秒':'—'}</div></>}
        <div className="share-line">
          {shareUrl?<><code className="share-url">{shareUrl}</code><button type="button" onClick={()=>void copyShare()}>复制链接</button></>:
            <code>{shareMessage||'分享链接下次拿数据时带回来'}</code>}
        </div>
        <div className="acts">{onRewrite?<button type="button" onClick={onRewrite}>仿写这条</button>:!film.canRewrite&&<span>{film.noCopyMessage||'这条没有保存仿写底稿'}</span>}{numbersButton}</div>
      </aside>
      </div>
      {toast&&<div className="share-toast" role="status">{toast}</div>}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
