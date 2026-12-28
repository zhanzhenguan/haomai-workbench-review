import {useEffect,useLayoutEffect,useRef,useState,type SyntheticEvent} from 'react';
import {CoverImage,useCover} from '../../components/CoverImage';
import {ManagedVideo} from '../make/ManagedVideo';
import {IntroPreviewVideo} from '../intro/IntroPreviewVideo';
import type {Intro} from '../../../shared/intro';
import {copyText} from '../../utils/api';
import {introDuration} from '../../utils/intro-api';
import '../../styles/workspace/intro-library.css';

export function WorkspacePreviewTitle({title,canCopy}:{title:string;canCopy:boolean}){
  const [feedback,setFeedback]=useState('');
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(''),1800);
    return ()=>clearTimeout(timer);
  },[feedback]);
  const copy=async()=>{
    try{await copyText(title);setFeedback('已复制');}
    catch{setFeedback('复制失败');}
  };
  if(!canCopy)return <h2 title={title}>{title}</h2>;
  return <div style={{display:'flex',alignItems:'baseline',gap:8}}>
    <h2 title={title} style={{minWidth:0,overflowWrap:'anywhere'}}>{title}</h2>
    <button className="link sm" type="button" aria-live="polite" style={{flexShrink:0}} onClick={()=>void copy()}>{feedback||'复制'}</button>
  </div>;
}

export function WorkspacePreviewSpeed({rate,onChange}:{rate:number;onChange:(rate:number)=>void}){
  const speeds=[{rate:1,label:'还原'},{rate:2,label:'2 倍'},{rate:4,label:'4 倍'}];
  return <div className="mini review-preview-speed" role="group" aria-label="播放倍速">
    {speeds.map(speed=><button key={speed.rate} type="button" className={rate===speed.rate?'on':''}
      aria-pressed={rate===speed.rate} onClick={()=>onChange(speed.rate)}>{speed.label}</button>)}
  </div>;
}

function PreviewSegments({intro,filmDuration,film,onChange}:{intro:Intro;filmDuration?:string;film:boolean;onChange:(film:boolean)=>void}){
  const openingSeconds=Math.max(1,intro.durationMs/1000);
  const duration=filmDuration?.match(/^(\d+):(\d{2})$/);
  const filmSeconds=duration ? Number(duration[1])*60+Number(duration[2]) : 0;
  const columns=`minmax(min(58px,45%),${openingSeconds}fr) minmax(min(58px,45%),${filmSeconds||openingSeconds}fr)`;
  return <div className="intro-timeline" role="group" aria-label="播放分段" style={{gridTemplateColumns:columns}}>
    <button type="button" className={!film?'on':''} aria-pressed={!film} onClick={()=>onChange(false)}>开头 {introDuration(intro.durationMs)}</button>
    <button type="button" className={film?'on':''} aria-pressed={film} onClick={()=>onChange(true)}>成片 {filmDuration}</button>
  </div>;
}

// Media errors do not expose the HTTP status to <video>. Renew once for any
// playback failure, covering expired CDN/COS signatures without a HEAD request.
export function WorkspacePreview({source,poster,renew,message,intro,filmDuration,rate,onRateChange}:{
  source?:string;poster?:string;renew?:()=>Promise<string>;message?:string;intro?:Intro|null;filmDuration?:string;
  rate?:number;onRateChange?:(rate:number)=>void;
}){
  const retried=useRef(false),busy=useRef(false);
  const video=useRef<HTMLVideoElement>(null),cover=useCover(poster,video,!!source);
  const introVideo=useRef<HTMLVideoElement>(null);
  const [failed,setFailed]=useState(false);
  const [film,setFilm]=useState(false);
  const introPlaying=!!intro&&!film;
  useLayoutEffect(()=>{
    const player=introPlaying?introVideo.current:video.current;
    if(!player||rate===undefined)return;
    player.defaultPlaybackRate=rate;
    player.playbackRate=rate;
  },[rate,introPlaying,source]);
  const syncRate=onRateChange && ((event:SyntheticEvent<HTMLVideoElement>)=>onRateChange(event.currentTarget.playbackRate));
  const recover=async()=>{
    if(busy.current)return;
    if(retried.current||!renew){setFailed(true);return;}
    retried.current=true;busy.current=true;
    try{const next=await renew();if(!next||next===source)setFailed(true);}catch{setFailed(true);}finally{busy.current=false;}
  };
  const note=failed?'这会儿放不了，过会儿再点':message||'';
  // Cover, player and note share one frame, so a waiting cover cannot take the details column.
  return <>
    <div className="pv-media">
      {introPlaying?<IntroPreviewVideo ref={introVideo} key={intro.id} src={intro.url||undefined} poster={intro.coverUrl||undefined} controls autoPlay playsInline onRateChange={syncRate} onEnded={()=>setFilm(true)}/>:source?<ManagedVideo ref={video} src={source} poster={cover} controls autoPlay playsInline onRateChange={syncRate} onError={()=>void recover()}/>:<CoverImage src={poster} alt="片子封面"/>}
      {note&&<p role="status">{note}</p>}
    </div>
    {intro&&<PreviewSegments intro={intro} filmDuration={filmDuration} film={film} onChange={setFilm}/>}
  </>;
}
