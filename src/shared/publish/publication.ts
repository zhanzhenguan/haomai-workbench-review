import { z } from "../core/zod.js";
import { aiLabels, isProductLink } from "../workspace/product-link.js";

export { aiLabels, isProductLink };
export const productLink = z.string().max(2048).refine(isProductLink,
  "请填 http/https 链接、weixinstorehs/编号或 weixinstoresubhs/编号");
// Accept the previous contract's AI value when replaying an old client event.
// Keep it unchanged so the historical event hash stays stable. New UI offers seven labels.
export const aiLabel = z.enum([...aiLabels, "AI"]);
