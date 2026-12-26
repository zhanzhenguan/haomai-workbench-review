import { useEffect, useState } from "react";
import { aiLabels } from "../../../shared/workspace/product-link";
import { clipTime } from "../../../shared/editing/workflow-review";
import {
  beijing,
  checkSheet,
  eligible,
  lengthOf,
  minute,
  shift,
  timestamp,
  type Entry,
} from "../../../shared/publish/mobile-publish-sheet";
import { api, HttpError } from "../../utils/api";
import type { CurrentUser } from "../../../shared/schema";
import { companyPaths, memberReviewsPath } from "../../utils/company-navigation";
import type {
  MobileData,
  MobilePlan,
  Issue,
} from "../../../shared/publish/mobile-publish-sheet";
import {
  accounts as demoAccounts,
  demoClips,
  products as demoProducts,
} from "../../utils/mobile-publish-sheet-mock";
import "../../styles/publish/mobile-publish-sheet.css";

type Draft = { created: number; rows: Entry[]; step: number; number: string };
const fresh = (): Draft => ({
  created: Date.now(),
  rows: [],
  step: 0,
  number: "",
});
function restore(key: string): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(key) || "null") as Draft;
    if (
      !d ||
      !Number.isFinite(d.created) ||
      ![0, 1, 2].includes(d.step) ||
      typeof d.number !== "string"
    )
      return fresh();
    const clips = demoClips(d.created);
    if (
      (d.step && !d.rows.length) ||
      new Set(d.rows.map((r) => r.id)).size !== d.rows.length
    )
      return fresh();
    if (
      d.rows.every(
        (r) =>
          clips.some((c) => c.id === r.id && eligible(c)) &&
          [r.account, r.description, r.link, r.time].every(
            (v) => typeof v === "string",
          ) &&
          typeof r.original === "boolean" &&
          typeof r.scheduled === "boolean" &&
          aiLabels.includes(r.label),
      )
    )
      return d;
  } catch {
    /* Unavailable storage or an invalid draft. */
  }
  return fresh();
}
const showTime = (time: string) => time.replace("T", " ").slice(5);
const nextTime = (now: number) =>
  beijing(Math.ceil(now / (30 * minute)) * 30 * minute + 30 * minute);
const jump = (id: string) =>
  document.getElementById(id)?.focus({ preventScroll: true });
const base = "/mobile-publish";
const message = (e: unknown) =>
  e instanceof Error ? e.message : "连接失败，请重试";
export function MobilePublishSheet({ user }: { user: CurrentUser }) {
  const [data, load] = useState<MobileData>();
  const [group, chooseGroup] = useState("");
  const [limit, setLimit] = useState(50);
  const [generation, refresh] = useState(0);
  const [local, preview] = useState(false);
  const [error, fail] = useState("");
  const fromReview =
    new URLSearchParams(location.search).get("from") === "reviews";
  const back =
    fromReview && user.workflowCloudReviewEnabled
      ? user.role === "member"
        ? memberReviewsPath
        : companyPaths.reviews
      : user.role === "member"
        ? "/workspace"
        : "/";
  useEffect(() => {
    if (local) return;
    let active = true;
    fail("");
    load(undefined);
    api<MobileData>(
      base +
        "?limit=" +
        limit +
        (group ? "&group=" + encodeURIComponent(group) : ""),
      { timeoutMs: 15000 },
    )
      .then((result) => {
        if (active) load(result);
      })
      .catch((e) => {
        if (active) fail(message(e));
      });
    return () => {
      active = false;
    };
  }, [local, group, limit, generation]);
  if (!local && !data)
    return (
      <main className="mps">
        <div className="mp-body">
          <header>
            <a href={back}>‹ 返回</a>
          </header>
          <h1>手机发布单</h1>
          {error ? (
            <>
              <p role="alert">{error}</p>
              <p>本地体验只使用虚构数据，不保存到后端。</p>
              <div className="mp-tools">
                <button onClick={() => refresh((v) => v + 1)}>重新加载</button>
                <button onClick={() => preview(true)}>体验模拟发布单</button>
              </div>
            </>
          ) : (
            <p role="status">正在读取成片和草稿…</p>
          )}
        </div>
      </main>
    );
  return (
    <Editor
      key={local ? "local" : data!.draft.id}
      userId={user.id}
      limit={limit}
      back={back}
      data={local ? undefined : data}
      reload={(nextGroup, more = false) => {
        load(undefined);
        preview(false);
        chooseGroup(nextGroup ?? data?.group ?? "");
        setLimit(more ? limit + 50 : 50);
        refresh((v) => v + 1);
        window.scrollTo(0, 0);
      }}
    />
  );
}

