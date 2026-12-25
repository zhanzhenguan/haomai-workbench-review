export const returnedFallback = '剪辑退回了，请按要求重交';
export const missingVideoDeliveryReason = '共享盘上的成片已清掉，这台电脑还没收到，请重交';

export const oldHostClearedVideoMessage = '这台好麦版本旧，这张卡重交不了，请先更新好麦';
export function isClearedVideoReturn(item:{editingQueueReason?:string;delivery?:string}){
  return item.editingQueueReason===missingVideoDeliveryReason&&item.delivery==='video';
}

// Keep in sync with scripts/editing-queue-reason.mjs (tested against the same cases).
export function returnedReason(message: unknown): string {
  if (typeof message !== 'string') return returnedFallback;
  const text = message.slice(0, 20000).normalize('NFC')
    .replace(/["“'‘](?:[a-z]:[\\/]|\\\\|\/)[^"”'’\r\n]*["”'’]/gi, ' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s，。；！？、<>"'）)]+/gi, ' ')
    .replace(/\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|io|ai|tv)(?:[\/?:#][^\s，。；！？、<>"'）)]*)?/gi, ' ')
    .replace(/[a-z]:[\\/][^\s，。；！？、<>"'）)\]]*|\\\\[^\s，。；！？、<>"'）)\]]*|(?:\.{1,2}[\\/]|\/)[^\s，。；！？、<>"'）)\]]*/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(text) ? Array.from(text).slice(0, 200).join('') : returnedFallback;
}

export function queueReason(state: string, reason: unknown): string {
  if (state === 'returned') return returnedReason(reason);
  return ({queued:'剪辑还在排队',running:'剪辑正在处理',awaiting_import:'剪辑已经做好，等同事导入剪映',
    failed:'剪辑没做成，需要重新处理',cancelled:'剪辑任务已取消，需要核对是否重做',
    missing:'队列里找不到这条任务，需要核对交件',unknown:'任务状态无法识别'} as Record<string,string>)[state] || '剪辑任务需要核对';
}

/** Old hosts reported no kind. Only explicit requests to correct a submission count as returns. */
export function problemReason(kind: unknown, reason: unknown): {state: 'returned'|'failed'; reason: string} {
  const cleaned = returnedReason(reason);
  const returned = kind === 'returned' || (kind == null &&
    /对不上|请(?:换成|重交|拆成)|请[^。！？]{0,100}(?:拆成|分别提交|重新提交)|请补齐[^。！？]{0,80}(?:重交|文案|口播)/u.test(cleaned));
  return returned ? {state:'returned',reason:cleaned} : {state:'failed',reason:queueReason('failed','')};
}
