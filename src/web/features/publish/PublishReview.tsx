import {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {CoverImage} from '../../components/CoverImage';
import type {PublishReviewStore} from '../../utils/publish-review';
import type {ReviewMarks} from '../../utils/review-marks';
import '../../styles/publish/publish-review.css';

type Cover = {id: string; img?: string; account?: string; accountId?: string};
type Add = (ids: string[], source?: HTMLElement | null) => void;

function useReviewStatus(store: PublishReviewStore, id: string) {
  const subscribe = useCallback((notify: () => void) => store.subscribeRow(id, notify), [store, id]);
  const read = () => store.status(id);
  return useSyncExternalStore(subscribe, read, read);
}
function useReviewCount(store: PublishReviewStore, ids: readonly string[]) {
  const read = () => store.count(ids);
  return useSyncExternalStore(store.subscribe, read, read);
}

export function ReviewStamp({store,id,published = false}: {store: PublishReviewStore; id: string; published?: boolean}) {
  const status = useReviewStatus(store,id);
  const failed = status && status !== 'listed' && status !== 'sent' && status !== 'scheduled';
  const tone = published || status === 'sent' ? 'sent' : failed ? 'failed' : '';
  if (!tone) return null;
  return <span key={tone} className="review-stamp" data-tone={tone} title={tone === 'failed' ? status : undefined}>
    <span>{tone === 'sent' ? '发了' : <>没发<br/>出去</>}</span>
  </span>;
}

export function PublishMembershipTag({store,id}: {store: PublishReviewStore; id: string}) {
  const status = useReviewStatus(store,id);
  if (!status || status === 'sent' || status === 'scheduled') return null;
  return <span key={id} className="review-state" data-review-tone="listed">
    <span className="review-frame" aria-hidden="true"/>
    <span className="review-membership review-tag">在发布单</span>
  </span>;
}

const reviewDate = new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'});
export function ReviewMarkedDate({marks,id}: {marks: ReviewMarks; id: string}) {
  const subscribe = useCallback((notify: () => void) => marks.subscribeRow(id,notify),[marks,id]);
  const read = () => marks.markedAt(id);
  const at = useSyncExternalStore(subscribe,read,read);
  return at === undefined ? null : <span className="review-marked-date"> · {reviewDate.format(at).replace('/','.')} 审的</span>;
}

export function MarkReviewed({marked,change,preview=false,disabled}: {
  marked: boolean; change: (source?:HTMLElement|null)=>void; preview?: boolean; disabled?: boolean;
}) {
  return <button type="button" disabled={disabled}
    className={preview?(marked?'bs review-preview-unmark':'bp sm review-preview-mark'):'review-hover-mark'}
    data-marked={marked} onClick={event=>change(event.currentTarget.closest(preview?'.pv':'.card')?.querySelector<HTMLElement>(
      preview?'.review-preview-player':'.shot',
    ))}>{marked?'取消已审':preview?'✓ 已审，看下一条':'✓ 已审'}</button>;
}

export function MarkReviewedBatch({ids,mark,disabled}: {ids: string[]; mark: (ids:string[])=>void; disabled?: boolean}) {
  return <button type="button" className="bp sm review-batch-mark" disabled={disabled || !ids.length}
    onClick={()=>mark(ids)}>✓ 已审（{ids.length}）</button>;
}

export function ReviewAction({store,id,disabled,add,remove,preview = false}: {
  store: PublishReviewStore; id: string; disabled?: boolean; add: Add; remove: (id: string) => void; preview?: boolean;
}) {
  const status = useReviewStatus(store,id);
  if (status === 'sent' || status === 'scheduled') return null;
  const click = (event: MouseEvent<HTMLButtonElement>) => {
    if (status) remove(id);
    else add([id], event.currentTarget.closest(preview ? '.pv' : '.card')?.querySelector<HTMLElement>(preview ? '.review-preview-player .pv-media' : '.shot'));
  };
  return <button type="button" className={preview ? (status ? 'bs' : 'bp gold sm review-preview-add') : (status ? 'review-remove' : 'g')}
    disabled={disabled} onClick={click}>{status ? '拿出来' : '加进发布单'}</button>;
}

export function ReviewBatchAction({store,ids,disabled,add,all=false,complete,className = 'bp gold sm'}: {
  store: PublishReviewStore; ids: string[]; disabled?: boolean; add: Add; all?: boolean; complete?: boolean; className?: string;
}) {
  const count = ids.length - useReviewCount(store, ids);
  return <button type="button" className={className+' review-batch-add'} disabled={disabled || !count} onClick={(event) => {add(ids);event.currentTarget.blur();}}>
    {!count && (complete ?? !!ids.length) ? '都在发布单里了' : (all?'全部':'')+'加进发布单（'+count+'）'}
  </button>;
}

export function ReviewUndo({message,restore,dark,inPreview}: {message:string;restore:()=>void;dark:boolean;inPreview:boolean}) {
  const toast=<div className="review-undo" data-theme={dark?'dark':'light'} role="status">
    <span>{message}</span><button type="button" onClick={restore}>撤销</button>
  </div>;
  return inPreview?toast:createPortal(toast,document.body);
}

function ReviewCovers({ids,items,limit}: {ids: readonly string[]; items: ReadonlyMap<string,Cover>; limit: number}) {
  return <span className="review-covers" aria-hidden="true">{ids.slice(-limit).map(id => {
    const img = items.get(id)?.img;
    return img ? <CoverImage src={img} alt="" key={id}/> : <span key={id}/>;
  })}{ids.length > limit && <small>+{ids.length-limit}</small>}</span>;
}

export function PublishReviewPanel({store,items,available,open,openAll,submit,running,returned,tab,readyCount,reviewedCount,pickTab,dark}: {
  store: PublishReviewStore; items: ReadonlyMap<string,Cover>; available: number;
  open: () => void; openAll: () => void; submit: () => void; running: boolean; returned?: ReactNode;
  tab: string; readyCount: number; reviewedCount: number; pickTab: (tab:'pub'|'reviewed',scroll:boolean)=>void; dark:boolean;
}) {
  const {ids, failures} = useSyncExternalStore(store.subscribe,store.read,store.read);
  const hero = useRef<HTMLDivElement>(null);
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    if (!hero.current || typeof IntersectionObserver !== 'function') return;
    const tracker = new IntersectionObserver(([entry]) => {
      setOffscreen(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0));
    });
    tracker.observe(hero.current);
    return () => tracker.disconnect();
  }, []);
  const destination = tab==='pub'?'reviewed':tab==='reviewed'?'pub':undefined;
  const [hiddenTab,setHiddenTab] = useState<typeof destination>();
  useLayoutEffect(()=>{
    setHiddenTab(undefined);
    if (!destination) return;
    const target=document.querySelector('.pm-Main [data-review-tab="'+destination+'"] em');
    if (!target) return;
    const tracker = new IntersectionObserver(([entry])=>setHiddenTab(entry.isIntersecting?undefined:destination));
    tracker.observe(target);
    return ()=>tracker.disconnect();
  },[destination]);
  const tabOffscreen=!!destination&&hiddenTab===destination;
  const accounts = new Map<string, {name: string; count: number}>();
  for (const id of ids) {
    const row = items.get(id);
    const key = row?.accountId || row?.account || '';
    const old = accounts.get(key);
    accounts.set(key, {name: row?.account || '还没选号', count:(old?.count || 0) + 1});
  }
  const assigned = [...accounts].filter(([key]) => !!key);
  const breakdown = [...accounts.values()].slice(0,3).map(row => row.name + ' ' + row.count).join(' · ');
  const count = ids.length;
  // The tab shortcut points at a tab with videos in it; an empty tab never floats.
  const tabDockCount = destination==='reviewed'?reviewedCount:readyCount;
  return <>
    <div ref={hero} className="rundown up review-hero" aria-label="发布单" data-review-target style={{animationDelay:'260ms'}}>
      <div className="review-hero-line"><span>发布单 <b key={count}>{count}</b> 条</span><ReviewCovers ids={ids} items={items} limit={5}/></div>
      {count ? <p>发到 <strong>{assigned.length}</strong> 个号 · {breakdown}{accounts.size>3?'…':''}</p>
        : <p>空的 · 在片子上点“加进发布单”，看一条加一条，攒够了一起扫码发</p>}
      {!!failures.size && <p className="review-failures">{failures.size} 条上次没发出去，还在单里</p>}
      {returned}
      <div className="rd-acts"><button className="go" type="button" onClick={count || running ? open : openAll} disabled={!count && !available && !running}>
        {count || running ? '去发布（' + count + '）' : '全部发出去（' + available + '）'}
      </button><button className="sub" type="button" onClick={submit}>交给剪辑</button></div>
    </div>
    {((tabOffscreen&&destination&&tabDockCount>0)||(offscreen&&(count||running)))?createPortal(<div className="review-docks" data-theme={dark?'dark':'light'}>
      {tabOffscreen&&destination&&tabDockCount>0&&<button className="review-tab-dock" data-go={destination} type="button" onClick={()=>pickTab(destination,true)}>
        {destination==='reviewed'?'已审':'可以发'} <b>{destination==='reviewed'?reviewedCount:readyCount}</b> 条 ›
      </button>}
      {offscreen&&!!(count||running)&&<div className="review-dock" data-visible="true" aria-label="页头发布单">
        <ReviewCovers ids={ids} items={items} limit={3}/><span>发布单 <b key={count}>{count}</b> 条</span>
        <button type="button" className="go" onClick={open}>去发布 ›</button>
      </div>}
    </div>,document.body):null}
  </>;
}

