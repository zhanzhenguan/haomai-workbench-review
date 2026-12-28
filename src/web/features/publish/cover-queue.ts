type Job={run:()=>Promise<string>;priority:()=>number;resolve:(value:string)=>void;reject:(reason:unknown)=>void};
const queued:Job[]=[];
let active=0;
function drain(){
  while(active<6&&queued.length){
    // One priority read per queued cover per pick (the comparator used to read each one many times).
    const ranked=queued.map((job,index)=>({job,index,priority:job.priority()}));
    ranked.sort((a,b)=>a.priority-b.priority||a.index-b.index);
    const job=ranked[0].job;queued.splice(ranked[0].index,1);active++;
    void job.run().then(job.resolve,job.reject).finally(()=>{active--;drain();});
  }
}
export function queueCover(run:()=>Promise<string>,priority:()=>number=()=>0){
  return new Promise<string>((resolve,reject)=>{queued.push({run,priority,resolve,reject});queueMicrotask(drain);});
}
// Whether each queued cover is on screen, kept by one shared IntersectionObserver. drain() ranks the
// queue every time a transfer ends; measuring every queued cover there forced a layout per finished
// transfer while the page scrolled (about 7 s on the company-wide data page with CPU 4x slower).
const onScreen=new Map<Element,boolean>();
let screen:IntersectionObserver|undefined;
type Box={top:number;bottom:number;left:number;right:number};
const onPage=(r:Box)=>r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;
function follow(element:Element,visible:boolean){
  if(typeof IntersectionObserver==='undefined'||onScreen.has(element))return;
  screen??=new IntersectionObserver(entries=>{for(const e of entries)if(onScreen.has(e.target))onScreen.set(e.target,e.isIntersecting);});
  onScreen.set(element,visible);screen.observe(element);
}
export function coverPriority(element:Element){
  let visible=onScreen.get(element);
  if(visible===undefined){
    // Not seen by observeCover (or no IntersectionObserver): measure once; a cover that has left the page waits last.
    if(!element.isConnected)return 1;
    visible=onPage(element.getBoundingClientRect());
    follow(element,visible);
  }
  return visible?0:1;
}
/** The cover's element is going away: stop following it. */
export function releaseCover(element:Element){if(onScreen.delete(element))screen?.unobserve(element);}
/** Observe both entry into the 300px margin and subsequent visibility priority. */
export function observeCover(element:Element,start:()=>void){
  let begun=false;
  // The box that starts a cover also says whether it is on screen, so ranking it later needs no
  // measuring (that was a forced layout per cover while a long page scrolled).
  const begin=(box:Box)=>{if(!begun){begun=true;follow(element,onPage(box));start();}};
  const r=element.getBoundingClientRect();
  if(r.width&&r.height&&r.bottom>=-300&&r.top<=innerHeight+300&&r.right>=0&&r.left<=innerWidth)begin(r);
  // Once queued, the shared visibility observer above owns its priority. A
  // second per-cover observer no longer has work to do on subsequent scrolls.
  if(begun)return()=>{};
  if(typeof IntersectionObserver==='undefined'){begin(r);return()=>{};}
  const observer=new IntersectionObserver(entries=>{const entry=entries.find(e=>e.isIntersecting);if(entry){begin(entry.boundingClientRect);observer.disconnect();}},{rootMargin:'300px 0px'});
  observer.observe(element);return()=>observer.disconnect();
}
