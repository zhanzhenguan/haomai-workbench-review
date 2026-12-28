import {useState} from 'react';
import {api} from '../../utils/api';
import {Sheet} from '../../components/ui';
const changed=()=>window.dispatchEvent(new Event('haomai:hot-list-changed'));
export function HotRemoveButton({id,scope}:{id:string;scope:'mine'|'company'}){
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  return <><button data-hot-id={id} className="link sm hot-remove" type="button" style={{flex:"0 0 100%",order:2,textAlign:"left",minHeight:28}} onClick={()=>setConfirm(true)}>拿掉</button>{confirm&&<Sheet title="从爆款列表拿掉？" onClose={()=>setConfirm(false)} footer={<button className="bp sm" disabled={busy} onClick={()=>{setBusy(true);void api('/workspace/hot/'+id+'?scope='+scope,{method:'DELETE'}).then(()=>{setConfirm(false);changed();}).catch(e=>setError(e.message)).finally(()=>setBusy(false));}}>确认拿掉</button>}><p>{scope==='company'?'全公司':'你自己'}的爆款列表以后不再显示这条，视频和读数保留，可在“已拿掉的”恢复。</p>{error&&<p role="alert">{error}</p>}</Sheet>}</>;
}
export function HotRemoved({scope}:{scope:'mine'|'company'}){
  const [items,setItems]=useState<any[]|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const load=async()=>setItems((await api('/workspace/hot-removed?scope='+scope)).items);
  return <><button className="link sm" type="button" onClick={()=>void load().catch(e=>setError(e.message))}>已拿掉的</button>{error&&<p role="alert">{error}</p>}{items&&<Sheet title="已拿掉的爆款" onClose={()=>setItems(null)}>{error&&<p role="alert">{error}</p>}{items.length?items.map(row=><div key={row.id} style={{display:'flex',gap:16,marginBottom:16}}><span>{row.product}</span><button className="bs sm" disabled={busy} onClick={()=>{setBusy(true);void api('/workspace/hot/'+row.id+'/restore?scope='+scope,{method:'POST'}).then(load).then(changed).catch(e=>setError(e.message)).finally(()=>setBusy(false));}}>放回来</button></div>):<p>还没有拿掉的爆款。放回后，符合近 7 天爆款门槛的才会重新上榜。</p>}</Sheet>}</>;
}
