import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { parse } from "csv-parse/sync";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { checkLibraryRoot } from "../../shared/workspace/library-root.js";
import type { Person, UserInput } from "../../shared/schema.js";
import { userSchema } from "../../shared/schema.js";
import {
  accountDisplay,
  accountUserSql,
  addAccountUser,
  syncUserAccounts,
  userAccounts,
} from "../auth/account-identity.js";
import {
  ApiError,
  audit,
  getUser,
  hashPassword,
  initialPassword,
  maskPhone,
  publicUser,
  scope,
  type UserRow,
} from "../auth/auth.js";
import { isolatedParams, isolatedSql, permissionFlags } from "../auth/permission-flags.js";
import {
  saveTeam,
  teamAssignmentChanges,
  teamAssignments,
  teamState,
} from "../auth/team-users.js";
import type { LedgerDatabase } from "../db.js";
import type { Config } from "../infra/config.js";
import { renameEditingGroupConfig } from "../modules/editing/editing-dist-config.js";
import { groupLibraryRootsOverlap } from "../utils/group-library-roots.js";

type PreHandler = (req: FastifyRequest) => Promise<void>;

/** 组、人员、令牌、审计、名单导入与只读账号/视频列表。 */
export function registerAdminUsers(
  app: FastifyInstance,
  deps: {
    db: LedgerDatabase;
    config: Config;
    now: () => number;
    auth: PreHandler;
    admin: PreHandler;
    loginUrl: (req: FastifyRequest) => string;
  },
) {
  const { db, config, now, auth, admin, loginUrl } = deps;

  function person(user: UserRow, accountNotices:string[]=[]): Person {
    const client = db
      .prepare(
        "SELECT version,last_seen_at FROM clients WHERE user_id=?"+isolatedSql(" AND demo=?")+" ORDER BY last_seen_at DESC LIMIT 1",
      )
      .get(user.id,...isolatedParams(user.demo)) as
      | { version: string | null; last_seen_at: number }
      | undefined;
    const accountDetails=accountDisplay(db,user.id);
    const accounts=accountDetails.map(a=>({name:a.name}));
    const versionLess = (a: string, b: string) => {
      const x = a.split(".").map(Number),
        y = b.split(".").map(Number);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
      }
      return false;
    };
    return {
      ...publicUser(user, config.dataDir),
      accountDetails,accountNotices,
      teamLead: !!user.team_lead,
      teamLeadId: user.team_lead_id,
      teamLeadName: user.team_lead_id ? getUser(db,user.team_lead_id,user.demo)?.name ?? null : null,
      teamSize: (db.prepare("SELECT COUNT(*) AS n FROM users WHERE team_lead_id=? AND group_id=?"+isolatedSql(' AND demo=?')+" AND role='member' AND team_lead=0").get(user.id,user.group_id,...isolatedParams(user.demo)) as {n:number}).n,
      accounts: accounts.map((a) => a.name),
      clientVersion: client?.version || null,
      lastSeenAt: client?.last_seen_at || null,
      createdAt: user.created_at,
      old:
        !!client?.version &&
        versionLess(client.version, config.minClientVersion),
      online: !!client && client.last_seen_at > now() - 60 * 60000,
    };
  }
  function validateGroup(input: UserInput, demo: number) {
    if (
      input.groupId &&
      !db.prepare("SELECT 1 FROM groups WHERE id=?"+isolatedSql(" AND demo=?")).get(input.groupId,...isolatedParams(demo))
    )
      throw new ApiError(400, "UNKNOWN_GROUP", "这个组不存在");
    if (input.accounts.length && !input.groupId)
      throw new ApiError(400, "GROUP_REQUIRED", "登记视频号需要先选组");
  }
  function insertUser(input: UserInput, hash: string, actor: UserRow) {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO users(id,name,phone,group_id,role,status,password_hash,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      input.name,
      input.phone,
      input.groupId,
      input.role,
      input.status,
      hash,
      now(),
      now(),
      permissionFlags.isolateDemo?actor.demo:0,
    );
    const accountNotices=[...new Set(input.accounts)].map(name=>addAccountUser(db,getUser(db,id)!,name,now())).flatMap(r=>r.shared?[r.shared]:[]);
    const teamBefore = teamAssignments(db,actor.demo);
    saveTeam(db, id, input);
    audit(
      db,
      actor,
      "create_user",
      id,
      {
        name: input.name,
        phone: maskPhone(input.phone),
        groupId: input.groupId,
        role: input.role,
        status: input.status,
        accounts: input.accounts,
        ...teamState(db,id),
        before:null,after:teamState(db,id),
        assignments: teamAssignmentChanges(teamBefore,teamAssignments(db,actor.demo)),
      },
      now(),
    );
    return person(getUser(db, id)!,accountNotices);
  }
  app.get("/api/groups", { preHandler: auth }, async (req) =>
    db
      .prepare(
        req.auth!.user.role === "admin"
          ? "SELECT id,name,library_root AS libraryRoot FROM groups"+isolatedSql(" WHERE demo=?")+" ORDER BY rowid"
          : "SELECT id,name,library_root AS libraryRoot FROM groups WHERE "+isolatedSql("demo=? AND ")+"id=?",
      )
      .all(
        ...isolatedParams(req.auth!.user.demo),
        ...(req.auth!.user.role === "admin" ? [] : [req.auth!.user.group_id]),
      ),
  );
  // 11-04: the group's shared folder (holds 「剪辑协作」). Admin: any group; 组长: only their own group.
  app.patch("/api/groups/:id/library", { preHandler: auth }, async (req) => {
    const actor = req.auth!.user;
    const { id } = req.params as { id: string };
    if (actor.role !== "admin" && !(actor.role === "leader" && actor.group_id === id))
      throw new ApiError(
        403,
        "FORBIDDEN",
        actor.role === "leader" ? "只能设自己组的共享素材库" : "只有管理员和组长能设共享素材库",
      );
    const input = z
      .object({ libraryRoot: z.string().max(4000) })
      .strict()
      .parse(req.body);
    const { value, problem } = checkLibraryRoot(input.libraryRoot.replaceAll("/", "\\"));
    if (problem) throw new ApiError(400, "BAD_LIBRARY_ROOT", problem);
    return db.transaction(() => {
      const groups = db
        .prepare("SELECT id,name,library_root FROM groups"+isolatedSql(" WHERE demo=?")+" ORDER BY rowid")
        .all(...isolatedParams(actor.demo)) as { id: string; name: string; library_root: string }[];
      const group = groups.find((row) => row.id === id);
      if (!group) throw new ApiError(404, "NOT_FOUND", "没找到这个组");
      const conflict = groups.find(
        (row) => row.id !== id && groupLibraryRootsOverlap(value, row.library_root),
      );
      if (conflict)
        throw new ApiError(409, "LIBRARY_ROOT_CONFLICT", `这个路径和${conflict.name}用的共享素材库有重叠，请换一个文件夹`);
      if (group.library_root !== value) {
        db.prepare("UPDATE groups SET library_root=? WHERE id=?"+isolatedSql(" AND demo=?")).run(value, id, ...isolatedParams(actor.demo));
        audit(
          db,
          actor,
          "set_group_library",
          id,
          { group: group.name, before: group.library_root, after: value },
          now(),
        );
      }
      return { id, name: group.name, libraryRoot: value };
    }).immediate();
  });
  app.patch("/api/admin/groups/:id", { preHandler: admin }, async (req) => {
    const { id } = req.params as { id: string };
    const { name } = z
      .object({ name: z.string().trim().min(1).max(30) })
      .strict()
      .parse(req.body);
    const {demo} = req.auth!.user;
    if (!db.prepare("SELECT 1 FROM groups WHERE id=?"+isolatedSql(" AND demo=?")).get(id,...isolatedParams(demo)))
      throw new ApiError(404, "NOT_FOUND", "没找到这个组");
    db.transaction(() => {
      db.prepare("UPDATE groups SET name=? WHERE id=?"+isolatedSql(" AND demo=?")).run(name, id, ...isolatedParams(demo));
      renameEditingGroupConfig(db,id,name);
      audit(db, req.auth!.user, "rename_group", id, { name }, now());
    })();
    return { ok: true };
  });
  app.get("/api/admin/users", { preHandler: admin }, async (req) => {
    const query = z
      .object({ q: z.string().trim().max(100).default("") })
      .parse(req.query);
    const q = /^[\d\s]+$/.test(query.q) ? query.q.replace(/\s/g, "") : query.q;
    const where = q
      ? `${permissionFlags.isolateDemo?" AND ":" WHERE "}(instr(u.name,?)>0 OR instr(u.phone,?)>0 OR EXISTS(SELECT 1 FROM accounts a WHERE ${isolatedSql("a.demo=u.demo AND ")}${accountUserSql('a','u.id')} AND instr(a.name,?)>0))`
      : "";
    const users = db
      .prepare(
        "SELECT u.*,g.name AS group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id"+isolatedSql(" AND g.demo=u.demo WHERE u.demo=?") +
          where +
          " ORDER BY u.created_at DESC,u.rowid DESC",
      )
      .all(...isolatedParams(req.auth!.user.demo),...(q ? [q, q, q] : [])) as UserRow[];
    return {
      people: users.map(user=>person(user)),
      minClientVersion: config.minClientVersion,
    };
  });
  app.get("/api/admin/users/:id", { preHandler: admin }, async (req) => {
    const user = getUser(db, (req.params as { id: string }).id, req.auth!.user.demo);
    if (!user) throw new ApiError(404, "NOT_FOUND", "没找到这个人");
    return { ...person(user), phone: user.phone };
  });
  app.post("/api/admin/users", { preHandler: admin }, async (req, reply) => {
    const input = userSchema.parse(req.body);
    validateGroup(input, req.auth!.user.demo);
    if (db.prepare("SELECT 1 FROM users WHERE phone=?").get(input.phone))
      throw new ApiError(409, "PHONE_EXISTS", "这个手机号已经有账号了");
    const password = initialPassword();
    const hash = await hashPassword(password);
    const user = db.transaction(() =>
      insertUser(input, hash, req.auth!.user),
    )();
    reply.code(201);
    return {
      user,
      phone: input.phone,
      initialPassword: password,
      loginUrl: loginUrl(req),
    };
  });
  app.patch("/api/admin/users/:id", { preHandler: admin }, async (req) => {
    const input = userSchema.parse(req.body);
    validateGroup(input, req.auth!.user.demo);
    const { id } = req.params as { id: string };
    const target = getUser(db, id, req.auth!.user.demo);
    if (!target) throw new ApiError(404, "NOT_FOUND", "没找到这个人");
    if (
      db
        .prepare("SELECT 1 FROM users WHERE phone=? AND id<>?")
        .get(input.phone, id)
    )
      throw new ApiError(409, "PHONE_EXISTS", "这个手机号已经有账号了");
    if (
      target.role === "admin" &&
      target.status === "active" &&
      (input.role !== "admin" || input.status !== "active") &&
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM users WHERE role='admin' AND status='active'"+isolatedSql(' AND demo=?'),
          )
          .get(...isolatedParams(target.demo)) as { n: number }
      ).n <= 1
    )
      throw new ApiError(400, "LAST_ADMIN", "至少要留一个正常使用的管理员");
    const accountNotices:string[]=[];
    db.transaction(() => {
      const beforeTeam = teamState(db,id), beforeAssignments = teamAssignments(db,target.demo);
      db.prepare(
        "UPDATE users SET name=?,phone=?,group_id=?,role=?,status=?,updated_at=? WHERE id=?",
      ).run(
        input.name,
        input.phone,
        input.groupId,
        input.role,
        input.status,
        now(),
        id,
      );
      saveTeam(db,id,input,target);
      const existing=userAccounts(db,id);
      accountNotices.push(...syncUserAccounts(db,target,getUser(db,id)!,input.accounts,now(),req.auth!.user));
      const accessOrder = {member: 0, leader: 1, admin: 2};
      const afterTeam = teamState(db,id);
      const grantsTeam = afterTeam.teamLead && (!beforeTeam.teamLead || afterTeam.teamMemberIds.some(member => !beforeTeam.teamMemberIds.includes(member)));
      const elevated = accessOrder[input.role] > accessOrder[target.role] || grantsTeam ||
        (input.role === "leader" && !!input.groupId && input.groupId !== target.group_id);
      if (input.status === "disabled" || input.phone !== target.phone || elevated)
        db.prepare(
          "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        ).run(now(), id);
      audit(
        db,
        req.auth!.user,
        "edit_user",
        id,
        {
          before: {
            name: target.name,
            phone: maskPhone(target.phone),
            groupId: target.group_id,
            role: target.role,
            status: target.status,
            accounts: existing.map((a) => a.name),
            ...beforeTeam,
          },
          after: { ...input, phone: maskPhone(input.phone), ...afterTeam },
          ...(elevated ? { sessionsRevoked: true } : {}),
          assignments: teamAssignmentChanges(beforeAssignments,teamAssignments(db,target.demo)),
        },
        now(),
      );
    })();
    return { user: person(getUser(db, id)!,accountNotices) };
  });
  app.post(
    "/api/admin/users/:id/reset-password",
    { preHandler: admin },
    async (req) => {
      const { id } = req.params as { id: string };
      const target = getUser(db, id, req.auth!.user.demo);
      if (!target) throw new ApiError(404, "NOT_FOUND", "没找到这个人");
      const password = initialPassword();
      const hash = await hashPassword(password);
      db.transaction(() => {
        db.prepare(
          "UPDATE users SET password_hash=?,must_change_password=1,failed_attempts=0,locked_until=NULL,updated_at=? WHERE id=?",
        ).run(hash, now(), id);
        db.prepare(
          "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        ).run(now(), id);
        audit(
          db,
          req.auth!.user,
          "reset_password",
          id,
          { mustChangePassword: true, sessionsRevoked: true },
          now(),
        );
      })();
      return {
        initialPassword: password,
        phone: target.phone,
        loginUrl: loginUrl(req),
      };
    },
  );
  app.get(
    "/api/admin/users/:id/tokens",
    { preHandler: admin },
    async (req) => ({
      tokens: db
        .prepare(
          "SELECT id,device_id AS deviceId,created_at AS createdAt,expires_at AS expiresAt,last_seen_at AS lastSeenAt,revoked_at AS revokedAt FROM sessions WHERE user_id="+(permissionFlags.isolateDemo?"(SELECT id FROM users WHERE id=? AND demo=?)":"?")+" AND kind='token' ORDER BY created_at DESC",
        )
        .all((req.params as { id: string }).id,...isolatedParams(req.auth!.user.demo)),
    }),
  );
  app.delete("/api/admin/tokens/:id", { preHandler: admin }, async (req) => {
    const { id } = req.params as { id: string };
    const session = db
      .prepare(permissionFlags.isolateDemo?"SELECT s.user_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.kind='token' AND u.demo=?":"SELECT user_id FROM sessions WHERE id=? AND kind='token'")
      .get(id,...isolatedParams(req.auth!.user.demo)) as { user_id: string } | undefined;
    if (!session) throw new ApiError(404, "NOT_FOUND", "没找到这次好麦登录");
    db.transaction(() => {
      db.prepare("UPDATE sessions SET revoked_at=? WHERE id=?").run(now(), id);
      audit(
        db,
        req.auth!.user,
        "revoke_token",
        session.user_id,
        { sessionId: id },
        now(),
      );
    })();
    return { ok: true };
  });
  app.get("/api/admin/audit", { preHandler: admin }, async (req) => {
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(100) })
      .parse(req.query);
    return {
      logs: db
        .prepare(
          "SELECT id,actor_id AS actorId,actor_name AS actorName,action,target_id AS targetId,changes_json AS changes,created_at AS createdAt FROM audit_logs"+isolatedSql(" WHERE demo=?")+" ORDER BY created_at DESC,rowid DESC LIMIT ?",
        )
        .all(...isolatedParams(req.auth!.user.demo),q.limit),
    };
  });

  app.post(
    "/api/admin/users/import",
    { preHandler: admin },
    async (req, reply) => {
      const file = await req.file();
      if (!file) throw new ApiError(400, "FILE_REQUIRED", "请选择一个名单表格");
      const buffer = await file.toBuffer();
      if (file.file.truncated)
        throw new ApiError(413, "FILE_TOO_LARGE", "文件最多 1MB");
      let rows: Record<string, unknown>[];
      try {
        if (/\.xlsx$/i.test(file.filename)) {
          const book = new ExcelJS.Workbook();
          await book.xlsx.load(buffer as never);
          const sheet = book.worksheets[0];
          if (!sheet || sheet.rowCount > 501)
            throw new ApiError(400, "IMPORT_ROWS", "一个表格最多 500 人");
          const headers: string[] = [];
          sheet.getRow(1).eachCell((cell, i) => {
            headers[i] = cell.text.trim();
          });
          rows = [];
          sheet.eachRow((row, n) => {
            if (n === 1) return;
            const record: Record<string, string> = {};
            headers.forEach((h, i) => {
              if (h) record[h] = row.getCell(i).text.trim();
            });
            if (Object.values(record).some(Boolean)) rows.push(record);
          });
        } else if (/\.(csv|tsv)$/i.test(file.filename))
          rows = parse(buffer.toString("utf8"), {
            bom: true,
            columns: true,
            skip_empty_lines: true,
            trim: true,
            delimiter: /\.tsv$/i.test(file.filename) ? "\t" : ",",
            max_record_size: 4096,
          });
        else throw new ApiError(400, "FILE_TYPE", "请用 xlsx、csv 或 tsv 表格");
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(
          400,
          "IMPORT_FORMAT",
          "表格没读出来，请检查表头和文件格式",
        );
      }
      if (!rows.length || rows.length > 500)
        throw new ApiError(400, "IMPORT_ROWS", "一个表格要有 1 到 500 人");
      const groups = db.prepare("SELECT id,name FROM groups"+isolatedSql(" WHERE demo=?")).all(...isolatedParams(req.auth!.user.demo)) as {
        id: string;
        name: string;
      }[];
      const roles: Record<string, string> = {
        组员: "member",
        小组长: "member",
        组长: "leader",
        管理员: "admin",
        member: "member",
        leader: "leader",
        admin: "admin",
      };
      const errors: { row: number; message: string }[] = [];
      const seen = new Set<string>();
      const inputs: UserInput[] = [];
      rows.forEach((row, i) => {
        const group = groups.find(
          (g) => g.name === String(row["组"] || "").trim(),
        );
        const parsed = userSchema.safeParse({
          name: String(row["名字"] || ""),
          phone: String(row["手机号"] || ""),
          groupId: group?.id || null,
          role: roles[String(row["身份"] || "").trim()] || "unknown",
          status: "active",
          teamLead: String(row["身份"] || "").trim() === "小组长",
          accounts: String(row["视频号"] || "")
            .split(/[、,，]/)
            .map((v) => v.trim())
            .filter(Boolean),
        });
        if (!parsed.success) {
          errors.push({ row: i + 2, message: parsed.error.issues[0].message });
          return;
        }
        if (
          !group &&
          String(row["组"] || "").trim() &&
          !["—", "无"].includes(String(row["组"]).trim())
        ) {
          errors.push({ row: i + 2, message: "这个组不存在" });
          return;
        }
        if (
          seen.has(parsed.data.phone) ||
          db.prepare("SELECT 1 FROM users WHERE phone=?").get(parsed.data.phone)
        ) {
          errors.push({
            row: i + 2,
            message: "这个手机号已经有账号了，或在表里重复了",
          });
          return;
        }
        seen.add(parsed.data.phone);
        inputs.push(parsed.data);
      });
      if (errors.length)
        throw new ApiError(
          400,
          "IMPORT_INVALID",
          "名单里有几行需要改，整批还没导入",
          { errors },
        );
      const credentials: {
        input: UserInput;
        password: string;
        hash: string;
      }[] = [];
      for (const input of inputs) {
        const password = initialPassword();
        credentials.push({
          input,
          password,
          hash: await hashPassword(password),
        });
      }
      const created = db.transaction(() => {
        const list = credentials.map((c) => ({
          user: insertUser(c.input, c.hash, req.auth!.user),
          initialPassword: c.password,
          phone: c.input.phone,
          loginUrl: loginUrl(req),
        }));
        audit(
          db,
          req.auth!.user,
          "import_users",
          null,
          { count: list.length, userIds: list.map((c) => c.user.id) },
          now(),
        );
        return list;
      })();
      reply.code(201);
      return { created };
    },
  );

  // 第 1 轮提供最小只读接口，以验证服务端数据范围；报数接口在第 2 轮交。
  app.get("/api/accounts", { preHandler: auth }, async (req) => {
    const actor=req.auth!.user;
    const where = actor.role==='member'?{sql:`a.demo=? AND ${accountUserSql()}`,params:[actor.demo,actor.id,actor.id]}:scope(actor, "a.user_id", "a.group_id", "a.demo");
    return {
      accounts: db
        .prepare(
          `SELECT a.id,a.name,a.user_id AS userId,a.group_id AS groupId FROM accounts a ${isolatedSql("JOIN users u ON u.id=a.user_id AND u.demo=a.demo")} WHERE a.retired_at IS NULL AND ${where.sql}`,
        )
        .all(...where.params),
    };
  });
  app.get("/api/videos", { preHandler: auth }, async (req) => {
    const where = scope(req.auth!.user, "v.user_id", "u.group_id", "v.demo");
    const detail =
      req.auth!.user.role === "member" ? "" : ",v.stuck_reason AS stuckReason";
    return {
      videos: db
        .prepare(
          `SELECT v.id,v.user_id AS userId,v.product,v.status,v.submitted_at AS submittedAt${detail} FROM videos v JOIN users u ON u.id=v.user_id ${isolatedSql("AND u.demo=v.demo")} WHERE v.merged_into_video_id IS NULL AND ${where.sql} ORDER BY v.submitted_at DESC LIMIT 500`,
        )
        .all(...where.params),
    };
  });
  app.get("/api/config", { preHandler: auth }, async () => ({
    enableVideoDownload: config.enableVideoDownload,
    enableVideoReport: config.enableVideoReport,
  }));
}