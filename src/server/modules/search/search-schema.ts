import { z } from "zod";

export const searchQuery = z.object({
  q: z.string().trim().min(1, "请输入搜索词")
    .refine(value => [...value].length <= 50, "搜索词最多 50 个字"),
});