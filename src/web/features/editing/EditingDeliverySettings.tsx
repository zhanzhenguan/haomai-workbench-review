import {useEffect,useState} from 'react';
import type {EditingDeliveryMode,EditingDeliverySettings as Settings} from '../../../shared/editing/editing-dist-ui';
import {api} from '../../utils/api';

type Change={default:EditingDeliveryMode}|{senderId:string;mode:EditingDeliveryMode|null};
const errorMessage=(err:unknown)=>err instanceof Error?err.message:'读取或保存交付设置失败';

export function EditingDeliverySettings({group}:{group:{id:string;name:string}}){
  const path='/editing/dist/groups/'+encodeURIComponent(group.id)+'/delivery';
  const [settings,setSettings]=useState<Settings>(),[sender,setSender]=useState('');
  const [saving,setSaving]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    const request=new AbortController();
    setSettings(undefined);setError('');setMessage('');
    void api<Settings>(path,{signal:request.signal}).then(result=>{
      if(!request.signal.aborted)setSettings(result);
    }).catch(err=>{if(!request.signal.aborted)setError(errorMessage(err));});
    return ()=>request.abort();
  },[path,reload]);

  // Keep the selected sender and the save result in place while refreshing the rule.
  const ready=!!settings;
  const [refreshError,setRefreshError]=useState('');
  useEffect(()=>{
    if(saving)return;
    let pending:AbortController|undefined;
    const timer=window.setInterval(()=>{
      if(!ready){setReload(n=>n+1);return;}
      pending?.abort();
      const request=new AbortController();
      pending=request;
      void api<Settings>(path,{signal:request.signal}).then(result=>{
        if(request.signal.aborted)return;
        setSettings(current=>current&&current.revision>result.revision?current:result);
        setRefreshError('');
      }).catch(err=>{if(!request.signal.aborted)setRefreshError(errorMessage(err));});
    },60_000);
    return ()=>{clearInterval(timer);pending?.abort();};
  },[path,reload,ready,saving]);

  async function save(change:Change){
    if(saving)return;
    setSaving(true);setError('');setMessage('');
    try{
      setSettings(await api<Settings>(path,{method:'PATCH',body:change}));
      setMessage('已保存，好麦下次同步后，新开剪的任务用这个设置。');
    }catch(err){setError(errorMessage(err));}
    finally{setSaving(false);}
  }
  const member=settings?.members.find(row=>row.id===sender);
  const personal=member&&settings&&Object.hasOwn(settings.rule.bySender,member.id)?settings.rule.bySender[member.id]:'group';
  const nameCounts=new Map<string,number>();
  for(const row of settings?.members??[])nameCounts.set(row.name,(nameCounts.get(row.name)??0)+1);
  return <section className="tks" aria-label={group.name+'的交付设置'}>
    <div className="gd-h">
      {settings?<>
        <label>本组默认交付 <select className="btn sm" value={settings.rule.default} disabled={saving}
          onChange={e=>void save({default:e.target.value as EditingDeliveryMode})}>
          <option value="draft">剪映草稿</option><option value="mp4">成片</option>
        </select></label>
        <label>按人改 <select className="btn sm" value={member?.id??''} disabled={saving||!settings.members.length}
          onChange={e=>{setSender(e.target.value);setMessage('');}}>
          <option value="">{settings.members.length?'选择本组组员':'本组暂无组员'}</option>
          {settings.members.map(row=><option value={row.id} key={row.id}>
            {nameCounts.get(row.name)===1?row.name:row.name+'（'+row.id+'）'}
          </option>)}
        </select></label>
        <select className="btn sm" aria-label="个人交付方式" value={personal} disabled={saving||!member} onChange={e=>{
          if(member)void save({senderId:member.id,mode:e.target.value==='group'?null:e.target.value as EditingDeliveryMode});
        }}>
          <option value="group">跟组</option><option value="draft">剪映草稿</option><option value="mp4">成片</option>
        </select>
      </>:!error&&<small role="status">正在读交付设置…</small>}
      {(saving||message)&&<small role="status">{saving?'正在保存…':message}</small>}
      {(error||refreshError)&&<><small role="alert">{error||refreshError}</small><button className="lnk" onClick={()=>{setRefreshError('');setReload(n=>n+1);}}>重新读取</button></>}
    </div>
  </section>;
}
