import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import type { Dashboard, Period } from "../../../shared/core/dashboard.js";
import { requestHotPreviews } from '../hot/hot-ranking.js';
import {
  assignDashboardHot,
  dashboardCsv,
  getDashboard,
  resolveDashboardIssue,
  sendDashboardNudges,
  shareDashboardHot,
} from "./dashboard-service.js";
import { assignmentInput, nudgesInput, periodQuery, resolutionInput, shareInput } from './dashboard-schema.js';
import { readDashboardInWorker, type DashboardWorkers } from './dashboard-workers.js';

export function registerDashboard(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: (req: FastifyRequest) => Promise<void>,
  workers?:DashboardWorkers,
) {
  const guard = async (req: FastifyRequest) => {
    await auth(req);
    if (req.auth!.user.role === "member")
      throw new ApiError(403, "FORBIDDEN", "只有组长和管理员可以操作");
  };
  const period = (req: FastifyRequest) =>
    periodQuery.parse((req.query as any).period) as Period;
  const dashboard = (req: FastifyRequest) =>
    getDashboard(db, config, req.auth!.user, now(), period(req));
  app.get("/api/dashboard", { preHandler: guard }, async (req,reply) => {
    let data:Dashboard|undefined;
    if(workers?.available&&!db.inTransaction){
      const at=now();
      data=await readDashboardInWorker(workers,db,req,reply,now,'dashboard',period(req),at) as Dashboard|undefined;
      if(reply.raw.destroyed)return reply;
      if(!data)await guard(req);
    }
    data??=dashboard(req);
    requestHotPreviews(db,data.hot,now(),req.auth!.user,config);
    return data;
  });
  app.post("/api/dashboard/resolutions", { preHandler: guard }, async (req) =>
    resolveDashboardIssue(db, config, req.auth!.user, now, resolutionInput.parse(req.body)),
  );
  app.post("/api/dashboard/nudges", { preHandler: guard }, async (req) =>
    sendDashboardNudges(db, req.auth!.user, now, nudgesInput.parse(req.body)),
  );
  app.post("/api/dashboard/assignments", { preHandler: guard }, async (req) =>
    assignDashboardHot(db, config, req.auth!.user, now, assignmentInput.parse(req.body)),
  );
  app.post("/api/dashboard/shares", { preHandler: guard }, async (req) => {
    const actor = req.auth!.user;
    if (actor.role !== "admin")
      throw new ApiError(403, "FORBIDDEN", "只有管理员可以分享公司爆款");
    const { videoId } = shareInput.parse(req.body);
    return shareDashboardHot(db, config, actor, now, videoId);
  });
  app.get(
    "/api/dashboard/export",
    { preHandler: guard },
    async (req, reply) => {
      const { filename, body } = dashboardCsv(db, config, req.auth!.user, now, period(req));
      return reply
        .header(
          "Content-Disposition",
          `attachment; filename="${filename}"`,
        )
        .type("text/csv; charset=utf-8")
        .send(body);
    },
  );
}