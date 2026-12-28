import {useEffect,useState} from 'react';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {AdminAuditList,readAdminAudit,type AuditLog} from './AdminAuditList';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import '../../styles/admin/admin-audit.css';
import '../../styles/company/company-gemini-4.css';

const names:Record<string,string>={
  create_user:'建号',edit_user:'编辑人员',reset_password:'重置密码',revoke_token:'作废好麦登录',
  import_users:'批量导入',rename_group:'改组名',set_group_library:'改共享素材库',
  change_own_password:'修改自己的密码',bootstrap_admin:'创建首个管理员',
};

export function AdminAuditPage(){
  const company=useCompanyHeader();
  const [logs,setLogs]=useState<AuditLog[]>(),[error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;
    setError('');
    void readAdminAudit().then(result=>{
      if(active)setLogs(result.logs);
    }).catch(e=>{if(active)setError(e.message||'操作日志还没读出来');});
    return ()=>{active=false;};
  },[attempt]);

  return <main className={'company-nav-width admin-audit'+(company?' g4':'')}>
    <CompanyPageHead title="操作日志" section="资产与系统" description="最近 100 条操作日志"/>
    <section className={company?'panel':'admin-audit-list'} aria-label="最近 100 条操作日志">
      {error?<p role="alert">{error} <button onClick={()=>setAttempt(n=>n+1)}>重新读取</button></p>
        :logs?company?<div className="table-wrap"><table className="data-table">
          <thead><tr>{['时间 · 操作人','做了什么','对象'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{logs.map(log=><tr key={log.id}><td><time dateTime={new Date(log.createdAt).toISOString()}>{new Date(log.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</time> · {log.actorName}</td>
            <td><b>{names[log.action]||log.action}</b></td><td>{log.targetId||'整批操作'}</td></tr>)}</tbody>
        </table>{!logs.length&&<p className="panel-body">还没有操作记录</p>}</div>:<AdminAuditList logs={logs}/>:<p role="status">正在读操作日志…</p>}
    </section>
  </main>;
}
