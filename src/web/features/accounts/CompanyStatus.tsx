import {useRef,useSyncExternalStore,type ReactNode,type RefObject} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {companyPaths as p,cutGroupPath} from '../../utils/company-navigation';
import {useBuildNavigation} from '../../utils/build-refresh';
import {goPage} from '../../utils/video-read';
import {adDayFormat,adTime} from '../../utils/ad-freshness';
import {cutTotals,snapshotDay,sources,type CompanySnapshots,type ShellReadings,type Source} from '../../utils/company-snapshots';
import {CloseStaleEditingHelp} from '../workspace/CloseStaleEditingHelp';

type Alert={id:string;count:number;tone:'red'|'amber'|'gray';label:string;title:string;detail:string;path?:string;staleGroup?:{id:string;name:string}};
const groupLabels={idle_with_work:'有活没人剪',window_offline_with_task:'拿着活掉线',help_block:'求助挡开工',help_ask:'求助待回复',
  hub_silent:'中枢没巡检',window_waiting_answer:'窗口在等回答',
  help_stale:'旧求助',no_delivery_today:'今天没交件',pack_not_applied:'剪辑包没换上',
  agent_offline:'剪辑电脑失联',share_unreachable:'共享盘连不上',rogue_pack_detected:'检测到旧包混跑',
  codex_quota_exhausted:'Codex 额度已用尽',codex_approval_blocked:'Codex 审批拦截心跳',
  codex_http_error:'Codex 出现 HTTP 异常',pack_disk_low:'剪辑电脑磁盘不足',
  outbox_dead_letter:'剪辑上报存在死信',upgrade_stuck:'剪辑换版暂停卡住'};
const diskSpace=(bytes:number)=>(bytes/1024**3).toFixed(1)+' G';
const dateTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const labels:Record<Source,string[]>={dashboard:['卡住的片子','3 天没发的号'],manage:['掉线要扫码的号','违规的号'],
  editing:['剪辑问题单','各组求助'],devices:['掉线的电脑']};
const sourceNames:Record<Source,string>={dashboard:'看板',manage:'号的情况',editing:'剪辑',devices:'电脑'};

function alertsFor(state:ShellReadings){
  const rows:Alert[]=[];
  const manage=state.manage?.value,board=state.dashboard?.value,editing=cutTotals(state.cut),devices=state.devices?.value;
  function add(id:string,count:number,tone:Alert['tone'],label:string,detail:string,path:string){
    if(count>0)rows.push({id,count,tone,label,title:count+' '+label,detail,path});
  }
  if(manage){
    const range=state.manage?.scope==='today'?'':'账号范围 '+state.manage?.scope+'。';
    add('lost',manage.lost,'red','个号掉线要扫码',range+'去号的情况找掉线的号，重新扫码。',p.accounts);
    add('violations',manage.violations,'red','个号违规',range+'打开对应账号，查看违规提醒。',p.accounts);
  }
  if(board)add('stuck',board.stuck,'red','条片子真卡住','在数据概览里看卡住的片子和负责人。',p.overview);
  for(const {group,alert} of editing.alerts??[]){
    const label=group.name+' · '+groupLabels[alert.kind],stale=alert.kind==='help_stale';
    rows.push({id:group.id+':'+alert.kind,count:alert.count,tone:alert.tone,label,
      title:stale?group.name+' · '+alert.text:label,detail:stale?'超过 48 小时仍未关闭':alert.text,
      path:cutGroupPath(alert.kind.startsWith('help_')||alert.kind==='window_waiting_answer'?p.cutHelp:p.cut,group.id),staleGroup:stale?group:undefined});
  }
  const server=editing.server;
  if(server?.diskLow)rows.push({id:'disk',count:1,tone:'red',label:'服务器盘空间不足',
    title:'服务器盘剩 '+diskSpace(server.diskFreeBytes),detail:'剪辑数据目录可用空间低于 8 G'});
  if(server){
    const {disk,capacity}=server.rejected24h,count=disk+capacity;
    if(count)rows.push({id:'rejected',count,tone:'amber',label:'次剪辑拒收',title:`近 24 小时拒收 ${count} 次`,
      detail:`磁盘空间不足 ${disk} 次，每日上限 ${capacity} 次`});
  }
  add('issues',editing.issues??0,'amber','张剪辑问题单没关','到问题单查看未关闭的问题。',
    cutGroupPath(p.cutIssues,editing.issueGroup));
  if(devices)add('devices',devices.offline,'amber','台电脑掉线','这些电脑至少 7 分钟没有心跳，最近 7 天报过在线。',p.deviceHealth);
  if(board)add('idle',board.idle,'amber','个号 3 天没发','去数据概览看还没发片的账号名单。',p.overview);
  const priority={red:0,amber:1,gray:2};
  return rows.sort((a,b)=>priority[a.tone]-priority[b.tone]);
}

