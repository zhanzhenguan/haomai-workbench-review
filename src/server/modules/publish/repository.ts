import type {Statement} from 'better-sqlite3';
import type {LedgerDatabase} from '../../db.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {accountMembershipSql,accountUserSql} from '../../auth/account-identity.js';
import {noSendEvidenceSql} from '../../utils/publish-failure-evidence.js';

export type StatsAccount = {id:string;user_id:string;group_id:string;demo:number;retired_at:number|null};
export type PersonalAccountRow = {id:string;name:string;user_id:string;group_id:string;retired_at:number|null};
export type PublishingAccountRow = {
  id:string;name:string;ownerId:string;ownerName:string;isOriginal:number;commentSelection:number;
  lastPublishedAt:number|null;registrationOrder:number;
};
export type CaptureWork = {externalId:string;description:string;publishedAt:number;publicationId?:string};
export type CaptureItem = {
  id:string;job_id:string;publication_id:string;video_id:string;account_id:string;user_id:string;demo:number;
  result:string;description:string;scheduled_at:number|null;external_id:string|null;published_at:number|null;
  sent_at:number|null;[key:string]:any;
};
export type CaptureAccountRead = {result:string|null;capturedAt:number|null;lastOkAt:number|null;loginRequiredAt:number|null};
export type CaptureCheck = {publicationId:string;complete:true;windowFrom:number;windowTo:number;checkedAt:number};
export type SeatRow = {
  video_id:string;repeat_id?:string|null;account_id:string;result:string;
  scheduled_at:number|null;published_at:number|null;
};
export type RepeatRow = {
  id:string;video_id:string;user_id:string;removed:number;
  draft_json:string;metadata_json:string;result:string|null;not_started:number|null;job_id:string|null;
};
export type MobileSheetRow = {id:string;version:number;status:string;confirmed_at:number};
export type MobileItemRow = {
  review_id:string;account_id:string|null;fields_json:string;invalidated_at:number|null;scheduled_at:number|null;
};
export type MobileClipRow = {
  id:string;title:string;talent:string;durationSec:number;revision:number;decidedAt:number;task:string;
};
export type CalendarUserRow = {id:string;group_id:string;group_name:string};
export type CalendarAccountLabel = {id:string;name:string;talentId:string|null;talentName:string|null};

const samePublishingGroup = '(? IS NOT NULL AND a.group_id=? AND u.group_id=?)';
const publishingScope = `${accountUserSql()} OR ${samePublishingGroup}`;
const lastItem = 'SELECT rowid FROM publish_items WHERE repeat_id=r.id ORDER BY rowid DESC LIMIT 1';

const mobileReady = `r.status='approved' AND r.superseded_at IS NULL AND r.final_key IS NOT NULL
 AND EXISTS (SELECT 1 FROM workflow_cloud_assets f WHERE f.object_key=r.final_key AND f.review_id=r.id
 AND f.kind='final' AND f.demo=r.demo AND f.group_id=r.group_id AND f.verified_at IS NOT NULL)`;
const mobileClipsSql = `SELECT r.id,r.title,r.talent,r.duration_sec durationSec,r.revision,r.decided_at decidedAt,r.task_id task
     FROM workflow_cloud_reviews r WHERE r.demo=? AND r.group_id=? AND ${mobileReady}
     AND (? OR r.submitter_user_id=?)
     AND (r.submitter_user_id IS NULL OR EXISTS(SELECT 1 FROM users x WHERE x.id=r.submitter_user_id AND x.demo=r.demo AND x.group_id=r.group_id))
     AND (r.video_id IS NULL OR EXISTS(SELECT 1 FROM videos v WHERE v.id=r.video_id AND v.user_id=r.submitter_user_id AND v.demo=r.demo AND v.merged_into_video_id IS NULL))`;
const mobileSheetsSql = 'SELECT id,version,status,confirmed_at FROM mobile_publish_sheets WHERE demo=? AND user_id=? AND group_id=?';
const mobileFrom = ` FROM mobile_publish_sheet_items i JOIN mobile_publish_sheets s ON s.id=i.sheet_id AND s.demo=i.demo
     JOIN workflow_cloud_reviews r ON r.id=i.review_id AND r.demo=s.demo AND r.group_id=s.group_id
     WHERE i.demo=? AND i.account_id=? AND i.invalidated_at IS NULL AND s.status='pending' AND ${mobileReady}`;
const mobileRange = ' AND i.scheduled_at>=? AND i.scheduled_at<?';

