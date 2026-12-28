import type {MakeVersion} from '../../../shared/editing/make';
import type {WorkspaceDownloadResult} from '../workspace/workspace-downloads';

const normalize = (path: string) => path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();

export function downloadParent(path: string) {
  return path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
}

export function legacyDownloadSummary(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : String(error);
  const match = /^(\d+) 条下好了，(\d+) 条成品找不到（原片过期了，重新做一份）$/.exec(message);
  return match && {message, good: Number(match[1])};
}

export function legacyDownloadSuccesses(before: MakeVersion[], after: MakeVersion[], target: string, good: number): WorkspaceDownloadResult[] {
  if (!target || !good) return [];
  const expected = normalize(target);
  const byId = new Map(after.map(row => [row.id, row]));
  const candidates = before.flatMap(row => {
    const path = byId.get(row.id)?.downloadedTo;
    if (!path || normalize(downloadParent(path)) !== expected) return [];
    return [{videoId: row.id, name: row.product, ok: true, path, changed: normalize(row.downloadedTo || '') !== normalize(path)}];
  });
  // A stale or broken copy might still have a saved path in the target.
  // When more paths match than the host verified, only show new paths.
  return candidates.length <= good ? candidates : candidates.filter(result => result.changed).slice(0, good);
}
