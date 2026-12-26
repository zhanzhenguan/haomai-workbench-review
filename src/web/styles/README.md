# 全局样式目录（`src/web/styles/`）

M30 前 68 个 CSS 全部平铺在本目录，命名前缀与大小写不一。现在按**主题**归入 9 个子目录，每个文件恰好归属一处；文件内容与 `styles.ts` 清单顺序**逐字未改**，仅路径前缀变化。

## 1. 分组规则

| 子目录 | 文件数 | 主题 / 归类规则 |
|---|---:|---|
| `company/` | 9 | `company-*` 前缀（公司账号矩阵、看板、检索、Gemini 变体） |
| `motion/` | 17 | 动效与外观：`motion*`、`*-motion.css`、`*-look.css`、`appearance`、`experience`、`segment-slider`、`logo-pet`、`offscreen-paint` |
| `data/` | 7 | 数据表格与总览：`data-*`、广告/企号数据 `ad-ledger`、`qihao`、`overview*` |
| `publish/` | 8 | 发布与审核：`publish-*`、移动端发布表、评论选择、`Avatar`、`brand-confirm`、`workflow-review`、工作区筛选 |
| `admin/` | 8 | 管理与运维：`admin-*`、`manage*`、`device-health`、`launcher-brake`、`build-refresh`、`submit-feedback`、登录门 `login-door` |
| `clone/` | 6 | 仿写与去重：`clone*`、复制库、`dedup-*`、`make-card` |
| `talent/` | 3 | 达人与账号：`account-talent`、`talent-*` |
| `workspace/` | 6 | 工作区、剪辑与资料库：`discarded-videos`、`DraftStorage`、`editing-*`、`library`、`intro-library` |
| `shell/` | 4 | 全局外壳与成员状态：`top-nav`、`extra`、`staff-wall`、`member-stuck-strip` |

> 分组按文件**主题**而非引用方所在 `features/` 域：`company-gemini-4.css` 等文件被 7 个域共同引用，按引用方分目录会产生大量跨域引用，反而更难定位。

## 2. 两套引入机制（既有设计，勿改）

Vite `cssCodeSplit: false`，所有全局 CSS 最终合成一个 `style.css`，**层叠顺序即加载顺序**。

1. **全局级联清单** `src/web/styles.ts`：26 条本地 CSS + 8 条 `@fontsource` 字体，按历史添加顺序固定。此顺序决定外观，**禁止重排、禁止按字母排序**；M28/M30 只给路径加目录前缀，顺序与条目逐字不变。
2. **组件副作用 import**：其余 41 个 CSS 由各自组件 `import '../../styles/<主题>/xxx.css'` 引入，页面首次使用时加载。
3. **`?inline`**：`data/overview.css`、`publish/Avatar.css` 以 `?inline` 导入为字符串，用于 `<style nonce=...>` 内联，不参与全局级联。

新增全局样式时：放进对应主题子目录；若需首屏即生效，同时把 `import "./styles/<主题>/xxx.css"` **追加到 `styles.ts` 清单末尾**（不要插入中间），并在使用它的组件里 import（见清单头部注释）。

## 3. 已知孤儿

- `data/data-talents.css` 当前**无任何引用方**（既不在清单，也无组件 import）。M30 只做归档、不删除、不改内容，保持既有状态。

## 4. 约束

- 本目录为职责目录，`scripts/check-layer-deps.mjs` 不检查 CSS；
- 任何对清单顺序、CSS 内容的修改都必须先对照 `docs/目录归属说明.md` §5 的 G7 基线说明与 743 chunk 清单；
- `docs/目录归属说明.md` §2 职责目录总览记录本目录文件数，改动后需同步。
