import {useEffect, useRef, useState} from 'react';
import {FlipText} from '../features/publish/CommentSelection';
import {parseLoginDownloadRelease, type LoginDownloadRelease} from './login-download-release';

export function useLoginDownload() {
  const [release, setRelease] = useState<LoginDownloadRelease>();
  const [started, setStarted] = useState(false);
  const busy = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // Presence only: bridge helpers can change state and must not run in render.
  const browser = !window.haomaiBridge;
  useEffect(() => {
    if (!browser) return;
    const controller = new AbortController();
    void fetch('/updates/latest.yml', {cache: 'no-store', signal: controller.signal})
      .then(response => response.ok ? response.text() : undefined)
      .then(text => {
        if (!controller.signal.aborted && text !== undefined) setRelease(parseLoginDownloadRelease(text));
      }).catch(() => {});
    return () => controller.abort();
  }, [browser]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const download = () => {
    // Leave the anchor's native download intact, including on subsequent clicks.
    if (busy.current) return;
    busy.current = true;
    setStarted(true);
    timers.current = [
      setTimeout(() => setStarted(false), 3000),
      setTimeout(() => {busy.current = false;}, matchMedia('(prefers-reduced-motion: reduce)').matches ? 3000 : 3550),
    ];
  };
  const info = release ? `Windows 版 ${release.version}${release.sizeMB === undefined ? '' : ` · ${release.sizeMB} MB`}` : '';
  return {
    downloadVisible: browser && !!release,
    downloadHref: release?.href,
    downloadState: started ? 'started' : 'ready',
    download,
    downloadInfo: <FlipText value={started ? 'started' : info} initialMotion={false}>{started ? '下载好以后，双击安装包' : info}</FlipText>,
    downloadLabel: <FlipText value={started ? 'started' : 'ready'} initialMotion={false}><span className="download-label">
      {started ? <svg className="download-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6.5"/></svg> : <svg className="download-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10"/></svg>}
      <span>{started ? '已开始下载' : '下载安装包'}</span>
    </span></FlipText>,
  };
}
