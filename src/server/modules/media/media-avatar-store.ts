import { statSync } from "node:fs";
import { join } from "node:path";

export const safeAvatarId = (id: string) => /^[a-z0-9_-]{1,100}$/i.test(id);
export const avatarPath = (dataDir: string, id: string) => join(dataDir, "media", "avatars", id + ".jpg");
export function avatarAt(dataDir: string, id: string): number {
  if (!safeAvatarId(id)) return 0;
  try { return statSync(avatarPath(dataDir, id)).mtimeMs; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
}
