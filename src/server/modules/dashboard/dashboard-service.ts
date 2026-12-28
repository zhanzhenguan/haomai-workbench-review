import {createHash,randomUUID} from 'node:crypto';
import {queueNotice} from '../../../shared/core/dashboard.js';
import {accountUsedBy} from '../../auth/account-identity.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {producerNotices} from '../producer/producer-jobs.js';
import { dashboardMetrics, dashboardNamedVideos } from "./dashboard-metrics.js";
import {calculateVideoData,getVideoData,videoMemberMetrics} from '../video/video-service.js';
import { ApiError, DAY, audit, getUser, type UserRow } from "../../auth/auth.js";
import { assertScope } from "../../auth/access.js";
import {groupHotRanking, hotRanking, hotThreshold} from '../hot/hot-ranking.js';
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import type {
  Dashboard,
  Metrics,
  Member,
  Group,
  Issue,
  Period,
  Hot,
} from "../../../shared/core/dashboard.js";
import {dashboardPublishDay} from '../publish/publish-service.js';
import {createDashboardRepository,type DashboardRepository} from './dashboard-repository.js';
import type {AssignmentInput,NudgesInput,ResolutionInput} from './dashboard-schema.js';

export type {DashboardRepository};

const repositories=new WeakMap<LedgerDatabase,DashboardRepository>();
function repository(db:LedgerDatabase){
  let repo=repositories.get(db);
  if(!repo){repo=createDashboardRepository(db);repositories.set(db,repo);}
  return repo;
}

const offset = 8 * 3600000;
export const dayStart = (t: number) =>
  Math.floor((t + offset) / DAY) * DAY - offset;
export function periodStart(t: number, period: Period) {
  const d = new Date(t + offset);
  if (period === "day") return dayStart(t);
  if (period === "week") return dayStart(t) - ((d.getUTCDay() + 6) % 7) * DAY;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - offset;
}
export function shiftPeriod(start: number, period: Period, n: number) {
  if (period !== "month") return start + n * DAY * (period === "week" ? 7 : 1);
  const d = new Date(start + offset);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1) - offset;
}
export const oldVersion = (v: string | null, min: string) => {
  if (!v) return false;
  const a = v.split(/[.+-]/).slice(0, 3).map(Number),
    b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(a[i])) return true;
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
};
export const elapsedWork = (milliseconds: number) =>
  milliseconds > 48 * 3600000
    ? Math.floor(milliseconds / DAY) + " 天"
    : Math.floor(milliseconds / 3600000) + " 小时";
const iniMetrics = (): Metrics => ({
  sub: 0,
  pub: 0,
  make: 0,
  ready: 0,
  jy: 0,
  rate: 0,
  plays: 0,
});
const fmtTime = (t: number) =>
  new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(t);
