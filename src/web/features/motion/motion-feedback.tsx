import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';

// The clicked control is captured only for this event turn. Polls and background
// refreshes must never borrow an old button or show a completion notification.
type Waiting = {id: number; root: Element; button: HTMLButtonElement; label: string; color: string; font: string; visible: boolean};
const waiting = new Map<HTMLButtonElement, Waiting>(), listeners = new Set<()=>void>();
let serial = 0, version = 0, trigger: HTMLButtonElement | undefined, toastTone = 'success';
let completion: {root: Element; text: string; id: number} | undefined, completionTimer: ReturnType<typeof setTimeout>;
const emit = () => {version++; for (const listener of listeners) listener();};
const subscribe = (listener: ()=>void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
const snapshot = () => version;
const restore = (element: Element, name: string, value: string | null) => {if (value === null) element.removeAttribute(name); else element.setAttribute(name, value);};

// A fixed portal must obey the visibility of the control it represents, even
// when an ancestor is hidden or the original control is replaced mid-action.
function canPaint(button: HTMLButtonElement, root: Element) {
  if (!root.isConnected || !button.isConnected || !root.contains(button)) return false;
  const rect=button.getBoundingClientRect();
  if (!button.getClientRects().length || rect.width<=0 || rect.height<=0 || rect.bottom<=0 || rect.right<=0 || rect.top>=innerHeight || rect.left>=innerWidth) return false;
  for (let node: Element|null=button;node;node=node.parentElement) {
    const style=getComputedStyle(node);
    if (style.display==='none' || style.visibility!=='visible' || Number(style.opacity)===0 || style.contentVisibility==='hidden') return false;
  }
  return true;
}

export function waitingLabel(text: string) {
  if (/导入/.test(text)) return '正在导入…';
  if (/仿写|改写|写.*篇|出稿/.test(text)) return '正在写…';
  if (/提交|交给剪辑/.test(text)) return '正在提交…';
  if (/导出|Word/.test(text)) return '正在导出…';
  if (/提取|听写|识别/.test(text)) return '正在提取…';
  if (/保存|存好|存下|存上/.test(text)) return '正在保存…';
  if (/打开|A2E|文件夹|看.*页面/.test(text)) return '正在打开…';
  if (/登录|进去/.test(text)) return '正在登录…';
  if (/发出|发布/.test(text)) return '正在发布…';
  return '正在处理…';
}

/** Pair with the existing action's finally; does not alter or retry the action. */
export function beginButtonFeedback(button = trigger) {
  // This action paints its own PageBars/PageCheck and durable result. A second
  // fixed portal inside the moving dialog would cover the dialog heading.
  if(button?.dataset.feedbackResult==='inline')return (_success=true)=>{};
  if (!button || !button.isConnected || waiting.has(button)) return (_success = true) => {};
  const root = button.closest('.hb');
  if (!root || !canPaint(button,root)) return (_success = true) => {};
  const text = button.textContent?.trim() || button.getAttribute('aria-label') || '';
  const style = getComputedStyle(button), saved = new Map(['aria-busy','aria-disabled','aria-description','data-busy'].map(name=>[name,button.getAttribute(name)]));
  const size = {inlineSize: button.style.inlineSize, blockSize: button.style.blockSize};
  const width = style.width, height = style.height;
  const fullLabel = button.dataset.waitLabel || waitingLabel(text), context=document.createElement('canvas').getContext('2d');
  if(context) context.font=style.font;
  // Tiny text buttons keep their existing font and size; the full action stays
  // available to assistive technology instead of overflowing a neighbour.
  const label=context&&context.measureText(fullLabel).width+21>parseFloat(width)-4?'正在…':fullLabel;
  const entry: Waiting = {id: ++serial, root, button, label, color: style.color, font: style.font, visible: false};
  waiting.set(button, entry);
  button.setAttribute('data-busy','pending'); button.setAttribute('aria-busy','true'); button.setAttribute('aria-disabled','true');button.setAttribute('aria-description',fullLabel);
  // Freeze the existing border box; the overlay is absolutely positioned and
  // the real React-owned label stays in the flow, including during rerenders.
  button.style.inlineSize = width; button.style.blockSize = height;
  const timer = setTimeout(()=>{if (waiting.get(button)!==entry || !canPaint(button,root)) return; entry.visible=true; button.setAttribute('data-busy','visible'); emit();},300);
  let finished = false;
  return (success = true) => {
    if (finished) return; finished=true; clearTimeout(timer); waiting.delete(button);
    for (const [name,value] of saved) restore(button,name,value);
    button.style.inlineSize=size.inlineSize; button.style.blockSize=size.blockSize;
    toastTone=success?'success':'error'; emit();
    if (success && button.dataset.feedbackResult!=='inline' && entry.visible && root?.isConnected) requestAnimationFrame(()=>{
      // Existing action messages have priority; keep their exact wording.
      if (!root.isConnected || document.querySelector('.hb .toast[role="status"]')) return;
      completion={root,text:text+' · 好了',id:++serial}; clearTimeout(completionTimer); emit();
      completionTimer=setTimeout(()=>{completion=undefined;emit();},2600);
    });
  };
}

export async function buttonFeedback<T>(work: ()=>Promise<T>) {
  const finish=beginButtonFeedback();
  try {const value=await work();finish();return value;} catch(error){finish(false);throw error;}
}

// One measured underline per bar. Scale a one-pixel line instead of animating
// width/left, so no sibling can move. Resize, fonts and route changes remeasure.
export function useSlidingIndicators() {
  useEffect(()=>{
    let frame=0;
    const observed = new Set<Element>(), positions = new Map<string,string>(), toastText = new WeakMap<Element,string>();
    const schedule=()=>{if (!frame) frame=requestAnimationFrame(update);};
    const sizes=new ResizeObserver(schedule);
    const update=()=>{
      frame=0;
      const measurements=[] as {bar:HTMLElement;on:HTMLElement|null;signature:string;fresh:boolean;x:number;w:number}[];
      for (const bar of document.querySelectorAll<HTMLElement>('.hb .nav,.hb .tabs')) {
        if (!observed.has(bar)) {observed.add(bar);sizes.observe(bar);}
        const on=bar.querySelector<HTMLElement>(':scope > button.on,:scope > a.on,:scope > [aria-selected="true"]');
        const signature=[...bar.children].map(child=>child.textContent?.replace(/\d+/g,'')).join('|');
        const fresh=!bar.hasAttribute('data-motion-nav');
        measurements.push({bar,on,signature,fresh,x:on?.offsetLeft||0,w:on?.offsetWidth||0});
      }
      // Read all bars before invalidating styles on any of them.
      for (const {bar,on,signature,fresh,x,w} of measurements) {
        if (!on) {if(!fresh)bar.removeAttribute('data-motion-nav');continue;}
        if(fresh)bar.setAttribute('data-motion-nav','');
        const value='translateX('+x+'px) scaleX('+w+')';
        if (fresh && positions.has(signature)) {
          bar.style.setProperty('--motion-indicator',positions.get(signature)!);
          void getComputedStyle(bar,'::after').transform;
        }
        if (bar.style.getPropertyValue('--motion-indicator')!==value) bar.style.setProperty('--motion-indicator',value);
        positions.set(signature,value);sizes.observe(on);
      }
      for (const toast of document.querySelectorAll<HTMLElement>('.hb .toast[role="status"]')) {
        if (toastText.get(toast)!==toast.textContent) {
          toast.dataset.motionTone=toastTone;toastText.set(toast,toast.textContent||'');
          // say() reuses this node. Restart its entrance, icon, countdown and
          // exit together rather than inheriting the previous message's age.
          // A finished entrance without fill is no longer in getAnimations().
          const savedAnimation=toast.style.animation;
          toast.style.animation='none';void getComputedStyle(toast).animationName;
          toast.style.animation=savedAnimation;
          for (const animation of toast.getAnimations({subtree:true})) {animation.cancel();animation.play();}
        }
      }
      for (const element of observed) if (!element.isConnected) {sizes.unobserve(element);observed.delete(element);}
    };
    const indicatorScope='.nav,.tabs,.toast[role="status"]';
    const scrollChanged=(event:Event)=>{
      const target=event.target;
      // The indicator comes from offsetLeft/offsetWidth, which scrolling never changes, and a bar
      // that scrolls carries its indicator along. Only a bar's own scroll is worth a look: measuring
      // every bar on each page, list or publish-form scroll forced a layout per frame while scrolling.
      if(!(target instanceof Element)||!target.closest(indicatorScope))return;
      schedule();
    };
    const changes=new MutationObserver(records=>{
      // Card flights and idle cover preparation change classes every switch.
      // They cannot move a navigation indicator; avoid measuring the whole
      // page for those mutations. ResizeObserver still handles real resizing.
      if(records.some(record=>{
        const target=record.target instanceof Element?record.target:record.target.parentElement;
        if(target?.closest(indicatorScope))return true;
        if(record.type==='attributes')return target?.matches('.hb');
        if(record.type==='childList')return [...record.addedNodes,...record.removedNodes].some(node=>
          node instanceof Element&&(node.matches(indicatorScope)||node.querySelector(indicatorScope)));
        return false;
      }))schedule();
    });
    changes.observe(document.getElementById('root')!,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','aria-selected']});
    window.addEventListener('resize',schedule);document.addEventListener('scroll',scrollChanged,true);document.fonts.ready.then(schedule);schedule();
    return ()=>{changes.disconnect();sizes.disconnect();cancelAnimationFrame(frame);window.removeEventListener('resize',schedule);document.removeEventListener('scroll',scrollChanged,true);};
  },[]);
}

// Keep feedback outside the button's React-owned children: changing a label
// must not remove a portal, alter the original label's flow or move a neighbour.
function WaitOverlay({entry}: {entry: Waiting}) {
  const ref=useRef<HTMLSpanElement>(null);
  const [paintable,setPaintable]=useState(()=>canPaint(entry.button,entry.root));
  useLayoutEffect(()=>{
    let frame=0,lastPosition='';
    const position=()=>{
      const visible=canPaint(entry.button,entry.root);
      // Hide synchronously when a mutation disconnects or hides the button;
      // React then removes the portal without leaving a floating label.
      if (!visible && ref.current && ref.current.style.display!=='none') ref.current.style.display='none';
      setPaintable(visible);
      if (!visible || !ref.current) return;
      const r=entry.button.getBoundingClientRect(),signature=[r.left,r.top,r.width,r.height].join('|');
      if(signature!==lastPosition) {lastPosition=signature;Object.assign(ref.current.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});}
    };
    const tick=()=>{position();frame=requestAnimationFrame(tick);};
    const changes=new MutationObserver(position);
    changes.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden']});
    position();frame=requestAnimationFrame(tick);
    return ()=>{changes.disconnect();cancelAnimationFrame(frame);};
  },[entry,paintable]);
  if (!paintable) return null;
  return createPortal(<span ref={ref} className="motion-wait" aria-hidden="true" style={{color:entry.color,font:entry.font}}><span className="motion-bars"><i/><i/><i/></span><span>{entry.label}</span></span>,entry.root);
}

export function MotionFeedback() {
  useSyncExternalStore(subscribe,snapshot);
  useSlidingIndicators();
  useEffect(()=>{
    const fileButtons=new WeakMap<HTMLInputElement,HTMLButtonElement>();
    const avatarActions=new Map<HTMLButtonElement,ReturnType<typeof beginButtonFeedback>>();
    // A microtask can run between native capture and React's root listener.
    // Keep the trigger through the entire event task, then discard it.
    const captured=(button:HTMLButtonElement)=>{trigger=button;setTimeout(()=>{if(trigger===button) trigger=undefined;},0);};
    const capture=(event: MouseEvent)=>{
      const target=event.target as Element;
      if (target instanceof HTMLInputElement && target.type==='file' && trigger) fileButtons.set(target,trigger);
      const button=target?.closest?.('button');
      if (!button?.closest('.hb')) return;
      if (waiting.has(button)) {event.preventDefault();event.stopImmediatePropagation();return;}
      captured(button);
      // AvatarEditor keeps its own action guard. Observe that existing guard,
      // without changing the avatar component or any photo/upload behaviour.
      if (button.closest('.avatar-editor')) setTimeout(()=>{
        if(button.disabled&&!waiting.has(button)) avatarActions.set(button,beginButtonFeedback(button));
      },0);
    };
    const changed=(event:Event)=>{
      const input=event.target;
      if (!(input instanceof HTMLInputElement)) return;
      const button=fileButtons.get(input);
      if(button) {captured(button);setTimeout(()=>{if(button.closest('.avatar-editor')&&button.disabled&&!waiting.has(button)) avatarActions.set(button,beginButtonFeedback(button));},0);}
    };
    const avatarChanges=new MutationObserver(()=>{
      for(const [button,finish] of avatarActions) if(!button.isConnected||!button.disabled) {finish(!button.closest('.avatar-editor')?.querySelector('.err'));avatarActions.delete(button);}
    });
    avatarChanges.observe(document.getElementById('root')!,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled']});
    document.addEventListener('click',capture,true);document.addEventListener('change',changed,true);
    return ()=>{avatarChanges.disconnect();for(const finish of avatarActions.values()) finish(false);document.removeEventListener('click',capture,true);document.removeEventListener('change',changed,true);trigger=undefined;};
  },[]);
  return <>
    {[...waiting.values()].filter(entry=>entry.visible&&entry.button.isConnected).map(entry=><WaitOverlay key={entry.id} entry={entry}/>)}
    {completion?.root.isConnected&&createPortal(<div key={completion.id} className="toast motion-completion" role="status" data-motion-tone="success"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12 4 4 8-8"/></svg>{completion.text}</div>,completion.root)}
  </>;
}