type EditorProps = {
  limit: number;
  userId: string;
  back: string;
  data?: MobileData;
  reload: (group?: string, more?: boolean) => void;
};
function Editor({ userId, back, data, reload, limit }: EditorProps) {
  const key = "haomai.mobile-publish.demo.v1." + userId;
  const [draft, set] = useState<Draft>(() =>
    data ? { ...fresh(), rows: data.draft.rows } : restore(key),
  );
  const [saved, setSaved] = useState(true);
  const [offset] = useState(() => (data ? data.now - Date.now() : 0));
  const [now, tick] = useState(() => Date.now() + offset);
  const { step, rows, number, created } = draft;
  const clips = data?.clips ?? demoClips(created);
  const products = data?.products ?? demoProducts;
  const accounts = data?.accounts ?? demoAccounts;
  const [remote, setRemote] = useState<Issue[]>([]);
  const [error, fail] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, lock] = useState(false);
  const [plan, show] = useState<MobilePlan>();
  const [revision, updateRevision] = useState(() => ({
    version: data?.draft.version ?? 0,
    rows,
  }));
  const [saveError, setSaveError] = useState("");
  const dirty = !!data && revision.rows !== rows;
  const errors = [...checkSheet(rows, clips, accounts, now, !!data), ...remote];
  const count = rows.length;
  const ref = data
    ? { group: data.group, id: data.draft.id, version: revision.version }
    : null;
  useEffect(() => {
    if (data) return;
    try {
      localStorage.setItem(key, JSON.stringify(draft));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, [draft, key, data]);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now() + offset), 10000);
    return () => clearInterval(timer);
  }, [offset]);
  useEffect(() => {
    setRemote([]);
    fail("");
    setSaveError("");
  }, [rows]);
  // Keep one write in flight. A newer edit is saved only after receiving its predecessor's revision.
  useEffect(() => {
    if (!dirty || saving || saveError || busy) return;
    const timer = setTimeout(() => {
      setSaving(true);
      api<{ version: number }>(base + "/draft", {
        method: "POST",
        body: { ...ref, rows },
        timeoutMs: 15000,
      })
        .then(({ version }) => updateRevision({ version, rows }))
        .catch((e) => setSaveError(message(e)))
        .finally(() => setSaving(false));
    }, 450);
    return () => clearTimeout(timer);
  }, [dirty, saving, saveError, busy, rows, revision.version]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function go(step: number, number = "") {
    set({ ...draft, step, number });
    window.scrollTo(0, 0);
  }
  async function confirmPlan() {
    if (!data || dirty || busy) return;
    lock(true);
    fail("");
    try {
      const result = await api<MobilePlan>(base + "/confirm", {
        method: "POST",
        body: ref,
        timeoutMs: 15000,
      });
      show(result);
      window.scrollTo(0, 0);
    } catch (e) {
      if (e instanceof HttpError && e.code === "MOBILE_CHECK")
        setRemote(e.data.issues);
      else fail(message(e));
      window.scrollTo(0, 0);
    } finally {
      lock(false);
    }
  }
  async function cancel() {
    if (
      !data ||
      !plan ||
      !confirm("撤销整张手机计划并释放占位？不会改变电脑端的安排。")
    )
      return;
    lock(true);
    try {
      await api(base + "/cancel", {
        method: "POST",
        body: { id: plan.id, group: data.group },
        timeoutMs: 15000,
      });
      reload();
    } catch (e) {
      fail(message(e));
      lock(false);
    }
  }
  if (data && plan)
    return (
      <main className="mps">
        <div className="mp-body">
          <header>
            <a href={back}>‹ 返回</a>
            <b>{data.demo ? "演示环境" : "手机计划"}</b>
          </header>
          <h1>待发单已保存</h1>
          <p>未提交视频号，不会自动发布。请在电脑端核对并操作。</p>
          <small>单号 {plan.id}</small>
          {error && <p role="alert">{error}</p>}
          {plan.items.map((item, i) => (
            <article key={i}>
              <h2>
                {i + 1}. {item.title}
              </h2>
              {item.invalid ? (
                <em>请重新核对审批及账号</em>
              ) : (
                <>
                  <p>视频号　{item.account}</p>
                  <p>商品　{item.link}</p>
                  <strong>
                    {item.scheduledAt
                      ? beijing(item.scheduledAt).replace("T", " ") +
                        " 北京时间"
                      : "计划立即发布"}
                  </strong>
                  {item.scheduledAt !== null && item.scheduledAt <= now && (
                    <em>计划时间已过，请先核对是否已在电脑发布</em>
                  )}
                </>
              )}
            </article>
          ))}
        </div>
        <footer>
          <button disabled={busy} onClick={cancel}>
            撤销此单
          </button>
          <button disabled={busy} onClick={() => reload()}>
            返回选片
          </button>
        </footer>
      </main>
    );
  function select(ids: string[]) {
    const rows = clips
      .filter((c) => eligible(c) && ids.includes(c.id))
      .map(
        (c) =>
          draft.rows.find((r) => r.id === c.id) ?? {
            id: c.id,
            account: "",
            description: "",
            link: "",
            scheduled: false,
            time: nextTime(now),
            original: true,
            label: aiLabels[0],
          },
      );
    set({ ...draft, rows });
  }
  function patch(i: number, values: Partial<Entry>) {
    set({
      ...draft,
      rows: rows.map((r, j) => (j === i ? { ...r, ...values } : r)),
    });
  }
  function submit() {
    const at = Date.now() + offset;
    tick(at);
    if (checkSheet(rows, clips, accounts, at, !!data).length) return;
    if (data) return void confirmPlan();
    go(2, "DEMO-" + at);
  }
  const choices = clips.filter(eligible);
  const latest = Math.max(...clips.map((c) => c.batch));
  return (
    <main className="mps">
      <div className="mp-body">
        <header>
          <a href={back}>‹ 返回</a>
          {data ? (
            <>
              <b>{data.demo ? "演示环境 · 联网" : "仅保存计划"}</b>
              <button
                disabled={saving || busy}
                onClick={() => {
                  if (!dirty || confirm("放弃未保存的修改？")) reload();
                }}
              >
                重新加载
              </button>
            </>
          ) : (
            <>
              <b>演示模式</b>
              <button
                onClick={() => {
                  if (confirm("清空当前演示草稿和结果？")) {
                    set(fresh());
                    window.scrollTo(0, 0);
                  }
                }}
              >
                重置演示
              </button>
            </>
          )}
        </header>
        {data && (
          <>
            <p>
              仅保存计划，不会自动发片。实际发布前请在电脑端核对账号登录状态和排期。
            </p>
            {data.groups.length > 1 && (
              <label>
                业务组
                <select
                  disabled={dirty || busy}
                  value={data.group}
                  onChange={(e) => reload(e.target.value)}
                >
                  {data.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <small role="status">
              {saveError
                ? "草稿未保存"
                : dirty
                  ? "正在保存…"
                  : revision.version
                    ? "草稿已保存"
                    : "每组一份草稿，最多 50 条"}
            </small>
            {data.draft.removed > 0 && (
              <p role="alert">
                有 {data.draft.removed}{" "}
                项成片或账号已失效，已从表单移除，请重新核对。
              </p>
            )}
            {saveError && (
              <p role="alert">
                {saveError}{" "}
                <button onClick={() => setSaveError("")}>重试保存</button>
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            {step === 0 && data.plans.length > 0 && (
              <details>
                <summary>我的待发单（最近 {data.plans.length} 张）</summary>
                {data.plans.map((p) => (
                  <button
                    key={p.id}
                    disabled={dirty || busy}
                    onClick={() => {
                      show(p);
                      window.scrollTo(0, 0);
                    }}
                  >
                    {showTime(beijing(p.confirmedAt))} · {p.items.length} 条 ·
                    尾号 {p.id.slice(-6)}{" "}
                    {p.items.some((i) => i.invalid) ? "含失效项" : ""} ›
                  </button>
                ))}
              </details>
            )}
          </>
        )}
        <fieldset disabled={busy}>
          <nav aria-label="当前步骤">
            {["选成片", "填发布单", "待发单"].map((s, i) => (
              <span key={s} aria-current={step === i ? "step" : undefined}>
                {i + 1}　{s}
              </span>
            ))}
          </nav>
          {!saved && <p role="alert">浏览器无法保存草稿，刷新会丢失内容</p>}
          {step === 0 && (
            <>
              <h1>
                已通过成片 <small>已选 {count} 条</small>
              </h1>
              {data && !clips.length && <p>暂无已通过且高清就绪的可用成片。</p>}
              {data && !accounts.length && (
                <p>本组暂无可用视频号，请联系组长。</p>
              )}
              {choices.length > 0 && (
                <section className="mp-tools">
                  <button
                    onClick={() =>
                      select(
                        count === choices.length
                          ? []
                          : choices.slice(0, 50).map((c) => c.id),
                      )
                    }
                  >
                    {count === choices.length
                      ? "取消全选"
                      : choices.length > 50
                        ? "选前 50 条"
                        : "全选"}
                  </button>
                  <button
                    onClick={() =>
                      select(
                        choices
                          .filter((c) => c.batch === (data ? 1 : latest))
                          .slice(0, 50)
                          .map((c) => c.id),
                      )
                    }
                  >
                    {data ? "选已加载的今日通过" : "只选最新一批"}
                  </button>
                  {count > 0 && (
                    <button
                      onClick={() => {
                        if (confirm("移除已选成片和填写内容？")) select([]);
                      }}
                    >
                      清空选择
                    </button>
                  )}
                </section>
              )}
              {clips.map((c, i) => {
                const selected = rows.some((r) => r.id === c.id);
                return (
                  <div key={c.id}>
                    {(!i || clips[i - 1].batch !== c.batch) && (
                      <h3>
                        {data
                          ? c.batch
                            ? "今日通过"
                            : "更早通过"
                          : i
                            ? "更早通过"
                            : "最新一批"}
                      </h3>
                    )}
                    <button
                      className="mp-clip"
                      disabled={!eligible(c) || (!selected && count >= 50)}
                      aria-pressed={selected}
                      onClick={() =>
                        select([
                          ...rows.filter((r) => r.id !== c.id).map((r) => r.id),
                          ...(selected ? [] : [c.id]),
                        ])
                      }
                    >
                      <span className="mp-cover">
                        {c.cover ? (
                          <img alt="" src={c.cover} />
                        ) : (
                          <b aria-hidden="true">▶</b>
                        )}
                        <span>
                          {c.durationSec === null
                            ? "成片"
                            : clipTime(c.durationSec)}
                        </span>
                      </span>
                      <span>
                        <strong>{c.title}</strong>
                        <small>
                          {c.talent} · {c.groupName} · 第 {c.revision} 版
                        </small>
                        {c.hasFinal ? (
                          <small>{showTime(beijing(c.decidedAt!))} 通过</small>
                        ) : (
                          <em>高清上传中，暂不可选</em>
                        )}
                      </span>
                      <b>{selected ? "✓" : ""}</b>
                    </button>
                  </div>
                );
              })}
            </>
          )}
          {step === 0 &&
            data?.more &&
            (limit < 500 ? (
              <button
                disabled={dirty || busy}
                onClick={() => reload(data.group, true)}
              >
                加载更多成片
              </button>
            ) : (
              <p>当前显示最近 500 条及已选成片</p>
            ))}
          {step === 1 && (
            <>
              <h1>
                填写发布单 <small>共 {count} 条</small>
              </h1>
              <p>北京时间 · 定时至少提前 10 分钟，同号间隔至少 15 分钟</p>
              {!!errors.length && (
                <aside>
                  <strong>
                    {new Set(errors.map((e) => e.id)).size} 条成片需修改 ·{" "}
                    {errors.length} 处提示
                  </strong>
                  {errors.map((e) => (
                    <button
                      key={e.id + e.message}
                      onClick={() => {
                        jump(e.id);
                        document
                          .getElementById(e.id)
                          ?.scrollIntoView({ block: "start" });
                      }}
                    >
                      第 {rows.findIndex((r) => r.id === e.id) + 1} 条 ·{" "}
                      {e.message}
                    </button>
                  ))}
                </aside>
              )}
              {rows.map((r, i) => {
                const c = clips.find((c) => c.id === r.id)!;
                const account = accounts.find((a) => a.id === r.account);
                const update = (v: Partial<Entry>) => patch(i, v);
                const issues = errors.filter((e) => e.id === r.id);
                const issue = (field: string) =>
                  issues.some((e) => e.field === field);
                const date = (days: number) =>
                  beijing(now + days * 86400000).slice(0, 10);
                const later = i < count - 1;
                return (
                  <article
                    key={r.id}
                    id={r.id}
                    tabIndex={-1}
                    className={issues.length ? "mp-invalid" : ""}
                  >
                    <h2>
                      {i + 1}. {c.title}
                    </h2>
                    <small>
                      {c.talent} · {c.groupName} · 第 {c.revision} 版
                    </small>
                    <label>
                      发布账号
                      <select
                        value={r.account}
                        aria-invalid={issue("account")}
                        onChange={(e) => update({ account: e.target.value })}
                      >
                        <option value="">请选择视频号</option>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} · {a.talent}/{a.group} ·{" "}
                            {a.online === null
                              ? "在用"
                              : a.online
                                ? "正常"
                                : "已掉线"}
                          </option>
                        ))}
                      </select>
                    </label>
                    {account && (
                      <small className="mp-account">
                        {account.online === null
                          ? "登录状态待核验"
                          : account.online
                            ? "正常"
                            : "已掉线"}{" "}
                        · 今日已排 {account.today} 条定时
                      </small>
                    )}
                    {later && account && account.online !== false && (
                      <button
                        onClick={() =>
                          set({
                            ...draft,
                            rows: rows.map((v, j) =>
                              j > i ? { ...v, account: r.account } : v,
                            ),
                          })
                        }
                      >
                        后续都用这个号
                      </button>
                    )}
                    <label>
                      视频描述 <small>{lengthOf(r.description)}/500</small>
                      <textarea
                        rows={3}
                        value={r.description}
                        placeholder="写点想对观众说的话"
                        aria-invalid={issue("description")}
                        onChange={(e) =>
                          update({ description: e.target.value })
                        }
                      />
                    </label>
                    <button onClick={() => update({ description: c.copy })}>
                      {data ? "使用成片标题" : "填入默认文案"}
                    </button>
                    <label>
                      挂车商品
                      <input
                        value={r.link}
                        aria-invalid={issue("link")}
                        placeholder="商品网址或 weixinstorehs/编号"
                        onChange={(e) => update({ link: e.target.value })}
                      />
                    </label>
                    <div className="mp-tools">
                      {products.map((p) => (
                        <button
                          key={p.link}
                          aria-pressed={r.link === p.link}
                          onClick={() => update({ link: p.link })}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                    <h3>发布时间</h3>
                    <div className="mp-tools">
                      {(data
                        ? ["计划立即", "计划定时"]
                        : ["马上发", "定时发布"]
                      ).map((name, k) => (
                        <button
                          key={name}
                          aria-pressed={r.scheduled === !!k}
                          onClick={() => update({ scheduled: !!k })}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                    {r.scheduled && (
                      <>
                        <input
                          aria-label="北京时间"
                          aria-invalid={issue("time") || issue("conflict")}
                          type="datetime-local"
                          value={r.time}
                          onChange={(e) => update({ time: e.target.value })}
                        />
                        <div className="mp-tools">
                          {["今天", "明天"].map((day, k) => (
                            <button
                              key={day}
                              onClick={() =>
                                update({
                                  time:
                                    date(k) + (r.time.slice(10) || "T12:00"),
                                })
                              }
                            >
                              {day}
                            </button>
                          ))}
                          <button
                            onClick={() =>
                              update({ time: shift(r.time) || nextTime(now) })
                            }
                          >
                            顺延 +30 分钟
                          </button>
                        </div>
                        {later && (
                          <button
                            disabled={!Number.isFinite(timestamp(r.time))}
                            onClick={() =>
                              set({
                                ...draft,
                                rows: rows.map((v, j) =>
                                  j > i
                                    ? {
                                        ...v,
                                        scheduled: true,
                                        time: shift(r.time, 30 * (j - i)),
                                      }
                                    : v,
                                ),
                              })
                            }
                          >
                            后续每条顺延 30 分钟
                          </button>
                        )}
                      </>
                    )}
                    <label className="mp-check">
                      <input
                        type="checkbox"
                        checked={r.original}
                        onChange={(e) => update({ original: e.target.checked })}
                      />
                      声明原创
                    </label>
                    <label>
                      视频标注
                      <select
                        value={r.label}
                        onChange={(e) =>
                          update({ label: aiLabels[e.target.selectedIndex] })
                        }
                      >
                        {aiLabels.map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    {issues.map((e) => (
                      <em key={e.message}>{e.message}</em>
                    ))}
                  </article>
                );
              })}
            </>
          )}
          {step === 2 && (
            <>
              <h1>待发发布单已生成</h1>
              <p>演示模式 · 未真实提交视频号</p>
              <strong>单号 {number}</strong>
              {rows.map((r, i) => (
                <article key={r.id}>
                  <h2>
                    {i + 1}. {clips.find((c) => c.id === r.id)?.title}
                  </h2>
                  <p>
                    视频号　{accounts.find((a) => a.id === r.account)?.name}
                  </p>
                  <p>
                    商品{"　"}
                    {products.find((p) => p.link === r.link)?.name || r.link}
                  </p>
                  <strong>
                    {r.scheduled
                      ? r.time.replace("T", " ") + " 北京时间"
                      : "马上发（模拟）"}
                  </strong>
                </article>
              ))}
            </>
          )}
        </fieldset>
      </div>
      <footer>
        {step === 0 ? (
          <>
            <span>已选 {count} 条</span>
            <button
              disabled={!count || (!!data && !accounts.length)}
              onClick={() => go(1)}
            >
              下一步 · 填发布单 →
            </button>
          </>
        ) : step === 1 ? (
          <>
            <button disabled={busy} onClick={() => go(0)}>
              ‹ 选片
            </button>
            <button
              disabled={!!errors.length || dirty || busy}
              onClick={submit}
            >
              {data
                ? busy
                  ? "确认中…"
                  : "确认保存待发单"
                : "确认生成发布单（模拟）"}
            </button>
          </>
        ) : (
          <>
            <button onClick={() => go(1)}>重新编辑</button>
            <button
              onClick={() => {
                set(fresh());
                window.scrollTo(0, 0);
              }}
            >
              新建发布单
            </button>
          </>
        )}
      </footer>
    </main>
  );
}
