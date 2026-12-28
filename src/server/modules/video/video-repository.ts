import type {Statement} from 'better-sqlite3';
import {accountMembershipSql,accountUserSql} from '../../auth/account-identity.js';
import type {UserRow} from '../../auth/auth.js';
import {isolatedParams,isolatedSql} from '../../auth/permission-flags.js';
import type {LedgerDatabase} from '../../db.js';
import {selectCurrentAccountStatReadHeads} from '../../utils/account-stat-read-heads.js';
import {statCaptureDay,statDayAtRowid} from '../../utils/account-stat-days.js';
import {latestStatsFrom} from '../../utils/latest-stats.js';
import {adTables} from '../ads/ads-ad-tables.js';

export type StatRow = {
  id:string;account_id:string;external_id:string;video_id:string|null;description:string;duration:number|null;
  published_at:number;plays:number;likes:number;shares:number;comments:number;captured_at:number;
  yesterday_plays:number|null;extra_json:string;copy:string|null;video_product:string|null;cover_path:string|null;
  video_owner:string|null;filename?:string;source_json?:string;product_confirmed?:number;work_flags?:string|null;
};
export type AccountRow = {
  id:string;name:string;user_id:string;group_id:string;userIds?:string[];talent_id?:string|null;
  retired_at?:number|null;registered_at?:number|null;
};
export type VideoReadRow = {
  account_id:string;captured_at:number;result:'ok'|'scan_required'|'not_logged_here'|'failed';
  works:number;fans:number|null;source:string;
};
export type VideoDailyRow = {
  account_id:string;external_id:string;day:number;captured_at:number;plays:number;shares:number;
  yesterday_plays:number|null;published_at:number;reported_at:number|null;
};
export type TalentRow = {id:string;name:string;thumb_key:string|null;avatar_key:string|null};

const latestWorkFlag = (account:string,work:string) => `SELECT raw_flags_json FROM account_work_flags
  WHERE account_id=${account} AND external_id=${work} AND captured_at<=? ORDER BY captured_at DESC LIMIT 1`;
// A carry uses the preceding explicit value on this Beijing day. Its upload
// time cannot decide which registration observed the work more recently.
const withReportTime = (latest:string) => `WITH latest AS (${latest}) SELECT latest.*,
  CASE WHEN yesterday_plays_origin='carried' THEN (
    SELECT MAX(s.captured_at) FROM account_stats s
    WHERE s.account_id=latest.account_id AND s.external_id=latest.external_id
      AND s.captured_at>=latest.day AND s.captured_at<=latest.captured_at
      AND s.yesterday_plays_origin='explicit' AND s.yesterday_plays=latest.yesterday_plays
  ) ELSE captured_at END reported_at FROM latest`;
const marks = (ids:readonly string[]) => ids.map(()=>'?').join(',');

/**
 * 视频域仓储：只做 SQL 与语句准备。
 * 固定语句按库准备一次（memo，惰性到首次用到：迁移夹具与部分请求只在特定库版本/参数下才会碰到对应表，
 * 装配期无条件准备会让老库直接报 no such table）。
 * 以参数拼出的语句（IN 列表长度、批次值表、开关分支）仍按调用准备：这些语句形状随请求变化，
 * 现有调用方（含性能与查询计划用例）依赖“每次调用即准备”的语义。
 */