function useReadings(store:CompanySnapshots){
  const state=useSyncExternalStore(store.subscribe,store.getSnapshot);
  const today=snapshotDay();
  return {cut:state.cut,dashboard:state.dashboard?.day===today?state.dashboard:undefined,manage:state.manage?.day===today?state.manage:undefined,
    editing:state.editing?.day===today?state.editing:undefined,devices:state.devices?.day===today?state.devices:undefined};
}

export function CompanyWater({store,canSeeAd}:{store:CompanySnapshots;canSeeAd:boolean}){
  const readings=useReadings(store);
  const board=readings.dashboard?.value,manage=readings.manage?.value,editing=readings.editing?.value;
  const ratio=board&&board.enabled?Math.min(100,board.online/board.enabled*100):0;
  const state=manage?.adPaused;
  return <section className="company-water" aria-label="中枢运行">
    <div className="company-water-heading"><b>中枢运行</b>{canSeeAd&&<span className="company-water-state" data-paused={state}>
      {state===undefined?'海豚 —':state?'海豚暂停':'海豚在跑'}</span>}</div>
    <div className="company-water-meter" aria-hidden="true"><i style={{width:ratio+'%'}}/></div>
    <dl><div><dt>近 1 小时在线</dt><dd>{board?board.online+' / '+board.enabled+' 人':'—'}</dd></div>
      <div><dt>全部 GMV 读成交</dt><dd>
        {manage?.salesReadAt!=null?<time dateTime={new Date(manage.salesReadAt).toISOString()} title={dateTime.format(manage.salesReadAt)}>
          {snapshotDay(manage.salesReadAt)!==snapshotDay()&&<span>{adDayFormat.format(manage.salesReadAt)}</span>}{adTime(manage.salesReadAt)}
        </time>:manage?'还没读到':'—'}</dd></div>
      <div><dt>剪辑包</dt><dd>{editing?.pack??'—'}</dd></div></dl>
  </section>;
}

function useAlertSummary(store:CompanySnapshots){
  const state=useReadings(store),rows=alertsFor(state);
  const missing=sources.filter(source=>state[source]?.value===undefined);
  const count=rows.reduce((n,row)=>n+(row.tone==='gray'?0:row.count),0),known=missing.length<sources.length||state.cut?.day===snapshotDay();
  return {state,rows,count,known,missing};
}

