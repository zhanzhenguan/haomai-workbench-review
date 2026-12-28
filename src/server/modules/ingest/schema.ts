// 报数入口的入参 schema 统一在这里列出（主机协议与工作台共用同一份定义）。
export {eventBatch, statsBatch, readStatsBatch, accountReadBatch} from '../../../shared/workspace/ingest.js';
export {notificationBatch} from '../../../shared/editing/make-observations.js';
export type {AccountReading, AccountStats, IngestEvent} from '../../../shared/workspace/ingest.js';

export type MediaKind = 'cover' | 'preview';

/** 封面与预览的字节上限；路由的多部分解析限制与服务端复核共用同一来源。 */
export const mediaUploadLimit = (kind: MediaKind) => (kind === 'cover' ? 300 * 1024 : 5 * 1024 * 1024);