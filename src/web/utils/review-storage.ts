type Change<T> = (current: T) => T;

// The same storage key doubles as a browser-wide lock name. Reads inside
// the lock merge each operation with the latest state, even before a tab
// has received the other tab's storage event.
export class ReviewStorage<T> {
  value: T;
  private saved: T;
  private pending = 0;
  private task = Promise.resolve();
  private writable = true;
  private serialized?: string | null;
  private decoded?: T;

  constructor(
    private readonly key: string,
    empty: T,
    private readonly decode: (value: unknown) => T | undefined,
    private readonly encode: (value: T) => unknown,
    private readonly changed: (before: T, after: T, shared: boolean) => void,
  ) {
    this.value = this.saved = this.read() ?? empty;
  }

  private read() {
    if (!this.writable) return undefined;
    try {
      const serialized = localStorage.getItem(this.key);
      if (serialized !== this.serialized) {
        this.decoded = this.decode(JSON.parse(serialized || 'null'));
        this.serialized = serialized;
      }
      return this.decoded;
    } catch { return undefined; }
  }

  private show(value: T, shared: boolean) {
    if (value === this.value) return;
    const before = this.value;
    this.value = value;
    this.changed(before,value,shared);
  }

  sync(key?: string | null) {
    if (this.pending || key && key !== this.key) return;
    this.saved = this.read() ?? this.saved;
    this.show(this.saved,true);
  }

  update(change: Change<T>, committed?: (before: T, after: T) => void) {
    this.sync();
    const commit = () => {
      const before = this.read() ?? this.saved;
      const next = this.saved = change(before);
      if (next === before) return;
      if (this.writable) {
        try {
          const serialized = JSON.stringify(this.encode(next));
          localStorage.setItem(this.key,serialized);
          this.serialized = serialized;
          this.decoded = next;
        } catch { this.writable = false; }
      }
      committed?.(before,next);
    };
    const locks = globalThis.navigator?.locks;
    if (!locks) {
      commit();
      this.show(this.saved,false);
      return;
    }
    this.pending++;
    // A browser that exposes the API but denies locks can still use the
    // same latest-value merge as browsers without the API.
    this.task = locks.request(this.key,commit).catch(commit).finally(() => {
      if (!--this.pending) this.sync();
    });
    this.show(change(this.value),false);
  }

  settled() { return this.task; }
  latest() { return this.read() ?? this.value; }
}
