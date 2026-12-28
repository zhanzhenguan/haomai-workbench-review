import {createContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {api} from '../../utils/api';
import {Avatar} from '../../components/Avatar';
import '../../styles/admin/login-door.css';

export type LoginArrival = {
  deferred: boolean;
  take<T>(path: string): Promise<T> | undefined;
  ready(): void;
};
export const LoginArrivalContext = createContext<LoginArrival | null>(null);
export type PrefetchedRead = {
  peek<T>(path: string): T | undefined;
  take<T>(path: string, fetchFresh: () => Promise<T>): Promise<T> | undefined;
};
export const PrefetchedReadContext = createContext<PrefetchedRead | null>(null);

const openingKey = 'haomai.opening-seen';
const openingCooldown = 10 * 60_000;
export function claimOpeningDoor(force = false) {
  if (!canPlayLoginDoor()) return false;
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem(openingKey));
    if (!force && last > 0 && now - last >= 0 && now - last < openingCooldown) return false;
    sessionStorage.setItem(openingKey, String(now));
  } catch { /* Storage can be disabled in the browser or host. */ }
  return true;
}

const openingDelay = 1410;
const coverDuration = 760;
const sweepLead = 650;
const readinessLimit = 1500;
const closingDuration = 820;
const doorEase = 'cubic-bezier(.7,0,.2,1)';
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)');
export const canPlayLoginDoor = () => !document.hidden && !reduceMotion().matches;

type Origin = {
  left: number; top: number; width: number; clip: string;
  welcomeX: number; welcomeY: number; black: string; gold: string; text: string; muted: string;
};
type Door = {
  user: CurrentUser;
  destination: string;
  phase: 'welcome' | 'opening' | 'covered' | 'closing' | 'skipped';
  origin?: Origin;
  startup?: boolean;
  arrival: LoginArrival;
  painted(phase: Door["phase"]): void;
};

function measureOrigin(card: HTMLElement): Origin | undefined {
  const avatar = card.querySelector<HTMLElement>('.login-who-dock .person-avatar');
  if (!card.isConnected || !avatar) return;
  const rect = card.getBoundingClientRect(), face = avatar.getBoundingClientRect();
  const style = getComputedStyle(card);
  const clip = 'inset(' + [
    Math.max(0, rect.top), Math.max(0, innerWidth - rect.right),
    Math.max(0, innerHeight - rect.bottom), Math.max(0, rect.left)
  ].map(v => v + 'px').join(' ') + ' round ' + style.borderTopLeftRadius + ')';
  return {
    left: rect.left, top: rect.top, width: rect.width, clip,
    welcomeX: face.left, welcomeY: face.top,
    black: style.backgroundColor, gold: style.getPropertyValue('--gold'),
    text: style.getPropertyValue('--on-black'), muted: style.getPropertyValue('--on-mut')
  };
}

