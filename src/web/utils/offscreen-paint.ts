import {useLayoutEffect,useRef,type RefObject} from 'react';
import '../styles/motion/offscreen-paint.css';

// Pausing CSS loops alone retains the layers for their paused transforms. Keep
// exact layout/overflow, but release paint/compositor work outside a warm margin.
// Data rows can also skip layout with a measured placeholder; visible content
// never has containment that could clip its original shadows/tilt.
export function useOffscreenPaint(root:RefObject<HTMLElement>,selector:string,layoutSelector?:string){
  const observer=useRef<IntersectionObserver>(),nodes=useRef(new Set<HTMLElement>());
  const held=useRef(new Map<HTMLElement,Set<Animation>>());
  const resize=useRef<ResizeObserver>(),mutation=useRef<MutationObserver>(),sizes=useRef(new Map<HTMLElement,number>());
  useLayoutEffect(()=>{
    if(typeof IntersectionObserver==='undefined')return;
    let searching=false,sizing=false,focusFrame=0,sizeFrame=0,settleFrame=0,dirtyFrame=0,dirtySettle=0;
    const dirty=new Set<HTMLElement>();
    if(layoutSelector&&typeof ResizeObserver!=='undefined'&&CSS.supports('content-visibility','hidden'))resize.current=new ResizeObserver(entries=>{
      // Native content-box sizes, delivered together after layout. Never use a
      // guessed row height (wrapped titles/mobile/fonts can change it).
      for(const entry of entries){
        const node=entry.target as HTMLElement,size=entry.contentBoxSize[0]?.blockSize??entry.contentRect.height;
        if(!Number.isFinite(size)||size<=0)continue;
        if(sizes.current.get(node)===size)continue;
        sizes.current.set(node,size);node.style.setProperty('--motion-block-size',size+'px');node.dataset.motionLayout='true';
      }
    });
    const reobserve=()=>{for(const node of nodes.current){observer.current?.unobserve(node);observer.current?.observe(node);}};
    if(resize.current&&layoutSelector)mutation.current=new MutationObserver(records=>{
      for(const record of records){
        const target=record.target instanceof Element?record.target:record.target.parentElement;
        // These overlays are absolute, with a stable accessible final value
        // underneath; adding/removing one cannot change a row's intrinsic box.
        const overlay='.pm-count-live,.vd-head-track,.vd-tag-ring';
        if(!target||target.closest(overlay))continue;
        const changed=[...record.addedNodes,...record.removedNodes];
        if(changed.length&&changed.every(node=>node instanceof Element&&node.matches(overlay)))continue;
        // The data cover's pending and loaded faces share the same 44px, 9:16
        // box. Replacing that face cannot resize a row; unhiding it here forced
        // another layout/observer pass for every cover just outside the margin.
        const coverFace='img.vd-cover-arrived,.vd-cover-glass.vd-cover-pending';
        if(target.closest('.vd-watch-cover'))continue;
        if(target.matches('.data-page .rows > .row:not(.h,.vd-placeholder)')&&changed.length&&changed.every(node=>node instanceof Element&&node.matches(coverFace)))continue;
        if(record.type==='attributes'&&target.matches('img.vd-cover-arrived')&&target.parentElement?.matches('.data-page .rows > .row:not(.h,.vd-placeholder)'))continue;
        const row=target.closest<HTMLElement>(layoutSelector);
        if(!row||!nodes.current.has(row)||row.dataset.motionOffscreen!=='true')continue;
        dirty.add(row);delete row.dataset.motionOffscreen;
      }
      if(!dirty.size)return;
      cancelAnimationFrame(dirtyFrame);cancelAnimationFrame(dirtySettle);
      dirtyFrame=requestAnimationFrame(()=>{dirtySettle=requestAnimationFrame(()=>{
        const changed=[...dirty];dirty.clear();for(const row of changed)if(nodes.current.has(row)){observer.current?.unobserve(row);observer.current?.observe(row);}
      });});
    });
    const fit=()=>{
      if(!layoutSelector)return;
      sizing=true;for(const node of sizes.current.keys())delete node.dataset.motionOffscreen;
      cancelAnimationFrame(sizeFrame);cancelAnimationFrame(settleFrame);
      // Give ResizeObserver the visible, responsive content boxes before hiding
      // again. Scrolling alone never measures or writes the intrinsic size.
      sizeFrame=requestAnimationFrame(()=>{settleFrame=requestAnimationFrame(()=>{sizing=false;reobserve();});});
    };
    observer.current=new IntersectionObserver(entries=>{
      // Read before writing. Only hero loops lack their own loop gate; finite
      // reveals keep finishing offscreen, so a fast scroll never reveals a blank card.
      const batch=entries.map(entry=>{
        const node=entry.target as HTMLElement;
        return {entry,node,loops:!entry.isIntersecting&&node.matches('.hero')?node.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations===Infinity&&a.playState==='running'):[]};
      });
      for(const {entry,node,loops} of batch){
        if(searching||sizing||dirty.has(node)||entry.isIntersecting){
          for(const animation of held.current.get(node)||[])if(animation.playState==='paused')animation.play();
          held.current.delete(node);
        }else if(loops.length){const paused=held.current.get(node)||new Set<Animation>();for(const animation of loops){animation.pause();paused.add(animation);}held.current.set(node,paused);}
        if(searching||sizing||dirty.has(node)||entry.isIntersecting)delete node.dataset.motionOffscreen;
        else node.dataset.motionOffscreen='true';
      }
    },{rootMargin:'240px'});
    // Native find must still see the whole list. Escape restores viewport gating.
    const find=(event:KeyboardEvent)=>{
      if((event.ctrlKey||event.metaKey)&&['f','g'].includes(event.key.toLowerCase())){searching=true;for(const node of nodes.current)delete node.dataset.motionOffscreen;}
      else if(event.key==='Escape'&&searching){searching=false;reobserve();}
      else if(event.key==='Tab'&&!searching){
        // Native tab order must include offscreen actions. Reveal for the default
        // focus action, then observe again after the browser has scrolled to it.
        for(const node of nodes.current)delete node.dataset.motionOffscreen;
        cancelAnimationFrame(focusFrame);focusFrame=requestAnimationFrame(reobserve);
      }
    };
    document.addEventListener('keydown',find);
    if(layoutSelector){window.addEventListener('resize',fit);document.fonts?.addEventListener('loadingdone',fit);}
    return()=>{cancelAnimationFrame(focusFrame);cancelAnimationFrame(sizeFrame);cancelAnimationFrame(settleFrame);cancelAnimationFrame(dirtyFrame);cancelAnimationFrame(dirtySettle);mutation.current?.disconnect();dirty.clear();window.removeEventListener('resize',fit);document.fonts?.removeEventListener('loadingdone',fit);document.removeEventListener('keydown',find);observer.current?.disconnect();resize.current?.disconnect();for(const node of nodes.current){delete node.dataset.motionOffscreen;delete node.dataset.motionLayout;node.style.removeProperty('--motion-block-size');}sizes.current.clear();nodes.current.clear();for(const animations of held.current.values())for(const animation of animations)if(animation.playState==='paused')animation.play();held.current.clear();};
  },[]);
  useLayoutEffect(()=>{
    const host=root.current;if(!host||!observer.current)return;
    mutation.current?.observe(host,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['src']});
    for(const node of host.querySelectorAll<HTMLElement>(selector))if(!nodes.current.has(node)){nodes.current.add(node);if(layoutSelector&&node.matches(layoutSelector))resize.current?.observe(node);observer.current.observe(node);}
    for(const node of nodes.current)if(!host.contains(node)){observer.current.unobserve(node);resize.current?.unobserve(node);sizes.current.delete(node);nodes.current.delete(node);delete node.dataset.motionOffscreen;delete node.dataset.motionLayout;node.style.removeProperty('--motion-block-size');held.current.delete(node);}
  });
}