const fingerprint = (values: unknown) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");
const emptyCover =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='640'%3E%3C/svg%3E";
export function getDashboard(
  db: LedgerDatabase,
  config: Pick<Config,'stuckHours'|'idleDays'|'minClientVersion'>,
  actor: UserRow,
  now: number,
  period: Period,
): Dashboard {
  if (actor.role === "member")
    throw new ApiError(403, "FORBIDDEN", "只有组长和管理员可以看这个看板");
  const repo=repository(db);
  const start = periodStart(now, period),
    end = shiftPeriod(start, period, 1),
    today = dayStart(now);
  const legacyDemoGroups = !!actor.demo && !permissionFlags.isolateDemo;
  const users = repo.users(actor.demo, legacyDemoGroups)
    .filter((u) => actor.role === "admin" || u.group_id === actor.group_id);
  const ids = new Set(users.map((u) => u.id));
  const {videos, videosByOwner, accounts, metric, stats} = dashboardMetrics(db, now, ids, config.stuckHours);
  const clients = repo.clients(actor.demo).filter(
    (c) => actor.role === 'admin' || ids.has(c.user_id),
  );
  const idle = accounts
    .filter(
      (a) =>
        (a.last_published_at ?? getUser(db, a.user_id)!.created_at) <=
        now - config.idleDays * DAY,
    )
    .map((a) => {
      const owner=users.find(u=>u.id===a.user_id)??users.find(u=>accountUsedBy(a,u.id))!;
      return {
        id: a.id,
        acc: a.name,
        group: owner.group_name!,
        who: owner.name,
        days: a.last_published_at
          ? Math.floor((now - a.last_published_at) / DAY) + " 天没发"
          : "还没发过",
      };
    });
  const long = videos.filter(
    (v) =>
      v.status === "making" &&
      v.submitted_at < now - config.stuckHours * 3600000 && ['stuck','failed'].includes(v.backlog?.state),
  );
  const issues: Issue[] = [];
  const resolved = new Set(
    repo.resolutions(actor.id).map((r) => r.issue_key + ":" + r.fingerprint),
  );
  const add = (
    key: string,
    items: unknown,
    rest: Omit<Issue, "key" | "fingerprint" | "resolved">,
  ) => {
    const fp = fingerprint(items);
    issues.push({
      ...rest,
      key,
      fingerprint: fp,
      resolved: resolved.has(key + ":" + fp),
    });
  };
  const videoFinger = (vs: any[]) =>
    vs
      .map((v) => [v.id, v.status, v.stuck_reason, v.ready_at])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  for (const u of users) {
    const mine=videosByOwner.get(u.id)??[];
    const unreconciled=mine.filter(v=>v.backlog?.state==='awaiting_reconcile');
    if(unreconciled.length)add('awaiting-reconcile:'+u.id,videoFinger(unreconciled),{
      kind:'warn',title:u.name+' 的 '+unreconciled.length+' 条待核对，已提交超过 '+config.stuckHours+' 小时，还没有对账数据',
      sub:'等队列对账，不用你处理',
      details:dashboardNamedVideos(db,unreconciled).map(v=>v.title+'：还没有对账数据').join('\n'),
      action:'awaiting_reconcile',targetId:u.id,groupId:u.group_id!,act:'看详情',big:'看详情',
    });
    const returned=mine.filter(v=>v.backlog?.state==='returned');
    if(returned.length)add('backlog-returned:'+u.id,returned.map(v=>[v.id,v.backlog.reason]),{
      kind:'warn',title:u.name+' 的 '+returned.length+' 条被退回',sub:returned[0].backlog.reason,
      details:dashboardNamedVideos(db,returned).map(v=>v.title+'：'+v.backlog.reason).join('\n'),
      action:'returned',targetId:u.id,groupId:u.group_id!,act:'看原因',big:'看原因',
    });
    const cancelled=mine.filter(v=>v.backlog?.state==='cancelled');
    if(cancelled.length)add('backlog-cancelled:'+u.id,videoFinger(cancelled),{
      kind:'warn',title:u.name+' 的 '+cancelled.length+' 条剪辑已取消',sub:cancelled[0].backlog.reason,
      action:'member',targetId:u.id,groupId:u.group_id!,act:'看交件',big:'看'+u.name+'的交件',
    });
    const stuck = long.filter(v=>v.user_id===u.id);
    for(const reason of new Set(stuck.map(v=>v.backlog.reason))){
      const items=stuck.filter(v=>v.backlog.reason===reason);
      add('backlog-stuck:'+u.id+':'+reason,videoFinger(items),{
        kind:'bad',title:u.name+' 的 '+items.length+' 条真卡住',sub:reason,
        details:dashboardNamedVideos(db,items).map(v=>v.title+' · 任务号 '+(v.taskId||'尚未保存')).join('\n'),
        action:'member',targetId:u.id,groupId:u.group_id!,act:'看交件',big:'看'+u.name+'的交件',
      });
    }
    const deliveries=mine.filter(v=>v.backlog?.state==='awaiting_receipt');
    if(deliveries.length)add('awaiting-receipt:'+u.id,videoFinger(deliveries),{
      kind:'warn',title:u.name+' 的 '+deliveries.length+' 条剪辑已完成，等原电脑收件',
      sub:'请在'+u.name+'原来交片的电脑上打开好麦收件',details:dashboardNamedVideos(db,deliveries).map(v=>v.title).join('\n'),
      action:'awaiting_receipt',targetId:u.id,groupId:u.group_id!,act:'看片单',big:'看片单',
    });
    const awaiting=mine.filter(v=>v.backlog?.state==='awaiting_import');
    if(awaiting.length)add('awaiting-import:'+u.id,videoFinger(awaiting),{
      kind:'warn',title:u.name+' 有 '+awaiting.length+' 条等导入',sub:'剪辑已经做好，请'+u.name+'导入剪映',
      action:'member',targetId:u.id,groupId:u.group_id!,act:'看交件',big:'看'+u.name+'的交件',
    });
  }
  if(actor.role==='admin')for(const notice of producerNotices(db,now,actor.demo))add(notice.key,[notice.at,notice.details],{
    kind:'bad',title:notice.title,sub:notice.sub,details:notice.details,
    action:notice.jobId?'producer':'resolve',jobId:notice.jobId,canUnblock:!!notice.jobId,canCancel:!!notice.jobId,
    targetId:notice.targetId,groupId:notice.groupId,act:notice.jobId?'处理任务':'处理过',big:notice.jobId?'处理这条出片任务':'记为处理过',
  });
  for(const job of repo.failedMakeJobs(actor.demo,actor.role,actor.group_id))add('make-failed:'+job.id,[job.id,job.updated_at],{
    kind:'bad',title:'出片中途停了',sub:'这条出片没做成，请核对后重新安排',details:job.failure_reason||'',action:'member',targetId:job.user_id,groupId:job.group_id,act:'看交件',big:'看看这条',
  });
  issues.sort(
    (a, b) =>
      Number(a.kind === "warn") - Number(b.kind === "warn") ||
      a.key.localeCompare(b.key),
  );
  const videoData=calculateVideoData(db,users,now,false,stats);
  const members: Member[] = users.map((u) => {
    const mine = videosByOwner.get(u.id)??[],
      mc = clients.filter((c) => c.user_id === u.id),
      m = metric(new Set([u.id]), start, end);
    const ownIssues = issues.filter((i) => !i.resolved && !queueNotice(i) && i.targetId === u.id),
      kind = ownIssues.some((i) => i.kind === "bad")
        ? "bad"
        : ownIssues.length || u.status === "disabled"
          ? "warn"
          : "ok";
    const last = repo.lastNudge(u.id);
    const shortTag = m.returned ? '被退回' : m.awaitingImport ? '等导入' : m.queued ? '排队中' : m.awaitingReconcile ? '等对账' : m.expired ? '过期没发' : '正常';
    const message = long.some((v) => v.user_id === u.id)
      ? `你交的 ${mine.filter((v) => v.status === "making").length} 条还在做，我在跟进，先别重交。`
      : m.ready
        ? `你有 ${m.ready} 条可以发，打开好麦核对后发出去，发完看一眼数据。`
        : "今天的片子和视频号记得核对一下，有需要及时告诉组长。";
    return {
      ...m,
      ...videoMemberMetrics(videoData,u.id),
      id: u.id,
      name: u.name,
      role: u.role,
      teamLead: !!u.team_lead,
      teamLeadId: u.team_lead_id,
      teamLeadName: users.find(x=>x.id===u.team_lead_id)?.name ?? null,
      status: u.status,
      groupId: u.group_id!,
      groupName: u.group_name!,
      lastSeenAt: mc.length ? Math.max(...mc.map((c) => c.last_seen_at)) : null,
      accounts: accounts.filter((a) => accountUsedBy(a,u.id)).map((a) => a.name),
      kind,
      tag:
        u.status === "disabled" ? "已停用" : kind === "bad" ? "卡住" : shortTag,
      msg: u.name + "，" + message,
      lastNudgeAt: last.t,
      films: dashboardNamedVideos(db,[...mine]
        .sort(
          (a, b) => b.submitted_at - a.submitted_at || a.id.localeCompare(b.id),
        )
        .slice(0, 4))
        .map((v) => ({
          id: v.id,
          img: v.cover_path || emptyCover,
          product: v.product,
          displayName:v.displayName,
          st: v.expired ? "过期没发" : (
            {
              making: "正在做",
              ready: "可以发",
              in_jianying: "剪映里",
              published: "已发",
            } as any
          )[v.status],
          cls: v.status === "ready" ? "gold" : "",
        })),
    };
  });
  const gs = repo.groups(actor.demo, legacyDemoGroups)
    .filter((g) => actor.role === "admin" || g.id === actor.group_id);
  const groups: Group[] = gs.map((g) => {
    const ms = members.filter((m) => m.groupId === g.id),
      is = issues.filter(
        (i) =>
          !i.resolved &&
          !queueNotice(i) &&
          (i.groupId === g.id || ms.some((m) => m.id === i.targetId)),
      ),
      otherCount =
        Number(
          issues.some((i) => i.key === "idle-accounts" && !i.resolved) &&
            idle.some((a) => a.group === g.name),
        ) +
        Number(
          issues.some((i) => i.key === "old-clients" && !i.resolved) &&
            clients.some(
              (c) =>
                ms.some((m) => m.id === c.user_id) &&
                oldVersion(c.version, config.minClientVersion),
            ),
        ),
      kind = is.some((i) => i.kind === "bad")
        ? "bad"
        : is.length + otherCount
          ? "warn"
          : "ok";
    return {
      ...metric(new Set(ms.map((m) => m.id)), start, end),
      id: g.id,
      name: g.name,
      lead:
        users.find((u) => u.group_id === g.id && u.role === "leader")?.name ||
        "未设组长",
      ppl: ms.length,
      online: ms.filter(
        (m) =>
          m.status === "active" &&
          m.lastSeenAt !== null &&
          m.lastSeenAt >= now - 60 * 60000,
      ).length,
      kind,
      tag:
        is.length + otherCount ? is.length + otherCount + " 件要处理" : "正常",
      stuck: long.filter((v) => ms.some((m) => m.id === v.user_id)).length,
      members: ms,
    };
  });
  const sharesThreshold = hotThreshold(db);
  const hotIds = stats
    .filter(s => s.video_id !== null && s.shares > sharesThreshold && s.published_at >= now - 7 * DAY && s.published_at <= now)
    .map(s => s.id);
  const hot = actor.demo===0&&(actor.role === 'admin' || actor.group_id)
    ? hotRanking(db, now, actor.role === 'admin' ? undefined : actor.group_id!, hotIds)
    : [];
  const n = period === "day" ? 7 : period === "week" ? 8 : 6,
    labels: string[] = [],
    series = {
      labels,
      cap:
        period === "day"
          ? "近 7 天"
          : period === "week"
            ? "近 8 周"
            : "近 6 个月",
      groups: gs.map(() => [] as number[]),
      sub: [] as number[],
      pub: [] as number[],
      plays: [] as number[],
      rate: [] as number[],
    };
  for (let k = n - 1; k >= 0; k--) {
    const a = shiftPeriod(start, period, -k),
      b = shiftPeriod(a, period, 1),
      d = new Date(a + offset);
    labels.push(
      k === 0
        ? { day: "今天", week: "本周", month: "本月" }[period]
        : period === "month"
          ? d.getUTCMonth() + 1 + "月"
          : d.getUTCMonth() + 1 + "/" + d.getUTCDate(),
    );
    const m = metric(ids, a, b);
    series.sub.push(m.sub);
    series.pub.push(m.pub);
    series.plays.push(m.plays);
    series.rate.push(m.rate);
    gs.forEach((g, i) =>
      series.groups[i].push(
        metric(
          new Set(users.filter((u) => u.group_id === g.id).map((u) => u.id)),
          a,
          b,
        ).pub,
      ),
    );
  }
  return {
    expiredVideos:dashboardNamedVideos(db,videos.filter(v=>v.expired)).map(v=>({id:v.id,userId:v.user_id,userName:users.find(u=>u.id===v.user_id)!.name,title:v.displayName||v.product})),
    now,
    period,
    start,
    end,
    groupName: actor.group_name || groups[0]?.name || "",
    members,
    groups,
    total: metric(ids, start, end),
    teamPlays:Object.fromEntries(videoData.teams.map(t=>[t.id,t.yesterdayPlays])),
    publishDay:dashboardPublishDay(db,users,actor.role==="admin",today,now),
    issues,
    hot,
    hotThreshold: sharesThreshold,
    idle,
    remindIds: members
      .filter(
        (m) =>
          m.ready > 0 && metric(new Set([m.id]), today, today + DAY).pub === 0,
      )
      .map((m) => m.id),
    series,
    stuck: long.length,
    online: groups.reduce((t, g) => t + g.online, 0),
    people: members.length,
  };
}

