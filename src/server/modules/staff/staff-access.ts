import Database from 'better-sqlite3';
import { audit, type UserRow } from '../../auth/auth.js';
import type { LedgerDatabase } from '../../db.js';

export function openStaffReader(main: LedgerDatabase) {
  // Anonymous SQLite databases have no filename another connection can open.
  const reader = new Database(main.memory ? main.serialize() : main.name, { readonly: true, fileMustExist: true });
  reader.pragma('query_only = ON');
  return reader;
}

export function auditView(db: LedgerDatabase, viewer: UserRow, target: string, at: number) {
  const previous = db.prepare(`
    SELECT 1 FROM audit_logs WHERE action='view_staff_workspace' AND target_id=? AND actor_id=?
      AND created_at>? LIMIT 1
  `);
  const recentlyViewed = () => previous.get(target, viewer.id, at - 10 * 60_000);
  if (recentlyViewed()) return;
  // Acquire the write lock and check again for a simultaneous visit from another process.
  db.transaction(() => {
    if (!recentlyViewed()) audit(db, viewer, 'view_staff_workspace', target, {
      viewer: viewer.id, target, role: viewer.role,
    }, at);
  }).immediate();
}