interface ImportScript {
  id: string;
  text: string;
  issues: {kind: string; text?: string; message?: string; line?: number; confirmed?: boolean}[];
}

const missingFieldMessages = {
  talent: "这篇还没选达人",
  product: "这篇还没填产品",
  empty: "这篇没有正文，请补上或去掉",
};

export function digitalImportIssues(script: ImportScript & {talent: string; product: string}, traffic: boolean) {
  const pending = script.issues.filter(issue => !issue.confirmed && !(traffic && issue.kind === "product"));
  // 老文档可能只有空字段，没有相应的问题记录。
  function addMissing(kind: keyof typeof missingFieldMessages) {
    if (!pending.some(issue => issue.kind === kind)) pending.push({kind, message: missingFieldMessages[kind]});
  }
  if (!script.talent?.trim()) addMissing("talent");
  if (!traffic && !script.product?.trim()) addMissing("product");
  if (!script.text?.trim()) addMissing("empty");
  return pending;
}

export function digitalImportNotes(issues: ImportScript["issues"], joint: string, missingTalent: boolean) {
  const needsConfirm = issues.some(i => i.kind === "long" || i.kind === "marker");
  const needsEdit = issues.some(i => i.kind !== "long" && i.kind !== "marker");
  const messages: string[] = [];
  let talentReason = "";
  for (const issue of issues) {
    // 长度标记本身不能说明并篇。标记的原文也只有与实际拼接行相符时才提示分篇。
    if (issue.kind === "long") continue;
    const location = issue.line ? "请核对原稿第 " + issue.line + " 行" : "请核对这篇正文";
    let message = issue.message;
    if (issue.kind === "marker") {
      if (issue.text && issue.text.trim() !== joint && message?.includes("分篇")) message = location;
    } else if (!message) {
      message = issue.kind === "talent" ? missingFieldMessages.talent : location;
    }
    if (!message) continue;
    if (missingTalent && issue.kind === "talent") talentReason = message;
    else messages.push(message);
  }
  const others = messages.join("；");
  return {
    reason: talentReason || others || (needsConfirm ? "核对正文后点“没问题”" : ""),
    additionalReason: talentReason ? others : "",
    needsConfirm, needsEdit,
  };
}

const words = new Intl.Segmenter("zh-CN", {granularity: "word"});
function wordCount(text: string) {
  let count = 0;
  for (const segment of words.segment(text)) if (segment.isWordLike) count++;
  return count;
}

const numberedHeading = /^(?:[【[(]\s*)?(?:(?:脚本|文案)\s*[零〇一二三四五六七八九十百千万两\d]+|第\s*[零〇一二三四五六七八九十百千万两\d]+\s*篇)[\s:、.|丨—()[\]【】\-]*/u;
const labeledHeading = /^(?:标题|产品(?:名|名称)?|达人(?:名|名称|姓名)?|主播|账号|视频号)\s*:\s*/u;
const closingQuote: Record<string, string> = {"“": "”", "‘": "’", "「": "」", "『": "』", '"': '"', "'": "'"};
// 英文单词内部的撇号（don't、L’Oréal）不会开始或结束对话。
const quoteMarks = /["“”‘「」『』]|(?<!\p{Script=Latin})['’]|['’](?!\p{Script=Latin})/gu;

function unquotedInteriorLines(text: string) {
  const lines = text.split(/\r\n?|[\n\v\f]/u).map(line => line.trim()).filter(Boolean);
  let endQuote = "";
  return lines.filter((line, index) => {
    let quoted = !!endQuote;
    for (const [mark] of line.normalize("NFKC").matchAll(quoteMarks)) {
      quoted = true;
      if (mark === endQuote) endQuote = "";
      else if (!endQuote) endQuote = closingQuote[mark] || "";
    }
    return !quoted && index > 0 && index < lines.length - 1;
  });
}

function headingKind(line: string, marked: boolean) {
  const key = line.replace(/^[①-⑳]\s*/u, "").normalize("NFKC").replace(/^(?:#{1,6}\s+|\(?\d{1,3}[).、]\s*)/u, "").trim();
  if (/[。!?;,，；]|\.[)\]】]*$/u.test(key)) return;
  const numbered = numberedHeading.exec(key);
  const labeled = labeledHeading.exec(key);
  const framed = /^【(.+)】$/u.exec(key);
  const name = framed && !numbered ? framed[1] : key.slice((numbered || labeled)?.[0].length || 0);
  // 篇号后可以跟 Vitamin C 这样的产品名，普通英文口播即使漏了句号也不作为标题。
  if (/\.\s|\p{Script=Latin}[\p{Script=Latin}'’-]*\s+\p{Ll}/u.test(name)) return;
  if (numbered) return "numbered";
  if ((labeled && name) || framed || (marked && /^[\p{Script=Han}\p{N}·]{1,20}:?$/u.test(key))) return "label";
}

/** 宿主的 long.text 是篇首摘要。预览引用的行必须在正文中，并且前后都有内容。 */
export function digitalImportJoints(scripts: readonly ImportScript[]) {
  const joints = new Map<string, string>();
  const possibleLong = new Map<string, string>();
  for (const script of scripts) {
    const pending = script.issues.filter(i => !i.confirmed && (i.kind === "long" || i.kind === "marker"));
    if (!pending.length) continue;
    const markers = new Set(pending.filter(i => i.kind === "marker").map(i => i.text?.trim()));
    const confirmed = new Set(script.issues.filter(i => i.kind === "marker" && i.confirmed).map(i => i.text?.trim()));
    const lines = unquotedInteriorLines(script.text);
    const headings = lines.filter(line => !confirmed.has(line)).map(line => ({
      line, kind: headingKind(line, markers.has(line))
    })).filter(h => h.kind);
    const explicit = headings.find(h => markers.has(h.line)) || headings.find(h => h.kind === "numbered");
    if (explicit) joints.set(script.id, explicit.line);
    else if (headings.length && pending.some(i => i.kind === "long")) possibleLong.set(script.id, headings[0].line);
  }

  if (possibleLong.size) {
    const lengths = scripts.map(s => wordCount(s.text));
    const ordered = lengths.filter(n => n > 0).sort((a, b) => a - b);
    if (ordered.length < 2) return joints;
    const median = ordered[Math.floor((ordered.length - 1) / 2)];
    scripts.forEach((s, index) => {
      const line = possibleLong.get(s.id);
      if (line && lengths[index] >= 2 * median && lengths[index] > median + 20) {
        joints.set(s.id, line);
      }
    });
  }
  return joints;
}
