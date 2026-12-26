import {canMove} from '../features/motion/PageMotion';

const scope = '.pm-Main';
const easing = 'cubic-bezier(.5,0,.25,1)';
export type ReviewSide = 'reviewed' | 'pub';

export function reviewTarget(side: ReviewSide) {
  const digits = document.querySelector<HTMLElement>(scope+' [data-review-tab="'+side+'"] em');
  const rect = digits?.getBoundingClientRect();
  const tabRow = digits?.closest('.tabs')?.getBoundingClientRect();
  if (rect && tabRow && rect.width && rect.top>=0 && rect.bottom<=innerHeight &&
      rect.left>=Math.max(tabRow.left,0) && rect.right<=Math.min(tabRow.right,innerWidth)) return digits;
  return document.querySelector<HTMLElement>('.review-tab-dock[data-go="'+side+'"] b');
}

export function reviewComet(from: HTMLElement, to: HTMLElement, delay: number) {
  if (!canMove()) return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!a.width || !b.width || a.bottom<=0 || a.top>=innerHeight) return;
  const x0=a.left+a.width/2, y0=a.top+a.height*.42, x1=b.left+b.width/2, y1=b.top+b.height/2;
  const dx=x1-x0, dy=y1-y0, cx=x0+dx*.12, cy=y1+(y0-y1)*.38;
  const duration=Math.min(760,Math.max(520,Math.hypot(dx,dy)*.8));
  const frames=Array.from({length:25},(_,i)=>{
    const t=i/24,u=1-t;
    return {transform:'translate('+(u*u*x0+2*u*t*cx+t*t*x1)+'px,'+(u*u*y0+2*u*t*cy+t*t*y1)+'px)'};
  });
  const layer=document.createElement('div');
  layer.className='review-comet-layer';
  layer.dataset.theme=from.closest('.theme-dark')?'dark':'light';
  layer.setAttribute('aria-hidden','true');
  document.body.append(layer);
  const piece=(name:string,size:number)=>{
    const el=document.createElement('i');
    el.className='review-comet-'+name;
    el.style.width=el.style.height=size+'px';
    el.style.margin=(-size/2)+'px';
    layer.append(el);
    return el;
  };
  const fly=(name:string,size:number,opacity:number,lag:number,trail=false,travelTime=duration)=>{
    const el=piece(name,size);
    const motion=el.animate(frames.map((frame,i)=>({...frame,opacity:i===0||trail&&i===24?0:opacity})),{
      duration:travelTime,delay:delay+lag,easing,fill:'both',
    });
    void motion.finished.then(()=>el.remove(),()=>el.remove());
    return motion;
  };
  const head=fly('head',12,1,0);
  const glow=fly('glow',34,.9,0);
  const tailCount=45, tailStep=3, tailEndLag=150;
  const trail=Array.from({length:tailCount},(_,i)=>{
    const progress=i/(tailCount-1);
    // Start the denser trail sooner and keep its original fade-out time.
    const travelTime=duration+(tailEndLag-tailCount*tailStep)*progress;
    return fly('tail',8.5-6.5*progress,(1-i/tailCount)*.73,(i+1)*tailStep,true,travelTime);
  });
  const remove=()=>layer.remove();
  void head.finished.then(()=>{
    if (!canMove()) { remove(); return; }
    const ring=piece('ring',30);
    const start='translate('+x1+'px,'+y1+'px) ';
    const pulse=ring.animate([{transform:start+'scale(.3)',opacity:.95},{transform:start+'scale(1.7)',opacity:0}],{
      duration:460,easing:'cubic-bezier(.2,.8,.3,1)',
    });
    if (to.isConnected) to.animate([{transform:'scale(1)'},{transform:'scale(1.26)',offset:.38},{transform:'scale(1)'}],{
      duration:360,easing:'cubic-bezier(.2,.8,.3,1)',
    });
    return Promise.allSettled([pulse.finished,glow.finished,...trail.map(motion=>motion.finished)]).then(remove);
  },remove);
}

export function visibleReviewCards() {
  return [...document.querySelectorAll<HTMLElement>(scope+' .reel > .card[data-video-id]')]
    .filter(node=>node.dataset.draftDayHidden!=='true'&&node.dataset.motionOffscreen!=='true'&&node.getClientRects().length);
}

export function reviewCardPositions(exclude: ReadonlySet<string>) {
  return new Map(visibleReviewCards().filter(node=>!exclude.has(node.dataset.videoId!))
    .map(node=>[node.dataset.videoId!,node.getBoundingClientRect()]));
}

export function flipReviewCards(before: ReadonlyMap<string,DOMRect>) {
  if (!canMove()) return;
  const moves=visibleReviewCards().flatMap(node=>{
    const from=before.get(node.dataset.videoId!);
    if (!from) return [];
    const to=node.getBoundingClientRect(),x=from.left-to.left,y=from.top-to.top;
    return Math.abs(x)+Math.abs(y)>.5?[[node,x,y] as const]:[];
  });
  for (const [node,x,y] of moves) node.animate([
    {transform:'translate('+x+'px,'+y+'px)'},{transform:'none'},
  ],{duration:420,easing:'cubic-bezier(.2,.8,.3,1)'});
}
