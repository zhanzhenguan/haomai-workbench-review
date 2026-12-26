
import type {CurrentUser} from '../shared/schema';
import {CompanyPageHead} from './features/company/CompanyPageHead';
import {OverviewGroupTable,OverviewTrend,useOverviewBoard,useOverviewManage} from './features/overview/OverviewGroupsPanel';

export function OverviewGroupsPage({user,theme}:{user:CurrentUser;theme:string}){
  const dashboard=useOverviewBoard('day'),manage=useOverviewManage('today');
  return <main className="gemini-2">
    <CompanyPageHead title="四组进度与排行" section="经营总览" description="各组交了、已发、发布率和今日成交对照"/>
    {(dashboard?.error||manage?.error)&&<p className="g2-state" role="status">{dashboard?.error||manage?.error}</p>}
    <OverviewGroupTable dashboard={dashboard?.value} manage={manage?.value} read={dashboard}/>
    {dashboard?.value&&<OverviewTrend data={dashboard.value} recentOnly/>}
  </main>;
}
