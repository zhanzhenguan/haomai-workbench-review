// Materialize the donor choices before updating: newly filled rows must not
// change which original non-null capture is nearest to another missing row.
export const yesterdayCarryMigration={
  version:47,
  name:'same_beijing_day_yesterday_plays',
  logChanges:true,
  sql:`WITH repairs AS MATERIALIZED (
  SELECT target.rowid target_rowid,COALESCE(
    (SELECT source.yesterday_plays FROM account_stats source
     WHERE source.account_id=target.account_id AND source.external_id=target.external_id
       AND source.captured_at>=target.captured_at-((target.captured_at+28800000)%86400000+86400000)%86400000
       AND source.captured_at<target.captured_at AND source.yesterday_plays IS NOT NULL
     ORDER BY source.captured_at DESC LIMIT 1),
    (SELECT source.yesterday_plays FROM account_stats source
     WHERE source.account_id=target.account_id AND source.external_id=target.external_id
       AND source.captured_at>target.captured_at
       AND source.captured_at<target.captured_at-((target.captured_at+28800000)%86400000+86400000)%86400000+86400000
       AND source.yesterday_plays IS NOT NULL
     ORDER BY source.captured_at LIMIT 1)
  ) yesterday_plays
  FROM account_stats target
  WHERE target.captured_at>=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)-45*86400000
    AND target.captured_at<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    AND target.yesterday_plays IS NULL
)
UPDATE account_stats AS target SET yesterday_plays=repairs.yesterday_plays
FROM repairs WHERE target.rowid=repairs.target_rowid AND repairs.yesterday_plays IS NOT NULL;`,
};
