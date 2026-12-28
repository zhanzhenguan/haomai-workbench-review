import type {Statement} from 'better-sqlite3';
import {permissionFlags} from '../../auth/permission-flags.js';
import type {LedgerDatabase} from '../../db.js';
import type {CaptureItem} from '../publish/publish-service.js';

export type Video = {
  id: string;
  user_id: string;
  account_id: string | null;
  product: string;
  copy: string;
  line: string;
  duration: number | null;
  cover_path: string | null;
  preview_path: string | null;
  preview_requested_at: number | null;
  status: string;
  stuck_reason: string | null;
  submitted_at: number;
  ready_at: number | null;
  imported_at: number | null;
  published_at: number | null;
  demo: number;
  updated_at: number;
};
export type MediaRow = {id: string; video_id: string; kind: string; path: string; bytes: number; created_at: number; demo: number};
export type EventRow = {user_id: string; payload_json: string};
export type ProjectionEventRow = {client_event_id: string; received_at: number; payload_json: string};

const demoSql = () => permissionFlags.isolateDemo;

/**
 * 语句按需准备一次并缓存。
 * 老库迁移夹具会拿迁移前的表结构回放事件，语句不能在装配期无条件准备。
 */
function memo<T extends Statement>(make: () => T) {
  let statement: T | undefined;
  return () => (statement ??= make());
}

