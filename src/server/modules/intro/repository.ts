import type { LedgerDatabase } from "../../db.js";
import type { IntroKind } from "../../../shared/intro.js";

export type IntroType = { kind: IntroKind; talentId: string | null };
export type IntroRow = IntroType & { id: string; talentName: string | null; deleted_at: number | null; purged_at: number | null };
export type IntroPortraitRow = { id: string; name: string; image: string | null };
export type IntroPurgeRow = {
  id: string; object_key: string; cover_key: string; ready_at: number | null; object_etag?: string | null; object_version?: string | null;
};
export type IntroListArgs = {
  start: number; end: number; accountId: string; demo: number; includeArchived: number; since: number;
  kind: IntroKind | null; talentId: string | null;
};
export type IntroInsertInput = {
  id: string; groupId: string; uploadedBy: string; name: string; product: string; productGuessed: number;
  objectKey: string; coverKey: string; sha256: string; bytes: number; mime: string; durationMs: number;
  width: number; height: number; coverBytes: number; at: number; demo: number;
  type: IntroType; talentGuessed: number;
};
export type RecordIntroUseInput = { publication_id: string; intro_id: string | null; account_id: string };

const introPortraitJoin = `LEFT JOIN library_outfits o ON o.id=COALESCE(
  (SELECT id FROM library_outfits WHERE id=t.default_outfit_id AND deleted_at IS NULL AND talent_id=t.id),
  (SELECT id FROM library_outfits WHERE talent_id=t.id AND deleted_at IS NULL ORDER BY sort,created_at,id LIMIT 1))`;

/**
 * 开头域仓储：只做 SQL 与语句准备。
 * 每个数据库实例的语句在首次装配（createIntroRepository）时准备一次，之后只绑定参数。
 */
