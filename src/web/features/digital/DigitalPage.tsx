// @ts-nocheck
import {perfPageBegin,perfReady} from '../../utils/perf';
import {useEffect,useLayoutEffect,useRef} from "react";
import {DigitalHumanView} from "../../generated/DigitalHumanView";
import {AliveGridFrame,useVisibleClock} from "../data/AliveMotion";
import {Sheet} from "../motion/ui";
import {BrandConfirmSheet} from "../publish/BrandConfirm";
import {prepareMakingView} from "../../utils/digital-making";
import {useDigitalItemFocus} from '../../utils/digital-item-focus';
function DigitalClock({source}:{source:string}){
  const now=useVisibleClock(1000),base=useRef({source,at:Date.now()});
  if(base.current.source!==source)base.current={source,at:Date.now()};
  const parts=String(source).split(':').map(Number);
  if(parts.length!==3||parts.some(n=>!Number.isFinite(n)))return <>{source}</>;
  const seconds=((parts[0]*3600+parts[1]*60+parts[2]+Math.floor(Math.max(0,now-base.current.at)/1000))%86400+86400)%86400;
  return <time>{[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':')}</time>;
}
export function DigitalPage({controller:c,user}:{controller:any;user?:any}){
  useDigitalItemFocus(c);
  useLayoutEffect(()=>{perfPageBegin('digital');},[]);
  useEffect(()=>{c.setPageActive(true);return()=>c.setPageActive(false);},[c]);
  useEffect(()=>{if(c.dto||c.demo||!c.native)perfReady('digital');},[c.dto,c.demo,!!c.native]);
  const documents=useRef<HTMLInputElement>(null);c.pickDocumentFiles=()=>documents.current!.click();
  const picker=useRef<HTMLInputElement>(null),selection=useRef({kind:"audio",itemId:undefined});c.pickMedia=(kind,itemId)=>{selection.current={kind,itemId};picker.current!.accept=kind==="video"?"video/mp4":".mp3,.wav,.m4a";picker.current!.multiple=kind==="audio"&&!itemId;picker.current!.click();};
  const makingRows=useRef(new Map());
  const close=()=>c.closeExtra(),v=c.renderVals(),removal=c.removalVals();v.avatarUser=user;
  if(!c.demo)v.clock=<DigitalClock source={v.clock}/>;
  if(!c.demo)prepareMakingView(v,c.dto,makingRows.current);
  return <><AliveGridFrame><DigitalHumanView v={v}/></AliveGridFrame><input hidden type="file" ref={picker} aria-label="导入自己配好的音频或视频" onChange={e=>{const files=[...(e.target.files||[])];e.target.value="";void c.act(()=>c.attach(selection.current.kind,files,selection.current.itemId));}}/>
  <div className={v.themeClass} style={{minHeight:0}}>
  <input hidden type="file" ref={documents} accept=".docx,.txt,.md" multiple aria-label="选择数字人口播文档" onChange={e=>{const files=[...(e.target.files||[])];e.target.value="";if(files.length)void c.act(()=>c.importDocument(files));}}/>
  {c.docDragVisible&&<div className={"doc-drop-hint"+(c.docDragLeaving?" leaving":"")}><span>松手，好麦来读这份文档</span></div>}
  {c.brandConfirm&&<BrandConfirmSheet value={c.brandConfirm} busy={c.busy} onBack={()=>c.closeBrandConfirm()}/>}
  {removal&&<Sheet title={removal.title} onClose={removal.close} footer={<div className="r"><button className="bs sm" onClick={removal.close}>不删</button><button className="bp sm remove-confirm" disabled={removal.disabled} onClick={removal.confirm}>删除</button></div>}><div className="digital-remove-copy">{removal.messages.map((text,index)=><p key={index}>{text}</p>)}</div></Sheet>}
  {c.extra==="developer"&&<Sheet title="开发者设置" sub="仅影响下一批；每次提交仍须通过0金币检查" onClose={close} footer={<div className="r"><button className="bs sm" onClick={()=>void c.act(()=>c.call("setFolder",{purpose:"plugin"}))}>换插件文件夹</button><button className="bp sm" onClick={()=>void c.act(async()=>{await c.call("developerSettings",{action:"set",...c.developer});close();})}>保存</button></div>}><div className="digital-fields"><label>起始模式<select className="in" value={c.developer.initialMode} onChange={e=>{c.developer.initialMode=e.target.value;c.onChange();}}><option value="long-form">长文，失败两次后转文本转语音</option><option value="text-to-speech">文本转语音</option></select></label>{[["longFormLimit","长文每段上限"],["ttsLimit","文本转语音每段上限"],["maxSegments","最多段数"]].map(([key,label])=><label key={key}>{label}<input className="in" type="number" value={c.developer[key]} onChange={e=>{c.developer[key]=Number(e.target.value);c.onChange();}}/></label>)}<p>A2E 插件：{c.dto.settings.pluginDirectory}</p><label><input type="checkbox" checked={c.dto.settings.preventSleep} onChange={e=>void c.act(()=>c.call("setPreventSleep",e.target.checked))}/>飞影有片子在做时阻止电脑睡眠</label></div></Sheet>}
  </div></>;
}
