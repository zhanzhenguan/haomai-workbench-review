import {useCallback,useEffect,useRef,type RefObject} from 'react';
import {currentMotion,useMotionPreference} from '../features/motion/motion-preference';

export type CanvasFrame={ctx:CanvasRenderingContext2D;width:number;height:number;time:number;dt:number;reduced:boolean;systemReduced:boolean};
export const clamp=(n:number,min=0,max=1)=>Math.max(min,Math.min(max,n));
export const easeOut=(t:number)=>1-(1-clamp(t))**3;
export const smooth=(t:number)=>{const k=clamp(t);return k*k*(3-2*k);};
export const mix=(a:number,b:number,t:number)=>a+(b-a)*t;

// The clock only advances while the canvas is visible, so resuming never jumps the animation.
export function useDataCanvas(ref:RefObject<HTMLCanvasElement>,shown:boolean,live:boolean,draw:(frame:CanvasFrame)=>boolean|void){
  const mode=useMotionPreference();
  const current=useRef({live,draw});
  current.current={live,draw};
  const refresh=useRef<()=>void>();
  const invalidate=useCallback(()=>refresh.current?.(),[]);
  useEffect(()=>{
    const canvas=ref.current,ctx=canvas?.getContext('2d');
    if(!canvas||!ctx||!shown)return;
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    let visible=false,width=0,height=0,raf=0,time=0,last=0,next=0,feedback=false;
    const drawable=()=>visible&&!document.hidden&&width>0&&height>0;
    const still=()=>media.matches||currentMotion()==='low';
    const animating=()=>drawable()&&!media.matches&&(still()?feedback:current.current.live);
    // A static canvas may still request frames for a finite change in its data.
    const paint=(dt:number)=>{feedback=current.current.draw({ctx,width,height,time,dt,reduced:still(),systemReduced:media.matches})===true;};
    const step=(now:number)=>{
      raf=0;
      if(!animating())return;
      if(now>=next-.5){
        const dt=last?Math.min(.05,(now-last)/1000):0;
        time+=dt*1000;last=now;next=Math.max(next+1000/60,now);
        paint(dt);
      }
      if(animating())raf=requestAnimationFrame(step);
      else last=next=0;
    };
    const stop=()=>{cancelAnimationFrame(raf);raf=last=next=0;};
    const sync=()=>{
      if(!animating())stop();
      if(!drawable())return;
      if(!raf){paint(0);if(animating())raf=requestAnimationFrame(step);}
    };
    const fit=()=>{
      const rect=canvas.getBoundingClientRect(),ratio=Math.min(window.devicePixelRatio||1,2);
      const w=rect.width,h=rect.height,pw=Math.max(1,Math.round(w*ratio)),ph=Math.max(1,Math.round(h*ratio));
      if(w!==width||h!==height||canvas.width!==pw||canvas.height!==ph){
        width=w;height=h;canvas.width=pw;canvas.height=ph;
        ctx.setTransform(pw/Math.max(1,w),0,0,ph/Math.max(1,h),0,0);
        if(drawable())paint(0);
      }
      sync();
    };
    refresh.current=sync;
    const io=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
    const ro=new ResizeObserver(fit);
    io.observe(canvas);ro.observe(canvas);fit();
    document.addEventListener('visibilitychange',sync);
    window.addEventListener('resize',fit);
    media.addEventListener('change',sync);
    return()=>{refresh.current=undefined;stop();io.disconnect();ro.disconnect();document.removeEventListener('visibilitychange',sync);window.removeEventListener('resize',fit);media.removeEventListener('change',sync);};
  },[ref,shown]);
  useEffect(()=>{invalidate();},[invalidate,live,mode]);
  return invalidate;
}
