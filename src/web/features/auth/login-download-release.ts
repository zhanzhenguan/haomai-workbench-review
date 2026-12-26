export type LoginDownloadRelease = {version: string; href: string; sizeMB?: number};

// Read electron-builder's small latest.yml subset without adding a YAML runtime.
function scalar(source: string): string | undefined {
  const value = source.trim();
  if (value.startsWith('"')) {
    const quoted = value.match(/^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/);
    if (!quoted) return;
    try { return JSON.parse(quoted[1]); } catch { return; }
  }
  if (value.startsWith("'")) {
    const quoted = value.match(/^'((?:[^']|'')*)'\s*(?:#.*)?$/);
    return quoted?.[1].replaceAll("''", "'");
  }
  if (/^[\[\]{}!&*|>]/.test(value)) return;
  return value.replace(/\s+#.*$/, '').trim() || undefined;
}

function downloadHref(path: string): string | undefined {
  if (/^https:\/\//.test(path)) {
    try {
      const url = new URL(path);
      if (url.protocol === 'https:' && url.hostname && !/[\s\u0000-\u001f]/.test(path)) return path;
    } catch { /* Invalid metadata stays invisible. */ }
    return;
  }
  // Keep relative paths inside /updates; encode each filename segment once.
  if (/^[\/\\]|[:\\\u0000-\u001f]/.test(path)) return;
  const segments = path.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return;
  return '/updates/' + segments.map(segment => encodeURIComponent(segment)).join('/');
}

export function parseLoginDownloadRelease(source: string): LoginDownloadRelease | undefined {
  if (/[\u0000\ufffd]/.test(source)) return;
  let version: string | undefined, path: string | undefined, size: number | undefined;
  let inFiles = false, inText = false, fileIndex = -1;
  const seen = new Set<string>();
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line) || line === '---' || line === '...') continue;
    if (line.includes('\t')) return;
    if (inText && /^\s/.test(line)) continue;
    const root = line.match(/^([A-Za-z][\w-]*):(?:\s+(.*))?$/);
    if (root) {
      const [, key, raw = ''] = root;
      inFiles = key === 'files' && !raw.trim();
      inText = key !== 'files' && /^[|>][-+\d]*$/.test(raw.trim());
      if (['version', 'path', 'files'].includes(key)) {
        if (seen.has(key)) return;
        seen.add(key);
      }
      if (key === 'version') version = scalar(raw);
      if (key === 'path') path = scalar(raw);
      if (key === 'files' && raw.trim() && raw.trim() !== '[]') return;
      if (/^["']/.test(raw.trim()) && scalar(raw) === undefined) return;
      continue;
    }
    if (inFiles) {
      const entry = line.match(/^\s*-\s+(.*)$/);
      if (entry) fileIndex++;
      const field = (entry?.[1] ?? line.trim()).match(/^([A-Za-z][\w-]*):\s+(.*)$/);
      if (fileIndex < 0 || !field || scalar(field[2]) === undefined) return;
      if (fileIndex === 0 && field[1] === 'size') {
        const value = scalar(field[2]);
        if (value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0) size = Number(value);
      }
      continue;
    }
    return;
  }
  if (!version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version) || !path) return;
  const href = downloadHref(path);
  if (!href) return;
  return {version, href, ...(size === undefined ? {} : {sizeMB: Math.round(size / 1024 / 1024)})};
}
