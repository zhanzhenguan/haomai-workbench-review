import { isProductLink, type aiLabels } from "../workspace/product-link.js";
import type { WorkflowReviewItem } from "../editing/workflow-review.js";

export type Clip = Pick<
  WorkflowReviewItem,
  | "id"
  | "title"
  | "talent"
  | "groupName"
  | "durationSec"
  | "revision"
  | "decidedAt"
  | "status"
  | "superseded"
  | "hasFinal"
> & {
  batch: number;
  cover: string;
  copy: string;
};
export type Account = {
  id: string;
  name: string;
  talent: string;
  group: string;
  online: boolean | null;
  today: number;
};
export type Entry = {
  id: string;
  account: string;
  description: string;
  link: string;
  scheduled: boolean;
  time: string;
  original: boolean;
  label: (typeof aiLabels)[number];
};
export type Issue = {
  id: string;
  field:
    | "selection"
    | "clip"
    | "account"
    | "link"
    | "description"
    | "time"
    | "conflict";
  message: string;
};
export const minute = 60000;
export const lengthOf = (s: string) => Array.from(s).length;
export const eligible = (c: Clip) =>
  c.status === "approved" && !c.superseded && c.hasFinal;

// datetime-local uses wall time. Always interpret it in Beijing, even on an overseas device.
export const beijing = (ms: number) =>
  new Date(ms + 8 * 60 * minute).toISOString().slice(0, 16);
export function timestamp(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return NaN;
  const ms = Date.parse(value + ":00+08:00");
  return Number.isFinite(ms) && beijing(ms) === value ? ms : NaN;
}
export const shift = (value: string, minutes = 30) => {
  const time = timestamp(value);
  return Number.isFinite(time) ? beijing(time + minutes * minute) : value;
};

export function checkSheet(
  items: Entry[],
  clips: Clip[],
  accounts: Account[],
  now: number,
  backend = false,
) {
  const errors: Issue[] = [];
  if (!items.length)
    errors.push({
      id: "",
      field: "selection",
      message: "请先选择已通过的成片",
    });
  items.forEach((item, index) => {
    const { id, account, description, link, time, scheduled } = item;
    const add = (field: Issue["field"], message: string) =>
      errors.push({ id, field, message });
    const clip = clips.find((c) => c.id === id);
    if (!clip || !eligible(clip))
      add(
        "clip",
        clip && !clip.hasFinal ? "高清成片尚未就绪" : "请选择最新已通过版本",
      );
    const user = accounts.find((a) => a.id === account);
    if (!user) add("account", "请选择视频号");
    else if (user.online === false) add("account", "账号已掉线，请换一个号");
    if (!description.trim() || lengthOf(description) > 500)
      add("description", "描述需填写 1～500 字");
    if (!isProductLink(link.trim()) || (backend && placeholderLink(link)))
      add("link", link.trim() ? "请检查商品链接格式" : "请添加挂车商品");
    if (!scheduled) return;
    const at = timestamp(time);
    if (!Number.isFinite(at) || at - now < 10 * minute)
      add("time", "请选择至少 10 分钟后的有效时间");
    if (!user) return;
    for (let j = 0; j < index; j++) {
      const other = items[j];
      if (
        other.scheduled &&
        other.account === account &&
        Math.abs(at - timestamp(other.time)) < 15 * minute
      ) {
        const conflict = (n: number) =>
          "与第 " + n + " 条同号，定时间隔不足 15 分钟";
        add("conflict", conflict(j + 1));
        errors.push({
          id: other.id,
          field: "conflict",
          message: conflict(index + 1),
        });
      }
    }
  });
  return errors;
}

export function placeholderLink(link: string) {
  try {
    return /(^|\.)invalid\.?$/i.test(new URL(link.trim()).hostname);
  } catch {
    return false;
  }
}
export type MobileDraft = {
  id: string;
  version: number;
  rows: Entry[];
  removed: number;
};
export type MobilePlan = {
  id: string;
  confirmedAt: number;
  items: {
    title: string;
    account: string;
    link: string;
    scheduledAt: number | null;
    invalid: boolean;
  }[];
};
export type MobileData = {
  groups: { id: string; name: string }[];
  group: string;
  demo: boolean;
  now: number;
  clips: Clip[];
  accounts: Account[];
  products: { name: string; link: string }[];
  draft: MobileDraft;
  plans: MobilePlan[];
  more: boolean;
};