/* ---------- 路由用例 ---------- */

export function resolveDashboardIssue(
  db: LedgerDatabase,
  config: Pick<Config,'stuckHours'|'idleDays'|'minClientVersion'>,
  actor: UserRow,
  now: () => number,
  input: ResolutionInput,
) {
  const issue = getDashboard(db, config, actor, now(), "day").issues.find(
    (i) => i.key === input.key && i.fingerprint === input.fingerprint,
  );
  if (!issue)
    throw new ApiError(409, "ISSUE_CHANGED", "情况已经变了，请刷新后再看");
  const repo=repository(db);
  db.transaction(() => {
    repo.insertResolution([randomUUID(), actor.id, input.key, input.fingerprint, now(), actor.demo]);
    if (actor.role === "admin")
      audit(
        db,
        actor,
        "resolve_issue",
        input.key,
        { fingerprint: input.fingerprint },
        now(),
      );
  })();
  return { ok: true };
}

export function sendDashboardNudges(
  db: LedgerDatabase,
  actor: UserRow,
  now: () => number,
  input: NudgesInput,
) {
  const repo=repository(db);
  db.transaction(() => {
    for (const m of input.messages) {
      const u = getUser(db, m.targetId);
      assertScope(actor, u);
      repo.insertNudge([randomUUID(), actor.id, m.targetId, m.text, now(), u!.demo]);
    }
    if (actor.role === "admin")
      audit(
        db,
        actor,
        "copy_nudge",
        null,
        { targetIds: input.messages.map((m) => m.targetId) },
        now(),
      );
  })();
  return { ok: true };
}

