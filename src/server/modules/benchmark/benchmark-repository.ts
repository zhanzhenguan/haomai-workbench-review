import type { LedgerDatabase } from "../../db.js";
import { isolatedParams, isolatedSql, permissionFlags } from "../../auth/permission-flags.js";

export type BenchmarkRow = any;
export type BenchmarkCollectorRow = any;

/**
 * 对标域仓储：只做 SQL 与语句准备（装配期准备一次）。
 * 业务判断、事务边界与权限都在 service.ts。
 */
export function createBenchmarkRepository(db: LedgerDatabase) {
  const settingGet = db.prepare("SELECT value_json FROM settings WHERE key=?");
  const settingSet = db.prepare("INSERT INTO settings VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at");
  const products = db.prepare(`SELECT DISTINCT product FROM videos WHERE submitted_at>=? AND product<>'' AND demo=0
    UNION SELECT p.alias AS product FROM product_aliases p JOIN groups g ON g.id=p.group_id WHERE g.demo=0 AND p.demo=0
    UNION SELECT name AS product FROM library_products WHERE deleted_at IS NULL AND demo=0
    UNION SELECT a.alias AS product FROM library_product_aliases a JOIN library_products p ON p.id=a.product_id WHERE p.deleted_at IS NULL AND p.demo=0
    ORDER BY product`);

  const benchmarkById = db.prepare("SELECT * FROM benchmarks WHERE id=? AND deleted_at IS NULL");
  const collectedByUser = db.prepare("SELECT 1 FROM benchmark_collectors WHERE benchmark_id=? AND user_id=?");
  const collectedByGroup = db.prepare("SELECT 1 FROM benchmark_collectors WHERE benchmark_id=? AND group_id=?");
  const duplicateByDedupKey = db.prepare("SELECT * FROM benchmarks WHERE dedup_key=? AND deleted_at IS NULL AND demo=?");
  const duplicateByShareUrl = db.prepare("SELECT * FROM benchmarks WHERE share_url=? AND deleted_at IS NULL AND demo=?");
  const liveByDemo = db.prepare("SELECT * FROM benchmarks WHERE deleted_at IS NULL AND demo=? ORDER BY created_at DESC,id DESC");
  const liveUnsorted = db.prepare("SELECT * FROM benchmarks WHERE deleted_at IS NULL AND demo=?");
  const allByDemo = db.prepare("SELECT * FROM benchmarks WHERE demo=?");
  const insertCollector = db.prepare("INSERT OR IGNORE INTO benchmark_collectors VALUES(?,?,?,?)");
  const insertBenchmark = db.prepare(`INSERT INTO benchmarks(id,platform,dedup_key,share_url,short_uri,title,author,duration,cover_id,text,category,category_source,original_product,why,initial_stats,current_stats,stats_at,refresh_status,first_user_id,first_group_id,created_at,updated_at,demo) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const updateText = db.prepare("UPDATE benchmarks SET category=?,category_source=?,text=?,updated_at=? WHERE id=?");
  const collectorCount = db.prepare("SELECT COUNT(*) n FROM benchmark_collectors WHERE benchmark_id=?");
  const deleteCollector = db.prepare("DELETE FROM benchmark_collectors WHERE benchmark_id=? AND user_id=?");
  const softDelete = db.prepare("UPDATE benchmarks SET deleted_at=?,deleted_by=?,updated_at=? WHERE id=?");
  const weekHits = db.prepare("SELECT COUNT(*) n FROM benchmark_hot_entries h JOIN benchmark_videos bv ON bv.video_id=h.video_id JOIN benchmarks b ON b.id=bv.benchmark_id JOIN videos v ON v.id=h.video_id WHERE b.demo=? AND v.status='published' AND v.published_at>=?");
  const mineCount = db.prepare("SELECT COUNT(*) n FROM benchmark_collectors c JOIN benchmarks b ON b.id=c.benchmark_id WHERE c.user_id=? AND b.deleted_at IS NULL");
  const imitatedCount = db.prepare("SELECT COUNT(*) n FROM conversations WHERE user_id=? AND benchmark_id IS NOT NULL AND benchmark_first_generated_at IS NOT NULL");
  const imitationsSince = db.prepare("SELECT COUNT(*) n FROM conversations WHERE benchmark_id=? AND benchmark_first_generated_at>=?");
  const firstAccount = db.prepare("SELECT u.name,g.name groupName FROM users u LEFT JOIN groups g ON g.id=? WHERE u.id=?");
  const collectorsOf = db.prepare("SELECT u.id,u.name,g.name groupName,c.created_at collectedAt FROM benchmark_collectors c JOIN users u ON u.id=c.user_id LEFT JOIN groups g ON g.id=c.group_id WHERE c.benchmark_id=? ORDER BY c.created_at,u.id");
  const assigneeInGroup = db.prepare("SELECT 1 FROM users WHERE id=? AND group_id=?" + isolatedSql(" AND demo=?") + " AND role='member' AND status='active'");
  const openAssignment = db.prepare("SELECT id FROM benchmark_assignments WHERE benchmark_id=? AND assignee_id=? AND removed_at IS NULL");
  const touchAssignment = db.prepare("UPDATE benchmark_assignments SET created_at=?,note=?,actor_id=? WHERE id=?");
  const insertAssignment = db.prepare("INSERT INTO benchmark_assignments VALUES(?,?,?,?,?,?,NULL)");
  const assignedTo = db.prepare(`SELECT a.id assignmentId,a.created_at assignedAt,a.note,b.* FROM benchmark_assignments a JOIN benchmarks b ON b.id=a.benchmark_id WHERE a.assignee_id=? AND a.removed_at IS NULL AND a.created_at>? AND b.deleted_at IS NULL ORDER BY a.created_at DESC,a.id`);
  const refreshAvailable = db.prepare("SELECT 1 FROM benchmarks WHERE demo=? AND platform='wechat' AND refresh_status IN ('auto','missed') AND deleted_at IS NULL LIMIT 1");
  const refreshCandidates = db.prepare("SELECT * FROM benchmarks WHERE platform='wechat' AND refresh_status IN ('auto','missed') AND short_uri<>'' AND deleted_at IS NULL AND created_at>=? AND COALESCE(refresh_at,created_at)<=? AND demo=? AND COALESCE(refresh_claim_at,0)<=? ORDER BY COALESCE(refresh_at,created_at),id LIMIT ?");
  const claimRefresh = db.prepare("UPDATE benchmarks SET refresh_claim_at=?,refresh_claim_device=? WHERE id=?");
  const saveRefresh = db.prepare("UPDATE benchmarks SET current_stats=?,refresh_status=?,refresh_at=?,refresh_claim_device=NULL,refresh_claim_at=NULL WHERE id=?");

  const coverRow = permissionFlags.isolateDemo
    ? db.prepare("SELECT c.* FROM benchmark_covers c JOIN users u ON u.id=c.user_id WHERE c.id=? AND u.demo=?")
    : db.prepare("SELECT * FROM benchmark_covers WHERE id=?");
  const coverOwned = db.prepare("SELECT 1 FROM benchmark_covers WHERE id=? AND user_id=?");
  const coverOfBenchmark = db.prepare("SELECT 1 FROM benchmarks WHERE cover_id=? AND deleted_at IS NULL AND demo=?");
  const conversationCover = db.prepare("SELECT 1 FROM conversations WHERE user_id=? AND source_img=?");
  const insertCover = db.prepare("INSERT INTO benchmark_covers VALUES(?,?,?,?,?)");

  // 归因查询与对表明细按调用准备：这两条语句的行数统计/计划检查在测试里以
  // db.prepare 为观测点（benchmarks.test.ts、workspace-poll.test.ts），逐次准备与改造前一致。
  const videosSql = `SELECT v.id,v.status,v.published_at,v.product,v.copy,u.name,a.name account,h.video_id IS NOT NULL hot,
    COALESCE((SELECT s.plays FROM account_stats s WHERE s.video_id=v.id AND s.captured_at<=? ORDER BY s.captured_at DESC,s.id DESC LIMIT 1),0) plays
    FROM benchmark_videos b INDEXED BY benchmark_videos_benchmark
    CROSS JOIN videos v ON v.id=b.video_id JOIN users u ON u.id=v.user_id LEFT JOIN accounts a ON a.id=v.account_id
    LEFT JOIN benchmark_hot_entries h ON h.video_id=b.video_id WHERE b.benchmark_id=? ORDER BY b.rowid`;
  const chatsOf = db.prepare("SELECT c.id,c.product,c.benchmark_first_generated_at,u.name FROM conversations c JOIN users u ON u.id=c.user_id WHERE c.benchmark_id=? AND c.benchmark_first_generated_at IS NOT NULL");
  const linkedConversation = db.prepare("SELECT 1 FROM benchmark_videos WHERE conversation_id=? LIMIT 1");

  const reconcileChatsSql = "SELECT id,user_id,benchmark_id,state_json FROM conversations WHERE benchmark_id IS NOT NULL AND created_at>=? ORDER BY rowid";
  const reconcileHotSql = `INSERT OR IGNORE INTO benchmark_hot_entries(video_id,entered_at)
      SELECT s.video_id,MIN(s.captured_at) FROM account_stats s INDEXED BY stats_hot_capture JOIN videos v ON v.id=s.video_id
      JOIN users u ON u.id=v.user_id JOIN accounts a ON a.id=s.account_id JOIN users au ON au.id=a.user_id
      JOIN groups g ON g.id=u.group_id WHERE s.demo=0 AND v.demo=0 AND u.demo=0 AND a.demo=0 AND au.demo=0 AND g.demo=0
      AND s.video_id IS NOT NULL AND s.shares>0
      AND s.published_at<=s.captured_at AND s.captured_at<=s.published_at+? AND s.captured_at<=? AND s.shares>?
      AND NOT EXISTS(SELECT 1 FROM benchmark_hot_entries h WHERE h.video_id=s.video_id)
      GROUP BY s.video_id`;
  const reconcileSaveSql = "INSERT INTO benchmark_videos VALUES(?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET benchmark_id=excluded.benchmark_id,conversation_id=excluded.conversation_id,similarity=excluded.similarity,matched_at=excluded.matched_at";
  const reconcileRemoveSql = "DELETE FROM benchmark_videos WHERE video_id=?";
  const reconcileCandidatesSql = `WITH targets(rowid) AS (
      SELECT v.rowid FROM json_each(?) owner CROSS JOIN videos v ON v.user_id=owner.value WHERE v.updated_at>=?
      UNION SELECT v.rowid FROM benchmark_videos b CROSS JOIN videos v ON v.id=b.video_id WHERE v.updated_at>=?
    ) SELECT v.id,v.user_id,v.copy FROM targets CROSS JOIN videos v ON v.rowid=targets.rowid
      WHERE v.copy<>'' ORDER BY v.rowid`;
  const reconcileExpiresSql = `SELECT MIN(created_at)+? at FROM conversations WHERE benchmark_id IS NOT NULL
      AND created_at>=?`;
  const reconcileFutureSql = `SELECT MIN(s.captured_at) at FROM account_stats s INDEXED BY stats_captured
      WHERE s.captured_at>? AND s.demo=0 AND s.video_id IS NOT NULL AND s.shares>0
      AND NOT EXISTS(SELECT 1 FROM benchmark_hot_entries h WHERE h.video_id=s.video_id)`;

  const festivals = db.prepare("SELECT * FROM festivals");
  const festivalById = db.prepare("SELECT * FROM festivals WHERE id=?");
  const insertFestival = db.prepare("INSERT INTO festivals VALUES(?,?,?,?,?,?,?,?,?,0,1000,?,?)");
  const updateFestival = db.prepare("UPDATE festivals SET name=?,kind=?,rule=?,lead=?,remind=?,theme=?,products_json=?,product_source=?,updated_by=?,updated_at=? WHERE id=?");
  const deleteFestival = db.prepare("DELETE FROM festivals WHERE id=?");
  const updateFestivalProducts = db.prepare("UPDATE festivals SET products_json=?,product_source='ai',updated_at=? WHERE id=? AND product_source<>'admin'");

  const previewOf = db.prepare("SELECT object_key FROM benchmark_previews WHERE benchmark_id=?");
  const insertPreview = db.prepare("INSERT INTO benchmark_previews VALUES(?,?,?,?,?) ON CONFLICT(benchmark_id) DO NOTHING");
  const insertPreviewQuality = db.prepare("INSERT INTO qihao_preview_quality VALUES(?,?,?,?,?)");
  const previewSource = db.prepare("SELECT sha256 FROM benchmark_preview_sources WHERE benchmark_id=? AND source=?");
  const upsertPreviewSource = db.prepare(`INSERT INTO benchmark_preview_sources VALUES(?,?,?,?,?) ON CONFLICT(benchmark_id) DO UPDATE
        SET source=excluded.source,sha256=excluded.sha256,verified_by=excluded.verified_by,verified_at=excluded.verified_at`);

  return {
    setting: {
      get: (key: string) => settingGet.get(key) as { value_json: string } | undefined,
      set: (key: string, valueJson: string, at: number) => settingSet.run(key, valueJson, at),
    },
    productCatalog: (since: number) => (products.all(since) as { product: string }[]).map(p => p.product),
    benchmark: {
      byId: (id: string) => benchmarkById.get(id) as BenchmarkRow | undefined,
      collectedByUser: (id: string, userId: string) => !!collectedByUser.get(id, userId),
      collectedByGroup: (id: string, groupId: string | null) => !!collectedByGroup.get(id, groupId),
      duplicateByDedupKey: (dedupKey: string, demo: number) => duplicateByDedupKey.get(dedupKey, demo) as BenchmarkRow | undefined,
      duplicateByShareUrl: (shareUrl: string, demo: number) => duplicateByShareUrl.get(shareUrl, demo) as BenchmarkRow | undefined,
      liveByDemo: (demo: number) => liveByDemo.all(demo) as BenchmarkRow[],
      liveUnsorted: (demo: number) => liveUnsorted.all(demo) as BenchmarkRow[],
      allByDemo: (demo: number) => allByDemo.all(demo) as BenchmarkRow[],
      insertCollector: (id: string, userId: string, groupId: string | null, at: number) => insertCollector.run(id, userId, groupId, at),
      insert: (values: readonly unknown[]) => insertBenchmark.run(...(values as never[])),
      updateText: (id: string, category: string, categorySource: string, text: string, at: number) => updateText.run(category, categorySource, text, at, id),
      collectorCount: (id: string) => (collectorCount.get(id) as { n: number }).n,
      deleteCollector: (id: string, userId: string) => deleteCollector.run(id, userId),
      softDelete: (id: string, at: number, by: string) => softDelete.run(at, by, at, id),
      weekHits: (demo: number, since: number) => (weekHits.get(demo, since) as { n: number }).n,
      mineCount: (userId: string) => (mineCount.get(userId) as { n: number }).n,
      imitatedCount: (userId: string) => (imitatedCount.get(userId) as { n: number }).n,
      imitationsSince: (id: string, since: number) => (imitationsSince.get(id, since) as { n: number }).n,
      firstAccount: (groupId: string | null, userId: string) => firstAccount.get(groupId, userId) as { name: string; groupName: string | null } | undefined,
      collectorsOf: (id: string) => collectorsOf.all(id) as BenchmarkCollectorRow[],
      assigneeInGroup: (userId: string, groupId: string | null, demo: number) => !!assigneeInGroup.get(userId, groupId, ...isolatedParams(demo)),
      openAssignment: (benchmarkId: string, assigneeId: string) => openAssignment.get(benchmarkId, assigneeId) as { id: string } | undefined,
      touchAssignment: (id: string, at: number, note: string, actorId: string) => touchAssignment.run(at, note, actorId, id),
      insertAssignment: (values: readonly unknown[]) => insertAssignment.run(...(values as never[])),
      assignedTo: (userId: string, since: number) => assignedTo.all(userId, since) as BenchmarkRow[],
      refreshAvailable: (demo: number) => !!refreshAvailable.get(demo),
      refreshCandidates: (createdSince: number, inactiveSince: number, demo: number, claimBefore: number, limit: number) =>
        refreshCandidates.all(createdSince, inactiveSince, demo, claimBefore, limit) as BenchmarkRow[],
      claimRefresh: (id: string, at: number, deviceId: string) => claimRefresh.run(at, deviceId, id),
      saveRefresh: (id: string, statsJson: string, status: string, at: number) => saveRefresh.run(statsJson, status, at, id),
    },
    cover: {
      row: (id: string, demo: number) => coverRow.get(id, ...isolatedParams(demo)) as BenchmarkRow | undefined,
      owned: (id: string, userId: string) => !!coverOwned.get(id, userId),
      ofBenchmark: (coverId: string, demo: number) => !!coverOfBenchmark.get(coverId, demo),
      ofConversation: (userId: string, sourceImg: string) => !!conversationCover.get(userId, sourceImg),
      insert: (id: string, userId: string, filename: string, bytes: number, at: number) => insertCover.run(id, userId, filename, bytes, at),
    },
    metrics: {
      videos: (id: string, at: number) => db.prepare(videosSql).all(at, id) as BenchmarkRow[],
      chats: (id: string) => chatsOf.all(id) as BenchmarkRow[],
      hasLinkedConversation: (conversationId: string) => !!linkedConversation.get(conversationId),
    },
    reconcile: {
      statements: () => ({
        chats: db.prepare(reconcileChatsSql),
        hot: db.prepare(reconcileHotSql),
        save: db.prepare(reconcileSaveSql),
        remove: db.prepare(reconcileRemoveSql),
        candidates: db.prepare(reconcileCandidatesSql),
        expiresAt: db.prepare(reconcileExpiresSql),
        nextHotAt: db.prepare(reconcileFutureSql),
      }),
    },
    festival: {
      all: () => festivals.all() as BenchmarkRow[],
      byId: (id: string) => festivalById.get(id) as BenchmarkRow | undefined,
      insert: (values: readonly unknown[]) => insertFestival.run(...(values as never[])),
      update: (values: readonly unknown[]) => updateFestival.run(...(values as never[])),
      remove: (id: string) => deleteFestival.run(id),
      updateProducts: (id: string, productsJson: string, at: number) => updateFestivalProducts.run(productsJson, at, id),
    },
    preview: {
      objectKey: (benchmarkId: string) => (previewOf.get(benchmarkId) as { object_key: string } | undefined),
      insert: (benchmarkId: string, key: string, bytes: number, actor: string, at: number) => insertPreview.run(benchmarkId, key, bytes, actor, at).changes,
      insertQuality: (benchmarkId: string, key: string, width: number, height: number, videoKbps: number) => insertPreviewQuality.run(benchmarkId, key, width, height, videoKbps),
      source: (benchmarkId: string, sourceIdentity: string) => (previewSource.get(benchmarkId, sourceIdentity) as { sha256: string } | undefined),
      saveSource: (benchmarkId: string, sourceIdentity: string, sha256: string, verifiedBy: string, at: number) =>
        upsertPreviewSource.run(benchmarkId, sourceIdentity, sha256, verifiedBy, at),
    },
  };
}

export type BenchmarkRepository = ReturnType<typeof createBenchmarkRepository>;