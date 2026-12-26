import {AnimatePresence,motion,useReducedMotion} from 'framer-motion';
import {useEffect,useState} from 'react';
import {dateLabel} from '../../utils/draft-dates';
import {activeDiscards,deliveryDay,groupDiscardedVideos,nextDiscardChange,selectedDiscardEvents,type DiscardEvent,type DiscardedVideo} from '../../utils/discarded-videos';
import '../../styles/workspace/discarded-videos.css';

export function DiscardedVideos({items,clock,disabled,refresh,restore}: {
  items: DiscardedVideo[]; clock: () => number; disabled: boolean; refresh: () => void; restore: (items: DiscardEvent[]) => void;
}) {
  const [checked,setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [,setTick] = useState(0);
  const reduced = useReducedMotion();
  const now = clock();
  const active = activeDiscards(items,now);
  const groups = groupDiscardedVideos(items,now);
  const selected = selectedDiscardEvents(active,checked);
  const nextChange = active.length ? nextDiscardChange(active,now) : undefined;
  useEffect(() => {
    if (nextChange===undefined) return;
    const timer = setTimeout(()=>setTick(tick=>tick+1),Math.max(1,nextChange-clock()+1));
    return () => clearTimeout(timer);
  },[clock,nextChange]);
  useEffect(() => {
    const update = () => {
      if (document.hidden) return;
      setTick(tick=>tick+1);
      refresh();
    };
    const poll = setInterval(update,10_000);
    window.addEventListener('focus',update);
    document.addEventListener('visibilitychange',update);
    return () => {
      clearInterval(poll);
      window.removeEventListener('focus',update);
      document.removeEventListener('visibilitychange',update);
    };
  },[refresh]);
  useEffect(() => {
    setChecked(current => {
      if (!current.size) return current;
      const next = new Set(activeDiscards(items,clock()).filter(item => current.has(item.eventId)).map(item => item.eventId));
      return next.size === current.size ? current : next;
    });
  },[items,clock,nextChange]);

  function check(rows: readonly DiscardEvent[], value: boolean) {
    setChecked(current => {
      const next = new Set(current);
      for (const {eventId} of rows) {
        if (value) next.add(eventId);
        else next.delete(eventId);
      }
      return next;
    });
  }

  const exit = reduced ? {} : {opacity:0,x:32};
  return <section className="box recent-discards" aria-label="最近收掉的">
    <h3>最近收掉的 <span>显示最近 7 天的记录</span></h3>
    <AnimatePresence initial={false}>
      {groups.map(({day,title,rows,expiry}) => {
        const restorable = rows.filter(item => item.reason !== 'editing_replaced');
        const count = restorable.filter(row => checked.has(row.eventId)).length;
        const all = count === restorable.length && count > 0;
        return <motion.div className="discard-day" key={day} role="group" aria-label={title} data-day={day}
          exit={exit} transition={{duration: reduced ? 0 : .22}}>
          <div className="discard-day-heading">
            <label><input type="checkbox" checked={all} disabled={disabled || !restorable.length}
              ref={node => {if (node) node.indeterminate = !all && count > 0;}}
              onChange={event => check(restorable,event.currentTarget.checked)}/>全选</label>
            <b>{title}</b><span>{rows.length} 条</span>
            <span className="discard-day-expiry">{expiry}</span>
          </div>
          <AnimatePresence initial={false}>
            {rows.map(item => {
              const day = deliveryDay(item.submittedAt);
              return <motion.div className="discard-video" key={item.eventId} exit={exit}
                transition={{duration: reduced ? 0 : .22}} data-selected={checked.has(item.eventId)}>
                <input type="checkbox" aria-label={'选这条 · ' + item.name} checked={checked.has(item.eventId)}
                  disabled={disabled || item.reason === 'editing_replaced'} onChange={event => check([item],event.currentTarget.checked)}/>
                <b title={item.name}>{item.name}</b>
                <span className="discard-video-reason">{item.reason === 'editing_replaced' ? '已被新版替换' : item.reason === 'manual' ? '已经手动发了' : '不要了'}</span>
                <span className="discard-video-delivery">{day === 'unknown' ? '交件日期不详' : dateLabel(day).short + ' 交的'}</span>
                {item.reason !== 'editing_replaced' && <button className="link sm" type="button" disabled={disabled}
                  onClick={() => restore([item])}>放回</button>}
              </motion.div>;
            })}
          </AnimatePresence>
        </motion.div>;
      })}
    </AnimatePresence>
    {!groups.length && <p className="note">最近没有收掉的片子</p>}
    <AnimatePresence initial={false}>
      {!!selected.length && <motion.div className="discard-restore-batch" role="region" aria-label="已选的收掉片子"
        initial={reduced ? false : {opacity:0,y:12}} animate={{opacity:1,y:0}}
        exit={reduced ? {} : {opacity:0,y:12}} transition={{duration:reduced ? 0 : .2}}>
        <span><strong>已选 {selected.length} 条</strong> 收掉的</span>
        <button className="ghost" type="button" disabled={disabled} onClick={() => setChecked(new Set())}>取消</button>
        <button className="bp sm" type="button" disabled={disabled} onClick={() => restore(selected)}>放回（{selected.length}）</button>
      </motion.div>}
    </AnimatePresence>
  </section>;
}
