# tests 目录约定（M14-2）

测试按被测目标镜像 `src` 的三个顶层域，公共夹具与 mock 集中在 `helpers/`。`npm test` 按 `package.json` 中显式列出的路径顺序执行全部 98 个测试入口（1136 项），另 2 个未列入默认命令的专项测试（手机发布单在 `shared/`、workflow COS 审核在 `server/`）可按路径单独执行。

| 目录 | 文件数 | 归属 |
|---|---:|---|
| `server/` | 69 | 依赖 `src/server` 或 `scripts/` 的接口、数据库、迁移与运维测试 |
| `web/` | 24 | 依赖 `src/web` 的控制器、页面逻辑与前端行为测试 |
| `shared/` | 7 | 仅依赖 `src/shared` 的纯函数测试 |
| `helpers/` | 16 | 跨测试复用夹具、`fake-cos`、fixture 数据（含原有 5 个） |

## 约束

- 移动测试文件时仅改相对 import/路径字符串与 `package.json` 的 `test` 路径列表，**不修改任何测试断言与用例顺序**。
- 新增测试按被测目标放入对应目录，公共夹具放 `helpers/`。
