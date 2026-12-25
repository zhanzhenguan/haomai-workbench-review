// Only same-age snapshots enter this covering index, avoiding full historical
// rows and a GROUP BY temp sort.
export const manageIssuesMigration={version:62,name:'manage_same_age_samples',sql:`
CREATE INDEX manage_stats_age_work ON account_stats(account_id,demo,external_id,captured_at,published_at,plays)
 WHERE captured_at BETWEEN published_at+86400000 AND published_at+259200000;
`};
