import {useLayoutEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';

const completionStrategy='idle' as 'idle'|'growing';
// Additive mounting; browser find, printing and keyboard traversal finish it.
export function useProgressiveRows<T>(items:T[]|undefined,active=true,initial=24,canComplete=true):T[]{
  const rows=items||[];
  const ids=active?rows.map((r:any)=>r.id??r.label??''):[];
  const key=active?ids.join('\u0001'):'inactive';
  const [progress,setProgress]=useState(initial);
  const committed=useRef<{key:string;ids:unknown[]}>({key:'',ids:[]});
  let count=Math.max(initial,progress);
  if(active&&committed.current.key!==key&&committed.current.ids.length){
    // A prepend or reorder must not push an already mounted row beyond the
    // prefix and lose its DOM/focus. Extend the prefix before this commit.
    const previous=new Set(committed.current.ids);let needed=count;
    ids.forEach((id,index)=>{if(previous.has(id))needed=Math.max(needed,index+1);});
    if(needed>count){count=needed;setProgress(value=>Math.max(value,needed));}
  }
  useLayoutEffect(()=>{committed.current={key,ids:active?ids.slice(0,count):[]};});
  useLayoutEffect(()=>{
    if(!active||count>=rows.length)return;
    let frame=0,timer:ReturnType<typeof setTimeout>|undefined,idle:number|undefined,live=true;
    const finish=()=>{if(live)flushSync(()=>setProgress(value=>Math.max(value,rows.length)));};
    const keydown=(e:KeyboardEvent)=>{if(e.key==='Tab'||(e.ctrlKey||e.metaKey)&&['f','g','p'].includes(e.key.toLowerCase()))finish();};
    document.addEventListener('keydown',keydown,true);window.addEventListener('beforeprint',finish);
    const append=()=>{if(live)setProgress(value=>Math.max(value,completionStrategy==='growing'?Math.min(rows.length,count*2):rows.length));};
    // Let the first screen paint and its loading/input work have a quiet turn.
    // One idle completion avoids repeatedly laying out an ever larger prefix.
    const schedule=()=>{frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(()=>{
      timer=setTimeout(()=>{
        if(!live)return;
        if(typeof window.requestIdleCallback==='function')idle=window.requestIdleCallback(append,{timeout:250});
        else append();
      },count===initial?250:0);
    });});};
    // A failed/slow optional board must never hold the film list indefinitely.
    if(canComplete)schedule();else timer=setTimeout(schedule,2000);
    return()=>{live=false;cancelAnimationFrame(frame);clearTimeout(timer);if(idle!==undefined&&typeof window.cancelIdleCallback==='function')window.cancelIdleCallback(idle);document.removeEventListener('keydown',keydown,true);window.removeEventListener('beforeprint',finish);};
  },[key,count,active,rows.length,canComplete]);
  if(!active)return rows;
  return rows.slice(0,count);
}
