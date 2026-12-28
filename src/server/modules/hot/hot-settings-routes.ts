import type {FastifyInstance, FastifyRequest} from 'fastify';
import {ApiError, audit} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {hotSettingsInput, hotSettingsKey, hotThreshold} from './hot-ranking.js';

export function registerHotSettings(app:FastifyInstance,db:LedgerDatabase,now:()=>number,admin:(req:FastifyRequest)=>Promise<void>) {
  app.get('/api/admin/hot-settings',{preHandler:admin},async()=>({sharesThreshold:hotThreshold(db)}));
  app.put('/api/admin/hot-settings',{preHandler:admin},async req=>{
    const value=hotSettingsInput.parse(req.body);
    if(req.auth!.user.role!=='admin') throw new ApiError(403,'FORBIDDEN','只有管理员可以改爆款门槛');
    db.transaction(()=>{
      db.prepare('INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at').run(hotSettingsKey,JSON.stringify(value),now());
      audit(db,req.auth!.user,'hot_settings',hotSettingsKey,value,now());
    })();
    return value;
  });
}