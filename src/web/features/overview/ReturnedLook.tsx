import {useEffect,useRef,useState} from 'react';
import {CoverImage} from '../../components/CoverImage';
import {isClearedVideoReturn,missingVideoDeliveryReason,oldHostClearedVideoMessage} from '../../../shared/queue-reason';
import '../../styles/motion/returned-look.css';

export function ReturnedReason({text}:{text:string}){
 const terms=[...text.matchAll(/(?:视频(?:里)?讲的是|附的文案是)([^，。；]+)/g)].map(m=>m[1]);
 const escaped=terms.map(term=>term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
 const tokens=new RegExp('(【[^】]+】|[“「][^”」]+[”」]|空的|别的号'+(escaped.length?'|'+escaped.join('|'):'')+')','g');
 return <>{text.split(tokens).map((part,i)=>i%2?<b key={i}>{part.startsWith('【')&&part.endsWith('】')?part.slice(1,-1):part}</b>:part)}</>;
}
type ReturnedItem={id:string;img?:string;displayName?:string;product:string;account:string;script?:string;delivery?:string;editingQueueReason?:string;editingQueueReasonShort?:string};
function flyToQueue(image:HTMLImageElement|undefined,rect:DOMRect|undefined){
 if(!image||!rect||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 const target=[...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t=>t.textContent?.startsWith('排队'));if(!target)return;
 const end=target.getBoundingClientRect(),clone=image.cloneNode() as HTMLImageElement;
 Object.assign(clone.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px',objectFit:'cover',zIndex:'160',pointerEvents:'none',borderRadius:'3px'});document.body.appendChild(clone);
 const dx=end.left+end.width/2-rect.left-rect.width/2,dy=end.top+end.height/2-rect.top-rect.height/2;
 const motion=clone.animate([{transform:'translate(0,0) scale(1)',opacity:1},{transform:`translate(${dx*.5}px,${dy*.5-40}px) scale(.6)`,opacity:1,offset:.5},{transform:`translate(${dx}px,${dy}px) scale(.12)`,opacity:0}],{duration:620,easing:'cubic-bezier(.3,.7,.25,1)'});
 motion.onfinish=()=>clone.remove();motion.oncancel=()=>clone.remove();
}
export function ReturnedTop({items,onFix}:{items:ReturnedItem[];onFix:(id:string)=>void}){
 if(!items.length)return null;const first=items[0];
 return <div className="look-back-top"><div className="look-back-head"><b>退回 {items.length} 条 · 要你重交</b></div><div className="look-back-row"><div><div className="look-back-name">{first.displayName||first.product}</div><div className="look-back-sub"><ReturnedReason text={first.editingQueueReasonShort?.trim()||first.editingQueueReason||'剪辑退回了，请按要求重交'}/></div></div><button className="tbtn look-white" onClick={()=>onFix(first.id)}>去重交</button></div></div>;
}
// Read local copy only. No upload or native protocol changes are needed for the picker.
async function copyText(file:File){
 if(file.size>4*1024*1024)throw Error('文案太大了，请选 4MB 以内的文件');
 if(/\.(txt|md)$/i.test(file.name))return (await file.text()).trim();
 if(!/\.docx$/i.test(file.name))throw Error('请选择 Word（docx）、txt 或 md 文案');
 const bytes=new Uint8Array(await file.arrayBuffer()),view=new DataView(bytes.buffer);
 for(let at=0;at+46<=bytes.length;at++){
  if(view.getUint32(at,true)!==0x02014b50)continue;
  const nameLen=view.getUint16(at+28,true),extra=view.getUint16(at+30,true),comment=view.getUint16(at+32,true);
  const name=new TextDecoder().decode(bytes.slice(at+46,at+46+nameLen));
  if(name==='word/document.xml'){
   const size=view.getUint32(at+20,true),unpacked=view.getUint32(at+24,true),method=view.getUint16(at+10,true),offset=view.getUint32(at+42,true);
   if(unpacked>2*1024*1024||offset+30>bytes.length||view.getUint32(offset,true)!==0x04034b50)throw Error('这份文案读不了，请另存为 txt 再试');
   const start=offset+30+view.getUint16(offset+26,true)+view.getUint16(offset+28,true),compressed=bytes.slice(start,start+size);
   const xml=method===0?new TextDecoder().decode(compressed):method===8?await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text():'';
   const doc=new DOMParser().parseFromString(xml,'application/xml');
   if(doc.querySelector('parsererror'))throw Error('这份 Word 读不了，请另存为 txt 再试');
   return [...doc.getElementsByTagNameNS('*','p')].map(p=>[...p.getElementsByTagNameNS('*','t')].map(t=>t.textContent).join('')).join('\n').trim();
  }
  at+=45+nameLen+extra+comment;
 }
 throw Error('这份 Word 里没有读到文案');
}
function ReturnedCard({item,focus,focusRequest,canReplaceCopy,onSubmit}:{item:ReturnedItem;focus:boolean;focusRequest:number;canReplaceCopy:boolean;onSubmit:(id:string,text?:string)=>Promise<void>}){
 const [fixing,setFixing]=useState(focus),[file,setFile]=useState<{name:string;text:string}>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const root=useRef<HTMLElement>(null),input=useRef<HTMLInputElement>(null);
 const [original,setOriginal]=useState(false);
 useEffect(()=>{if(!focus)return;setFixing(true);const frame=requestAnimationFrame(()=>{const card=root.current;if(!card)return;card.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'center'});card.classList.remove('focus');void card.offsetWidth;card.classList.add('focus');});return()=>cancelAnimationFrame(frame);},[focus,focusRequest]);
 const accept=async(f?:File)=>{if(!f)return;setError('');setFile(undefined);try{const text=await copyText(f);if(!text||text.length>100000)throw Error('文案为空或太长，请换一份');setFile({name:f.name,text});}catch(e){setError((e as Error).message);}};
 const name=item.displayName||item.product,reason=item.editingQueueReason||'剪辑退回了，请按要求重交';
 const reuseCopy=reason===missingVideoDeliveryReason&&!!item.script?.trim();
 const oldCleared=!canReplaceCopy&&reason===missingVideoDeliveryReason;
 const blocked=oldCleared&&isClearedVideoReturn(item);
 const send=async()=>{if((!file&&!reuseCopy)||busy||blocked)return;const image=root.current?.querySelector('img')||undefined,rect=image?.getBoundingClientRect();setBusy(true);setError('');try{await onSubmit(item.id,file?.text);requestAnimationFrame(()=>{if(!document.querySelector('[data-returned-id="'+CSS.escape(item.id)+'"]'))flyToQueue(image,rect);});}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <article ref={root} className={'look-return-card'+(focus?' focus':'')} data-returned-id={item.id}>
  <div className="look-return-shot">{item.img?<CoverImage src={item.img} alt={name+' 封面'}/>:<span className="cover-placeholder"/>}<span className="look-queue-badge">退回</span></div>
  <div className="look-return-body"><h3>{name}</h3><div className="look-return-who">{item.account} · 剪辑退回</div><div className="look-return-why"><small>退回原因</small><p><ReturnedReason text={reason}/></p></div>
   <div className="look-return-acts">{reuseCopy?<button className="bp" disabled={busy||blocked} onClick={()=>void send()}>{busy?'正在交…':'重交'}</button>:canReplaceCopy&&!fixing&&<button className="bp" onClick={()=>setFixing(true)}>{/没|缺|补|附上/.test(reason)?'附上文案重交':'换文案重交'}</button>}<button className="link sm" aria-expanded={original} onClick={()=>setOriginal(!original)}>{original?'收起原文案':'看原来附的文案'}</button></div>
   {oldCleared&&<p className="look-return-error look-return-note">{blocked?oldHostClearedVideoMessage:'这台好麦版本旧，重交这张卡前请先更新好麦'}</p>}
   {!oldCleared&&!reuseCopy&&!canReplaceCopy&&<p className="look-return-error">换文案重交需要更新好麦</p>}
   {original&&<div className="look-return-why look-return-original"><small>原来附的文案</small><p>{item.script||'没有附文案'}</p></div>}
   {canReplaceCopy&&fixing&&!reuseCopy&&<div className="look-return-fix"><input ref={input} hidden type="file" accept=".docx,.txt,.md" aria-label={'为'+name+'选择文案'} disabled={busy} onChange={e=>{void accept(e.target.files?.[0]);e.target.value='';}}/>{file?<div className="look-return-file"><span className="doc">W</span><span className="filename">{file.name}</span><span className="ok">✓ 能用</span><button className="link sm" disabled={busy} onClick={()=>input.current?.click()}>换一个</button><button className="bp" disabled={busy} onClick={()=>void send()}>{busy?'正在交…':'重交'}</button></div>:<button className="look-return-drop" disabled={busy} onClick={()=>input.current?.click()} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void accept(e.dataTransfer.files[0]);}}><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5"/></svg><span>把 <b>{item.product}</b> 的文案拖到这里，或点这里选文件</span></button>}</div>}
   {error&&<p className="look-return-error" role="alert">{error}</p>}
  </div>
 </article>;
}
export function ReturnedList({items,focus,focusRequest=0,canReplaceCopy=true,onSubmit}:{items:ReturnedItem[];focus?:string;focusRequest?:number;canReplaceCopy?:boolean;onSubmit:(id:string,text?:string)=>Promise<void>}){
 return <div className="look-return-list">{items.map(item=><ReturnedCard key={item.id} item={item} focus={focus===item.id} focusRequest={focusRequest} canReplaceCopy={canReplaceCopy} onSubmit={onSubmit}/>)}</div>;
}
