import {accountUserSql} from '../../auth/account-identity.js';
import type {LedgerDatabase} from '../../db.js';
import {workspaceQihaoSlotRef} from './workspace-revisions.js';

// 隐藏的对话历史保留原文；旧库的 UNIQUE(user_id,source_key,product) 仍在，新行用独立存储键。
export const chatSourceSql = "COALESCE(json_extract(state_json,'$.sourceKey'),source_key)";
export const chatVisibleSql = "json_extract(state_json,'$.hiddenAt') IS NULL";
// 改原片会影响每一次重发的来源；重发只改自己的元数据。
export const originalMetadataLockSql = (video:string) => `SELECT CASE WHEN p.result='failed' THEN 'uncertain' ELSE p.result END AS lock
  FROM publish_items p WHERE p.video_id=${video} AND (p.result IN ('pending','scheduled','published','uncertain') OR (p.result='failed' AND p.not_started=0))
  ORDER BY CASE p.result WHEN 'failed' THEN 1 WHEN 'uncertain' THEN 1 WHEN 'pending' THEN 2 WHEN 'scheduled' THEN 3 ELSE 4 END LIMIT 1`;

export type WorkspaceVideoRow = Record<string,any>;
export type PublishRecordRow = {publicationId:string;accountId:string;videoId:string;repeatId:string|null;
  scheduledAt:number|null;description:string;result:string;shortTitle:string;jobId:string;
  externalId:string|null;publishedAt:number|null;notStarted:number|null;updatedAt:number};

/**
 * 工作台域仓储：只做 SQL 与语句准备。
 * 现有调用方（含按 db.prepare 观测准备次数与查询计划的用例）依赖“每次取用即准备”的语义，
 * 因此这里不做跨请求的语句复用；由参数拼出的语句（IN 列表长度、可选分支）按各自文本准备，
 * 形状相同的请求得到同一条 SQL。
 */
