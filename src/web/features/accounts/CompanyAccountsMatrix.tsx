import * as Dialog from '@radix-ui/react-dialog';
import type {MouseEvent, ReactNode} from 'react';
import {manageMoney, type ManageAccount, type ManageGroup, type ManageTalent, type ManageTotals} from '../../../shared/core/manage';
import {CoverImage} from '../../components/CoverImage';
import {companyPaths} from '../../utils/company-navigation';
import {goPage} from '../../hooks/video-read';
import {hasManageIssues, ManageIssueMarks} from '../admin/ManageIssues';
import '../../styles/company/company-gemini-3.css';
import '../../styles/company/company-gemini-4.css';

const periods = [['today','今天'],['day','昨天'],['week','近 7 天'],['month','本月']];
const sorts = [['sales','按今日成交排'],['roi','按投流投产排'],['count','按发片排']];
const timestamp = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export const hasMatrixIssue = (account:ManageAccount) => hasManageIssues(account) || account.login?.state === 'lost';

function MatrixTotals({totals, label, talent = false, adReturn}: {totals:ManageTotals; label:string; talent?:boolean; adReturn:(t:ManageTotals)=>string}) {
  return <div className={talent ? 'g3-talent-totals' : 'g3-group-totals'}>
    <span><small>{label}</small><b className="g3-money">{manageMoney(totals.salesFen)}</b>{totals.salesFen===null ? <small>没读到</small> : totals.salesCoverage.read<totals.salesCoverage.expected && <small>{totals.salesCoverage.read}/{totals.salesCoverage.expected} 已读</small>}</span>
    <span><small>投流投产</small><b className={totals.roi===null?'':totals.roi>=1.5?'g3-positive':'g3-negative'}>{totals.roi?.toFixed(2) ?? '—'}</b><small>{adReturn(totals)}</small></span>
    <span><small>排了</small><b>{totals.planned}</b></span>
    <span><small>发了</small><b>{totals.published}</b></span>
  </div>;
}

type MatrixProps = {
  groups:ManageGroup[]; groupOptions:ManageGroup[]; groupId:string; talentId:string; admin:boolean;
  people:{id:string|null; people:ManageAccount['owner'][]}[]; person:string; period:string; day:string; today?:string;
  sort:string; onlyIssues:boolean; issueCount:number; label:string; warning:string|null; entering:boolean;
  change:(patch:Record<string,string>,scroll?:boolean)=>void; pickPerson:(id:string)=>void; pickSort:(id:string)=>void;
  toggleIssues:()=>void; pickTalent:(group:string,talent:string)=>void; pickAccount:(group:string,talent:string,account:string)=>void;
  openIssues:(event:MouseEvent<HTMLButtonElement>,account:ManageAccount,talent:ManageTalent)=>void;
  account?:ManageAccount; drawer:ReactNode; adReturn:(t:ManageTotals)=>string;
};

