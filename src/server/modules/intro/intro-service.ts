import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { LedgerDatabase } from "../../db.js";
import type { Config, VideoStorage } from "../../infra/config.js";
import { ApiError, audit, type UserRow } from "../../auth/auth.js";
import { signCos, signPreviewTicket, signStableImage, signVideoPlay, validPreviewTicket } from "../video/video-preview-storage.js";
import { introProductCatalog } from "./intro-products.js";
import { abortIntroUpload, INTRO_PART_BYTES, initiateIntroUpload } from "./intro-uploads.js";
import { INTRO_ACCOUNT_HEAVY, INTRO_TODAY_HEAVY, supportsIntro, type Intro, type IntroKind, type IntroTalent } from "../../../shared/intro.js";
import { introAllowed, introTalentError, introTalentResolver } from "./intro-talent.js";
import { introObjectVersion, readIntroObject, signIntroObject, verifyIntroObject, type IntroObject } from "./intro-object.js";
import { createIntroRepository, type IntroRepository, type IntroType } from "./intro-repository.js";
import type { IntroListQuery, IntroPatchInput, IntroUploadInput } from "./intro-schema.js";
import { publishingAccount } from "../publish/publish-service.js";
import { resolveAccountId } from "../../auth/account-identity.js";

export type { IntroType };

const DAY = 86400000, SIX_HOURS = 6 * 3600000;

// 语句按数据库实例装配一次：能力函数保留 (db, ...) 签名，仓储在其中复用。
const repositories = new WeakMap<LedgerDatabase, IntroRepository>();
function introRepository(db: LedgerDatabase) {
  let repository = repositories.get(db);
  if (!repository) { repository = createIntroRepository(db); repositories.set(db, repository); }
  return repository;
}

export function introClientVersion(db: LedgerDatabase, req: FastifyRequest) {
  // A request belongs to one device: never borrow another computer's newer version.
  const device = req.auth!.session.device_id;
  return device ? introRepository(db).clientVersion(req.auth!.user.id, device) : null;
}
export const introEnabled = (db: LedgerDatabase, req: FastifyRequest) =>
  supportsIntro(introClientVersion(db, req));
