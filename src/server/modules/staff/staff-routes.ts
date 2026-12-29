import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { assertScope } from '../../auth/access.js';
import { ApiError, getUser, type UserRow } from '../../auth/auth.js';
import type { Config } from '../../infra/config.js';
import type { LedgerDatabase } from '../../db.js';
import { staffActivity } from './staff-activity.js';
import { filterStaffSnapshot } from '../../utils/staff-snapshot-filter.js';
import { auditView, openStaffReader } from './staff-access.js';
import { readStaffWorkspace } from './staff-workspace.js';

interface StaffOptions {
  db: LedgerDatabase;
  config: Pick<Config, 'stuckHours'>;
  now: () => number;
  auth: (request: FastifyRequest) => Promise<void>;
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