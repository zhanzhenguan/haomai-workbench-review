import {capture,intersect,pageReady,pageSurface,type Rect} from './snapshot';
import {clamp,createScene,createTools,cursorCount,div,ease,mix,point,icon,type Work,type Point} from './scene';
import {flyAway} from './flock';
import {createOpeningSound} from './sound';

const doorTime=820, sampleTime=800, orbitTime=1160, dataLimit=12_000;
const buildTime=6000, fadeTime=210, deadlineMargin=250, hardLimit=19_000;
const colors=['#ff643f','#9366ed','#35b6f5','#26b967','#f47879','#efb72a','#6955d9','#e86ab9',
  '#16815f','#3974f6','#ff9537','#14b9b9','#d55651','#a44beb','#69a832','#eb6590','#227acf','#22a796','#b23edd','#df7b28'];
const inputEvents=['pointerdown','pointerup','pointermove','pointercancel','mousedown','mouseup','mousemove','click','auxclick','dblclick',
  'contextmenu','keydown','keypress','keyup','wheel','touchstart','touchmove','touchend','touchcancel','dragstart','dragover','drop','beforeinput'];
const tau=2*Math.PI;
type Cursor = {
  node: SVGSVGElement; tool: ReturnType<typeof createTools>; x:number; y:number;
  lastTask: number; mode?:string; from?:Point; idle?:Point; staging?:Point;
};
type Sound=ReturnType<typeof createOpeningSound>;

function makeCursor(parent:HTMLElement,tools:HTMLElement,i:number):Cursor {
  const glyph=icon('M4 2.5 20 14.7l-7.5.8-3.5 6.3Z');
  glyph.classList.add('swarm-cursor');
  glyph.style.setProperty('--cursor-ink',colors[i]);
  // The same SVG switches between selection arrow, crosshair, text and pen tools.
  ['M12 3v18M3 12h18','M8 4h8M12 4v16M8 20h8','M6 17 16 4l4 4-10 13-5 1z M12 14l-6 4'].forEach(path=>glyph.append(icon(path).firstElementChild!));
  parent.append(glyph);
  return {node:glyph,tool:createTools(tools),x:0,y:0,lastTask:0};
}

function rulers(layer:HTMLElement,viewport:Rect) {
  const top=div('swarm-ruler swarm-ruler-top',layer),left=div('swarm-ruler swarm-ruler-left',layer);
  for (let x=100;x<viewport.w;x+=100) {
    const mark=div('swarm-ruler-number',top);
    mark.textContent=String(x);
    mark.style.left=`${x}px`;
  }
  for (let y=100;y<viewport.h;y+=100) {
    const mark=div('swarm-ruler-number',left);
    mark.textContent=String(y);
    mark.style.top=`${y}px`;
  }
  const corner=div('swarm-ruler-corner',layer);
  return (amount:number)=>{
    const edge=(amount-1)*20;
    point(top,0,edge);
    point(left,edge,0);
    point(corner,edge,edge);
  };
}

function penEnds(piece:Work['piece']):[Point,Point] {
  const {x,y,w,h}=piece.rect;
  const edge=['top','right','bottom','left'].find(side=>parseFloat(piece.paint['border-'+side])>0);
  if (edge==='left'||edge==='right') {
    const px=x+(edge==='right'?w:0);
    return [{x:px,y},{x:px,y:y+h}];
  }
  const py=y+(edge==='bottom'?h:0);
  return [{x,y:py},{x:x+w,y:py}];
}

function complete(task:Work) {
  const {node,piece,typing}=task;
  node.style.opacity=String(piece.opacity);
  if (piece.kind==='text'&&typing) {
    piece.node.data=typing.text;
    typing.caret.remove();
    node.style.transform='';
  }
}

function syncClock(pieces:ReturnType<typeof capture>) {
  for (const piece of pieces) {
    if (piece.kind==='text'&&piece.live?.isConnected) {
      const current=piece.live.textContent;
      if (current&&piece.node.data!==current) piece.node.data=current;
    }
  }
}

