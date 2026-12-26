// 11-09: pages load on first use, so opening 好麦 downloads only the page in front of the person.
// The rest of that person's pages are fetched quietly a few seconds after the first page is up, so moving
// between pages stays instant. If a page file is gone (a new release went live while this page stayed open),
// use the same refresh protection as the version bar.
import { Component, Suspense, createElement, lazy, useState, type ComponentType, type ReactNode } from "react";
import { noteMissingPage, refreshNow } from './utils/build-refresh';

class PageLoadError extends Error {
  constructor(readonly reason: unknown) { super("页面文件没取到"); }
}

const themeClass = (theme?: string) => "hb" + (theme === "dark" ? " theme-dark" : "");

/** The same screen 好麦 shows while it opens. */
export function PageWait({ theme }: { theme?: string }) {
  return <div className={themeClass(theme)}><div className="auth-wait" role="status">正在打开好麦…</div></div>;
}

/** Catches only a page file that could not be fetched; any other error goes up exactly as before. */
class PageBoundary extends Component<{ theme?: string; children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {};
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: unknown) { if (error instanceof PageLoadError) noteMissingPage(); }
  render() {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    if (!(error instanceof PageLoadError)) throw error;
    return <div className={themeClass(this.props.theme)}><div className="auth-wait" role="alert">这一页没打开，<button type="button" onClick={refreshNow}>再打开一次</button></div></div>;
  }
}

export type LazyPage<P, M> = ComponentType<P> & { preload(): Promise<M> };

export function lazyPage<M, P extends object>(
  load: () => Promise<M>,
  pick: (module: M) => ComponentType<P>,
  wait: ((props: P) => ReactNode) | null = (props) => <PageWait theme={(props as { theme?: string }).theme} />,
): LazyPage<P, M> {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<M> | undefined;
  const preload = () => pending ||= load().then(
    (module) => { loaded = pick(module); return module; },
    (error) => { pending = undefined; throw error; },
  );
  const Lazy = lazy(() => preload().then((module) => ({ default: pick(module) }), (error) => { throw new PageLoadError(error); })) as unknown as ComponentType<P>;
  function Page(props: P) {
    // Decided once per mount: an already-loaded page renders directly (no flash); otherwise it waits behind Suspense.
    const [ready] = useState(() => loaded);
    if (ready) return createElement(ready, props);
    return <PageBoundary theme={(props as { theme?: string }).theme}>
      <Suspense fallback={wait ? wait(props) : null}>{createElement(Lazy, props)}</Suspense>
    </PageBoundary>;
  }
  return Object.assign(Page, { preload });
}

/** Fetch pages one after another without disturbing anything; a failure is retried when the page is opened. */
export async function preloadQuietly(loaders: readonly (() => Promise<unknown>)[]) {
  for (const load of loaders) {
    try { await load(); } catch { /* fetched again when opened */ }
  }
}
