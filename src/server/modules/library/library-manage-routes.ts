import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {LedgerDatabase} from '../../db.js';
import {getManage,manageAccountDetail,manageAccountIssues,manageQuery,overviewSecondary} from './library-manage.js';

export function registerManage(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,photo:(key:string|null)=>string|null){
 app.get('/api/manage',{preHandler:auth},async req=>getManage(db,req.auth!.user,now(),manageQuery.parse(req.query),photo));
 app.get('/api/manage/overview',{preHandler:auth},async req=>{
  const {group,...input}=manageQuery.extend({group:z.string().max(128).optional()}).parse(req.query);
  return overviewSecondary(db,req.auth!.user,now(),input,group);
 });
 app.get('/api/manage/accounts/:accountId/issues',{preHandler:auth},async req=>{
  const at=now(),actor=req.auth!.user,id=z.string().uuid().parse((req.params as {accountId:string}).accountId),input=manageQuery.parse(req.query);
  return manageAccountIssues(db,actor,at,id,input);
 });
 app.get('/api/manage/accounts/:accountId',{preHandler:auth},async req=>{
  const input=manageQuery.parse(req.query),at=now(),actor=req.auth!.user,id=z.string().uuid().parse((req.params as {accountId:string}).accountId);
  return manageAccountDetail(db,actor,at,id,input);
 });
}