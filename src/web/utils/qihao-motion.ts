export function animateQihao(root:HTMLElement,lastOpen:number,fly:boolean){
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return ()=>{};
  const animations:Animation[]=[];
  const arrivals=new Map<Element,()=>void>();
  const observer=new IntersectionObserver(entries=>{
    let order=0;
    for(const entry of entries){
      const play=arrivals.get(entry.target);
      if(!entry.isIntersecting||!play)continue;
      observer.unobserve(entry.target);
      arrivals.delete(entry.target);
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches){delay=order++;play();}
    }
  },{threshold:0.15});
  let delay=0;
  function add(element:Element,run:()=>void){
    arrivals.set(element,run);observer.observe(element);
  }
  for(const el of root.querySelectorAll<HTMLElement>('[data-qihao-roll]')){
    add(el,()=>animations.push(el.animate([{transform:'translateY(0)'},{transform:'translateY(-50%)'}],
      {duration:630,easing:'cubic-bezier(.2,.6,.2,1)',fill:'both'})));
  }
  for(const el of root.querySelectorAll<HTMLElement>('[data-qihao-arrival]')){
    if(Number(el.dataset.qihaoArrival)<=lastOpen)continue;
    add(el,()=>animations.push(el.animate([{opacity:0,transform:'translateY(-26px) scale(.96)'},{opacity:1,transform:'none'}],
      {duration:500,delay:Math.min(delay,10)*45,fill:'backwards',easing:'ease-out'})));
  }
  const flyers=new Set<HTMLElement>();
  const pending=new AbortController();
  if(fly){
    for(const destination of root.querySelectorAll<HTMLElement>('[data-qihao-destination]')){
      add(destination,()=>{
        const source=destination.closest('section')?.querySelector<HTMLElement>('[data-qihao-source="'+CSS.escape(destination.dataset.qihaoDestination!)+'"]');
        const image=source?.querySelector('img');
        if(!source||!image)return;
        const wait=delay;
        const launch=()=>{
          if(!image.naturalWidth||pending.signal.aborted)return;
          const from=source.getBoundingClientRect(),to=destination.getBoundingClientRect();
          const strip=source.closest('.qi-strip')?.getBoundingClientRect();
          if(!strip||!from.width||!to.width||to.bottom<0||to.top>=innerHeight)return;
          const x=Math.max(strip.left,Math.min(from.left,strip.right-from.width));
          const y=Math.max(0,Math.min(from.top,innerHeight-from.height));
          const clone=image.cloneNode() as HTMLImageElement;
          clone.className='qi-flyer';
          Object.assign(clone.style,{left:x+'px',top:y+'px',width:from.width+'px',height:from.height+'px'});
          document.body.append(clone);
          flyers.add(clone);
          const dx=to.left-x,dy=to.top-y,scale=to.width/from.width;
          const animation=clone.animate([
            {transform:'none',opacity:1},
            {transform:`translate(${dx/2}px,${dy/2-60}px) scale(${(1+scale)/2})`,opacity:1,offset:.5},
            {transform:`translate(${dx}px,${dy}px) scale(${scale})`,opacity:1}
          ],{duration:620,delay:Math.min(wait,10)*80,easing:'cubic-bezier(.45,.05,.3,1)',fill:'both'});
          animation.onfinish=()=>{clone.remove();flyers.delete(clone);};
          animations.push(animation);
        };
        if(image.complete)launch();
        else{
          image.addEventListener('load',launch,{once:true,signal:pending.signal});
        }
      });
    }
  }
  return ()=>{
    observer.disconnect();
    pending.abort();
    for(const animation of animations)animation.cancel();
    for(const flyer of flyers)flyer.remove();
  };
}
