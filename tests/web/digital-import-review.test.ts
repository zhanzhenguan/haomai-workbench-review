import assert from "node:assert/strict";
import test from "node:test";
import {digitalImportIssues, digitalImportJoints, digitalImportNotes} from "../../src/web/features/digital/digital-import-review";

const bowl = "圆圆的小碗，弯弯的勺柄，晃一晃又静下来。";
const kite = "The red kite is stuck in a tree. Can you see its tail?";
const bell = "One bell rings twice. Wait a moment, then say hello.";
const cabinet = "左边是 07 号柜，右边是 70 号柜，先听清再记。";
const long = (text: string) => ({kind: "long", text});
const marker = (text: string) => ({kind: "marker", text});

test("长度只需确认，另有正文问题时保留正文的原话", () => {
  const length = {...long("The red kite"), message: "这篇比别的篇长了两倍，请看一眼：拆成两篇，或确认没问题"};
  assert.deepEqual(digitalImportNotes([length], "", false), {
    reason: "核对正文后点“没问题”", additionalReason: "", needsConfirm: true, needsEdit: false,
  });
  const invalid = {kind: "invalid", message: "正文里有不能朗读的符号，请删掉后再开始"};
  assert.deepEqual(digitalImportNotes([length, invalid], "", false), {
    reason: invalid.message, additionalReason: "", needsConfirm: true, needsEdit: true,
  });
});

test("没有对上实际拼接行的分篇标记只指向原稿，对上后保留原话", () => {
  const marked = {...marker(" 脚本二：鱼油 "), message: "这一行可能是分篇或达人标题"};
  assert.equal(digitalImportNotes([{...marked, line: 12}], "另一行", false).reason, "请核对原稿第 12 行");
  assert.equal(digitalImportNotes([marked], "", false).reason, "请核对这篇正文");
  assert.equal(digitalImportNotes([marked], "脚本二：鱼油", false).reason, marked.message);
  assert.equal(digitalImportNotes([{...marked, message: "请看一下标记位置"}], "", false).reason, "请看一下标记位置");
});

test("流量篇只略过产品问题，普通篇保留原文原因，两次核对都不动宿主的问题记录", () => {
  const product = {kind: "product", message: "这篇还没填产品"};
  const invalid = {kind: "invalid", message: "正文里有不能朗读的符号，请删掉后再开始"};
  const confirmed = {...long("正文开头"), confirmed: true};
  const script = {id: "1", talent: "样例达人", product: "", text: bowl, issues: [product, invalid, confirmed]};
  assert.deepEqual(digitalImportIssues(script, true), [invalid]);
  assert.deepEqual(digitalImportIssues(script, false), [product, invalid]);
  assert.deepEqual(script.issues, [product, invalid, confirmed]);
});

test("旧文档漏记问题或只含空格时，缺达人、产品和正文也有逐篇提示", () => {
  const script = {id: "2", talent: "　", product: " ", text: "\n", issues: []};
  assert.deepEqual(digitalImportIssues(script, false).map(i => i.message), [
    "这篇还没选达人", "这篇还没填产品", "这篇没有正文，请补上或去掉",
  ]);
  assert.deepEqual(digitalImportIssues(script, true).map(i => i.kind), ["talent", "empty"]);
  assert.deepEqual(digitalImportIssues({...script, talent: "达人", text: bowl}, true), []);
});

test("1.2.56 现场稿 13 至 16：长度标记的篇首摘要不能当中间标题", () => {
  const scripts = [
    {id: "13", text: bowl, issues: []},
    {id: "14", text: kite, issues: [long("Theredki")]},
    {id: "15", text: bell, issues: [long("Onebellr")]},
    {id: "16", text: cabinet, issues: []}
  ];
  const original = structuredClone(scripts);
  assert.equal(digitalImportJoints(scripts).size, 0);
  assert.deepEqual(scripts, original);
});

test("13 与 14 并篇：指出原文里缺冒号的第 14 篇标题，长度标记排在前面也一样", () => {
  const title = "脚本二真测专用1256批量14";
  const script = {id: "13", text: [bowl, " ", title, "", kite].join("\r\n"), issues: [long("圆圆的小碗，弯弯"), marker(title)]};
  assert.equal(digitalImportJoints([script]).get("13"), title);
  assert.equal(digitalImportJoints([{...script, issues: [long("圆圆的小碗，弯弯")]}]).get("13"), title);
});

test("英文句、句末标点、单行和跨行引语，即使带宿主标记也不提示并篇", () => {
  for (const line of [
    "Wait a moment", "Please Wait", "标题：The red kite is stuck in a tree", "脚本二：等等！",
    "文案三、一定要记得饭后吃。", "文案三：Wait a moment.", "脚本二：等等…", "【脚本二：等等？】",
    "“脚本二：钙片”", "'脚本二：钙片'", "「脚本二：钙片」", "她说：“\n脚本二：钙片\n”",
    "她说＂\n脚本二：钙片\n＂", "She said 'don't stop,\n脚本二：钙片\nkeep reading.'"
  ]) {
    const script = {id: "1", text: [bowl, line, kite].join("\n"), issues: [marker(line), long("圆圆的小碗")]};
    assert.equal(digitalImportJoints([script]).size, 0, line);
  }
});

test("待确认标记只引用正文中间的整行，跳过已确认、篇首、篇尾和过期的标题", () => {
  const old = "脚本二：鱼油", current = "文案三：Vitamin C";
  const issues = [{...marker(old), confirmed: true}, marker(current)];
  assert.equal(digitalImportJoints([{id: "1", text: [bowl, old, bowl, current, kite].join("\n"), issues}]).get("1"), current);
  for (const text of [current + "\n" + kite, bowl + "\n" + current, bowl + "\n" + kite]) {
    assert.equal(digitalImportJoints([{id: "1", text, issues}]).size, 0);
  }
  assert.equal(digitalImportJoints([{id: "1", text: [bowl, current, kite].join("\n"), issues: [{...marker(current), confirmed: true}]}]).size, 0);
});

test("只有长度标记时，普通产品抬头还要按全批词数核对，中英文和空白使用同一口径", () => {
  const peers = [bowl, cabinet].map((text, i) => ({id: String(i), text, issues: []}));
  const title = "产品名：钙片";
  const joint = (body: string) => digitalImportJoints([...peers, {
    id: "3", text: [body, title, bell].join("\n"), issues: [long("正文开头")]
  }]).get("3");
  assert.equal(joint(kite + " ".repeat(80)), undefined);
  assert.equal(joint((kite + " ").repeat(4)), title);
  assert.equal(joint(bowl.repeat(4)), title);
  assert.equal(digitalImportJoints([{id: "3", text: [bowl.repeat(4), title, bell].join("\n"), issues: [long("正文开头")]}]).size, 0);
});
