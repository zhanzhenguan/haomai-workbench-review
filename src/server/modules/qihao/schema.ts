import { z } from "zod";
import { uuid } from "../../../shared/workspace/workspace.js";
import { QIHAO_COVER_MAX_BYTES } from "../../../shared/core/qihao.js";

export const context = z.object({ groupId: z.string().min(1).max(100), talentId: uuid });
export const entries = context.extend({
  items: z.array(z.discriminatedUnion("platform", [
    z.object({ platform: z.enum(["douyin", "wechat"]), url: z.string().max(16384) }).strict(),
    z.object({ platform: z.literal("file"), title: z.string().trim().min(1).max(200) }).strict(),
  ])).min(1).max(100),
}).strict();
export const proof = z.object({
  dedupKey: z.string().trim().min(1).max(512), title: z.string().trim().min(1).max(2000), caption: z.string().max(12000),
  likes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192),
  videoKbps: z.number().int().nonnegative().max(10_000_000), duration: z.number().positive().max(86400),
  videoBytes: z.number().int().positive().max(2 * 1024 ** 3), coverBytes: z.number().int().positive().max(QIHAO_COVER_MAX_BYTES),
}).strict();
export const sourceIdParams = z.object({ id: uuid });
export const sourceFailureInput = z.object({ reason: z.string().trim().min(1).max(300) }).strict();

export type EntriesInput = z.infer<typeof entries>;
export type SourceItems = EntriesInput["items"];
export type ProofInput = z.infer<typeof proof>;