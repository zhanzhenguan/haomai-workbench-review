import type { Account, Clip } from "../../../shared/publish/mobile-publish-sheet";

export const accounts: Account[] = [
  {
    id: "a",
    name: "小禾的餐桌",
    talent: "小禾",
    group: "一组",
    online: true,
    today: 2,
  },
  {
    id: "b",
    name: "阿南尝鲜",
    talent: "阿南",
    group: "一组",
    online: true,
    today: 0,
  },
  {
    id: "c",
    name: "晴晴爱生活",
    talent: "晴晴",
    group: "二组",
    online: false,
    today: 1,
  },
  {
    id: "d",
    name: "木木厨房",
    talent: "木木",
    group: "二组",
    online: true,
    today: 3,
  },
  {
    id: "e",
    name: "小禾好物",
    talent: "小禾",
    group: "一组",
    online: true,
    today: 1,
  },
];
export const products = [
  "牛肉丸",
  "燕麦片",
  "挂耳咖啡",
  "红枣",
  "山茶油",
  "酸奶",
].map((name, i) => ({
  name,
  link: "https://example.invalid/demo/" + (i + 1),
}));
export function demoClips(now: number): Clip[] {
  return [
    "潮汕牛肉丸，煮几分钟刚好？",
    "早八人的燕麦早餐",
    "挂耳咖啡的三种喝法",
    "红枣糯米糕怎么做",
    "山茶油拌面，一勺就香",
    "酸奶杯的夏日搭配",
  ].map((title, i) => {
    const owner = accounts[i % accounts.length];
    return {
      id: "sample-" + i,
      title,
      copy: title + " 今天和" + owner.talent + "一起试试吧。",
      groupName: owner.group,
      talent: owner.talent,
      status: "approved",
      hasFinal: i !== 2,
      superseded: false,
      batch: i < 3 ? 2 : 1,
      revision: [2, 1, 3, 1, 2, 1][i],
      durationSec: [48, 67, 32, 58, 44, 79][i],
      decidedAt: now - [5, 12, 15, 112, 127, 144][i] * 60000,
      cover: "/demo/封面/t" + (i + 1) + ".jpg",
    };
  });
}