export function assignDashboardHot(
  db: LedgerDatabase,
  config: Pick<Config,'stuckHours'|'idleDays'|'minClientVersion'>,
  actor: UserRow,
  now: () => number,
  input: AssignmentInput,
) {
  if(input.videoData&&actor.role!=='leader')throw new ApiError(403,'FORBIDDEN','只有组长可以派本组数据页的片子');
  const data = getDashboard(db, config, actor, now(), "day"),
    film=input.videoData?getVideoData(db,actor,now(),{scope:'group'}).films.find(f=>f.videoId===input.videoId&&f.canRewrite):undefined,
    hot = input.videoData?(film?{id:film.videoId!,ownerId:film.ownerId}:undefined):data.hot.find((v) => v.id === input.videoId),
    target = getUser(db, input.assigneeId);
  if (!hot)
    throw new ApiError(403, "FORBIDDEN", "只能派当前权限内的近7天爆款");
  assertScope(actor, target);
  if (
    !target ||
    target.status !== "active" ||
    target.id === hot.ownerId ||
    !target.group_id ||
    target.role !== "member"
  )
    throw new ApiError(400, "ASSIGNEE_INVALID", "请选择另一位正常同事");
  const id = randomUUID(),repo=repository(db);
  db.transaction(() => {
    repo.insertAssignment([id, hot.id, target.id, actor.id, input.note, now(), target.demo]);
    if (actor.role === "admin")
      audit(
        db,
        actor,
        "assign_hot",
        hot.id,
        { assigneeId: target.id },
        now(),
      );
  })();
  return { id };
}

