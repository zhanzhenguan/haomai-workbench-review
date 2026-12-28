import {timedBridge} from '../lib/perf';
import {createContext,useContext,useRef,type MouseEvent,type PointerEvent,type RefObject} from 'react';
// When the server says a newer page build is live, refresh by itself
// only when nothing can be lost; otherwise show a thin bar and let the person click. 好麦 used to need a full restart.
import { entryName, WEB_BUILD_HEADER } from "../../shared/web-build";

export type BuildRefreshView = { phase: "idle" | "prompt" | "countdown"; seconds: number };
export const IDLE_MS = 2 * 60000;
export const GUARD_MS = 10 * 60000;
const COUNTDOWN_SECONDS = 3;
const CHECK_MS = 5000;
const PROBE_MS = 5 * 60000;
const KEY = "haomai-build-reload";

let own: string | undefined;
/** This page's own build: the hashed main entry script it was loaded with ("" on the dev server or in tests). */
export function ownBuild() {
  if (own === undefined) {
    own = "";
    for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')) {
      let path = "";
      try { path = new URL(script.src, location.href).pathname; } catch { continue; }
      const name = entryName(path);
      if (name) { own = name; break; }
    }
  }
  return own;
}

let latest = "";
let view: BuildRefreshView = { phase: "idle", seconds: 0 };
let lastInput = 0;
let poll: ReturnType<typeof setInterval> | undefined;
let countdown: ReturnType<typeof setInterval> | undefined;
let checking = false, reloading = false, installed = false;
let probing = false, uploads = 0, navigation = 0;
let missingPage: { source: string; target?: string } | undefined;
export const BuildNavigationPreload = createContext<((path: string) => Promise<unknown> | undefined) | undefined>(undefined);
const listeners = new Set<() => void>();
function show(next: BuildRefreshView) {
  if (next.phase === view.phase && next.seconds === view.seconds) return;
  view = next;
  for (const listener of listeners) listener();
}
export const buildRefreshView = () => view;
export function subscribeBuildRefresh(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Keyboard and mouse use, for the "nothing for 2 minutes" rule. Installed once at start. */
export function installBuildRefresh() {
  if (installed) return;
  installed = true;
  lastInput = Date.now();
  const touch = () => { lastInput = Date.now(); };
  for (const type of ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"])
    window.addEventListener(type, touch, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    void probeBuild();
    if (latest) void check();
  });
  window.addEventListener("focus", () => void probeBuild());
  const routeChanged = () => { navigation++; clearMissingPage(); };
  window.addEventListener("popstate", routeChanged);
  window.addEventListener("hashchange", routeChanged);
  setInterval(() => void probeBuild(), PROBE_MS);
}

async function probeBuild() {
  if (document.hidden || probing || reloading || !ownBuild()) return;
  probing = true;
  try {
    const response = await fetch("/api/web-build", { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(10000) });
    noteServerBuild(response.headers.get(WEB_BUILD_HEADER));
  } catch { /* A foreground event or the next interval can try again. */ }
  finally { probing = false; }
}

/** Called with the header of every API answer, 200 and 304 alike. */
export function noteServerBuild(value: string | null | undefined) {
  const mine = ownBuild(), build = (value || "").trim();
  if (!mine || !build) return;
  if (build === mine) {
    latest = "";
    if (!missingPage) { stopTimers(); show({ phase: "idle", seconds: 0 }); forgetReload(); }
    return;
  }
  latest = build;
  poll ||= setInterval(() => void check(), CHECK_MS);
  void check();
}

function stopTimers() {
  if (poll) clearInterval(poll);
  if (countdown) clearInterval(countdown);
  poll = countdown = undefined;
}
function clearMissingPage() {
  missingPage = undefined;
  if (!latest) { stopTimers(); show({ phase: "idle", seconds: 0 }); }
}

// Anything that would lose what the person is doing: open dialogs, sheets, drawers, a selection bar.
function overlayOpen(closingDialog?: HTMLElement | null) {
  for (const el of document.querySelectorAll<HTMLElement>('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],.mask,.drawer,.batch,[data-refresh-blocked]'))
    if (el !== closingDialog && el.getClientRects().length) return true;
  return false;
}
export function editingFieldFocused() {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image", "hidden"].includes(el.type);
}
function reloadedRecently(now: number) {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return false;
    const at = JSON.parse(raw)?.at;
    // A clock that went back a little still counts as "just reloaded".
    return typeof at === "number" && Math.abs(now - at) < GUARD_MS;
  } catch {
    return true; // cannot tell whether we just reloaded: never loop, leave it to the person
  }
}
function rememberReload() {
  try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), from: ownBuild(), to: latest })); return true; } catch { return false; }
}
// Without a working sessionStorage the loop guard cannot hold, so only the person may refresh.
function canRemember() {
  try { sessionStorage.setItem(KEY + "-probe", "1"); sessionStorage.removeItem(KEY + "-probe"); return true; } catch { return false; }
}
function forgetReload() {
  try {
    const record = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (record?.from !== ownBuild() || !reloadedRecently(Date.now())) sessionStorage.removeItem(KEY);
  } catch { /* nothing to forget */ }
}