export function createWorkspaceRepository(db: LedgerDatabase) {
  const one = (sql: string) => db.prepare(sql);
  const plucked = (sql: string) => db.prepare(sql).pluck();

  return {
    /* ---------- 工作台读模型：账号、发布、片子 ---------- */
    accounts: (userId: string) => one(
      `SELECT a.id,a.name,COALESCE(h.is_original,1) isOriginal,COALESCE(h.comment_selection,0) commentSelection FROM accounts a LEFT JOIN account_habits h ON h.account_id=a.id WHERE ${accountUserSql()} ORDER BY a.rowid`,
    ).all(userId, userId) as any[],
    repeatedWorks: (userId: string) => one(`SELECT p.account_id,p.external_id
      FROM workspace_publish_repeats r JOIN publish_items p ON p.repeat_id=r.id
      WHERE r.user_id=? AND p.external_id IS NOT NULL`).all(userId) as {account_id:string;external_id:string}[],
    scheduledItems: (userId: string) => one(
      "SELECT p.*,j.rename_after FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.result='scheduled'",
    ).all(userId) as {video_id:string;scheduled_at:number;repeat_id:string|null}[],
    publishRecords: (userId: string) => one(
      "SELECT p.publication_id publicationId,p.account_id accountId,p.video_id videoId,p.repeat_id repeatId,p.scheduled_at scheduledAt,p.description,p.result,p.short_title shortTitle,p.job_id jobId,p.external_id externalId,p.published_at publishedAt,p.not_started notStarted,p.updated_at updatedAt FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND (p.result IN ('scheduled','pending','uncertain') OR (p.result='published' AND p.external_id IS NULL) OR (p.result='failed' AND p.not_started=0)) ORDER BY p.updated_at DESC",
    ).all(userId) as PublishRecordRow[],
    videoRows: (userId: string, today: number, repeatVideoIds: string) => one(
      `SELECT v.*,a.name account,s.file_key,s.filename,s.folder_ref,s.origin,s.product_confirmed,
        CASE WHEN v.status='ready' THEN (${originalMetadataLockSql('v.id')}) END metadata_lock,
        CASE WHEN json_valid(s.source_json) THEN s.source_json END source_json,s.created_at source_created_at,d.draft_json,r.new_video_id recut_video_id
      FROM videos v LEFT JOIN accounts a ON a.id=v.account_id LEFT JOIN source_files s ON s.video_id=v.id
      LEFT JOIN workspace_publish_drafts d ON d.video_id=v.id AND d.user_id=v.user_id
      LEFT JOIN editing_recuts r ON r.old_video_id=v.id AND r.replaced_at IS NULL
      WHERE v.user_id=? AND v.merged_into_video_id IS NULL AND v.status!='discarded' AND
        (v.status!='published' OR v.published_at>=? OR EXISTS (
          SELECT 1 FROM json_each(?) ids WHERE ids.value=v.id))
        AND (v.status<>'ready' OR ${workspaceQihaoSlotRef} IS NULL OR EXISTS(
          SELECT 1 FROM qihao_slots q WHERE q.id=${workspaceQihaoSlotRef}
            AND q.day=? AND q.status='planned'))
      ORDER BY v.submitted_at DESC,v.id`,
    ).all(userId, today, repeatVideoIds, today) as WorkspaceVideoRow[],
    conversations: (userId: string) => one(
      `SELECT * FROM conversations WHERE user_id=? AND ${chatVisibleSql} ORDER BY updated_at DESC,id`,
    ).all(userId) as any[],
    productDescriptions: (userId: string) => one(
      "SELECT product,description FROM product_descriptions WHERE user_id=?",
    ).all(userId) as {product:string;description:string}[],
    legacyDescriptions: (userId: string) => one(
      "SELECT v.product,p.description FROM publications p JOIN videos v ON v.id=p.video_id WHERE v.user_id=? AND p.result='published' ORDER BY p.published_at DESC",
    ).all(userId) as {product:string;description:string}[],
    countPublished: (userId: string, from: number, to: number, at: number) => plucked(
      `SELECT COUNT(DISTINCT COALESCE(i.repeat_id,p.video_id))
    FROM publications p JOIN videos v ON v.id=p.video_id LEFT JOIN publish_items i ON i.publication_id=p.client_publication_id
    WHERE v.user_id=? AND p.result='published' AND p.published_at>=? AND p.published_at<? AND p.published_at<=?`,
    ).get(userId, from, to, at) as number,
    knownFiles: (userId: string) => one(
      "SELECT s.file_key fileKey,v.account_id accountId,v.status,json_type(s.source_json,'$.traffic')='true' traffic FROM source_files s JOIN videos v ON v.id=s.video_id WHERE s.user_id=?",
    ).all(userId) as any[],
    groupLibraryRoot: (groupId: string) => one("SELECT library_root FROM groups WHERE id=?").get(groupId) as {library_root:string}|undefined,
    assignments: (userId: string) => one(
      "SELECT a.id,a.video_id videoId,a.note,a.created_at createdAt FROM assignments a WHERE a.assignee_id=? ORDER BY a.created_at DESC",
    ).all(userId) as any[],
    accountName: (accountId: string) => plucked('SELECT name FROM accounts WHERE id=?').get(accountId),
    deliveries: (userId: string) => one(
      `SELECT json_extract(payload_json,'$.video_id') videoId,type,
        occurred_at occurredAt,client_event_id eventId,
        json_extract(payload_json,'$.data.draft') draft,json_extract(payload_json,'$.data.line') line
        FROM video_events INDEXED BY events_workspace_delivery WHERE user_id=? AND type IN ('ready','imported')`,
    ).all(userId) as {videoId:string|null;type:string;occurredAt:number;eventId:string;draft:unknown;line:unknown}[],

    /* ---------- 归属与事件 ---------- */
    videoById: (id: string, userId: string) => one('SELECT * FROM videos WHERE id=? AND user_id=?').get(id, userId) as any,
    accountById: (id: string, userId: string) => one(
      `SELECT * FROM accounts a WHERE id=? AND ${accountUserSql()}`,
    ).get(id, userId, userId) as any,
    clientEvent: (eventId: string) => one(
      'SELECT user_id,payload_json FROM video_events WHERE client_event_id=?',
    ).get(eventId) as any,
    lastEventAt: (videoId: string) => one(
      "SELECT MAX(occurred_at) t FROM video_events WHERE json_extract(payload_json,'$.video_id')=?",
    ).get(videoId) as any,
    videoExists: (videoId: string) => one('SELECT 1 FROM videos WHERE id=?').get(videoId),
    insertEvent: (values: unknown[]) => one(
      'INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(...(values as any[])),

    /* ---------- 产品目录与资料 ---------- */
    catalogNames: (groupId: string|null, demo: number) => one(
      `SELECT DISTINCT v.product name FROM users u CROSS JOIN videos v INDEXED BY videos_workspace_product ON v.user_id=u.id WHERE u.group_id=?
         UNION SELECT product name FROM product_aliases WHERE group_id=?
         UNION SELECT s.product name FROM product_shots s JOIN users u ON u.id=s.user_id WHERE u.group_id=?
         UNION SELECT name FROM library_products WHERE demo=? AND deleted_at IS NULL ORDER BY name`,
    ).all(groupId, groupId, groupId, demo) as {name:string}[],
    catalogAliases: (groupId: string|null, demo: number) => one(
      `SELECT alias,product FROM (
         SELECT alias,product,0 priority FROM product_aliases WHERE group_id=?
         UNION ALL SELECT a.alias,p.name product,1 priority FROM library_product_aliases a JOIN library_products p ON p.id=a.product_id WHERE p.demo=? AND p.deleted_at IS NULL
       ) GROUP BY alias,product ORDER BY length(alias) DESC,alias,MIN(priority),product`,
    ).all(groupId, demo) as {alias:string;product:string}[],
    photos: (userId: string, product: string) => one(
      "SELECT id,name,product,bytes,mime FROM product_shots WHERE user_id=? AND (product=? OR product IN (SELECT product FROM product_facts WHERE user_id=? AND detected=?)) ORDER BY created_at,id LIMIT 6",
    ).all(userId, product, userId, product) as any[],
    productFacts: (userId: string, product: string) => one(
      "SELECT detected,facts_json FROM product_facts WHERE user_id=? AND (product=? OR detected=?) ORDER BY CASE WHEN product=? THEN 0 ELSE 1 END,updated_at DESC LIMIT 1",
    ).get(userId, product, product, product) as any,

    /* ---------- 仿写对话 ---------- */
    chatBySource: (userId: string, key: string, product: string|undefined, exceptId: string) => one(
      `SELECT * FROM conversations WHERE user_id=? AND ${chatSourceSql}=? AND ${chatVisibleSql} AND id<>?${product === undefined ? '' : ' AND product=?'} ORDER BY updated_at DESC,id LIMIT 1`,
    ).get(userId, key, exceptId, ...(product === undefined ? [] : [product])) as any,
    chatContextRows: (userId: string, key: string) => one(
      `SELECT id,version,state_json,product,source_product,source_text FROM conversations WHERE user_id=? AND ${chatSourceSql}=? ORDER BY id`,
    ).all(userId, key),
    conversationById: (id: string) => one('SELECT * FROM conversations WHERE id=?').get(id) as any,
    conversationByUser: (id: string, userId: string) => one('SELECT * FROM conversations WHERE id=? AND user_id=?').get(id, userId) as any,
    lastConversationAt: (userId: string) => one('SELECT MAX(updated_at) t FROM conversations WHERE user_id=?').get(userId) as any,
    insertConversation: (values: unknown[]) => one(
      'INSERT INTO conversations(id,user_id,source_key,source_video_id,source_product,source_text,source_img,product,state_json,version,created_at,updated_at,demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)',
    ).run(...(values as any[])),
    setConversationBenchmark: (benchmarkId: string, id: string) => one('UPDATE conversations SET benchmark_id=? WHERE id=?').run(benchmarkId, id),
    hideConversation: (at: number, id: string, userId: string) => one(
      "UPDATE conversations SET state_json=json_set(state_json,'$.hiddenAt',?),version=version+1 WHERE id=? AND user_id=?",
    ).run(at, id, userId),
    visibleConversationVersion: (id: string, userId: string, version: number) => one(
      `SELECT 1 FROM conversations WHERE id=? AND user_id=? AND version=? AND ${chatVisibleSql}`,
    ).get(id, userId, version),
    conversationKeyConflict: (userId: string, sourceKey: string, product: string, id: string) => one(
      'SELECT 1 FROM conversations WHERE user_id=? AND source_key=? AND product=? AND id<>?',
    ).get(userId, sourceKey, product, id),
    updateConversation: (values: unknown[]) => one(
      `UPDATE conversations SET state_json=?,source_key=?,source_text=?,product=?,source_product=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND ${chatVisibleSql}`,
    ).run(...(values as any[])),
    markFirstGenerated: (at: number, id: string) => one(
      'UPDATE conversations SET benchmark_first_generated_at=COALESCE(benchmark_first_generated_at,?) WHERE id=?',
    ).run(at, id),
    removeBenchmarkAssignment: (at: number, benchmarkId: string, userId: string) => one(
      'UPDATE benchmark_assignments SET removed_at=? WHERE benchmark_id=? AND assignee_id=? AND removed_at IS NULL',
    ).run(at, benchmarkId, userId),
    renameProductFacts: (product: string, at: number, userId: string, from: string) => one(
      "UPDATE product_facts SET detected=?,updated_at=? WHERE user_id=? AND (product=? OR detected=?)",
    ).run(product, at, userId, from, from),
    saveProductFacts: (userId: string, product: string, detected: string, facts: string, at: number) => one(
      'INSERT INTO product_facts VALUES(?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET detected=excluded.detected,facts_json=excluded.facts_json,updated_at=excluded.updated_at',
    ).run(userId, product, detected, facts, at),

    /* ---------- 产品别名、挂车链接、截图 ---------- */
    productLinks: (userId: string) => one(
      'SELECT * FROM product_links WHERE user_id=? ORDER BY last_success_at DESC,added_at DESC,id',
    ).all(userId) as any[],
    accountNameMentions: (groupId: string, alias: string) => one(
      'SELECT 1 FROM accounts WHERE group_id=? AND instr(name,?)>0',
    ).get(groupId, alias),
    saveAlias: (values: unknown[]) => one(
      'INSERT INTO product_aliases(group_id,alias,product,actor_id,updated_at,demo) VALUES (?,?,?,?,?,?) ON CONFLICT(group_id,alias) DO UPDATE SET product=excluded.product,actor_id=excluded.actor_id,updated_at=excluded.updated_at',
    ).run(...(values as any[])),
    saveProductLink: (values: unknown[]) => one(
      'INSERT INTO product_links(id,user_id,product,url,product_name,last_success_at,added_at,demo) VALUES (?,?,?,?,?,NULL,?,?) ON CONFLICT(user_id,product,url) DO UPDATE SET product_name=excluded.product_name,added_at=excluded.added_at',
    ).run(...(values as any[])),
    hotCoverOwned: (id: string, userId: string) => one('SELECT 1 FROM hot_source_covers WHERE id=? AND user_id=?').get(id, userId),
    shotById: (id: string, userId: string) => one('SELECT * FROM product_shots WHERE id=? AND user_id=?').get(id, userId) as any,
    shotFile: (id: string, userId: string) => one('SELECT filename,mime FROM product_shots WHERE id=? AND user_id=?').get(id, userId) as any,
    insertShot: (values: unknown[]) => one('INSERT INTO product_shots VALUES (?,?,?,?,?,?,?,?,?)').run(...(values as any[])),
    deleteShot: (id: string) => one('DELETE FROM product_shots WHERE id=?').run(id),

    /* ---------- 发布结果判定 ---------- */
    pendingJobs: (userId: string, cutoff: number) => one(`
    WITH pending_jobs AS (
      SELECT DISTINCT j.id, j.created_at FROM publish_jobs j
      JOIN publish_items p ON p.job_id=j.id
      WHERE j.user_id=? AND p.result='pending'
    )
    SELECT DISTINCT j.id FROM pending_jobs j JOIN publish_items p ON p.job_id=j.id
    WHERE p.updated_at>=? OR EXISTS (
      SELECT 1 FROM video_events e
      WHERE e.video_id=p.video_id AND e.received_at>=j.created_at AND e.received_at>=?
        AND e.type IN ('queued','publishing','scan_required','publication_result')
    )
  `).all(userId, cutoff, cutoff) as {id:string}[],
    recentDiscards: (userId: string, since: number) => one(`
    SELECT v.id videoId, v.product, s.filename, v.submitted_at submittedAt, e.client_event_id eventId, e.occurred_at at,
      json_extract(e.payload_json,'$.data.reason') reason
    FROM videos v
    JOIN video_events e ON e.rowid=(
      SELECT rowid FROM video_events
      WHERE video_id=v.id AND type IN ('discarded','restored')
      ORDER BY occurred_at DESC,rowid DESC LIMIT 1
    )
    LEFT JOIN source_files s ON s.video_id=v.id
    WHERE v.user_id=? AND v.status='discarded' AND e.type='discarded' AND e.occurred_at>?
      AND json_extract(e.payload_json,'$.data.reason') IN ('manual','unwanted','editing_replaced')
    ORDER BY e.occurred_at DESC,v.id
  `).all(userId, since) as {videoId:string;product:string;filename?:string;eventId:string;
    at:number;submittedAt:number|null;reason:'manual'|'unwanted'|'editing_replaced'}[],
    publishResultsForVideo: (videoId: string) => one(
      "SELECT result,job_id jobId FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled')",
    ).all(videoId) as {result:string;jobId:string}[],
    activePublishItem: (videoId: string) => one(
      "SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('pending','scheduled','published','uncertain')",
    ).get(videoId),

    /* ---------- 发布重发行（workspace_publish_repeats） ---------- */
    repeatSources: (at: number, userId: string, name: string) => one(`
      SELECT v.id,s.filename file,
        CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.folderName') END folderName,
        MAX(p.published_at) publishedAt
      FROM videos v JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id
      JOIN publications p ON p.video_id=v.id AND p.result='published' AND p.published_at<=?
      WHERE v.user_id=? AND v.status IN ('ready','published') AND v.merged_into_video_id IS NULL
        AND ${workspaceQihaoSlotRef} IS NULL AND s.file_key NOT LIKE 'repost:%'
        AND (?='' OR instr(lower(s.filename),lower(?))>0)
      GROUP BY v.id ORDER BY publishedAt DESC,v.id LIMIT 12
    `).all(at, userId, name, name) as any[],
    insertRepeat: (id: string, videoId: string, userId: string, metadata: string) => one(
      'INSERT INTO workspace_publish_repeats(id,video_id,user_id,metadata_json) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',
    ).run(id, videoId, userId, metadata),
    repeatSource: (videoId: string) => one(`SELECT ${workspaceQihaoSlotRef} slot,s.product_confirmed,
      CASE WHEN json_valid(s.source_json) THEN s.source_json END source_json
      FROM videos v LEFT JOIN source_files s ON s.video_id=v.id WHERE v.id=?`).get(videoId) as {slot:string|null;product_confirmed:number|null;source_json:string|null},
    metadataLock: (videoId: string) => plucked(originalMetadataLockSql('?')).get(videoId),
    removeRepeat: (id: string) => one('UPDATE workspace_publish_repeats SET removed=1 WHERE id=?').run(id),

    /* ---------- 发布草稿 ---------- */
    clearDraft: (videoId: string, userId: string) => one('DELETE FROM workspace_publish_drafts WHERE video_id=? AND user_id=?').run(videoId, userId),
    readDraft: (videoId: string, userId: string) => plucked('SELECT draft_json FROM workspace_publish_drafts WHERE video_id=? AND user_id=?').get(videoId, userId),
    writeDraft: (videoId: string, userId: string, draft: string) => one(`INSERT INTO workspace_publish_drafts(video_id,user_id,draft_json) VALUES(?,?,?)
      ON CONFLICT(video_id) DO UPDATE SET draft_json=excluded.draft_json
      WHERE user_id=excluded.user_id AND draft_json<>excluded.draft_json`).run(videoId, userId, draft),
    scheduledOrPublished: (videoId: string) => one(
      "SELECT 1 FROM publish_items WHERE video_id=? AND repeat_id IS NULL AND result IN ('scheduled','published') LIMIT 1",
    ).get(videoId),
    writeRepeatDraft: (draft: string, id: string) => one('UPDATE workspace_publish_repeats SET draft_json=? WHERE id=?').run(draft, id),

    /* ---------- 片子资料与报数 ---------- */
    sourceJson: (videoId: string, userId: string) => one('SELECT source_json FROM source_files WHERE video_id=? AND user_id=?').get(videoId, userId) as any,
    updateSourceJson: (json: string, videoId: string, userId: string) => one(
      'UPDATE source_files SET source_json=? WHERE video_id=? AND user_id=?',
    ).run(json, videoId, userId),
    qihaoSlotFlag: (videoId: string) => one(
      "SELECT 1 FROM source_files WHERE video_id=? AND json_extract(CASE WHEN json_valid(source_json) THEN source_json END,'$.qihao.slotId') IS NOT NULL",
    ).get(videoId),
    sourceFileExists: (videoId: string) => one('SELECT 1 FROM source_files WHERE video_id=?').get(videoId),
    patchSourceTraffic: (patch: string, videoId: string, userId: string) => one(
      'UPDATE source_files SET source_json=json_patch(source_json,?) WHERE video_id=? AND user_id=?',
    ).run(patch, videoId, userId),
    insertLegacySource: (values: unknown[]) => one(
      "INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,source_json,created_at,demo) VALUES (?,?,?,?,'','','submit',?,?,?)",
    ).run(...(values as any[])),
    patchPublishDescription: (description: string, videoId: string, userId: string) => one(
      "UPDATE source_files SET source_json=json_set(source_json,'$.publishDescription',?) WHERE video_id=? AND user_id=?",
    ).run(description, videoId, userId),
    confirmProduct: (dedup: number, product: string, videoId: string) => one(
      "UPDATE source_files SET product_confirmed=1,source_json=CASE WHEN ? THEN json_set(source_json,'$.reviewedDedupProduct',?) ELSE source_json END WHERE video_id=?",
    ).run(dedup, product, videoId),
    clearProduct: (videoId: string) => one('UPDATE source_files SET product_confirmed=0 WHERE video_id=?').run(videoId),

    /* ---------- 开头（intros） ---------- */
    introGroups: (demo: number) => one('SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id').all(demo) as {id:string;name:string}[],
    accountGroup: (accountId: string, demo: number) => one('SELECT group_id FROM accounts WHERE id=? AND demo=?').get(accountId, demo) as {group_id:string}|undefined,
    videoIntro: (videoId: string) => one('SELECT intro_id FROM video_intros WHERE video_id=?').get(videoId) as {intro_id:string|null}|undefined,
    introFailure: (videoId: string, repeatId: string|null, accountId: string) => one(`SELECT p.intro_error_code code,p.intro_id introId,p.publication_id publicationId,p.message,i.name
      FROM publish_items p LEFT JOIN intros i ON i.id=p.intro_id
      WHERE p.video_id=? AND p.repeat_id IS ? AND (p.account_id=? OR ?='') AND p.result='failed' AND p.intro_error_code IS NOT NULL
      ORDER BY p.updated_at DESC,p.rowid DESC LIMIT 1`).get(videoId, repeatId, accountId, accountId) as any,
    saveVideoIntro: (videoId: string, introId: string|null, userId: string, at: number) => one(
      'INSERT INTO video_intros VALUES(?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET intro_id=excluded.intro_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at',
    ).run(videoId, introId, userId, at),
    publicationItem: (publicationId: string, userId: string) => one(
      'SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=? AND j.user_id=?',
    ).get(publicationId, userId) as any,
    setItemIntro: (introId: string|null, itemId: string) => one(
      'UPDATE publish_items SET intro_id=?,intro_error_code=NULL WHERE id=?',
    ).run(introId, itemId),

    /* ---------- 发布单 ---------- */
    jobByRequest: (userId: string, requestId: string) => one(
      'SELECT * FROM publish_jobs WHERE user_id=? AND request_id=?',
    ).get(userId, requestId) as any,
    jobById: (id: string, userId: string) => one('SELECT * FROM publish_jobs WHERE id=? AND user_id=?').get(id, userId) as any,
    jobItems: (jobId: string) => one(
      'SELECT p.*,a.name account,v.product,s.filename,s.folder_ref,s.file_key,q.day qihao_day FROM publish_items p JOIN accounts a ON a.id=p.account_id JOIN videos v ON v.id=p.video_id LEFT JOIN source_files s ON s.video_id=p.video_id LEFT JOIN qihao_slots q ON q.id=p.qihao_slot_id WHERE p.job_id=? ORDER BY p.rowid',
    ).all(jobId) as any[],
    scheduledDuplicate: (videoId: string, accountId: string, scheduledAt: number|null, repeat: number) => one(`SELECT 1 FROM publish_items
        WHERE video_id=? AND account_id=? AND scheduled_at IS ? AND (? OR repeat_id IS NOT NULL) AND
          (result IN ('pending','scheduled','uncertain') OR
            (result='published' AND scheduled_at IS NOT NULL) OR (result='failed' AND not_started=0)) LIMIT 1`).get(videoId, accountId, scheduledAt, repeat),
    dedupSourceFile: (videoId: string, userId: string, line: string) => one(
      "SELECT file_key,filename,product_confirmed,source_json FROM source_files WHERE video_id=? AND user_id=? AND (?='dedup' OR file_key LIKE 'make:%')",
    ).get(videoId, userId, line) as any,
    ownedAccountNames: (userId: string) => plucked(`SELECT name FROM accounts a WHERE ${accountUserSql()}`).all(userId, userId) as string[],
    recutActive: (videoId: string) => one('SELECT 1 FROM editing_recuts WHERE old_video_id=? AND replaced_at IS NULL').get(videoId),
    publicationConflict: (videoId: string, accountId: string) => one(
      "SELECT result FROM publications p WHERE video_id=? AND account_id=? AND NOT EXISTS (SELECT 1 FROM publish_items i WHERE i.publication_id=p.client_publication_id AND i.repeat_id IS NOT NULL) AND (result IN ('published','uncertain') OR (result='failed' AND NOT EXISTS (SELECT 1 FROM publish_items i WHERE i.publication_id=p.client_publication_id AND i.not_started=1)))",
    ).get(videoId, accountId) as any,
    queuedConflict: (videoId: string, accountId: string) => one(
      "SELECT result FROM publish_items WHERE video_id=? AND account_id=? AND repeat_id IS NULL AND (result IN ('pending','scheduled','published','uncertain') OR (result='failed' AND not_started=0))",
    ).get(videoId, accountId) as any,
    insertJob: (values: unknown[]) => one('INSERT INTO publish_jobs VALUES (?,?,?,?,?,?,?)').run(...(values as any[])),
    trafficSource: (videoId: string) => one(
      "SELECT 1 FROM source_files WHERE video_id=? AND json_extract(CASE WHEN json_valid(source_json) THEN source_json END,'$.traffic')=1",
    ).get(videoId),
    insertItem: (values: unknown[]) => one(
      'INSERT INTO publish_items(id,job_id,video_id,account_id,publication_id,scheduled_at,product_link,product_name,is_original,description,short_title,ai_label,updated_at,demo,comment_selection,intro_id,qihao_slot_id,qihao_auto,repeat_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(...(values as any[])),
    itemById: (itemId: string, jobId: string) => one('SELECT * FROM publish_items WHERE id=? AND job_id=?').get(itemId, jobId) as any,
    absentConfirmed: (publicationId: string) => one(
      "SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?",
    ).get(publicationId),
    eventPayload: (eventId: string) => one('SELECT payload_json FROM video_events WHERE client_event_id=?').get(eventId) as any,
    updateItemResult: (values: unknown[]) => one(
      'UPDATE publish_items SET result=?,result_event_key=?,message=?,updated_at=?,external_id=COALESCE(?,external_id),published_at=?,not_started=? WHERE id=?',
    ).run(...(values as any[])),
    setItemIntroError: (code: string, itemId: string) => one('UPDATE publish_items SET intro_error_code=? WHERE id=?').run(code, itemId),
    publicationPublished: (publicationId: string) => one(
      "SELECT 1 FROM publications WHERE client_publication_id=? AND result='published'",
    ).get(publicationId),
    publicationItemByJob: (userId: string, publicationId: string) => one(
      'SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.publication_id=?',
    ).get(userId, publicationId) as any,

    /* ---------- 提交与登记 ---------- */
    submissionSource: (userId: string, fileKey: string) => one(
      "SELECT s.video_id,s.source_json FROM source_files s JOIN videos v ON v.id=s.video_id WHERE s.user_id=? AND s.file_key=? AND s.origin='submit' AND v.status!='discarded' ORDER BY v.submitted_at DESC LIMIT 1",
    ).get(userId, fileKey) as any,
    submissionDuplicates: (placeholders: string, userId: string, groupId: string|null, since: number, hashes: string[]) => one(
      "SELECT hash,name,at FROM (SELECT json_extract(s.source_json,'$.contentSha256') hash,u.name,v.submitted_at at,ROW_NUMBER() OVER (PARTITION BY json_extract(s.source_json,'$.contentSha256') ORDER BY v.submitted_at DESC) n FROM source_files s JOIN videos v ON v.id=s.video_id JOIN users u ON u.id=s.user_id WHERE (u.id=? OR (u.group_id=? AND u.status='active')) AND s.origin='submit' AND s.created_at>=? AND v.status!='discarded' AND json_extract(s.source_json,'$.contentSha256') IN (" + placeholders + ")) WHERE n=1 ORDER BY at DESC LIMIT 200",
    ).all(userId, groupId, since, ...hashes) as any[],
    makeJob: (jobId: string, userId: string, demo: number) => one('SELECT * FROM make_jobs WHERE id=? AND user_id=? AND demo=?').get(jobId, userId, demo) as any,
    findSourceByKey: (userId: string, fileKey: string) => one(
      "SELECT s.video_id,s.source_json,v.status,v.line FROM source_files s JOIN videos v ON v.id=s.video_id WHERE s.user_id=? AND s.file_key=?",
    ).get(userId, fileKey) as any,
    lastDiscardEvent: (videoId: string, userId: string) => one(
      "SELECT type,json_extract(payload_json,'$.data.reason') reason FROM video_events WHERE video_id=? AND user_id=? AND type IN ('discarded','restored') ORDER BY occurred_at DESC,rowid DESC LIMIT 1",
    ).get(videoId, userId) as {type:string;reason?:string}|undefined,
    restoreSourceFile: (values: unknown[]) => one(
      'UPDATE source_files SET filename=?,folder_ref=?,source_json=json_patch(source_json,?) WHERE video_id=? AND user_id=?',
    ).run(...(values as any[])),
    scheduledItem: (videoId: string) => one("SELECT 1 FROM publish_items WHERE video_id=? AND result='scheduled' LIMIT 1").get(videoId),
    unsettledItem: (videoId: string) => one(
      "SELECT 1 WHERE EXISTS (SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('pending','uncertain')) OR EXISTS (SELECT 1 FROM publications WHERE video_id=? AND result='uncertain')",
    ).get(videoId, videoId),
    makeRegistration: (jobId: string) => one('SELECT video_id FROM make_registrations WHERE job_id=?').get(jobId) as {video_id:string}|undefined,
    registerMakeJob: (jobId: string, videoId: string) => one('INSERT INTO make_registrations(job_id,video_id) VALUES(?,?)').run(jobId, videoId),
    publishedAnywhere: (videoId: string) => one(
      "SELECT 1 FROM publications WHERE video_id=? AND result='published' UNION ALL SELECT 1 FROM publish_items WHERE video_id=? AND result='published' LIMIT 1",
    ).get(videoId, videoId),
    recutLink: (videoId: string) => one('SELECT task_id FROM editing_recuts WHERE old_video_id=?').get(videoId) as {task_id:string}|undefined,
    submittedSource: (videoId: string) => one("SELECT source_json FROM source_files WHERE video_id=? AND origin='submit'").get(videoId) as {source_json:string}|undefined,
    submittedFileKey: (videoId: string, userId: string) => one(
      "SELECT file_key FROM source_files WHERE video_id=? AND user_id=? AND origin='submit'",
    ).get(videoId, userId) as {file_key:string}|undefined,
    exportedEvent: (videoId: string, userId: string) => one(
      "SELECT 1 FROM video_events WHERE video_id=? AND user_id=? AND type='exported' LIMIT 1",
    ).get(videoId, userId),
    bindFolderRef: (values: unknown[]) => one(
      'UPDATE source_files SET folder_ref=?,source_json=json_patch(source_json,?) WHERE video_id=? AND user_id=?',
    ).run(...(values as any[])),
    rebindFileKey: (fileKey: string, videoId: string) => one('UPDATE source_files SET file_key=? WHERE video_id=?').run(fileKey, videoId),
    removedRecut: (videoId: string) => one('SELECT 1 FROM editing_recuts WHERE old_video_id=? AND replaced_at IS NOT NULL').get(videoId),
    updateFolderSource: (values: unknown[]) => one(
      "UPDATE source_files SET filename=?,folder_ref=?,source_json=json_patch(source_json,?) WHERE user_id=? AND file_key=?",
    ).run(...(values as any[])),
    recutPair: (oldVideoId: string, newVideoId: string, taskId: string) => one(
      'SELECT 1 FROM editing_recuts WHERE old_video_id=? AND new_video_id=? AND task_id=?',
    ).get(oldVideoId, newVideoId, taskId),
    setQihaoFromText: (fromText: unknown, videoId: string) => one(
      "UPDATE source_files SET source_json=json_set(source_json,'$.qihao.made.fromText',?) WHERE video_id=?",
    ).run(fromText, videoId),
    insertSource: (values: unknown[]) => one(
      'INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(...(values as any[])),
    insertRecut: (oldVideoId: string, newVideoId: string, taskId: string) => one(
      'INSERT INTO editing_recuts(old_video_id,new_video_id,task_id) VALUES(?,?,?)',
    ).run(oldVideoId, newVideoId, taskId),
    moveRecut: (newVideoId: string, oldVideoId: string) => one(
      'UPDATE editing_recuts SET new_video_id=? WHERE new_video_id=? AND replaced_at IS NULL',
    ).run(newVideoId, oldVideoId),

    /* ---------- 预览 ---------- */
    generatedPreviewJob: (videoId: string) => one(`SELECT j.result_json FROM videos v
      JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id AND s.demo=v.demo
      JOIN make_jobs j ON j.id=CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.makeJobId') END
        AND j.user_id=v.user_id AND j.demo=v.demo
      WHERE v.id=? AND j.status='completed' AND j.kind IN ('clone','write')`).get(videoId) as {result_json:string|null}|undefined,
    mergedPreviewVideo: (videoId: string) => one(`SELECT f.id FROM folder_original_merges m
      JOIN videos v ON v.id=m.original_video_id
      JOIN videos f ON f.id=m.folder_video_id AND f.user_id=v.user_id AND f.demo=v.demo
      WHERE m.original_video_id=? AND m.undone_at IS NULL`).get(videoId) as {id:string}|undefined,
    requestPreview: (at: number, videoId: string) => one(
      'UPDATE videos SET preview_requested_at=COALESCE(preview_requested_at,?) WHERE id=?',
    ).run(at, videoId),
    previewPath: (videoId: string) => one('SELECT preview_path FROM videos WHERE id=?').get(videoId) as any,
  };
}

export type WorkspaceRepository = ReturnType<typeof createWorkspaceRepository>;