export function introProduct(db: LedgerDatabase, user: UserRow, filename: string) {
  return introProductCatalog(db, user.demo).forGroup(user.group_id)(filename, true);
}
export function findIntro(db: LedgerDatabase, id: string, demo: number) {
  return introRepository(db).find(id, demo);
}
export function requireIntro(db: LedgerDatabase, id: string, demo: number) {
  const row = findIntro(db, id, demo);
  if (!row) throw new ApiError(404, "INTRO_NOT_FOUND", "开头没找到"); return row;
}
export function requireSelectableIntro(db: LedgerDatabase, demo: number, introId: string, videoId: string, accountId: string | null) {
  const intro = requireIntro(db, introId, demo);
  if (intro.kind === "general") return;
  const message = introTalentError(intro, introTalentResolver(db, demo).forVideo(videoId, accountId));
  if (message) throw new ApiError(409, "INTRO_TALENT_MISMATCH", message);
}
export function introPayload(db: LedgerDatabase, config: Config, id: string | null, at: number) {
  if (!id) return null;
  const row = introRepository(db).payloadRow(id);
  if (!row) return null;
  const expires = at + SIX_HOURS;
  return {
    id: row.id, name: row.name, sha256: row.sha256, bytes: row.bytes, durationMs: row.duration_ms,
    url: row.deleted_at === null && row.purged_at === null && config.videoStorage ? signIntroObject(config.videoStorage, "GET", row, at, expires) : null,
    etag: row.object_etag ?? undefined, expiresAt: new Date(expires).toISOString(),
  };
}
function introPreviewUrl(config: Config, id: string, at: number) {
  const until = Math.floor(at / 3600000) * 3600000 + 2 * 3600000;
  const proof = signPreviewTicket(config.sessionSecret, "intro:" + id + ":" + until);
  return "/api/library/intros/" + id + "/preview?until=" + until + "&proof=" + proof;
}
export function introTalentPortrait(db: LedgerDatabase, config: Config, demo: number, id: string, at: number): IntroTalent | null {
  const row = introRepository(db).portrait(id, demo);
  return row ? { id: row.id, name: row.name, avatarUrl: row.image && config.videoStorage ? signStableImage(config.videoStorage, row.image, at) : null } : null;
}
export function introList(db: LedgerDatabase, config: Config, demo: number, at: number, accountId = "", includeArchived = false, filter?: { kind: IntroKind; talentId?: string }, catalog = introProductCatalog(db, demo)): Intro[] {
  const start = Math.floor((at + 8 * 3600000) / DAY) * DAY - 8 * 3600000;
  const rows = introRepository(db).list({
    start, end: start + DAY, accountId, demo, includeArchived: includeArchived ? 1 : 0, since: at - 7 * DAY,
    kind: filter?.kind ?? null, talentId: filter?.talentId ?? null,
  });
  return rows.map(r => {
    const product = catalog.forGroup(r.group_id)(r.product);
    return {
      id: r.id, name: r.name, product: product || r.product, legacyProduct: !!r.product && !product, productGuessed: !!r.product_guessed, groupId: r.group_id, uploadedBy: r.uploaded_by, uploadedName: r.uploaded_name, createdAt: r.created_at,
      kind: r.kind, talentId: r.talent_id, talentName: r.talent_name, talentGuessed: !!r.talent_guessed, talentAvatarUrl: r.talent_image && config.videoStorage ? signStableImage(config.videoStorage, r.talent_image, at) : null,
      bytes: r.bytes, sha256: r.sha256, durationMs: r.duration_ms, width: r.width, height: r.height,
      url: r.deleted_at === null && r.purged_at === null && config.videoStorage ? introPreviewUrl(config, r.id, at) : null,
      coverUrl: config.videoStorage && !r.purged_at ? signStableImage(config.videoStorage, r.cover_key, at) : null,
      totalUses: r.total, todayUses: r.today, accountUses: r.account, heavy: r.account >= INTRO_ACCOUNT_HEAVY || r.today >= INTRO_TODAY_HEAVY, deletedAt: r.deleted_at, deletedName: r.deleted_name,
    };
  });
}
export function rankIntroChoices(items: Intro[], talentId: string | null, product: string) {
  const rank = (i: Intro) => {
    const sameProduct = !!product && !i.legacyProduct && i.product === product;
    if (i.kind === "talent") return sameProduct ? 0 : 1;
    return sameProduct ? 2 : !i.product ? 3 : 4;
  };
  return items.filter(i => !i.deletedAt && introAllowed(i, talentId)).sort((a, b) =>
    rank(a) - rank(b) || a.accountUses - b.accountUses || a.todayUses - b.todayUses || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}
export function suggestIntro(items: Intro[], groupId: string, product: string, talentId: string | null = null) {
  return rankIntroChoices(items, talentId, product).find(i => !i.legacyProduct && (i.product === product || !i.product) && (i.kind === "talent" || i.groupId === groupId)) ?? null;
}
export function recordIntroUse(db: LedgerDatabase, p: { publication_id: string; intro_id: string | null; account_id: string }, at: number) {
  if (p.intro_id) introRepository(db).recordUse(p, at);
}
export async function cleanupIntros(db: LedgerDatabase, storage: VideoStorage | undefined, at: number) {
  if (!storage) return { removed: 0 };
  let removed = 0;
  const repository = introRepository(db);
  for (const row of repository.purgeCandidates(at - 7 * DAY, at - DAY)) {
    // Claim before remote I/O so restore cannot race a nightly deletion.
    if (!repository.claimPurge(row.id, at - 7 * DAY, at - DAY)) continue;
    try {
      if (!row.ready_at) await abortIntroUpload(db, storage, row, at);
      for (const key of [row.object_key, row.cover_key]) {
        const r = await fetch(signCos(storage, "DELETE", key, at).url, { method: "DELETE", signal: AbortSignal.timeout(30000) });
        if (!r.ok && r.status !== 404) throw new Error("开头清理失败");
      }
      repository.markPurged(row.id, at); removed++;
    } catch (e) {
      repository.resetPurged(row.id); throw e;
    }
  }
  return { removed };
}

/* ---------- 路由用例：权限与业务编排留在 service，SQL 全在 repository ---------- */

export function requireIntroStorage(config: Config): VideoStorage {
  if (!config.videoStorage) throw new ApiError(503, "INTRO_STORAGE_UNAVAILABLE", "开头暂时传不了");
  return config.videoStorage;
}

function validateIntroType(db: LedgerDatabase, demo: number, { kind, talentId }: IntroType) {
  if (kind === "general" && talentId) throw new ApiError(400, "INTRO_TALENT_UNEXPECTED", "通用开头不用选达人");
  if (kind === "talent" && !talentId) throw new ApiError(400, "INTRO_TALENT_REQUIRED", "专属开头请先选达人");
  if (talentId && !introRepository(db).talentExists(talentId, demo))
    throw new ApiError(400, "INTRO_TALENT_UNKNOWN", "达人没找到，请从角色库重新选");
}

/** 旧选择器与资料库共用这个列表：按当前账号可见范围返回全部条目。 */
export function introLibrary(db: LedgerDatabase, config: Config, user: UserRow, query: IntroListQuery, at: number) {
  const kind = query.kind ?? (query.talentId ? "talent" : "general");
  if (kind === "talent" && !query.talentId) throw new ApiError(400, "INTRO_TALENT_REQUIRED", "请先选达人");
  if (kind !== "talent" && query.talentId) throw new ApiError(400, "INTRO_TALENT_UNEXPECTED", "按达人筛选时请选择专属开头");
  // The old picker shares this endpoint with the library and has no video ID.
  const accountId = query.accountId ? resolveAccountId(db, query.accountId) : undefined;
  if (accountId) publishingAccount(db, user, accountId);
  const catalog = introProductCatalog(db, user.demo);
  const items = introList(db, config, user.demo, at, accountId, false, kind === "all" ? undefined : { kind, talentId: query.talentId }, catalog);
  const repository = introRepository(db);
  const groups = repository.groups(user.demo).map(g => ({ ...g, count: items.filter(i => !i.deletedAt && i.groupId === g.id).length }));
  const people = repository.people(user.demo).map(p => ({ ...p, teamLead: !!p.teamLead, count: items.filter(i => !i.deletedAt && i.uploadedBy === p.id).length }));
  return { items: items.filter(i => !i.deletedAt), deleted: items.filter(i => i.deletedAt), groups, people, products: catalog.names, ownGroupId: user.group_id };
}

export async function beginIntroUpload(db: LedgerDatabase, config: Config, user: UserRow, input: IntroUploadInput, at: number) {
  const storage = requireIntroStorage(config);
  const id = randomUUID();
  if (!user.group_id) throw new ApiError(400, "INTRO_GROUP_REQUIRED", "请先归到一个组");
  const guessedTalent = introTalentResolver(db, user.demo).guess(input.filename);
  const guessed = input.guessTalent && input.kind === undefined && input.talentId === undefined ? guessedTalent : null;
  const type: IntroType = guessed ? { kind: "talent", talentId: guessed.id } : { kind: input.kind ?? "general", talentId: input.talentId ?? null };
  validateIntroType(db, user.demo, type);
  const key = "intros/" + user.group_id + "/" + id, product = introProduct(db, user, input.filename), name = input.filename.replace(/\.[^.]+$/u, "");
  introRepository(db).insert({
    id, groupId: user.group_id, uploadedBy: user.id, name: name || input.filename, product, productGuessed: product ? 1 : 0,
    objectKey: key + "/video", coverKey: key + "/cover.jpg", sha256: input.sha256, bytes: input.bytes, mime: input.mime,
    durationMs: input.durationMs, width: input.width, height: input.height, coverBytes: input.coverBytes,
    at, demo: user.demo, type, talentGuessed: guessed ? 1 : 0,
  });
  await initiateIntroUpload(db, storage, id, key + "/video", input.mime, at);
  return { id, product, ...type, guessedTalent, talentGuessed: !!guessed, partBytes: INTRO_PART_BYTES };
}

async function prefix(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(400, "INTRO_UPLOAD_INVALID", "文件没传完整");
  const chunks: Buffer[] = [];
  let n = 0;
  try {
    while (n < limit) {
      const r = await reader.read();
      if (r.done) break;
      const part = Buffer.from(r.value).subarray(0, limit - n);
      chunks.push(part); n += part.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}

export async function confirmIntroReady(db: LedgerDatabase, config: Config, user: UserRow, id: string, now: () => number) {
  const repository = introRepository(db);
  const row = repository.owned(id, user.id, user.demo), storage = requireIntroStorage(config);
  if (!row) throw new ApiError(404, "INTRO_NOT_FOUND", "开头没找到");
  if (row.ready_at) return { ok: true };
  if (row.purged_at || row.created_at + SIX_HOURS <= now()) throw new ApiError(409, "INTRO_UPLOAD_EXPIRED", "上传过期了，请重新传");
  if (repository.uploadState(id)?.state !== "completed") throw new ApiError(409, "INTRO_PART_MISSING", "文件没传完整");
  let objectEtag: string | null = null, objectVersion: string | null = null;
  for (const [key, bytes, mime] of [[row.object_key, row.bytes, row.mime], [row.cover_key, row.cover_bytes, "image/jpeg"]] as [string, number, string][]) {
    const head = await fetch(signCos(storage, "HEAD", key, now()).url, { method: "HEAD", signal: AbortSignal.timeout(30000) });
    if (!head.ok || Number(head.headers.get("content-length")) !== bytes || head.headers.get("content-type")?.split(";")[0] !== mime) throw new ApiError(400, "INTRO_UPLOAD_INVALID", "文件没传完整，或类型、大小不对");
    const etag = head.headers.get("etag"), version = introObjectVersion(head);
    if (key === row.object_key) { objectEtag = etag; objectVersion = version; }
    const object = { ...row, object_key: key, object_etag: etag, object_version: version };
    const response = await readIntroObject(storage, "GET", object, now(), "bytes=0-31");
    if (!response?.ok) throw new ApiError(400, "INTRO_UPLOAD_INVALID", "文件没传完整");
    const b = await prefix(response, 32), hex = b.subarray(0, 4).toString("hex");
    const valid = mime === "image/jpeg" ? hex.startsWith("ffd8ff") : ["video/mp4", "video/quicktime"].includes(mime) ? b.toString("ascii", 4, 8) === "ftyp" : ["video/webm", "video/x-matroska"].includes(mime) ? hex === "1a45dfa3" : mime === "video/x-msvideo" ? b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "AVI " : hex.startsWith("000001");
    if (!valid) throw new ApiError(400, "INTRO_UPLOAD_INVALID", "文件类型不对");
  }
  if (!repository.markReady(id, now(), objectEtag, objectVersion)) throw new ApiError(409, "INTRO_UPLOAD_EXPIRED", "上传过期了，请重新传");
  audit(db, user, "intro_uploaded", id, {}, now());
  return { ok: true };
}

export function patchIntro(db: LedgerDatabase, user: UserRow, id: string, input: IntroPatchInput, now: () => number) {
  const repository = introRepository(db);
  db.transaction(() => {
    const row = requireIntro(db, id, user.demo);
    if (row.deleted_at) throw new ApiError(409, "INTRO_DELETED", "这个开头已经删了");
    if (input.product !== undefined) {
      if (input.product && !repository.productExists(input.product, user.demo))
        throw new ApiError(400, "INTRO_PRODUCT_UNKNOWN", "产品库里没有这个名字，请重新选产品");
      repository.updateProduct(id, input.product);
      audit(db, user, "intro_product_changed", id, { product: input.product }, now());
    }
    if (input.kind !== undefined || input.talentId !== undefined) {
      const kind = input.kind ?? row.kind;
      const talentId = input.talentId !== undefined ? input.talentId : kind === "general" ? null : row.talentId;
      validateIntroType(db, user.demo, { kind, talentId });
      repository.updateType(id, kind, talentId);
      audit(db, user, "intro_talent_changed", id, { kind, talentId }, now());
    }
  }).immediate();
  return { ok: true };
}

export function deleteIntro(db: LedgerDatabase, user: UserRow, id: string, now: () => number) {
  const row = requireIntro(db, id, user.demo);
  introRepository(db).markDeleted(row.id, now(), user.id);
  audit(db, user, "intro_deleted", row.id, {}, now());
  return { ok: true };
}

export function restoreIntro(db: LedgerDatabase, user: UserRow, id: string, now: () => number) {
  const row = requireIntro(db, id, user.demo);
  if (row.purged_at || row.deleted_at !== null && row.deleted_at <= now() - 7 * DAY) throw new ApiError(409, "INTRO_RESTORE_EXPIRED", "已经过了 7 天，恢复不了了");
  introRepository(db).restore(row.id);
  audit(db, user, "intro_restored", row.id, {}, now());
  return { ok: true };
}

export type IntroPreviewQueryInput = { until: number; proof: string; via?: string };
export type IntroPreviewTarget =
  | null
  | { kind: "redirect"; maxAge: number; url: string }
  | { kind: "proxy"; object: IntroObject; checkedAt: number };

/** 预览入口的鉴权与对象校验；回复头/流式转发由 routes 负责。 */
export async function introPreviewTarget(db: LedgerDatabase, config: Config, id: string, query: IntroPreviewQueryInput, now: () => number): Promise<IntroPreviewTarget> {
  const storage = config.videoStorage;
  if (!storage) return null;
  const at = now(), { until, proof, via } = query;
  if (until <= at || !validPreviewTicket(config.sessionSecret, "intro:" + id + ":" + until, proof)) return null;
  const row = introRepository(db).previewObject(id) as IntroObject | undefined;
  const object = row && await verifyIntroObject(db, storage, row, at);
  if (!object) return null;
  if (!introRepository(db).liveObject(id)) return null;
  const checkedAt = now();
  if (until <= checkedAt) return null;
  if (via !== "proxy") {
    const expiresAt = Math.min(until, checkedAt + 3600000);
    const maxAge = Math.max(0, Math.floor(expiresAt / 1000) - Math.ceil(checkedAt / 1000) - 5);
    return { kind: "redirect", maxAge, url: signVideoPlay(storage, object.object_key, checkedAt, { until: expiresAt, versionId: object.object_version }) };
  }
  return { kind: "proxy", object, checkedAt };
}