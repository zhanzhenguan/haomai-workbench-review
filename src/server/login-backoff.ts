const RESET_MS = 60_000;
const MAX_SOURCES = 10_000;

export function loginBackoff() {
  const failures = new Map<string, { count: number; until: number; last: number }>();
  function recent(key: string, now: number) {
    const state = failures.get(key);
    if (state && now - state.last < RESET_MS) return state;
    failures.delete(key);
  }
  return {
    waiting: (key: string, now: number) => (recent(key, now)?.until ?? 0) > now,
    fail(key: string, now: number) {
      const count = Math.min((recent(key, now)?.count ?? 0) + 1, 7);
      const delay = count < 3 ? 0 : 500 * 2 ** (count - 3);
      failures.delete(key);
      failures.set(key, { count, until: now + delay, last: now });
      if (failures.size > MAX_SOURCES) failures.delete(failures.keys().next().value!);
    },
    clear: (key: string) => failures.delete(key),
  };
}
