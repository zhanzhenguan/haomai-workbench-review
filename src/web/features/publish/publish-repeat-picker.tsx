import {useEffect,useState} from 'react';
import {api} from '../../utils/api';

type Source={id:string;file:string;folderName?:string;publishedAt:number};
const displayDate=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});

export function PublishRepeatPicker({close,add}:{close:()=>void;add:(id:string)=>Promise<void>}) {
  const [name,setName]=useState('');
  const [search,setSearch]=useState({name:''});
  const [items,setItems]=useState<Source[]|null>(null);
  const [error,setError]=useState('');
  const [adding,setAdding]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();
    api<{items:Source[]}>('/workspace/publish-repeats/sources?name='+encodeURIComponent(search.name),{signal:abort.signal})
      .then(result=>{if(!abort.signal.aborted)setItems(result.items);})
      .catch(error=>{if(!abort.signal.aborted)setError(error.message||'查不到已发的片子，请再试一次');});
    return ()=>abort.abort();
  },[search]);
  async function pick(id:string){
    setAdding(true);
    setError('');
    try{await add(id);close();}
    catch(error){setError((error as Error).message||'这次没加进去，请再试一次');}
    finally{setAdding(false);}
  }
  return <section className="publish-panel" aria-label="加已发片子">
    <div className="publish-panel-head"><h3>加已发片子</h3><button className="link sm" type="button" onClick={close} aria-label="关闭查找已发片子">×</button></div>
    <form className="publish-cart-actions" onSubmit={event=>{event.preventDefault();setItems(null);setError('');setSearch({name:name.trim()});}}>
      <input className="in" aria-label="按文件名找片子" value={name} maxLength={255} onChange={event=>setName(event.target.value)} placeholder="输入文件名"/>
      <button className="bs sm" type="submit" disabled={adding}>查找</button>
    </form>
    {error&&<p className="publish-paste-note" role="alert">{error}</p>}
    {!error&&!items&&<p className="note" role="status">查找中…</p>}
    {items?.length===0&&<p className="note">没有找到已发的片子</p>}
    <div className="publish-panel-scroll">
      {items?.map(item=><div className="publish-undo" key={item.id}>
        <span>{item.file}<small> · {displayDate.format(item.publishedAt)} 已发{item.folderName?' · '+item.folderName:''}</small></span>
        <button className="link sm" type="button" disabled={adding} onClick={()=>void pick(item.id)}>再发一次</button>
      </div>)}
    </div>
  </section>;
}
