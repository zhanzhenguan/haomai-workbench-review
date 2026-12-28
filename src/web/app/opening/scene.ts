import {applyPaint,intersect,safeImageURL,type Artwork,type PieceTask,type Rect} from './snapshot';

export const clamp = (n:number) => Math.max(0,Math.min(1,n));
export const mix = (a:number,b:number,t:number) => a+(b-a)*t;
export const ease = (t:number) => 1-(1-clamp(t))**3;
export const point = (node:HTMLElement|SVGElement,x:number,y:number,tail='') => {
  node.style.transform=`translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)${tail}`;
};
export function div(className:string,parent?:Element) {
  const node=document.createElement('div');
  node.className=className;
  parent?.append(node);
  return node;
}

const svgNS='http://www.w3.org/2000/svg';
const graphemes=typeof Intl.Segmenter==='function'?new Intl.Segmenter():undefined;
export function icon(path:string) {
  const svg=document.createElementNS(svgNS,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  const stroke=document.createElementNS(svgNS,'path');
  stroke.setAttribute('d',path);
  svg.append(stroke);
  return svg;
}

function place(node:HTMLElement,rect:Rect) {
  Object.assign(node.style,{left:`${rect.x}px`,top:`${rect.y}px`,width:`${rect.w}px`,height:`${rect.h}px`});
}

function clipTo(node:HTMLElement,rect:Rect,clip:Rect) {
  const cut=intersect(rect,clip);
  const insets=[cut.y-rect.y,rect.x+rect.w-cut.x-cut.w,rect.y+rect.h-cut.y-cut.h,cut.x-rect.x];
  if (insets.some(value=>value>.5)) node.style.clipPath=`inset(${insets.map(value=>`${Math.max(0,value)}px`).join(' ')})`;
}

let svgSerial=0;
function cloneSVG(source:SVGSVGElement) {
  const clone=source.cloneNode(true) as SVGSVGElement;
  const originals=[source,...source.querySelectorAll<SVGElement>('*')];
  const copies=[clone,...clone.querySelectorAll<SVGElement>('*')];
  const prefix=`swarm-svg-${++svgSerial}-`;
  const ids=new Set(originals.map(element=>element.id).filter(Boolean));
  const link=(value:string) => value.startsWith('#') ? (ids.has(value.slice(1))?`#${prefix}${value.slice(1)}`:value) : safeImageURL(value);
  const localPaint=(value:string) => value.replace(/url\(["']?([^"')]+)["']?\)/g,(_,ref:string)=>{
    const relative=ref.startsWith(location.href.split('#')[0]+'#')?ref.slice(ref.indexOf('#')):ref;
    const safe=link(relative);
    return safe?`url("${safe}")`:'none';
  });
  originals.forEach((original,i)=>{
    const copy=copies[i];
    if (!/^(svg|g|path|line|rect|circle|ellipse|polyline|polygon|defs|title|desc|text|tspan|use|symbol|linearGradient|radialGradient|stop|clipPath|mask|pattern|image)$/i.test(original.localName)) {
      copy.remove();
      return;
    }
    const style=getComputedStyle(original);
    for (const attr of Array.from(copy.attributes)) {
      if (/^on|^(style|class|tabindex)$/i.test(attr.name)) copy.removeAttributeNode(attr);
      else if (attr.localName==='href') {
        const value=link(attr.value);
        if (value) attr.value=value;
        else copy.removeAttributeNode(attr);
      } else if (attr.value.includes('url(')) attr.value=localPaint(attr.value);
    }
    if (copy.id) copy.id=prefix+copy.id;
    for (const property of ['color','fill','fill-opacity','fill-rule','stroke','stroke-opacity','stroke-width','stroke-linecap','stroke-linejoin','stroke-dasharray','stroke-dashoffset','opacity','stop-color','stop-opacity','clip-path','mask','font-size','font-family','font-weight','text-anchor']) {
      const value=style.getPropertyValue(property);
      if (value) copy.style.setProperty(property,localPaint(value));
    }
  });
  return clone;
}

type Picture = {
  reveal(now:number): void;
  paint(now:number): void;
};

function picture(parent:HTMLElement,art:Artwork,paint:PieceTask['paint']):Picture {
  const placeholder=div('swarm-placeholder',parent);
  placeholder.append(icon('M3 4h18v16H3z M8 9h.01 M3 17l5-5 4 4 4-5 5 6'));
  const shutter=div('swarm-shutter',parent), inner=div('swarm-art',shutter);
  parent.dataset.swarmPicture='placeholder';
  if (art.kind==='image' && art.source.hasAttribute('data-cover-source')) parent.dataset.swarmCover='';
  let staticImage:SVGSVGElement|string|undefined;
  if (art.kind==='canvas') {
    try { staticImage=art.source.toDataURL(); }
    catch (error) { if (!(error instanceof DOMException && error.name==='SecurityError')) throw error; }
  } else if (art.kind==='svg') staticImage=cloneSVG(art.source);
  let brushAt=0, requested='', decoded=false;
  return {
    reveal(now) {
      if (brushAt) return;
      let ready=staticImage;
      if (art.kind==='poster') ready=safeImageURL(art.source.poster);
      if (art.kind==='image') {
        const source=art.source;
        const url=safeImageURL(source.currentSrc||source.getAttribute('src')||'');
        if (source.dataset.coverPending==='true' || !url || !source.complete || !source.naturalWidth) return;
        if (url!==requested) {
          requested=url;
          decoded=false;
          void source.decode().then(()=>{if(requested===url) decoded=true;},()=>{if(requested===url) requested='';});
          return;
        }
        if (decoded) ready=url;
      }
      if (!ready || ready==='data:,') return;
      const node=typeof ready==='string'?document.createElement('img'):ready;
      if (node instanceof HTMLImageElement) {node.src=ready as string;node.alt='';}
      applyPaint(node,paint);
      inner.append(node);
      parent.dataset.swarmPicture='brushing';
      brushAt=now;
    },
    paint(now) {
      if (!brushAt || parent.dataset.swarmPicture==='ready') return;
      const shift=(1-clamp((now-brushAt)/350))*100;
      shutter.style.transform=`translateY(${-shift}%)`;
      inner.style.transform=`translateY(${shift}%)`;
      if (!shift) {
        parent.dataset.swarmPicture='ready';
        placeholder.remove();
      }
    }
  };
}

export const cursorCount=20;
export type Point = {x:number;y:number};
export type Guide = {axis:'x'|'y'; at:number};
type CopyLabel = {text:string;rect:Rect;paint:PieceTask['paint']};
export type Work = {
  piece:PieceTask; start:number; end:number; node:HTMLElement;
  typing?: {text:string;stops:number[];caret:HTMLElement}; picture?: Picture;
  guide?:Guide; copyLabel?:CopyLabel;
  stage?:number; typed?:number; growth?:number;
};

function paintPiece(piece:PieceTask,node:HTMLElement,viewport:Rect) {
  const content=div(`swarm-piece swarm-piece-${piece.kind}`,node);
  place(content,piece.rect);
  clipTo(content,piece.rect,piece.clip);
  if (piece.kind==='text') {
    const text=div('swarm-text',content);
    text.style.lineHeight=`${piece.rect.h}px`;
    applyPaint(text,piece.paint);
    const caret=document.createElement('i');
    text.append(piece.node,caret);
    const value=piece.node.data;
    const units=value.length<=32 ? (graphemes?Array.from(graphemes.segment(value),token=>token.segment):Array.from(value))
      : value.match(/\s*\S{1,7}\s*/gu)??[value];
    let offset=0;
    const stops=units.map(unit=>offset+=unit.length);
    piece.node.data='';
    return {typing:{text:value,stops,caret}};
  }
  if (piece.kind==='art') {
    content.style.borderRadius=piece.paint['border-radius'];
    return {picture:picture(content,piece.art,piece.paint)};
  }
  const paint=div('swarm-surface',content);
  applyPaint(paint,piece.paint);
  // Keep borders and shadows outside their box unless an actual ancestor clips them.
  if (piece.kind==='box'&&intersect(piece.rect,viewport).h===piece.rect.h) content.style.overflow='visible';
  return {};
}

function findGuides(pieces:PieceTask[]):Guide[] {
  const columns=new Map<number,Set<number>>();
  const baselines=new Map<number,Set<number>>();
  for (const piece of pieces) {
    if (piece.kind!=='text'||piece.rect.x<22||piece.rect.y<24) continue;
    const x=Math.round(piece.rect.x/2)*2;
    const y=Math.round(piece.rect.y/2)*2;
    const rows=columns.get(x)??new Set<number>();
    const starts=baselines.get(y)??new Set<number>();
    rows.add(Math.round(y/12));
    starts.add(Math.round(x/12));
    columns.set(x,rows);
    baselines.set(y,starts);
  }
  const guides:Guide[]=[];
  const x=[...columns].sort((a,b)=>b[1].size-a[1].size||a[0]-b[0]).find(([,rows])=>rows.size>=3)?.[0];
  const y=[...baselines].sort((a,b)=>a[0]-b[0]).find(([,starts])=>starts.size>=3)?.[0];
  if (x!==undefined) guides.push({axis:'x',at:x});
  if (y!==undefined) guides.push({axis:'y',at:y});
  return guides;
}

function plan(pieces:PieceTask[],viewport:Rect,end:number,guideCount:number) {
  const lanes=Array.from({length:cursorCount-guideCount},()=>[] as {piece:PieceTask;start:number;end:number}[]);
  const times=new Map<PieceTask,{start:number;end:number}>();
  const latestCopy=new Map<PieceTask,PieceTask>(), predecessor=new Map<PieceTask,PieceTask>();
  const labels=new Map<PieceTask,PieceTask>();
  for (const piece of pieces) {
    if (piece.master) {
      const previous=latestCopy.get(piece.master);
      if (previous) predecessor.set(piece,previous);
      latestCopy.set(piece.master,piece);
    }
    if (piece.kind!=='text') continue;
    for (let parent=piece.parent;parent;parent=parent.parent) {
      if (!labels.has(parent)) labels.set(parent,piece);
    }
  }
  const waiting=new Set(pieces);
  // Leave the signatures of each tool intact on dense pages. Only the overflow joins the final fade-in.
  while (waiting.size && times.size<299) {
    let next:PieceTask|undefined, laneIndex=0, bestTime=Infinity, nextStart=0, nextEnd=0;
    for (const piece of waiting) {
      const label=piece.master&&labels.get(piece.master);
      const copy=predecessor.get(piece);
      if ((piece.parent&&!times.has(piece.parent))||(piece.master&&!times.has(piece.master))||
        (label&&!times.has(label))||(copy&&!times.has(copy))) continue;
      const ready=Math.max(piece.nav?550+Math.min(530,piece.rect.x/viewport.w*530):780+Math.max(0,piece.rect.y)/viewport.h*1800,
        piece.parent?times.get(piece.parent)!.end-28:0,label?times.get(label)!.end+60:0,
        copy?times.get(copy)!.end-18:0);
      const length=piece.master?550:
        piece.kind==='text'?(piece.size>=28 ? 870 : Math.min(730,350+piece.node.length*23)):
        piece.kind==='line'?330:piece.kind==='anchor'?310:piece.kind==='art'&&piece.rect.w<42?340:490;
      // Compare lanes by readiness first and then travel distance. Workers stay near the area they are building.
      for (const [i,lane] of lanes.entries()) {
        const last=lane.at(-1);
        const zone=last?.piece.rect??{x:viewport.w*((i%6)+.5)/6,y:viewport.h*(.12+Math.floor(i/6)*.34)};
        const travel=Math.min(166,Math.hypot(zone.x-piece.rect.x,zone.y-piece.rect.y)*.15);
        const start=Math.max(ready,(last?.end??(i===0?705:0))+16);
        const finish=start+length+travel*.45;
        const priority=start+travel*.45+(piece.nav?-48:0);
        if (finish<=end && priority<bestTime) {
          next=piece;
          laneIndex=i;
          bestTime=priority;
          nextStart=start;
          nextEnd=finish;
        }
      }
    }
    if (!next) break;
    const slot={piece:next,start:nextStart,end:nextEnd};
    lanes[laneIndex].push(slot);
    times.set(next,slot);
    waiting.delete(next);
  }
  return {lanes,times,labels};
}

export function createScene(host:HTMLElement,pieces:PieceTask[],viewport:Rect,duration:number) {
  const root=div('swarm-scene');
  const guides=findGuides(pieces);
  const {lanes,times,labels}=plan(pieces,viewport,duration-260,guides.length);
  const copyLabels=new Map<PieceTask,CopyLabel>();
  for (const {master} of pieces) {
    if (!master||copyLabels.has(master)) continue;
    const label=labels.get(master);
    if (label?.kind==='text') copyLabels.set(master,{text:label.node.data,rect:label.rect,paint:label.paint});
  }
  const mounted=new Map<PieceTask,ReturnType<typeof paintPiece>&{node:HTMLElement}>();
  const tail=div('swarm-tail');
  const tailArt:Picture[]=[];
  for (const piece of pieces) {
    const node=div('swarm-piece-host',times.has(piece)?root:tail);
    node.style.zIndex=String(piece.z);
    const painted=paintPiece(piece,node,viewport);
    if (times.has(piece)) mounted.set(piece,{node,...painted});
    else {
      node.style.opacity=String(piece.opacity);
      if (piece.kind==='text'&&painted.typing) {
        piece.node.data=painted.typing.text;
        painted.typing.caret.remove();
      }
      if (painted.picture) tailArt.push(painted.picture);
    }
  }
  root.append(tail);
  host.prepend(root);
  return {tail,tailArt,guides,lanes:lanes.map(lane=>lane.map((slot):Work=>({
    ...slot,...mounted.get(slot.piece)!,
    copyLabel:slot.piece.master&&copyLabels.get(slot.piece.master),
    guide:slot.piece.kind==='text'?guides.find(guide=>Math.abs(slot.piece.rect[guide.axis]-guide.at)<=1):undefined
  })))};
}

function selection(host:HTMLElement) {
  const filled=div('swarm-selection-fill',host);
  const edges=Array.from({length:4},()=>div('swarm-selection-edge',host));
  const handles=Array.from({length:4},()=>div('swarm-selection-handle',host));
  const badge=div('swarm-selection-badge',host);
  let lastBadge='';
  return (start:Point,end:Point,label:string) => {
    const x=Math.min(start.x,end.x),y=Math.min(start.y,end.y);
    const w=Math.abs(end.x-start.x),h=Math.abs(end.y-start.y);
    point(filled,x,y,` scale(${w},${h})`);
    point(edges[0],x,y,` scaleX(${w})`);
    point(edges[1],x,y+h,` scaleX(${w})`);
    point(edges[2],x,y,` scaleY(${h})`);
    point(edges[3],x+w,y,` scaleY(${h})`);
    handles.forEach((handle,i)=>point(handle,x+(i%2?w:0)-2.5,y+(i>=2?h:0)-2.5));
    point(badge,x+w/2,y+h+5,' translateX(-50%)');
    if (label!==lastBadge) {badge.textContent=label;lastBadge=label;}
  };
}

export function createTools(parent:HTMLElement) {
  const host=div('swarm-tools',parent);
  const draw=selection(host);
  const measure=div('swarm-measure',host), badge=div('swarm-measure-badge',host);
  const caps=[div('swarm-measure-cap',host),div('swarm-measure-cap',host)];
  const source=Array.from({length:4},()=>div('swarm-copy-source',host));
  const ghost=Array.from({length:4},()=>div('swarm-copy-source',host));
  const caption=div('swarm-copy-caption',host);
  let previous:CopyLabel|undefined;
  const segment=div('swarm-pen-line',host);
  const anchors=[div('swarm-anchor',host),div('swarm-anchor',host)];
  const line=(node:HTMLElement,a:Point,b:Point)=>{
    const dx=b.x-a.x,dy=b.y-a.y;
    point(node,a.x,a.y,` rotate(${Math.atan2(dy,dx)}rad) scaleX(${Math.hypot(dx,dy)})`);
  };
  const outline=(nodes:HTMLElement[],x:number,y:number,w:number,h:number)=>{
    point(nodes[0],x,y,` scaleX(${w})`);
    point(nodes[1],x,y+h,` scaleX(${w})`);
    point(nodes[2],x,y,` scaleY(${h})`);
    point(nodes[3],x+w,y,` scaleY(${h})`);
  };
  return {
    hide(){host.removeAttribute('data-tool');},
    draw(start:Point,end:Point,outlineOnly=false){
      host.dataset.tool=outlineOnly?'outline':'draw';
      draw(start,end,`${Math.round(Math.abs(end.x-start.x))} × ${Math.round(Math.abs(end.y-start.y))}`);
    },
    duplicate(master:Rect,target:Rect,progress:number,label?:CopyLabel){
      host.dataset.tool='duplicate';
      const x=mix(master.x,target.x,progress),y=mix(master.y,target.y,progress);
      outline(source,master.x,master.y,master.w,master.h);
      outline(ghost,x,y,mix(master.w,target.w,progress),mix(master.h,target.h,progress));
      if (label!==previous) {
        previous=label;
        caption.textContent=label?.text??'';
        if (label) {
          applyPaint(caption,label.paint);
          caption.style.lineHeight=`${label.rect.h}px`;
        }
      }
      if (label) {
        point(caption,x+label.rect.x-master.x,y+label.rect.y-master.y);
        caption.style.opacity=String(ease(progress*8)*.88);
      }
      const horizontal=Math.abs(target.x-master.x)>=Math.abs(target.y-master.y);
      const a=horizontal?{x:master.x+(target.x>=master.x?master.w:0),y:master.y+master.h*.65}
        :{x:master.x+master.w*.65,y:master.y+(target.y>=master.y?master.h:0)};
      const b=horizontal?{x:x+(target.x>=master.x?0:target.w),y:a.y}:{x:a.x,y:y+(target.y>=master.y?0:target.h)};
      line(measure,a,b);
      [a,b].forEach((p,i)=>point(caps[i],p.x,p.y,horizontal?' translateY(-50%)':' rotate(90deg) translateY(-50%)'));
      const gap=String(Math.round(Math.max(0,horizontal?(target.x>=master.x?b.x-a.x:a.x-b.x):(target.y>=master.y?b.y-a.y:a.y-b.y))));
      if (badge.textContent!==gap) badge.textContent=gap;
      point(badge,(a.x+b.x)/2,(a.y+b.y)/2-10,' translate(-50%,-50%)');
    },
    pen(start:Point,end:Point){
      host.dataset.tool='pen';
      line(segment,start,end);
      [start,end].forEach((p,i)=>point(anchors[i],p.x-2.5,p.y-2.5));
    }
  };
}