export function createIntroRepository(db: LedgerDatabase) {
  const clientVersion = db.prepare("SELECT version FROM clients WHERE user_id=? AND device_id=?");
  const findIntro = db.prepare(`SELECT i.id,i.kind,i.talent_id talentId,i.deleted_at,i.purged_at,t.name talentName FROM intros i
    LEFT JOIN library_talents t ON t.id=i.talent_id AND t.demo=i.demo
    WHERE i.id=? AND i.demo=? AND i.ready_at IS NOT NULL`);
  const payload = db.prepare("SELECT * FROM intros WHERE id=?");
  const portrait = db.prepare(`SELECT t.id,t.name,COALESCE(o.avatar_key,o.thumb_key) image
    FROM library_talents t ${introPortraitJoin} WHERE t.id=? AND t.demo=? AND t.deleted_at IS NULL`);
  const listIntros = db.prepare(`SELECT i.*,u.name uploaded_name,d.name deleted_name,t.name talent_name,COALESCE(o.avatar_key,o.thumb_key) talent_image,
    COALESCE(c.total,0) total,COALESCE(c.today,0) today,COALESCE(c.account,0) account
    FROM intros i JOIN users u ON u.id=i.uploaded_by LEFT JOIN users d ON d.id=i.deleted_by
    LEFT JOIN library_talents t ON t.id=i.talent_id AND t.demo=i.demo
    ${introPortraitJoin}
    LEFT JOIN (SELECT intro_id,COUNT(*) total,SUM(published_at>=? AND published_at<?) today,SUM(account_id=?) account FROM intro_uses GROUP BY intro_id) c ON c.intro_id=i.id
    WHERE i.demo=? AND i.ready_at IS NOT NULL AND (? OR (i.purged_at IS NULL AND (i.deleted_at IS NULL OR i.deleted_at>?)))
      AND (? IS NULL OR i.kind=?) AND (? IS NULL OR i.talent_id=?)
    ORDER BY i.created_at DESC,i.id`);
  const recordUse = db.prepare(`INSERT INTO intro_uses VALUES(?,?,?,?)
    ON CONFLICT(publication_id) DO UPDATE SET published_at=excluded.published_at
    WHERE published_at<>excluded.published_at`);
  const purgeCandidates = db.prepare("SELECT * FROM intros WHERE (purged_at IS NULL OR purged_at=-1) AND ((deleted_at IS NOT NULL AND deleted_at<=?) OR (ready_at IS NULL AND created_at<=?))");
  const claimPurge = db.prepare("UPDATE intros SET purged_at=? WHERE id=? AND (purged_at IS NULL OR purged_at=-1) AND ((deleted_at IS NOT NULL AND deleted_at<=?) OR (ready_at IS NULL AND created_at<=?))");
  const markPurged = db.prepare("UPDATE intros SET purged_at=? WHERE id=?");
  const resetPurged = db.prepare("UPDATE intros SET purged_at=NULL WHERE id=? AND purged_at=-1");
  const previewObject = db.prepare("SELECT * FROM intros WHERE id=? AND ready_at IS NOT NULL AND deleted_at IS NULL AND purged_at IS NULL");
  const liveObject = db.prepare("SELECT 1 FROM intros WHERE id=? AND deleted_at IS NULL AND purged_at IS NULL");
  const groups = db.prepare("SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id");
  const people = db.prepare("SELECT id,name,group_id groupId,team_lead teamLead,team_lead_id teamLeadId FROM users WHERE demo=? ORDER BY name,id");
  const insert = db.prepare(`INSERT INTO intros(id,group_id,uploaded_by,name,product,product_guessed,object_key,cover_key,sha256,bytes,mime,duration_ms,width,height,cover_bytes,created_at,demo,kind,talent_id,talent_guessed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const owned = db.prepare("SELECT * FROM intros WHERE id=? AND uploaded_by=? AND demo=?");
  const uploadState = db.prepare("SELECT state FROM intro_uploads WHERE intro_id=?");
  const markReady = db.prepare("UPDATE intros SET ready_at=?,object_etag=?,object_version=? WHERE id=? AND ready_at IS NULL AND purged_at IS NULL AND EXISTS(SELECT 1 FROM intro_uploads WHERE intro_id=intros.id AND state='completed')");
  const talentExists = db.prepare("SELECT 1 FROM library_talents WHERE id=? AND demo=? AND deleted_at IS NULL");
  const productExists = db.prepare("SELECT 1 FROM library_products WHERE name=? AND deleted_at IS NULL AND demo=?");
  const updateProduct = db.prepare("UPDATE intros SET product=?,product_guessed=0 WHERE id=?");
  const updateType = db.prepare("UPDATE intros SET kind=?,talent_id=?,talent_guessed=0 WHERE id=?");
  const markDeleted = db.prepare("UPDATE intros SET deleted_at=?,deleted_by=? WHERE id=? AND deleted_at IS NULL");
  const restore = db.prepare("UPDATE intros SET deleted_at=NULL,deleted_by=NULL WHERE id=?");

  return {
    clientVersion: (userId: string, deviceId: string) =>
      (clientVersion.get(userId, deviceId) as { version: string } | undefined)?.version ?? null,
    find: (id: string, demo: number) => findIntro.get(id, demo) as IntroRow | undefined,
    payloadRow: (id: string) => payload.get(id) as any,
    portrait: (id: string, demo: number) => portrait.get(id, demo) as IntroPortraitRow | undefined,
    list: ({ start, end, accountId, demo, includeArchived, since, kind, talentId }: IntroListArgs) =>
      listIntros.all(start, end, accountId, demo, includeArchived, since, kind, kind, talentId, talentId) as any[],
    recordUse: (p: RecordIntroUseInput, at: number) => recordUse.run(p.publication_id, p.intro_id, p.account_id, at),
    purgeCandidates: (since: number, staleBefore: number) => purgeCandidates.all(since, staleBefore) as IntroPurgeRow[],
    claimPurge: (rowId: string, since: number, staleBefore: number) => claimPurge.run(-1, rowId, since, staleBefore).changes,
    markPurged: (id: string, at: number) => markPurged.run(at, id),
    resetPurged: (id: string) => resetPurged.run(id),
    previewObject: (id: string) => previewObject.get(id) as any,
    liveObject: (id: string) => liveObject.get(id) as unknown,
    groups: (demo: number) => groups.all(demo) as any[],
    people: (demo: number) => people.all(demo) as any[],
    insert: (input: IntroInsertInput) => insert.run(input.id, input.groupId, input.uploadedBy, input.name, input.product,
      input.productGuessed, input.objectKey, input.coverKey, input.sha256, input.bytes, input.mime, input.durationMs,
      input.width, input.height, input.coverBytes, input.at, input.demo, input.type.kind, input.type.talentId,
      input.talentGuessed),
    owned: (id: string, userId: string, demo: number) => owned.get(id, userId, demo) as any,
    uploadState: (id: string) => uploadState.get(id) as { state: string } | undefined,
    markReady: (id: string, at: number, etag: string | null, version: string | null) => markReady.run(at, etag, version, id).changes,
    talentExists: (id: string, demo: number) => !!talentExists.get(id, demo),
    productExists: (name: string, demo: number) => !!productExists.get(name, demo),
    updateProduct: (id: string, product: string) => updateProduct.run(product, id),
    updateType: (id: string, kind: IntroKind, talentId: string | null) => updateType.run(kind, talentId, id),
    markDeleted: (id: string, at: number, by: string) => markDeleted.run(at, by, id).changes,
    restore: (id: string) => restore.run(id),
  };
}

export type IntroRepository = ReturnType<typeof createIntroRepository>;