export function createVideoRepository(db:LedgerDatabase) {
  const memo=<T extends Statement>(make:()=>T)=>{let statement:T|undefined;return()=>(statement??=make());};

  /* ---------- 起量标准 ---------- */
  const settingRow=memo(()=>db.prepare('SELECT value_json FROM settings WHERE key=?'));
  const saveSetting=memo(()=>db.prepare('INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at'));

  /* ---------- 数据页：人、号、作品 ---------- */
  const accountOwner=memo(()=>db.prepare('SELECT u.* FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=?'));
  // 小组长的“我带的组”按号的当前使用人（负责人或共用人）算片子。
  const accountReaders=memo(()=>db.prepare(`SELECT u.* FROM users u WHERE u.id IN (
    SELECT a.user_id FROM accounts a WHERE a.id=? AND a.retired_at IS NULL
    UNION SELECT au.user_id FROM account_users au JOIN accounts a ON a.id=au.account_id WHERE a.id=? AND a.retired_at IS NULL)`));
  const linkedCoverReads=memo(()=>db.prepare(`SELECT DISTINCT s.account_id FROM account_stats s JOIN videos v ON v.id=s.video_id
    WHERE s.video_id=? AND v.demo=? AND v.cover_path=? AND s.captured_at<=? AND s.published_at BETWEEN ? AND ?`));
  const demoUsers=memo(()=>db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.demo=? ORDER BY u.created_at,u.id'));
  const groupRow=memo(()=>db.prepare('SELECT 1 FROM groups WHERE id=? AND demo=?'));
  const demoAccounts=memo(()=>db.prepare('SELECT * FROM accounts WHERE demo=? ORDER BY id'));
  const talentAccounts=memo(()=>db.prepare('SELECT * FROM accounts WHERE demo=? AND talent_id=? ORDER BY id'));
  const allAccounts=memo(()=>db.prepare('SELECT * FROM accounts ORDER BY id'));
  const workFlag=memo(()=>db.prepare(latestWorkFlag('?','?')).pluck());
  const talentRow=memo(()=>db.prepare('SELECT t.id,t.name,o.thumb_key,o.avatar_key FROM library_talents t LEFT JOIN library_outfits o ON o.id=t.default_outfit_id AND o.deleted_at IS NULL WHERE t.id=? AND t.demo=? AND t.deleted_at IS NULL'));
  const talentsOfDemo=memo(()=>db.prepare('SELECT t.id,t.name,o.thumb_key,o.avatar_key FROM library_talents t LEFT JOIN library_outfits o ON o.id=t.default_outfit_id AND o.deleted_at IS NULL WHERE t.demo=? AND t.deleted_at IS NULL'));
  const scopeAccountIds=memo(()=>db.prepare(`SELECT a.id FROM accounts a WHERE a.user_id IN (SELECT value FROM json_each(?))
      OR EXISTS(SELECT 1 FROM account_users au WHERE au.account_id=a.id AND au.user_id IN (SELECT value FROM json_each(?)))`).pluck());
  const videoOwner=memo(()=>db.prepare('SELECT user_id FROM videos WHERE id=?').pluck());
  const assignmentExists=memo(()=>db.prepare('SELECT 1 FROM assignments WHERE video_id=? AND assignee_id=? LIMIT 1'));

  const statFields=(details:boolean)=>details?`s.id,s.account_id,s.external_id,s.video_id,
        CASE WHEN s.published_at>=@displaySince THEN s.description ELSE '' END description,
        s.duration,s.published_at,s.plays,s.likes,s.shares,s.comments,s.captured_at,s.yesterday_plays,
        CASE WHEN s.published_at>=@displaySince THEN s.extra_json ELSE '{}' END extra_json,
        v.copy,v.product video_product,v.cover_path,v.user_id video_owner,n.filename,n.source_json,n.product_confirmed,
        CASE WHEN s.published_at>=@displaySince THEN (${latestWorkFlag('s.account_id','s.external_id')}) END work_flags`
    :"s.id,s.account_id,s.external_id,s.published_at,s.captured_at,s.plays,s.yesterday_plays,s.shares,s.video_id,'' description,0 duration,0 likes,0 comments,'{}' extra_json,NULL copy,NULL video_product,NULL cover_path,NULL video_owner";
  const statJoins=' LEFT JOIN videos v ON s.published_at>=@displaySince AND v.id=s.video_id'
    +' LEFT JOIN source_files n ON s.published_at>=@displaySince AND n.video_id=s.video_id';

  /* ---------- 预览 / 分享 / 封面 / 补传 / 读数分批 ---------- */
  const previewByVideo=memo(()=>db.prepare('SELECT object_key FROM video_previews WHERE video_id=?'));
  // Backfill preserves the folder video's immutable history and stored objects.
  // Follow only active merges so undo immediately restores the former lookup.
  const previewByMergedVideo=memo(()=>db.prepare(`SELECT p.object_key FROM folder_original_merges m
    JOIN video_previews p ON p.video_id=m.folder_video_id
    WHERE m.original_video_id=? AND m.undone_at IS NULL`));
  const previewByWork=memo(()=>db.prepare('SELECT object_key FROM video_previews WHERE account_id=? AND external_id=?'));
  const lastStat=memo(()=>db.prepare('SELECT video_id,published_at FROM account_stats WHERE account_id=? AND external_id=? AND demo=? AND captured_at<=? ORDER BY captured_at DESC LIMIT 1'));
  const shareLink=memo(()=>db.prepare('SELECT share_url FROM video_share_links WHERE account_id=? AND external_id=?'));
  const shareUrlOf=memo(()=>db.prepare('SELECT share_url FROM video_share_links WHERE account_id=? AND external_id=?').pluck());
  const publication=memo(()=>db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('published','scheduled') LIMIT 1"));
  const requestPreview=memo(()=>db.prepare('INSERT INTO video_preview_requests(account_id,external_id,day,requested_by,requested_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING'));
  const previewTargets=memo(()=>db.prepare('SELECT DISTINCT account_id accountId,external_id externalId FROM account_stats WHERE video_id=?'));
  const attemptUpsert=memo(()=>db.prepare(`INSERT INTO video_media_attempts VALUES(?,?,?,?,?) ON CONFLICT(account_id,external_id,kind)
        DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at WHERE excluded.updated_at>=video_media_attempts.updated_at`));
  const insertPreview=memo(()=>db.prepare('INSERT INTO video_previews(video_id,account_id,external_id,object_key,bytes,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING'));
  const deletePreviewAttempt=memo(()=>db.prepare("DELETE FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind='preview'"));
  const deletePreviewVideoAttempt=memo(()=>db.prepare(`DELETE FROM video_media_attempts WHERE kind='preview' AND EXISTS(SELECT 1 FROM account_stats s
      WHERE s.account_id=video_media_attempts.account_id AND s.external_id=video_media_attempts.external_id AND s.video_id=?)`));
  const deleteShareAttempt=memo(()=>db.prepare("DELETE FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind='share'"));
  const attemptState=memo(()=>db.prepare('SELECT state FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind=?'));
  const lastReadResult=memo(()=>db.prepare("SELECT result FROM account_reads WHERE account_id=? AND source IN ('morning','manual') ORDER BY captured_at DESC LIMIT 1"));
  const previewReceipt=memo(()=>db.prepare("SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=? AND user_id=? AND demo=? AND result='ok' AND source IN ('morning','manual')"));
  const shareReceipt=memo(()=>db.prepare("SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=? AND user_id=? AND demo=? AND result='ok' AND source IN ('manual','morning')"));
  const workRead=memo(()=>db.prepare(`SELECT 1 FROM account_stats
      WHERE account_id=? AND external_id=? AND captured_at=? AND demo=? AND published_at BETWEEN ? AND ?`));
  const insertShareLink=memo(()=>db.prepare(`INSERT INTO video_share_links(account_id,external_id,share_url,fetched_at)
      VALUES(?,?,?,?) ON CONFLICT(account_id,external_id) DO NOTHING`));
  const coverRow=memo(()=>db.prepare('SELECT filename FROM stats_covers WHERE account_id=? AND external_id=?'));
  const insertCover=memo(()=>db.prepare('INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES (?,?,?,?,?)'));
  const backfillAccount=memo(()=>db.prepare('SELECT id,name,user_id,group_id FROM accounts WHERE id=?'));
  const previousPlays=memo(()=>db.prepare('SELECT yesterday_plays FROM account_stats WHERE account_id=? AND external_id=? AND captured_at<? AND yesterday_plays IS NOT NULL ORDER BY captured_at DESC LIMIT 1'));
  const previewDemand=memo(()=>db.prepare('SELECT external_id,MIN(requested_at) at FROM video_preview_requests WHERE account_id=? GROUP BY external_id'));
  const publishedItems=memo(()=>db.prepare("SELECT external_id,video_id FROM publish_items WHERE account_id=? AND result IN ('published','scheduled')"));
  const uploadRow=memo(()=>db.prepare('SELECT user_id,receipt_json,state FROM video_read_uploads WHERE account_id=? AND captured_at=?'));
  const failUpload=memo(()=>db.prepare("UPDATE video_read_uploads SET state='failed' WHERE account_id=? AND captured_at=?"));
  const clearBatches=memo(()=>db.prepare('DELETE FROM video_read_upload_batches WHERE account_id=? AND captured_at=?'));
  const insertUpload=memo(()=>db.prepare("INSERT INTO video_read_uploads VALUES(?,?,?,?,'pending')"));
  const uploadBatch=memo(()=>db.prepare('SELECT sha256,items_json FROM video_read_upload_batches WHERE account_id=? AND captured_at=? AND batch_index=?'));
  const insertBatch=memo(()=>db.prepare('INSERT INTO video_read_upload_batches VALUES(?,?,?,?,?)'));
  const uploadBatches=memo(()=>db.prepare('SELECT items_json FROM video_read_upload_batches WHERE account_id=? AND captured_at=? ORDER BY batch_index'));
  const completeUpload=memo(()=>db.prepare("UPDATE video_read_uploads SET state='complete' WHERE account_id=? AND captured_at=?"));
  const clearBatchItems=memo(()=>db.prepare('UPDATE video_read_upload_batches SET items_json=NULL WHERE account_id=? AND captured_at=?'));

  /* ---------- 历史缓存（TEMP 脏标记） ---------- */
  let dirtyTracking=false;
  const ensureDirtyTracking=()=>{
    if(dirtyTracking)return;
    const oldDay=statCaptureDay('OLD.captured_at'),newDay=statCaptureDay('NEW.captured_at');
    db.exec(`CREATE TEMP TABLE video_history_dirty(account_id TEXT,external_id TEXT,day INTEGER,PRIMARY KEY(account_id,external_id,day)) WITHOUT ROWID;
      CREATE TEMP TRIGGER video_history_replace BEFORE INSERT ON main.account_stats BEGIN INSERT INTO video_history_dirty
        SELECT account_id,external_id,${statCaptureDay('captured_at')} FROM account_stats WHERE id=NEW.id ON CONFLICT DO NOTHING; END;
      CREATE TEMP TRIGGER video_history_insert AFTER INSERT ON main.account_stats BEGIN INSERT INTO video_history_dirty VALUES(NEW.account_id,NEW.external_id,${newDay}) ON CONFLICT DO NOTHING; END;
      CREATE TEMP TRIGGER video_history_delete AFTER DELETE ON main.account_stats BEGIN INSERT INTO video_history_dirty VALUES(OLD.account_id,OLD.external_id,${oldDay}) ON CONFLICT DO NOTHING; END;
      CREATE TEMP TRIGGER video_history_update AFTER UPDATE ON main.account_stats BEGIN INSERT INTO video_history_dirty VALUES(OLD.account_id,OLD.external_id,${oldDay}) ON CONFLICT DO NOTHING; INSERT INTO video_history_dirty VALUES(NEW.account_id,NEW.external_id,${newDay}) ON CONFLICT DO NOTHING; END;`);
    dirtyTracking=true;
  };
  const dirtyCheck=memo(()=>db.prepare('SELECT 1 FROM video_history_dirty LIMIT 1'));
  const nextCapture=memo(()=>db.prepare('SELECT MIN(captured_at) at FROM account_stats WHERE captured_at>?'));
  const historyAccountIds=memo(()=>db.prepare('SELECT DISTINCT account_id FROM account_stats'));

  return {
    settings:{
      value:(key:string)=>settingRow().get(key) as {value_json:string}|undefined,
      save:(key:string,json:string,at:number)=>{saveSetting().run(key,json,at);},
    },
    data:{
      demoUsers:(demo:number)=>demoUsers().all(demo) as UserRow[],
      groupExists:(groupId:string,demo:number)=>!!groupRow().get(groupId,demo),
      accountOwner:(id:string)=>accountOwner().get(id) as UserRow|undefined,
      accountReaders:(id:string)=>accountReaders().all(id,id) as UserRow[],
      linkedCoverReads:(videoId:string,demo:number,coverPath:string,now:number,from:number,to:number)=>
        linkedCoverReads().all(videoId,demo,coverPath,now,from,to) as {account_id:string}[],
      demoAccounts:(demo:number)=>demoAccounts().all(demo) as AccountRow[],
      talentAccounts:(demo:number,talentId:string)=>talentAccounts().all(demo,talentId) as AccountRow[],
      allAccounts:()=>allAccounts().all() as AccountRow[],
      /** 非明细行：每个号只取当前读数头，参数是个号列表。 */
      latestRows:(ids:string[],now:number)=>
        db.prepare('SELECT '+statFields(false)+' '+latestStatsFrom(ids.length)).all(...ids,now) as StatRow[],
      /**
       * 一个号当前展示的作品行：缓存可能比读者看到的 30 天窗口多几行；
       * 遇到读者时钟之前的头记录时退回历史表。语句在一次计算内复用（与改造前一致）。
       */
      statRowReader:(input:{details:boolean;displaySince:number;preserveOldDetails:boolean;now:number})=>{
        const cutoff={displaySince:input.preserveOldDetails?Number.MIN_SAFE_INTEGER:input.displaySince};
        let readCurrent:Statement|undefined,readHistory:Statement|undefined,future:Statement|undefined;
        return (accountId:string)=>{
          future??=db.prepare<[string,number]>('SELECT 1 FROM account_stat_heads WHERE account_id=? AND captured_at>? LIMIT 1');
          if(future.get(accountId,input.now))
            return (readHistory??=db.prepare('SELECT '+statFields(input.details)+' '+latestStatsFrom(1)+statJoins+' ORDER BY l.external_id'))
              .all(cutoff,input.now,accountId,input.now) as StatRow[];
          return (readCurrent??=db.prepare(selectCurrentAccountStatReadHeads(statFields(input.details),statJoins)))
            .all(cutoff,input.now,accountId) as StatRow[];
        };
      },
      workFlag:(accountId:string,externalId:string,now:number)=>workFlag().get(accountId,externalId,now) as string|undefined,
      readUploads:(ids:string[],now:number)=>db.prepare(`SELECT r.account_id,r.captured_at capturedAt,r.state FROM video_read_uploads r JOIN accounts a ON a.id=r.account_id
      WHERE r.account_id IN (${marks(ids)}) AND r.captured_at<=? AND r.state<>'complete'
        AND ${accountUserSql('a','r.user_id')} ORDER BY r.captured_at`)
        .all(...ids,now) as {account_id:string;capturedAt:number;state:'pending'|'failed'}[],
      baselineRows:(batch:{account:string;external:string;day:number}[])=>db.prepare(`WITH candidates(account_id,external_id,day) AS (VALUES ${batch.map(()=>'(?,?,?)').join(',')})
      SELECT c.account_id,d.yesterday_plays FROM candidates c CROSS JOIN account_stat_days d
        ON d.account_id=c.account_id AND d.day=c.day AND d.external_id=c.external_id`)
        .all(...batch.flatMap(row=>[row.account,row.external,row.day])) as {account_id:string;yesterday_plays:number|null}[],
      statCovers:(ids:string[])=>db.prepare('SELECT account_id,external_id,filename FROM stats_covers WHERE account_id IN ('+marks(ids)+')')
        .all(...ids) as {account_id:string;external_id:string;filename:string}[],
      usersByIds:(ids:string[])=>db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.id IN ('+marks(ids)+')')
        .all(...ids) as UserRow[],
      rankingDisplay:(chosen:{accountId:string;externalId:string;capturedAt:number}[])=>db.prepare(`WITH chosen(account_id,external_id,captured_at) AS (VALUES ${chosen.map(()=>'(?,?,?)').join(',')})
      SELECT s.account_id,s.external_id,s.video_id,s.description,v.copy,v.product video_product,v.cover_path,n.filename,n.source_json,n.product_confirmed,c.filename stats_cover
      FROM chosen c0 JOIN account_stats s USING(account_id,external_id,captured_at)
      LEFT JOIN videos v ON v.id=s.video_id LEFT JOIN source_files n ON n.video_id=s.video_id
      LEFT JOIN stats_covers c USING(account_id,external_id)`)
        .all(...chosen.flatMap(film=>[film.accountId,film.externalId,film.capturedAt])) as (StatRow&{stats_cover:string|null})[],
      talentRow:(id:string,demo:number)=>talentRow().get(id,demo) as TalentRow|undefined,
      talentsOfDemo:(demo:number)=>talentsOfDemo().all(demo) as TalentRow[],
      scopeAccountIds:(idsJson:string)=>scopeAccountIds().all(idsJson,idsJson) as string[],
      videoOwner:(videoId:string)=>videoOwner().get(videoId) as string|undefined,
      assignmentExists:(videoId:string,userId:string)=>!!assignmentExists().get(videoId,userId),
      rewriteSource:(input:{videoId:string;demo:number;assigned:boolean;board:boolean;accountIds?:string[];memberUserId:string;now:number})=>{
        const filter=input.board?'1=1':input.accountIds?'a.id IN ('+input.accountIds.map(()=>'?').join(',')+')':accountMembershipSql();
        const row=db.prepare(`SELECT v.id,v.user_id,v.copy,v.product,v.cover_path,v.duration,s.shares,a.name account,u.name person,u.group_id,g.name group_name
    FROM videos v JOIN users u ON u.id=v.user_id JOIN account_stats s ON s.video_id=v.id JOIN accounts a ON a.id=s.account_id JOIN groups g ON g.id=u.group_id
    WHERE v.id=? AND v.demo=? AND v.copy<>'' ${input.assigned?'':'AND '+filter+' AND s.published_at>=? AND s.published_at<=?'} ORDER BY s.captured_at DESC,s.id DESC LIMIT 1`)
          .get(input.videoId,input.demo,...(input.assigned?[]:[...(input.board?[]:input.accountIds??[input.memberUserId,input.memberUserId]),input.now-30*86400000,input.now]));
        return row as Record<string,any>|undefined;
      },
    },
    names:{
      sourceFiles:(ids:string[])=>db.prepare(`SELECT video_id,filename,product_confirmed,source_json FROM source_files WHERE video_id IN (${marks(ids)})`)
        .all(...ids) as {video_id:string;filename:string;product_confirmed:number|null;source_json:string|null}[],
    },
    history:{
      ensureDirtyTracking,
      reads:(ids:string[],now:number,first:number|undefined)=>db.prepare(`SELECT account_id,captured_at,result,works,fans,source FROM account_reads
    WHERE account_id IN (SELECT value FROM json_each(?)) AND captured_at<=?${first===undefined?'':' AND captured_at>=?'} ORDER BY captured_at,id`)
        .all(JSON.stringify(ids),now,...(first===undefined?[]:[first])) as VideoReadRow[],
      /** 一次计算里同一个 COUNT 语句复用（与改造前的 videoBatchSize 一致）。 */
      batchSizer:()=>{
        const statement=db.prepare('SELECT COUNT(*) FROM account_stats WHERE account_id=? AND captured_at=?').pluck();
        return (accountId:string,capturedAt:number)=>Number(statement.get(accountId,capturedAt));
      },
      accountIds:()=>historyAccountIds().all() as {account_id:string}[],
      hasDirty:()=>!!dirtyCheck().get(),
      clearDirty:()=>{db.exec('DELETE FROM video_history_dirty');},
      dirtyRows:(now:number,start:number,day:number)=>db.prepare(withReportTime(`SELECT d.account_id,d.external_id,d.day,s.captured_at,s.plays,s.shares,s.yesterday_plays,s.published_at,s.yesterday_plays_origin
      FROM video_history_dirty d LEFT JOIN account_stats s ON s.rowid=(
        SELECT rowid FROM account_stats WHERE account_id=d.account_id AND external_id=d.external_id
          AND captured_at>=d.day AND captured_at<d.day+86400000 AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)
      WHERE d.day>=? AND d.day<=?`))
        .all(now,start,day) as (Omit<VideoDailyRow,'captured_at'>&{captured_at:number|null})[],
      dayRows:(input:{accounts:string;firstDay:number;day:number;start:number;now:number})=>{
        const values=['captured_at','plays','shares','yesterday_plays','published_at','yesterday_plays_origin'].map(column=>
          `CASE WHEN d.captured_at<=@now THEN d.${column} ELSE s.${column} END ${column}`).join(',');
        return db.prepare(withReportTime(`SELECT d.account_id,d.external_id,d.day,${values}
      FROM account_stat_days d LEFT JOIN account_stats s
        ON s.rowid=CASE WHEN d.captured_at>@now THEN (${statDayAtRowid('d','@start','@now')}) END
      WHERE d.account_id IN (SELECT value FROM json_each(@accounts))
        AND d.day>=@firstDay AND d.day<=@day AND d.captured_at>=@start
        AND (d.captured_at<=@now OR s.rowid IS NOT NULL)
      ORDER BY d.account_id,d.day,d.external_id`))
          .all(input) as VideoDailyRow[];
      },
      nextCapture:(now:number)=>(nextCapture().get(now) as {at:number|null}).at,
    },
    backfill:{
      account:(id:string)=>backfillAccount().get(id) as {id:string;name:string;user_id:string;group_id:string}|undefined,
      previousPlays:(accountId:string,externalId:string,since:number)=>
        previousPlays().get(accountId,externalId,since) as {yesterday_plays:number}|undefined,
      previewDemand:(accountId:string)=>previewDemand().all(accountId) as {external_id:string;at:number}[],
      publishedItems:(accountId:string)=>publishedItems().all(accountId) as {external_id:string|null;video_id:string}[],
      attemptState:(accountId:string,externalId:string,kind:'preview'|'share')=>attemptState().get(accountId,externalId,kind) as {state:string}|undefined,
      lastReadResult:(accountId:string)=>lastReadResult().get(accountId) as {result:string}|undefined,
    },
    preview:{
      objectKeyRecord:(videoId:string|null,accountId:string,externalId:string)=>
        ((videoId?previewByVideo().get(videoId)??previewByMergedVideo().get(videoId):undefined)??previewByWork().get(accountId,externalId)) as {object_key:string}|undefined,
      lastStat:(accountId:string,externalId:string,demo:number,at:number)=>lastStat().get(accountId,externalId,demo,at) as {video_id:string|null;published_at:number}|undefined,
      shareLink:(accountId:string,externalId:string)=>shareLink().get(accountId,externalId) as {share_url:string}|undefined,
      shareUrl:(accountId:string,externalId:string)=>shareUrlOf().get(accountId,externalId) as string|undefined,
      publication:(videoId:string)=>!!publication().get(videoId),
      requestPreview:(accountId:string,externalId:string,day:number,userId:string,at:number)=>{requestPreview().run(accountId,externalId,day,userId,at);},
      targetsOfVideo:(videoId:string)=>previewTargets().all(videoId) as {accountId:string;externalId:string}[],
      attempt:(accountId:string,externalId:string,kind:'preview'|'share',state:string,at:number)=>{attemptUpsert().run(accountId,externalId,kind,state,at);},
      insertPreview:(videoId:string|null,accountId:string|null,externalId:string|null,key:string,bytes:number,actorId:string,at:number)=>{insertPreview().run(videoId,accountId,externalId,key,bytes,actorId,at);},
      deleteAttempt:(accountId:string,externalId:string,kind:'preview'|'share')=>{
        if(kind==='preview')deletePreviewAttempt().run(accountId,externalId);
        else deleteShareAttempt().run(accountId,externalId);
      },
      deleteVideoAttempt:(videoId:string)=>{deletePreviewVideoAttempt().run(videoId);},
      receipt:(accountId:string,capturedAt:number,userId:string,demo:number)=>!!previewReceipt().get(accountId,capturedAt,userId,demo),
      adAccountGroup:(accountId:string,demo:number)=>{
        const suffix=isolatedSql(' AND a.demo=? AND u.demo=a.demo');
        return db.prepare('SELECT u.group_id FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=?'+suffix)
          .get(accountId,...isolatedParams(demo)) as {group_id:string}|undefined;
      },
      adDayExists:(key:string,demo:number)=>{
        const suffix=isolatedSql(' AND demo=?');
        return !!db.prepare(`SELECT 1 FROM ${adTables.days} WHERE export_key=?${suffix} LIMIT 1`).get(key,...isolatedParams(demo));
      },
    },
    share:{
      receipt:(accountId:string,capturedAt:number,userId:string,demo:number)=>shareReceipt().get(accountId,capturedAt,userId,demo),
      candidates:(accountId:string,capturedAt:number,demo:number,from:number,to:number)=>db.prepare(`SELECT s.external_id,
    EXISTS(SELECT 1 FROM video_preview_requests r WHERE r.account_id=s.account_id AND r.external_id=s.external_id) AS requested
    FROM account_stats s WHERE s.account_id=? AND s.captured_at=? AND s.demo=? AND s.published_at BETWEEN ? AND ?
    AND NOT EXISTS(SELECT 1 FROM video_share_links l WHERE l.account_id=s.account_id AND l.external_id=s.external_id)`)
        .all(accountId,capturedAt,demo,from,to) as {external_id:string;requested:number}[],
      workRead:(accountId:string,externalId:string,capturedAt:number,demo:number,from:number,to:number)=>
        !!workRead().get(accountId,externalId,capturedAt,demo,from,to),
      save:(accountId:string,externalId:string,url:string,at:number)=>{insertShareLink().run(accountId,externalId,url,at);},
    },
    covers:{
      row:(accountId:string,externalId:string)=>coverRow().get(accountId,externalId) as {filename:string}|undefined,
      insert:(accountId:string,externalId:string,filename:string,bytes:number,at:number)=>{insertCover().run(accountId,externalId,filename,bytes,at);},
    },
    readUpload:{
      row:(accountId:string,at:number)=>uploadRow().get(accountId,at) as {user_id:string;receipt_json:string;state:'pending'|'failed'|'complete'}|undefined,
      fail:(accountId:string,at:number)=>{failUpload().run(accountId,at);clearBatches().run(accountId,at);},
      create:(accountId:string,at:number,userId:string,json:string)=>{insertUpload().run(accountId,at,userId,json);},
      batch:(accountId:string,at:number,index:number)=>uploadBatch().get(accountId,at,index) as {sha256:string;items_json:string|null}|undefined,
      insertBatch:(accountId:string,at:number,index:number,sha256:string,json:string)=>{insertBatch().run(accountId,at,index,sha256,json);},
      batches:(accountId:string,at:number)=>uploadBatches().all(accountId,at) as {items_json:string|null}[],
      complete:(accountId:string,at:number)=>{completeUpload().run(accountId,at);clearBatchItems().run(accountId,at);},
      clearBatches:(accountId:string,at:number)=>{clearBatches().run(accountId,at);},
    },
  };
}

export type VideoRepository = ReturnType<typeof createVideoRepository>;

/** 一个库一份仓储：固定语句首次用到时准备，之后请求只绑定参数。 */
const repositories=new WeakMap<LedgerDatabase,VideoRepository>();
export function videoRepository(db:LedgerDatabase):VideoRepository {
  let repository=repositories.get(db);
  if(!repository){repository=createVideoRepository(db);repositories.set(db,repository);}
  return repository;
}