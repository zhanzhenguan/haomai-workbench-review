import {permissionFlags,isolatedSql,isolatedParams} from './permission-flags.js';
import {
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import argon2 from "argon2";
import type { LedgerDatabase } from "../db.js";
import type { Config } from "../infra/config.js";
import type { CurrentUser, Role } from "../../shared/schema.js";
import { avatarAt } from "../modules/media/media-avatar-store.js";

export interface UserRow {
  id: string;
  name: string;
  phone: string;
  group_id: string | null;
  group_name: string | null;
  team_lead: number;
  team_lead_id: string | null;
  role: Role;
  status: "active" | "disabled";
  password_hash: string;
  must_change_password: number;
  failed_attempts: number;
  locked_until: number | null;
  demo: number;
  created_at: number;
  updated_at: number;
}
export interface SessionRow {
  id: string;
  user_id: string;
  kind: "web" | "token";
  csrf_hash: string | null;
  device_id: string | null;
  remember: number;
  expires_at: number;
  revoked_at: number | null;
}
export interface AuthContext {
  user: UserRow;
  session: SessionRow;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
export const DAY = 86400000;
export const COOKIE = "haomai_session";
export const maskPhone = (phone: string) =>
  phone.slice(0, 3) + "****" + phone.slice(7);
export const initialPassword = () =>
  String(randomInt(0, 1_000_000)).padStart(6, "0");
export const hashPassword = (password: string) =>
  argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
export const verifyPassword = (hash: string, password: string) =>
  argon2.verify(hash, password);
export const digest = (config: Config, token: string) =>
  createHmac("sha256", config.sessionSecret).update(token).digest("hex");
export function equalDigest(a: string | null, b: string) {
  return (
    !!a &&
    a.length === b.length &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}
export function getUser(db: LedgerDatabase, id: string, demo?: number) {
  return db
    .prepare(
      "SELECT u.*,g.name AS group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id " + isolatedSql("AND g.demo=u.demo ") + "WHERE u.id=?" + (demo === undefined ? "" : isolatedSql(" AND u.demo=?")),
    )
    .get(id, ...(demo === undefined ? [] : isolatedParams(demo))) as UserRow | undefined;
}
export function publicUser(user: UserRow, dataDir?: string): CurrentUser {
  return {
    id: user.id,
    name: user.name,
    phone: maskPhone(user.phone),
    groupId: user.group_id,
    groupName: user.group_name,
    role: user.role,
    teamLead: user.role === "member" && !!user.team_lead && user.status === "active" && !!user.group_id,
    status: user.status,
    mustChangePassword: !!user.must_change_password,
    avatarAt: dataDir ? avatarAt(dataDir, user.id) : 0,
  };
}
export function createSession(
  db: LedgerDatabase,
  config: Config,
  userId: string,
  kind: "web" | "token",
  now: number,
  deviceId?: string,
  remember = true,
) {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = digest(config, "csrf:" + token);
  const id = randomUUID();
  const expiresAt = now + (kind === "web" && !remember ? DAY / 2 : 30 * DAY);
  db.prepare(
    "INSERT INTO sessions(id,user_id,kind,token_hash,csrf_hash,device_id,remember,created_at,expires_at,last_seen_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run(
    id,
    userId,
    kind,
    digest(config, token),
    digest(config, csrfToken),
    deviceId || null,
    remember ? 1 : 0,
    now,
    expiresAt,
    now,
  );
  return { id, token, csrfToken, expiresAt };
}
export function audit(
  db: LedgerDatabase,
  actor: Pick<UserRow, "id" | "name" | "demo">,
  action: string,
  targetId: string | null,
  changes: unknown,
  now: number,
  eventId: string = randomUUID(),
) {
  db.prepare("INSERT INTO audit_logs VALUES (?,?,?,?,?,?,?,?)").run(
    eventId,
    actor.id,
    actor.name,
    action,
    targetId,
    JSON.stringify(changes),
    now,
    actor.demo,
  );
}
export function scope(
  user: UserRow,
  userColumn: string,
  groupColumn: string,
  demoColumn: string,
): { sql: string; params: (string|number|null)[] } {
  const environment = permissionFlags.isolateDemo ? `${demoColumn}=?` : "1=1";
  if (user.role === "admin") return { sql: environment, params: isolatedParams(user.demo) };
  if (user.role === "leader")
    return { sql: `${environment} AND ${groupColumn}=?`, params: [...isolatedParams(user.demo),user.group_id] };
  return { sql: `${environment} AND ${userColumn}=?`, params: [...isolatedParams(user.demo),user.id] };
}
declare module 'fastify' { interface FastifyRequest { auth: AuthContext | null; } }
