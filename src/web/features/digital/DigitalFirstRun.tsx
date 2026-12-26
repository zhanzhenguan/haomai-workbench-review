import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {useReducedMotion} from "framer-motion";
import {useVisibleClock} from "../data/AliveMotion";
import {gateKeys, gateDoing, LOGIN, STUCK, WAIT_FALLBACK, PAGE_WAIT_TIMEOUT_MS, isPageOpenFailure, pageOpenFailureCopy, type ActionCopy, type FirstRunModel, type GateKey, type GuideAction, type VoicePickerModel} from "../../utils/digital-first-run";

const glyph = {
  plugin: <svg className="gl" aria-hidden="true" viewBox="0 0 32 32"><circle className="g-a" cx="7" cy="16" r="3.2"/><circle className="g-b" cx="25" cy="16" r="3.2"/><path className="g-line" d="M10.5 16h11"/></svg>,
  page: <svg className="gl" aria-hidden="true" viewBox="0 0 32 32"><path className="g-strip" d="M4 11.5h24"/><rect className="g-tab" x="5" y="7.5" width="9" height="5" rx="1.4"/><rect className="g-win" x="5" y="12.5" width="22" height="13" rx="1.6"/></svg>,
  login: <svg className="gl" aria-hidden="true" viewBox="0 0 32 32"><circle className="g-face" cx="16" cy="12.5" r="4.3"/><path className="g-body" d="M8 25.5c1.2-4.6 4.4-7 8-7s6.8 2.4 8 7"/><circle className="g-halo" cx="16" cy="16" r="13.5"/></svg>,
  voices: <svg className="gl" aria-hidden="true" viewBox="0 0 32 32"><path className="g-wave" d="M3 16c2.2 0 2.2-6 4.4-6s2.2 12 4.4 12 2.2-15 4.4-15 2.2 18 4.4 18 2.2-12 4.4-12 2.2 6 4.4 6"/></svg>,
};
const paths = {
  check: <><path d="M5 12.5l4.3 4.3L19 7"/></>,
  warn: <><path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.6v.01"/></>,
  extensions: <><path d="M9 4.5h6v4h4v6h-4v5H9v-5H5v-6h4z"/></>,
  front: <><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17"/><path d="M12 12v5M9.5 14.5L12 12l2.5 2.5"/></>,
  again: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/></>,
  arrow: <><path d="M5 12h14M13 6l6 6-6 6"/></>,
  down: <><path d="M6 9.5l6 6 6-6"/></>,
  lock: <><rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></>,
};
function Icon({name}: {name: keyof typeof paths}) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" style={name === "check" ? {strokeWidth: 2.4} : undefined}>{paths[name]}</svg>;
}
export function FirstRunChevron() {
  return <Icon name="down"/>;
}

function Elapsed({since}: {since: number}) {
  const now = useVisibleClock(1000);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return <b className="n">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</b>;
}

const labels = {plugin: "A2E 助手", page: "A2E 页面", login: "登录", voices: "读声音"};
const states = {ok: "好了", run: "正在做", you: "等你", stuck: "卡住了", wait: "没到"};
type Paint = keyof typeof states;
const arcs = gateKeys.map((_, i) => {
  const point = (degrees: number) => {
    const a = degrees * Math.PI / 180;
    return (50 + 46 * Math.cos(a)).toFixed(1) + " " + (50 + 46 * Math.sin(a)).toFixed(1);
  };
  return "M" + point(-90 + i * 90 + 6) + " A46 46 0 0 1 " + point(-90 + (i + 1) * 90 - 6);
});

function TabStrip() {
  return <div className="tabstrip focus"><span className="tsb"><i/><i/><i/></span><span className="pin"><b>A2E</b></span><span className="ts">工作台</span><span className="ts">视频号助手</span><span className="ts dim">新标签页</span></div>;
}
function ActionBox({copy, since, act}: {copy: ActionCopy; since: number; act(action: GuideAction): void}) {
  const waiting = copy === LOGIN;
  return <div className={"actbox " + (waiting ? "you" : "stuck")}>
    <div className="ab-t">{!waiting && <Icon name="warn"/>}<b>{copy.title}</b>{copy.timer && <span className="ab-w">已等 <Elapsed since={since}/></span>}</div>
    {copy.why && <div className="ab-why">{copy.why}</div>}
    <div className="ab-do">{copy.instruction}</div>
    {copy.action === "front" && <TabStrip/>}
    <div className="ab-ops"><button className="ob solid" type="button" onClick={() => act(copy.action)}><Icon name={copy.action}/>{copy.button}</button><span className="ab-n">{copy.note}</span></div>
  </div>;
}

