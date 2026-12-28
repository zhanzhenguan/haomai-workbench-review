import type { LedgerDatabase } from "../../db.js";
import type { ProofInput } from "./qihao-schema.js";

export type UploadRow = {
  id: string; group_id: string; talent_id: string; demo: number; added_by: string; platform: string; status: string;
  dedup_key: string | null; object_key: string | null; cover_key: string | null; video_bytes: number; cover_bytes: number;
};
export type ExistingSourceRow = { id: string; status: string; updated_at: number; object_key: string | null };
export type NewSourceInput = {
  id: string; groupId: string; talentId: string; demo: number; platform: string; url: string; title: string;
  addedBy: string; at: number; status: string; reason: string;
};

/** 起号片源仓储：只做 SQL 与语句准备（装配期准备一次）。 */
export function createQihaoSourcesRepository(db: LedgerDatabase) {
  const row = db.prepare("SELECT * FROM qihao_sources WHERE id=?");
  const existingDedup = db.prepare(`SELECT id,status,updated_at,object_key FROM qihao_sources
    WHERE group_id=? AND talent_id=? AND demo=? AND platform=? AND dedup_key=?`);
  const remove = db.prepare("DELETE FROM qihao_sources WHERE id=?");
  const clearDedupKey = db.prepare("UPDATE qihao_sources SET dedup_key=NULL WHERE id=?");
  const saveProof = db.prepare(`UPDATE qihao_sources SET dedup_key=?,title=?,caption=?,likes=?,width=?,height=?,video_kbps=?,duration=?,
    object_key=?,cover_key=?,video_bytes=?,cover_bytes=?,updated_at=?,reason=? WHERE id=?`);
  const insert = db.prepare(`INSERT INTO qihao_sources(id,group_id,talent_id,demo,platform,original_url,title,added_by,created_at,updated_at,status,reason)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const markReady = db.prepare("UPDATE qihao_sources SET status='ready',updated_at=? WHERE id=? AND status='downloading'");
  const markFailed = db.prepare("UPDATE qihao_sources SET status='failed',reason=?,updated_at=? WHERE id=? AND status='downloading'");

  return {
    row: (id: string) => row.get(id) as UploadRow | undefined,
    existingDedup: (source: UploadRow, dedupKey: string) =>
      existingDedup.get(source.group_id, source.talent_id, source.demo, source.platform, dedupKey) as ExistingSourceRow | undefined,
    remove: (id: string) => remove.run(id),
    clearDedupKey: (id: string) => clearDedupKey.run(id),
    saveProof: (source: UploadRow, input: ProofInput, keys: { video: string; cover: string }, at: number, reason: string) =>
      saveProof.run(input.dedupKey, input.title, input.caption, source.platform === "file" ? null : input.likes,
        input.width, input.height, input.videoKbps, input.duration, keys.video, keys.cover, input.videoBytes, input.coverBytes,
        at, reason, source.id),
    insert: (input: NewSourceInput) => insert.run(input.id, input.groupId, input.talentId, input.demo, input.platform,
      input.url, input.title, input.addedBy, input.at, input.at, input.status, input.reason),
    markReady: (id: string, at: number) => markReady.run(at, id).changes,
    markFailed: (id: string, reason: string, at: number) => markFailed.run(reason, at, id),
  };
}

export type QihaoSourcesRepository = ReturnType<typeof createQihaoSourcesRepository>;