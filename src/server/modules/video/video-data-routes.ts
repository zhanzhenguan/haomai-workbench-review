import type {FastifyInstance, FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError, type UserRow} from '../../auth/auth.js';
import {talentBoardFilmLookup} from '../../auth/talent-board-access.js';
import type {LedgerDatabase} from '../../db.js';
import {adFilmLookup,filmAd} from '../ads/ad-data.js';
import {videoPreviewLookup} from './video-preview-storage.js';
import {videoDataTransport} from './video-data-transport.js';
import {
  assertVideoAccountRead,
  readVideoData,
  riseSettings,
  saveRiseSettings,
  talentRanking,
  workbenchReadSummary,
} from './video-data.js';

export function registerRiseSettings(app:FastifyInstance,db:LedgerDatabase,now:()=>number,admin:(req:FastifyRequest)=>Promise<void>){
  app.get('/api/admin/rise-settings',{preHandler:admin},async()=>riseSettings(db));
  app.put('/api/admin/rise-settings',{preHandler:admin},async req=>{
    if(req.auth!.user.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员可以改起量标准');
    return saveRiseSettings(db,now,req.auth!.user,req.body);
  });
}

export function registerVideoData(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,previews:(actor:UserRow)=>boolean=()=>false,talentPhoto:(key:string|null)=>string|null=()=>null){
  app.get('/api/video-data/read-summary',{preHandler:auth},async req=>workbenchReadSummary(db,req.auth!.user,now()));
  app.get('/api/video-data/talents',{preHandler:auth},async req=>{
    // Revision triggers and exact source/window boundaries govern shared results.
    return talentRanking(db,req.auth!.user.demo,now(),talentPhoto);
  });
  app.get('/api/video-data',{preHandler:auth},async req=>{
    const {talent,...input}=z.object({scope:z.enum(['me','team','group','all']).optional(),groupId:z.string().min(1).max(100).optional(),userId:z.string().uuid().optional(),talent:z.string().uuid().optional(),period:z.enum(['day','week','month']).default('day')}).strict().parse(req.query);
    const at=now(),data=readVideoData(db,req.auth!.user,at,{...input,talentId:talent},talentPhoto);
    const actor=req.auth!.user,ads=adFilmLookup(db,actor,at,input.period),preview=previews(actor)?videoPreviewLookup(db):undefined;
    const boardFilm=talent?talentBoardFilmLookup(db,actor,at,data.films):undefined;
    if(!ads&&!preview&&!talent)return videoDataTransport(data);
    const shareLink=preview||talent?db.prepare('SELECT share_url FROM video_share_links WHERE account_id=? AND external_id=?').pluck():undefined;
    return videoDataTransport({...data,films:data.films.map(film=>{
      if(!talent){const share=shareLink?.get(film.accountId,film.externalId) as string|undefined;
        return {...film,...filmAd(ads,film,actor),...(preview?{previewAvailable:!!preview(film.videoId,film.accountId,film.externalId),shareUrl:share??null}:{})};}
      let readable=boardFilm!(film.accountId,film.externalId);
      if(!readable)try{assertVideoAccountRead(db,actor,film.accountId);readable=true;}catch(error){if(!(error instanceof ApiError)||error.status!==403)throw error;}
      const share=readable?shareLink?.get(film.accountId,film.externalId) as string|undefined:undefined;
      return {...film,...filmAd(ads,film,actor),...(talent?{shareUrl:share??null}:{}),...(preview?{previewAvailable:readable&&!!preview(film.videoId,film.accountId,film.externalId)}:{})};
    })});
  });
}
