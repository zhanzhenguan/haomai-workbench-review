import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, audit, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import type { Config } from "../../infra/config.js";
import { workflowGroupEnabled, workflowReviewEnabled } from "../review/workflow-cos.js";
import { resolveAccountId, mergedAccountIds } from "../../auth/account-identity.js";
import { aiLabels, isProductLink } from "../../../shared/workspace/product-link.js";
import {
  checkSheet,
  minute,
  timestamp,
  beijing,
  placeholderLink,
  type Clip,
  type Account,
  type Entry,
  type MobileData,
  type MobilePlan,
} from "../../../shared/publish/mobile-publish-sheet.js";

const id = z.string().min(1).max(128);
const row = z
  .object({
    id,
    account: z.string().max(128),
    description: z.string().max(2000),
    link: z.string().max(2048),
    scheduled: z.boolean(),
    time: z.string().max(32),
    original: z.boolean(),
    label: z.enum(aiLabels),
  })
  .strict();
const ref = z
  .object({
    group: id,
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
  })
  .strict();
const save = ref.extend({ rows: z.array(row).max(50) });
export type SheetEntry = z.infer<typeof row>;
export type SheetInput = z.infer<typeof save>;
export type SheetRef = z.infer<typeof ref>;
type Sheet = {
  id: string;
  version: number;
  status: string;
  confirmed_at: number;
};
type Item = {
  review_id: string;
  account_id: string | null;
  fields_json: string;
  invalidated_at: number | null;
  scheduled_at: number | null;
};
const deny = () =>
  new ApiError(403, "MOBILE_SCOPE", "没有权限使用这条记录，请刷新");
const stale = () =>
  new ApiError(409, "MOBILE_STALE", "单据已在其他页面更新，请重新加载");
const ready = `r.status='approved' AND r.superseded_at IS NULL AND r.final_key IS NOT NULL
 AND EXISTS (SELECT 1 FROM workflow_cloud_assets f WHERE f.object_key=r.final_key AND f.review_id=r.id
 AND f.kind='final' AND f.demo=r.demo AND f.group_id=r.group_id AND f.verified_at IS NOT NULL)`;

