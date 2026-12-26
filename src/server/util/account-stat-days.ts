// Match the expression in stats_history_daily, including negative and fractional timestamps.
export const statCaptureDay = (field: string) =>
  `(CAST((${field}+28800000)/86400000.0 AS INTEGER)-((${field}+28800000)/86400000.0<CAST((${field}+28800000)/86400000.0 AS INTEGER)))*86400000-28800000`;

const fields = 'captured_at,plays,shares,yesterday_plays,published_at,yesterday_plays_origin';
const headFields = `${fields},stat_id`;
const sourceDay = statCaptureDay('captured_at');

// The source's unique account/work/timestamp key makes MAX select an unambiguous row.
// The table is derived and is maintained in the source write's transaction.
function refreshDay(where: string) {
  const history = `FROM account_stats WHERE account_id=account_stat_days.account_id
    AND external_id=account_stat_days.external_id
    AND captured_at>=account_stat_days.day AND captured_at<account_stat_days.day+86400000
    ORDER BY captured_at DESC LIMIT 1`;
  return `DELETE FROM account_stat_days WHERE ${where} AND NOT EXISTS(SELECT 1 ${history});
    UPDATE account_stat_days SET (${headFields})=(SELECT ${fields},id ${history}) WHERE ${where};`;
}

const oldHead = `account_id=OLD.account_id AND day=${statCaptureDay('OLD.captured_at')}
  AND external_id=OLD.external_id AND captured_at=OLD.captured_at`;
const newDay = statCaptureDay('NEW.captured_at');
// REPLACE may remove the row with the same ID without firing a DELETE trigger.
const replacedHead = `stat_id=NEW.id AND (account_id<>NEW.account_id OR external_id<>NEW.external_id OR captured_at<>NEW.captured_at)`;
const upsert = `INSERT INTO account_stat_days(account_id,day,external_id,${headFields})
  VALUES(NEW.account_id,${newDay},NEW.external_id,NEW.captured_at,NEW.plays,NEW.shares,NEW.yesterday_plays,NEW.published_at,NEW.yesterday_plays_origin,NEW.id)
  ON CONFLICT(account_id,day,external_id) DO UPDATE SET
  ${headFields.split(',').map(field => `${field}=excluded.${field}`).join(',')}
  WHERE excluded.captured_at>=account_stat_days.captured_at;`;

export const accountStatDaysMigration = {
  version: 86,
  name: 'account_stat_days',
  sql: `
CREATE TABLE account_stat_days(
  account_id TEXT NOT NULL,day INTEGER NOT NULL,external_id TEXT NOT NULL,captured_at INTEGER NOT NULL,
  plays INTEGER NOT NULL,shares INTEGER NOT NULL,yesterday_plays INTEGER,published_at INTEGER NOT NULL,
  yesterday_plays_origin TEXT NOT NULL,stat_id TEXT NOT NULL,
  PRIMARY KEY(account_id,day,external_id)
) WITHOUT ROWID;
CREATE INDEX account_stat_days_stat ON account_stat_days(stat_id);
INSERT INTO account_stat_days(account_id,day,external_id,${headFields})
  SELECT account_id,${sourceDay},external_id,MAX(captured_at),plays,shares,yesterday_plays,published_at,yesterday_plays_origin,id
  FROM account_stats INDEXED BY stats_history_daily GROUP BY account_id,${sourceDay},external_id;
CREATE TRIGGER account_stat_days_insert AFTER INSERT ON account_stats BEGIN
  ${refreshDay(replacedHead)}
  ${upsert}
END;
CREATE TRIGGER account_stat_days_delete AFTER DELETE ON account_stats BEGIN
  ${refreshDay(oldHead)}
END;
CREATE TRIGGER account_stat_days_move AFTER UPDATE OF account_id,external_id,captured_at,id ON account_stats
WHEN OLD.account_id IS NOT NEW.account_id OR OLD.external_id IS NOT NEW.external_id
  OR OLD.captured_at IS NOT NEW.captured_at OR OLD.id IS NOT NEW.id
BEGIN
  ${refreshDay(oldHead)}
  ${refreshDay(replacedHead)}
  ${upsert}
END;
CREATE TRIGGER account_stat_days_values AFTER UPDATE OF plays,shares,yesterday_plays,published_at,yesterday_plays_origin ON account_stats
WHEN OLD.account_id IS NEW.account_id AND OLD.external_id IS NEW.external_id
  AND OLD.captured_at IS NEW.captured_at AND OLD.id IS NEW.id
BEGIN
  UPDATE account_stat_days SET plays=NEW.plays,shares=NEW.shares,yesterday_plays=NEW.yesterday_plays,
    published_at=NEW.published_at,yesterday_plays_origin=NEW.yesterday_plays_origin
    WHERE ${oldHead};
END;
`,
};

// Only a head later than the request's clock needs a seek in original history.
export function statDayAtRowid(head: string, start: string, end: string) {
  return `SELECT rowid FROM account_stats WHERE account_id=${head}.account_id AND external_id=${head}.external_id
    AND captured_at>=${head}.day AND captured_at<${head}.day+86400000
    AND captured_at>=${start} AND captured_at<=${end} ORDER BY captured_at DESC LIMIT 1`;
}
