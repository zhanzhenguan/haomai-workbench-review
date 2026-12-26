import { z } from "./core/zod.js";
export const phoneSchema = z
  .string()
  .transform((v) => v.replace(/\s/g, ""))
  .pipe(z.string().regex(/^1\d{10}$/, "手机号是 11 位数字"));
export const roleSchema = z.enum(["member", "leader", "admin"]);
export const loginSchema = z
  .object({
    phone: phoneSchema,
    password: z.string().min(1, "还没填密码").max(256),
    remember: z.boolean().default(true),
    deviceId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_.:-]+$/, "设备编号请用英文字母、数字或连字符")
      .optional(),
    deviceName: z.string().trim().min(1).max(80).optional(),
    clientVersion: z.string().max(32).optional(),
  })
  .strict();
export const passwordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z
      .string()
      .min(8, "新密码至少 8 位")
      .max(128, "密码最多 128 位"),
    confirmPassword: z.string().max(128),
  })
  .strict()
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: "两次输的不一样",
    path: ["confirmPassword"],
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    message: "不能跟原密码一样",
    path: ["newPassword"],
  });
export const userSchema = z
  .object({
    name: z.string().trim().min(1, "还没填名字").max(40),
    phone: phoneSchema,
    groupId: z.string().max(64).nullable(),
    role: roleSchema.default("member"),
    status: z.enum(["active", "disabled"]).default("active"),
    teamLead: z.boolean().optional(),
    teamLeadId: z.string().max(64).nullable().optional(),
    teamMemberIds: z.array(z.string().max(64)).max(50).optional(),
    accounts: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  })
  .strict()
  .refine((v) => v.role === "admin" || v.groupId !== null, {
    message: "组员和组长需要选一个组",
    path: ["groupId"],
  });
export type Role = z.infer<typeof roleSchema>;
export type UserInput = z.infer<typeof userSchema>;
export { roleLabels } from "./core/role-labels.js";
export interface CurrentUser {
  id: string;
  name: string;
  phone: string;
  groupId: string | null;
  groupName: string | null;
  role: Role;
  status: "active" | "disabled";
  teamLead: boolean;
  mustChangePassword: boolean;
  avatarAt: number;
  /** 只有服务端对这个人的组开了云审片才会带上；没有就当没有这个功能。 */
  workflowCloudReviewEnabled?: boolean;
}
export interface Person extends CurrentUser {
  teamLeadId: string | null;
  teamLeadName: string | null;
  teamSize: number;
  accounts: string[];
  accountDetails?: {id:string;name:string;ownerId:string;ownerName:string;shared:boolean;suspected:{id:string;name:string;ownerName:string}[]}[];
  accountNotices?: string[];
  clientVersion: string | null;
  lastSeenAt: number | null;
  createdAt: number;
  old: boolean;
  online: boolean;
}
