import { z } from "zod";
import { INTRO_MAX_BYTES } from "../../../shared/intro.js";

export const introUuid = z.string().uuid();
export const introTalentUuid = introUuid.transform(id => id.toLowerCase());
export const introKindSchema = z.enum(["general", "talent"]);
export const introTypeFields = { kind: introKindSchema.optional(), talentId: introTalentUuid.nullable().optional() };

export const introPreviewQuery = z.object({ until: z.coerce.number().int(), proof: z.string().max(64), via: z.string().optional() });
export const introListQuery = z.object({
  accountId: introUuid.optional(),
  kind: z.enum(["all", "general", "talent"]).optional(),
  talentId: introTalentUuid.optional(),
});
export const introUploadInput = z.object({
  filename: z.string().trim().min(1).max(250),
  mime: z.enum(["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/x-msvideo", "video/mpeg"]),
  bytes: z.number().int().positive().max(INTRO_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  durationMs: z.number().int().positive().safe(),
  width: z.number().int().positive().safe(),
  height: z.number().int().positive().safe(),
  coverBytes: z.number().int().positive().max(5 * 1024 * 1024),
  guessTalent: z.boolean().optional(),
  ...introTypeFields,
}).strict();
export const introPatchInput = z.object({ product: z.string().max(200).optional(), ...introTypeFields }).strict()
  .refine(i => i.product !== undefined || i.kind !== undefined || i.talentId !== undefined);

export type IntroListQuery = z.infer<typeof introListQuery>;
export type IntroUploadInput = z.infer<typeof introUploadInput>;
export type IntroPatchInput = z.infer<typeof introPatchInput>;