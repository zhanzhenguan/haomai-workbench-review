import {useLayoutEffect,useRef} from 'react';
import '../../styles/motion/segment-slider.css';

export function useSegmentSliders(root: {current: HTMLElement|null}, selector: string) {
  const positions=useRef(new WeakMap<HTMLElement,{x:number;width:number;motion?:Animation}>());
  useLayoutEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const settle=()=>{
      if(document.hidden||media.matches)root.current?.querySelectorAll<HTMLElement>('.seg-thumb').forEach(thumb=>positions.current.get(thumb)?.motion?.cancel());
    };
    media.addEventListener('change',settle);document.addEventListener('visibilitychange',settle);
    return()=>{media.removeEventListener('change',settle);document.removeEventListener('visibilitychange',settle);};
  },[root]);
  useLayoutEffect(()=>{
    const container=root.current;
    if(!container)return;
    const sliders=[...container.querySelectorAll<HTMLElement>(selector)];
    const place=(segment:HTMLElement, animate:boolean)=>{
      const thumb=segment.querySelector<HTMLElement>('.seg-thumb');
      const selected=segment.querySelector<HTMLElement>('button[aria-pressed="true"],button.on');
      if(!thumb||!selected||!selected.offsetWidth)return;
      const next={x:selected.offsetLeft,width:selected.offsetWidth};
      const before=positions.current.get(thumb);
      if(before?.x===next.x&&before.width===next.width)return;
      const x=before?thumb.getBoundingClientRect().left-segment.getBoundingClientRect().left-segment.clientLeft:next.x;
      const width=before?thumb.getBoundingClientRect().width:next.width;
      before?.motion?.cancel();
      thumb.style.top=selected.offsetTop+'px';
      thumb.style.height=selected.offsetHeight+'px';
      thumb.style.width=next.width+'px';
      thumb.style.transform='translateX('+next.x+'px)';
      thumb.dataset.placed='true';
      const motion=before&&animate&&!document.hidden&&!matchMedia('(prefers-reduced-motion: reduce)').matches
        ?thumb.animate([{transform:'translateX('+x+'px) scaleX('+width/next.width+')'},{transform:thumb.style.transform}],{duration:500,easing:'cubic-bezier(.16,1,.3,1)'})
        :undefined;
      positions.current.set(thumb,{...next,motion});
    };
    sliders.forEach(s=>place(s,true));
    const resize=new ResizeObserver(()=>sliders.forEach(s=>place(s,false)));
    sliders.forEach(s=>{resize.observe(s);s.querySelectorAll('button').forEach(b=>resize.observe(b));});
    return()=>resize.disconnect();
  });
}
