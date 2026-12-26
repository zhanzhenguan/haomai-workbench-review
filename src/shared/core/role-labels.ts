// Kept apart from schema.ts so the web page can show role names without loading zod.
export const roleLabels: Record<"member" | "leader" | "admin", string> = {
  member: "组员",
  leader: "组长",
  admin: "管理员",
};
