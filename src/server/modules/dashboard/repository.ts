import type {Statement} from 'better-sqlite3';
import type {UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';

/**
 * 语句按需准备一次并缓存。
 * 老库迁移夹具会拿迁移前的表结构读看板，语句不能在装配期无条件准备。
 */
function memo<T extends Statement>(make: () => T) {
  let statement: T | undefined;
  return () => (statement ??= make());
}

/** 看板读模型仓储：SQL 与语句准备集中在这里，同一语句只准备一次。 */
export function createDashboardRepository(db: LedgerDatabase) {
  const usersWithDemo = memo(() => db.prepare(
    `SELECT u.*,g.name AS group_name FROM users u JOIN groups g ON g.id=u.group_id AND g.demo=u.demo
         WHERE u.demo=? ORDER BY u.created_at,u.id`,
  ));
  const usersLegacyDemo = memo(() => db.prepare(
    `SELECT u.*,g.name AS group_name FROM users u JOIN groups g ON g.id=u.group_id
         WHERE u.demo=? ORDER BY u.created_at,u.id`,
  ));
  const clients = memo(() => db.prepare(
    "SELECT c.* FROM clients c JOIN users u ON u.id=c.user_id WHERE u.demo=?",
  ));
  const resolutions = memo(() => db.prepare(
    "SELECT issue_key,fingerprint FROM resolutions WHERE actor_id=?",
  ));
  const lastNudge = memo(() => db.prepare(
    "SELECT MAX(created_at) AS t FROM nudges WHERE target_id=?",
  ));
  const failedMakeJobs = memo(() => db.prepare(
    "SELECT id,group_id,user_id,failure_reason,updated_at FROM make_jobs WHERE status='failed' AND demo=? AND (?='admin' OR group_id=?)",
  ));
  const groupsWithDemo = memo(() => db.prepare(
    `SELECT * FROM groups WHERE demo=?
      ORDER BY created_at,id`,
  ));
  const groupsLegacyDemo = memo(() => db.prepare(
    `SELECT * FROM groups WHERE demo=? OR id IN (SELECT group_id FROM users WHERE demo=1)
      ORDER BY created_at,id`,
  ));
  const insertResolution = memo(() => db.prepare(
    "INSERT INTO resolutions(id,actor_id,issue_key,fingerprint,resolved_at,demo) VALUES (?,?,?,?,?,?) ON CONFLICT(actor_id,issue_key,fingerprint) DO NOTHING",
  ));
  const insertNudge = memo(() => db.prepare("INSERT INTO nudges VALUES (?,?,?,?,?,?)"));
  const insertAssignment = memo(() => db.prepare("INSERT INTO assignments VALUES (?,?,?,?,?,?,?)"));
  const insertHotShare = memo(() => db.prepare("INSERT INTO hot_shares VALUES (?,?,?,?,?)"));

  return {
    users: (demo: number, legacyDemoGroups: boolean) =>
      (legacyDemoGroups ? usersLegacyDemo().all(demo) : usersWithDemo().all(demo)) as UserRow[],
    clients: (demo: number) => clients().all(demo) as any[],
    resolutions: (actorId: string) => resolutions().all(actorId) as any[],
    lastNudge: (userId: string) => lastNudge().get(userId) as {t: number | null},
    failedMakeJobs: (demo: number, role: string, groupId: string | null) =>
      failedMakeJobs().all(demo, role, groupId) as any[],
    groups: (demo: number, legacyDemoGroups: boolean) =>
      (legacyDemoGroups ? groupsLegacyDemo().all(demo) : groupsWithDemo().all(demo)) as any[],
    insertResolution: (values: unknown[]) => insertResolution().run(...values),
    insertNudge: (values: unknown[]) => insertNudge().run(...values),
    insertAssignment: (values: unknown[]) => insertAssignment().run(...values),
    insertHotShare: (values: unknown[]) => insertHotShare().run(...values),
  };
}

export type DashboardRepository = ReturnType<typeof createDashboardRepository>;