type Preview = {ids: string[]; id: string; heading: string; jump: (id: string) => void};
export function ReviewPreviewHeader({store,ids,id,heading,reviewed}: Preview & {store: PublishReviewStore; reviewed:boolean}) {
  const count = useSyncExternalStore(store.subscribe,store.read,store.read).ids.length;
  const remaining = ids.length-useReviewCount(store,ids);
  return <div className="review-preview-header">
    <span>{heading ? heading + ' · ' : ''}{reviewed?'':'第 '}{Math.max(1,ids.indexOf(id)+1)}/{ids.length}{reviewed?'':' 条'} · {reviewed?
      remaining?'还有 '+remaining+' 条没加':'都加进了':'还有 '+ids.length+' 条没审'}</span>
    <b>发布单 {count} 条</b>
  </div>;
}
export function ReviewPreviewArrows({ids,id,jump}: Preview) {
  const at = ids.indexOf(id);
  const previous = ids[at-1], next = ids[at+1];
  const previousButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          previousButton.current?.closest('[data-aria-hidden="true"],[inert]') ||
          (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,video,[contenteditable=true]'))) return;
      const target = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : '';
      if (target) {event.preventDefault();jump(target);}
    };
    document.addEventListener('keydown',key);
    return () => document.removeEventListener('keydown',key);
  },[previous,next,jump]);
  return <><button ref={previousButton} className="review-prev" type="button" aria-label="上一条片子" disabled={!previous} onClick={() => jump(previous)}>‹</button>
    <button className="review-next" type="button" aria-label="下一条片子" disabled={!next} onClick={() => jump(next)}>›</button></>;
}

