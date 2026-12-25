// Hold a slot while a player can issue direct range requests, or until its
// native-auth body fetch finishes. Local blobs need no HTTP/1.1 connection.
type Job = {start: () => void; active: boolean; cancelled: boolean};
const waiting: Job[] = [];
let active = 0;
function drain() {
  while (active < 2 && waiting.length) {
    const job = waiting.shift()!;
    if (job.cancelled) continue;
    job.active = true;
    active++;
    job.start();
  }
}
export function queueVideo(start: () => void): () => void {
  const job: Job = {start, active: false, cancelled: false};
  waiting.push(job);
  queueMicrotask(drain);
  return () => {
    if (job.cancelled) return;
    job.cancelled = true;
    if (job.active) {
      // pause/remove src/load cancel asynchronously in Chromium's media/network
      // process. Keep the slot briefly while that cancellation is dispatched;
      // a microtask handoff can otherwise overlap the old and new HTTP streams.
      setTimeout(() => { active--; drain(); }, 50);
    } else {
      const index = waiting.indexOf(job);
      if (index >= 0) waiting.splice(index, 1);
      queueMicrotask(drain);
    }
  };
}
