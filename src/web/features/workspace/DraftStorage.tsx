import {useState} from 'react';
import {Sheet} from '../../components/ui';
import type {WorkspaceController} from './WorkspaceController';
import type {DraftStorageSnapshot,DraftCleanupResult} from '../../../shared/publish/draft-storage';
import '../../styles/workspace/DraftStorage.css';
const gb=(bytes:number)=>(Math.max(0,bytes)/1024**3).toFixed(2)+' GB';
const date=(value:string)=>value?new Date(value).toLocaleDateString('zh-CN'):'日期未记录';
export function DraftStorageBar({controller:c}:{controller:WorkspaceController}){
  const [open,setOpen]=useState(false),[snapshot,setSnapshot]=useState<DraftStorageSnapshot>(),[selection,setSelection]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<DraftCleanupResult>();
  const refresh=async()=>{const value=await c.refreshDraftStorage(true);setSnapshot(value);return value;};
  const show=async()=>{setOpen(true);setSelection([]);setResult(undefined);setError('');setBusy(true);c.setState({jyClosed:false});try{await refresh();}catch(e){setError(e instanceof Error?e.message:'暂时没读到草稿，请重试');}finally{setBusy(false);}};
  const clean=async()=>{if(!selection.length||!c.state.jyClosed||busy)return;setBusy(true);setError('');try{const h=c.host();if(!h?.drafts)throw Error('请更新好麦后再清理草稿');const value=await h.drafts.clean({videoIds:selection,requireJianyingClosed:true});setResult(value);if(!value.cancelled)setSelection(value.results.filter(r=>!r.cleaned).map(r=>r.videoId));await refresh();}catch(e){setError(e instanceof Error?e.message:'这次没清完，请重试');}finally{setBusy(false);}};
  const reimport=async(id:string)=>{if(busy||c.state.importing)return;setBusy(true);setError('');try{await c.reimportDraft(id);await refresh();}catch(e){setError(e instanceof Error?e.message:'重新导入没有完成，请重试');}finally{setBusy(false);}};
  const supported=c.supportsDraftReimport();
  const rows=snapshot?.rows||[],picked=rows.filter(r=>selection.includes(r.videoId)),summary=c.state.draftStorage as DraftStorageSnapshot|undefined;
  return <><div className="draft-storage-bar"><button className="bs sm" type="button" onClick={()=>void show()}>清理草稿</button>{summary?.lowSpace&&<button className="link draft-space-hint" type="button" onClick={()=>void show()}>{summary.drive} 盘只剩 {(summary.freeBytes/1024**3).toFixed(1)} GB，可以清理用不到的草稿</button>}</div>
    {open&&<Sheet title="清理草稿" sub="只列好麦导进剪映的草稿，想清哪条就勾哪条" onClose={()=>{if(!busy)setOpen(false);}} footer={<div className="draft-clean-footer"><span>已勾选 {picked.length} 条 · {gb(picked.reduce((n,r)=>n+r.bytes,0))}</span><button className="bp sm" type="button" disabled={busy||!picked.length||!c.state.jyClosed||picked.some(r=>r.error)} onClick={()=>void clean()}>{busy?'正在处理…':'清理所选'}</button></div>}>
      <div className="draft-space-summary"><b>{snapshot?`${snapshot.drive} 盘还剩 ${gb(snapshot.freeBytes)}`:'正在读取草稿…'}</b><button className="link sm" type="button" disabled={busy} onClick={()=>setSelection(rows.filter(r=>r.state==='已发'&&!r.error).map(r=>r.videoId))}>勾上已发的</button></div>
      {c.state.importNotice&&<p className="draft-clean-message" role="status">{c.state.importNotice}</p>}
      {error&&<p className="draft-clean-message" role="alert">{error}</p>}
      {result&&!result.cancelled&&<div className="draft-clean-message" role="status"><b>清了 {result.cleaned} 条，腾出 {gb(result.freedBytes)}，现在还剩 {gb(result.freeBytes)}</b>{result.results.map(r=><p key={r.videoId}>{rows.find(row=>row.videoId===r.videoId)?.title||'这条草稿'}：{r.message}</p>)}</div>}
      {result?.cancelled&&<p className="note" role="status">已取消，草稿没有清理</p>}
      <div className="draft-clean-rows" aria-label="好麦导入的草稿">{rows.map(r=><label className="draft-clean-row" key={r.videoId}><input type="checkbox" aria-label={'选择 '+r.title} checked={selection.includes(r.videoId)} disabled={busy||!!r.error} onChange={()=>setSelection(selection.includes(r.videoId)?selection.filter(id=>id!==r.videoId):[...selection,r.videoId])}/><span><b>{r.title}</b><small>{r.state} · {date(r.importedAt)}{r.presence==='missing'?' · 草稿已不在':r.presence==='cleaned'?' · 草稿已清理':''}</small>{r.error&&<small>{r.error}</small>}</span><span>{gb(r.bytes)}</span><button className="bs sm" type="button" disabled={busy||!!c.state.importing||!supported} title={supported?undefined:"更新好麦后可重导"} onClick={e=>{e.preventDefault();e.stopPropagation();void reimport(r.videoId);}}>重新导入剪映</button></label>)}{!busy&&!rows.length&&<p className="note">这里还没有好麦导入的草稿</p>}</div>
      <label className="draft-clean-closed"><input type="checkbox" disabled={busy} checked={!!c.state.jyClosed} onChange={e=>c.setState({jyClosed:e.target.checked})}/>我已保存并关掉剪映</label>
    </Sheet>}</>;
}