export function flyToPublishReview(source: HTMLElement | null | undefined, img?: string, delay=0) {
  if (!source || !img || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const from = source.getBoundingClientRect();
  if (!from.width || from.bottom <= 0 || from.top >= innerHeight) return;
  requestAnimationFrame(() => {
    const target = document.querySelector<HTMLElement>('.review-dock[data-visible=true] .review-covers') ||
      document.querySelector<HTMLElement>('.review-hero .review-covers');
    const end = target?.getBoundingClientRect();
    if (!end || !target) return;
    const toX = end.left + end.width / 2 - from.left - from.width / 2;
    const toY = end.top + end.height / 2 - from.top - from.height / 2;
    const cover = document.createElement('img');
    cover.className = 'review-cover-flight';
    cover.alt = '';
    cover.src = img;
    Object.assign(cover.style,{left:from.left+'px',top:from.top+'px',width:from.width+'px',height:from.height+'px'});
    document.body.appendChild(cover);
    const travel = cover.animate([{opacity:1,transform:'scale(1)'},{opacity:.25,transform:'translate('+toX+'px,'+toY+'px) scale(.16)'}],
      {duration:540,delay,easing:'cubic-bezier(.2,.9,.3,1)',fill:'both'});
    const finish = () => cover.remove();
    travel.addEventListener('finish',finish,{once:true});
    travel.addEventListener('cancel',finish,{once:true});
  });
}
