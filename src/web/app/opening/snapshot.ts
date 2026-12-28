export type Rect = {x:number;y:number;w:number;h:number};
type Paint = Record<string,string>;
type Piece = {rect:Rect; clip:Rect; paint:Paint; opacity:number};
export type Artwork =
  | {kind:'image'; source:HTMLImageElement}
  | {kind:'poster'; source:HTMLVideoElement}
  | {kind:'canvas'; source:HTMLCanvasElement}
  | {kind:'svg'; source:SVGSVGElement};

type Content = {kind:'box'|'line'|'anchor'} | {kind:'text';node:Text;size:number;live?:Element} | {kind:'art';art:Artwork};
export type PieceTask = Piece & Content & {
  parent?: PieceTask; master?: PieceTask; nav:boolean; z:number;
};

const typography = ['color','font-family','font-size','font-weight','font-style','font-stretch','font-kerning',
  'font-feature-settings','font-variation-settings','font-variant-numeric','letter-spacing','word-spacing',
  'text-transform','text-decoration','text-shadow','direction','-webkit-font-smoothing','-webkit-text-stroke'];
const panelPaint = ['background-color','background-size','background-position','background-repeat','background-origin',
  'border-top','border-right','border-bottom','border-left','border-radius','box-shadow','outline','outline-offset'];
const artworkPaint = ['border-radius','object-fit','object-position','image-rendering','filter','color'];
const structural = new Set(['SCRIPT','STYLE','LINK','TEMPLATE','NOSCRIPT','META','BR','WBR']);
const transparent = (color:string) => !color || color==='transparent' || /^rgba\(.*,[\s]*0(?:\.0+)?\)$/.test(color);
const bounds = (r:DOMRect):Rect => ({x:r.left,y:r.top,w:r.width,h:r.height});
const right = (r:Rect) => r.x+r.w;
const bottom = (r:Rect) => r.y+r.h;

function transformedBounds(rect:Rect,style:CSSStyleDeclaration):Rect {
  if (style.transform==='none') return rect;
  const [ox,oy]=style.transformOrigin.split(' ').map(value=>parseFloat(value)||0);
  const matrix=new DOMMatrixReadOnly(style.transform);
  const points=[[0,0],[rect.w,0],[0,rect.h],[rect.w,rect.h]].map(([x,y])=>matrix.transformPoint({x:x-ox,y:y-oy}));
  const xs=points.map(point=>point.x+rect.x+ox), ys=points.map(point=>point.y+rect.y+oy);
  const x=Math.min(...xs), y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}

export function intersect(a:Rect,b:Rect):Rect {
  const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
  return {x,y,w:Math.min(right(a),right(b))-x,h:Math.min(bottom(a),bottom(b))-y};
}

export const visible = (r:Rect) => r.w>.5 && r.h>.5;
export const applyPaint = (node:HTMLElement|SVGElement,paint:Paint) => {
  for (const [key,value] of Object.entries(paint)) node.style.setProperty(key,value);
};
const copyPaint = (style:CSSStyleDeclaration,properties:string[]):Paint =>
  Object.fromEntries(properties.map(key=>[key,style.getPropertyValue(key)]));

export function safeImageURL(value:string) {
  if (!value) return '';
  try {
    const url=new URL(value,location.href);
    if (url.protocol==='data:') return /^data:image\//i.test(value)?value:'';
    if (url.protocol==='blob:' || (url.origin===location.origin && /^https?:$/.test(url.protocol))) return url.href;
  } catch { /* A malformed image leaves its placeholder. */ }
  return '';
}