export async function withWebUpload<T>(upload: () => Promise<T>): Promise<T> {
  uploads++;
  try { return await upload(); }
  finally { uploads--; }
}

function pageCanRefresh(closingDialog?: HTMLElement | null) {
  return uploads === 0 && !overlayOpen(closingDialog) &&
    (!editingFieldFocused() || !!closingDialog?.contains(document.activeElement));
}

async function hostIdle() {
  const host = timedBridge(window.haomaiBridge);
  // Without the activity bridge we cannot know whether 好麦 is handing in, importing or publishing.
  if (!host || host.isMock || host.capabilities?.activity !== 1 || typeof host.activity?.get !== "function") return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(host.activity.get()).then(state => state?.busy === false),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2000); }),
    ]);
  } catch { return false; }
  finally { clearTimeout(timer); }
}

/** Recheck page activity after the asynchronous host reply. */
export async function canAutoRefresh(now = Date.now()) {
  const idle = (at: number) => document.hidden || at - lastInput >= IDLE_MS;
  return !reloadedRecently(now) && pageCanRefresh() && idle(now) &&
    await hostIdle() && pageCanRefresh() && idle(Date.now());
}

export function noteMissingPage(target?: string) {
  // A background root can also fail. Keep the destination the person already clicked.
  if (target || !missingPage) missingPage = { source: location.href, target };
  poll ||= setInterval(() => void check(), CHECK_MS);
  show({ phase: "prompt", seconds: 0 });
  void check();
}

export function useBuildNavigation(beforeNavigate?: () => Promise<unknown>, closingDialog?: RefObject<HTMLElement>) {
  const preload = useContext(BuildNavigationPreload);
  const pressed = useRef<{ button: HTMLElement; safe: boolean }>();
  const press = (event: PointerEvent<HTMLElement>) => {
    // Pressing a navigation button can blur the field that was being edited.
    pressed.current = { button: event.currentTarget, safe: pageCanRefresh(closingDialog?.current) };
  };
  const open = (event: MouseEvent<HTMLElement>, path: string | undefined, go: () => void) => {
    const prior = pressed.current;
    pressed.current = undefined;
    // Following a search result completes that dialog. Other edits and overlays still guard reload.
    const dialog = closingDialog?.current;
    const safe = (!event.detail || prior?.button !== event.currentTarget || prior.safe) && pageCanRefresh(dialog);
    const source = location.href, request = ++navigation;
    if (missingPage) clearMissingPage();
    const current = () => request === navigation && source === location.href && !reloading;
    const canReplace = () => safe && pageCanRefresh(dialog) && !reloadedRecently(Date.now());
    const navigate = async () => {
      if (!current()) return;
      if (path && latest && canReplace()) {
        const idle = await hostIdle();
        if (!current()) return;
        if (idle && latest && canReplace() && rememberReload()) { reload(path); return; }
      }
      try {
        const page = path && preload?.(path);
        if (page) await page;
      } catch {
        if (current()) noteMissingPage(path);
        return;
      }
      if (current()) go();
    };
    if (beforeNavigate) void beforeNavigate().then(navigate);
    else void navigate();
  };
  return { press, open };
}

function reload(target = missingPage?.source === location.href ? missingPage?.target : undefined) {
  reloading = true;
  stopTimers();
  if (target) location.assign(target);
  else location.reload();
}
/** The bar's button: the person chose to refresh now. */
export function refreshNow() {
  rememberReload();
  reload();
}

async function check() {
  if ((!latest && !missingPage) || checking || countdown || reloading) return;
  const request = navigation, source = location.href;
  const current = () => (latest || missingPage) && !reloading && request === navigation && source === location.href;
  checking = true;
  try {
    const ok = (await canAutoRefresh()) && canRemember();
    if (!current()) return;
    if (!ok || reloadedRecently(Date.now())) { show({ phase: "prompt", seconds: 0 }); return; }
    if (document.hidden) { if (rememberReload()) reload(); return; }
    let left = COUNTDOWN_SECONDS;
    show({ phase: "countdown", seconds: left });
    countdown = setInterval(() => {
      if (!current()) {
        if (countdown) clearInterval(countdown);
        countdown = undefined;
        if (latest || missingPage) show({ phase: "prompt", seconds: 0 });
        return;
      }
      left--;
      if (left > 0) { show({ phase: "countdown", seconds: left }); return; }
      if (countdown) clearInterval(countdown);
      // Look again: someone may have opened a sheet, started typing or moved the mouse during the three seconds.
      void canAutoRefresh().then((still) => {
        countdown = undefined;
        if (!current()) { if (latest || missingPage) show({ phase: "prompt", seconds: 0 }); return; }
        if (still && rememberReload()) reload();
        else show({ phase: "prompt", seconds: 0 });
      });
    }, 1000);
  } finally {
    checking = false;
  }
}
