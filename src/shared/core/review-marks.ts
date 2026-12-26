export const REVIEW_MARK_BATCH_SIZE = 2000;
export const REVIEW_MARK_ID_LIMIT = 128;

export type ReviewMarkChange = {id: string; marked: boolean; restoreAt?: number};
export type ReviewMarksSnapshot = {revision: number; ids: readonly string[]; markedAt?: Readonly<Record<string,number>>};