/** 报数入口仓储：SQL 与语句准备集中在这里，同一语句只准备一次。 */
export function createIngestRepository(db: LedgerDatabase) {
  /* ---------- 归属校验 ---------- */
  const accountRow = memo(() => db.prepare("SELECT * FROM accounts WHERE id=?"));
  const videoRow = memo(() => db.prepare("SELECT * FROM videos WHERE id=?"));

  /* ---------- 设备报数 ---------- */
  const clientOfDevice = memo(() => db.prepare("SELECT id FROM clients WHERE user_id=? AND device_id=?"));
  const insertClient = memo(() => db.prepare(
    "INSERT INTO clients(id,user_id,device_id,last_seen_at,demo) VALUES (?,?,?,?,?)",
  ));
  const receivedEvent = memo(() => db.prepare(
    "SELECT user_id,payload_json FROM video_events WHERE client_event_id=?",
  ));
  const videoOwner = memo(() => db.prepare("SELECT user_id FROM videos WHERE id=?"));
  const videoExists = memo(() => db.prepare("SELECT 1 FROM videos WHERE id=?"));
  const pendingVideoOwner = memo(() => db.prepare(
    "SELECT user_id FROM video_events WHERE json_extract(payload_json,'$.video_id')=? LIMIT 1",
  ));
  const withdrawnDiscard = memo(() => db.prepare(`SELECT 1 FROM videos v WHERE v.id=? AND v.status='discarded'
            AND (SELECT json_extract(payload_json,'$.data.reason') FROM video_events WHERE video_id=v.id
              AND user_id=v.user_id AND type IN ('discarded','restored') ORDER BY occurred_at DESC,client_event_id DESC LIMIT 1)='editing_withdrawn'`));
  const restorableVideo = memo(() => db.prepare(
    "SELECT 1 FROM videos WHERE id=? AND user_id=? AND line IN ('remix','dedup')",
  ));
  const publishedVideo = memo(() => db.prepare(
    "SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('scheduled','published','uncertain') LIMIT 1",
  ));
  const captureOfPublication = memo(() => db.prepare(`SELECT p.*,j.user_id FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id AND j.demo=p.demo
                WHERE p.publication_id=? AND p.video_id=? AND p.demo=? AND j.user_id=?`));
  const uploadedCover = memo(() => db.prepare(
    "SELECT 1 FROM media_uploads WHERE id=? AND video_id=? AND kind='cover'",
  ));
  const insertEvent = memo(() => db.prepare(
    "INSERT INTO video_events(id,client_event_id,video_id,user_id,client_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ));
  const touchClient = memo(() => db.prepare(
    "UPDATE clients SET name=?,version=?,is_editor=?,log_pull=?,last_seen_at=MAX(last_seen_at,?),heartbeat_at=? WHERE id=? AND (heartbeat_at IS NULL OR heartbeat_at<=?)",
  ));
  const previewRequestsIsolated = memo(() => db.prepare(
    `SELECT v.id,u.id AS ownerId,u.group_id AS groupId
           FROM users u CROSS JOIN videos v INDEXED BY videos_scope ON v.user_id=u.id
           WHERE v.demo=? AND u.demo=v.demo AND v.preview_requested_at IS NOT NULL AND v.preview_path IS NULL AND v.status IN ('ready','published')
           ORDER BY u.rowid,v.submitted_at,v.status,v.rowid`,
  ));
  const previewRequestsShared = memo(() => db.prepare(
    `SELECT v.id,u.id AS ownerId,u.group_id AS groupId
           FROM users u CROSS JOIN videos v INDEXED BY videos_scope ON v.user_id=u.id
           WHERE v.preview_requested_at IS NOT NULL AND v.preview_path IS NULL AND v.status IN ('ready','published')
           ORDER BY u.rowid,v.submitted_at,v.status,v.rowid`,
  ));

  /* ---------- 视频号读数 / 作品快照 ---------- */
  const findRead = memo(() => db.prepare(
    'SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=?',
  ));
  const insertRead = memo(() => db.prepare(
    'INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,?,?,?,?,?)',
  ));
  const clientReceipt = memo(() => db.prepare(`SELECT r.works,c.version FROM account_reads r JOIN clients c ON c.user_id=? AND c.device_id=?
        WHERE r.account_id=? AND r.captured_at=? AND r.result='ok'`));
  const findSnapshot = memo(() => db.prepare(
    "SELECT description,duration,published_at,plays,likes,shares,comments,extra_json,raw_flags_json,yesterday_plays,yesterday_plays_origin FROM account_stats WHERE account_id=? AND external_id=? AND captured_at=?",
  ));
  const insertSnapshot = memo(() => db.prepare(
    "INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo,extra_json,raw_flags_json,yesterday_plays,yesterday_plays_origin) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ));
  const confirmLegacyPlays = memo(() => db.prepare(
    "UPDATE account_stats SET yesterday_plays_origin='explicit' WHERE account_id=? AND external_id=? AND captured_at=?",
  ));
  const eventExists = memo(() => db.prepare('SELECT 1 FROM video_events WHERE client_event_id=?'));
  const lastEventOfVideo = memo(() => db.prepare<[string], {at: number | null}>(
    'SELECT MAX(occurred_at) at FROM video_events WHERE video_id=?',
  ));
  const insertCaptureEvent = memo(() => db.prepare(
    'INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES(?,?,?,?,?,?,?,?,?)',
  ));
  const findWorkFlags = memo(() => db.prepare(
    'SELECT raw_flags_json FROM account_work_flags WHERE account_id=? AND external_id=? AND captured_at=?',
  ));
  const insertWorkFlags = memo(() => db.prepare(
    'INSERT OR IGNORE INTO account_work_flags(account_id,external_id,captured_at,raw_flags_json,demo) VALUES(?,?,?,?,?)',
  ));
  const insertLegacyRead = memo(() => db.prepare(
    "INSERT INTO account_reads(id,account_id,user_id,captured_at,result,works,fans,source,demo) VALUES (?,?,?,?,'ok',?,NULL,'publish',?)",
  ));

  /* ---------- 通知 / 封面上传 / 媒体读回 ---------- */
  const insertNotification = memo(() => db.prepare(
    'INSERT OR IGNORE INTO channel_notifications(id,account_id,user_id,captured_at,raw_text,raw_sha256,demo) VALUES(?,?,?,?,?,?,?)',
  ));
  const insertMedia = memo(() => db.prepare("INSERT INTO media_uploads VALUES (?,?,?,?,?,?,?)"));
  const updateCoverPath = memo(() => db.prepare("UPDATE videos SET cover_path=? WHERE id=?"));
  const setPreviewPath = memo(() => db.prepare(
    "UPDATE videos SET preview_path=?,preview_requested_at=NULL WHERE id=?",
  ));
  const mediaIsolated = memo(() => db.prepare(
    "SELECT m.* FROM media_uploads m JOIN videos v ON v.id=m.video_id AND v.demo=m.demo JOIN users u ON u.id=v.user_id AND u.demo=v.demo WHERE m.id=? AND m.demo=?",
  ));
  const mediaShared = memo(() => db.prepare("SELECT * FROM media_uploads WHERE id=?"));

  /* ---------- 片子投影 ---------- */
  const editingRecutsTable = memo(() =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='editing_recuts'"),
  );
  const introUsesTable = memo(() =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intro_uses'"),
  );
  const latestCutEvent = memo(() => db.prepare(
    "SELECT MAX(occurred_at) t FROM video_events WHERE json_extract(payload_json,'$.video_id')=? AND type IN ('ready','exported','problem')",
  ));
  const clearPreview = memo(() => db.prepare(
    "UPDATE videos SET preview_path=NULL,preview_requested_at=NULL WHERE id=?",
  ));
  const videoEvents = memo(() => db.prepare(
    "SELECT client_event_id,received_at,payload_json FROM video_events WHERE user_id=? AND json_extract(payload_json,'$.video_id')=? ORDER BY occurred_at,client_event_id",
  ));
  const repeatIdsOfVideo = memo(() => db.prepare(
    'SELECT publication_id FROM publish_items WHERE video_id=? AND repeat_id IS NOT NULL',
  ).pluck());
  const publicationOwner = memo(() => db.prepare(`SELECT p.video_id,p.account_id,j.user_id
      FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
      WHERE p.publication_id=?`));
  const onPlatform = memo(() => db.prepare(
    "SELECT 1 FROM publish_items WHERE video_id=? AND (result IN ('scheduled','published') OR (result='uncertain' AND ?=0)) LIMIT 1",
  ));
  const folderMerge = memo(() => db.prepare(
    'SELECT 1 FROM folder_original_merges WHERE original_video_id=? AND undone_at IS NULL',
  ));
  const mergedPublishedAt = memo(() => db.prepare(
    "SELECT MIN(published_at) at FROM publications WHERE video_id=? AND result='published'",
  ));
  const upsertVideo = memo(() => db.prepare(
    `INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,cover_path,status,stuck_reason,submitted_at,ready_at,imported_at,published_at,demo,updated_at,completed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET line=excluded.line,account_id=excluded.account_id,product=excluded.product,copy=excluded.copy,duration=excluded.duration,cover_path=excluded.cover_path,status=excluded.status,stuck_reason=excluded.stuck_reason,submitted_at=excluded.submitted_at,ready_at=excluded.ready_at,imported_at=excluded.imported_at,published_at=excluded.published_at,updated_at=excluded.updated_at,completed_at=excluded.completed_at`,
  ));
  const replacedRecutParent = memo(() =>
    db.prepare('SELECT old_video_id FROM editing_recuts WHERE new_video_id=? AND replaced_at IS NULL'),
  );
  const replaceRecut = memo(() =>
    db.prepare('UPDATE editing_recuts SET replaced_at=? WHERE new_video_id=?'),
  );
  const dropRecut = memo(() =>
    db.prepare('DELETE FROM editing_recuts WHERE new_video_id=? AND replaced_at IS NULL'),
  );
  const setMadeInfo = memo(() => db.prepare(
    "UPDATE videos SET line=?,parent_video_ids=?,make_info=? WHERE id=?",
  ));
  const failPendingPublishItems = memo(() => db.prepare(
    "UPDATE publish_items SET result='failed',message='这版已删，重新挑一条' WHERE video_id=? AND result='pending'",
  ));
  const absentConfirmed = memo(() => db.prepare(
    "SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?",
  ));
  const publicationRow = memo(() => db.prepare(
    "SELECT video_id,account_id,event_at,event_key,result FROM publications WHERE client_publication_id=?",
  ));
  const scheduledPublishItem = memo(() => db.prepare(
    "SELECT 1 FROM publish_items WHERE publication_id=? AND result='scheduled'",
  ));
  const upsertPublication = memo(() => db.prepare(
    `INSERT INTO publications(id,video_id,account_id,scheduled_at,published_at,result,product_link,product_name,is_original,description,short_title,ai_label,client_publication_id,demo,created_at,event_at,event_key,external_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(client_publication_id) DO UPDATE SET scheduled_at=excluded.scheduled_at,published_at=excluded.published_at,result=excluded.result,product_link=excluded.product_link,product_name=excluded.product_name,is_original=excluded.is_original,description=excluded.description,short_title=excluded.short_title,ai_label=excluded.ai_label,event_at=excluded.event_at,event_key=excluded.event_key,external_id=COALESCE(excluded.external_id,publications.external_id)`,
  ));
  const setPublishItemMessage = memo(() => db.prepare(
    'UPDATE publish_items SET message=?,not_started=? WHERE publication_id=?',
  ));
  const publicationsOfVideo = memo(() => db.prepare("SELECT * FROM publications WHERE video_id=?"));
  const projectPublishItem = memo(() => db.prepare(
    "UPDATE publish_items SET result=?,updated_at=?,external_id=COALESCE(?,external_id),published_at=?,message=CASE WHEN ?='published' THEN '已发' ELSE message END,not_started=CASE WHEN ?='failed' THEN not_started ELSE 0 END WHERE publication_id=?",
  ));
  const introUseItem = memo(() =>
    db.prepare('SELECT publication_id,intro_id,account_id FROM publish_items WHERE publication_id=?'),
  );
  const rememberProductLink = memo(() => db.prepare(
    "INSERT INTO product_links(id,user_id,product,url,product_name,last_success_at,added_at,demo) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id,product,url) DO NOTHING",
  ));
  const lastPublishedWork = memo(() => db.prepare(
    "SELECT p.is_original,p.published_at,json_extract(s.source_json,'$.traffic') traffic FROM publications p LEFT JOIN source_files s ON s.video_id=p.video_id WHERE p.account_id=? AND p.result='published' ORDER BY p.published_at DESC,p.event_key DESC LIMIT 1",
  ));
  const lastWorkWithoutTraffic = memo(() => db.prepare(
    "SELECT p.is_original,p.published_at FROM publications p LEFT JOIN source_files s ON s.video_id=p.video_id WHERE p.account_id=? AND p.result='published' AND COALESCE(json_extract(s.source_json,'$.traffic'),0)!=1 ORDER BY p.published_at DESC,p.event_key DESC LIMIT 1",
  ));
  const upsertAccountHabit = memo(() => db.prepare(
    "INSERT INTO account_habits(account_id,is_original,updated_at,demo) VALUES (?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET is_original=excluded.is_original,updated_at=excluded.updated_at",
  ));
  const dropAccountHabit = memo(() => db.prepare("DELETE FROM account_habits WHERE account_id=?"));
  const setAccountLastPublished = memo(() => db.prepare(
    "UPDATE accounts SET last_published_at=? WHERE id=?",
  ));
  const refreshProductLinkSuccess = memo(() => db.prepare(
    `UPDATE product_links SET last_success_at=(SELECT MAX(p.published_at) FROM publications p JOIN videos v ON v.id=p.video_id WHERE v.user_id=product_links.user_id AND v.product=product_links.product AND p.product_link=product_links.url AND p.result='published') WHERE user_id=? AND product=?`,
  ));
  const lastDescription = memo(() => db.prepare(
    "SELECT p.description,p.published_at FROM publications p JOIN videos v ON v.id=p.video_id LEFT JOIN source_files s ON s.video_id=v.id WHERE v.user_id=? AND v.product=? AND p.result='published' AND COALESCE(json_extract(s.source_json,'$.traffic'),0)!=1 AND length(trim(p.description))>0 ORDER BY p.published_at DESC,p.event_key DESC LIMIT 1",
  ));
  const rememberProductDescription = memo(() => db.prepare(
    "INSERT INTO product_descriptions(user_id,product,description,last_success_at,demo) VALUES (?,?,?,?,?) ON CONFLICT(user_id,product) DO UPDATE SET description=excluded.description,last_success_at=excluded.last_success_at",
  ));

  return {
    /* 归属校验 */
    account: (id: string) => accountRow().get(id) as any,
    video: (id: string) => videoRow().get(id) as Video | undefined,

    /* 设备报数 */
    clientOfDevice: (userId: string, deviceId: string) =>
      clientOfDevice().get(userId, deviceId) as {id: string} | undefined,
    insertClient: (id: string, userId: string, deviceId: string, at: number, demo: number) =>
      insertClient().run(id, userId, deviceId, at, demo),
    receivedEvent: (clientEventId: string) =>
      receivedEvent().get(clientEventId) as EventRow | undefined,
    videoOwner: (videoId: string) => videoOwner().get(videoId) as {user_id: string} | undefined,
    videoExists: (videoId: string) => videoExists().get(videoId),
    pendingVideoOwner: (videoId: string) =>
      pendingVideoOwner().get(videoId) as {user_id: string} | undefined,
    withdrawnDiscard: (videoId: string) => withdrawnDiscard().get(videoId),
    restorableVideo: (videoId: string, ownerId: string) => restorableVideo().get(videoId, ownerId),
    publishedVideo: (videoId: string) => publishedVideo().get(videoId),
    captureOfPublication: (publicationId: string, videoId: string, demo: number, ownerId: string) =>
      captureOfPublication().get(publicationId, videoId, demo, ownerId) as CaptureItem | undefined,
    uploadedCover: (coverId: string, videoId: string) => uploadedCover().get(coverId, videoId),
    insertEvent: (values: unknown[]) => insertEvent().run(...values),
    touchClient: (values: unknown[]) => touchClient().run(...values),
    previewRequests: (demo: number) =>
      (demoSql() ? previewRequestsIsolated().all(demo) : previewRequestsShared().all()) as any[],

    /* 视频号读数 / 作品快照 */
    findRead: (accountId: string, capturedAt: number) => findRead().get(accountId, capturedAt),
    insertRead: (values: unknown[]) => insertRead().run(...values),
    clientReceipt: (userId: string, deviceId: string | null, accountId: string, capturedAt: number) =>
      clientReceipt().get(userId, deviceId, accountId, capturedAt) as {works: number; version: string | null} | undefined,
    findSnapshot: (accountId: string, externalId: string, capturedAt: number) =>
      findSnapshot().get(accountId, externalId, capturedAt) as any,
    insertSnapshot: (values: unknown[]) => insertSnapshot().run(...values),
    confirmLegacyPlays: (accountId: string, externalId: string, capturedAt: number) =>
      confirmLegacyPlays().run(accountId, externalId, capturedAt),
    eventExists: (clientEventId: string) => eventExists().get(clientEventId),
    lastEventOfVideo: (videoId: string) => lastEventOfVideo().get(videoId)!,
    insertCaptureEvent: (values: unknown[]) => insertCaptureEvent().run(...values),
    findWorkFlags: (accountId: string, externalId: string, capturedAt: number) =>
      findWorkFlags().get(accountId, externalId, capturedAt) as {raw_flags_json: string} | undefined,
    insertWorkFlags: (accountId: string, externalId: string, capturedAt: number, raw: string, demo: number) =>
      insertWorkFlags().run(accountId, externalId, capturedAt, raw, demo),
    insertLegacyRead: (id: string, accountId: string, userId: string, capturedAt: number, works: number, demo: number) =>
      insertLegacyRead().run(id, accountId, userId, capturedAt, works, demo),

    /* 通知 / 封面上传 / 媒体读回 */
    insertNotification: (values: unknown[]) => insertNotification().run(...values),
    insertMedia: (values: unknown[]) => insertMedia().run(...values),
    updateCoverPath: (path: string, videoId: string) => updateCoverPath().run(path, videoId),
    setPreviewPath: (path: string, videoId: string) => setPreviewPath().run(path, videoId),
    media: (id: string, demo: number) =>
      (demoSql() ? mediaIsolated().get(id, demo) : mediaShared().get(id)) as MediaRow | undefined,

    /* 片子投影 */
    hasEditingRecuts: () => !!editingRecutsTable().get(),
    hasIntroUses: () => !!introUsesTable().get(),
    latestCutEvent: (videoId: string) => latestCutEvent().get(videoId) as any,
    clearPreview: (videoId: string) => clearPreview().run(videoId),
    videoEvents: (ownerId: string, videoId: string) =>
      videoEvents().all(ownerId, videoId) as ProjectionEventRow[],
    repeatIdsOfVideo: (videoId: string) => repeatIdsOfVideo().all(videoId) as string[],
    publicationOwner: (publicationId: string) =>
      publicationOwner().get(publicationId) as {video_id: string; account_id: string; user_id: string} | undefined,
    onPlatform: (videoId: string, workbenchDiscard: number) =>
      onPlatform().get(videoId, workbenchDiscard),
    folderMerge: (videoId: string) => folderMerge().get(videoId),
    mergedPublishedAt: (videoId: string) => mergedPublishedAt().get(videoId) as any,
    upsertVideo: (values: unknown[]) => upsertVideo().run(...values),
    replacedRecutParent: (videoId: string) =>
      replacedRecutParent().get(videoId) as {old_video_id: string} | undefined,
    replaceRecut: (at: number, videoId: string) => replaceRecut().run(at, videoId),
    dropRecut: (videoId: string) => dropRecut().run(videoId),
    setMadeInfo: (line: string, parents: string, makeInfo: string, videoId: string) =>
      setMadeInfo().run(line, parents, makeInfo, videoId),
    failPendingPublishItems: (videoId: string) => failPendingPublishItems().run(videoId),
    absentConfirmed: (publicationId: string) => absentConfirmed().get(publicationId),
    publicationRow: (publicationId: string) => publicationRow().get(publicationId) as any,
    scheduledPublishItem: (publicationId: string) => scheduledPublishItem().get(publicationId),
    upsertPublication: (values: unknown[]) => upsertPublication().run(...values),
    setPublishItemMessage: (message: string, notStarted: number, publicationId: string) =>
      setPublishItemMessage().run(message, notStarted, publicationId),
    publicationsOfVideo: (videoId: string) => publicationsOfVideo().all(videoId) as any[],
    projectPublishItem: (values: unknown[]) => projectPublishItem().run(...values),
    introUseItem: (publicationId: string) => introUseItem().get(publicationId) as any,
    rememberProductLink: (values: unknown[]) => rememberProductLink().run(...values),
    lastPublishedWork: (accountId: string) => lastPublishedWork().get(accountId) as any,
    lastWorkWithoutTraffic: (accountId: string) => lastWorkWithoutTraffic().get(accountId) as any,
    upsertAccountHabit: (accountId: string, isOriginal: number, at: number | null, demo: number) =>
      upsertAccountHabit().run(accountId, isOriginal, at, demo),
    dropAccountHabit: (accountId: string) => dropAccountHabit().run(accountId),
    setAccountLastPublished: (at: number | null, accountId: string) =>
      setAccountLastPublished().run(at, accountId),
    refreshProductLinkSuccess: (userId: string, product: string) =>
      refreshProductLinkSuccess().run(userId, product),
    lastDescription: (userId: string, product: string) => lastDescription().get(userId, product) as any,
    rememberProductDescription: (values: unknown[]) => rememberProductDescription().run(...values),
  };
}

export type IngestRepository = ReturnType<typeof createIngestRepository>;