function PageWaitHint({since, act}: {since: number; act(action: GuideAction): void}) {
  const now = useVisibleClock(1000);
  const slow = now - since >= PAGE_WAIT_TIMEOUT_MS;
  return <>
    <div className="gd live">{gateDoing.page}</div>
    {slow && <div className="ops">
      <button type="button" className="ob solid" onClick={() => act("front")}><Icon name="front"/>把 A2E 页面调到前面</button>
      <span className="ab-n">等得有点久了，点一下把 A2E 页面调出来</span>
    </div>}
  </>;
}

// Reveal an actual catalog or binding received in one host update, with no extra bridge reads.
function useRevealCount(target: number, initial: number, interval: number, reduced: boolean) {
  const [shown, setShown] = useState(initial);
  useEffect(() => {
    if (reduced || shown > target) { setShown(target); return; }
    if (shown < target) {
      const timer = setTimeout(() => setShown(shown + 1), Math.min(interval, 2600 / target));
      return () => clearTimeout(timer);
    }
  }, [target, shown, interval, reduced]);
  return reduced ? target : Math.min(shown, target);
}

export function DigitalFirstRunHero({model, children}: {model: FirstRunModel; children: ReactNode}) {
  const {progress, talents} = model;
  const reduced = !!useReducedMotion();
  const reading = progress.current === "voices" && progress.steps.voices === "doing";
  const [revealCatalog, setRevealCatalog] = useState(reading);
  useEffect(() => { if (!progress.complete) setRevealCatalog(reading); }, [reading, progress.complete]);
  const listing = reading || (progress.complete && revealCatalog && !reduced);
  const visibleVoices = useRevealCount(listing ? progress.voices.length : 0, 0, 520, reduced);
  useEffect(() => {
    if (!progress.complete || !revealCatalog || visibleVoices < progress.voices.length) return;
    const timer = setTimeout(() => setRevealCatalog(false), 500);
    return () => clearTimeout(timer);
  }, [progress.complete, progress.voices.length, visibleVoices, revealCatalog]);

  const complete = progress.complete && !listing;
  const current = listing ? "voices" : progress.current;
  function paint(key: GateKey): Paint {
    if (listing && key === "voices") return "run";
    if (current === key && key === "login") return "you";
    return ({done:"ok", doing:"run", stuck:"stuck", todo:"wait"} as const)[progress.steps[key]];
  }
  const state = current && paint(current), number = current ? gateKeys.indexOf(current) + 1 : 4;
  const results = {plugin:"连上了", page:"开好了 · 在 Chrome 最左边", login:"登录好了" + (model.group ? " · " + model.group + "共用号" : ""), voices:"读到 " + progress.read.count + " 个声音"};
  const matched = talents.filter(t => t.voice);
  const visibleMatches = useRevealCount(complete ? matched.length : 0, complete ? matched.length : 0, 480, reduced);
  const paired = new Set(matched.slice(0, visibleMatches).map(t => t.name));
  const pairing = complete && visibleMatches < matched.length;
  const talentsReady = complete && model.talentReady && !pairing;
  const left = Number(!complete) + Number(!model.hiflyReady) + Number(!talentsReady);
  const status = complete ? "好了" : state === "stuck" ? "卡住了，看下面" : state === "you" ? "等你登录" : state === "wait" ? "等你点一下" : "第 " + number + "/4 关";
  const station = complete ? "设好了" : state === "you" ? "第 3 关 · 等你登录" : state === "stuck" && current ? "卡在“" + labels[current] + "”" : state === "wait" ? "第 " + number + " 关 · 等你开始" : "第 " + number + " 关 · 好麦在做";
  const blocked = isPageOpenFailure(progress.read)
    ? pageOpenFailureCopy(progress.read.reason)
    : STUCK[progress.read.state] ?? (current === "page" ? STUCK["waiting-human"] : current ? WAIT_FALLBACK[current] : undefined);
  const install = current === "plugin" && state === "stuck" && !progress.pairedBefore;
  const talentTag = !complete ? "等读到声音" : pairing ? "正在对…" : "自动对上 " + paired.size + " 个";

  return <section className="hero a2e-first">
    <div className="up" style={{animationDelay:"40ms"}}>
      <span className="tagline">第一次用 · 每台电脑设一次</span>
      <div className="big" aria-label={"还差 " + left + " 件事"}><b>{left}</b><i aria-hidden="true"/></div>
      <p className="headline">{left ? "件事设好，" : "都设好了，"}<span>{left ? "就能开始做数字人" : "可以开始做数字人"}</span></p>
      <div className="roles"><div><span>A2E</span><b>在你的 Chrome 里</b></div><div><span>飞影</span><b>好麦弹窗登录</b></div><div><span>密码</span><b>好麦不经手</b></div></div>
      <div className="auto6"><span className="au-d"/><span>{complete ? "好麦都弄好了" : "你只要在 A2E 页面登录一次，其他好麦自己来"}</span></div>
    </div>
    <div className="flow up" style={{animationDelay:"120ms"}}>
      <div className="stations"><div className="beads" aria-hidden="true"><i/><i/><i/></div>
        {[["拖文档","你做"],["A2E 配音",station],["飞影出视频","自动"],["交给剪辑","自动"]].map(([label, sub], i) =>
          <div key={label} className={"sta " + (i === 1 && !complete ? "live a2e" + (state === "stuck" ? " stk" : state === "you" ? " you" : "") : "")}>
            <div className="ring">{i === 1 && <svg className="dial" viewBox="0 0 100 100" aria-hidden="true">{gateKeys.map((key, n) =>
              <path key={key} className={"arc " + paint(key)} d={arcs[n]}/>)}</svg>}<span className="n">{i + 1}</span></div>
            <span className="l">{label}</span><span className="s">{sub}</span>
          </div>)}
      </div><div className="fig">设好以后：拖一份文档进来，后面全自动</div>
    </div>
    <div className="gate up" style={{animationDelay:"200ms"}}>
      <div className="g-h"><b>开始前</b><span>以后在“达人和账号”里改</span></div>
      <div className="step a2e">
        <div className="step-h"><em className={complete ? "done" : ""}>{complete ? "✓" : "1"}</em><b>A2E：配音用的号</b><small className={state === "stuck" ? "warn" : state === "you" ? "you" : ""}>{status}</small></div>
        {complete ? <div className="why">四关都过了：助手连上、页面开好、已登录、读到 {progress.read.count} 个声音</div> :
          <div className="gates">{gateKeys.map(key => {
            const style = paint(key), open = current === key && ["run", "you", "stuck", "wait"].includes(style);
            return <div key={key} className={"gr " + style + (open ? " open" : "")}>
              <span className="gi">{style === "ok" ? <Icon name="check"/> : style === "stuck" ? <Icon name="warn"/> : glyph[key]}</span>
              <div className="gb"><div className="gh"><b>{labels[key]}</b><small className={"gs " + style}>{states[style]}</small></div>
                {style === "ok" && <div className="gd">{results[key]}</div>}
                {open && style === "run" && (key === "page" && progress.read.state === "waiting-page"
                  ? <PageWaitHint since={progress.gateSince} act={model.act}/>
                  : <div className="gd live">{gateDoing[key]}</div>)}
                {open && listing && key === "voices" && <div className="vchips">{progress.voices.slice(0, visibleVoices).map((voice, i) =>
                  <span className={"vc" + (i === visibleVoices - 1 ? " new" : "")} key={voice.id}>{voice.name}</span>)}<span className="vc ghost"/></div>}
                {open && style === "you" && <ActionBox copy={LOGIN} since={progress.gateSince} act={model.act}/>}
                {open && style === "wait" && <ActionBox copy={WAIT_FALLBACK[key]} since={progress.gateSince} act={model.act}/>}
                {open && style === "stuck" && (install ? <>{children}<div className="ops"><button type="button" className="ob solid" onClick={model.install}>{model.installLabel}</button>{model.checkInstall && <button type="button" className="ob" onClick={model.checkInstall}>我装好了，检查连接</button>}</div></> :
                  blocked && <ActionBox copy={blocked} since={progress.gateSince} act={model.act}/>)}
              </div>
            </div>;
          })}</div>}
      </div>
      <div className="step"><div className="step-h"><em className={model.hiflyReady ? "done" : ""}>{model.hiflyReady ? "✓" : "2"}</em><b>飞影：出视频用的号</b><small className={model.hiflyReady ? "" : "warn"}>{model.hiflyReady ? (model.hiflyName ? "已登录 · " + model.hiflyName : "已登录") : model.hiflyTag}</small></div>
        {!model.hiflyReady && <><div className="why">{model.hiflyHelp}</div><div className="ops"><button type="button" className="ob solid" onClick={model.loginHifly}>登录飞影</button></div></>}
      </div>
      <div className="step"><div className="step-h"><em className={talentsReady ? "done" : ""}>{talentsReady ? "✓" : "2"}</em><b>达人：对上声音</b><small>{talentTag}</small></div>
        {complete ? <div className="pairs">{talents.map(t => <div className={"pr6" + (paired.has(t.name) ? " on" : "")} key={t.name}>
          <span className="pa6"><img src={t.image || undefined} alt=""/><b>{t.name}</b></span><span className="pl6"><i/></span>
          <span className="pv6">{paired.has(t.name) ? t.voice : t.voice ? "对上中…" : "还没选声音"}</span>{paired.has(t.name) && <span className="pk6"><Icon name="check"/></span>}
        </div>)}</div> : <div className="why">读到声音以后，名字对得上的达人好麦自动配好，不用你选</div>}
        {complete && matched.length < talents.length && <div className="ops"><button className="ob solid" type="button" onClick={model.pickTalents}>去选</button></div>}
        {complete && !talents.length && <div className="ops"><button className="ob solid" type="button" onClick={model.pickTalents}>选文档</button></div>}
      </div>
      <button type="button" className={"enter" + (left ? " off" : "")} disabled={!!left} onClick={model.enter}>{left ? "还差 " + left + " 件" : <><Icon name="arrow"/>都好了，进去开始做</>}</button>
      <div className="g-n">A2E、飞影都由你自己在网页里登录，好麦不读也不存密码</div>
    </div>
  </section>;
}