function AlertLink({path,tone,onFollow,children}:{path:string;tone:Alert['tone'];onFollow?:()=>void;children:ReactNode}){
  const {press,open:navigate}=useBuildNavigation();
  return <a href={path} data-tone={tone} onPointerDown={press} onClick={event=>{
    if(event.button!==0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    event.preventDefault();
    onFollow?.();
    navigate(event,path,()=>{
      if(location.pathname+location.search===path)window.scrollTo({top:0,behavior:'instant'});
      else goPage(path);
    });
  }}>{children}</a>;
}

export function CompanyHomeAlerts({store,onOpen}:{store:CompanySnapshots;onOpen:()=>void}){
  const {rows,count,known,missing}=useAlertSummary(store);
  const active=rows.filter(row=>row.tone!=='gray');
  return <section className="board-alerts" aria-label="要处理的">
    <header><h2>要处理的</h2><button type="button" aria-haspopup="dialog" onClick={onOpen}>全部 {known?count:'—'} 件 ›</button></header>
    {active.length>0||missing.length>0?<div className="board-alert-grid">
      {active.map(row=>row.path?<AlertLink key={row.id} path={row.path} tone={row.tone}><strong>{row.count}</strong><span>{row.label}</span></AlertLink>:
        <button type="button" key={row.id} className="board-alert-missing" data-tone={row.tone} aria-haspopup="dialog" onClick={onOpen}>
          <strong>{row.count}</strong><span>{row.label}</span></button>)}
      {missing.length>0&&<button type="button" className="board-alert-missing" aria-haspopup="dialog" onClick={onOpen}>
        <span>{missing.map(source=>sourceNames[source]).join('、')}还没读到</span><span>去看看 ›</span>
      </button>}
    </div>:<p role="status">没有要处理的</p>}
  </section>;
}

export function CompanyAlerts({store,container,open,setOpen}:{store:CompanySnapshots;container:RefObject<HTMLDivElement>;open:boolean;setOpen:(open:boolean)=>void}){
  const close=useRef<HTMLButtonElement>(null);
  const {state,rows,count,known,missing}=useAlertSummary(store);
  const server=cutTotals(state.cut).server;
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild><button type="button" className="company-icon-button company-bell"
      aria-label={known?'异常中心，'+count+' 条异常':'异常中心'} title="异常中心">
      <svg className="company-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 6-2.5 8-3 9h18c-.5-1-3-3-3-9ZM10 20a2.2 2.2 0 0 0 4 0"/></svg>
      {known&&<span className="company-bell-count" data-zero={count===0}>{count}</span>}
    </button></Dialog.Trigger>
    <Dialog.Portal container={container.current}><Dialog.Overlay className="company-alert-shade"/>
      <Dialog.Content className="company-alert-drawer" aria-describedby={undefined} onOpenAutoFocus={e=>{e.preventDefault();close.current?.focus();}}>
        <header><Dialog.Title>异常中心</Dialog.Title>{known&&<small>· {count} 条</small>}
          <Dialog.Close asChild><button ref={close} type="button" aria-label="关闭异常中心">×</button></Dialog.Close>
        </header>
        <div className="company-alert-body">
          {rows.map(row=><article className="company-alert-row" data-tone={row.tone} key={row.id}>
            <span className="company-alert-icon"><svg className="company-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d={row.tone==='red'?'M12 3 2 20h20ZM12 9v5m0 3h.01':'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 6v6l4 2'}/>
            </svg></span>
            <div><b>{row.title}</b><small>{row.detail}</small></div>
            {row.staleGroup?<CloseStaleEditingHelp group={row.staleGroup} count={row.count} store={store}/>:
              row.path&&<AlertLink path={row.path} tone={row.tone} onFollow={()=>setOpen(false)}>去处理 ›</AlertLink>}
          </article>)}
          {missing.map(source=>state[source]?.status==='failed'
            ?labels[source].map(label=><p className="company-alert-status" role="status" key={label}>{label} · 没读到</p>)
            :<p className="company-alert-status" role="status" key={source}>{labels[source].join('、')} · 正在读…</p>)}
          {!rows.length&&!missing.length&&<p className="company-alert-status" role="status">没有要处理的</p>}
          {server&&(!server.diskLow||server.rejected24h.disk+server.rejected24h.capacity===0)&&
            <p className="company-alert-status">{[!server.diskLow&&'服务器盘剩 '+diskSpace(server.diskFreeBytes),
              server.rejected24h.disk+server.rejected24h.capacity===0&&'近 24 小时拒收 0 次'].filter(Boolean).join(' · ')}</p>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
