export const MEDIA_RENEW_MARGIN=10*60*1000;
export function mediaExpiresAt(value:string):number{
 // Most strings in a 3300-film response are titles/ids, not signed media URLs.
 // All supported signature times live in the query string; avoid URL parsing
 // for those ordinary strings on every conditional read.
 if(!value.includes('?'))return Infinity;
 try{const url=new URL(value,'https://local.invalid');const t=Number(url.searchParams.get('t'));if(t>0)return t*1000;
  const key=url.searchParams.get('q-key-time')||url.searchParams.get('q-sign-time');if(key)return Number(key.split(';')[1])*1000;
 }catch{}return Infinity;
}
export function responseMediaExpiry(value:unknown):number{
 if(typeof value==='string')return mediaExpiresAt(value);if(!value||typeof value!=='object')return Infinity;
 return Math.min(Infinity,...Object.entries(value).map(([key,child])=>key==='expiresAt'&&typeof child==='number'?child:responseMediaExpiry(child)));
}
export function stableMediaSource(old:string,next:string,failed=false,now=Date.now()):string{
 return mediaObjectPath(old)!==mediaObjectPath(next)||failed||mediaExpiresAt(old)-now<=MEDIA_RENEW_MARGIN?next:old;
}
export function mediaObjectPath(s:string){try{const u=new URL(s,'https://local.invalid');return u.origin+u.pathname;}catch{return s;}}
