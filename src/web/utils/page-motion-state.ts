// Presentation state only. A repeated snapshot is not a new event.
export const pmEase = 'cubic-bezier(.16,1,.3,1)';
export const finiteProgress = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
export function queueAhead(jobs: {id:string;createdAt:number;status?:string;st?:string}[], job: {id:string;createdAt:number}) {
  return jobs.filter(x => x.id !== job.id && ['queued','queue'].includes(x.status || x.st || '') && x.createdAt < job.createdAt).length;
}
export function readyTransitions(previous: Map<string,string>, items: {id:string;st:string}[]) {
  return items.filter(x => previous.get(x.id) === 'make' && (x.st === 'pub' || x.st === 'jy')).map(x => x.id);
}
export function publishedOut(previous: {id:string;st:string}[], items: {id:string;st:string}[]) {
  const ready = previous.filter(x => x.st === 'pub');
  const next = new Map(items.map(x => [x.id,x.st]));
  // Absence alone may be deletion: only an explicit published state is evidence.
  return ready.length > 0 && !items.some(x => x.st === 'pub') && ready.every(x => next.get(x.id) === 'done') ? ready.length : 0;
}
export function publishMotion(status: string, awaiting = false) {
  if (awaiting || ['scan','held'].includes(status)) return 'attention';
  if (['published','scheduled','ok'].includes(status)) return 'done';
  if (['failed','uncertain'].includes(status)) return 'failed';
  return status === 'sending' ? 'sending' : 'queued';
}
export class PollSignal {
  failures = 0;
  recoveredAt = 0;
  success(now = Date.now()) { if (this.failures >= 2) this.recoveredAt = now; this.failures = 0; }
  failure() { this.failures++; }
  value(now = Date.now()) { return this.failures >= 2 ? 'offline' : this.recoveredAt > 0 && now - this.recoveredAt < 1600 ? 'recovered' : ''; }
}
