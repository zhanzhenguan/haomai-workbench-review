import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, audit, getUser } from "../../auth/auth.js";
import { assertScope } from "../../auth/access.js";
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import type { Dashboard } from "../../../shared/core/dashboard.js";
import { requestHotPreviews } from '../hot/hot-ranking.js';
import { getVideoData } from '../video/video-data.js';
import { getDashboard } from "./dashboard.js";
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
    z
      .enum(["day", "week", "month"])
      .default("day")
      .parse((req.query as any).period);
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
  app.post("/api/dashboard/resolutions", { preHandler: guard }, async (req) => {
    const input = z
        .object({
          key: z.string().max(200),
          fingerprint: z.string().length(64),
        })
        .strict()
        .parse(req.body),
      actor = req.auth!.user;
    const issue = getDashboard(db, config, actor, now(), "day").issues.find(
      (i) => i.key === input.key && i.fingerprint === input.fingerprint,
    );
    if (!issue)
      throw new ApiError(409, "ISSUE_CHANGED", "情况已经变了，请刷新后再看");
    db.transaction(() => {
      db.prepare(
        "INSERT INTO resolutions(id,actor_id,issue_key,fingerprint,resolved_at,demo) VALUES (?,?,?,?,?,?) ON CONFLICT(actor_id,issue_key,fingerprint) DO NOTHING",
      ).run(
        randomUUID(),
        actor.id,
        input.key,
        input.fingerprint,
        now(),
        actor.demo,
      );
      if (actor.role === "admin")
        audit(
          db,
          actor,
          "resolve_issue",
          input.key,
          { fingerprint: input.fingerprint },
          now(),
        );
    })();
    return { ok: true };
  });
  app.post("/api/dashboard/nudges", { preHandler: guard }, async (req) => {
    const input = z
        .object({
          messages: z
            .array(
              z
                .object({
                  targetId: z.string().uuid(),
                  text: z.string().min(1).max(5000),
                })
                .strict(),
            )
            .min(1)
            .max(100),
        })
        .strict()
        .parse(req.body),
      actor = req.auth!.user;
    db.transaction(() => {
      for (const m of input.messages) {
        const u = getUser(db, m.targetId);
        assertScope(actor, u);
        db.prepare("INSERT INTO nudges VALUES (?,?,?,?,?,?)").run(
          randomUUID(),
          actor.id,
          m.targetId,
          m.text,
          now(),
          u!.demo,
        );
      }
      if (actor.role === "admin")
        audit(
          db,
          actor,
          "copy_nudge",
          null,
          { targetIds: input.messages.map((m) => m.targetId) },
          now(),
        );
    })();
    return { ok: true };
  });
  app.post("/api/dashboard/assignments", { preHandler: guard }, async (req) => {
    const input = z
        .object({
          videoId: z.string().uuid(),
          assigneeId: z.string().uuid(),
          videoData: z.boolean().optional(),
          note: z.string().max(1000).default(""),
        })
        .strict()
        .parse(req.body),
      actor = req.auth!.user;
    if(input.videoData&&actor.role!=='leader')throw new ApiError(403,'FORBIDDEN','只有组长可以派本组数据页的片子');
    const data = getDashboard(db, config, actor, now(), "day"),
      film=input.videoData?getVideoData(db,actor,now(),{scope:'group'}).films.find(f=>f.videoId===input.videoId&&f.canRewrite):undefined,
      hot = input.videoData?(film?{id:film.videoId!,ownerId:film.ownerId}:undefined):data.hot.find((v) => v.id === input.videoId),
      target = getUser(db, input.assigneeId);
    if (!hot)
      throw new ApiError(403, "FORBIDDEN", "只能派当前权限内的近7天爆款");
    assertScope(actor, target);
    if (
      !target ||
      target.status !== "active" ||
      target.id === hot.ownerId ||
      !target.group_id ||
      target.role !== "member"
    )
      throw new ApiError(400, "ASSIGNEE_INVALID", "请选择另一位正常同事");
    const id = randomUUID();
    db.transaction(() => {
      db.prepare("INSERT INTO assignments VALUES (?,?,?,?,?,?,?)").run(
        id,
        hot.id,
        target.id,
        actor.id,
        input.note,
        now(),
        target.demo,
      );
      if (actor.role === "admin")
        audit(
          db,
          actor,
          "assign_hot",
          hot.id,
          { assigneeId: target.id },
          now(),
        );
    })();
    return { id };
  });
  app.post("/api/dashboard/shares", { preHandler: guard }, async (req) => {
    const actor = req.auth!.user;
    if (actor.role !== "admin")
      throw new ApiError(403, "FORBIDDEN", "只有管理员可以分享公司爆款");
    const input = z
        .object({ videoId: z.string().uuid() })
        .strict()
        .parse(req.body),
      hot = getDashboard(db, config, actor, now(), "day").hot.find(
        (h) => h.id === input.videoId,
      );
    if (!hot) throw new ApiError(404, "NOT_FOUND", "这条不在当前榜单里");
    db.transaction(() => {
      db.prepare("INSERT INTO hot_shares VALUES (?,?,?,?,?)").run(
        randomUUID(),
        hot.id,
        actor.id,
        now(),
        actor.demo,
      );
      audit(db, actor, "copy_hot_share", hot.id, { group: hot.group }, now());
    })();
    return { ok: true };
  });
  app.get(
    "/api/dashboard/export",
    { preHandler: guard },
    async (req, reply) => {
      const d = dashboard(req),
        admin = req.auth!.user.role === "admin";
      const cell = (v: unknown) =>
        '"' +
        String(v ?? "")
          .replace(/^[=+\-@]/, "'$&")
          .replaceAll('"', '""') +
        '"';
      const rows: any[][] = [
        [
          "类型",
          "组",
          "姓名",
          "小组",
          "交了",
          "正在做",
          "可以发",
          "剪映里",
          "已发",
          "发布率",
          "播放",
        ],
      ];
      if (admin)
        for (const g of d.groups)
          rows.push([
            "组",
            g.name,
            "",
            "",
            g.sub,
            g.make,
            g.ready,
            g.jy,
            g.pub,
            g.rate + "%",
            g.plays,
          ]);
      for (const m of d.members)
        rows.push([
          "人员",
          m.groupName,
          m.name,
          m.teamLead ? m.name : m.teamLeadName || "",
          m.sub,
          m.make,
          m.ready,
          m.jy,
          m.pub,
          m.rate + "%",
          m.plays,
        ]);
      return reply
        .header(
          "Content-Disposition",
          `attachment; filename="haomai-${d.period}.csv"`,
        )
        .type("text/csv; charset=utf-8")
        .send(
          "\ufeff" + rows.map((row) => row.map(cell).join(",")).join("\r\n"),
        );
    },
  );
}
