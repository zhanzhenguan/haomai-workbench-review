import {useContext,useEffect,useState} from 'react';
import type {AdFilm,AdPeriod} from '../../../shared/ad';
import type {ManageData} from '../../../shared/core/manage';
import type {CurrentUser} from '../../../shared/schema';
import {AdFilms,AdReceipt,useAdLedger} from '../talent/AdLedger';
import {adFreshnessTime} from '../../utils/ad-freshness';
import {api} from '../../utils/api';
import {DataLayout} from '../library/CompanyDataPages';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {LauncherBar,LauncherCap,LauncherContext,LauncherProvider} from '../admin/LauncherBrake';
import '../../styles/company/company-gemini-4.css';

const periods=[['day','昨天'],['week','近 7 天'],['month','本月']] as const;
const groupName='爆发组';

function LauncherPanel(){
  const brake=useContext(LauncherContext);
  return (brake?.data||brake?.error)?<section className="panel g4-launcher"><LauncherBar/></section>:null;
}

function LauncherCaps(){
  const status=useContext(LauncherContext)?.data;
  const allowed=!!status;
  const [talentIds,setTalentIds]=useState<string[]>([]);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!allowed)return;
    let active=true;
    api<ManageData>('/manage?period=today').then(data=>{
      if(active)setTalentIds(data.groups.filter(group=>group.name===groupName).flatMap(group=>group.talents.map(t=>t.id)));
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[allowed]);
  if(!status)return null;
  const talents=status.talents.filter(t=>talentIds.includes(t.talentId));
  if(!talents.length&&!error)return null;
  return <section className="panel" aria-label="达人上限（爆发组）">
    <div className="panel-head"><h2>达人上限（爆发组）</h2></div>
    {error?<p className="panel-body" role="alert">{error}</p>:<div className="table-wrap"><table className="data-table">
      <thead><tr><th scope="col">达人</th><th scope="col">投放上限</th></tr></thead>
      <tbody>{talents.map(t=><tr key={t.talentId}><th scope="row">{t.name}</th>
        <td><LauncherCap talentId={t.talentId} groupName={groupName}/></td></tr>)}</tbody>
    </table></div>}
  </section>;
}

function HaitunStatus(){
  const ledger=useAdLedger();
  const freshness=ledger?.data?.freshness;
  const lastRead=ledger&&freshness?.lastSuccessAt&&adFreshnessTime(freshness.lastSuccessAt,ledger.at);
  const suffix=lastRead?'（数据停在 '+lastRead+'）':'';
  const message=freshness?.needLogin?'海豚要重新登录'+suffix:
    ledger?.stale?'海豚读数暂停中'+suffix:lastRead?'海豚最后读数 '+lastRead:'还没读到海豚数据';
  return <div className="notice-banner" data-state={ledger?.stale?'stale':'normal'} role="status">{message}</div>;
}

export function CompanyHaitun({user,theme,period,onPeriod,onOpen}:{
  user:CurrentUser;theme:string;period:AdPeriod;onPeriod:(period:AdPeriod)=>void;onOpen:(film:AdFilm)=>void;
}){
  const ledger=useAdLedger();
  const periodRoi=ledger?.data?.source.length?ledger.data.totals.period.roi:null;
  const scopeControls=<div className="company-data-period seg" role="group" aria-label="投流周期">
    {periods.map(([id,label])=><button key={id} type="button" aria-pressed={period===id} onClick={()=>onPeriod(id)}>{label}</button>)}
  </div>;
  return <DataLayout theme={theme}>
    <CompanyPageHead title="海豚投流洞察" section="剪辑与投流" description="海豚投流花了多少、卖回多少"
      metric={<>ROI <b>{periodRoi?.toFixed(2)??'—'}</b></>}/>
    <div className={'g4 g4-haitun hb manage-page'+(theme==='dark'?' theme-dark':'')}>
      <LauncherProvider user={user}>
        <LauncherPanel/>
        <HaitunStatus/>
        {ledger?.error&&<p role="alert">{ledger.error}</p>}
        <div className="grid-2 g4-ad-grid">
          <AdReceipt companyControls={scopeControls}/>
          <AdFilms company onOpen={onOpen}/>
          {!ledger?.data?.source.length&&<section className="panel">
            <div className="panel-head"><h2>投流小票</h2>{scopeControls}</div>
            <div className="panel-body">
              {!ledger?.error&&<p role="status">{ledger?.data?'还没有投流数据':'正在拿投流数据'}</p>}
              {ledger?.user.role==='admin'&&ledger.group&&(ledger.data||ledger.error)&&
                <button type="button" className="g4-button" onClick={()=>ledger.changeGroup('')}>回到全公司</button>}
            </div>
          </section>}
        </div>
        <LauncherCaps/>
        <section className="panel" aria-label="计划包解析与调价建议">
          <div className="panel-head"><h2>计划包解析与调价建议</h2></div>
          <p className="panel-body">海豚恢复以后这里显示计划包和调价建议。</p>
        </section>
      </LauncherProvider>
    </div>
  </DataLayout>;
}
