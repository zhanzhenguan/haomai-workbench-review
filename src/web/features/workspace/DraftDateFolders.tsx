import {CoverImage} from '../../components/CoverImage';
import {AnimatePresence, motion, useIsPresent} from 'framer-motion';
import {startTransition, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent,type ReactNode} from 'react';
import '../../generated/DraftDates.css';
import {FolderCelebration} from '../publish/PublishDateControls';
import {canMove, PageNumber} from '../motion/PageMotion';
import type {DraftDate} from '../../utils/draft-dates';

type Arrival = {id: string; img?: string};
type Model = {
  kind?:'publish'|'dedup'|'review';
  locked?:boolean;
  controls?:ReactNode;
  restored?:{days:string[];token:number};
  celebration?:{key:string;days:string[];token:string};
  celebrated?:()=>void;
  departures?:string[];
  dates: DraftDate[];
  active?: string;
  requested?: string;
  arrivals: Arrival[];
  pick: (key: string, animate: boolean) => void;
  finish: () => void;
  importDay?: () => void;
};

const ease = 'cubic-bezier(.16,1,.3,1)';
const folderEase = [.16, 1, .3, 1] as const;
const flightEase = 'cubic-bezier(.2,.9,.25,1)';
const cardText = '.cap,.acts,.hacts,.draft-keep,.note,.draft-storage-card,.export-match,.card > .bp';
const folderSize = {maxWidth: 200, marginRight: 18, opacity: 1};
const cardAnimations = new WeakMap<HTMLElement, Animation>();
const collapsed = {maxWidth: 0, marginRight: 0, opacity: 0};

function DateFolder({date, selected, pick, moveFocus, reduced, dedup, locked, celebration,celebrated}: {
  date: DraftDate;
  selected: boolean;
  pick: () => void;
  moveFocus: (event: KeyboardEvent<HTMLButtonElement>) => void;
  reduced: boolean;
  dedup: boolean;
  locked?: boolean;
  celebration?:Model['celebration'];
  celebrated?:()=>void;
}) {
  const present = useIsPresent();
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; }, []);
  const covers = date.covers.length === 3
    ? [date.covers[2], date.covers[1], date.covers[0]]
    : date.covers;
  const unit = dedup ? ' 份' : ' 条';
  const enter = dedup ? {opacity:1} : folderSize;
  const exit = dedup ? {opacity:0} : collapsed;
  return <motion.div className="draft-folder-slot" data-present={present}
    initial={reduced ? false : exit} animate={enter} exit={exit}
    transition={{duration: reduced ? 0 : .3, ease: folderEase}}>
    <button type="button" className="draft-folder" data-day={date.key} data-urgent={date.urgent} data-filtered={date.filtered} data-filter-empty={date.filtered&&!date.ids.length||undefined}
      data-pub-done={date.done} data-pub-celebrating={!reduced&&celebration?.days.includes(date.key)||undefined}
      aria-pressed={selected} aria-label={date.heading + '，' + date.ids.length + unit + '，' + date.status.text}
      tabIndex={present ? undefined : -1} disabled={!present||locked} onClick={pick} onKeyDown={moveFocus}>
      <span className="draft-folder-back" aria-hidden="true"/>
      <span className="draft-folder-stack" data-covers={covers.length} aria-hidden="true">
        {covers.map(({id, img}) => img ? <CoverImage src={img} alt="" key={id}/> : <span key={id}/>)}
      </span>
      <span className="draft-folder-pocket">
        <span className="draft-folder-title">
          <b>{date.short}</b><span>{date.week}</span>
          <span className="draft-folder-count">{date.filtered ? date.ids.length : <PageNumber value={date.ids.length}
            roll={{mode: mounted.current ? 'change' : 'static', duration: 420, step: 30}}/>}{unit}</span>
        </span>
        <span className="draft-folder-status" aria-hidden="true">
          {date.pills ? date.pills.map(pill=><span className="draft-folder-pill" data-tone={pill.tone} key={pill.tone}>{pill.text}</span>) :
          <AnimatePresence initial={false}>
            <motion.span key={date.status.text} className="draft-folder-pill" data-tone={date.status.tone}
              initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
              transition={{duration: reduced ? 0 : .22, ease: 'easeOut'}}>
              {date.status.text}
            </motion.span>
          </AnimatePresence>}
        </span>
      </span>
      <span className="draft-folder-plus" aria-hidden="true">+1 刚剪好</span>
      {date.today&&<span className="pub-folder-today">今天</span>}
      {date.done&&<span className="pub-folder-seal" aria-hidden="true">发完<br/>了</span>}
      {!reduced&&celebration?.key===date.key&&<FolderCelebration key={celebration.token} days={celebration.days} onFinish={celebrated!}/>}
    </button>
  </motion.div>;
}

