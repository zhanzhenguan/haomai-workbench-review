import {useLayoutEffect,useRef,type RefObject} from 'react';
import {canPlayLoginDoor} from '../features/auth/LoginDoor';
import {createOpening} from './engine';
import {currentMotion} from '../features/motion/motion-preference';
import './opening.css';

export function swarmOpeningEnabled() {
  if (currentMotion()==='low'||!canPlayLoginDoor()) return false;
  try { return localStorage.getItem('haomai.swarm-opening') !== 'off'; }
  catch { return true; }
}

export function SwarmOpening({destination,theme,closing,onDone}: {
  destination: RefObject<HTMLDivElement>;
  theme: string;
  closing: boolean;
  onDone: () => void;
}) {
  const layer=useRef<HTMLDivElement>(null), logo=useRef<SVGSVGElement>(null);
  const opening=useRef<ReturnType<typeof createOpening>>();
  const done=useRef(onDone);
  done.current=onDone;
  useLayoutEffect(()=>{
    const element=layer.current!;
    try {
      if (!swarmOpeningEnabled()) {
        element.hidden=true;
        done.current();
        return;
      }
      const controller=createOpening(element,logo.current!,destination.current!,()=>done.current());
      opening.current=controller;
      return ()=>{controller.dispose();opening.current=undefined;};
    } catch (error) {
      console.warn('[swarm-opening] 无法创建开场画布',error);
      element.hidden=true;
      done.current();
    }
  },[destination]);
  useLayoutEffect(()=>{if(closing)opening.current?.start();},[closing]);

  return <div className="swarm-opening" data-swarm-opening="covered" data-swarm-theme={theme} aria-hidden="true" ref={layer}>
    <svg className="swarm-logo" width="56" height="56" viewBox="0 0 20 20" ref={logo}>
      <rect x="1" y="7" width="4" height="7" rx="2"/>
      <rect x="8" y="2" width="4" height="16" rx="2"/>
      <rect x="15" y="5" width="4" height="10" rx="2" fill="#f5a623" className="swarm-logo-gold"/>
    </svg>
  </div>;
}
