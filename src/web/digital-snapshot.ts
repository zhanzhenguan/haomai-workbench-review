// The host sends JSON-shaped DTOs. Keep string leaves (including thumbnails) as-is;
// comparing unchanged state must not stringify and allocate all base64 images again.
export function sameDigitalSnapshot(a:any,b:any):boolean{
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&sameDigitalSnapshot(a[key],b[key]));
}
export function captureDigitalSnapshot(value:any):any{
  if(!value||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(captureDigitalSnapshot);
  return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,captureDigitalSnapshot(entry)]));
}
