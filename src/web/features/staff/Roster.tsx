
import type {Dashboard} from '../../../shared/core/dashboard';
import type {ReactNode} from 'react';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useOverviewRead} from '../overview/OverviewGroupsPanel';
import '../../styles/company/company-gemini-2.css';

type RosterPerson={
  id:string;name:string;phone:string;group:string;role:string;status:'active'|'disabled';leadTxt:string;
  accountCount:number;accountLines:{id:string;name:ReactNode;note:ReactNode}[];ver:string;versionKnown:boolean;
  dot:string;old:boolean;last:string;edit:()=>void;reset:()=>void;
};
type Props={
  people:RosterPerson[];groups:{label:string;sel:boolean;pick:()=>void;count:number}[];
  summary:ReactNode;query:string;onQuery:(e:React.ChangeEvent<HTMLInputElement>)=>void;
  onAdd:()=>void;onImport:()=>void;loaded:boolean;
};

export function Roster({people,groups,summary,query,onQuery,onAdd,onImport,loaded}:Props){
  const daily=useOverviewRead<Dashboard>('/dashboard?period=day');
  const totals=new Map(daily?.value?.members.map(row=>[row.id,row]));
  return <main className="gemini-2 g2-roster">
    <CompanyPageHead title="人员与账号配置名单" section="员工监控" description={summary}>
      <button type="button" className="g2-button" onClick={onImport}>批量导入</button>
      <button type="button" className="g2-button primary" onClick={onAdd}>＋ 添加人员</button>
    </CompanyPageHead>
    <section className="panel" aria-labelledby="g2-roster-title">
      <header className="panel-head"><h2 id="g2-roster-title">人员与账号配置名单</h2></header>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="按组筛选">{groups.map(g=>
          <button type="button" key={g.label} aria-label={g.label} aria-pressed={g.sel} onClick={g.pick}>{g.label}<small>{g.count}</small></button>)}</div>
        <input type="search" aria-label="搜姓名、手机号、视频号" placeholder="搜姓名、手机号、视频号" value={query} onChange={onQuery}/>
      </div>
      <div className="table-wrap"><table className="data-table"><thead><tr>
        <th>姓名 / 手机</th><th>所属组 / 身份</th><th>好麦版本</th><th>名下账号</th><th>今日发片</th><th>状态</th><th>操作</th>
      </tr></thead><tbody>{people.map(person=>{
        const totalsToday=totals.get(person.id);
        const status=person.status==='disabled'?'停用':person.dot?'在线':'离线';
        return <tr key={person.id} data-person-id={person.id}>
          <th scope="row"><span>{person.name}</span><small>{person.phone}</small></th>
          <td>{person.group} · {person.role}{person.leadTxt&&<small>{person.leadTxt}</small>}</td>
          <td><span className={'tag '+(person.old?'red':person.versionKnown?'green':'')}>{person.ver}{person.old?' · 旧版':''}</span></td>
          <td>{person.accountLines.length?<details><summary>{person.accountCount} 个</summary>
            <div className="g2-roster-lines">{person.accountLines.map((account,i)=><div key={account.id||i}>{account.name}{account.note&&<small>{account.note}</small>}</div>)}</div>
          </details>:person.accountCount+' 个'}</td>
          <td>{totalsToday?totalsToday.pub+' / '+totalsToday.sub:'—'}</td>
          <td><span className={'live-dot '+(person.dot?'green':person.status==='disabled'?'warn':'muted')}>{status}</span><small>{person.last}</small></td>
          <td><div className="g2-row-actions"><button type="button" className="g2-button" onClick={person.edit}>编辑</button>
            <button type="button" className="g2-button" onClick={person.reset}>重置密码</button></div></td>
        </tr>;
      })}</tbody></table></div>
      {!loaded?<p role="status" className="g2-state">正在读取人员…</p>:!people.length&&<p className="g2-state">没有符合条件的人员</p>}
      {daily?.error&&<p className="g2-state" role="status">今日发片没读到</p>}
    </section>
  </main>;
}