/** 手机发布单的请求期作用域：组、单据、成片、号与排期槽位的读取都在这里。 */
export function mobilePublishScope(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  requested?: string,
) {
    // Recheck the current role and realm inside the same transaction as the write.
    const u = db
      .prepare(
        "SELECT * FROM users WHERE id=? AND demo=? AND status='active' AND must_change_password=0",
      )
      .get(actor.id, actor.demo) as UserRow | undefined;
    if (!u) throw deny();
    if (!workflowReviewEnabled(config, u))
      throw new ApiError(
        403,
        "MOBILE_DISABLED",
        "当前组未开通云审片或尚未配置存储",
      );
    const groups = (
      db
        .prepare("SELECT id,name FROM groups WHERE demo=? ORDER BY id")
        .all(u.demo) as MobileData["groups"]
    ).filter(
      (g) =>
        (u.role === "admin" || g.id === u.group_id) &&
        workflowGroupEnabled(config, g.id),
    );
    const group = requested ?? groups[0]?.id;
    if (!groups.some((g) => g.id === group)) throw deny();
    const at = now();
    const owner = [u.demo, u.id, group];
    const sheets =
      "SELECT id,version,status,confirmed_at FROM mobile_publish_sheets WHERE demo=? AND user_id=? AND group_id=?";
    const sheet = (key: string) =>
      db.prepare(sheets + " AND id=?").get(...owner, key) as Sheet | undefined;
    const items = (key: string) =>
      db
        .prepare(
          "SELECT * FROM mobile_publish_sheet_items WHERE demo=? AND sheet_id=? ORDER BY position",
        )
        .all(u.demo, key) as Item[];

    // Scope is deliberately narrower than review visibility: members cannot claim unassigned or team clips.
    const clipSql = `SELECT r.id,r.title,r.talent,r.duration_sec durationSec,r.revision,r.decided_at decidedAt,r.task_id task
     FROM workflow_cloud_reviews r WHERE r.demo=? AND r.group_id=? AND ${ready}
     AND (? OR r.submitter_user_id=?)
     AND (r.submitter_user_id IS NULL OR EXISTS(SELECT 1 FROM users x WHERE x.id=r.submitter_user_id AND x.demo=r.demo AND x.group_id=r.group_id))
     AND (r.video_id IS NULL OR EXISTS(SELECT 1 FROM videos v WHERE v.id=r.video_id AND v.user_id=r.submitter_user_id AND v.demo=r.demo AND v.merged_into_video_id IS NULL))`;
    const args = [u.demo, group, Number(u.role !== "member"), u.id];
    type Source = Pick<
      Clip,
      "id" | "title" | "talent" | "durationSec" | "revision" | "decidedAt"
    > & { task: string };
    const previous =
      db.prepare(`SELECT p.old_task_id task, (SELECT count(*) FROM workflow_cloud_reviews v WHERE v.demo=p.demo AND v.group_id=p.group_id AND v.task_id=p.old_task_id) n
     FROM workflow_cloud_replacements p WHERE p.demo=? AND p.group_id=? AND p.new_task_id=?`);
    const asClip = ({ task, ...r }: Source): Clip => {
      const seen = new Set<string>();
      while (!seen.has(task)) {
        seen.add(task);
        const before = previous.get(u.demo, group, task) as
          | { task: string; n: number }
          | undefined;
        if (!before) break;
        r.revision += before.n;
        task = before.task;
      }
      return {
        ...r,
        groupName: groups.find((g) => g.id === group)!.name,
        status: "approved",
        hasFinal: true,
        superseded: false,
        copy: r.title,
        cover: "",
        batch: Number(
          beijing(r.decidedAt!).slice(0, 10) === beijing(at).slice(0, 10),
        ),
      };
    };
    const find = db.prepare(clipSql + " AND r.id=?");
    const clip = (id: string) => {
      const r = find.get(...args, id) as Source | undefined;
      return r && asClip(r);
    };
    const accounts = db
      .prepare(
        `SELECT a.id,a.name,o.name talent,g.name "group",NULL online,0 today FROM accounts a
     JOIN users o ON o.id=a.user_id AND o.demo=a.demo AND o.group_id=a.group_id AND o.status='active'
     JOIN groups g ON g.id=a.group_id AND g.demo=a.demo
     WHERE a.demo=? AND a.group_id=? AND a.retired_at IS NULL ORDER BY a.name,a.id`,
      )
      .all(u.demo, group) as Account[];
    const account = (value: string) => {
      const canonical = resolveAccountId(db, value);
      return accounts.find((a) => a.id === canonical);
    };
    function validated(rows: Entry[]) {
      const clips: Clip[] = [];
      if (new Set(rows.map((r) => r.id)).size !== rows.length)
        throw new ApiError(400, "MOBILE_DUP", "同一成片只能选择一次");
      for (const r of rows) {
        const c = clip(r.id);
        if (!c)
          throw new ApiError(409, "MOBILE_CLIP", "成片不可用，请重新选择", {
            reviewId: r.id,
          });
        clips.push(c);
        if (r.account) {
          const a = account(r.account);
          if (!a) throw deny();
          r.account = a.id;
        }
        r.link = r.link.trim();
        if (placeholderLink(r.link))
          throw new ApiError(400, "MOBILE_DEMO_LINK", "请移除演示商品链接");
      }
      return clips;
    }
    // No creator restriction here. An account can be used by several colleagues.
    const mobileFrom = ` FROM mobile_publish_sheet_items i JOIN mobile_publish_sheets s ON s.id=i.sheet_id AND s.demo=i.demo
     JOIN workflow_cloud_reviews r ON r.id=i.review_id AND r.demo=s.demo AND r.group_id=s.group_id
     WHERE i.demo=? AND i.account_id=? AND i.invalidated_at IS NULL AND s.status='pending' AND ${ready}`;
    const range = " AND i.scheduled_at>=? AND i.scheduled_at<?";
    const mobile = db.prepare("SELECT count(*)" + mobileFrom + range).pluck();
    const desktop = db
      .prepare(
        `SELECT count(*) FROM publish_items i JOIN publish_jobs j ON j.id=i.job_id AND j.demo=i.demo
     WHERE i.demo=? AND i.account_id=? AND i.result IN ('pending','scheduled')` +
          range,
      )
      .pluck();
    const aliases = (key: string) => [key, ...mergedAccountIds(db, key)];
    const countSlots = (key: string, from: number, to: number) =>
      aliases(key).reduce(
        (n, k) =>
          n +
          Number(mobile.get(u.demo, k, from, to)) +
          Number(desktop.get(u.demo, k, from, to)),
        0,
      );
    const duplicate = db.prepare(
      "SELECT 1" + mobileFrom + " AND i.review_id=? LIMIT 1",
    );
    function plan(s: Sheet): MobilePlan {
      return {
        id: s.id,
        confirmedAt: s.confirmed_at,
        items: items(s.id).map((i) => {
          const c = clip(i.review_id),
            a = i.account_id && account(i.account_id);
          if (i.invalidated_at !== null || !c || !a)
            return {
              title: "成片或账号已失效",
              account: "",
              link: "",
              scheduledAt: null,
              invalid: true,
            };
          const data = JSON.parse(i.fields_json);
          return {
            title: data.title,
            account: data.name,
            link: data.link,
            scheduledAt: i.scheduled_at,
            invalid: false,
          };
        }),
      };
    }
    return {
      u,
      at,
      owner,
      groups,
      group,
      sheets,
      sheet,
      items,
      clip,
      clipSql,
      args,
      asClip,
      accounts,
      account,
      validated,
      plan,
      countSlots,
      aliases,
      duplicate,
    };
}

