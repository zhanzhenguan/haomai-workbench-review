import {useId,useRef,useState,type CSSProperties,type KeyboardEvent,type MouseEvent,type ReactNode} from 'react';
import {api} from '../../utils/api';
import {SETUP_WINDOWS_DEFAULT,SETUP_WINDOWS_MAX,cleanSetupPath,setupPathProblem,type EditingSetup,type EditingSetupSaved} from '../../../shared/editing/editing-setup';

const names='甲乙丙丁戊己庚辛'.split('');
const maxNetworkRows=8;
const fullPathHint='要带盘符，比如 Z:\\产品素材；网络路径以 \\\\ 开头';
const lock=<svg viewBox="0 0 16 16" aria-hidden="true">
  <rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4"/>
  <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" strokeWidth="1.4"/>
</svg>;
const folder=<svg className="fi" viewBox="0 0 20 20" aria-hidden="true">
  <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h3.6l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v7.7A1.5 1.5 0 0 1 16 16.5H4A1.5 1.5 0 0 1 2.5 15z"
    fill="none" stroke="currentColor" strokeWidth="1.4"/>
</svg>;

type PathDraft={value:string;visited:boolean;note:string};
const draft=(value:string):PathDraft=>({value,visited:false,note:''});

function pathProblem(value:string,required=false){
  if(required&&!value)return '要填';
  const problem=setupPathProblem(value);
  return problem.startsWith('要填完整的路径')?fullPathHint:problem;
}

