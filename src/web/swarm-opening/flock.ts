import {clamp,div,ease,mix,point,type Point} from './scene';
import {currentMotion,subscribeMotion} from '../features/motion/motion-preference';

const followTime=3180, exitTime=880, cleanupTime=4400;
type Bird=Point&{node:SVGSVGElement;vx:number;vy:number;heading:number;exit?:Point};

export function flyAway(cursors:{node:SVGSVGElement;x:number;y:number}[],mouse?:Point) {
  if(currentMotion()==='low')return;
  const layer=div('swarm-flock');
  layer.dataset.swarmFlock='follow';
  layer.setAttribute('aria-hidden','true');
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const started=performance.now();
  let last=started, pointerAt=started, rush=0, frame=0, watchdog=0, stopped=false;
  const birds:Bird[]=cursors.map(({node,x,y},i)=>{
    const heading=i*2.39996;
    node.dataset.tool='arrow';
    layer.append(node);
    return {node,x,y,vx:Math.cos(heading)*65,vy:Math.sin(heading)*65,heading};
  });
  const limit=(speed:number,maximum:number)=>Math.min(1,maximum/Math.max(1,speed));

  function moveMouse(event:PointerEvent) {
    if (event.pointerType!=='mouse') return;
    const now=performance.now();
    const next={x:event.clientX,y:event.clientY};
    if (mouse) {
      const speed=Math.hypot(next.x-mouse.x,next.y-mouse.y)/Math.max(8,now-pointerAt);
      if (speed>.75) rush=Math.max(rush,clamp((speed-.75)/1.1));
    }
    mouse=next;
    pointerAt=now;
  }
  function stop() {
    if (stopped) return;
    stopped=true;
    cancelAnimationFrame(frame);
    clearTimeout(watchdog);
    window.removeEventListener('pointermove',moveMouse);
    document.removeEventListener('visibilitychange',visibility);
    motion.removeEventListener('change',visibility);
    unsubscribe();
    layer.remove();
  }
  function visibility() {
    if (document.hidden||motion.matches||currentMotion()==='low') stop();
  }
  function steer(dt:number,elapsed:number) {
    const target=mouse??{x:innerWidth/2,y:innerHeight*.62};
    const ax=Math.min(Math.max(70,target.x),Math.max(70,innerWidth-70));
    const ay=Math.min(Math.max(70,target.y),Math.max(70,innerHeight-70));
    const velocities=birds.map((bird,i)=>{
      const dx=ax-bird.x,dy=ay-bird.y;
      const distance=Math.max(1,Math.hypot(dx,dy));
      const radius=67+(i%5)*8;
      const pull=Math.max(-3,Math.min(5,(distance-radius)/34));
      let x=(dx*pull+dy*1.2)*145/distance,y=(dy*pull-dx*1.2)*145/distance;
      let vx=0,vy=0,neighbors=0;
      birds.forEach((other,j)=>{
        if (j===i) return;
        const sx=bird.x-other.x,sy=bird.y-other.y;
        const gap=Math.max(1,Math.hypot(sx,sy));
        if (gap<44) {
          const force=(44-gap)*28;
          x+=sx/gap*force;
          y+=sy/gap*force;
        }
        if (gap<114) {
          vx+=other.vx;vy+=other.vy;neighbors++;
        }
      });
      if (neighbors) {
        x+=(vx/neighbors-bird.vx)*1.45;
        y+=(vy/neighbors-bird.vy)*1.45;
      }
      if (rush && mouse) {
        const sx=bird.x-mouse.x,sy=bird.y-mouse.y;
        const gap=Math.max(1,Math.hypot(sx,sy));
        const impulse=rush*Math.max(0,245-gap)*7/gap;
        x+=sx*impulse; y+=sy*impulse;
      }
      const wave=elapsed/570+i*2.39996;
      const damping=Math.exp(-1.6*dt);
      return {x:(bird.vx+(x+Math.cos(wave)*58)*dt)*damping,y:(bird.vy+(y+Math.sin(wave)*58)*dt)*damping};
    });
    const maximum=mix(410,710,rush);
    birds.forEach((bird,i)=>{
      const {x,y}=velocities[i], scale=limit(Math.hypot(x,y),maximum);
      bird.vx=x*scale;bird.vy=y*scale;
      bird.x+=bird.vx*dt;bird.y+=bird.vy*dt;
    });
    // Correct residual overlaps after integration, including after a fast mouse sweep.
    for (let i=0;i<birds.length;i++) for (let j=i+1;j<birds.length;j++) {
      const a=birds[i],b=birds[j];
      const dx=a.x-b.x,dy=a.y-b.y,gap=Math.hypot(dx,dy);
      if (gap>=20) continue;
      const shove=(20-gap)*.52;
      const x=gap>.01?dx/gap:Math.cos(i+j),y=gap>.01?dy/gap:Math.sin(i+j);
      a.x+=x*shove;a.y+=y*shove;
      b.x-=x*shove;b.y-=y*shove;
    }
    rush*=Math.exp(-3.3*dt);
  }
  function exit(elapsed:number,dt:number) {
    const t=clamp((elapsed-followTime)/exitTime);
    birds.forEach((bird,i)=>{
      if (!bird.exit) {
        const angle=Math.atan2(bird.y-innerHeight/2,bird.x-innerWidth/2)+(i%4-1.5)*.33;
        bird.exit={x:Math.cos(angle)*(innerWidth+130)*2,y:Math.sin(angle)*(innerHeight+130)*2};
      }
      bird.vx=mix(bird.vx,bird.exit.x,clamp(dt*(2+t*9)));
      bird.vy=mix(bird.vy,bird.exit.y,clamp(dt*(2+t*9)));
      bird.x+=bird.vx*dt;bird.y+=bird.vy*dt;
      bird.node.style.opacity=String(1-ease((t-.7)/.3));
    });
  }
  function tick(now:number) {
    if (stopped) return;
    try {
      const elapsed=now-started,dt=Math.min(.036,(now-last)/1000);
      last=now;
      if (elapsed>=followTime+exitTime) return stop();
      if (elapsed<followTime) steer(dt,elapsed);
      else {
        layer.dataset.swarmFlock='exit';
        exit(elapsed,dt);
      }
      birds.forEach(bird=>{
        const angle=Math.atan2(bird.vy,bird.vx);
        const change=Math.atan2(Math.sin(angle-bird.heading),Math.cos(angle-bird.heading));
        bird.heading+=change*Math.min(1,dt*13);
        point(bird.node,bird.x-11,bird.y-10,` rotate(${bird.heading+2.15}rad)`);
      });
      frame=requestAnimationFrame(tick);
    } catch (error) {
      stop();
      console.warn('[swarm-opening] 光标收尾时出错',error);
    }
  }
  const unsubscribe=subscribeMotion(visibility);
  try {
    document.body.append(layer);
    window.addEventListener('pointermove',moveMouse,{passive:true});
    document.addEventListener('visibilitychange',visibility);
    motion.addEventListener('change',visibility);
    watchdog=window.setTimeout(stop,cleanupTime);
    frame=requestAnimationFrame(tick);
  } catch (error) {
    stop();
    throw error;
  }
}
