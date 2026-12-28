import type {FastifyInstance,FastifyRequest} from 'fastify';
import {randomUUID} from 'node:crypto';
import {createReadStream,existsSync,lstatSync,mkdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {z} from 'zod';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError} from '../../auth/auth.js';
import {coverCache,missingCover} from './media-cover-cache.js';
export function registerCoverRoutes(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>){
  app.post('/api/workspace/hot-source/cover',{preHandler:auth,bodyLimit:4*1024*1024},async req=>{
    const part=await req.file({limits:{files:1,fields:0,parts:1,fileSize:3*1024*1024}});
    if(!part||!['image/jpeg','image/png'].includes(part.mimetype))throw new ApiError(400,'COVER_IMAGE','封面只收 JPG 或 PNG');
    let input:Buffer;try{input=await part.toBuffer();}catch{throw new ApiError(413,'COVER_LIMIT','封面原图最多 3MB');}
    if(part.file.truncated)throw new ApiError(413,'COVER_LIMIT','封面原图最多 3MB');
    let output:Buffer|undefined;
    try{const metadata=await sharp(input,{limitInputPixels:24000000,failOn:'error'}).metadata();if(!['jpeg','png'].includes(metadata.format||''))throw new Error();for(const quality of [85,70,50,32]){const candidate=await sharp(input,{limitInputPixels:24000000,failOn:'error'}).rotate().resize({width:720,height:720,fit:'inside',withoutEnlargement:true}).jpeg({quality}).toBuffer();if(candidate.length<=300*1024){output=candidate;break;}}}
    catch{throw new ApiError(400,'COVER_IMAGE','封面读不了，请换一张 JPG 或 PNG');}
    if(!output)throw new ApiError(413,'COVER_LIMIT','封面清洗后仍超过 300KB');
    const dir=resolve(config.dataDir,'media');mkdirSync(dir,{recursive:true});if(lstatSync(dir).isSymbolicLink())throw new ApiError(503,'MEDIA_PATH','媒体目录暂时不可用，请找管理员');
    const id=randomUUID(),filename=id+'.jpg',file=resolve(dir,filename);writeFileSync(file,output,{flag:'wx'});
    try{db.prepare('INSERT INTO hot_source_covers VALUES(?,?,?,?,?)').run(id,req.auth!.user.id,filename,output.length,now());}
    catch(e){unlinkSync(file);throw e;}
    return {coverId:id,coverUrl:'/api/hot-source-covers/'+id};
  });
  app.get('/api/hot-source-covers/:id',{preHandler:auth},async(req,reply)=>{
    const id=z.string().uuid().parse((req.params as any).id),row=db.prepare('SELECT filename FROM hot_source_covers WHERE id=? AND user_id=?').get(id,req.auth!.user.id) as any;
    const missing=()=>{missingCover(reply);throw new ApiError(404,'NOT_FOUND','封面没找到');};
    if(!row)return missing();
    const file=resolve(config.dataDir,'media',row.filename);if(!existsSync(file)||lstatSync(file).isSymbolicLink())return missing();
    return coverCache(reply).type('image/jpeg').send(createReadStream(file));
  });
}
