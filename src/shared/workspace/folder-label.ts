import {shortVideoId, videoListNames, type VideoNameInput} from '../video-name.js';

export function folderFileStem(filename = '') {
  return filename.replace(/^.*[\\/]/u, '').replace(/\.(?:mp4|mov|m4v|mkv|avi|webm)$/iu, '');
}

interface DisplayItem {
  id: string;
  taskId?: string;
  file: string;
  product: string;
  script?: string;
  namingInput?: VideoNameInput;
  fromFolder?: boolean;
  traffic?: boolean;
  line?: string;
}

export function workspaceVideoLabels(items: readonly DisplayItem[], baseNames?: readonly string[]) {
  const standard = videoListNames(items.map(item => ({
    ...(item.namingInput || {product: item.product, filename: item.file, copy: item.script}),
    id: item.id,
    taskId: item.taskId,
  })), baseNames);
  const originals = items.map(item =>
    item.traffic || (item.fromFolder && item.line !== 'remix' && item.line !== 'dedup')
      ? folderFileStem(item.file) : '');
  const labels = items.map((item, index) => originals[index] || standard[index] || item.product);
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) || 0) + 1);
  return labels.map((label, index) =>
    originals[index] && (counts.get(label) || 0) > 1 ? label + '-' + shortVideoId(items[index].id) : label);
}
