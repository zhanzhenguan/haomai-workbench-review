import {Sheet} from '../../components/ui';
import type {WorkspaceController} from './WorkspaceController';
import '../../styles/workspace/editing-withdrawal.css';
export function WithdrawAction({card}:{card:any}){return card.canWithdraw?<button className="bs sm editing-withdraw" type="button" onClick={card.withdraw} aria-label="撤回这条剪辑">撤回</button>:null;}
export function EditingDialogs({controller:c}:{controller:WorkspaceController}){
  if(!c)return null;const w=c.state.withdrawal,d=c.state.duplicatePrompt,r=c.state.recutDialog;
  return <div className={'hb editing-dialogs'+(c.props.theme==='dark'?' theme-dark':'')}>
    {w&&<Sheet title="撤回交给剪辑的片子" onClose={()=>{if(!w.busy)c.setState({withdrawal:null});}} footer={<div className="editing-confirm-actions"><button className="ghost" disabled={w.busy} onClick={()=>c.setState({withdrawal:null})}>取消</button><button className="bs" disabled={w.busy} onClick={()=>void c.confirmWithdrawal()}>撤回这一条</button>{w.count>1&&<button className="bp" disabled={w.busy} onClick={()=>void c.confirmWithdrawal(true)}>同一批 {w.count} 条一起撤回</button>}</div>}>
      <p>撤回后剪辑那边就不剪了，卡片从工作台去掉，原片和交件都保留。</p>{w.busy&&<p role="status">正在确认剪辑是否已经开始…</p>}{w.error&&<p role="alert">{w.error}</p>}
    </Sheet>}
    {d&&<Sheet title="这些片子之前交过" onClose={()=>c.answerDuplicate(false)} footer={<div className="editing-confirm-actions">{d.ownOnly?<button className="bp" onClick={()=>c.answerDuplicate(false)}>知道了</button>:<><button className="bs" onClick={()=>c.answerDuplicate(false)}>不交了</button><button className="bp" onClick={()=>c.answerDuplicate(true)}>还是要交</button></>}</div>}>
      {!!d.recuts?.length&&<button className="bs" onClick={()=>c.openRecut(d.recuts)}>按新要求重剪{d.recuts.length>1?'（'+d.recuts.length+' 条）':''}</button>}
      {d.text&&<p>{d.text}</p>}{d.ownText?.map((text:string)=><p key={text}>{text}</p>)}{d.canWithdraw&&<p>要重剪，先在“正在做”里撤回再交</p>}{d.remaining!==undefined&&d.remaining>0&&<p>“还是要交”只继续提交另外 {d.remaining} 条。</p>}
    </Sheet>}
    {r&&<Sheet title="按新要求重剪" onClose={()=>{if(!r.busy)c.setState({recutDialog:null});}} footer={<div className="editing-confirm-actions">
      <button className="bs" disabled={r.busy} onClick={()=>c.setState({recutDialog:null})}>{r.upgrade?'知道了':'取消'}</button>
      {!r.upgrade&&<button className="bp" disabled={r.busy} onClick={()=>void c.confirmRecut()}>{r.busy?'正在交给剪辑…':r.done?'继续交剩余的':'确认重剪'}</button>}
    </div>}>
      <p>{r.items.length===1?(r.items[0].displayName||r.items[0].file||r.items[0].product):'共 '+r.items.length+' 条，共用下面的要求'}</p>
      {!r.upgrade&&<label>新剪辑要求<textarea value={r.notes} maxLength={2000} disabled={r.busy||r.done>0}
        placeholder="留空就照当前风格卡重剪" onChange={e=>c.setState({recutDialog:{...r,notes:e.target.value}})}/></label>}
      {r.done>0&&<p role="status">已交 {r.done} / {r.items.length} 条</p>}{r.error&&<p role="alert">{r.error}</p>}
    </Sheet>}
  </div>;
}
