// One row per work. Account stats remain the source of truth, including reads
// with a clock before the current head. IDs survive SQLite VACUUM.
function refreshHead(where:string) {
  const history=`FROM account_stats WHERE account_id=account_stat_heads.account_id
    AND external_id=account_stat_heads.external_id ORDER BY captured_at DESC LIMIT 1`;
  return `UPDATE account_stat_heads SET (captured_at,stat_id)=(SELECT captured_at,id ${history})
    WHERE ${where} AND EXISTS(SELECT 1 ${history});
    DELETE FROM account_stat_heads WHERE ${where} AND NOT EXISTS(SELECT 1 ${history});`;
}
const current=`INSERT INTO account_stat_heads(account_id,external_id,captured_at,stat_id)
  VALUES(NEW.account_id,NEW.external_id,NEW.captured_at,NEW.id)
  ON CONFLICT(account_id,external_id) DO UPDATE SET captured_at=excluded.captured_at,stat_id=excluded.stat_id
  WHERE excluded.captured_at>=account_stat_heads.captured_at;`;
const priorKey='account_id=OLD.account_id AND external_id=OLD.external_id AND captured_at=OLD.captured_at';
const replacedKey='stat_id=NEW.id AND (account_id<>NEW.account_id OR external_id<>NEW.external_id)';
export const accountStatHeadsMigration={
  version:54,
  name:'account_stat_heads',
  sql:`
CREATE TABLE account_stat_heads(
  account_id TEXT NOT NULL,external_id TEXT NOT NULL,captured_at INTEGER NOT NULL,stat_id TEXT NOT NULL,
  PRIMARY KEY(account_id,external_id)
) WITHOUT ROWID;
CREATE INDEX account_stat_heads_stat ON account_stat_heads(stat_id);
INSERT INTO account_stat_heads(account_id,external_id,captured_at,stat_id)
  SELECT account_id,external_id,MAX(captured_at),id FROM account_stats GROUP BY account_id,external_id;
CREATE TRIGGER account_stat_heads_insert AFTER INSERT ON account_stats BEGIN
  ${refreshHead(replacedKey)}
  ${current}
END;
CREATE TRIGGER account_stat_heads_delete AFTER DELETE ON account_stats BEGIN
  ${refreshHead(priorKey)}
END;
CREATE TRIGGER account_stat_heads_update AFTER UPDATE OF account_id,external_id,captured_at,id ON account_stats
WHEN OLD.account_id IS NOT NEW.account_id OR OLD.external_id IS NOT NEW.external_id
  OR OLD.captured_at IS NOT NEW.captured_at OR OLD.id IS NOT NEW.id
BEGIN
  ${refreshHead(priorKey)}
  ${refreshHead(replacedKey)}
  ${current}
END;
`,
};
