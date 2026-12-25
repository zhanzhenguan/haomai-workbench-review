import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

type WaveMember = {id: string; countSelected: boolean};

export function useLeaderWaveCounts(period: string, members: WaveMember[], belowBoard = false) {
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const warmup = useRef<IntersectionObserver>();
  const observeStage = useCallback((node: HTMLDivElement | null) => {
    warmup.current?.disconnect();
    warmup.current = undefined;
    if (!node || !belowBoard || typeof IntersectionObserver === 'undefined') {
      setStage(node);
      return;
    }
    // The old dashboard is below the board. Its count labels only need measuring near the viewport.
    const observer = new IntersectionObserver(entries => {
      if (warmup.current !== observer || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      warmup.current = undefined;
      setStage(node);
    }, { rootMargin: '240px' });
    warmup.current = observer;
    observer.observe(node);
  }, [belowBoard]);
  const people = JSON.stringify(members.map(member => member.id));
  const selected = members.find(member => member.countSelected)?.id;

  useLayoutEffect(() => {
    const wave = stage?.querySelector<HTMLElement>('.alive-dash-wave');
    if (!stage || !wave) return;

    const textMeasure = document.createElement('canvas').getContext('2d');
    const measure = () => {
      const labels = wave.querySelectorAll<HTMLElement>('.alive-dash-count');
      // The existing number animation can still be showing the previous period.
      // Use the new text's width with the same font when deciding once.
      if (textMeasure && labels[0]) textMeasure.font = getComputedStyle(labels[0]).font;
      const columns = Array.from(labels, label => {
        const column = label.parentElement!.getBoundingClientRect();
        const width = textMeasure?.measureText(label.dataset.countText ?? '').width ?? label.offsetWidth;
        return {center: column.left + column.width / 2, width, laidOut: column.width > 0};
      }).filter(column => column.laidOut).sort((a, b) => a.center - b.center);
      const crowded = columns.some((column, index) => {
        if (index === 0) return false;
        const previous = columns[index - 1];
        return column.center - previous.center < (column.width + previous.width) / 2 + 6;
      });
      stage.toggleAttribute('data-counts-crowded', crowded);
    };
    let viewportWidth = window.innerWidth;
    let waveWidth = wave.offsetWidth;
    let frame = 0;
    const resized = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const width = window.innerWidth;
        const nextWaveWidth = wave.offsetWidth;
        if (width === viewportWidth && nextWaveWidth === waveWidth) return;
        viewportWidth = width;
        waveWidth = nextWaveWidth;
        measure();
      });
    };
    measure();
    const observer = new ResizeObserver(resized);
    observer.observe(wave);
    window.addEventListener('resize', resized);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', resized);
    };
  }, [stage, period, people, selected]);

  useEffect(() => {
    if (!stage || matchMedia('(prefers-reduced-motion: reduce), (update: slow)').matches) return;
    // Use the same frame budget as the talent board, limited to one startup sample.
    let last = 0, elapsed = 0, frames = 0, slow = 0;
    let frame = requestAnimationFrame(function sample(at) {
      if (document.hidden) return;
      if (last && at > last) {
        const delta = at - last;
        elapsed += delta;
        frames++;
        if (delta > 20) slow++;
      }
      last = at;
      if (elapsed < 2000) frame = requestAnimationFrame(sample);
      else if (slow / frames > 0.1) stage.dataset.countMotion = 'static';
    });
    return () => cancelAnimationFrame(frame);
  }, [stage]);

  return observeStage;
}