/** 手机发布单首页：可选成片、号、产品与最近待发单。 */
export function mobilePublishData(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  q: { group?: string; limit: number },
): MobileData {
    return db.transaction((): MobileData => {
      const s = mobilePublishScope(db, config, now, actor, q.group);
      const { u, group, groups, owner, accounts, at } = s;
      const list = s.sheets;
      const draft = db.prepare(list + " AND status='draft'").get(...owner) as
        | Sheet
        | undefined;
      const clips = (
        db
          .prepare(s.clipSql + " ORDER BY r.decided_at DESC,r.id LIMIT ?")
          .all(...s.args, q.limit + 1) as Parameters<typeof s.asClip>[0][]
      ).map(s.asClip);
      const more = clips.length > q.limit;
      if (more) clips.pop();
      const rows: Entry[] = [];
      let removed = 0;
      for (const i of draft ? s.items(draft.id) : []) {
        const c = s.clip(i.review_id);
        if (!c || i.invalidated_at !== null) {
          removed++;
          continue;
        }
        if (!clips.some((x) => x.id === c.id)) clips.push(c);
        const { description, link, time, original, scheduled, label } =
          JSON.parse(i.fields_json);
        const account = i.account_id ? s.account(i.account_id)?.id : "";
        if (account === undefined) removed++;
        rows.push({
          id: c.id,
          account: account ?? "",
          description,
          link,
          time,
          original,
          scheduled,
          label,
        });
      }
      const start = timestamp(beijing(at).slice(0, 10) + "T00:00");
      for (const a of accounts)
        a.today = s.countSlots(a.id, start, start + 86400000);
      const products = (
        db
          .prepare(
            "SELECT product_name name,url link FROM product_links WHERE demo=? AND user_id=? ORDER BY last_success_at DESC,added_at DESC LIMIT 12",
          )
          .all(u.demo, u.id) as MobileData["products"]
      ).filter((p) => isProductLink(p.link) && !placeholderLink(p.link));
      const plans = (
        db
          .prepare(
            list +
              " AND status='pending' ORDER BY confirmed_at DESC,id LIMIT 20",
          )
          .all(...owner) as Sheet[]
      ).map(s.plan);
      return {
        groups,
        group,
        demo: !!u.demo,
        now: at,
        clips,
        accounts,
        products,
        plans,
        more,
        draft: {
          id: draft?.id ?? randomUUID(),
          version: draft?.version ?? 0,
          rows,
          removed,
        },
      };
    })();
}

