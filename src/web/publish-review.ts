import {ReviewStorage} from './utils/review-storage';

type Result = {video_id: string; result: string; message?: string};
type Row = {id: string; st: string};
type Listener = () => void;
type Snapshot = {ids: readonly string[]; failures: ReadonlyMap<string, string>};
const empty: Snapshot = {ids: [], failures: new Map()};
// addMarks：每条加进来时记一笔“这条的已审是不是加的时候顺带打的”（true 是顺带打的，false 是加之前就审过）。
// 12-01 起才有；更早加进来的没有这一笔，拿出来时走兜底认法（WorkspaceController.reviewMarksFromAdd）。
type Saved = Snapshot & {nativeRestored: boolean; removed: readonly string[]; addMarks: Readonly<Record<string, boolean>>};
const idsFrom = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id))] : [];
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id,index)=>id===b[index]);

function readSaved(value: unknown): Saved | undefined {
  const saved = value as {ids?: unknown; failures?: Record<string,unknown>; nativeRestored?: boolean; removed?: unknown; addMarks?: Record<string,unknown>} | null;
  if (!Array.isArray(saved?.ids)) return;
  const ids = idsFrom(saved.ids);
  const failures = new Map(ids.flatMap(id => {
    const message = saved.failures?.[id];
    return typeof message === 'string' ? [[id,message] as const] : [];
  }));
  const addMarks = Object.fromEntries(ids.flatMap(id => typeof saved.addMarks?.[id] === 'boolean' ? [[id,saved.addMarks[id] as boolean] as const] : []));
  return {ids,failures,nativeRestored:saved.nativeRestored!==false,removed:idsFrom(saved.removed),addMarks};
}

export class PublishReviewStore {
  private value = empty;
  private readonly storage: ReviewStorage<Saved>;
  private readonly listeners = new Set<Listener>();
  private readonly rowListeners = new Map<string, Set<Listener>>();
  private readonly finished = new Map<string, 'sent' | 'scheduled'>();

  constructor(userId: string, private readonly saveNative: (ids: readonly string[]) => void,
    private readonly sharedIdsChanged?: (before: readonly string[], after: readonly string[]) => void) {
    this.storage = new ReviewStorage('haomai.publish-review.v1:' + userId,
      {...empty,nativeRestored:false,removed:[],addMarks:{}},readSaved,
      ({failures,...saved})=>({...saved,failures:Object.fromEntries(failures)}),
      (_before,after,shared)=>this.show(after,shared));
    this.value = this.storage.value;
  }

  get snapshot() { return this.value; }
  get needsNativeDraft() {return !this.storage.value.nativeRestored;}
  sync(key?:string|null) { this.storage.sync(key); }
  settled() { return this.storage.settled(); }
  latestIds() { return this.storage.latest().ids; }
  read = () => this.value;
  has(id: string) { return this.members.has(id); }
  private get members() {
    if (this.membership.ids !== this.value.ids) this.membership = {ids: this.value.ids, set: new Set(this.value.ids)};
    return this.membership.set;
  }
  private membership = {ids: empty.ids, set: new Set<string>()};

  status(id: string) {
    const finished = this.finished.get(id);
    if (finished) return finished;
    if (!this.has(id)) return '';
    return this.value.failures.get(id) || 'listed';
  }

  subscribe = (notify: Listener) => {
    this.listeners.add(notify);
    return () => {this.listeners.delete(notify);};
  };

