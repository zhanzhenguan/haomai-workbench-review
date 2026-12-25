import {permissionFlags} from './permission-flags.js';
import type { UserRow } from './auth.js';

export const isTeamLead = (user: UserRow) =>
  user.role === 'member' && user.team_lead === 1 && user.status === 'active' && !!user.group_id;

// Read-only team visibility. Keep publication/delegation scope in access.ts unchanged.
export const isTeamMember = (actor: UserRow, owner: UserRow | undefined) =>
  isTeamLead(actor) && !!owner && owner.id !== actor.id &&
  (!permissionFlags.isolateDemo || owner.demo === actor.demo) && owner.team_lead_id === actor.id && owner.group_id === actor.group_id &&
  owner.role === 'member' && owner.team_lead === 0 && owner.status === 'active';
