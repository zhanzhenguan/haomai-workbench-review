// Append-only migration. Keep the input inventory alongside the SQL that fences
// every writer, including other SQLite connections and maintenance/import code.
export const workspaceInputTables = [
  'users','groups','accounts','account_users','account_merges','account_habits',
  'account_stats','account_reads','videos','source_files','publications',
  'publish_jobs','publish_items','video_events','audit_logs','clients',
  'product_links','product_descriptions','product_aliases','product_shots',
  'product_facts','conversations','assignments','settings','library_products',
  'library_product_aliases','library_talents','library_outfits','hot_list_removals',
  'benchmarks','benchmark_assignments','benchmark_collectors','benchmark_videos',
  'benchmark_hot_entries','festivals',
] as const;

export const workspacePollMigration = {
  version: 36,
  name: 'workspace_input_revision',
  sql: `CREATE TABLE workspace_input_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
INSERT INTO workspace_input_revision VALUES(1,0);
${workspaceInputTables.flatMap(table => ['INSERT','UPDATE','DELETE'].map(operation => {
  // Reconciliation touches matched_at on every 200. That bookkeeping timestamp
  // is never returned or used for visibility; all semantic changes still fence.
  const when = table === 'benchmark_videos' && operation === 'UPDATE'
    ? ' WHEN OLD.video_id IS NOT NEW.video_id OR OLD.benchmark_id IS NOT NEW.benchmark_id OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.similarity IS NOT NEW.similarity'
    : '';
  return `CREATE TRIGGER workspace_revision_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table}${when} BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;`;
})).join('\n')}`,
};