export function useLoginDoor() {
  const [door, setDoor] = useState<Door>();
  const current = useRef<{cancel(): boolean; finish(): void; stop(): void}>();
  useEffect(() => {
    const media = reduceMotion();
    const skip = () => { if (!canPlayLoginDoor()) current.current?.finish(); };
    document.addEventListener('visibilitychange', skip);
    media.addEventListener('change', skip);
    return () => {
      document.removeEventListener('visibilitychange', skip);
      media.removeEventListener('change', skip);
      current.current?.stop();
    };
  }, []);

  function begin(options: {
    user: CurrentUser;
    card: HTMLElement | null;
    startup?: boolean;
    destination: string;
    requestPath?: string;
    arrive: () => void;
  }) {
    const {user, card, startup, destination, requestPath, arrive} = options;
    if ((!startup && !card) || !canPlayLoginDoor()) {
      arrive();
      return false;
    }
    current.current?.stop();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
    let phase: Door['phase'] = startup ? 'covered' : 'welcome';
    const minimumCover = startup ? 1500 : sweepLead;
    let origin: Origin | undefined;
    let ready = false, mounted = false, used = false, stopped = false;
    let openingStarted = false, closingStarted = false;
    let coveredAt = 0;
    const request = requestPath ? api<unknown>(requestPath,{timeoutMs:requestPath.split('?')[0]==='/workspace'?60000:undefined}) : undefined;

    const stop = () => {
      stopped = true;
      timers.forEach(clearTimeout);
      current.current = undefined;
    };
    const navigate = () => {
      if (mounted) return;
      mounted = true;
      arrive();
    };
    const finish = () => {
      if (stopped) return;
      stop();
      navigate();
      setDoor(undefined);
    };
    const render = () => setDoor({user, destination, phase, origin, startup, arrival, painted});
    const skip = () => {
      if (stopped || phase === 'skipped') return;
      if (mounted) return finish();
      timers.forEach(clearTimeout);
      phase = 'skipped';
      origin = undefined;
      render();
      navigate();
      after(readinessLimit, finish);
    };
    const closeWhenReady = () => {
      if (stopped || phase !== 'covered') return;
      const elapsed = performance.now() - coveredAt;
      if (elapsed < minimumCover || (!ready && elapsed < readinessLimit)) return;
      phase = 'closing';
      render();
    };
    function painted(paintedPhase: Door["phase"]) {
      if (stopped || paintedPhase !== phase) return;
      if (phase === 'opening' && !openingStarted) {
        openingStarted = true;
        after(coverDuration, () => {
          cover();
        });
      } else if (phase === 'closing' && !closingStarted) {
        closingStarted = true;
        after(closingDuration, finish);
      }
    }
    function cover() {
      phase = 'covered';
      coveredAt = performance.now();
      render();
      navigate();
      after(minimumCover + 1, closeWhenReady);
      if (readinessLimit > minimumCover) after(readinessLimit + 1, closeWhenReady);
    }
    const markReady = () => {
      if (stopped) return;
      ready = true;
      if (phase === 'skipped' && used) return finish();
      closeWhenReady();
    };
    const arrival: LoginArrival = {
      deferred: true,
      take<T>(path: string) {
        if (path !== requestPath || used || stopped) return;
        used = true;
        return request as Promise<T> | undefined;
      },
      ready: markReady
    };
    // The destination keeps its existing error UI and consumes the rejected request.
    void request?.catch(markReady);

    current.current = {
      finish:skip, stop,
      cancel() {
        if (phase !== 'welcome') return false;
        stop();
        setDoor(undefined);
        return true;
      }
    };
    if (startup) {
      cover();
      return true;
    }
    render();
    after(openingDelay, () => {
      origin = card ? measureOrigin(card) : undefined;
      if (!origin || !canPlayLoginDoor()) return skip();
      phase = 'opening';
      render();
    });
    return true;
  }

  return {door, begin, cancel: () => current.current?.cancel() ?? true, clear: () => {
    current.current?.stop();
    setDoor(undefined);
  }};
}

