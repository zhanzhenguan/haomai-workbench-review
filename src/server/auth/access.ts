import {permissionFlags} from './permission-flags.js';
import { ApiError, type UserRow } from "./auth.js";
export function assertScope(actor: UserRow, target: UserRow | undefined) {
  if (
    !target || (permissionFlags.isolateDemo && target.demo !== actor.demo) ||
    (actor.role !== "admin" &&
      target.id !== actor.id &&
      !(actor.role === "leader" && (!permissionFlags.isolateDemo || actor.group_id) && target.group_id === actor.group_id))
  )
    throw new ApiError(403, "FORBIDDEN", "不能操作其他人的数据");
}
