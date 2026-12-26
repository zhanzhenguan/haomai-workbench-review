import {dedupPacks, dedupPackForDecoration, type DedupPack} from "../../../shared/editing/make";
import "../../styles/clone/dedup-packs.css";

const cards = {
  oct7: {short: "1～9", name: "1～9 去重", caption: "10月7日那套", count: "9 种", fan: ["1", "4", "8"]},
  cdef: {short: "C～F", name: "字母去重 C～F", caption: "星星、和平鸽", count: "4 种", fan: ["C", "D", "F"]},
} as const;
const letterDescriptions: Record<string, string> = {
  C: "上下撕纸边 ＋ 星星闪",
  D: "粉黄边框 ＋ 星星 ＋ 右下“大美中国”",
  E: "左上和平鸽 ＋ 右下“祖国万岁”",
  F: "和平鸽 ＋ 祖国万岁 ＋ 右上太阳",
};
const image = (id: string) => "/dedup-packs/cv_blank_" + id + ".jpg";

export const dedupPackName = (pack: DedupPack) => cards[pack].name;
export const dedupDecorationLabel = (id: string) => dedupPackForDecoration(id) === "cdef"
  ? "装饰 字母 · " + id : "装饰 1～9 · 方案 " + id;

export function DedupPackPicker({pack, disabled, onSelect}: {pack: DedupPack; disabled: boolean; onSelect(pack: DedupPack): void}) {
  const choices = ["oct7", "cdef"] as const;
  return <>
    <div className="dedup-pack-options" role="radiogroup" aria-label="装饰用哪套">
      {choices.map((id, index) => {
        const card = cards[id], selected = pack === id;
        return <button key={id} type="button" className="dedup-pack-option" role="radio" aria-checked={selected}
          tabIndex={selected ? 0 : -1} disabled={disabled} onClick={() => onSelect(id)}
          onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            const next = choices[1 - index];
            event.currentTarget.parentElement?.querySelectorAll("button")[1 - index]?.focus();
            onSelect(next);
          }}>
          <span className="dedup-pack-fan" aria-hidden="true">{card.fan.map(scheme => <img key={scheme} src={image(scheme)} alt="" />)}</span>
          <span className="dedup-pack-caption"><b>{card.short}</b><span>{card.caption}</span><span className="dedup-pack-count">{card.count}</span></span>
          <i aria-hidden="true" />
        </button>;
      })}
    </div>
    <div key={pack} className="dedup-pack-strip" aria-label={dedupPackName(pack)}>
      {dedupPacks[pack].schemes.map((id, index) => <span key={id}>
        <img src={image(id)} alt="" style={{animationDelay: index * 30 + "ms"}} /><b>{id}</b>
      </span>)}
    </div>
  </>;
}

export function DedupPackDescription({pack}: {pack: DedupPack}) {
  return <p className="rd-sub">加{pack === "cdef" ? <><b>撕纸边、星星、和平鸽</b>这类装饰</> : "上下两条装饰边"}，轻微调色、变速，原片不动。用{pack === "cdef"
    ? <><b>字母那套</b>，C～F 4 种</> : <><b>10 月 7 日那套</b>，9 种</>}轮着用，先用这条没用过的。</p>;
}

export function DedupDecorationPreview({decoration}: {decoration: string | null}) {
  if (!decoration) return <>没有加装饰</>;
  const pack = dedupPackForDecoration(decoration);
  return <>{pack === "cdef" ? "字母那套 · " + decoration + "：" + letterDescriptions[decoration]
    : "1～9 那套（10 月 7 日）· 方案 " + decoration + "：上下两条装饰边"}<span className="dedup-preview-strip">
      {dedupPacks[pack].schemes.map(id => <img key={id} src={image(id)} alt={id === decoration ? id + "（这一份）" : id}
        className={id === decoration ? "selected" : undefined} />)}
    </span></>;
}
