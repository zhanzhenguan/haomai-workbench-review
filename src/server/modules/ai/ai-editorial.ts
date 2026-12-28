import { MockTextExamples } from "../../generated/mock-text-examples.js";
import {editorialProduct} from '../../../shared/editorial-product.js';
export const editorialRules =
  "跟原文结构写口播；只用产品截图和补充文字里的事实，不编参数；改写不添产品信息；不说治病或是药；产品只往好的说；三篇开头不同；正文不带内部编号或达人标签。";
export type Mode = "imitate" | "rewrite";
export type Draft = {
  n: number;
  label: string;
  versions: string[];
  v: number;
  checks?: ReturnType<typeof checkDraft>;
};
export const charCount = (text: string) => [...text.replace(/\s/g, "")].length;
export const draftLengthRange = (text:string) => {
  const reference=charCount(text);
  return {reference,min:Math.ceil(reference*0.9),max:Math.floor(reference*1.2)};
};
const banned = [
  "治愈",
  "根治",
  "包治",
  "药到病除",
  "百分百有效",
  "治疗疾病",
  "治疗",
  "吃了没效果",
];
export function checkDraft(text: string, original: string, product: string) {
  const count = charCount(text),
    {reference,min,max} = draftLengthRange(original);
  return {
    chars: count,
    referenceChars: reference,
    ratio: reference ? count / reference : 0,
    lengthOk:
      reference > 0 && count >= min && count <= max,
    productOk: !!product && text.includes(product),
    bannedWords: banned.filter((x) => text.includes(x)).filter((x,_i,all)=>!all.some(other=>other!==x&&other.includes(x))),
  };
}
export interface EditorialProvider {
  readonly lastProduct?:string;
  completeJson?(input:{purpose:'remix-plan';messages:unknown[];signal?:AbortSignal}):Promise<{raw:string;modelName?:string}>;
  generate(input: {
    source: string;
    sourceProduct: string;
    product: string;
    mode: Mode;
    talent: string;
  }): Promise<{ label: string; text: string }[]>;
  revise(input: {
    text: string;
    sourceProduct: string;
    product: string;
    mode: Mode;
    index: number;
    kind: string;
    sentence?: number;
    instruction: string;
  }): Promise<{ text: string; note: string }>;
}
// 当前只有本地示例回复。接口可替换，但本期不接任何中转站、模型或密钥。
export class MockEditorialProvider implements EditorialProvider {
  lastProduct:string|undefined;
  private examples = new MockTextExamples();
  async generate(input: Parameters<EditorialProvider["generate"]>[0]) {
    this.lastProduct=input.mode==='rewrite'?editorialProduct(input.sourceProduct):undefined;
    const rows = this.examples.writeTexts(
      { product: input.sourceProduct },
      input.mode,
    ) as [string, string][];
    return rows.map(([label, text]) => ({
      label,
      text: text.replaceAll(
        input.mode === "imitate"
          ? "诺特兰德益生菌"
          : input.sourceProduct === "牛友约牛肉丸"
            ? "牛友约牛肉丸"
            : "诺特兰德骨胶原",
        input.product,
      ),
    }));
  }
  async revise(input: Parameters<EditorialProvider["revise"]>[0]) {
    const lines = input.text.split("\n"),
      before = charCount(input.text);
    let note = "";
    if (input.kind === "sent") {
      if (input.sentence === undefined || !lines[input.sentence])
        throw new Error("先选要改的那一句");
      lines[input.sentence] = this.examples.altSentence(lines[input.sentence]);
      note = "只改了第 " + (input.index + 1) + " 篇里你选的那一句。";
    } else if (input.kind === "hook") {
      lines[0] = this.examples.hooks(
        { product: input.sourceProduct },
        input.mode,
      )[input.index];
      note = "改好了第 " + (input.index + 1) + " 篇的开头，其余没动。";
    } else if (input.kind === "short") {
      lines.splice(lines.length > 4 ? 2 : 1, 1);
      note =
        "第 " +
        (input.index + 1) +
        " 篇删了一句，短了 " +
        (before - charCount(lines.join("\n"))) +
        " 字，产品信息没动。";
    } else {
      let text = lines.join("\n");
      for (const [a, b] of [
        ["真的可以早点备上", "赶紧早点备上"],
        ["是要提前养的", "得趁早养"],
        ["一瓶整整", "一瓶足足"],
        ["冲水就能喝", "倒杯水一冲就能喝"],
        ["想囤的朋友，点", "想囤的直接点"],
      ])
        text = text.replaceAll(a, b);
      if (text === input.text)
        text = text.replace(/\n([^\n]*)$/, "\n说实话，$1");
      lines.splice(0, lines.length, ...text.split("\n"));
      note = "第 " + (input.index + 1) + " 篇改得更口语了，产品信息没动。";
    }
    return { text: lines.join("\n"), note };
  }
}
