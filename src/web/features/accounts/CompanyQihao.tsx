import {useRef,useState,type FormEvent} from 'react';
import type {QihaoAccount,QihaoBridge,QihaoGroup,QihaoPageData,QihaoSlot} from '../../../shared/core/qihao';
import type {Mutate,SettingsSelection} from '../qihao/Qihao';
import {QihaoBattery,QihaoLibrary,qihaoTimeLabel,type qihaoProgressStore} from '../qihao/QihaoLibrary';
import '../../styles/company/company-gemini-4.css';

const fmt=(n:number|null)=>n===null?'—':n.toLocaleString('en-US');
const signed=(n:number)=>(n>=0?'+':'')+fmt(n);

function SlotStatus({slot,account,now,repeatDays,automatic}:{
  slot:QihaoSlot|null;account:QihaoAccount;now:number;repeatDays:number;automatic:boolean;
}){
  if(account.graduated)return <>—</>;
  if(!slot)return <span className="tag">{account.violationDays?'有违规通知，歇 '+account.violationDays+' 天':'片源不够'}</span>;
  const repeatReason='这个号没发过的片子用完了，重发满 '+repeatDays+' 天的旧片';
  const status=slot.published?['✓ 已发'+(slot.publishedAt==null?'':' '+qihaoTimeLabel(slot.publishedAt)),'green']:
    slot.publishState==='scheduled'?[(slot.repeat?'重发':'到点发')+' '+qihaoTimeLabel(slot.scheduledAt),slot.repeat?'muted':'blue']:
    slot.publishState==='login'?['要扫码','amber']:
    slot.publishState==='failed'?['没发成','red']:
    slot.publishState==='uncertain'?['等核对','amber']:
    (!automatic||slot.scheduledAt<=now)&&!slot.repeat?['还没发','muted']:undefined;
  return <div className="g4-slot">
    {status&&<span className={'tag '+status[1]} title={slot.repeat?repeatReason:slot.reason}>{status[0]}</span>}
    {slot.repeat&&(slot.published||slot.publishState!=='scheduled')&&<span className="tag" title={repeatReason}>重发</span>}
    {slot.coverUrl&&<img src={slot.coverUrl} alt="" loading="lazy" decoding="async"/>}
    {slot.likes!==null&&<small>♥ {fmt(slot.likes)}</small>}
  </div>;
}

function Gate({group,mutate,canEdit}:{group:QihaoGroup;mutate:Mutate;canEdit:boolean}){
  const [editing,setEditing]=useState(false),[gate,setGate]=useState(group.gate);
  const save=async(e:FormEvent)=>{
    e.preventDefault();
    if(await mutate('gate',{groupId:group.id,gate},'PATCH'))setEditing(false);
  };
  return editing?<form className="g4-toolbar qi-gate" onSubmit={e=>void save(e)}>
    <label>够 <input autoFocus aria-label="带货粉丝门槛" type="number" min={1} max={1000000000} required value={gate||''}
      onChange={e=>setGate(Number(e.target.value))} onKeyDown={e=>{if(e.key==='Escape')setEditing(false);}}/> 粉就能带货</label>
    <button type="submit" className="g4-button">好</button>
  </form>:<div className="g4-toolbar qi-gate">够 {fmt(group.gate)} 粉就能带货
    {canEdit&&<button type="button" className="g4-button" onClick={()=>{setGate(group.gate);setEditing(true);}}>改</button>}
  </div>;
}

function AccountRow({account:a,talent,group,now,automatic,onLibrary,mutate}:{
  account:QihaoAccount;talent:string;group:QihaoGroup;now:number;automatic:boolean;onLibrary:()=>void;mutate:Mutate;
}){
  const [removing,setRemoving]=useState(false);
  const autoPublish=automatic&&!!a.autoPublish;
  return <tr>
    <th scope="row">{a.name}{autoPublish&&!a.graduated&&<small className="tag green">自动发</small>}
      <small>{a.stuck?'这周没动':a.growth===null?'这周 —':'这周 '+signed(a.growth)}</small></th>
    <td>{talent}</td>
    {a.slots.map((slot,index)=><td key={index}><SlotStatus slot={slot} account={a} now={now} repeatDays={group.repeatDays} automatic={autoPublish}/></td>)}
    <td><b>{fmt(a.fans)}</b> {a.graduated?<span className="tag green">过了</span>:<small>差 {fmt(a.fans===null?null:Math.max(0,group.gate-a.fans))}</small>}</td>
    <td>{fmt(a.average)} / {fmt(a.maximum)}</td>
    <td><div className="g4-toolbar">
      <button type="button" className="g4-button" onClick={onLibrary}>片库</button>
      {a.graduated&&<button type="button" className="g4-button" disabled={removing} onClick={async()=>{
        setRemoving(true);
        if(!await mutate('remove',{accountId:a.id}))setRemoving(false);
      }}>移出起号</button>}
    </div></td>
  </tr>;
}

