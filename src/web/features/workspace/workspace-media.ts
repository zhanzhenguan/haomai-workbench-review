import {privateMedia,forgetPrivateMedia} from '../../lib/api';

// All pages share the six-transfer queue in privateMedia.
export function workspaceCover(url:string,priority:()=>number=()=>0):Promise<string>{
  return privateMedia(url,true,priority).then(async source=>{
    try{const img=new Image();img.src=source;await img.decode();return source;}
    catch(error){forgetPrivateMedia(url);throw error;}
  });
}
const localCovers=new Map<string,string>();
export function rememberLocalCover(id:string,img:string) {
  if(!img)return;
  localCovers.delete(id);localCovers.set(id,img);
  while(localCovers.size>300)localCovers.delete(localCovers.keys().next().value!);
}
export function localCover(id:string){return localCovers.get(id)||'';}
export function clearLocalCovers(){localCovers.clear();}
