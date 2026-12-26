import {timedBridge} from '../../utils/perf';
import {useEffect,useRef,useState} from 'react';
import {api} from '../../utils/api';
import {beginButtonFeedback} from '../motion/motion-feedback';
import type {LibraryState} from '../../utils/bridge';
import {checkLibraryRoot,LIBRARY_ROOT_HINT,LIBRARY_ROOT_MAX} from '../../../shared/workspace/library-root';
import '../../styles/workspace/library.css';

// 11-04: the shared-drive folder that holds 「剪辑协作」. Members see what this 好麦 uses;
// the 组长 (and the admin on the settings page) set the group's folder on the server.
const sourceText:Record<LibraryState['source'],string>={
  local:'这台电脑自己选的',group:'组里统一设的',legacy:'沿用旧好麦的设置',none:'还没设置，交给剪辑会失败',
};
const hostLibrary=()=>{const bridge=timedBridge(window.haomaiBridge);return bridge?.capabilities?.library===1?bridge.library:undefined;};
const isState=(value:unknown):value is LibraryState=>!!value&&typeof value==='object'&&typeof (value as LibraryState).source==='string';
const message=(error:unknown,fallback:string)=>(error as Error)?.message||fallback;

/** Member row in 我的账号. Old 好麦 hosts have no library capability, so nothing renders. */
export function LibrarySetting({say}:{say:(message:string)=>void}){
  const [host]=useState(hostLibrary);
  const [state,setState]=useState<LibraryState|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const live=useRef(true),working=useRef(false);
  useEffect(()=>{
    live.current=true;
    if(host)void host.get().then(next=>{if(live.current)setState(next);}).catch(e=>{if(live.current)setError(message(e,'没读到这台电脑用的共享素材库'));});
    return()=>{live.current=false;};
  },[host]);
  if(!host)return null;
  const run=async(work:()=>Promise<LibraryState|null|void>,done:string)=>{
    if(working.current)return;
    working.current=true;setBusy(true);setError('');
    const finish=beginButtonFeedback();let ok=false;
    try{
      const result=await work();
      // null = the person closed the folder picker; nothing changed, so no "· 好了".
      if(result===null)return;
      ok=true;
      const next=isState(result)?result:await host.get();
      if(!live.current)return;
      const changed=JSON.stringify(next)!==JSON.stringify(state);
      setState(next);
      if(changed)say(done);
    }catch(e){ok=false;if(live.current)setError(message(e,'没换成，再试一次'));}
    finally{working.current=false;if(live.current)setBusy(false);finish(ok);}
  };
  const source=state?sourceText[state.source]||'':error?'':'正在读取…';
  return <section className="library-setting" aria-label="共享素材库">
    <div className="library-setting-line">
      <span className="library-setting-label">共享素材库</span>
      {source&&<span className={'library-setting-source'+(state?.source==='none'?' none':'')}>{source}</span>}
    </div>
    {state?.path&&<p className="library-setting-path">{state.path}</p>}
    {state?.error&&<p className="library-setting-error" role="alert">{state.error}</p>}
    {error&&<p className="library-setting-error" role="alert">{error}</p>}
    {(state||error)&&<div className="library-setting-actions">
      <button className="bs sm" type="button" disabled={busy} onClick={()=>void run(()=>host.choose(),'共享素材库换好了，交给剪辑会用这个文件夹')}>换一个文件夹</button>
      {state?.source==='local'&&<button className="link sm" type="button" disabled={busy} onClick={()=>void run(()=>host.clear(),'改回组里统一的了')}>改回组里统一的</button>}
    </div>}
  </section>;
}

/** 组长's row in 我的账号: the group folder every 好麦 in the group uses. */
export function GroupLibrarySetting({groupId,say}:{groupId:string|null;say:(message:string)=>void}){
  const [value,setValue]=useState<string|null>(null),[editing,setEditing]=useState(false),[input,setInput]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const live=useRef(true),working=useRef(false);
  useEffect(()=>{
    live.current=true;
    if(groupId)void api<{id:string;libraryRoot?:string}[]>('/groups').then(list=>{if(live.current)setValue(list.find(g=>g.id===groupId)?.libraryRoot??'');}).catch(e=>{if(live.current)setError(message(e,'没读到共享素材库'));});
    return()=>{live.current=false;};
  },[groupId]);
  if(!groupId)return null;
  const save=async()=>{
    if(working.current)return;
    const checked=checkLibraryRoot(input);
    if(checked.problem){setError(checked.problem);return;}
    working.current=true;setBusy(true);setError('');
    const finish=beginButtonFeedback();let ok=false;
    try{
      const saved=await api<{libraryRoot:string}>('/groups/'+encodeURIComponent(groupId)+'/library',{method:'PATCH',body:{libraryRoot:checked.value}});
      ok=true;
      if(!live.current)return;
      setValue(saved.libraryRoot);setEditing(false);
      say(saved.libraryRoot?'共享素材库存好了，组里的好麦会自动用它':'共享素材库清掉了');
    }catch(e){if(live.current)setError(message(e,'没存上，再试一次'));}
    finally{working.current=false;if(live.current)setBusy(false);finish(ok);}
  };
  return <section className="library-setting" aria-label="共享素材库">
    <div className="library-setting-line">
      <span className="library-setting-label">共享素材库：</span>
      {!editing&&<span className={'library-setting-value'+(value?'':' unset')}>{value===null?(error?'':'正在读取…'):value||'还没设置'}</span>}
      {!editing&&value!==null&&<button className="bs sm" type="button" onClick={()=>{setInput(value);setError('');setEditing(true);}}>改</button>}
    </div>
    {editing&&<>
      <div className="library-setting-edit">
        <input className="library-setting-input" aria-label="共享素材库路径" value={input} maxLength={LIBRARY_ROOT_MAX+50} autoFocus
          placeholder={'\\\\192.168.1.10\\共享文件夹\\…'} onChange={e=>{setInput(e.target.value);setError('');}}
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void save();}}}/>
        <button className="bp sm" type="button" disabled={busy} onClick={()=>void save()}>保存</button>
        <button className="link sm" type="button" disabled={busy} onClick={()=>{setEditing(false);setError('');}}>不改了</button>
      </div>
      <p className="library-setting-hint">{LIBRARY_ROOT_HINT}</p>
    </>}
    {error&&<p className="library-setting-error" role="alert">{error}</p>}
  </section>;
}
