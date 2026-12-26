
import * as Dialog from '@radix-ui/react-dialog';
import type {Member} from '../../../shared/core/dashboard';
import {companyPaths} from '../../utils/company-navigation';
import {goPage} from '../../utils/navigation';
import {relativeTime, staffRole, StaffWorkspace, staffText, timeOf, type StaffBoardRead, type StaffNudge} from './StaffWorkspace';

const activityLabels = {submitted: '交片', imported: '导入', published: '发布成功', returned: '被退回', read: '拿数据', stuck: '待核对'} as const;
export type StaffActivity = {type: keyof typeof activityLabels; at: number; text: string};

export function StaffNumbers({member}: {member: Member}) {
  return <dl className="staff-card-metrics emp-metrics">
    <div className="emp-metric"><dt>今日交片</dt><dd>{member.sub}</dd></div>
    <div className="emp-metric"><dt>已发出</dt><dd data-tone="accent">{member.pub}</dd></div>
    <div className="emp-metric"><dt>剪映里</dt><dd>{member.jy}</dd></div>
    <div className="emp-metric"><dt>发布率</dt><dd data-tone={member.sub > 0 && member.rate < 30 ? 'bad' : undefined}>{member.sub === 0 ? '—' : member.rate + '%'}</dd></div>
  </dl>;
}

export function StaffTimeline({activity, now, message}: {activity?: StaffActivity[]; now: number; message?: string}) {
  return <div className="staff-recent emp-timeline" aria-label="最近操作">
    {message && <small>{message}</small>}
    {activity && (activity.length ? <ol>{activity.map((row, i) => <li className="emp-log-row" key={i}>
      <time title={timeOf(row.at)}>{relativeTime(row.at, now, true)}</time>
      <span className={'tag ' + (row.type === 'published' ? 'green' : row.type === 'returned' || row.type === 'stuck' ? 'red' : '')}>{activityLabels[row.type]}</span>
      <span className="staff-recent-text">{staffText(row.text)}</span></li>)}</ol> : <small>7 天内没有记录</small>)}
  </div>;
}

export function StaffDrawer({id, host, member, now, version, recent, activityStatus, board, nudge, onClose}: {
  id: string; host: HTMLElement; member?: Member; now: number; version?: string | null; recent?: StaffActivity[]; activityStatus: string;
  board: StaffBoardRead; nudge: StaffNudge; onClose: () => void;
}) {
  return <Dialog.Root open onOpenChange={open=>{if (!open) onClose();}}>
    <Dialog.Portal container={host}>
      <Dialog.Overlay className="g2-dialog-overlay"/>
      <Dialog.Content className="drawer staff-drawer">
        <StaffWorkspace id={id} board={board} header={(visible, body) => <>
          <header className="drawer-head"><div>
            <Dialog.Title>{visible ? staffText(visible.name) + ' · ' : ''}员工工作台快照</Dialog.Title>
            <Dialog.Description>{visible ? staffText(visible.groupName) + ' · ' + staffRole(visible) + (version ? ' · 客户端 ' + staffText(version) : '') : '只读工作台'}</Dialog.Description></div>
            <Dialog.Close aria-label="关闭员工工作台">×</Dialog.Close></header>
          <div className="drawer-body staff-workspace">
            {visible && <><StaffNumbers member={visible}/><section className="panel staff-drawer-activity"><h3>最近操作</h3>
              <StaffTimeline activity={recent} now={now} message={activityStatus}/></section></>}
            {body}
          </div>
          {visible && member && <footer className="drawer-foot">
            <button type="button" className="g2-button" disabled={nudge.busy} onClick={()=>void nudge.send(member)}>复制催办话术</button>
            <button type="button" className="g2-button primary" onClick={()=>goPage(companyPaths.deviceHealth + '?' + new URLSearchParams({user:member.name}))}>拉取终端日志</button>
            {nudge.message && <small role="status">{nudge.message}</small>}
          </footer>}
        </>}/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
