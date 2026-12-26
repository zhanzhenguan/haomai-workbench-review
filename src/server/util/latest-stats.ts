// Visit one head per work. Seek history only when the most recent capture
// lies in the future of this reader's clock.
export function latestStatsFrom(accounts?:number){
  const scope=accounts===undefined?'':' WHERE account_id IN ('+Array.from({length:accounts},()=>'?').join(',')+')';
  return `FROM (SELECT * FROM account_stat_heads${scope}) l CROSS JOIN (SELECT ? AS at) cutoff
    CROSS JOIN account_stats s ON s.id=CASE WHEN l.captured_at<=cutoff.at THEN l.stat_id ELSE (
      SELECT id FROM account_stats WHERE account_id=l.account_id AND external_id=l.external_id
        AND captured_at<=cutoff.at ORDER BY captured_at DESC LIMIT 1) END`;
}
