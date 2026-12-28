import type {MakeSource} from '../../../shared/editing/make';
// 工作台 rows give their length as `dur` ("m:ss", "" when not known) and keep the cover's own
// address in `coverSource` (`img` may already be a blob, or '' after a failed load). The picker
// reads covers with the login, as the 工作台 does, and shows no length it does not know.
const seconds=(dur:unknown)=>{const match=typeof dur==='string'?/^(\d+):(\d{2})$/.exec(dur):null;return match?Number(match[1])*60+Number(match[2]):undefined;};
export function mergeMakeSources(local:MakeSource[],items:any[]):(MakeSource&{account?:string;published?:boolean;durationUnknown?:boolean})[]{
  const result=new Map<string,MakeSource&{account?:string;published?:boolean;durationUnknown?:boolean}>(local.map(source=>[source.fileKey,source]));
  for(const item of items){
    if(!['pub','done'].includes(item.st)||!item.fileKey)continue;
    // A repost archive is publication history; its physical file belongs to the current original key.
    if(item.fileKey.startsWith('repost:'))continue;
    const previous=result.get(item.fileKey);
    const length=item.duration??(previous?.durationUnknown?undefined:previous?.duration)??seconds(item.dur);
    result.set(item.fileKey,{...previous,fileKey:item.fileKey,filename:item.filename||item.file||item.product+'.mp4',
      product:item.product||'',copy:item.script||'',duration:length??60,durationUnknown:length===undefined,videoId:item.id,
      img:item.coverSource||item.img||previous?.img,account:item.account,published:item.st==='done'} as MakeSource);
  }
  return [...result.values()];
}
