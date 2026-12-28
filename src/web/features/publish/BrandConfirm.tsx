// 11-29 用户定：文稿牌子和产品对不上时，必须点“确认没错，接着交”才能交；点“回去改”就不交。
// 只在真对不上时弹；一次交多篇合成一个弹窗；同一篇（同产品、同正文）确认过就不再问。
import {Sheet} from '../../components/ui';
import {markBrandConfirmed,type BrandConfirm} from '../../utils/brand-confirm';
import '../../styles/publish/brand-confirm.css';

export function BrandConfirmSheet({value,busy,onBack}:{value:BrandConfirm;busy?:boolean;onBack:()=>void}){
  const one=value.rows.length===1;
  return <Sheet title={one?'这篇正文讲的是别家的产品':`有 ${value.rows.length} 篇正文讲的是别家的产品`}
    sub="视频会照正文念。真卖这家就确认，不是就回去改" onClose={onBack}
    footer={<div className="r brand-confirm-actions"><button className="bs sm" type="button" onClick={onBack}>回去改</button>
      <button className="bp sm" type="button" disabled={busy} onClick={()=>{markBrandConfirmed(value.rows);value.proceed();}}>确认没错，接着交</button></div>}>
    <ul className="brand-confirm">{value.rows.map((r,i)=><li key={i}>{!one&&<b>{r.label}</b>}<span>{r.sentence}</span></li>)}</ul>
  </Sheet>;
}
