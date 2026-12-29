import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PerfStore } from './perf-store.js';
import { perfBatchSchema, perfEnabled, readBackupStatus, setPerfEnabled } from './perf-service.js';

type Guard = (req: FastifyRequest) => Promise<void>;

export function registerPerf(app: FastifyInstance, store: PerfStore, dataDir: string, auth: Guard, admin: Guard) {
    app.post('/api/perf', { preHandler: auth, bodyLimit: 65536 }, async (req, reply) => { if (!perfEnabled(store.db))
        return reply.code(204).send(); const batch = perfBatchSchema.parse(req.body); if (!store.ingest(req.auth!.user.id, batch))
        return reply.code(400).send({ code: 'PERF_TIME', message: '记录时间不合适' }); return reply.code(204).send(); });
    app.get('/api/admin/perf', { preHandler: admin }, async (req) => store.report(z.enum(['today', 'week']).parse((req.query as any)?.range || 'today')));
    app.get('/api/admin/perf-settings', { preHandler: admin }, async () => ({ enabled: perfEnabled(store.db) }));
    app.put('/api/admin/perf-settings', { preHandler: admin }, async (req) => { const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body); setPerfEnabled(store.db, enabled, store.now()); if (!enabled)
        store.pending = []; return { enabled }; });
    app.get('/api/admin/backup-status', { preHandler: admin }, async () => readBackupStatus(dataDir, store.now()));
}