type Props={
  data:QihaoPageData;now:number;mutate:Mutate;add?:QihaoBridge['addSources'];refresh:()=>Promise<void>;
  progress:ReturnType<typeof qihaoProgressStore>;open:(selection:SettingsSelection)=>void;canEditGroup:boolean;
};
function GroupPanel({group:g,day,now,mutate,add,refresh,progress,open,canEditGroup}:Omit<Props,'data'>&{group:QihaoGroup;day:number}){
  const accounts=g.talents.flatMap(t=>t.accounts.filter(a=>a.enabled).map(account=>({talent:t,account})));
  const ready=accounts.filter(({account})=>account.graduated).length;
  const targets=useRef(new Map<string,HTMLDetailsElement>());
  const showLibrary=(id:string)=>{
    const target=targets.current.get(id);
    if(!target)return;
    target.open=true;
    target.scrollIntoView({block:'start'});
    target.querySelector('summary')?.focus({preventScroll:true});
  };
  const metrics=[
    ['在养起号小号数',accounts.length-ready],['片库',fmt(g.sourceCount)],
    ['这周涨粉',signed(accounts.reduce((sum,{account})=>sum+(account.growth??0),0))],['能带货',ready],
  ] as const;
  return <div className="g4-qihao-group">
    <div className="g4-qihao-gate"><Gate group={g} mutate={mutate} canEdit={canEditGroup}/></div>
    <div className="kpi-grid">{metrics.map(([label,value])=><div className="kpi-card" key={label}>
      <small>{label}</small><b>{value}</b>
    </div>)}</div>
    <section className="panel">
      <div className="panel-head"><h2>起号小号</h2>{add&&<small>{g.autoPublishCount} 个号自动发</small>}</div>
      <div className="table-wrap"><table className="data-table" aria-label="起号小号">
        <thead><tr>{['小号','达人','早','晚','粉丝','均播 / 最高','操作'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{accounts.sort((a,b)=>Number(b.account.graduated)-Number(a.account.graduated)||
          Number(a.account.stuck)-Number(b.account.stuck)||(b.account.growth??0)-(a.account.growth??0)).map(({talent,account})=>
          <AccountRow key={account.id} account={account} talent={talent.name} group={g} now={now}
            automatic={!!add} onLibrary={()=>showLibrary(talent.id)} mutate={mutate}/>)}</tbody>
      </table></div>
    </section>
    {g.talents.map((t,index)=><section className="panel g4-qihao-talent" key={t.id}>
      <button type="button" className="g4-button g4-qihao-settings" aria-label={t.name+' 设置'}
        onClick={e=>open({group:g,talent:t,trigger:e.currentTarget})}>设置</button>
      <details open={index===0} ref={node=>{if(node)targets.current.set(t.id,node);else targets.current.delete(t.id);}}>
        <summary className="panel-head">
          {t.avatarUrl?<img className="qi-avatar" src={t.avatarUrl} alt="" loading="lazy"/>:
            <span className="qi-avatar qi-avatar-empty" aria-hidden="true">{t.name.slice(-1)}</span>}
          <div><h2>{t.name}</h2><small>片库 {t.libraryCount} 条 · 本周新加 {t.newThisWeek} 条 · {t.accounts.filter(a=>a.enabled&&!a.graduated).length} 个小号在养</small></div>
          <QihaoBattery talent={t} repeatDays={g.repeatDays}/>
        </summary>
        <div className="panel-body"><QihaoLibrary groupId={g.id} t={t} day={day} cooldownDays={g.cooldownDays}
          repeatDays={g.repeatDays} add={add} refresh={refresh} progress={progress} eager={index===0}
          exclude={sourceId=>void mutate('exclude',{groupId:g.id,talentId:t.id,sourceId})}/></div>
      </details>
    </section>)}
  </div>;
}

export function CompanyQihao({data,...props}:Props){
  return <div className="g4 g4-qihao">{data.groups.map(group=><GroupPanel key={group.id} group={group} day={data.day} {...props}/>)}</div>;
}
