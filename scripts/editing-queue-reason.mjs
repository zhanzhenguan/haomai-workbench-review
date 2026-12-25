export const returnedFallback = '剪辑退回了，请按要求重交';

// Keep in sync with src/shared/queue-reason.ts (tested against the same cases).
export function returnedReason(message) {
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

export function queueReason(state, reason) {
  if (state === 'returned') return returnedReason(reason);
  return ({queued:'剪辑还在排队',running:'剪辑正在处理',awaiting_import:'剪辑已经做好，等同事导入剪映',
    failed:'剪辑没做成，需要重新处理',cancelled:'剪辑任务已取消，需要核对是否重做',
    missing:'队列里找不到这条任务，需要核对交件',unknown:'任务状态无法识别'})[state] || '剪辑任务需要核对';
}
