import {isolatedSql,isolatedParams} from './permission-flags.js';
import { ApiError, getUser, type UserRow } from './auth.js';
import type { LedgerDatabase } from '../db.js';
import type { UserInput } from '../../shared/schema.js';

export function teamState(db: LedgerDatabase, id: string) {
  const u = getUser(db, id)!;
  return {
    teamLead: !!u.team_lead,
    teamLeadId: u.team_lead_id,
    teamMemberIds: (db.prepare('SELECT id FROM users WHERE team_lead_id=?'+isolatedSql(' AND demo=? AND group_id=?')+' ORDER BY id').all(id,...isolatedParams(u.demo,u.group_id)) as {id:string}[]).map(u=>u.id),
  };
}

// Called inside the same transaction as the user/account changes and their audit.
export function saveTeam(db: LedgerDatabase, id: string, input: UserInput, before?: UserRow) {
  const validRole = input.role === 'member' && !!input.groupId;
  const demo = (before ?? getUser(db,id)!).demo;
  const lead = input.teamLead ?? (validRole && !!before?.team_lead);
  if (lead && !validRole) throw new ApiError(400, 'TEAM_LEAD_INVALID', '小组长只能是有组的组员');
  const moved = !!before && before.group_id !== input.groupId;
  let leadId = input.teamLeadId !== undefined ? input.teamLeadId : before?.team_lead_id ?? null;
  if (input.role !== 'member' || lead || (moved && input.teamLeadId === undefined)) leadId = null;
  if (input.teamLeadId != null) {
    const target = getUser(db, input.teamLeadId, demo);
    const unchanged = before?.team_lead_id === input.teamLeadId && !moved;
    if (!validRole || lead || !target || target.id === id || target.role !== 'member' ||
        target.team_lead !== 1 || (target.status !== 'active' && !unchanged) || target.group_id !== input.groupId)
      throw new ApiError(400, 'TEAM_LEAD_INVALID', '只能选同一个组的小组长');
  }
  if (input.teamMemberIds !== undefined) {
    if (!lead) throw new ApiError(400, 'TEAM_MEMBERS_INVALID', '只有小组长能选他带的人');
    for (const memberId of input.teamMemberIds) {
      const member = getUser(db, memberId, demo);
      if (!member || member.id === id || member.group_id !== input.groupId || member.role !== 'member' || member.team_lead)
        throw new ApiError(400, 'TEAM_MEMBERS_INVALID', '只能选同一个组的普通组员，不能选自己');
    }
  }
  db.prepare('UPDATE users SET team_lead=?,team_lead_id=? WHERE id=?').run(lead ? 1 : 0, leadId, id);
  if (!lead || moved || input.teamMemberIds !== undefined)
    db.prepare('UPDATE users SET team_lead_id=NULL WHERE team_lead_id=?'+isolatedSql(' AND demo=?')).run(id,...isolatedParams(demo));
  if (input.teamMemberIds !== undefined)
    for (const memberId of new Set(input.teamMemberIds))
      db.prepare('UPDATE users SET team_lead_id=? WHERE id=?').run(id, memberId);
}

type TeamAssignment = {id:string;teamLead:number;teamLeadId:string|null};
export const teamAssignments = (db: LedgerDatabase, demo:number) => db.prepare(
  'SELECT id,team_lead AS teamLead,team_lead_id AS teamLeadId FROM users'+isolatedSql(' WHERE demo=?')+' ORDER BY id',
).all(...isolatedParams(demo)) as TeamAssignment[];

export function teamAssignmentChanges(before:TeamAssignment[],after:TeamAssignment[]) {
  const previous=new Map(before.map(u=>[u.id,u]));
  const changed=new Set(after.filter(u=>{
    const old=previous.get(u.id);
    return !old || old.teamLead!==u.teamLead || old.teamLeadId!==u.teamLeadId;
  }).map(u=>u.id));
  return {before:before.filter(u=>changed.has(u.id)),after:after.filter(u=>changed.has(u.id))};
}