function finishPath(field:PathDraft,required:boolean):PathDraft{
  const value=cleanSetupPath(field.value);
  let note=field.note;
  if(value!==field.value){
    const fixes=[];
    if(/^["'“”‘’]|["'“”‘’]$/u.test(field.value.trim()))fixes.push('去掉了两头的引号，不用管');
    if(field.value.includes('/'))fixes.push('斜杠换成了 \\，不用管');
    note=pathProblem(value,required)?'':fixes.join('，');
  }
  return {value,visited:true,note};
}

function SetupRow({label,hint,children}:{label:string;hint:string;children:ReactNode}){
  return <div className="st-r">
    <span className="k">{label}<em>{hint}</em></span>
    <div className="v">{children}</div>
  </div>;
}

function PathInput({label,placeholder,field,onChange,tried,required=false,autoFocus,onRemove}:{
  label:string;placeholder:string;field:PathDraft;onChange:(value:PathDraft)=>void;
  tried:boolean;required?:boolean;autoFocus?:boolean;onRemove?:()=>void;
}){
  const hintId=useId();
  const value=cleanSetupPath(field.value),problem=pathProblem(value,required);
  const error=tried||field.visited?problem:'';
  const hint=error||field.note;
  return <>
    <div className={'st-in'+(error?' bad':value&&!problem?' good':'')}>
      <div className="st-control">
        {folder}
        <input aria-label={label} aria-invalid={!!error} aria-describedby={hint?hintId:undefined}
          placeholder={placeholder} value={field.value} spellCheck={false} autoComplete="off" autoFocus={autoFocus}
          onChange={event=>onChange({...field,value:event.target.value,note:''})}
          onBlur={event=>onChange(finishPath({...field,value:event.currentTarget.value},required))}/>
        <i className="okm" aria-hidden="true"/>
      </div>
      {onRemove&&<button type="button" className="rm" onClick={onRemove}>去掉</button>}
    </div>
    {hint&&<span id={hintId} className={error?'st-err':'st-fix'}>{hint}</span>}
  </>;
}

export function setupUrl(groupId:string){return '/editing/dist/groups/'+encodeURIComponent(groupId)+'/setup';}

export function EditingSetupPanel({groupId,group,setup,onSaved,onClose,saving,onSavingChange,leaving}:{
  groupId:string;group:string;setup:EditingSetup;
  onSaved:(value:EditingSetupSaved)=>void;onClose?:()=>void;saving:boolean;onSavingChange:(saving:boolean)=>void;leaving:boolean;
}){
  const [product,setProduct]=useState(()=>draft(setup.productLibrary));
  const [network,setNetwork]=useState(()=>(setup.networkLibraries.length?setup.networkLibraries:[''])
    .map((value,id)=>({id,field:draft(value)})));
  const nextNetworkId=useRef(network.length);
  const [map,setMap]=useState(()=>draft(setup.productDirMap));
  const [mapOpen,setMapOpen]=useState(false);
  const [count,setCount]=useState(setup.maxWindows);
  const [popFrom,setPopFrom]=useState(setup.maxWindows);
  const [error,setError]=useState(''),[tried,setTried]=useState(false);
  const panel=useRef<HTMLElement>(null);

  function selectCount(value:number){
    if(value===count)return;
    setPopFrom(Math.min(count,value));
    setCount(value);
  }

  function moveCount(event:KeyboardEvent<HTMLDivElement>){
    const direction=event.key==='ArrowRight'||event.key==='ArrowDown'?1:
      event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:0;
    if(!direction)return;
    event.preventDefault();
    const index=(count-1+direction+SETUP_WINDOWS_MAX)%SETUP_WINDOWS_MAX;
    selectCount(index+1);
    event.currentTarget.querySelectorAll('button')[index]?.focus();
  }

  function focusPathButton(event:MouseEvent<HTMLElement>){
    const focused=document.activeElement;
    if(!(focused instanceof HTMLInputElement)||!panel.current?.contains(focused))return;
    const button=(event.target as Element).closest('button');
    if(!button)return;
    // Blur can add a line underneath the field and move the button before the click lands.
    if(event.type==='mousedown')event.preventDefault();
    else button.focus({preventScroll:true});
  }

  async function save(){
    if(!setup.libraryRoot||saving||leaving)return;
    setTried(true);
    setError('');
    const productLibrary=cleanSetupPath(product.value);
    const networkPaths=network.map(({field})=>cleanSetupPath(field.value));
    const productDirMap=cleanSetupPath(map.value)||null;
    const paths=[productLibrary,...networkPaths,productDirMap??''];
    const invalid=paths.findIndex((value,index)=>pathProblem(value,index===0));
    if(invalid!==-1){
      requestAnimationFrame(()=>{
        const first=panel.current?.querySelectorAll('input')[invalid];
        first?.focus({preventScroll:true});
        first?.scrollIntoView({block:'center'});
      });
      return;
    }
    const networkLibraries=[...new Set(networkPaths.filter(Boolean))];
    onSavingChange(true);
    try{
      onSaved(await api<EditingSetupSaved>(setupUrl(groupId),{method:'PUT',body:{productLibrary,networkLibraries,productDirMap,maxWindows:count}}));
    }catch(err){
      setError(err instanceof Error?err.message:'没保存上，请再试一次。');
      onSavingChange(false);
    }
  }

  const networkPaths=network.map(({field})=>field.value).filter(Boolean);
  const dirty=product.value!==setup.productLibrary||map.value!==setup.productDirMap||count!==setup.maxWindows||
    networkPaths.length!==setup.networkLibraries.length||networkPaths.some((path,index)=>path!==setup.networkLibraries[index]);
  return <section ref={panel} id="editing-group-setup" className={'st'+(leaving?' bye':'')} aria-label="本组设置"
    data-refresh-blocked={saving||dirty||undefined}
    onMouseDown={focusPathButton} onClickCapture={focusPathButton}>
    <div className="st-h">
      <b>本组设置</b>
      <span className="stx">{setup.configured?'改完保存，约 1 分钟后好麦收到，再查一遍':'第一次用先填好，'+group+'的剪辑电脑都按这份来'}</span>
      <span className="sp"/>
      {onClose&&<button type="button" className="lnk" disabled={saving} onClick={onClose}>收起</button>}
    </div>
    <SetupRow label="共享盘" hint="管理员填的">
      <div className={'st-share'+(setup.libraryRoot?'':' miss')}>{lock}
        <span>{setup.libraryRoot||'管理员还没给'+group+'填共享盘'}</span>
      </div>
      <span className="stx">{setup.libraryRoot?'好麦交剪辑、中枢记录都放这里，不用填':
        '先请管理员在“设置 → 共享素材库”填好，填好才能保存'}</span>
    </SetupRow>
    <SetupRow label="产品素材库" hint="要填">
      <PathInput label="产品素材库" placeholder="比如 Z:\产品素材" field={product} onChange={setProduct} tried={tried} required/>
      <span className="stx">打开放产品素材的文件夹，点地址栏复制，粘到这里</span>
    </SetupRow>
    <SetupRow label="网络素材库" hint="可以没有">
      {network.map(({id,field},index)=><PathInput key={id} label={'网络素材库 '+(index+1)}
        placeholder={index?'再一个网络素材文件夹':'比如 Z:\\网络素材库'} field={field} tried={tried}
        onChange={next=>setNetwork(rows=>rows.map(row=>row.id===id?{id,field:next}:row))}
        onRemove={network.length>1?()=>setNetwork(rows=>rows.filter(row=>row.id!==id)):undefined}/>)}
      {network.length<maxNetworkRows&&<button type="button" className="lnk st-add" onClick={()=>{
        const row={id:nextNetworkId.current++,field:draft('')};
        setNetwork(rows=>[...rows,row]);
      }}>+ 再加一个</button>}
      <span className="stx">有几个填几个，没有就空着</span>
    </SetupRow>
    <SetupRow label="产品对照表" hint="大多数组不用">
      {mapOpen||setup.productDirMap?<>
        <PathInput label="产品对照表" placeholder="比如 Z:\产品对照表.csv" field={map} onChange={setMap} tried={tried} autoFocus={mapOpen}/>
        <span className="stx">一个两列的表格，表头写“产品名”“文件夹”，像这样：</span>
        <table className="st-tbl">
          <thead><tr><th scope="col">产品名</th><th scope="col">文件夹</th></tr></thead>
          <tbody>
            <tr><td>贵州百灵 VC 黄芪霜</td><td>百灵黄芪霜</td></tr>
            <tr><td>药知堂枇杷秋梨膏</td><td>秋梨膏-药知堂</td></tr>
          </tbody>
        </table>
      </>:<button type="button" className="lnk st-mapq" onClick={()=>setMapOpen(true)}>素材文件夹名和产品名对不上？点这里</button>}
    </SetupRow>
    <SetupRow label="开几个窗口" hint={'默认 '+SETUP_WINDOWS_DEFAULT+' 个'}>
      <div className="st-wins" role="radiogroup" aria-label="开几个窗口" onKeyDown={moveCount}>
        {names.map((name,index)=>{
          const n=index+1,lit=n<=count,pop=lit&&n>popFrom;
          return <button type="button" key={name} role="radio" aria-checked={n===count} tabIndex={n===count?0:-1}
            className={(lit?'on':'')+(pop?' pop':'')} style={pop?{'--i':index-popFrom} as CSSProperties:undefined}
            onClick={()=>selectCount(n)}>{name}<small>{n}</small></button>;
        })}
      </div>
      <span className="st-wn">开 <b>{count}</b> 个：{names.slice(0,count).join('、')}
        {count<SETUP_WINDOWS_MAX?' · 8 个都备好了，嫌慢再多开':''}　开工语跟着出 <b>{count}</b> 份</span>
    </SetupRow>
    <div className="st-go">
      <button type="button" className="btn pri lg" disabled={saving||!setup.libraryRoot} onClick={()=>void save()}>
        {saving?'正在保存…':'保存'}</button>
      {error?<span className="bad-t" role="alert">{error}</span>:
        <span className="stx">{setup.libraryRoot?'保存以后约 1 分钟好麦收到':'共享盘还没填，先请管理员填'}</span>}
    </div>
  </section>;
}

export async function loadSetup(groupId:string,signal?:AbortSignal){
  const setup=await api<EditingSetup>(setupUrl(groupId),{signal});
  if(typeof setup?.configured!=='boolean')throw new Error('没读到本组设置');
  return setup;
}
