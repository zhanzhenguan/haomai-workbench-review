# 内部工作台（协作开发仓 · 含最新云审片底座）

公司内部带货业务组每天在用的工作台：网页 + 服务端。这是给新同事开发的脱敏协作仓，**先读 [业务结构说明](docs/业务结构说明.md)** 与 **[第一件活任务单](docs/第一件活_手机端成片发布单任务单.md)**。

- 已包含截至 12-24 的最新**云审片底座**（`src/web/WorkflowReview.tsx`、`src/server/workflow-review-routes.ts`、`src/shared/workflow-review.ts`、迁移 109/110）。
- 人名、达人名、视频号名均为虚构，照片和视频已替换为占位素材。
- 主仓保持只读防误推：请先 **Fork** 到你自己的 GitHub 账号下，切功能分支开发完后向主仓提 PR 审核。

## 本机跑起来

需要 Node.js 22（`better-sqlite3`、`argon2` 是原生模块，别的大版本会报 `NODE_MODULE_VERSION`）。

```bash
npm ci
npm run typecheck
npm run build
```

复制 `.env.example` 为 `.env`，改这几项：

```ini
NODE_ENV=development
HOST=127.0.0.1
PUBLIC_ORIGIN=http://localhost:8090
COOKIE_SECURE=false
MODEL_PROVIDER=mock
SESSION_SECRET=<自己生成的随机值>
SETTINGS_KEY=<自己生成的随机值>
```

随机值用 `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成，两项各生成一个。然后：

```bash
npm run migrate      # 建本地 SQLite
npm run seed:demo    # 造演示数据，账号和初始密码只在终端显示一次
npm start            # 打开 http://localhost:8090
```

用演示组员登录、改完初始密码后，打开 `/workspace?mock=1` 可以走一遍不依赖桌面客户端的演示流程。

单测：`npm test`，或只跑一份 `npx tsx --test tests/workspace.test.ts`。

## 三条底线

1. 不碰服务器和上线。
2. 不花钱，不真发视频号。
3. 密钥不进仓库。

编辑器和 AI 工具随你用。哪里看不懂，直接当面问。