export function DigitalVoicePicker({model}: {model: VoicePickerModel}) {
  const {progress, selected, label, open} = model;
  const state = progress.read.state;
  const at = progress.read.at || progress.readSince;
  const [fresh, setFresh] = useState(false);
  const [flash, setFlash] = useState(false);
  const last = useRef({state, selected});
  useEffect(() => {
    const changed = last.current.state !== state || last.current.selected !== selected;
    last.current = {state, selected};
    if (!changed || state !== "ok" || !selected) { setFlash(false); return; }
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 1000);
    return () => clearTimeout(timer);
  }, [state, selected]);
  useEffect(() => {
    const remaining = at + 60000 - Date.now();
    setFresh(state === "ok" && remaining > 0);
    if (state === "ok" && remaining > 0) {
      const timer = setTimeout(() => setFresh(false), remaining);
      return () => clearTimeout(timer);
    }
  }, [at, state]);
  const reading = state === "reading", login = state === "waiting-login", empty = state === "empty";
  const chip = selected ? "" : reading ? " rd" : " need";
  return <div className="ddw">
    <button className={"chip2" + chip + ((flash || open && fresh) && selected ? " fresh" : "")} type="button" aria-expanded={open} onClick={model.toggle}>
      声音 {selected ? <span>{label}</span> : reading ? <><i className="mini-spin"/><i>正在读…</i></> : login ? "A2E 没登录" : empty ? "号里没有" : <span>{label}</span>}
      {(selected || !reading) && <Icon name="down"/>}
    </button>
    {open && (reading ? <div className="pickl dd6"><div className="h">正在从 A2E 读声音… <span className="el">已过 <Elapsed since={progress.readSince}/></span></div><div className="sk"><i/><i/><i/></div><div className="dd-n">只看一眼列表，不点生成、不花金币</div></div> :
      login || empty ? <div className="pickl dd6 bad">
        <div className="dd-t"><Icon name={login ? "lock" : "warn"}/><b>{login ? "A2E 还没登录" : "号里没有克隆声音"}</b></div>
        <div className="dd-w">{login ? "在 Chrome 最左边的 A2E 页面，用你们组共用的号登录。登录好这里自己出来，不用再点。" : "先在 A2E 的“声音克隆”里做一个，或换成组里共用的号，再读一次。"}</div>
        <button type="button" className="chip2 solid" onClick={() => model.act(login ? "front" : "again")}><Icon name={login ? "front" : "again"}/>{login ? "把 A2E 页面调到前面" : "再读一次"}</button>
      </div> : <div className="pickl dd6"><div className="h">读到 <b className="n">{progress.read.count}</b> 个{fresh && <> · <em className="fresh">刚刚读到</em></>}</div>
        {model.options.map(voice => <button type="button" className={"vopt" + (voice.id === selected ? " on" : "")} key={voice.id} onClick={() => model.pick(voice)}>
          {voice.id === selected ? <Icon name="check"/> : <span className="sp"/>}<span>{voice.name}</span>{voice.id === selected && <small>名字对上，自动选好</small>}
        </button>)}
        <button type="button" className="vopt again" onClick={() => model.act("again")}><Icon name="again"/><span>没有想要的？再读一次</span></button>
      </div>)}
  </div>;
}

// Short documents let the menu extend past the footer, as in the prototype.
// For longer documents keep every real script reachable inside the dialog.
export function FirstRunDocumentBody({children}: {children: ReactNode}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = ref.current!, sheet = body.parentElement!;
    const size = () => {
      const last = body.lastElementChild;
      const available = sheet.clientHeight - (sheet.querySelector(".dh")?.clientHeight ?? 0) - (sheet.querySelector(".df")?.getBoundingClientRect().height ?? 0);
      const content = last ? last.getBoundingClientRect().bottom - body.getBoundingClientRect().top + body.scrollTop + 10 : 0;
      body.style.overflowY = content > available + 1 ? "auto" : "";
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(sheet);
    for (const row of body.children) observer.observe(row);
    return () => observer.disconnect();
  }, [children]);
  return <div className="db" ref={ref}>{children}</div>;
}
