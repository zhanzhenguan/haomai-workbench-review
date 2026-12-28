import {api} from './api';
import {withWebUpload} from '../app/build-refresh';
import {cloneLibraryHost} from '../features/clone/clone-types';

export type ImageKind='front'|'back'|'detail';
export const imageLabels:Record<ImageKind,string>={front:'正面',back:'背面',detail:'细节'};
export const requiredImages:ImageKind[]=['front','back','detail'];
export interface ProductImage {id:string;kind:ImageKind;url:string;thumbUrl:string;status:'approved'}
export interface LibraryProduct {id:string;name:string;aliases:string[];price:number|null;status:'ready'|'missing';missing:ImageKind[];images:ProductImage[]}
export interface LibraryOutfit {id:string;name:string;sort:number;url:string|null;thumbUrl:string|null;avatarUrl?:string|null}
export interface LibraryTalent {id:string;name:string;voice:{url:string;seconds:number}|null;defaultOutfitId:string|null;outfits:LibraryOutfit[];accounts:{id:string;name:string;groupId:string;outfitId:string|null}[]}
export interface LibraryAccount {id:string;name:string;groupId:string;talentId?:string|null;outfitId?:string|null}
export interface UploadState {phase:'uploading'|'processing'|'done'|'error';percent:number;message:string;status?:string}
export interface UploadTicket {id:string;uploadId:string;url:string;headers:Record<string,string>;expiresAt:number}
export const getProducts=(q='')=>api<{items:LibraryProduct[]}>('/library/products?q='+encodeURIComponent(q));
export const getTalents=()=>api<{items:LibraryTalent[]}>('/library/talents');
export const approvedImage=(p:LibraryProduct,kind:ImageKind)=>p.images.find(i=>i.kind===kind&&i.status==='approved');
export const visibleImage=(p:LibraryProduct,kind:ImageKind)=>approvedImage(p,kind);
export const isLibraryManager=(user:{role:string})=>['admin','leader'].includes(user.role);
export const libraryWrite=<T=any>(path:string,body:any={},method='POST')=>api<T>('/library'+path,{method,body});

export async function imageMetadata(file:File){
 if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('请放 JPG、PNG 或 WebP 图片');
 if(!file.size||file.size>20*1024*1024)throw Error('图片最多 20 MB');
 const image=await createImageBitmap(file).catch(()=>{throw Error('图片打不开，请重新选图');});
 const {width,height}=image;image.close();
 if(width>12000||height>12000||width*height>40000000)throw Error('图片尺寸太大，请缩小后再传');
 return {mime:file.type,bytes:file.size,width,height};
}
export async function voiceMetadata(file:File){
 if(!/\.wav$/i.test(file.name)||!file.size||file.size>10*1024*1024)throw Error('请选择 10 MB 以内、5–30 秒的 WAV 声音');
 const data=new DataView(await file.arrayBuffer()),str=(at:number,n:number)=>Array.from({length:n},(_,i)=>String.fromCharCode(data.getUint8(at+i))).join('');
 if(data.byteLength<44||str(0,4)!=='RIFF'||str(8,4)!=='WAVE')throw Error('请上传 WAV 声音');
 let rate=0,bytes=0,format=0;
 for(let at=12;at+8<=data.byteLength;){const size=data.getUint32(at+4,true);if(at+8+size>data.byteLength)throw Error('WAV 文件不完整');if(str(at,4)==='fmt '&&size>=16){format=data.getUint16(at+8,true);rate=data.getUint32(at+16,true);}if(str(at,4)==='data')bytes+=size;at+=8+size+(size%2);}
 const seconds=bytes/rate;if(![1,3].includes(format)||!Number.isFinite(seconds)||seconds<5||seconds>30)throw Error('声音样本请用 5–30 秒的 PCM 或浮点 WAV');
 return {mime:'audio/wav',bytes:file.size,seconds};
}
// The browser sends files through our server: the bucket is in another cloud account and has no CORS for our site.
// Haomai's native upload and the import script still PUT to ticket.url directly.
export async function putLibraryFile(ticket:UploadTicket,file:File,onProgress:(percent:number)=>void):Promise<void>{
 try{await api('/library/uploads/'+ticket.uploadId+'/file',{method:'POST',file,timeoutMs:120000,onUploadProgress:onProgress});}
 catch(error:any){if(error?.code==='TIMEOUT')throw Error('上传超时，请重新上传');if(error?.code==='NETWORK')throw Error('没传上去，请检查网络后重新上传');throw error;}
}
export function uploadLibraryFile(path:string,ready:(ticket:UploadTicket)=>string,file:File,body:object,onState:(state:UploadState)=>void,put=putLibraryFile){
 return withWebUpload(async()=>{
  onState({phase:'uploading',percent:0,message:'传到云上'});
  try{const ticket=await libraryWrite<UploadTicket>(path,body);await put(ticket,file,percent=>onState({phase:'uploading',percent,message:'传到云上'}));
   onState({phase:'processing',percent:100,message:/\.wav$/i.test(file.name)?'核对声音…':'做小图…'});const result=await libraryWrite(ready(ticket),{uploadId:ticket.uploadId});
   onState({phase:'done',percent:100,message:'已换',status:result.status});return result;
  }catch(error){onState({phase:'error',percent:0,message:'没传成功，可以重新选图'});throw error;}
 });
}
export async function uploadProductImage(productId:string,kind:ImageKind,file:File,onState:(state:UploadState)=>void){
 const host=cloneLibraryHost();
 if(host){onState({phase:'uploading',percent:0,message:'好麦正在上传…'});try{const result=await host.product({productId,upload:{kind,file}});onState({phase:'done',percent:100,message:'已换',status:result.upload?.status});return result;}catch(error){onState({phase:'error',percent:0,message:'没传成功，可以重新选图'});throw error;}}
 const metadata=await imageMetadata(file);return uploadLibraryFile('/products/'+productId+'/images',t=>'/images/'+t.id+'/ready',file,{kind,...metadata},onState);
}