export function shareDashboardHot(
  db: LedgerDatabase,
  config: Pick<Config,'stuckHours'|'idleDays'|'minClientVersion'>,
  actor: UserRow,
  now: () => number,
  videoId: string,
) {
  const hot = getDashboard(db, config, actor, now(), "day").hot.find(
    (h) => h.id === videoId,
  );
  if (!hot) throw new ApiError(404, "NOT_FOUND", "这条不在当前榜单里");
  const repo=repository(db);
  db.transaction(() => {
    repo.insertHotShare([randomUUID(), hot.id, actor.id, now(), actor.demo]);
    audit(db, actor, "copy_hot_share", hot.id, { group: hot.group }, now());
  })();
  return { ok: true };
}

/** 看板导出：与页面同一份读模型，只做 CSV 转义。 */
export function dashboardCsv(
  db: LedgerDatabase,
  config: Pick<Config,'stuckHours'|'idleDays'|'minClientVersion'>,
  actor: UserRow,
  now: () => number,
  period: Period,
) {
  const d = getDashboard(db, config, actor, now(), period),
    admin = actor.role === "admin";
  const cell = (v: unknown) =>
    '"' +
    String(v ?? "")
      .replace(/^[=+\-@]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const rows: any[][] = [
    [
      "类型",
      "组",
      "姓名",
      "小组",
      "交了",
      "正在做",
      "可以发",
      "剪映里",
      "已发",
      "发布率",
      "播放",
    ],
  ];
  if (admin)
    for (const g of d.groups)
      rows.push([
        "组",
        g.name,
        "",
        "",
        g.sub,
        g.make,
        g.ready,
        g.jy,
        g.pub,
        g.rate + "%",
        g.plays,
      ]);
  for (const m of d.members)
    rows.push([
      "人员",
      m.groupName,
      m.name,
      m.teamLead ? m.name : m.teamLeadName || "",
      m.sub,
      m.make,
      m.ready,
      m.jy,
      m.pub,
      m.rate + "%",
      m.plays,
    ]);
  return {
    filename: `haomai-${d.period}.csv`,
    body: "\ufeff" + rows.map((row) => row.map(cell).join(",")).join("\r\n"),
  };
}