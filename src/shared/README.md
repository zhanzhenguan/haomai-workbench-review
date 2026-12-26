# src/shared 目录约定（M14）

`src/shared` 存放前后端共用的纯类型、纯函数与校验 schema，不依赖 `src/server` 或 `src/web`。

## 分组

| 目录 / 文件 | 职责 |
|---|---|
| `schema.ts`、`lunar.d.ts` | 全仓基础类型与全局声明（构建/测试按根路径引用，保持原位） |
| `publish/` | 发布单、发布排期、粘贴解析、流量发布、草稿、remix 等发布域共用逻辑 |
| `editing/` | 剪辑、制作策略、producer、workflow 性能等制作域共用逻辑 |
| `workspace/` | 工作台、接入、素材库、设备健康、达人风格、基准测试等工作台域共用逻辑 |
| `core/` | 跨域通用基础设施（zod、ad、manage、媒体过期、web-build 等） |
| 根目录其余 14 个文件 | 被 `package.json` / `vite.config.ts` 或单文件转译测试按根路径锁定，维持原位 |

## 约束

- 分组仅做目录归档与 import 重写，不修改任何函数体、类型定义或常量值。
- 新增共用模块时按职责放入对应子目录；不新增根目录平铺文件。
- 跨域共用（如多个域都需要的纯基础模块）放 `core/`。
- 依赖方向护栏：`npm run check:deps`。