export function LoginDoor({door}: {door: Door}) {
  const curtain = useRef<HTMLDivElement>(null), orb = useRef<HTMLElement>(null);
  const sweep = useRef<HTMLElement>(null), edge = useRef<HTMLElement>(null);
  const welcome = useRef<HTMLDivElement>(null), destination = useRef('');
  const origin = door.origin;
  useLayoutEffect(() => {
    if (!origin) {
      if (!door.startup || !welcome.current) return;
      const label = welcome.current;
      const scale = Math.min(1.7, (innerWidth - 32) / label.offsetWidth);
      const x = (innerWidth - label.offsetWidth * scale) / 2;
      const y = (innerHeight - label.offsetHeight * scale) / 2 - 20;
      destination.current = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
      label.style.transform = destination.current;
      const animations = [
        label.animate([{transform:'translateY(40px) ' + destination.current,opacity:0},{transform:destination.current,opacity:1}],{duration:620,delay:220,fill:'both',easing:doorEase}),
        label.querySelector('.person-avatar')!.animate([{transform:'scale(.85)'},{transform:'scale(1.25)',offset:.55},{transform:'scale(1)'}],{duration:560,delay:300,fill:'backwards',easing:doorEase}),
        orb.current!.animate([{transform:'scale(1)',opacity:.6},{transform:'scale(3)',opacity:1}],{duration:1600,fill:'forwards'})
      ];
      return () => animations.forEach(a => a.cancel());
    }
    const panel = curtain.current!, label = welcome.current!;
    const scale = Math.min(1.7, (innerWidth - 32) / label.offsetWidth);
    const x = (innerWidth - label.offsetWidth * scale) / 2 - origin.welcomeX;
    const y = (innerHeight - label.offsetHeight * scale) / 2 - 20 - origin.welcomeY;
    destination.current = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
    const animations = [
      panel.animate([{clipPath:origin.clip},{clipPath:'inset(0px round 0px)'}], {duration:720,easing:doorEase,fill:'both'}),
      orb.current!.animate([{transform:'scale(2.1)',opacity:1},{transform:'scale(5)',opacity:.9}], {duration:1100,easing:'cubic-bezier(.16,1,.3,1)',fill:'forwards'}),
      label.animate([{transform:'none'},{transform:destination.current}], {duration:760,easing:doorEase,fill:'forwards'})
    ];
    door.painted('opening');
    return () => animations.forEach(a => a.cancel());
  }, [origin,door.startup,door.phase==='skipped']);
  useLayoutEffect(() => {
    if (door.phase !== 'covered') return;
    // The sweep remains mounted until it clears the edge, even if the panel has begun to rise.
    sweep.current!.animate([{transform:'translateX(-120%) skewX(-16deg)'},{transform:'translateX(360%) skewX(-16deg)'}], {duration:800,delay:door.startup?900:0,easing:'cubic-bezier(.4,0,.2,1)',fill:'both'});
  }, [door.phase]);
  useLayoutEffect(() => {
    if (door.phase !== 'closing') return;
    const animations = [
      edge.current!.animate([{opacity:0},{opacity:1}], {duration:200,fill:'forwards'}),
      curtain.current!.animate([{transform:'none'},{transform:'translateY(-101%)'}], {duration:closingDuration,easing:doorEase,fill:'forwards'}),
      welcome.current!.animate([{transform:destination.current,opacity:1},{transform:'translateY(-260px) ' + destination.current,opacity:0}], {duration:620,easing:'cubic-bezier(.6,0,.4,1)',fill:'forwards'})
    ];
    door.painted('closing');
    return () => animations.forEach(a => a.cancel());
  }, [door.phase]);
  if (door.phase==='skipped' || (!origin && !door.startup)) return null;
  const palette = origin ? {
    '--door-black':origin.black, '--door-gold':origin.gold, '--door-text':origin.text, '--door-muted':origin.muted
  } as CSSProperties : undefined;
  return <div className={door.startup?"login-door login-door-startup":"login-door"} data-login-door={door.phase} style={palette} aria-hidden="true">
    <div className="login-door-panel" ref={curtain}>
      <i className="login-door-orb" ref={orb} style={origin?{left:origin.left + origin.width - 120,top:origin.top - 60}:undefined}/>
      <i className="login-door-sweep" ref={sweep}/>
      <i className="login-door-edge" ref={edge}/>
    </div>
    {door.startup && <OpeningMark exiting/>}
    <div className="login-door-welcome" ref={welcome} style={origin?{left:origin.welcomeX,top:origin.welcomeY}:undefined}>
      <Avatar user={door.user} size={44}/>
      <div><b>{'欢迎回来，' + door.user.name}</b><small><LoginBars/>{door.destination}</small></div>
    </div>
  </div>;
}

function OpeningMark({exiting=false}: {exiting?:boolean}) {
  return <div className="login-opening-mark" data-exiting={exiting}>
    <svg width="72" height="72" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="1" y="7" width="4" height="7" rx="2"/>
      <rect x="8" y="2" width="4" height="16" rx="2"/>
      <rect x="15" y="5" width="4" height="10" rx="2"/>
    </svg>
    <span>正在打开好麦…</span>
  </div>;
}

export function OpeningDoor({leaving,onClose}: {leaving?:boolean;onClose?:()=>void}) {
  return <div className="login-door login-door-startup" data-login-opening={leaving?'leaving':'loading'} role={leaving?undefined:'status'} aria-hidden={leaving||undefined} onAnimationEnd={e=>{if(leaving&&e.animationName==='login-opening-leave')onClose?.();}}>
    <div className="login-door-panel"><i className="login-door-orb"/>{leaving&&<i className="login-door-edge"/>}</div>
    <OpeningMark/>
  </div>;
}

export function LoginBars() {
  return <span className="login-bars" aria-hidden="true"><i/><i/><i/></span>;
}
