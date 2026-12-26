import type { LedgerDatabase } from '../db.js';

export function refreshCommentSelectionHabit(db: LedgerDatabase, accountId: string) {
  // Plan order stays stable when an older scheduled post is later reconciled.
  const latest = db.prepare(`
    SELECT p.comment_selection, j.created_at FROM publish_items p
    JOIN publish_jobs j ON j.id=p.job_id
    WHERE p.account_id=? AND p.result IN ('scheduled','published')
    ORDER BY j.created_at DESC, j.rowid DESC, p.rowid DESC LIMIT 1
  `).get(accountId) as {comment_selection: number; created_at: number} | undefined;
  if (!latest) {
    db.prepare('UPDATE account_habits SET comment_selection=0 WHERE account_id=?').run(accountId);
    return;
  }
  db.prepare(`
    INSERT INTO account_habits(account_id,is_original,updated_at,demo,comment_selection)
    SELECT id,1,?,demo,? FROM accounts WHERE id=?
    ON CONFLICT(account_id) DO UPDATE SET comment_selection=excluded.comment_selection
  `).run(latest.created_at, latest.comment_selection, accountId);
}