  subscribeRow(id: string, notify: Listener) {
    const listeners = this.rowListeners.get(id) || new Set<Listener>();
    this.rowListeners.set(id, listeners);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.rowListeners.delete(id);
    };
  }

  private show(next: Snapshot, shared: boolean) {
    const before = this.value;
    const beforeIds = new Set(before.ids), afterIds = new Set(next.ids);
    const changed = [...new Set([...beforeIds,...afterIds])].filter(id=>
      beforeIds.has(id)!==afterIds.has(id) || before.failures.get(id)!==next.failures.get(id));
    const orderChanged = !sameIds(before.ids,next.ids);
    if (!orderChanged && !changed.length) return;
    this.value = {ids:orderChanged?next.ids:before.ids,failures:next.failures};
    for (const id of changed) this.rowListeners.get(id)?.forEach(notify => notify());
    this.listeners.forEach(notify => notify());
    if (shared && orderChanged) this.sharedIdsChanged?.(before.ids,next.ids);
  }

  private update(change: (current: Saved)=>Saved) {
    this.storage.update(change,(before,after)=>{
      if (!sameIds(before.ids,after.ids)) this.saveNative(after.ids);
    });
  }

  importNative(value: unknown, available: readonly Row[]) {
    const ready = new Set(available.filter(row => row.st === 'pub').map(row => row.id));
    const incoming = idsFrom(value).filter(id=>ready.has(id));
    this.update(current=>{
      if (current.nativeRestored) return current;
      const skipped = new Set([...current.ids,...current.removed]);
      return {...current,ids:[...incoming.filter(id=>!skipped.has(id)),...current.ids],nativeRestored:true,removed:[]};
    });
  }

  /** markedByAdd：这次加的时候顺带打上“已审”的那些（加之前还没审）。 */
  add(ids: readonly string[], markedByAdd: ReadonlySet<string> = new Set()) {
    const wanted = idsFrom(ids).filter(id=>!this.finished.has(id));
    if (!wanted.length) return [];
    this.sync();
    const added = wanted.filter(id=>!this.has(id));
    this.update(current=>{
      const existing = new Set(current.ids);
      const additional = wanted.filter(id=>!existing.has(id));
      if (!additional.length) return current;
      const addMarks = {...current.addMarks};
      for (const id of additional) addMarks[id] = markedByAdd.has(id);
      return {...current,ids:[...current.ids,...additional],addMarks};
    });
    return added;
  }

  /** 拿出来之前看一眼：哪些的“已审”是加的时候顺带打的（marked），哪些没有记录（unknown，12-01 以前加进来的）。 */
  addMarksOf(ids: readonly string[]) {
    const marks = this.storage.value.addMarks, marked: string[] = [], unknown: string[] = [];
    for (const id of ids) {
      if (!Object.hasOwn(marks,id)) unknown.push(id);
      else if (marks[id]) marked.push(id);
    }
    return {marked,unknown};
  }

  remove(ids: readonly string[]) {
    if (!ids.length) return;
    this.update(current=>this.without(current,new Set(ids),current.failures));
  }

  private without(current: Saved, removed: ReadonlySet<string>, failures: ReadonlyMap<string,string>): Saved {
    if (!removed.size) return failures===current.failures ? current : {...current,failures};
    const ids = current.ids.filter(id=>!removed.has(id));
    const duringRestore = current.nativeRestored ? current.removed : [...new Set([...current.removed,...removed])];
    if (ids.length===current.ids.length && duringRestore.length===current.removed.length && failures===current.failures) return current;
    const remainingFailures = new Map(failures);
    for (const id of removed) remainingFailures.delete(id);
    const addMarks = {...current.addMarks};
    for (const id of removed) delete addMarks[id];
    return {...current,ids,failures:remainingFailures,removed:duringRestore,addMarks};
  }

  reconcile(rows: readonly Row[], candidates?: ReadonlySet<string>) {
    if (!this.value.ids.length && !this.finished.size) return;
    const ready = new Set(rows.filter(row => row.st === 'pub').map(row => row.id));
    const removed = this.value.ids.filter(id => !ready.has(id) && (!candidates || candidates.has(id)));
    this.remove(removed);
    for (const id of this.finished.keys()) if (!ready.has(id)) this.finished.delete(id);
  }

  applyResults(results: readonly Result[], failureText: (message?: string) => string) {
    const removed = new Set<string>();
    const failed = new Map<string,string>();
    for (const row of results) {
      const id = row.video_id;
      if (!this.has(id)) continue;
      if (row.result === 'published' || row.result === 'scheduled') {
        this.finished.set(id, row.result === 'published' ? 'sent' : 'scheduled');
        removed.add(id);
      } else if (row.result === 'failed') {
        failed.set(id,failureText(row.message));
      }
    }
    if (!removed.size && !failed.size) return;
    this.update(current=>{
      let failures: Map<string,string> | undefined;
      for (const id of current.ids) {
        const reason = failed.get(id);
        if (reason===undefined || removed.has(id) || current.failures.get(id)===reason) continue;
        (failures??=new Map(current.failures)).set(id,reason);
      }
      return this.without(current,removed,failures??current.failures);
    });
  }

  count(ids: readonly string[]) {
    return ids.reduce((total, id) => total + Number(this.has(id)), 0);
  }
}
