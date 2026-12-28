import {useEffect,useRef,useState,type ImgHTMLAttributes} from 'react';
import {privateMedia,peekPrivateMedia} from '../lib/api';
import {observeCover,coverPriority,releaseCover} from '../features/publish/cover-queue';
const blank='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
// A placeholder far off screen holds its loading wash (cover-breathe) until it nears the view.
// Chromium cannot run the animation of an unpainted element on the compositor, so each such
// placeholder ticked style, paint properties and the whole layer tree on the main thread every
// frame (about 80 of them in a 100-row publish sheet). When it nears the view the wash resumes
// in the phase it would have had, so a placeholder that scrolls in looks the same as before.
// (Not via getAnimations(): it walks every animation in the document, seconds for a long sheet.)
const WAITING='data-cover-waiting',WASH_MS=1800;
// Server-side renders (tests) have no document or animation clock; the wash only runs in a browser.
const frameTime=()=>typeof document==='undefined'?0:Number(document.timeline?.currentTime??performance.now());
// Writes are batched, never between reads: each mount effect and each cover coming into view reads
// that cover's box (observeCover, coverPriority), and a write in between forced a layout per cover.
// Holds go after the mount's effects; resumes go at the start of the next frame, which is when an
// intersection callback's write would first show anyway.
const pendingHolds=new Set<Element>(),pendingResumes=new Map<Element,number>();
let resumeFrame=0;
function holdWash(target:Element){
  if(!pendingHolds.size)queueMicrotask(()=>{for(const el of pendingHolds)el.setAttribute(WAITING,'');pendingHolds.clear();});
  pendingHolds.add(target);
}
function resumeWash(target:Element,origin:number){
  pendingHolds.delete(target);pendingResumes.set(target,origin);
  resumeFrame||=requestAnimationFrame(()=>{
    resumeFrame=0;
    const now=frameTime();
    for(const [el,start] of pendingResumes){
      // A negative delay starts the wash in the phase it would have reached breathing since `start`.
      const style=(el as HTMLElement).style;
      if(style)style.animationDelay=-((now-start)%WASH_MS)+'ms';
      el.removeAttribute(WAITING);
    }
    pendingResumes.clear();
  });
}
function dropWash(target:Element){pendingHolds.delete(target);pendingResumes.delete(target);target.removeAttribute(WAITING);const style=(target as HTMLElement).style;if(style)style.animationDelay='';}
// Placeholders rendered in the same frame used to breathe in step, from the moment the first of them
// really started: for a composited wash that is when the compositor first drew it, which for a long
// sheet comes well after the render. Keyed by the render frame; a held one takes its batch's start.
const batchStarts=new Map<number,number>();
function noteBatchStart(rendered:number,time:number){
  if(batchStarts.has(rendered))return;
  batchStarts.set(rendered,time);
  if(batchStarts.size>64)batchStarts.delete(batchStarts.keys().next().value!);
}
/** `washStart` (CoverImage) gives when the placeholder's wash first started; it is the phase origin. */
export function useCover(source:string|undefined,element:React.RefObject<Element>,targetKey?:unknown,washStart?:()=>number|undefined){
  const [image,setImage]=useState<{source:string;url:string}>();
  useEffect(()=>{
    if(!source||!element.current)return;
    let live=true;
    const target=element.current;
    const load=()=>{void privateMedia(source,true,()=>coverPriority(target)).then(async url=>{
      const decoded=new Image();decoded.src=url;await decoded.decode();if(live)setImage({source,url});
    }).catch(()=>{if(live)setImage({source,url:''});});};
    const cached=peekPrivateMedia(source);
    if(cached)load();
    let begun=false,held=false,resumed=false,frame=0,firstFrame=frameTime();
    const near=()=>{begun=true;if(held){held=false;resumed=true;resumeWash(target,washStart?.()??firstFrame);}if(!cached)load();};
    // A cover already asked for elsewhere joins that load now; its placeholder still waits for the view.
    const stop=cached&&!washStart?()=>{}:observeCover(target,near);
    // Not near on the first look: the cover is outside the 300px margin and waits. If it was held
    // before its wash ever started, the wash would have started with the next frame, as its siblings did.
    if(washStart&&!begun){held=true;holdWash(target);frame=requestAnimationFrame(time=>{firstFrame=time;});}
    return()=>{live=false;stop();cancelAnimationFrame(frame);if(held||resumed)dropWash(target);releaseCover(target);};
  },[source,element,targetKey]);
  return image&&image.source===source?image.url:source&&/^(data:|blob:)/.test(source)?source:undefined;
}
/** Keeps the existing image's layout, handlers, loading wash and fallback. */
export function CoverImage({src,onError,onAnimationStart,...props}:ImgHTMLAttributes<HTMLImageElement>){
  // The frame this placeholder was rendered in (its batch).
  const ref=useRef<HTMLImageElement>(null),rendered=useRef(0),washSource=useRef<string>();
  if(washSource.current!==src){washSource.current=src;rendered.current=frameTime();}
  const url=useCover(src,ref,undefined,()=>batchStarts.get(rendered.current));
  const started=(event:React.AnimationEvent<HTMLImageElement>)=>{
    // The batch's first natural start (a resumed wash carries its own delay). The event arrives a
    // few frames after a composited wash really started, so read the real start once per batch:
    // getAnimations() walks every animation in the document (~4 ms), too slow to do per row.
    if(event.animationName==='cover-breathe'&&!event.currentTarget.style.animationDelay&&!batchStarts.has(rendered.current)){
      const wash=event.currentTarget.getAnimations().find(a=>(a as CSSAnimation).animationName==='cover-breathe');
      const start=Number(wash?.startTime);
      noteBatchStart(rendered.current,Number.isFinite(start)?start:frameTime());
    }
    onAnimationStart?.(event);
  };
  useEffect(()=>{if(url==='')onError?.({currentTarget:ref.current,target:ref.current} as any);},[url]);
  const pending=url===undefined;
  // The native img role plus the pending aria-label already exposes loading.
  // Toggling an explicit role invalidates body :has([role=dialog]) selectors
  // across the sheet on every late cover, even though it is never a dialog.
  return <img {...props} ref={ref} src={url||blank} onError={onError} onAnimationStart={started} className={pending?[props.className,'cover-placeholder'].filter(Boolean).join(' '):props.className} role={props.role} aria-label={pending?'封面加载中':props['aria-label']} data-cover-pending={pending?'true':undefined} data-cover-source={src}/>;
}