export function CompanyAccountsMatrix(p:MatrixProps) {
  const groups = p.groups.filter(g=>!p.groupId || g.id===p.groupId);
  const days = p.today ? Array.from({length:14},(_,i)=>new Date(Date.parse(p.today+'T00:00:00Z')-(i+1)*86_400_000).toISOString().slice(0,10)) : [];
  return <div className={'g3 g3-matrix'+(p.entering?' g3-enter':'')}>
    <a className="tag g4-launcher-link" href={companyPaths.ad} onClick={event=>{
      if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      goPage(companyPaths.ad);
    }}>投放全停、达人上限在「海豚投流洞察」</a>
    <div className="g3-toolbar">
      <div className="seg" role="group" aria-label="排序">{sorts.map(([id,label])=><button key={id} aria-pressed={p.sort===id} onClick={()=>p.pickSort(id)}>{label}</button>)}</div>
      <button className="g3-button g3-issue-filter" aria-pressed={p.onlyIssues} onClick={p.toggleIssues}>只看异常号（{p.issueCount}）</button>
      <small className="g3-pip-legend">橙格 = 已发 · 浅橙 = 已排</small>
    </div>
    <div className="g3-toolbar">
      <div className="seg" role="group" aria-label="时间范围">{periods.map(([id,label])=><button key={id} aria-pressed={!p.day&&p.period===id} onClick={()=>p.change({period:id,day:''})}>{label}</button>)}</div>
      <select aria-label="选日期" value={p.day} onChange={e=>p.change({period:p.period==='today'?'day':p.period,day:e.target.value})}><option value="">选日期</option>{days.map(day=><option key={day} value={day}>{day.slice(5)}</option>)}</select>
      {p.admin&&<select aria-label="筛选组" value={p.groupId} onChange={e=>p.change({group:e.target.value,talent:'',person:'',account:''})}><option value="">全部组</option>{p.groupOptions.map(group=><option key={group.id} value={group.id}>{group.name}</option>)}</select>}
    </div>
    <div className="g3-toolbar g3-owners" role="group" aria-label="按人筛">
      <button className="g3-button" aria-pressed={!p.person} onClick={()=>p.pickPerson('')}>全部人员</button>
      {p.people.flatMap(group=>group.people).map(person=><button key={person.id} className="g3-button" aria-pressed={p.person===person.id} onClick={()=>p.pickPerson(person.id)}>{person.name}</button>)}
    </div>
    {p.talentId&&<button className="g3-button" onClick={()=>p.change({talent:'',account:''})}>看所有达人</button>}
    {p.warning&&<p className="notice-banner">{p.warning}</p>}
    {groups.map(group=>{
      const talents=group.talents.filter(t=>!p.talentId||p.talentId===t.id);
      return <section key={group.id} className="panel g3-group">
        <div className="panel-head"><div><h2>{group.name}</h2><small>组长 {group.leader} · {group.talents.length} 位达人 · {group.count} 个号</small></div><MatrixTotals totals={group} label={p.label} adReturn={p.adReturn}/></div>
        {talents.map(talent=><article className="talent-block" key={talent.id} data-talent-key={group.id+':'+talent.id}>
          <div className="g3-talent-name">
            <button className="g3-identity" onClick={()=>p.pickTalent(group.id,talent.id)} aria-label={'查看'+talent.name+'的号'}>
              {talent.avatarUrl?<CoverImage src={talent.avatarUrl} alt="" loading="lazy"/>:<span className="g3-avatar">{talent.name.slice(-1)}</span>}
              <b>{talent.name}</b>
            </button>
            <small>{group.name} · 小组长 {[...new Set(talent.accounts.map(a=>a.owner.leadName).filter(Boolean))].join('、')||'—'}</small>
            <small>运营：{[...new Set(talent.accounts.map(a=>a.owner.name))].join('、')}</small>
          </div>
          <div className="account-tiles">{talent.accounts.map(account=>{
            const offline=account.login?.state==='lost';
            const issues=hasManageIssues(account);
            const hasIssue=offline||issues;
            return <article className={'acc-tile'+(hasIssue?' issue':'')} key={account.id}>
              <button className="g3-account-open" aria-label={account.name} onClick={()=>p.pickAccount(group.id,talent.id,account.id)}>
                <b className="acc-tile-name">{account.name}</b>
                <span className="acc-tile-gmv" title={account.salesFen===null?'没读到':undefined}>{manageMoney(account.salesFen)}</span>
                <span className="acc-tile-meta"><span className="seat-pips" aria-hidden="true">{Array.from({length:account.planned},(_,index)=><i key={index} className={index<account.published?'done':'plan'}/>)}</span><small>发了 {account.published} / 排了 {account.planned}</small></span>
                <small className={hasIssue?'g3-negative':''}>{offline?account.login.lostAt?'掉线 '+timestamp.format(account.login.lostAt):'登录掉线':issues?account.issues?.realname?'实名前发不了':account.issues?.throttled?'可能限流':'有违规记录':account.salesReadAt?'读数 '+timestamp.format(account.salesReadAt):'还没读到成交'}</small>
              </button>
              {hasIssue&&<div className="g3-account-flags">{offline&&<span className="tag g3-negative">要扫码</span>}{issues&&<ManageIssueMarks account={account} onOpen={event=>p.openIssues(event,account,talent)}/>}</div>}
            </article>;
          })}</div>
          <MatrixTotals totals={talent} label={p.label} talent adReturn={p.adReturn}/>
        </article>)}
        {!talents.length&&<p className="g3-empty">{p.onlyIssues?'没有异常号':`${group.members} 个人，还没接号`}</p>}
      </section>;
    })}
    {!groups.length&&<p className="g3-empty">{p.onlyIssues?'没有异常号':'还没接号'}</p>}
    <Dialog.Root open={!!p.account} onOpenChange={open=>{if(!open)p.change({account:''});}}>
      {p.account&&<><Dialog.Overlay className="g3-overlay"/><Dialog.Content aria-describedby={undefined} className="g3-drawer">
        <div className="panel-head"><Dialog.Title>{p.account.name}</Dialog.Title><Dialog.Close className="g3-button" aria-label="关闭账号详情">×</Dialog.Close></div>
        {p.drawer}
      </Dialog.Content></>}
    </Dialog.Root>
  </div>;
}
