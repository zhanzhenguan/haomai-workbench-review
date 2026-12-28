import {ReviewStorage} from './review-storage';
import {REVIEW_MARK_BATCH_SIZE,REVIEW_MARK_ID_LIMIT,type ReviewMarkChange,type ReviewMarksSnapshot} from '../../../shared/core/review-marks';

type Listener = () => void;
type PendingMark = ReviewMarkChange & {change: string; at?: number};
type Saved = {snapshot: ReviewMarksSnapshot; pending: readonly PendingMark[]};
const empty: Saved = {snapshot:{revision:-1,ids:[]},pending:[]};
const validId = (id: unknown): id is string => typeof id==='string' && !!id && id.length<=REVIEW_MARK_ID_LIMIT;

function decode(value: unknown): Saved | undefined {
  if (Array.isArray(value)) {
    const ids = [...new Set(value.filter(validId))];
    return {...empty,pending:ids.map(id=>({id,marked:true,change:'legacy'}))};
  }
  const saved = value as Saved | null;
  if (!saved || !Number.isSafeInteger(saved.snapshot?.revision) || !Array.isArray(saved.snapshot?.ids) ||
      !Array.isArray(saved.pending)) return;
  return {
    snapshot:{...saved.snapshot,ids:saved.snapshot.ids.filter(validId)},
    pending:saved.pending.filter(p=>p && validId(p.id) && typeof p.marked==='boolean' && typeof p.change==='string'),
  };
}

function visible({snapshot,pending}: Saved) {
  const ids = new Set(snapshot.ids);
  for (const {id,marked} of pending) {
    if (marked) ids.add(id);
    else ids.delete(id);
  }
  return ids;
}

export class ReviewMarks {
  private readonly storage: ReviewStorage<Saved>;
  private readonly key: string;
  private ids: ReadonlySet<string>;
  private pendingDates = new Map<string,number>();
  private sending?: Promise<void>;
  private warned = false;
  private readonly listeners = new Set<Listener>();
  private readonly rows = new Map<string, Set<Listener>>();

  constructor(userId: string,private readonly pendingChanged?: Listener) {
    this.key = 'haomai.review-marks.v1:' + userId;
    this.storage = new ReviewStorage(this.key,empty,decode,saved=>saved,(previous,after)=>{
      const before = this.ids;
      const next = visible(after);
      const changed = [...new Set([...before,...next])].filter(id=>before.has(id)!==next.has(id));
      if (changed.length) this.ids = next;
      this.pendingDates = this.readPendingDates(after);
      const dated = next.size>0 && previous.snapshot.markedAt!==after.snapshot.markedAt;
      if (dated || changed.length) {
        for (const [id,listeners] of this.rows) {
          if (before.has(id)!==next.has(id) || (dated && next.has(id) &&
              previous.snapshot.markedAt?.[id] !== after.snapshot.markedAt?.[id])) {
            listeners.forEach(notify=>notify());
          }
        }
        this.listeners.forEach(notify=>notify());
      }
    });
    this.ids = visible(this.storage.value);
    this.pendingDates = this.readPendingDates(this.storage.value);
  }

  sync(key?: string | null) { this.storage.sync(key); }

  has(id: string) {
    return this.ids.has(id);
  }

  markedAt(id: string) {
    const at = this.storage.value.snapshot.markedAt?.[id];
    return this.has(id) && typeof at === 'number' && Number.isFinite(at) ? at : undefined;
  }

  get markedIds() { return this.ids; }

  private readPendingDates(saved: Saved) {
    const dates = new Map<string,number>();
    for (const op of saved.pending) if (op.marked && Number.isFinite(op.at)) dates.set(op.id,op.at!);
    return dates;
  }

  groupAt(id: string) { return this.pendingDates.get(id) ?? this.markedAt(id); }

  get hasPending() { return this.storage.value.pending.length>0; }

  count(ids: readonly string[]) {
    return ids.reduce((total, id) => total + Number(this.has(id)), 0);
  }

