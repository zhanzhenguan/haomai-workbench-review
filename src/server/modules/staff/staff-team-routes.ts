import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError, getUser } from '../../auth/auth.js';
import type { Config } from '../../infra/config.js';
import type { LedgerDatabase } from '../../db.js';
import { isTeamMember } from '../../auth/team-access.js';
import {readDashboardInWorker,type DashboardWorkers} from '../dashboard/dashboard-workers.js';
import { getTeam, requireLead } from './staff-team.js';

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