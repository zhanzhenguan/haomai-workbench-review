// Kept apart from publication.ts so the web page can check links and list AI labels without loading zod.
/** Shared by ingest, publishing plans and product link history. Never fetches a link. */
export function isProductLink(value: string): boolean {
  if (!value || value.length > 2048 || /\s/u.test(value)) return false;
  if (/^weixinstore(?:sub)?hs\/[0-9]{1,40}$/.test(value)) return true;
  try {
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && ["http:", "https:"].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
export const aiLabels = ["无需标注", "含AI生成内容", "内容为虚构剧情仅供娱乐", "个人观点仅供参考", "内容包含营销广告", "内容为自行拍摄", "内容为转载"] as const;