const standaloneFailures = `
  UNION ALL
  SELECT v.user_id owner,p.video_id,NULL repeat_id,p.account_id,p.result,p.scheduled_at,NULL published_at
  FROM publications p JOIN videos v ON v.id=p.video_id
  WHERE p.result='failed' AND p.scheduled_at>=? AND p.scheduled_at<?
    AND v.user_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM publish_items i WHERE i.publication_id=p.client_publication_id)
`;

/**
 * 发布域仓储：只做 SQL 与语句准备。
 * 同一 SQL 文本每库复用一个 Statement；需要按调用准备的语句（有测试以 db.prepare 观测）
 * 直接用 db.prepare，保持改造前的准备次数。
 * 业务判断、事务边界、权限与中文文案都在 service.ts。
 */
export function createPublishRepository(db: LedgerDatabase) {
  const prepared = new Map<string, Statement>();
  const stmt = (sql: string) => {
    let statement = prepared.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      prepared.set(sql, statement);
    }
    return statement;
  };
  const marks = (ids: string[]) => ids.map(() => '?').join(',');
  let repeatsTable: boolean | undefined;

  return {
    accounts: {
      currentIds: (demo: number, userId: string) =>
        stmt(`SELECT a.id FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.demo=? AND u.demo=? AND ${accountUserSql()} ORDER BY a.id`)
          .all(demo, demo, userId, userId) as {id:string}[],
      personal: (demo: number, userId: string, includeRetired: boolean) => {
        const membership = includeRetired ? accountMembershipSql() : accountUserSql();
        return stmt(`SELECT a.* FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.demo=? AND u.demo=? AND ${membership} ORDER BY a.id`)
          .all(demo, demo, userId, userId) as PersonalAccountRow[];
      },
      publishing: (demo: number, userId: string, groupId: string | null) =>
        stmt(`SELECT a.id,a.name,a.user_id ownerId,u.name ownerName,
    COALESCE(h.is_original,1) isOriginal,COALESCE(h.comment_selection,0) commentSelection,
    a.last_published_at lastPublishedAt,a.rowid registrationOrder
    FROM accounts a JOIN users u ON u.id=a.user_id LEFT JOIN account_habits h ON h.account_id=a.id
    WHERE a.retired_at IS NULL AND a.demo=? AND u.demo=? AND (${publishingScope})
    ORDER BY CASE WHEN ${accountUserSql()} THEN 0 ELSE 1 END,u.name,u.id,a.rowid`)
          .all(demo, demo, userId, userId, groupId, groupId, groupId, userId, userId) as PublishingAccountRow[],
      publishingOne: (id: string, demo: number, userId: string, groupId: string | null) =>
        stmt(`SELECT 1 FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.retired_at IS NULL AND a.id=? AND a.demo=? ${permissionFlags.isolateDemo?'AND u.demo=a.demo ':''}AND (${publishingScope})`)
          .get(id, demo, userId, userId, groupId, groupId, groupId),
      statsAccount: (id: string, demo: number, userId: string) =>
        stmt(`SELECT a.* FROM accounts a JOIN users u ON u.id=a.user_id
    WHERE a.id=? AND a.demo=? AND u.demo=? AND ${accountUserSql()}`)
          .get(id, demo, demo, userId, userId) as StatsAccount | undefined,
      ownerClient: (userId: string, deviceId: string, demo: number) =>
        stmt('SELECT id FROM clients WHERE user_id=? AND device_id=? AND demo=?').get(userId, deviceId, demo) as {id:string} | undefined,
      salesAccount: (id: string, demo: number) =>
        stmt('SELECT * FROM accounts WHERE id=? AND demo=?').get(id, demo) as StatsAccount | undefined,
    },

    capture: {
      preparedOnDevice: (item: Pick<CaptureItem,'id'|'job_id'|'publication_id'|'user_id'|'demo'>, deviceId: string, at: number) =>
        !!stmt(`SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_prepared'
    AND actor_id=? AND demo=? AND created_at<=? AND json_extract(changes_json,'$.itemId')=?
    AND json_extract(changes_json,'$.jobId')=? AND json_extract(changes_json,'$.deviceId')=?`)
          .get(item.publication_id, item.user_id, item.demo, at, item.id, item.job_id, deviceId),
      publications: (ids: string[], demo: number) =>
        stmt(`SELECT p.id,p.description,p.external_id,p.publication_id
    FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id ${permissionFlags.isolateDemo?'AND j.demo=p.demo JOIN videos v ON v.id=p.video_id AND v.demo=p.demo AND v.user_id=j.user_id':''}
    WHERE p.account_id IN (${marks(ids)}) AND p.demo=?`)
          .all(...ids, demo) as Pick<CaptureItem,'id'|'description'|'external_id'|'publication_id'>[],
      evidence: (idsJson: string) =>
        stmt(`SELECT p.*,j.user_id,
    COALESCE((SELECT MIN(e.occurred_at) FROM video_events e WHERE p.repeat_id IS NULL AND e.video_id=p.video_id AND e.type='publishing' AND e.occurred_at>=j.created_at),
      (SELECT MIN(e.occurred_at) FROM video_events e WHERE e.type='publication_result' AND CAST(json_extract(e.payload_json,'$.data.publicationId') AS TEXT)=p.publication_id),
      (SELECT MIN(a.created_at) FROM audit_logs a WHERE a.action='publish_prepared' AND a.target_id=p.publication_id),
      CASE WHEN p.scheduled_at IS NOT NULL THEN j.created_at ELSE NULL END) sent_at
    FROM json_each(?) candidate CROSS JOIN publish_items p ON p.id=candidate.value
    JOIN publish_jobs j ON j.id=p.job_id`).all(idsJson) as CaptureItem[],
      historical: (ids: string[], demo: number) =>
        stmt(`SELECT s.external_id externalId,s.description,s.published_at publishedAt
    FROM account_stat_heads h CROSS JOIN account_stats s ON s.id=h.stat_id
    WHERE h.account_id IN (${marks(ids)}) AND s.demo=? ORDER BY h.account_id,h.external_id`)
          .all(...ids, demo) as CaptureWork[],
      conflicts: (ids: string[], demo: number, externalIdsJson: string) =>
        stmt(`SELECT DISTINCT external_id,video_id FROM account_stats
    WHERE account_id IN (${marks(ids)}) ${permissionFlags.isolateDemo?'AND demo=? ':''}AND external_id IN (SELECT value FROM json_each(?)) AND video_id IS NOT NULL`)
          .all(...ids, ...(permissionFlags.isolateDemo ? [demo] : []), externalIdsJson) as {external_id:string;video_id:string}[],
      platformIdentityTaken: (ids: string[], externalId: string, publicationId: string) => {
        const list = marks(ids);
        return !!stmt(`SELECT 1 FROM publish_items WHERE account_id IN (${list}) AND external_id=? AND publication_id<>?
    UNION ALL SELECT 1 FROM publications WHERE account_id IN (${list}) AND external_id=? AND client_publication_id<>? LIMIT 1`)
          .get(...ids, externalId, publicationId, ...ids, externalId, publicationId);
      },
      item: (publicationId: string) =>
        stmt('SELECT p.*,j.created_at job_created_at FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE p.publication_id=?')
          .get(publicationId) as any,
      publishedReceipt: (publicationId: string) =>
        !!stmt("SELECT 1 FROM publications WHERE client_publication_id=? AND (result='published' OR external_id IS NOT NULL)").get(publicationId),
      absentConfirmed: (publicationId: string) =>
        !!stmt("SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?").get(publicationId),
      noSendEvidence: (publicationId: string, at: number) => {
        const stage = `p.repeat_id IS NULL OR EXISTS(SELECT 1 FROM audit_logs a WHERE a.action='publish_prepared'
    AND a.target_id=p.publication_id AND e.received_at>=a.created_at)`;
        return !stmt(`SELECT 1 FROM publish_items p WHERE p.publication_id=? AND ${noSendEvidenceSql('p','?',stage)}`)
          .get(publicationId, at);
      },
    },

    match: {
      claim: (ids: string[], videoId: string, externalId: string) =>
        stmt(`SELECT 1 FROM account_stats WHERE account_id IN (${marks(ids)}) AND video_id=? AND external_id<>? LIMIT 1`)
          .get(...ids, videoId, externalId),
      direct: (ids: string[], demo: number, publicationId: string) => {
        const list = marks(ids);
        return stmt(`SELECT DISTINCT video_id FROM publications WHERE account_id IN (${list}) AND demo=? AND (client_publication_id=? OR id=?)`)
          .all(...ids, demo, publicationId, publicationId) as {video_id:string}[];
      },
      byWork: (ids: string[], demo: number, externalId: string) => {
        const list = marks(ids);
        return stmt(`SELECT DISTINCT video_id FROM publications WHERE account_id IN (${list}) AND demo=? AND external_id=?`)
          .all(...ids, demo, externalId) as {video_id:string}[];
      },
      byItem: (ids: string[], demo: number, publicationId: string) => {
        const list = marks(ids);
        return stmt(`SELECT DISTINCT video_id FROM publish_items WHERE account_id IN (${list}) AND demo=? AND publication_id=?`)
          .all(...ids, demo, publicationId) as {video_id:string}[];
      },
    },

    review: {
      latestRead: (accountId: string, at: number) =>
        stmt('SELECT result,captured_at FROM account_reads WHERE account_id=? AND captured_at<=? ORDER BY captured_at DESC,rowid DESC LIMIT 1')
          .get(accountId, at) as any,
      authRead: (accountId: string, at: number) =>
        stmt("SELECT result,captured_at FROM account_reads WHERE account_id=? AND captured_at<=? AND result!='failed' ORDER BY captured_at DESC,rowid DESC LIMIT 1")
          .get(accountId, at) as any,
      lastOkAt: (accountId: string, at: number) =>
        stmt("SELECT MAX(captured_at) at FROM account_reads WHERE account_id=? AND captured_at<=? AND result='ok'")
          .get(accountId, at) as any,
      captureChecked: (publicationId: string, itemUpdatedAt: number) =>
        !!stmt("SELECT 1 FROM audit_logs WHERE action='publish_capture_checked' AND target_id=? AND created_at>=? AND json_extract(changes_json,'$.itemUpdatedAt')=? LIMIT 1")
          .get(publicationId, itemUpdatedAt, itemUpdatedAt),
      jobCreatedAt: (jobId: string) =>
        stmt('SELECT created_at FROM publish_jobs WHERE id=?').get(jobId) as any,
      publishingAt: (videoId: string, from: number, to: number) =>
        stmt("SELECT MIN(occurred_at) at FROM video_events WHERE video_id=? AND type='publishing' AND occurred_at>=? AND occurred_at<=?")
          .get(videoId, from, to) as any,
      firstResultAt: (publicationId: string) =>
        stmt("SELECT MIN(occurred_at) at FROM video_events WHERE type='publication_result' AND json_extract(payload_json,'$.data.publicationId')=?")
          .get(publicationId) as any,
      priorAbsent: (publicationId: string) =>
        stmt("SELECT 1 FROM audit_logs WHERE action='publish_absent_confirmed' AND target_id=?").get(publicationId),
      publicationFound: (publicationId: string) =>
        stmt("SELECT 1 FROM publications WHERE client_publication_id=? AND (result IN ('published','scheduled') OR external_id IS NOT NULL)").get(publicationId),
      clientVersion: (userId: string, deviceId: string | null) =>
        stmt('SELECT version FROM clients WHERE user_id=? AND device_id=?').get(userId, deviceId) as any,
      markAbsent: (at: number, id: string) =>
        stmt("UPDATE publish_items SET result='failed',not_started=1,message='已确认视频号上没有，可以重发',updated_at=? WHERE id=?").run(at, id),
      failUncertainPublication: (publicationId: string) =>
        stmt("UPDATE publications SET result='failed' WHERE client_publication_id=? AND result='uncertain'").run(publicationId),
    },

    day: {
      publishedSeats: (accounts: string[], start: number, now: number) =>
        stmt(`SELECT p.video_id,i.repeat_id,p.account_id,p.result,NULL scheduled_at,p.published_at
    FROM publications p INDEXED BY publications_published_boundary
    JOIN videos v ON v.id=p.video_id
    LEFT JOIN publish_items i ON i.publication_id=p.client_publication_id
    WHERE p.result='published' AND p.published_at>=? AND p.published_at<=?
      AND p.account_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL`)
          .all(start, now, JSON.stringify(accounts)) as SeatRow[],
      // 工作台每次读取都按调用准备：workspace.test.ts 以 db.prepare 拦截本语句做计划检查。
      previousPublishedAt: (owner: string, now: number) =>
        db.prepare(`SELECT MAX(p.published_at) FROM videos v INDEXED BY videos_scope
    CROSS JOIN publications p INDEXED BY publications_video_result_time ON p.video_id=v.id
    WHERE v.user_id=? AND p.result='published' AND p.published_at<=?`).pluck().get(owner, now) as number | null,
      facts: (ownerIds: string[], start: number, now: number, end: number, includeFailures: boolean) => {
        const owners = JSON.stringify(ownerIds);
        return stmt(`
    SELECT v.user_id owner,p.video_id,p.repeat_id,p.account_id,p.result,p.scheduled_at,NULL published_at
    FROM publish_items p INDEXED BY publish_items_scheduled_boundary
    JOIN videos v ON v.id=p.video_id
    WHERE p.result IN ('pending','scheduled'${includeFailures?",'failed'":''}) AND p.scheduled_at>=? AND p.scheduled_at<?
      AND v.user_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL
    UNION ALL
    SELECT v.user_id owner,p.video_id,i.repeat_id,p.account_id,p.result,NULL scheduled_at,p.published_at
    FROM publications p INDEXED BY publications_published_boundary JOIN videos v ON v.id=p.video_id
    LEFT JOIN publish_items i ON i.publication_id=p.client_publication_id
    WHERE p.result='published' AND p.published_at>=? AND p.published_at<=?
      AND v.user_id IN (SELECT value FROM json_each(?)) AND v.merged_into_video_id IS NULL
    ${includeFailures?standaloneFailures:''}
  `).all(start, end, owners, start, now, owners, ...(includeFailures ? [start, end, owners] : [])) as (SeatRow & {owner:string})[];
      },
    },

    calendar: {
      users: (demo: number, legacyDemoGroups: boolean) =>
        stmt(`SELECT u.id,u.group_id,g.name group_name FROM users u JOIN groups g ON g.id=u.group_id
    ${legacyDemoGroups ? '' : 'AND g.demo=u.demo'} WHERE u.demo=? ORDER BY u.created_at,u.id`)
          .all(demo) as CalendarUserRow[],
      festivals: () =>
        stmt('SELECT name, kind, rule FROM festivals ORDER BY name, id').all() as {name:string;kind:string;rule:string}[],
      accountLabels: (demo: number, idsJson: string) =>
        stmt(`SELECT a.id,a.name,t.id talentId,t.name talentName FROM accounts a
    LEFT JOIN library_talents t ON t.id=a.talent_id AND t.demo=a.demo
    WHERE a.demo=? AND a.id IN (SELECT value FROM json_each(?))`).all(demo, idsJson) as CalendarAccountLabel[],
    },

    repeats: {
      tableExists: () => {
        if (repeatsTable) return true;
        if (!stmt("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_publish_repeats'").get()) return false;
        repeatsTable = true;
        return true;
      },
      owned: (id: string, userId: string) =>
        stmt(`
    SELECT r.*,p.result,p.not_started,p.job_id FROM workspace_publish_repeats r
    JOIN videos v ON v.id=r.video_id AND v.user_id=r.user_id
    LEFT JOIN publish_items p ON p.rowid=(${lastItem})
    WHERE r.id=? AND r.user_id=? AND v.merged_into_video_id IS NULL AND v.status IN ('ready','published')
  `).get(id, userId) as RepeatRow | undefined,
      saveMetadata: (id: string, metadataJson: string) =>
        stmt('UPDATE workspace_publish_repeats SET metadata_json=? WHERE id=?').run(metadataJson, id),
      list: (userId: string, dayStart: number) =>
        stmt(`
    SELECT r.*, p.account_id, a.name account, p.result, p.not_started, p.message, p.scheduled_at, p.published_at,
      p.description, p.publication_id, p.external_id, p.job_id,
      s.plays,s.likes
    FROM workspace_publish_repeats r JOIN videos v ON v.id=r.video_id AND v.user_id=r.user_id
    LEFT JOIN publish_items p ON p.rowid=(${lastItem})
    LEFT JOIN accounts a ON a.id=p.account_id
    LEFT JOIN account_stats s ON s.rowid=(SELECT s.rowid FROM account_stats s
      WHERE s.account_id=p.account_id AND s.external_id=p.external_id AND s.demo=v.demo ORDER BY s.captured_at DESC LIMIT 1)
    WHERE r.user_id=? AND (r.removed=0 OR p.result IN ('scheduled','published'))
      AND v.merged_into_video_id IS NULL AND v.status IN ('ready','published')
      AND (p.result IS NOT 'published' OR p.published_at>=?)
    ORDER BY r.rowid
  `).all(userId, dayStart) as (RepeatRow & {
          account_id:string|null;account:string|null;message:string|null;scheduled_at:number|null;published_at:number|null;
          description:string|null;publication_id:string|null;external_id:string|null;job_id:string|null;plays:number|null;likes:number|null;
        })[],
    },

    start: {
      attemptAudit: (jobId: string) =>
        stmt("SELECT changes_json FROM audit_logs WHERE target_id=? AND action='publish_attempt_started' LIMIT 1")
          .get(jobId) as {changes_json:string} | undefined,
      jobOwned: (jobId: string, userId: string) =>
        !!stmt('SELECT 1 FROM publish_jobs WHERE id=? AND user_id=?').get(jobId, userId),
      pendingPrepared: (jobId: string) =>
        !!stmt(`SELECT 1 FROM publish_items p JOIN audit_logs a ON a.target_id=p.publication_id
      WHERE p.job_id=? AND p.result='pending' AND a.action='publish_prepared' LIMIT 1`).get(jobId),
      qihaoSession: (jobId: string, sessionId: string) =>
        !!stmt(`SELECT 1 FROM audit_logs WHERE target_id=? AND action='qihao_publish_session'
    AND json_extract(changes_json,'$.sessionId')=?`).get(jobId, sessionId),
      prepared: (publicationId: string) =>
        !!stmt("SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_prepared' LIMIT 1").get(publicationId),
      startedEvent: (videoId: string, since: number) =>
        !!stmt("SELECT 1 FROM video_events WHERE video_id=? AND received_at>=? AND type IN ('queued','publishing','publication_result') LIMIT 1")
          .get(videoId, since),
      receipt: (publicationId: string, videoId: string) =>
        !!stmt(`SELECT 1 FROM publications WHERE client_publication_id=? AND (result IN ('published','scheduled') OR external_id IS NOT NULL)
    UNION ALL SELECT 1 FROM video_events WHERE video_id=? AND type='publication_result' AND json_extract(payload_json,'$.data.publicationId')=? LIMIT 1`)
          .get(publicationId, videoId, publicationId),
      userWorks: (userId: string) =>
        stmt(`SELECT video_id,client_publication_id FROM publications WHERE
        (result IN ('published','scheduled') OR external_id IS NOT NULL) AND video_id IN
        (SELECT p.video_id FROM publish_jobs j CROSS JOIN publish_items p ON p.job_id=j.id WHERE j.user_id=?)`)
          .all(userId) as {video_id:string;client_publication_id:string|null}[],
      legacyClients: (userId: string, from: number, until: number) =>
        stmt('SELECT id,version,last_seen_at FROM clients WHERE user_id=? AND last_seen_at>=? AND last_seen_at<=?')
          .all(userId, from, until) as {id:string;version:string|null;last_seen_at:number}[],
      legacySessions: (userId: string, from: number, until: number) =>
        stmt(`SELECT c.id client_id,c.version,c.last_seen_at FROM sessions s LEFT JOIN clients c ON c.user_id=s.user_id AND c.device_id=s.device_id
        WHERE s.user_id=? AND s.kind='token' AND s.last_seen_at>=? AND s.last_seen_at<=?`)
          .all(userId, from, until) as {client_id:string|null;version:string|null;last_seen_at:number|null}[],
      heartbeats: (userId: string, from: number, until: number) =>
        stmt("SELECT client_id,received_at,json_extract(payload_json,'$.data.clientVersion') version FROM video_events WHERE user_id=? AND type='heartbeat' AND received_at>=? AND received_at<=? ORDER BY received_at DESC,rowid DESC")
          .all(userId, from, until) as {client_id:string|null;received_at:number;version:string|null}[],
      // 工作台轮询按「每人每分钟最多查一次」计数，测试以 db.prepare 观测，这里保持按调用准备。
      recoveryCandidates: (userId: string, before: number) =>
        db.prepare(`
      SELECT p.id,p.job_id,p.publication_id,p.video_id,p.external_id,p.result,p.repeat_id,j.created_at job_created_at
      FROM publish_jobs j CROSS JOIN publish_items p ON p.job_id=j.id
      WHERE j.user_id=? AND ((j.created_at<? AND p.result='pending') OR (p.result='uncertain' AND p.not_started=0)) AND p.external_id IS NULL
    `).all(userId, before) as RecoveryRow[],
      recoveryGuarded: (publicationId: string) =>
        !!stmt("SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_recovery_needs_review' LIMIT 1").get(publicationId),
      releaseItem: (message: string, at: number, id: string, result: string) =>
        stmt("UPDATE publish_items SET result='failed',not_started=1,message=?,updated_at=? WHERE id=? AND result=? AND external_id IS NULL")
          .run(message, at, id, result),
      clientVersion: (userId: string, deviceId: string) =>
        (stmt('SELECT version FROM clients WHERE user_id=? AND device_id=?').get(userId, deviceId) as {version:string|null} | undefined)?.version ?? null,
      introObject: (userId: string, jobId: string, itemId: string, recheckId: string | null, deviceId: string) =>
        stmt(`SELECT i.* FROM publish_items p
    JOIN publish_jobs j ON j.id=p.job_id JOIN intros i ON i.id=p.intro_id AND i.demo=j.demo
    WHERE j.user_id=? AND p.job_id=? AND p.id=? AND p.result='pending'
      AND i.ready_at IS NOT NULL AND i.deleted_at IS NULL AND i.purged_at IS NULL
      AND (? IS NULL OR (i.id=? AND EXISTS (SELECT 1 FROM audit_logs a
        WHERE a.target_id=p.publication_id AND a.action='publish_prepared' AND json_extract(a.changes_json,'$.deviceId')=?)))`)
          .get(userId, jobId, itemId, recheckId, recheckId, deviceId),
      publishItem: (userId: string, jobId: string, itemId: string) =>
        stmt('SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.job_id=? AND p.id=?')
          .get(userId, jobId, itemId) as any,
      qihaoEnabled: (slotId: string, day: number, userId: string) =>
        stmt(`SELECT 1 FROM qihao_slots s JOIN qihao_accounts q ON q.account_id=s.account_id
        JOIN accounts a ON a.id=s.account_id AND a.retired_at IS NULL
        WHERE s.id=? AND s.day=? AND s.status='planned' AND q.enabled=1 AND q.auto_publish=1
          AND q.group_id=s.group_id AND q.talent_id=s.talent_id AND a.group_id=s.group_id AND a.talent_id=s.talent_id AND a.user_id=?`)
          .get(slotId, day, userId),
      preparedRecord: (publicationId: string) =>
        stmt("SELECT changes_json FROM audit_logs WHERE action='publish_prepared' AND target_id=? LIMIT 1")
          .get(publicationId) as {changes_json:string} | undefined,
      recheckItem: (userId: string, jobId: string, itemId: string, deviceId: string) =>
        stmt(`SELECT p.* FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
      JOIN audit_logs a ON a.target_id=p.publication_id AND a.action='publish_prepared'
      WHERE j.user_id=? AND p.job_id=? AND p.id=? AND json_extract(a.changes_json,'$.deviceId')=?`)
          .get(userId, jobId, itemId, deviceId) as any,
      recoveryItem: (jobId: string, publicationId: string) =>
        stmt(`SELECT p.*,j.created_at job_created_at FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
      WHERE p.job_id=? AND p.publication_id=?`).get(jobId, publicationId) as any,
      priorRecovery: (publicationId: string, attemptId: string) =>
        !!stmt(`SELECT 1 FROM audit_logs WHERE target_id=? AND action='publish_unstarted_recovered'
      AND json_extract(changes_json,'$.attemptId')=? LIMIT 1`).get(publicationId, attemptId),
      pendingItem: (userId: string, publicationId: string) =>
        stmt("SELECT p.*,j.created_at job_created_at FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id WHERE j.user_id=? AND p.publication_id=? AND p.result='pending'")
          .get(userId, publicationId) as any,
      markUncertain: (reason: string, at: number, publicationId: string) =>
        stmt("UPDATE publish_items SET result='uncertain',message=?,not_started=0,updated_at=? WHERE publication_id=? AND result='pending'")
          .run(reason, at, publicationId),
      markFailed: (message: string, at: number, publicationId: string) =>
        stmt("UPDATE publish_items SET result='failed',message=?,not_started=1,updated_at=? WHERE publication_id=? AND result='pending'")
          .run(message, at, publicationId),
      failItem: (message: string, at: number, itemId: string) =>
        stmt("UPDATE publish_items SET result='failed',not_started=1,message=?,updated_at=? WHERE id=? AND result='pending'")
          .run(message, at, itemId),
      failIntro: (code: string, message: string, at: number, itemId: string) =>
        stmt("UPDATE publish_items SET result='failed',not_started=1,intro_error_code=?,message=?,updated_at=? WHERE id=? AND result='pending'")
          .run(code, message, at, itemId),
    },

    mobile: {
      user: (userId: string, demo: number) =>
        stmt("SELECT * FROM users WHERE id=? AND demo=? AND status='active' AND must_change_password=0")
          .get(userId, demo),
      groups: (demo: number) =>
        stmt('SELECT id,name FROM groups WHERE demo=? ORDER BY id').all(demo),
      sheet: (demo: number, userId: string, groupId: string, id: string) =>
        stmt(mobileSheetsSql + ' AND id=?').get(demo, userId, groupId, id) as MobileSheetRow | undefined,
      draftSheet: (demo: number, userId: string, groupId: string) =>
        stmt(mobileSheetsSql + " AND status='draft'").get(demo, userId, groupId) as MobileSheetRow | undefined,
      pendingSheets: (demo: number, userId: string, groupId: string) =>
        stmt(mobileSheetsSql + " AND status='pending' ORDER BY confirmed_at DESC,id LIMIT 20")
          .all(demo, userId, groupId) as MobileSheetRow[],
      items: (demo: number, sheetId: string) =>
        stmt('SELECT * FROM mobile_publish_sheet_items WHERE demo=? AND sheet_id=? ORDER BY position')
          .all(demo, sheetId) as MobileItemRow[],
      clips: (demo: number, groupId: string, staff: number, userId: string, limit: number) =>
        stmt(mobileClipsSql + ' ORDER BY r.decided_at DESC,r.id LIMIT ?')
          .all(demo, groupId, staff, userId, limit) as MobileClipRow[],
      clip: (demo: number, groupId: string, staff: number, userId: string, id: string) =>
        stmt(mobileClipsSql + ' AND r.id=?').get(demo, groupId, staff, userId, id) as MobileClipRow | undefined,
      previousTask: (demo: number, groupId: string, taskId: string) =>
        stmt(`SELECT p.old_task_id task, (SELECT count(*) FROM workflow_cloud_reviews v WHERE v.demo=p.demo AND v.group_id=p.group_id AND v.task_id=p.old_task_id) n
     FROM workflow_cloud_replacements p WHERE p.demo=? AND p.group_id=? AND p.new_task_id=?`)
          .get(demo, groupId, taskId) as {task:string;n:number} | undefined,
      accounts: (demo: number, groupId: string) =>
        stmt(`SELECT a.id,a.name,o.name talent,g.name "group",NULL online,0 today FROM accounts a
     JOIN users o ON o.id=a.user_id AND o.demo=a.demo AND o.group_id=a.group_id AND o.status='active'
     JOIN groups g ON g.id=a.group_id AND g.demo=a.demo
     WHERE a.demo=? AND a.group_id=? AND a.retired_at IS NULL ORDER BY a.name,a.id`)
          .all(demo, groupId) as any[],
      mobileSlots: (demo: number, accountId: string, from: number, to: number) =>
        stmt('SELECT count(*)' + mobileFrom + mobileRange).pluck().get(demo, accountId, from, to),
      desktopSlots: (demo: number, accountId: string, from: number, to: number) =>
        stmt(`SELECT count(*) FROM publish_items i JOIN publish_jobs j ON j.id=i.job_id AND j.demo=i.demo
     WHERE i.demo=? AND i.account_id=? AND i.result IN ('pending','scheduled')` + mobileRange)
          .pluck().get(demo, accountId, from, to),
      duplicateItem: (demo: number, accountId: string, reviewId: string) =>
        stmt('SELECT 1' + mobileFrom + ' AND i.review_id=? LIMIT 1').get(demo, accountId, reviewId),
      products: (demo: number, userId: string) =>
        stmt('SELECT product_name name,url link FROM product_links WHERE demo=? AND user_id=? ORDER BY last_success_at DESC,added_at DESC LIMIT 12')
          .all(demo, userId) as {name:string;link:string}[],
      insertSheet: (id: string, demo: number, userId: string, groupId: string, at: number) =>
        stmt("INSERT INTO mobile_publish_sheets(id,demo,user_id,group_id,status,version,created_at,updated_at) VALUES(?,?,?,?,'draft',1,?,?)")
          .run(id, demo, userId, groupId, at, at),
      bumpSheet: (at: number, id: string) =>
        stmt('UPDATE mobile_publish_sheets SET version=version+1,updated_at=? WHERE id=?').run(at, id),
      clearItems: (id: string, demo: number) =>
        stmt('DELETE FROM mobile_publish_sheet_items WHERE sheet_id=? AND demo=?').run(id, demo),
      insertItem: (values: readonly unknown[]) =>
        stmt('INSERT INTO mobile_publish_sheet_items(sheet_id,demo,position,review_id,account_id,scheduled_at,fields_json) VALUES(?,?,?,?,?,?,?)')
          .run(...(values as never[])),
      confirmSheet: (at: number, id: string) =>
        stmt("UPDATE mobile_publish_sheets SET status='pending',confirmed_at=?,updated_at=? WHERE id=?").run(at, at, id),
      cancelSheet: (at: number, id: string) =>
        stmt("UPDATE mobile_publish_sheets SET status='cancelled',updated_at=? WHERE id=?").run(at, id),
    },
  };
}

type RecoveryRow = {
  id:string;job_id:string;publication_id:string;video_id:string;job_created_at:number;
  external_id:string|null;result:string;repeat_id:string|null;
};

export type PublishRepository = ReturnType<typeof createPublishRepository>;