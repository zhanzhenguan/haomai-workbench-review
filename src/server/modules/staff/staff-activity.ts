import { DAY, scope, type UserRow } from '../../auth/auth.js';
import { backlogFromInputs, readBacklogInputs } from '../review/review-backlog.js';
import type { LedgerDatabase } from '../../db.js';
import { privateText } from '../../utils/staff-snapshot-filter.js';
import { returnedReason } from '../../../shared/queue-reason.js';

type ActivityType = 'submitted' | 'imported' | 'published' | 'returned' | 'read' | 'stuck';
type Activity = { type: ActivityType; at: number; text: string };
type EventRow = { userId: string; at: number; type: string; reason: string | null; account: string | null };
type ReadRow = { userId: string; at: number; total: number; ok: number };

function describeEvent(row: EventRow): Activity {
  const at = row.at;
  switch (row.type) {
    case 'submitted': return { type: 'submitted', at, text: '交了 1 条' };
    case 'imported': return { type: 'imported', at, text: '导入了 1 条' };
    case 'publication_result': return { type: 'published', at, text: row.account && !privateText(row.account)
      ? `发了 1 条到「${row.account}」` : '发了 1 条' };
    default: return { type: 'returned', at, text: typeof row.reason === 'string' && row.reason && !privateText(row.reason)
      ? '被退回：' + returnedReason(row.reason) : '被退回' };
  }
}

export function staffActivity(db: LedgerDatabase, viewer: UserRow, at: number, stuckHours: number) {
  const where = scope(viewer, 'u.id', 'u.group_id', 'u.demo');
  const users = db.prepare(`
    SELECT u.id FROM users u WHERE u.role='member' AND u.demo=? AND ${where.sql}
    ORDER BY u.created_at,u.id
  `).pluck().all(viewer.demo, ...where.params) as string[];
  const recent = new Map(users.map(id => [id, [] as Activity[]]));
  if (!users.length) return { items: [] };
  const window = { ids: JSON.stringify(users), demo: viewer.demo, since: at - 7 * DAY, at };

  const events = db.prepare(`
    WITH ranked AS (
      SELECT e.user_id AS userId,e.type,e.occurred_at AS at,e.payload_json,
        row_number() OVER (PARTITION BY e.user_id ORDER BY e.occurred_at DESC,e.client_event_id DESC) AS pos
      FROM video_events e INDEXED BY events_owner_type
      WHERE e.user_id IN (SELECT value FROM json_each(@ids)) AND e.demo=@demo
        AND e.type IN ('submitted','imported','publication_result','problem')
        AND e.occurred_at BETWEEN @since AND @at
        AND (e.type IN ('submitted','imported')
          OR (e.type='publication_result' AND json_extract(e.payload_json,'$.data.result')='published')
          OR (e.type='problem' AND json_extract(e.payload_json,'$.data.kind')='returned'))
    )
    SELECT r.userId,r.at,r.type,CASE WHEN r.type='problem' THEN json_extract(r.payload_json,'$.data.reason') END AS reason,
      a.name AS account FROM ranked r LEFT JOIN accounts a ON r.type='publication_result'
        AND a.id=json_extract(r.payload_json,'$.data.accountId') AND a.demo=@demo
    WHERE r.pos<=3 ORDER BY r.userId,r.pos
  `).all(window) as EventRow[];
  for (const row of events) recent.get(row.userId)!.push(describeEvent(row));

  const reads = db.prepare(`
    WITH batches AS (
      SELECT user_id AS userId,captured_at AS at,count(DISTINCT account_id) AS total,
        count(DISTINCT CASE WHEN result='ok' THEN account_id END) AS ok
      FROM account_reads WHERE user_id IN (SELECT value FROM json_each(@ids)) AND demo=@demo
        AND captured_at BETWEEN @since AND @at GROUP BY user_id,captured_at
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY userId ORDER BY at DESC) AS pos FROM batches
    ) SELECT userId,at,total,ok FROM ranked WHERE pos<=3 ORDER BY userId,pos
  `).all(window) as ReadRow[];
  for (const row of reads) {
    const text = row.ok ? `拿了 ${row.ok} 个号的数据` : `${row.total} 个号没拿到数据`;
    const remainder = row.ok && row.ok < row.total ? `，另有 ${row.total - row.ok} 个号没拿到` : '';
    recent.get(row.userId)!.push({ type: 'read', at: row.at, text: text + remainder });
  }

  const age = stuckHours * 3600_000;
  const making = db.prepare(`
    SELECT id,user_id,status,submitted_at,updated_at FROM videos
    WHERE user_id IN (SELECT value FROM json_each(?)) AND demo=? AND status='making'
      AND merged_into_video_id IS NULL AND submitted_at<?
  `).all(window.ids, viewer.demo, at - age) as { id: string; user_id: string; status: string; submitted_at: number; updated_at: number }[];
  if (making.length) {
    const evidence = readBacklogInputs(db, [], making.map(video => video.id), at);
    const backlog = backlogFromInputs(evidence, at);
    const stuck = new Map<string, Map<number, number>>();
    for (const video of making) {
      const state = backlog.classify(video).state;
      if (state !== 'stuck' && state !== 'failed') continue;
      // The dashboard requires both a strict age threshold and a fresh, received queue observation.
      const snapshot = evidence.snapshots.get(video.id)!;
      const since = Math.max(Math.floor(video.submitted_at + age) + 1, snapshot.observed_at, snapshot.received_at);
      if (since < window.since) continue;
      const times = stuck.get(video.user_id) ?? new Map<number, number>();
      times.set(since, (times.get(since) ?? 0) + 1);
      stuck.set(video.user_id, times);
    }
    for (const [id, times] of stuck) {
      for (const [since, count] of times) recent.get(id)!.push({ type: 'stuck', at: since, text: `${count} 条待核对` });
    }
  }

  // The individual SQL limits cannot discard a final top-three entry. At equal times
  // events (in client-event order) precede read batches, which precede inferred states.
  return { items: users.map(userId => ({
    userId, recent: recent.get(userId)!.sort((a, b) => b.at - a.at).slice(0, 3),
  })) };
}