  set(ids: readonly string[], marked: boolean, at = Date.now(), restore?: ReadonlyMap<string,number>) {
    if (!ids.length) return;
    const change = crypto.randomUUID();
    this.storage.update(current=>{
      const visibleIds = visible(current);
      const changed = new Set(ids.filter(id=>validId(id) && visibleIds.has(id)!==marked));
      if (!changed.size) return current;
      return {...current,pending:[
        ...current.pending.filter(op=>!changed.has(op.id)),
        ...[...changed].map(id=>{
          const restoreAt = marked ? restore?.get(id) : undefined;
          return {id,marked,change,at:restoreAt??at,...(restoreAt===undefined?{}:{restoreAt})};
        }),
      ]};
    });
    this.pendingChanged?.();
  }

  accept(snapshot: ReviewMarksSnapshot,items: readonly {id: string; st: string; when?: string}[]) {
    const isNew = (current: ReviewMarksSnapshot) => snapshot.revision>current.revision ||
      (snapshot.revision===current.revision && !current.markedAt && !!snapshot.markedAt);
    if (!isNew(this.storage.value.snapshot)) return;
    this.storage.update(current=>{
      if (!isNew(current.snapshot)) return current;
      if (!current.pending.some(op=>op.change==='legacy')) return {...current,snapshot};
      const available = new Set(items.filter(item=>item.st!=='done' || item.when?.startsWith('定时')).map(item=>item.id));
      return {snapshot,pending:current.pending.filter(op=>op.change!=='legacy' || available.has(op.id))};
    });
  }

  flush(write: (changes: ReviewMarkChange[]) => Promise<ReviewMarksSnapshot>,active: ()=>boolean,warn: Listener) {
    if (this.sending || !this.hasPending) return this.sending;
    const send = async () => {
      while (active()) {
        await this.storage.settled();
        const saved = this.storage.latest();
        const ready = saved.snapshot.revision>=0 ? saved.pending : saved.pending.filter(op=>op.change!=='legacy');
        const batch = ready.slice(0,REVIEW_MARK_BATCH_SIZE);
        if (!batch.length || !active()) return;
        try {
          const snapshot = await write(batch.map(({id,marked,restoreAt})=>({id,marked,...(restoreAt===undefined?{}:{restoreAt})})));
          if (!Number.isSafeInteger(snapshot?.revision) || snapshot.revision<0 ||
              !Array.isArray(snapshot.ids) || !snapshot.ids.every(validId)) throw new Error('已审回执不完整');
          const sent = new Map(batch.map(({id,change})=>[id,change]));
          // A receipt must leave clicks that happened while this batch was in flight.
          this.storage.update(current=>({
            snapshot:snapshot.revision>=current.snapshot.revision ? snapshot : current.snapshot,
            pending:current.pending.filter(op=>sent.get(op.id)!==op.change),
          }));
          this.warned = false;
        } catch {
          if (active() && !this.warned) {
            this.warned = true;
            warn();
          }
          return;
        }
      }
    };
    const locks = globalThis.navigator?.locks;
    // Serialize sends across tabs; storage keeps merging clicks while we wait for the network.
    this.sending = (locks ? locks.request(this.key+':send',send).catch(send) : send())
      .then(()=>{}).finally(()=>{this.sending=undefined;});
    return this.sending;
  }

  subscribe = (notify: Listener) => {
    this.listeners.add(notify);
    return () => {this.listeners.delete(notify);};
  };

  subscribeRow(id: string, notify: Listener) {
    const listeners = this.rows.get(id) || new Set<Listener>();
    this.rows.set(id, listeners);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.rows.delete(id);
    };
  }
}

export function nextUnreviewed(ids: readonly string[], current: string, marks: ReviewMarks, listed?: (id: string) => boolean) {
  const start = ids.indexOf(current);
  return [...ids.slice(start + 1), ...ids.slice(0, Math.max(0, start))].find(id => !marks.has(id) && !listed?.(id));
}