/** 保存草稿：版本号不匹配即拒绝，条目按位置整体重写。 */
export function saveMobilePublishDraft(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  input: SheetInput,
) {
    return db
      .transaction(() => {
        const s = mobilePublishScope(db, config, now, actor, input.group);
        const { at, owner } = s;
        const current = s.sheet(input.id);
        if (input.version === 0) {
          if (
            current ||
            db.prepare(s.sheets + " AND status='draft'").get(...owner)
          )
            throw stale();
          db.prepare(
            "INSERT INTO mobile_publish_sheets(id,demo,user_id,group_id,status,version,created_at,updated_at) VALUES(?,?,?,?,'draft',1,?,?)",
          ).run(input.id, ...owner, at, at);
        } else {
          if (
            !current ||
            current.status !== "draft" ||
            current.version !== input.version
          )
            throw stale();
          db.prepare(
            "UPDATE mobile_publish_sheets SET version=version+1,updated_at=? WHERE id=?",
          ).run(at, input.id);
        }
        const clips = s.validated(input.rows);
        db.prepare(
          "DELETE FROM mobile_publish_sheet_items WHERE sheet_id=? AND demo=?",
        ).run(input.id, s.u.demo);
        const add = db.prepare(
          "INSERT INTO mobile_publish_sheet_items(sheet_id,demo,position,review_id,account_id,scheduled_at,fields_json) VALUES(?,?,?,?,?,?,?)",
        );
        input.rows.forEach(({ id, account, ...fields }, pos) => {
          const ms = fields.scheduled ? timestamp(fields.time) : NaN;
          add.run(
            input.id,
            s.u.demo,
            pos,
            id,
            account || null,
            Number.isFinite(ms) ? ms : null,
            JSON.stringify({
              ...fields,
              title: clips[pos].title,
              name: account ? s.account(account)?.name : "",
            }),
          );
        });
        return { version: input.version + 1 };
      })
      .immediate();
}

// Confirm the exact saved revision. A retry has no mutable payload and returns the same sheet.
export function confirmMobilePublishSheet(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  input: SheetRef,
) {
    return db
      .transaction(() => {
        const s = mobilePublishScope(db, config, now, actor, input.group);
        const current = s.sheet(input.id);
        if (!current) throw deny();
        if (current.version !== input.version || current.status === "cancelled")
          throw stale();
        if (current.status === "pending") return s.plan(current);
        const items = s.items(input.id);
        if (items.some((i) => i.invalidated_at !== null))
          throw new ApiError(409, "MOBILE_CLIP", "审批已变化，请刷新并重选");
        const rows = items.map((i) => {
          const { title, name, ...fields } = JSON.parse(i.fields_json);
          return row.parse({
            ...fields,
            id: i.review_id,
            account: i.account_id ?? "",
          });
        });
        const clips = s.validated(rows);
        const issues = checkSheet(rows, clips, s.accounts, s.at, true);
        if (!issues.length) {
          for (const r of rows) {
            if (
              s
                .aliases(r.account)
                .some((k) => s.duplicate.get(s.u.demo, k, r.id))
            ) {
              issues.push({
                id: r.id,
                field: "clip",
                message: "该成片在这个号已有待发单，请先核对",
              });
            }
            const when = timestamp(r.time);
            if (
              r.scheduled &&
              s.countSlots(
                r.account,
                when - 15 * minute + 1,
                when + 15 * minute,
              )
            ) {
              issues.push({
                id: r.id,
                field: "conflict",
                message: "与已有排期相隔不足 15 分钟，请调整时间",
              });
            }
          }
        }
        if (issues.length)
          throw new ApiError(409, "MOBILE_CHECK", "请修正发布单", { issues });
        db.prepare(
          "UPDATE mobile_publish_sheets SET status='pending',confirmed_at=?,updated_at=? WHERE id=?",
        ).run(s.at, s.at, current.id);
        audit(
          db,
          s.u,
          "mobile_plan_confirmed",
          current.id,
          { count: rows.length },
          s.at,
        );
        return s.plan({ ...current, confirmed_at: s.at });
      })
      .immediate();
}

/** 取消待发单：只有已经确认的单据需要落库。 */
export function cancelMobilePublishSheet(
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  actor: UserRow,
  input: Omit<SheetRef, "version">,
) {
    return db
      .transaction(() => {
        const s = mobilePublishScope(db, config, now, actor, input.group);
        const current = s.sheet(input.id);
        if (!current) throw deny();
        if (current.status === "draft") throw stale();
        if (current.status === "pending") {
          db.prepare(
            "UPDATE mobile_publish_sheets SET status='cancelled',updated_at=? WHERE id=?",
          ).run(s.at, current.id);
          audit(db, s.u, "mobile_plan_cancelled", current.id, {}, s.at);
        }
        return { cancelled: true };
      })
      .immediate();
}
export { row as entryRow, ref as sheetRef, save as sheetSave };