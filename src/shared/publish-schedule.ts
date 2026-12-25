// WeChat Channels scheduling uses China Standard Time.
const chinaOffset = 8 * 3600_000;
export function publishScheduleProblem(at: number | null, now: number) {
  if (at === null) return;
  if (!Number.isSafeInteger(at) || at < now + 60_000 || at > 8.64e15 - chinaOffset)
    return {code: 'PAST_SCHEDULE', message: '定时时间至少留一分钟，请先改好再发布'};
}
export function chinaScheduleDay(at: number) {
  return new Date(at + chinaOffset).toISOString().slice(0, 10);
}

export function publishScheduleRange(now: number) {
  const first = new Date(Math.ceil((now + 60_000) / 60_000) * 60_000 + chinaOffset).toISOString();
  return {firstDate: first.slice(0, 10), firstTime: first.slice(11, 16)};
}
