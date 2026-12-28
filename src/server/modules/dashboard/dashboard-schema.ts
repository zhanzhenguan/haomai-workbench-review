import {z} from 'zod';

export const periodQuery = z.enum(["day", "week", "month"]).default("day");
export const resolutionInput = z
  .object({
    key: z.string().max(200),
    fingerprint: z.string().length(64),
  })
  .strict();
export const nudgesInput = z
  .object({
    messages: z
      .array(
        z
          .object({
            targetId: z.string().uuid(),
            text: z.string().min(1).max(5000),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const assignmentInput = z
  .object({
    videoId: z.string().uuid(),
    assigneeId: z.string().uuid(),
    videoData: z.boolean().optional(),
    note: z.string().max(1000).default(""),
  })
  .strict();
export const shareInput = z
  .object({ videoId: z.string().uuid() })
  .strict();

export type PeriodInput = z.infer<typeof periodQuery>;
export type ResolutionInput = z.infer<typeof resolutionInput>;
export type NudgesInput = z.infer<typeof nudgesInput>;
export type AssignmentInput = z.infer<typeof assignmentInput>;