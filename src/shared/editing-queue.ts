export type EditingQueueState = 'queued' | 'running' | 'awaiting_import' | 'awaiting_receipt' | 'returned' | 'stuck';

export function editingQueueBadge(item:{editingQueueState?:string;editingQueueReason?:string},canWithdraw=false) {
  switch(item.editingQueueState) {
    case 'stuck': return {label:'待核对',title:item.editingQueueReason};
    case 'queued': return {label:'排队中'};
    case 'running': return {label:'剪辑中'};
    case 'awaiting_receipt': return {label:'剪辑已完成，等原电脑收件'};
    case 'awaiting_import': return {label:'等导入'};
    case 'returned': return {label:'被退回'};
    default: return {label:canWithdraw?'排队中':'已交剪辑'};
  }
}

/** Display categories only; keep the existing workflow status and actions. */
export function editingItemTab(item: {st: string; editingQueueState?: string}) {
  if (item.st !== 'make') return item.st;
  if (item.editingQueueState === 'queued') return 'queued';
  if (item.editingQueueState === 'returned') return 'returned';
  if (item.editingQueueState === 'awaiting_import') return 'jy';
  return 'make';
}

export function editingItemLabel(item: {st: string; editingQueueState?: string}) {
  return item.st === 'make' && item.editingQueueState === 'queued' ? '排队' :
    item.st === 'make' && item.editingQueueState === 'returned' ? '退回' :
    item.st === 'make' && item.editingQueueState === 'awaiting_import' ? '待导入' : '正在做';
}
