import {useState} from 'react';
import {editingHelpReasonLimit} from '../../../shared/editing/editing-dist-ui';
import {api} from '../../utils/api';
import type {CompanySnapshots} from '../../utils/company-snapshots';

export function CloseEditingHelpButton({label,message,className,submit}:{
  label:string;message:string;className:string;submit:(reason:string)=>Promise<void>;
}){
  const [editing,setEditing]=useState(false),[reason,setReason]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const length=[...reason.trim()].length,tooLong=length>editingHelpReasonLimit;
  function reset(){setEditing(false);setReason('');setError('');}
  async function confirm(){
    if(busy||tooLong)return;
    setBusy(true);setError('');
    try{await submit(reason.trim());reset();}
    catch(err){setError(err instanceof Error?err.message:'关闭失败，请重试');}
    finally{setBusy(false);}
  }
  if(!editing)return <button type="button" className={className} onClick={()=>setEditing(true)}>{label}</button>;
  return <span className="editing-help-confirm" role="group" aria-label={message}>
    <b>{message}</b>
    <label>关闭原因（选填，最多 {editingHelpReasonLimit} 字）
      <textarea rows={2} autoFocus value={reason} disabled={busy} aria-invalid={tooLong} onChange={e=>setReason(e.target.value)}/>
    </label>
    {tooLong&&<small role="alert">已填 {length} 字，请缩到 {editingHelpReasonLimit} 字以内</small>}
    {error&&<small role="alert">{error}</small>}
    <span><button type="button" disabled={busy} onClick={reset}>取消</button>{' '}
      <button type="button" disabled={busy||tooLong} onClick={()=>void confirm()}>{busy?'正在关闭…':'确认关闭'}</button></span>
  </span>;
}

export function CloseStaleEditingHelp({group,count,store}:{group:{id:string;name:string};count:number;store:CompanySnapshots}){
  async function submit(reason:string){
    await api('/editing/dist/groups/'+encodeURIComponent(group.id)+'/help/close-stale',{method:'POST',body:{reason}});
    store.helpClosed();
  }
  return <CloseEditingHelpButton label="一键关掉旧求助" className="close-stale-help"
    message={`关掉${group.name}超过 48 小时的 ${count} 条旧求助？挡开工的求助会继续保留。`} submit={submit}/>;
}
