import type {FastifyPluginAsync, FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError, getUser, type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {openStaffReader} from '../staff/staff.js';
import {readCalendarDay, readCalendarMonth} from './publish-calendar.js';

const monthQuery = z.object({month: z.string().regex(/^(?!0000-01|9999-12)\d{4}-(0[1-9]|1[0-2])$/), group: z.string().min(1).max(100).optional()});
const dayQuery = z.object({day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), group: monthQuery.shape.group});

const registerPublishCalendar: FastifyPluginAsync<{
  db: LedgerDatabase; now: () => number; auth: (request: FastifyRequest) => Promise<void>;
}> = async (app, {db, now, auth}) => {
  let fileReader: LedgerDatabase | undefined;
  app.addHook('onClose', async () => { fileReader?.close(); });
  function read<T>(request: FastifyRequest, work: (reader: LedgerDatabase, viewer: UserRow) => T) {
    const reader = db.memory ? openStaffReader(db) : (fileReader ??= openStaffReader(db));
    try {
      return reader.transaction(() => {
        const user = getUser(reader, request.auth!.user.id);
        if (!user || user.status !== 'active' || user.demo !== request.auth!.user.demo)
          throw new ApiError(401, 'UNAUTHENTICATED', '请重新登录');
        if (user.role !== 'admin' && user.role !== 'leader')
          throw new ApiError(403, 'FORBIDDEN', '只有管理员和组长能查看排片');
        return work(reader, user);
      }).deferred();
    } finally {
      if (db.memory) reader.close();
    }
  }

  const options = {preHandler: auth, exposeHeadRoute: false};
  app.get('/api/manage/publish-calendar', options, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return read(request, (reader, user) => {
      const {month, group} = monthQuery.parse(request.query);
      return readCalendarMonth(reader, user, month, group, now());
    });
  });
  app.get('/api/manage/publish-calendar/day', options, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return read(request, (reader, user) => {
      const {day, group} = dayQuery.parse(request.query);
      return readCalendarDay(reader, user, day, group, now());
    });
  });
};
export default registerPublishCalendar;