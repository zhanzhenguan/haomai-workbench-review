// Keep the columns read by the data page together, in account/work order.
// Historical captures remain authoritative for a reader behind the latest head.
const columns = [
  'id', 'account_id', 'external_id', 'video_id', 'description', 'duration',
  'published_at', 'plays', 'likes', 'shares', 'comments', 'captured_at',
  'yesterday_plays', 'extra_json',
];
const fields = columns.join(',');
const fromStat = columns.map(column => 's.' + column).join(',');

const copyHead = `INSERT INTO account_stat_read_heads(${fields})
  SELECT ${fromStat} FROM account_stats s WHERE s.id=NEW.stat_id
  ON CONFLICT(account_id,external_id) DO UPDATE SET
  ${columns.filter(column => column !== 'account_id' && column !== 'external_id')
    .map(column => column + '=excluded.' + column).join(',')};`;
const deleteHead = `DELETE FROM account_stat_read_heads
  WHERE account_id=OLD.account_id AND external_id=OLD.external_id`;
const payload = columns.filter(column => !['id', 'account_id', 'external_id', 'captured_at'].includes(column));
const updates = payload.map(column => column + '=NEW.' + column).join(',');

export const accountStatReadHeadsMigration = {
  version: 61,
  name: 'account_stat_read_heads',
  sql: `
CREATE TABLE account_stat_read_heads(
  id TEXT NOT NULL, account_id TEXT NOT NULL, external_id TEXT NOT NULL, video_id TEXT,
  description TEXT NOT NULL, duration REAL, published_at INTEGER NOT NULL,
  plays INTEGER NOT NULL, likes INTEGER NOT NULL, shares INTEGER NOT NULL, comments INTEGER NOT NULL,
  captured_at INTEGER NOT NULL, yesterday_plays INTEGER, extra_json TEXT NOT NULL,
  PRIMARY KEY(account_id,external_id)
) WITHOUT ROWID;
INSERT INTO account_stat_read_heads(${fields})
  SELECT ${fromStat} FROM account_stat_heads h JOIN account_stats s ON s.id=h.stat_id;
CREATE TRIGGER account_stat_read_heads_insert AFTER INSERT ON account_stat_heads BEGIN
  ${copyHead}
END;
CREATE TRIGGER account_stat_read_heads_update AFTER UPDATE ON account_stat_heads BEGIN
  ${deleteHead} AND (OLD.account_id IS NOT NEW.account_id OR OLD.external_id IS NOT NEW.external_id);
  ${copyHead}
END;
CREATE TRIGGER account_stat_read_heads_delete AFTER DELETE ON account_stat_heads BEGIN
  ${deleteHead};
END;
CREATE TRIGGER account_stat_read_heads_payload AFTER UPDATE OF ${payload.join(',')} ON account_stats
WHEN OLD.id IS NEW.id AND OLD.account_id IS NEW.account_id
  AND OLD.external_id IS NEW.external_id AND OLD.captured_at IS NEW.captured_at
BEGIN
  UPDATE account_stat_read_heads SET ${updates}
  WHERE account_id=NEW.account_id AND external_id=NEW.external_id AND id=NEW.id;
END;
`,
};

export function selectAccountStatReadHeads(fields: readonly string[]) {
  const values=fields.map(field=>
    `CASE WHEN h.captured_at<=@now THEN h.${field} ELSE s.${field} END ${field}`).join(',');
  return `SELECT ${values} FROM account_stat_read_heads h LEFT JOIN account_stats s
    ON s.rowid=CASE WHEN h.captured_at>@now THEN (
      SELECT rowid FROM account_stats WHERE account_id=h.account_id AND external_id=h.external_id AND captured_at<=@now
      ORDER BY captured_at DESC LIMIT 1) END
    WHERE h.account_id=@account AND (h.captured_at<=@now OR s.rowid IS NOT NULL) ORDER BY h.external_id`;
}

export function selectCurrentAccountStatReadHeads(fields: string, joins: string) {
  return `SELECT ${fields} FROM account_stat_read_heads s${joins}
    WHERE s.account_id=? ORDER BY s.external_id`;
}