function buildPiece(cursor:Cursor,task:Work,progress:number,viewport:Rect,now:number,sound:Sound|undefined,elapsed:number) {
  const {piece,typing,node}=task;
  const rect=intersect(intersect(piece.rect,piece.clip),viewport);
  const target={x:rect.x,y:rect.y};
  const [a,b]=piece.kind==='line'?penEnds(piece):[target,{x:rect.x+rect.w,y:rect.y+rect.h}];
  const master=piece.master&&intersect(piece.master.rect,viewport);
  const approach=progress/.24;
  const position=clamp((progress-.24)/.76);
  const drag=ease(position/.67);
  const start=master?{x:master.x+master.w*.6,y:master.y+master.h*.5}:a;
  if (approach<1) {
    return travel(cursor.from!,start,approach);
  }
  if (!task.stage) {
    task.stage=1;
    sound?.cue('down',start.x);
  }
  const end={x:mix(a.x,b.x,drag),y:mix(a.y,b.y,drag)};
  if (master) {
    const t=ease((position-.14)/.62);
    if (position<.77) cursor.tool.duplicate(master,rect,t,task.copyLabel);
    else cursor.tool.draw(a,b,true);
    node.style.opacity=String(piece.opacity*ease((position-.72)/.28));
    if (position>=.77&&task.stage===1) {
      task.stage=2;
      sound?.cue('up',rect.x);
      sound?.cue('glass',rect.x,area(rect,viewport));
    }
    return {x:mix(start.x,rect.x+rect.w*.6,t),y:mix(start.y,rect.y+rect.h*.5,t),mode:'arrow'};
  }
  if (piece.kind==='line') {
    if (progress<.86) cursor.tool.pen(a,end);
    node.style.opacity=String(piece.opacity*ease((progress-.63)/.37));
    if (position>=.68&&task.stage===1) {task.stage=2;sound?.cue('up',b.x);}
    return {...end,mode:'pen'};
  }
  if (piece.kind==='text'&&typing) {
    const big=piece.size>=28;
    const step=clamp((position-.22)/(big?.35:.70));
    const char=typing.stops[Math.floor(step*typing.stops.length)-1]??0;
    if (char!==task.typed&&char) {
      piece.node.data=typing.text.slice(0,char);
      task.typed=char;
      sound?.cue(/\s/u.test(typing.text[char-1])?'space':'key',mix(a.x,b.x,step));
    }
    typing.caret.style.opacity=String((Math.floor(now/115)%2===0)?1:.2);
    const aligned=elapsed>1120?task.guide:undefined;
    const growth=big?Math.min(4,Math.floor(clamp((position-.60)/.36)*4)):0;
    if (growth!==(task.growth??0)) {
      task.growth=growth;
      sound?.cue('grow',a.x,growth);
    }
    if (big||aligned) {
      const grow=big?[.40,.54,.69,.84,1][growth]:1;
      const snap=aligned?5*(1-ease((position-.32)/.07)):0;
      const scaled=piece.rect.x*(1-grow)+(aligned?.axis==='x'?snap:0);
      const raised=(piece.rect.y+piece.rect.h/2)*(1-grow)+(aligned?.axis==='y'?snap:0);
      point(node,scaled,raised,` scale(${grow})`);
    }
    if (position<.29||big||piece.parent?.master) {
      const box=ease(position/.25);
      cursor.tool.draw(a,{x:mix(a.x,b.x,box),y:mix(a.y,b.y,box)},true);
    }
    if (position>=.26&&task.stage===1) {task.stage=2;sound?.cue('up',b.x);}
    if (aligned&&position>=.36&&task.stage===2) {task.stage=3;sound?.cue('snap',a.x);}
    node.style.opacity=String(piece.opacity*ease((position-.18)/.12));
    return {x:mix(a.x,b.x,position<.25?ease(position/.25):step),y:rect.y+rect.h*.64,mode:'text'};
  }
  if (position<.74) cursor.tool.draw(a,end);
  if (position>=.68&&task.stage===1) {
    task.stage=2;
    sound?.cue('up',b.x);
    if (piece.kind==='box'||piece.kind==='art') sound?.cue('glass',b.x,area(rect,viewport));
  }
  node.style.opacity=String(piece.opacity*ease((progress-.65)/.35));
  return {...end,mode:'cross'};
}

const area=(rect:Rect,viewport:Rect)=>clamp(Math.sqrt(rect.w*rect.h/(viewport.w*viewport.h))*3);

function travel(a:Point,b:Point,t:number) {
  const overshoot=1+2.35*(t-1)**3+1.35*(t-1)**2;
  const bow=Math.sin(t*Math.PI)*.095;
  return {x:mix(a.x,b.x,overshoot)+(b.y-a.y)*bow,y:mix(a.y,b.y,overshoot)-(b.x-a.x)*bow,mode:'arrow'};
}

