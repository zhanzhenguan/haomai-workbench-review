import type {HaomaiBridge} from '../../lib/bridge';
export type DownloadFolder={folderRef:string;path:string};
export type WorkspaceDownloadRow={id:string;fileKey:string;displayName?:string;product:string};
export type WorkspaceDownloadResult={videoId:string;name:string;ok:boolean;path?:string;code?:string;reason?:string;retry?:boolean;fix?:string};
export function downloadFailure(code:string,reason=''){
  if(code==='FULL_VIDEO_MISSING')return {reason:'只有剪映草稿',fix:'导出成片后再下',retry:false};
  if(['LOCAL_VIDEO_MISSING','FILE_UNKNOWN'].includes(code))return {reason:'文件不在了',retry:false};
  // Host 1.2.31 folds transient I/O (including busy/network errors) into this
  // code with a plain-language reason. Unknown or repair-required codes cannot
  // be retried just because their text contains words such as "连接" or "占用".
  if(code==='LOCAL_VIDEO_PENDING')return {reason:reason||'成片还没保存到本机',retry:true};
  return {reason:reason||'文件不在了',retry:code==='LOCAL_VIDEO_FAILED'};
}
export async function downloadWorkspaceVideos(host:HaomaiBridge,items:WorkspaceDownloadRow[],folder:DownloadFolder|null,
  progress:(results:WorkspaceDownloadResult[],folder:DownloadFolder|null)=>void,
  control:{stopped?:boolean;onStart?:(id:string)=>void}={}){
  const results:WorkspaceDownloadResult[]=[];
  // One result per call gives visible progress without a new host event contract.
  // The host remembers the folder selected by the first call; subsequent calls
  // supply that reference, so there is only one native folder prompt per batch.
  for(const [index,item] of items.entries()){
    if(control.stopped)return {results,folder,remaining:items.slice(index),stopReason:'stop' as const};
    control.onStart?.(item.id);
    const name=item.displayName||item.product||'成片';
    try{
      let response=await host.downloadVideos!({items:[{videoId:item.id,fileKey:item.fileKey,suggestedName:name+'.mp4'}],...(folder?{folderRef:folder.folderRef}:{})});
      folder=response.folder;
      if(response.results[0]?.code==='MAKE_DOWNLOAD_FOLDER'){
        folder=await host.downloadFolder!();
        response=await host.downloadVideos!({items:[{videoId:item.id,fileKey:item.fileKey,suggestedName:name+'.mp4'}],...(folder?{folderRef:folder.folderRef}:{})});
        folder=response.folder;
      }
      const result=response.results[0];
      if(result?.code==='LOCAL_DISK_FULL')return {results,folder,remaining:items.slice(index),stopReason:'full' as const};
      if(response.cancelled)return {results,folder,remaining:items.slice(index),stopReason:'cancelled' as const};
      results.push({videoId:item.id,name,ok:!!result?.ok,...(result?.ok?{path:result.path}:{code:result?.code,...downloadFailure(result?.code||'',result?.reason)})});
      if(result?.code==='ACCOUNT_CHANGED'){
        progress([...results],folder);return {results,folder,remaining:[],stopReason:'account' as const};
      }
    }catch(error){
      const failure=error as {code?:string;reason?:string};
      if(failure?.code==='LOCAL_DISK_FULL')return {results,folder,remaining:items.slice(index),stopReason:'full' as const};
      results.push({videoId:item.id,name,ok:false,code:failure?.code,...downloadFailure(failure?.code||'',failure?.reason)});
      if(failure?.code==='ACCOUNT_CHANGED'){
        progress([...results],folder);return {results,folder,remaining:[],stopReason:'account' as const};
      }
    }
    progress([...results],folder);
  }
  return {results,folder,remaining:[],stopReason:control.stopped?'stop' as const:undefined};
}