function cardFlight(card: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
  card.classList.add('draft-date-flight');
  const animation = card.animate(frames, timing);
  cardAnimations.set(card, animation);
  const release = () => {
    if (cardAnimations.get(card) !== animation) return;
    cardAnimations.delete(card);
    card.classList.remove('draft-date-flight');
  };
  animation.addEventListener('finish', release, {once: true});
  animation.addEventListener('cancel', release, {once: true});
  return animation;
}

function towards(card: HTMLElement, target: DOMRect) {
  const {left, top, width, height} = card.getBoundingClientRect();
  return 'translate(' + (target.left - left - width / 2) + 'px,' + (target.top + 46 - top - height / 2) + 'px) scale(.2)';
}

function startTogether(batch: Animation[], time: number) {
  // An auto start waits for compositor readiness. On a cold switch that can
  // leave the old card at currentTime=0 for several frames. Use the page clock
  // for the whole batch, including the delayed text and opacity tracks.
  // The default document timeline shares performance's origin. Its sampled
  // currentTime can be stale between frames, so use the operation's start.
  for (const animation of batch) animation.startTime = time;
  return batch;
}

export function DraftDateFolders({model}: {model?: Model}) {
  return model ? <DateNavigation model={model}/> : null;
}

function DateNavigation({model}: {model: Model}) {
  const root = useRef<HTMLDivElement>(null);
  const lastRestore = useRef(model.restored?.token);
  const bar = useRef<HTMLDivElement>(null);
  const previousDay = useRef(model.active);
  const outgoing = useRef<Animation[]>([]);
  const incoming = useRef<Animation[]>([]);
  const seen = useRef(new Set<string>());
  const decoded = useRef(new WeakMap<HTMLImageElement, string>());
  const prepared = useRef(new WeakSet<HTMLElement>());
  const arrivalEffects = useRef(new Set<() => void>());
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [picked, setPicked] = useState<{model: Model; key: string}>();
  const requested = picked?.model === model ? picked.key : model.requested;
  const active = model.dates.find(date => date.key === model.active);
  const dedup = model.kind === 'dedup';
  useEffect(()=>{if(reduced&&model.celebration)model.celebrated?.();},[reduced,model.celebration?.token]);

  const reel = () => {
    let next=root.current?.nextElementSibling;
    while(next&&!next.classList.contains('reel'))next=next.nextElementSibling;
    return next as HTMLElement|undefined;
  };
  const folder = (key?: string) => key ? root.current?.querySelector<HTMLButtonElement>('.draft-folder[data-day="' + key + '"]') : undefined;
  useEffect(() => {
    const restored = model.restored;
    if (!restored || restored.token === lastRestore.current) return;
    lastRestore.current = restored.token;
    if (reduced) return;
    const animations = restored.days.flatMap(day => {
      const target = folder(day);
      if (!target) return [];
      const at = target.getAttribute('aria-pressed') === 'true' ? -6 : 0;
      return [target.animate([
        {transform:'translateY(' + at + 'px)'},
        {transform:'translateY(' + (at-6) + 'px)',offset:.35},
        {transform:'translateY(' + at + 'px)'},
      ],{duration:360,easing:ease})];
    });
    return () => animations.forEach(animation => animation.cancel());
  },[model.restored,reduced]);
  const stack = (key?: string) => folder(key)?.querySelector('.draft-folder-stack')?.getBoundingClientRect();
  const cards = () => Array.from(reel()?.querySelectorAll<HTMLElement>('.card[data-draft-day]:not([hidden])') ?? []);
  const cancel = (batch: Animation[]) => batch.splice(0).forEach(animation => animation.cancel());

  function pick(key: string) {
    const startedAt = performance.now();
    if (model.locked || key === requested) return;
    if (key === model.active && !requested) {
      model.pick(key, false);
      return;
    }
    const target = stack(model.active);
    const grid = reel();
    const animate = canMove() && !!target && !!grid && !!bar.current;
    setPicked(animate ? {model, key} : undefined);
    // Let the already-created flight reach the next frame before reconciling
    // the rest of the workspace; the controller still records the pick now.
    if (animate) startTransition(() => model.pick(key, true));
    else model.pick(key, false);
    if (!animate || outgoing.current.length) return;

    cancel(incoming.current);
    const visibleCards = cards();
    const destinations = visibleCards.map(card => towards(card, target));
    grid.inert = true;
    const batch = startTogether([
      bar.current!.animate([{opacity: 1}, {opacity: 0}], {duration: 180, fill: 'forwards'}),
      ...visibleCards.map((card, i) => cardFlight(card,
        [{transform: 'none', opacity: 1}, {transform: destinations[i], opacity: 0}],
        {duration: 300, delay: Math.min(i, 8) * 16, easing: 'cubic-bezier(.55,0,.8,.2)', fill: 'forwards'})),
    ], startedAt);
    outgoing.current = batch;
    void Promise.allSettled(batch.map(animation => animation.finished)).then(() => {
      if (outgoing.current === batch) model.finish();
    });
  }

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('.draft-folder:enabled') ?? []);
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === 'ArrowLeft' ? -1 : 1)];
    next?.focus();
  }

  const departed=useRef(new Set<string>());
  useLayoutEffect(()=>{
    if(model.kind!=='publish'||!canMove())return;
    const target=[...document.querySelectorAll<HTMLButtonElement>('.pm-Main .tabs [role="tab"]')].find(tab=>tab.textContent?.startsWith('已发'))?.getBoundingClientRect();
    if(!target)return;
    for(const id of model.departures||[]){
      if(departed.current.has(id))continue;
      const card=cards().find(card=>card.dataset.videoId===id);if(!card)continue;
      departed.current.add(id);
      const rect=card.getBoundingClientRect(),x=target.left+target.width/2-rect.left-rect.width/2,y=target.top+target.height/2-rect.top-rect.height/2;
      const animation=cardFlight(card,[{transform:'none',opacity:1},{transform:'translateY(-18px) scale(.97)',opacity:1,offset:.18},{transform:`translate(${x}px,${y}px) rotate(9deg) scale(.12)`,opacity:0}],{duration:800,easing:'cubic-bezier(.55,0,.8,.2)',fill:'forwards'});
      arrivalEffects.current.add(()=>animation.cancel());
    }
  },[model.departures?.join(',')]);

  useLayoutEffect(() => {
    if (requested) return;
    const switched = previousDay.current !== model.active || outgoing.current.length > 0;
    previousDay.current = model.active;
    // Keep the initial rise on tab entry, but do not restart it when a date reveals hidden cards.
    if (switched) root.current?.setAttribute('data-dates-switched', '');
    cancel(outgoing.current);
    const grid = reel();
    if (grid) grid.inert = false;
    if (!switched || !canMove() || !model.active || !bar.current) return;

    cancel(incoming.current);
    const dateBar = bar.current;
    const visibleCards = cards();
    const elements = [dateBar, ...visibleCards];
    const opacities = elements.map(element => element.style.opacity);
    const restore = () => elements.forEach((element, i) => { element.style.opacity = opacities[i]; });
    elements.forEach(element => { element.style.opacity = '0'; });
    // Separate the React commit from the FLIP layout read. Keep the new row
    // hidden until the same incoming tracks are installed, before its paint.
    const frame = requestAnimationFrame(() => {
      const startedAt = performance.now();
      const target = stack(model.active);
      const origins = target && visibleCards.map(card => towards(card, target));
      restore();
      incoming.current = startTogether([
        dateBar.animate([{opacity: 0, transform: 'translateY(6px)'}, {opacity: 1, transform: 'none'}],
          {duration: 360, easing: ease}),
        ...visibleCards.flatMap((card, i) => {
          if (!origins) return [];
          const delay = Math.min(i, 10) * 38;
          return [
            cardFlight(card, [{transform: origins[i]}, {transform: 'none'}],
              {duration: 620, delay, easing: flightEase, fill: 'backwards'}),
            card.animate([{opacity: 0}, {opacity: 1}], {duration: 186, delay, easing: flightEase, fill: 'backwards'}),
            ...Array.from(card.querySelectorAll(cardText), el =>
              el.animate([{opacity: 0}, {opacity: 1}], {duration: 300, delay: 420 + delay, easing: 'ease-out', fill: 'backwards'})),
          ];
        }),
      ], startedAt);
    });
    return () => { cancelAnimationFrame(frame); restore(); };
  }, [model.active, requested]);

  useLayoutEffect(() => {
    for (const img of root.current?.querySelectorAll('.draft-folder-stack img') ?? []) {
      const image = img as HTMLImageElement;
      if (decoded.current.get(image) === image.src) continue;
      decoded.current.set(image, image.src);
      void image.decode().catch(() => {});
    }
  }, [model.dates]);

  useEffect(() => {
    // Safari and WeChat on iPhone have no requestIdleCallback. Skip the warm-up
    // there instead of throwing, which would blank the whole workspace.
    if (typeof requestIdleCallback !== 'function') return;
    const grid = reel();
    if (!grid) return;
    const pending = Array.from(grid.querySelectorAll<HTMLElement>('.card[data-draft-day]'));
    let idle: number;
    let stopped = false;
    const prepare = () => {
      if (stopped) return;
      const card = pending.shift();
      if (!card) return;
      if (!prepared.current.has(card)) {
        for (const image of card.querySelectorAll('img')) void image.decode().catch(() => {});
        // Hidden dates have not participated in layout or requested their font
        // subsets yet. Warm one real card per idle turn, without exposing it.
        const width = cards()[0]?.offsetWidth;
        if (card.hidden && width && !outgoing.current.length) {
          const before = card.style.width;
          card.style.width = width + 'px';
          card.classList.add('draft-date-prepare');
          void card.offsetHeight;
          card.classList.remove('draft-date-prepare');
          card.style.width = before;
        }
        prepared.current.add(card);
      }
      if (pending.length) idle = requestIdleCallback(prepare);
    };
    idle = requestIdleCallback(prepare);
    return () => { stopped = true; cancelIdleCallback(idle); };
  }, [model.dates]);

  useLayoutEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const grid = reel();
    const settle = () => {
      cancel(outgoing.current);
      cancel(incoming.current);
      for (const cleanup of arrivalEffects.current) cleanup();
      if (grid) grid.inert = false;
      model.finish();
    };
    const motionChanged = () => {
      setReduced(media.matches);
      if (!canMove()) settle();
    };
    media.addEventListener('change', motionChanged);
    document.addEventListener('visibilitychange', motionChanged);
    return () => {
      media.removeEventListener('change', motionChanged);
      document.removeEventListener('visibilitychange', motionChanged);
      cancel(outgoing.current);
      cancel(incoming.current);
      for (const cleanup of arrivalEffects.current) cleanup();
      if (grid) grid.inert = false;
    };
  }, []);

  useLayoutEffect(() => {
    const current = new Set(model.arrivals.map(row => row.id));
    for (const {id, img} of model.arrivals) {
      if (seen.current.has(id) || !canMove()) continue;
      const date = model.dates.find(day => day.ids.includes(id));
      const button = folder(date?.key);
      const origin = stack(date?.key);
      if (!button || !origin) continue;
      animateArrival(button, origin, id, img);
    }
    seen.current = current;
  }, [model.arrivals]);

  function animateArrival(button: HTMLButtonElement, origin: DOMRect, id: string, img?: string) {
    const cover = document.createElement('span');
    cover.className = 'draft-folder-flying-cover';
    cover.style.backgroundColor = getComputedStyle(button).getPropertyValue('--paper2');
    cover.setAttribute('aria-hidden', 'true');
    if (img) {
      const image = new Image();
      image.src = img;
      image.alt = '';
      cover.append(image);
    }
    document.body.append(cover);
    const startX = Math.max(0, innerWidth - 260);
    const flight = cover.animate([{transform: 'translate(' + startX + 'px,60px)'},
      {transform: 'translate(' + (origin.left - 27) + 'px,' + origin.top + 'px)'}],
      {duration: 700, easing: ease, fill: 'both'});
    const effects: Animation[] = [flight];
    let decorated: HTMLElement | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      effects.forEach(animation => animation.cancel());
      cover.remove();
      decorated?.classList.remove('draft-date-arrived');
      arrivalEffects.current.delete(cleanup);
    };
    arrivalEffects.current.add(cleanup);
    flight.onfinish = () => {
      cover.remove();
      if (!button.isConnected) return cleanup();
      const lift = button.getAttribute('aria-pressed') === 'true' ? -6 : 0;
      effects.push(button.animate([{transform: 'translateY(' + lift + 'px)'},
        {transform: 'translateY(-10px) scale(1.04)', offset: .3},
        {transform: 'translateY(' + lift + 'px)'}], {duration: 600, easing: ease}));
      effects.push(button.querySelector('.draft-folder-plus')!.animate([
        {opacity: 0, transform: 'translateY(8px)'},
        {opacity: 1, transform: 'none', offset: .15},
        {opacity: 1, transform: 'none', offset: .75},
        {opacity: 0, transform: 'translateY(-10px)'},
      ], {duration: 1800, easing: ease}));
      decorated = cards().find(card => card.dataset.videoId === id);
      decorated?.classList.add('draft-date-arrived');
      if (decorated && !reel()?.inert && !decorated.classList.contains('draft-date-flight')) {
        effects.push(cardFlight(decorated, [{opacity: 0, transform: 'translateY(-30px) scale(.9)'},
          {opacity: 1, transform: 'none'}], {duration: 560, easing: ease}));
      }
      timer = setTimeout(cleanup, 2400);
    };
  }

  return <div className={'draft-date-navigation'+(dedup?' dedup-date-navigation':model.kind==='publish'?' pub-date-navigation':model.kind==='review'?' review-date-navigation':'')} ref={root}>
    <div className="draft-folders" role="group" aria-label={dedup?'去重日期':model.kind==='review'?'审核日期':'交件日期'}>
      <AnimatePresence initial={false}>
        {model.dates.map(date => <DateFolder key={date.key} date={date}
          selected={date.key === (requested ?? model.active)} pick={() => pick(date.key)}
          moveFocus={moveFocus} reduced={reduced} dedup={dedup} locked={model.locked} celebration={model.celebration} celebrated={model.celebrated}/>)}
      </AnimatePresence>
    </div>
    {active && <div className={'draft-date-bar'+(model.kind==='publish'?' pub-date-bar':model.kind==='review'?' review-date-bar':'')} ref={bar}>
      <h3>{active.heading}</h3>
      {(!model.kind||active.done)&&<span>{active.summary}</span>}
      {model.kind?model.controls:active.pendingIds.length > 0 && <button type="button" className="bp sm" disabled={!!requested}
        onClick={model.importDay}>导入剪映（{active.pendingIds.length}）</button>}
    </div>}
  </div>;
}