export function createOpening(layer:HTMLElement,logo:SVGSVGElement,destination:HTMLElement,onDone:()=>void) {
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const options={capture:true,passive:false};
  const paper=div('swarm-paper',layer);
  const sceneHost=div('swarm-scene-host',layer);
  const overlay=div('swarm-overlays',layer),chrome=div('swarm-chrome',overlay);
  const tools=div('swarm-tools-layer',chrome),crew=div('swarm-crew',overlay);
  const cursors:Cursor[]=[];
  const canvas=div('swarm-canvas-surface',sceneHost);
  let frame=0, watchdog=0, running=false, disposed=false;
  let startAt=0, deadline=0, previousFrame=0, checked=false, nextProbe=0, nextSnapshot=0;
  const frameIntervals:number[]=[];
  let buildAt=0, fadeAt=0, canvasStage=0, chord=false, air=false;
  let viewport:Rect, mouse:Point|undefined;
  let sound:Sound|undefined;
  let scene:ReturnType<typeof createScene>|undefined, showRulers:ReturnType<typeof rulers>|undefined;
  let guides:HTMLDivElement[]=[];
  let clock:ReturnType<typeof capture>=[];
  const pendingArt:NonNullable<Work['picture']>[]=[];

  function captureInput(event:Event) {
    if (event.type==='pointermove' && event instanceof PointerEvent && event.pointerType==='mouse') mouse={x:event.clientX,y:event.clientY};
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }
  function dispose() {
    if (disposed) return;
    disposed=true;
    cancelAnimationFrame(frame);
    clearTimeout(watchdog);
    inputEvents.forEach(type=>window.removeEventListener(type,captureInput,options));
    document.removeEventListener('visibilitychange',checkVisibility);
    motion.removeEventListener('change',checkVisibility);
    paper.remove();
    sceneHost.remove();
    overlay.remove();
    sound?.close();
  }
  function finish(withFlock=false) {
    if (disposed) return;
    layer.hidden=true;
    try {
      dispose();
      if (withFlock) flyAway(cursors,mouse);
    } catch (error) {
      console.warn('[swarm-opening] 交还页面时出错',error);
    } finally { onDone(); }
  }
  function setDeadline(at:number) {
    deadline=Math.min(at,startAt+hardLimit);
    clearTimeout(watchdog);
    watchdog=window.setTimeout(()=>finish(),Math.max(0,deadline-performance.now()));
  }
  function fail(error:unknown) {
    console.warn('[swarm-opening] 搭建开场时出错',error);
    finish();
  }
  function checkVisibility() {
    if (document.hidden||motion.matches) finish();
  }
  function updateSurface() {
    const surface=pageSurface(destination);
    if (surface) {
      layer.style.setProperty('--swarm-paper',surface.background);
      layer.style.setProperty('--swarm-ink',surface.ink);
    }
  }
  function move(cursor:Cursor,x:number,y:number,mode='arrow',angle=0) {
    cursor.x=x;cursor.y=y;
    point(cursor.node,x-11,y-10,angle?` rotate(${angle}rad)`:'');
    if (mode!==cursor.mode) {
      cursor.mode=mode;
      cursor.node.dataset.tool=mode;
    }
  }
  function orbit(now:number) {
    const elapsed=now-startAt, radius=Math.min(140,viewport.w*.32,viewport.h*.32);
    const cx=viewport.w/2,cy=viewport.h/2;
    cursors.forEach((cursor,i)=>{
      const base=tau*i/cursorCount;
      const progress=ease((elapsed-(i%4)*22)/380);
      const angle=base+tau*elapsed/880;
      const edge=42+(i%3)*12;
      const x=[-edge,viewport.w+edge,cx+Math.cos(base)*viewport.w*.45,cx+Math.cos(base)*viewport.w*.46][i%4];
      const y=[cy+Math.sin(base)*viewport.h*.45,cy+Math.sin(base)*viewport.h*.46,-edge,viewport.h+edge][i%4];
      move(cursor,mix(x,cx+Math.cos(angle)*radius,progress),mix(y,cy+Math.sin(angle)*radius,progress),'arrow',angle+3.72);
    });
  }
  function startFade(now:number,reason:string) {
    if (fadeAt) return;
    fadeAt=now;
    layer.dataset.swarmOpening='fade';
    layer.dataset.swarmFinish=reason;
    cursors.forEach(cursor=>cursor.tool.hide());
  }
  function paintBuild(now:number) {
    const active=scene!, elapsed=now-buildAt;
    logo.style.opacity=String(1-ease(elapsed/250));
    logo.style.transform=`translate(-50%,-50%) scale(${mix(1,.47,ease(elapsed/250))})`;
    showRulers?.(ease(elapsed/340));
    const positions=cursors.map((cursor,i)=>{
      const rest=cursor.idle??={x:cursor.x,y:cursor.y};
      const phase=now/370+i;
      const wait=cursor.lastTask||cursor.from?rest:cursor.staging??=rest;
      const fly=travel(rest,wait,clamp(elapsed/(510+i%5*37)));
      const hover={x:fly.x+3*Math.cos(phase),y:fly.y+3*Math.sin(phase),mode:'arrow'};
      const lane=active.lanes[i];
      if (!lane) {
        const index=i-active.lanes.length,{axis,at}=active.guides[index];
        const guide=guides[index],start=205+index*85;
        const pull=ease((elapsed-start-150)/310);
        const entry=axis==='x'?{x:16,y:114}:{x:viewport.w*.75,y:16};
        if (elapsed<start) return hover;
        const origin=cursor.from??={x:cursor.x,y:cursor.y};
        if (elapsed<start+150) return travel(origin,entry,(elapsed-start)/150);
        const coordinate=mix(axis==='x'?entry.x:entry.y,at,pull);
        point(guide,axis==='x'?coordinate:0,axis==='y'?coordinate:0);
        guide.style.opacity=String(.78*ease(pull*4));
        if (cursor.lastTask===0) {cursor.lastTask=1;sound?.cue('down',entry.x);}
        if (pull===1) {
          if (cursor.lastTask===1) {
            cursor.lastTask=2;
            const x=axis==='x'?at:entry.x;
            sound?.cue('up',x);sound?.cue('snap',x);
          }
          const coast=ease((elapsed-start-460)/950);
          return axis==='x'?{x:at-48*coast+Math.cos(phase)*4,y:entry.y+100*coast,mode:'arrow'}
            :{x:entry.x+75*coast,y:at+111*coast+Math.sin(phase)*4,mode:'arrow'};
        }
        return {x:axis==='x'?coordinate:entry.x,y:axis==='y'?coordinate:entry.y,mode:'arrow'};
      }
      cursor.tool.hide();
      while (lane[cursor.lastTask]?.end<=elapsed) complete(lane[cursor.lastTask++]);
      if (i===0&&elapsed<705) {
        const a={x:21,y:21}, b={x:viewport.w-2,y:viewport.h-23};
        if (elapsed<165) {
          const origin=cursor.from??={x:cursor.x,y:cursor.y};
          return travel(origin,a,elapsed/165);
        }
        const drag=ease((elapsed-165)/410);
        const end={x:mix(a.x,b.x,drag),y:mix(a.y,b.y,drag)};
        if (!canvasStage) {canvasStage=1;sound?.cue('down',a.x);}
        if (elapsed<580) cursor.tool.draw(a,end);
        else if (canvasStage===1) {canvasStage=2;sound?.cue('up',b.x);sound?.cue('glass',b.x,1);}
        canvas.style.opacity=String(ease((elapsed-570)/135));
        if (elapsed>560) cursor.idle=b;
        return {...end,mode:'cross'};
      }
      const task=lane[cursor.lastTask];
      const start=Math.max(task?.start??0,i===0?705:0);
      if (!task || elapsed<start) return hover;
      if (!cursor.from || cursor.node.dataset.swarmTask!==String(cursor.lastTask)) {
        cursor.from={x:cursor.x,y:cursor.y};
        cursor.node.dataset.swarmTask=String(cursor.lastTask);
      }
      const next=buildPiece(cursor,task,clamp((elapsed-start)/(task.end-start)),viewport,now,sound,elapsed);
      cursor.idle=next;
      return next;
    });
    // Share a tight area without stacking tools on top of one another.
    for (let pass=0;pass<3;pass++) for (let i=0;i<positions.length;i++) for (let j=i+1;j<positions.length;j++) {
      const a=positions[i],b=positions[j],dx=a.x-b.x,dy=a.y-b.y;
      if (Math.abs(dx)>=24||Math.abs(dy)>=24) continue;
      const gap=Math.hypot(dx,dy);
      if (gap>=24) continue;
      const shove=(24-gap)*.5, x=gap>.01?dx/gap:Math.cos(i+j), y=gap>.01?dy/gap:Math.sin(i+j);
      a.x+=x*shove;a.y+=y*shove;b.x-=x*shove;b.y-=y*shove;
    }
    positions.forEach(({x,y,mode},i)=>move(cursors[i],x,y,mode));
    active.tail.style.opacity=String(ease((elapsed-(buildTime-440))/260));
  }
  function probeArtwork(now:number) {
    if (!scene) return;
    const elapsed=now-buildAt;
    if (now>=nextProbe) {
      nextProbe=now+72;
      for (const lane of scene.lanes) for (const task of lane) {
        if (!task.picture) continue;
        const round=task.piece.nav?task.end:Math.max(task.end,buildTime*.60+task.start*.18);
        if (elapsed>=round) task.picture.reveal(now);
      }
      if (elapsed>=buildTime*.83) scene.tailArt.forEach(art=>art.reveal(now));
    }
    pendingArt.forEach(art=>art.paint(now));
  }
  function tick(now:number) {
    if (disposed) return;
    try {
      const elapsed=now-startAt;
      if (now>=deadline) return finish();
      if (now>=deadline-fadeTime-35&&!fadeAt) startFade(now,'deadline');
      if (!fadeAt && !buildAt) {
        orbit(now);
        if (!air&&elapsed<170) air=sound?.cue('air',viewport.w/2)??false;
        const dataWaitEnded=elapsed>=dataLimit;
        if (!checked && elapsed>=doorTime) {
          if (previousFrame) frameIntervals.push(now-previousFrame);
          previousFrame=now;
          if (elapsed>=doorTime+sampleTime && frameIntervals.length) {
            checked=true;
            frameIntervals.sort((a,b)=>a-b);
            const median=(frameIntervals[Math.floor((frameIntervals.length-1)/2)]+frameIntervals[Math.floor(frameIntervals.length/2)])/2;
            if (median>50) startFade(now,'slow');
          }
        }
        if (!fadeAt && checked) {
          if (!scene && (now>=nextSnapshot || dataWaitEnded)) {
            nextSnapshot=now+120;
            const pieces=pageReady(destination)?capture(destination,viewport):[];
            if (pieces.length) {
              clock=pieces.filter(piece=>piece.kind==='text'&&piece.live);
              scene=createScene(sceneHost,pieces,viewport,buildTime);
              scene.lanes.forEach(lane=>lane.forEach(task=>{if(task.picture)pendingArt.push(task.picture);}));
              pendingArt.push(...scene.tailArt);
              showRulers=rulers(chrome,viewport);
              guides=scene.guides.map(({axis})=>{
                const guide=div('swarm-guide',chrome);
                guide.dataset.axis=axis;
                return guide;
              });
              updateSurface();
            }
          }
          if (scene && elapsed>=orbitTime) {
            buildAt=performance.now();
            setDeadline(buildAt+buildTime+fadeTime+deadlineMargin);
            layer.dataset.swarmOpening='build';
            cursors.forEach((cursor,i)=>{
              const first=scene!.lanes[i]?.[0]?.piece.rect;
              const x=viewport.w*((i%6)+.5)/6,y=viewport.h*(.13+Math.floor(i/6)*.25);
              cursor.staging={x:mix(x,first?.x??x,.22),y:mix(y,first?.y??y,.20)};
            });
            sound?.cue('scatter',viewport.w/2);
          }
        }
        if (!buildAt && dataWaitEnded) startFade(now,'data-timeout');
      } else if (!fadeAt && buildAt) {
        paintBuild(now);
        if (!chord&&now>=buildAt+buildTime-340&&now+340<deadline-fadeTime) {
          chord=true;
          sound?.cue('chord',viewport.w/2);
        }
        if (now>=buildAt+buildTime) startFade(now,'complete');
      }
      if (buildAt&&now-buildAt>buildTime-500) syncClock(clock);
      if (buildAt) probeArtwork(now);
      if (fadeAt) {
        const t=clamp((now-fadeAt)/fadeTime);
        const complete=layer.dataset.swarmFinish==='complete';
        if (complete) {
          const opacity=String(1-t);
          paper.style.opacity=opacity;
          sceneHost.style.opacity=opacity;
          chrome.style.opacity=opacity;
        } else layer.style.opacity=String(1-t);
        if (t===1) return finish(complete);
      }
      frame=requestAnimationFrame(tick);
    } catch (error) { fail(error); }
  }

  updateSurface();
  inputEvents.forEach(type=>window.addEventListener(type,captureInput,options));
  document.addEventListener('visibilitychange',checkVisibility);
  motion.addEventListener('change',checkVisibility);
  return {
    start() {
      if (running||disposed) return;
      running=true;
      try {
        startAt=performance.now();
        setDeadline(startAt+dataLimit+fadeTime+deadlineMargin);
        viewport={x:0,y:0,w:innerWidth,h:innerHeight};
        updateSurface();
        try { sound=createOpeningSound(viewport.w); }
        catch { /* Audio is optional, including browsers without Web Audio support. */ }
        for (let i=0;i<cursorCount;i++) cursors.push(makeCursor(crew,tools,i));
        layer.dataset.swarmOpening='orbit';
        orbit(startAt);
        frame=requestAnimationFrame(tick);
      } catch (error) { fail(error); }
    },
    dispose
  };
}
