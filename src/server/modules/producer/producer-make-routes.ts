import type { FastifyInstance, FastifyRequest } from "fastify";
import type { LedgerDatabase } from "../../db.js";
import { ApiError } from "../../auth/auth.js";
import type {RelayClient} from '../ai/ai-client.js';
import {requireAiBridge} from '../ai/ai-native-ai.js';
import {
  makeNotificationPage,
  makePolicy,
  makePreferences,
  makeRetentionSettings,
  planRemixRequest,
  saveMakePreferences,
  saveMakeRetention,
} from './producer-make.js';

export function registerMake(app: FastifyInstance, db: LedgerDatabase, now: () => number,
  auth: (request: FastifyRequest) => Promise<void>, ai: RelayClient) {
  const admin=async(request:FastifyRequest)=>{await auth(request);if(request.auth!.user.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员能看');};
  app.get('/api/workspace/make-policy',{preHandler:auth},async request=>
    makePolicy(db,request.auth!.user,request.auth!.session.device_id,request.query));
  app.get('/api/admin/make-settings',{preHandler:admin},async()=>makeRetentionSettings(db));
  app.put('/api/admin/make-settings',{preHandler:admin},async request=>saveMakeRetention(db,now,request.auth!.user,request.body));
  app.get('/api/admin/channel-notifications',{preHandler:admin},async request=>makeNotificationPage(db,request.query));
  // One click can contain segmentation, repair, plan and audit round trips.
  app.post('/api/workspace/remix/plan', {preHandler:auth, config:{rateLimit:{max:90,timeWindow:'1 minute'}}}, async (request,reply) => {
    const actor=requireAiBridge(request);
    const controller = new AbortController(), timeout = setTimeout(()=>controller.abort(),10*60*1000);
    const closed = ()=>{if(!reply.raw.writableEnded)controller.abort();};reply.raw.once('close',closed);
    try{return await planRemixRequest(db,ai,now,actor,request.body,controller.signal);}
    finally {clearTimeout(timeout);reply.raw.removeListener('close',closed);}
  });
  app.get("/api/workspace/make-prefs", {preHandler: auth}, async request => makePreferences(db,request.auth!.user.id));
  app.put("/api/workspace/make-prefs", {preHandler: auth}, async request =>
    saveMakePreferences(db,now,request.auth!.user.id,request.body));
}