import type { VideoNameInput } from '../../../shared/video-name.js';
import { videoName, videoListNames } from '../../../shared/video-name.js';
import type { LedgerDatabase } from '../../db.js';

export function videoNamingInput(row: any, source = row.source_json ? JSON.parse(row.source_json) : {}): VideoNameInput {
  return { product: row.product_confirmed === 0 ? '' : row.product || '', filename: row.filename || '', copy: row.copy || '', ...(source.talent ? {talent: source.talent} : {}) };
}
export function titledVideos(db: LedgerDatabase, videos: any[]) {
  const sources = new Map<string, any>();
  const missing = videos.filter(v => !Object.hasOwn(v, 'filename')).map(v => v.id);
  for (let start = 0; start < missing.length; start += 500) {
    const ids = missing.slice(start, start + 500);
    const rows = db.prepare(`SELECT video_id,filename,product_confirmed,source_json FROM source_files WHERE video_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as any[];
    for (const source of rows) sources.set(source.video_id, source);
  }
  const parsed = new Map<string, any>(), titles = new Map<string, string>(), baseNames: string[] = [];
  const rows = videos.map(v => {
    const source = Object.hasOwn(v, 'filename') ? v : sources.get(v.id), text = source?.source_json;
    let saved = text ? parsed.get(text) : {};
    if (!saved) { saved = JSON.parse(text); parsed.set(text, saved); }
    const namingInput = videoNamingInput({...v, ...source}, saved), key = JSON.stringify(namingInput);
    let name = titles.get(key);
    if (name === undefined) { name = videoName(namingInput); titles.set(key, name); }
    baseNames.push(name);
    return {...v, namingInput, taskId: saved.taskId || undefined, title: name || v.product || ''};
  });
  return {rows,baseNames};
}
export function namedVideos(db: LedgerDatabase, videos: any[]) {
  const {rows,baseNames}=titledVideos(db,videos);
  const names = videoListNames(rows.map(v => ({...v.namingInput, id:v.id, taskId:v.taskId})), baseNames);
  return rows.map((v, i) => ({...v, displayName: names[i] || v.title}));
}
