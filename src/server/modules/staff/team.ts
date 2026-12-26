import {accountUsedBy} from '../../auth/account-identity.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError, DAY, getUser, type UserRow } from '../../auth/auth.js';
import type { Config } from '../../infra/config.js';
import type { LedgerDatabase } from '../../db.js';
import type { Issue, Member, Period, TeamDashboard } from '../../../shared/core/dashboard.js';
import { dayStart, periodStart, shiftPeriod } from '../dashboard/dashboard.js';
import { dashboardMetrics } from '../dashboard/dashboard-metrics.js';
import { isTeamLead, isTeamMember } from '../../auth/team-access.js';
import {calculateVideoData,videoMemberMetrics} from '../video/video-data.js';
import {readDashboardInWorker,type DashboardWorkers} from '../dashboard/dashboard-workers.js';

const requireLead = (actor: UserRow) => {
  if (!isTeamLead(actor)) throw new ApiError(403, 'FORBIDDEN', '只有小组长能看');
};
const emptyCover = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='640'%3E%3C/svg%3E";

export function getTeam(db: LedgerDatabase, config: Pick<Config,'stuckHours'|'readyHours'|'idleDays'>, actor: UserRow, now: number, period: Period): TeamDashboard {
  requireLead(actor);
  const users = [actor, ...(db.prepare(
    "SELECT u.*,g.name AS group_name FROM users u JOIN groups g ON g.id=u.group_id WHERE u.team_lead_id=? AND u.group_id=? AND u.demo=? AND g.demo=u.demo AND u.role='member' AND u.team_lead=0 AND u.status='active' ORDER BY u.created_at,u.id",
  ).all(actor.id, actor.group_id, actor.demo) as UserRow[])];
  const ids = new Set(users.map(u=>u.id));
  const { videosByOwner, accounts, metric, stats } = dashboardMetrics(db, now, ids, config.stuckHours);
  const start = periodStart(now,period), end = shiftPeriod(start,period,1), today = dayStart(now);
  const issues: Issue[] = [];
  const add = (key:string, values:unknown, rest:Omit<Issue,'key'|'fingerprint'|'resolved'>) => issues.push({
    ...rest, key, fingerprint:createHash('sha256').update(JSON.stringify(values)).digest('hex'), resolved:false,
  });
  for (const user of users.slice(1)) {
    const late = (videosByOwner.get(user.id)??[]).filter(v=>v.status==='ready' && !v.expired && (v.ready_at ?? v.submitted_at)<now-config.readyHours*3600000);
    if (late.length) add('ready:'+user.id,late.map(v=>[v.id,v.ready_at]),{
      kind:'warn', title:`${user.name} 有 ${late.length} 条可以发，${config.readyHours===24?'一天多没发':`超过 ${config.readyHours} 小时没发`}`,
      sub:[...new Set(late.map(v=>v.product))].slice(0,2).join('、'), action:'member',targetId:user.id,act:'催一下',big:'催一下'+user.name,
    });
    for (const account of accounts.filter(a=>accountUsedBy(a,user.id) && (a.last_published_at ?? user.created_at)<=now-config.idleDays*DAY))
      add('idle:'+account.id,[account.id,account.last_published_at],{
        kind:'warn',title:account.name+' '+config.idleDays+' 天没发',sub:user.name+' 的号',
        action:'member',targetId:user.id,act:'催一下',big:'催一下'+user.name,
      });
  }
  issues.sort((a,b)=>Number(b.key.startsWith('ready:'))-Number(a.key.startsWith('ready:'))||a.key.localeCompare(b.key));
  const videoData=calculateVideoData(db,users,now,false,stats);
  const members: Member[] = users.map(user=>{
    const m = metric(new Set([user.id]),start,end), own = issues.filter(i=>i.targetId===user.id);
    const late = own.some(i=>i.key.startsWith('ready:'));
    const idle = own.filter(i=>i.key.startsWith('idle:')).length;
    return {
      ...m,...videoMemberMetrics(videoData,user.id),id:user.id,name:user.name,role:user.role,status:user.status,groupId:user.group_id!,groupName:user.group_name!,
      teamLead:!!user.team_lead,teamLeadId:user.team_lead_id,teamLeadName:user.id===actor.id?null:actor.name,
      lastSeenAt:(db.prepare('SELECT MAX(last_seen_at) AS t FROM clients WHERE user_id=?').get(user.id) as {t:number|null}).t,
      accounts:accounts.filter(a=>accountUsedBy(a,user.id)).map(a=>a.name),kind:own.length?'warn':'ok',
      tag:late?(config.readyHours===24?'一天多没发':'等着发'):idle?idle+' 个号停更':'正常',
      msg:user.id===actor.id?'':m.ready?`${user.name}，你有 ${m.ready} 条可以发，打开好麦核对后发出去，发完看一眼数据。`:'今天的片子和视频号记得核对一下，有需要及时跟我说。',
      lastNudgeAt:(db.prepare('SELECT MAX(created_at) AS t FROM nudges WHERE target_id=?').get(user.id) as {t:number|null}).t,
      films:[...(videosByOwner.get(user.id)??[])].sort((a,b)=>b.submitted_at-a.submitted_at || a.id.localeCompare(b.id)).slice(0,4).map(v=>({
        id:v.id,img:v.cover_path||emptyCover,product:v.product,
        st:({making:'正在做',ready:'可以发',in_jianying:'剪映里',published:'已发',discarded:'已放弃'} as Record<string,string>)[v.status],cls:v.status==='ready'?'gold':'',
      })),
    };
  });
  return {now,period,start,end,groupName:actor.group_name!,members,total:metric(ids,start,end),issues,
    remindIds:members.slice(1).filter(m=>m.ready>0 && metric(new Set([m.id]),today,today+DAY).pub===0).map(m=>m.id),people:members.length};
}

export function registerTeam(app:FastifyInstance, db:LedgerDatabase, config:Config, now:()=>number, auth:(req:FastifyRequest)=>Promise<void>,workers?:DashboardWorkers) {
  app.get('/api/team',{preHandler:auth},async (req,reply)=>{
    requireLead(req.auth!.user);
    const {period} = z.object({period:z.enum(['day','week','month']).default('day')}).parse(req.query);
    if(workers?.available&&!db.inTransaction){
      const data=await readDashboardInWorker(workers,db,req,reply,now,'team',period,now());
      if(reply.raw.destroyed)return reply;
      if(data)return data;
      await auth(req);
      requireLead(req.auth!.user);
    }
    return getTeam(db,config,req.auth!.user,now(),period);
  });
  app.post('/api/team/nudges',{preHandler:auth},async req=>{
    const actor = req.auth!.user;
    requireLead(actor);
    const input = z.object({messages:z.array(z.object({targetId:z.string().uuid(),text:z.string().min(1).max(5000)}).strict()).min(1).max(100)}).strict().parse(req.body);
    db.transaction(()=>{
      for (const m of input.messages) {
        const target = getUser(db,m.targetId);
        if (!isTeamMember(actor,target)) throw new ApiError(403,'FORBIDDEN','只能催自己带的人');
        db.prepare('INSERT INTO nudges VALUES (?,?,?,?,?,?)').run(randomUUID(),actor.id,target!.id,m.text,now(),target!.demo);
      }
    })();
    return {ok:true};
  });
}
