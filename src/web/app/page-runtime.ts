import { clockParts,dateText,invalidateSession } from "../lib/api";
import { beginButtonFeedback } from "../features/motion/motion-feedback";
export function startClock(c:any) {
  const sync=()=>{
    clearInterval(c._clock);
    if(document.hidden)return;
    c.onChange();
    c._clock=setInterval(()=>c.onChange(),1000);
  };
  c._clockVisibility=sync;
  document.addEventListener('visibilitychange',sync);
  sync();
  if(matchMedia("(prefers-reduced-motion: reduce)").matches){c.setState({p:1});return;}
  const at=performance.now(),tick=()=>{const p=Math.min(1,(performance.now()-at)/1400);c.setState({p});if(p<1)c._raf=requestAnimationFrame(tick);};
  c._raf=requestAnimationFrame(tick);
}
export function stopClock(c:any){document.removeEventListener('visibilitychange',c._clockVisibility);clearInterval(c._clock);cancelAnimationFrame(c._raf);clearTimeout(c._toastT);}
export const clockValues=()=>({clock:clockParts(new Date()).join(":"),dateText:dateText(new Date())});
export async function uiAction(c:any,work:()=>Promise<unknown>) {
  if(c.working)return;const finish=beginButtonFeedback();let succeeded=false;c.working=true;c.onChange();
  try{await work();succeeded=true;}catch(e){if((e as any).status===401){await invalidateSession();c.onLogout();}else {const message=(e as Error).message;c.say(message&&/[\u3400-\u9fff]/.test(message)?message:"暂时没办好，过一会儿再试");}}
  finally{c.working=false;c.onChange();finish(succeeded);}
}
