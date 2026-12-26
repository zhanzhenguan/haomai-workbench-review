import Database from 'better-sqlite3';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { assertScope } from '../../auth/access.js';
import { ApiError, audit, getUser, type UserRow } from '../../auth/auth.js';
import type { Config } from '../../infra/config.js';
import type { LedgerDatabase } from '../../db.js';
import { staffActivity } from './staff-activity.js';
import { filterStaffSnapshot } from '../../utils/staff-snapshot-filter.js';
import { readStaffWorkspace } from './staff-workspace.js';

interface StaffOptions {
  db: LedgerDatabase;
  config: Pick<Config, 'stuckHours'>;
  now: () => number;
  auth: (request: FastifyRequest) => Promise<void>;
}

export function openStaffReader(main: LedgerDatabase) {
  // Anonymous SQLite databases have no filename another connection can open.
  const reader = new Database(main.memory ? main.serialize() : main.name, { readonly: true, fileMustExist: true });
  reader.pragma('query_only = ON');
  return reader;
}

function auditView(db: LedgerDatabase, viewer: UserRow, target: string, at: number) {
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

const activityQuery = z.object({ period: z.literal('day').default('day') });
const registerStaff: FastifyPluginAsync<StaffOptions> = async (app, { db, config, now, auth }) => {
  let fileReader: LedgerDatabase | undefined;
  app.addHook('onClose', async () => { fileReader?.close(); });

  function read<T>(request: FastifyRequest, project: (reader: LedgerDatabase, viewer: UserRow) => T) {
    const reader = db.memory ? openStaffReader(db) : (fileReader ??= openStaffReader(db));
    try {
      return reader.transaction(() => {
        const identity = request.auth!.user;
        const viewer = getUser(reader, identity.id);
        if (!viewer || viewer.status !== 'active' || viewer.demo !== identity.demo)
          throw new ApiError(401, 'UNAUTHENTICATED', '请重新登录');
        if (viewer.role !== 'admin' && viewer.role !== 'leader')
          throw new ApiError(403, 'FORBIDDEN', '只有管理员和组长能查看员工状态');
        return project(reader, viewer);
      }).deferred();
    } finally {
      if (db.memory) reader.close();
    }
  }

  const options = { preHandler: auth, exposeHeadRoute: false };
  app.get('/api/staff/activity', options, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return read(request, (reader, viewer) => {
      activityQuery.parse(request.query);
      return staffActivity(reader, viewer, now(), config.stuckHours);
    });
  });

  app.get<{ Params: { id: string } }>('/api/staff/:id/workspace', options, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const at = now(), targetId = request.params.id;
    const { viewer, snapshot } = read(request, (reader, viewer) => {
      const target = getUser(reader, targetId);
      if (!target) throw new ApiError(404, 'STAFF_NOT_FOUND', '找不到这位员工');
      assertScope(viewer, target);
      if (target.role !== 'member' || target.demo !== viewer.demo)
        throw new ApiError(403, 'FORBIDDEN', '只能查看范围内组员和小组长的工作台');
      return { viewer, snapshot: filterStaffSnapshot(reader, target.id, readStaffWorkspace(reader, target, at)) };
    });
    try {
      auditView(db, viewer, targetId, at);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : 'AUDIT_WRITE_FAILED';
      const detail = { viewer: viewer.id, target: targetId, code };
      if (request.log.level) request.log.error(detail, '查看员工工作台审计写入失败');
      else console.error('查看员工工作台审计写入失败', detail);
    }
    return snapshot;
  });
};

export default registerStaff;
