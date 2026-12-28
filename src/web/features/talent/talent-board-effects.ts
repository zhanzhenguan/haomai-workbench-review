/** Decorative v7 island. Navigation and ranking data remain owned by TalentBoard. */
export function mountTalentEffects(root: HTMLElement) {
  const top = root.querySelector<HTMLElement>('.top3');
  const layer = top?.querySelector<HTMLElement>('.r2 .zw');
  const card = top?.querySelector<HTMLElement>('.r2 .tc');
  if (!top) return () => {};
  let seed = 18, boltId = 0;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  type Point = [number, number];
  const displace = (a: Point, b: Point, amount: number, depth: number, out: Point[]) => {
    if (!depth) { out.push(b); return; }
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy) || 1, offset = (rnd() - .5) * amount;
    const mid: Point = [(a[0] + b[0]) / 2 - dy / length * offset, Math.max(-1, (a[1] + b[1]) / 2 + dx / length * offset)];
    displace(a, mid, amount / 2, depth - 1, out); displace(mid, b, amount / 2, depth - 1, out);
  };
  const bolt = (side: 't' | 'r', position: number, big = false, duration = 6, delay = 0) => {
    // SVG CSS dimensions equal its viewBox, in actual pixels. Never scale an old path on resize.
    const w = side === 'r' ? (big ? 130 : 100) : (big ? 190 : 150), h = big ? 62 : 50, edge = 4;
    const mid: Point = [w / 2 + (rnd() - .5) * 24, big ? 30 + rnd() * 10 : 18 + rnd() * 10];
    const main: Point[] = [[8, 0]];
    displace(main[0], mid, 13, 4, main); displace(mid, [w - 8, 0], 13, 4, main);
    const branches: Point[][] = [];
    for (let k = 0, n = big ? 3 : 1 + Math.round(rnd()); k < n; k++) {
      const p = main[3 + Math.floor(rnd() * (main.length - 6))];
      if (p[1] <= 6) continue;
      const length = big ? 18 + rnd() * 12 : 12 + rnd() * 10, points = [p];
      displace(p, [p[0] + (rnd() - .5) * length * 1.2, p[1] + length * (.6 + rnd() * .5)], 7, 3, points);
      branches.push(points);
    }
    const path = (pts: Point[]) => 'M' + pts.map(([x, d]) => (side === 't' ? [x, h - edge - d] : [edge + d, x]).map(v => v.toFixed(1)).join(' ')).join('L');
    const id = 'tb-zap-' + boltId++, width = side === 'r' ? h : w, height = side === 'r' ? w : h;
    const at = side === 't' ? `left:${position}px;top:-${h - edge}px` : `top:${position}px;left:calc(100% - ${edge}px)`;
    const stroke = (d: string, wide: number, core: number) => `<path d="${d}" class="zap-glow" stroke-width="${wide}" filter="url(#${id})"/><path d="${d}" class="zap-core" stroke-width="${core}"/>`;
    return `<svg aria-hidden="true" class="zap${big ? ' big' : ''}${side === 'r' ? ' zr' : ''}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="width:${width}px;height:${height}px;${at};--zd:${duration}s;--zl:${delay}s"><defs><filter id="${id}" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="${big ? 2.4 : 1.8}"/></filter></defs><g fill="none" stroke-linecap="round" stroke-linejoin="round">${stroke(path(main), big ? 6 : 4.5, big ? 1.8 : 1.3)}${branches.map(b => stroke(path(b), 3, .9)).join('')}</g></svg>`;
  };
  let width = 0, height = 0;
  const resize = () => {
    if (!card || !layer) return;
    const w = card.offsetWidth, h = card.offsetHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w; height = h; seed = 18;
    // Clamp the full SVG footprint as well as its endpoints to each edge's usable length.
    const x = (ratio: number, big = false) => Math.max(0, Math.min(w - (big ? 190 : 150), w * ratio));
    const y = (ratio: number, big = false) => Math.max(0, Math.min(h - (big ? 130 : 100), h * ratio));
    layer.innerHTML = bolt('t', x(.1), false, 5.2, 0) + bolt('t', x(.1), false, 5.2, 2.6)
      + bolt('t', x(.56), false, 6.4, 1.3) + bolt('t', x(.56), false, 6.4, 4.5)
      + bolt('r', y(.3), false, 7.4, .7) + bolt('r', y(.3), false, 7.4, 4.4)
      + bolt('t', x(.34, true), true) + bolt('r', y(.1, true), true);
    layer.dataset.size = `${w}x${h}`;
  };
  const ro = new ResizeObserver(resize); if (card) ro.observe(card); resize();

  // Sample only visible animation frames, for two seconds; tab switches and drill-down
  // must not be mistaken for slow hardware. A decision lasts for this mounted board.
  let visible = false, raf = 0, last = 0, elapsed = 0, frames = 0, slow = 0, sampled = root.dataset.talentMotion === 'static';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const active = () => visible && !document.hidden && !root.classList.contains('paused') && !top.closest('[inert]') && !top.classList.contains('prep');
  const sample = (t: number) => {
    raf = 0;
    if (!active() || sampled || reduced.matches) { last = 0; return; }
    if (last) {
      const dt = t - last;
      if (dt > 0) { frames++; elapsed += dt; if (dt > 20) slow++; }
    }
    last = t;
    if (elapsed >= 2000) {
      sampled = true;
      root.dataset.talentMotion = slow / frames > .1 ? 'static' : 'full';
      root.dataset.talentFrameSample = `${slow}/${frames}`;
    } else raf = requestAnimationFrame(sample);
  };
  const sync = () => {
    const paused = !active();
    if (top.classList.contains('fx-paused') !== paused) top.classList.toggle('fx-paused', paused);
    if (!active() || reduced.matches) { cancelAnimationFrame(raf); raf = 0; last = 0; }
    else if (!sampled && !raf) raf = requestAnimationFrame(sample);
  };
  const io = new IntersectionObserver(es => { visible = es[0].isIntersecting; sync(); }); io.observe(top);
  const mo = new MutationObserver(sync);
  mo.observe(root, {attributes: true, attributeFilter: ['class']});
  const pane = top.closest('.pane'); if (pane) mo.observe(pane, {attributes: true, attributeFilter: ['inert']});
  mo.observe(top, {attributes: true, attributeFilter: ['class']});
  document.addEventListener('visibilitychange', sync); reduced.addEventListener('change', sync);
  return () => {
    cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); mo.disconnect();
    document.removeEventListener('visibilitychange', sync); reduced.removeEventListener('change', sync);
  };
}
