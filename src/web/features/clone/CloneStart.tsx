import {useEffect,useRef,useState} from 'react';
import type {CloneController} from './CloneEntry';
import {CoverImage} from '../../components/CoverImage';
import {CloneResolution,RollingEstimate} from './CloneResolution';
import {cloneDurationSeconds,cloneEstimateNote,estimateClone} from '../../utils/clone-range';

type ChoiceOption={value:string;label:string};
const submissionTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function CloneDraftChoice({c}:{c:CloneController}){
 const conflict=c.draftConflict;
 if(!conflict)return null;
 return <div role="group" aria-label="同一原片已有复刻单">
  <p role="status">{conflict.canReplace?'上一份稿还没交齐':'这条已经在另一台电脑改过稿了'}</p>
  <button className="bs" autoFocus disabled={c.busy} onClick={()=>void c.run(()=>c.submit('separate'))}>另做一份（单独计费）</button>
  {conflict.canReplace&&<button className="bs" disabled={c.busy} onClick={()=>void c.run(()=>c.submit('replace'))}>替换（取消 {conflict.submittedAt!=null?submissionTime.format(conflict.submittedAt).slice(5)+' 交的那份':'编号 '+conflict.prior+' 的那份'}）</button>}
 </div>;
}
export function CloneChoice({label,value,options,onChange,disabled=false,compact=false}:{label:string;value:string;options:ChoiceOption[];onChange:(value:string)=>void;disabled?:boolean;compact?:boolean}){
 const [open,setOpen]=useState(false),root=useRef<HTMLDivElement>(null);
 useEffect(()=>{const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);},[]);
 const selected=options.find(option=>option.value===value);
 return <div ref={root} className={'clone-choice'+(compact?' compact':'')} onKeyDown={event=>{if(event.key==='Escape'){setOpen(false);root.current?.querySelector<HTMLButtonElement>('.pick')?.focus();}if(open&&['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();const items=[...root.current!.querySelectorAll<HTMLButtonElement>('[role="option"]')],at=items.indexOf(document.activeElement as HTMLButtonElement),next=event.key==='ArrowDown'?(at+1)%items.length:(at-1+items.length)%items.length;items[next]?.focus();}}}>
  <button type="button" className="pick" aria-label={label} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={()=>setOpen(!open)}><span>{selected?.label||'选择'}</span></button>
  {open&&<div className="clone-choice-menu" role="listbox" aria-label={label+'选项'}>{options.map(option=><button type="button" role="option" aria-selected={option.value===value} key={option.value} onClick={()=>{onChange(option.value);setOpen(false);root.current?.querySelector<HTMLButtonElement>('.pick')?.focus();}}>{option.label}</button>)}</div>}
 </div>;
}

function duration(data:any,prepared?:number){const value=data.duration??data.sourceDuration??prepared;if(typeof value==='number'&&value>0)return Math.floor(value/60)+':'+String(Math.floor(value%60)).padStart(2,'0');return data.dur||'';}
export function CloneCover({src}:{src?:string}){
 const [failed,setFailed]=useState<string>();
 return src&&failed!==src?<CoverImage src={src} alt="" onError={()=>setFailed(src)}/>:<span className="cover-placeholder" aria-label="暂无封面"/>;
}

export function CloneStart({c,close}:{c:CloneController;close:()=>void}){
 const inputs=useRef<(HTMLInputElement|null)[]>([]),missing=!!c.product&&!c.productReady;
 const cover=c.sourceData.img||c.prepared?.coverUrl,title=c.sourceData.title||'原片',dur=duration(c.sourceData,c.prepared?.duration);
 const seconds=cloneDurationSeconds(c.sourceData,c.prepared?.duration),estimate=estimateClone(seconds,c.resolution);
 const accept=(files:File[],index?:number)=>void c.addImages(files,index);
 return <div className="mask on" onClick={close}><section className={'sheet clone-start'+(missing?' missing':'')} role="dialog" aria-modal="true" aria-label="一键复刻" onClick={event=>event.stopPropagation()}>
  <div className="shd"><div><div className="mode"><i className="mind" style={{transform:'translateX('+(c.mode==='rewrite'?82:0)+'px)'}}/>{(['remake','rewrite'] as const).map((mode,index)=><button type="button" key={mode} className={c.mode===mode?'on':''} onClick={()=>{c.mode=mode;c.changed();}}>{index?'仿写':'复刻'}</button>)}</div><p className="mhint">{c.mode==='remake'?'台词照原片，只换产品':'台词改写，画面节奏不变'}</p></div><button type="button" className="x" onClick={close} aria-label="关闭">×</button></div>
  <div className="sbd"><div><div className="cov"><CloneCover src={cover}/>{dur&&<span className="dur">{dur}</span>}</div><div className="ot" title={title}>{title}</div></div>
   <div className="clone-picks"><div className="row2"><label>换成</label><div><CloneChoice label="换成" value={c.product} options={[{value:'',label:'不带货（流量视频）'},...(c.info.products||[]).map((product:string)=>({value:product,label:product}))]} disabled={c.busy} onChange={value=>{c.product=value;void c.run(()=>c.productImages());}}/><span className="why2">你最近交过的同类</span></div></div>
    {missing&&<div className="missbox"><div className="slots" onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();accept([...event.dataTransfer.files]);}}>{['正面','背面','细节'].map((label,index)=><button type="button" className={'slot'+(c.images[index]?' got':'')} key={label} aria-label={label+'产品图'} onClick={()=>inputs.current[index]?.click()} onDrop={event=>{event.preventDefault();event.stopPropagation();accept([...event.dataTransfer.files],index);}}>{c.images[index]?<img src={c.images[index]} alt={label}/>:<span>{label}</span>}<input hidden ref={element=>{inputs.current[index]=element;}} type="file" accept="image/jpeg,image/png" aria-label={label+'图片文件'} onChange={event=>{accept([...(event.target.files||[])],index);event.target.value='';}}/></button>)}</div><input hidden type="file" accept="image/jpeg,image/png" multiple aria-label="产品三视图" onChange={event=>{accept([...(event.target.files||[])]);event.target.value='';}}/></div>}
    <div className="row2"><label>发到</label><div><CloneChoice label="发到" value={c.accountId} options={(c.info.accounts||[]).map((account:any)=>({value:account.id,label:account.name}))} disabled={c.busy} onChange={value=>{c.accountId=value;c.changed();}}/><span className="why2">最近发过它的号</span></div></div>
    {c.supportsResolution&&<CloneResolution value={c.resolution} disabled={c.busy} onChange={value=>{c.resolution=value;c.changed();}}/>}
    <div className="clone-start-estimate" role="status" title={cloneEstimateNote}><span>约多少分 <b><RollingEstimate value={seconds?estimate.low.toLocaleString('en-US')+'–'+estimate.high.toLocaleString('en-US'):'读取时长后估算'}/></b></span>{c.resolution==='480P'&&<span className="resolution-saving">比 720P 少约 1/4</span>}</div>
    <button type="button" className="addnote" onClick={()=>{c.more=!c.more;c.changed();}}>＋ 想改哪里</button>{c.more&&<div className="clone-more"><input className="in" aria-label="想改的地方" placeholder="比如“开头换成厨房”" value={c.instruction} onChange={event=>{c.instruction=event.target.value;c.changed();}}/></div>}
   </div></div>
  <div className="sft"><button type="button" className="cnt" aria-label={'做 '+c.count+' 条'} onClick={()=>{c.count=c.count%3+1;c.changed();}}>做 {c.count} 条</button>{missing&&<span className="lack">{c.images.filter(Boolean).length<3?'还差 '+(3-c.images.filter(Boolean).length)+' 张':'三张图还没收好'}</span>}<button type="button" className="bp" disabled={c.busy||!c.accountId||missing} onClick={()=>void c.begin()}>{c.busy?'准备中…':c.mode==='remake'?'开始复刻':'开始仿写'}</button></div>
  {c.submissionNotice&&<p role="status">{c.submissionNotice}</p>}
  <CloneDraftChoice c={c}/>
  {c.error&&<p role="alert" className="clone-error">{c.error}</p>}
 </section></div>;
}