function safeBackground(value:string) {
  // CSSOM serializes url() values in quotes. Gradients have no URL to validate.
  const urls=[...value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/gi)];
  return !/image-set\(|cross-fade\(|paint\(/i.test(value) && urls.every(match=>safeImageURL(match[1]??match[2]??match[3])) ? value : 'none';
}

const surfaceRoot='.hb,.dh-board,.intro-library,.company-ui';

export function pageSurface(destination:HTMLElement) {
  const page=destination.querySelector(surfaceRoot) ?? destination.firstElementChild;
  return [page,document.body,document.documentElement].flatMap(element=>{
    if (!element) return [];
    const style=getComputedStyle(element);
    if (transparent(style.backgroundColor)) return [];
    return [{background:style.backgroundColor,ink:style.getPropertyValue('--ink').trim()||style.color}];
  })[0];
}

export function pageReady(destination:HTMLElement) {
  return !!destination.firstElementChild && !destination.querySelector(`.auth-wait,[data-pm-loaded="false"],[data-pm-pending-rows="true"],:is(${surfaceRoot})[aria-busy="true"]`);
}

function finishEntranceAnimations(destination:HTMLElement) {
  for (const animation of destination.getAnimations({subtree:true})) {
    const end=animation.effect?.getComputedTiming().endTime;
    if (end!==undefined && Number.isFinite(end) && animation.playState!=='finished' && animation.playbackRate!==0) animation.finish();
  }
}

function textLines(node:Text,range:Range,clip:Rect,add:(node:Text,rect:Rect)=>void) {
  if (!node.data.trim()) return;
  range.selectNodeContents(node);
  const lines=range.getClientRects();
  if (lines.length===1) {
    add(node,bounds(lines[0]));
    return;
  }
  // Find the end of each visual line with Range so wrapping stays aligned to the real page.
  const characters=Array.from(node.data);
  const offsets=[0];
  for (const character of characters) offsets.push(offsets.at(-1)!+character.length);
  let start=0;
  for (const line of lines) {
    if (start>=characters.length || line.top>=bottom(clip)) break;
    let lo=start+1,hi=characters.length;
    range.setStart(node,offsets[start]);
    while (lo<hi) {
      const mid=Math.ceil((lo+hi)/2);
      range.setEnd(node,offsets[mid]);
      if (range.getClientRects().length<=1) lo=mid;
      else hi=mid-1;
    }
    add(document.createTextNode(node.data.slice(offsets[start],offsets[lo])),bounds(line));
    start=lo;
  }
}

function artwork(element:Element):Artwork|undefined {
  if (element instanceof HTMLImageElement) return {kind:'image',source:element};
  if (element instanceof SVGSVGElement) return {kind:'svg',source:element};
  if (element instanceof HTMLCanvasElement) return {kind:'canvas',source:element};
  if (element instanceof HTMLVideoElement) return {kind:'poster',source:element};
}

function siblingKey(el:Element) {
  if (el.matches('nav > button, nav > a')) return 'navigation-button';
  const kind=el.classList[0] || el.getAttribute('role') || '';
  return kind || el.matches('a,button,li') ? `${el.localName}:${kind}` : '';
}

function siblingGroup(container:Element) {
  const keys=new Map<string,PieceTask|undefined>();
  const seen=new Set<string>();
  for (const child of container.children) {
    const key=siblingKey(child);
    if (!key) continue;
    if (seen.has(key)) keys.set(key,undefined);
    else seen.add(key);
  }
  return keys;
}

export function capture(destination:HTMLElement,viewport:Rect) {
  finishEntranceAnimations(destination);
  const pieces:PieceTask[]=[];
  const range=document.createRange();
  let inspected=0;
  // Even on a dense screen the extra pieces are bounded. The planner merges the tail.
  const room=()=>pieces.length<600 && inspected<1300;
  function visit(element:Element,clip:Rect,opacity:number,z:number,nav:boolean,parent:PieceTask|undefined,group:Map<string,PieceTask|undefined>) {
    if (!room() || structural.has(element.tagName)) return;
    inspected++;
    const style=getComputedStyle(element);
    const alpha=Number(style.opacity);
    if (style.display==='none' || style.visibility!=='visible' || style.contentVisibility==='hidden' || alpha===0) return;
    const rect=bounds(element.getBoundingClientRect());
    const inView=visible(intersect(rect,clip));
    if (!inView && visible(rect)) return;
    nav ||= element.matches('header.top, header, nav, [role="navigation"]') && rect.y<160;
    if (!(element instanceof HTMLImageElement && element.dataset.coverPending==='true')) opacity*=alpha;
    // Keep sticky bars, positioned ornaments and badges above the regular flow.
    z=Number(style.zIndex)||z;
    const add=(content:Content,r:Rect,paint:Paint,alphaFactor=1):PieceTask => {
      const piece={...content,rect:r,clip,paint,opacity:opacity*alphaFactor,parent,nav,z};
      pieces.push(piece);
      return piece;
    };
    const size=parseFloat(style.fontSize);
    const clock=element.matches('.pm-clock')?element:undefined;
    const bigNumber=element.matches('.pm-number[data-pm-value]')&&size>=28&&element.getAttribute('data-pm-value');
    const groupedText=clock?.textContent||bigNumber;
    if (inView&&groupedText) {
      const digits=Array.from(element.querySelectorAll('.pm-digit > :first-child'),digit=>{
        range.selectNodeContents(digit);
        return bounds(range.getBoundingClientRect());
      }).filter(visible);
      const y=digits.length?Math.min(...digits.map(digit=>digit.y)):rect.y;
      const h=digits.length?Math.max(...digits.map(bottom))-y:rect.h;
      add({kind:'text',node:document.createTextNode(groupedText),size,live:clock},{...rect,y,h},copyPaint(style,typography));
      return;
    }
    const art=artwork(element);
    if (inView && art) {
      add({kind:'art',art},rect,copyPaint(style,artworkPaint));
      return;
    }
    const key=siblingKey(element);
    const borderCount=[style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth]
      .filter(width=>parseFloat(width)>0).length;
    const background=safeBackground(style.backgroundImage);
    const painted=!transparent(style.backgroundColor)||background!=='none'||style.boxShadow!=='none'||style.outlineStyle!=='none';
    const surface=inView&&rect.w>=viewport.w*.96&&rect.h>=viewport.h*.95&&element.matches(`${surfaceRoot},.pm-root`);
    const repeatable=group.has(key)&&rect.w>12&&rect.h>9&&!surface;
    if (inView && !surface && (painted||borderCount||repeatable)) {
      const kind=painted||borderCount>1?'box':borderCount===1?'line':'anchor';
      const paint=kind==='anchor'?{}:{...copyPaint(style,panelPaint),'background-image':background};
      const piece=add({kind},rect,paint);
      if (repeatable) {
        piece.master=group.get(key);
        if (!piece.master) group.set(key,piece);
      }
      parent=piece;
    }
    const clips = /^(hidden|clip|scroll|auto)$/;
    if (inView && (clips.test(style.overflowX) || clips.test(style.overflowY))) {
      const x=clips.test(style.overflowX),y=clips.test(style.overflowY);
      clip=intersect(clip,{x:x?rect.x:clip.x,y:y?rect.y:clip.y,w:x?rect.w:clip.w,h:y?rect.h:clip.h});
    }
    if (inView) {
      // Common generated decorations have a definite box. Preserve them without copying selectors.
      for (const pseudo of ['::before','::after']) {
        const s=getComputedStyle(element,pseudo);
        const alpha=Number(s.opacity);
        if (s.content!=='""' || s.position!=='absolute' || s.visibility!=='visible' || alpha===0 || s.animationName!=='none') continue;
        const w=parseFloat(s.width),h=parseFloat(s.height);
        if (!(w>0&&h>0) || (w>rect.w*1.5&&h>rect.h*1.5)) continue;
        const x=rect.x+(s.left!=='auto'?parseFloat(s.left):rect.w-w-(parseFloat(s.right)||0));
        const y=rect.y+(s.top!=='auto'?parseFloat(s.top):rect.h-h-(parseFloat(s.bottom)||0));
        const backgroundImage=safeBackground(s.backgroundImage);
        const geometry={x,y,w,h};
        if (visible(intersect(transformedBounds(geometry,s),clip)) && (!transparent(s.backgroundColor)||backgroundImage!=='none'||s.boxShadow!=='none')) {
          add({kind:'box'},geometry,{...copyPaint(s,panelPaint),'background-image':backgroundImage,transform:s.transform,'transform-origin':s.transformOrigin},alpha);
        }
      }
    }
    const text=(node:Text,r:Rect)=>{
      if (!room() || !node.data.trim() || !visible(intersect(r,clip))) return;
      const paint=copyPaint(style,typography);
      if (style.textOverflow==='ellipsis' && style.overflowX==='hidden') {
        r={...r,w:Math.min(r.w,right(clip)-r.x)};
        Object.assign(paint,{'text-overflow':'ellipsis',overflow:'hidden'});
      }
      add({kind:'text',node:node.cloneNode() as Text,size},r,paint);
    };
    if (element instanceof HTMLInputElement && element.type!=='password' && element.type!=='hidden' && inView) {
      const value=element.value||element.placeholder;
      if (value) {
        const r={x:rect.x+(parseFloat(style.paddingLeft)||0)+(parseFloat(style.borderLeftWidth)||0),
          y:rect.y,w:rect.w-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0),h:rect.h};
        const paint=copyPaint(style,typography);
        if (!element.value) paint.color=getComputedStyle(element,'::placeholder').color;
        add({kind:'text',node:document.createTextNode(value),size:parseFloat(style.fontSize)},r,{...paint,overflow:'hidden'});
      }
    }
    const siblings=siblingGroup(element);
    for (const child of element.childNodes) {
      if (!room()) break;
      if (child instanceof Element) visit(child,clip,opacity,z,nav,parent,siblings);
      else if (child instanceof Text) textLines(child,range,clip,text);
    }
  }
  const siblings=siblingGroup(destination);
  for (const child of destination.children) visit(child,viewport,1,0,false,undefined,siblings);
  return pieces;
}
