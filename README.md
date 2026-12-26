# 游戏中心

朋友间一起玩的网页游戏大厅，跑在 Cloudflare Workers 上。设计和边界见 [docs/architecture.md](docs/architecture.md)。

## 本地运行

需要 Node.js 24。

1. `npm install`
2. `cp .env.example .env.local`，把 `SESSION_SECRET` 换成至少 32 个字符的随机串
3. `npm run dev`，打开 <http://localhost:5173>，点“本地假登录”

想在一台电脑上模拟两个人：房主用 `http://localhost:5173`，朋友把房间链接里的主机名换成 `friend.localhost`，两边身份互不相通。

## 检查

- `npm run check`：依赖规则、类型、测试、构建、产物检查，提交前跑一遍
- `npm test`：只跑测试

## 加一个回合制游戏

1. 在 `src/games/<id>/` 写 `meta.ts`、`rules.ts`、`rules.test.ts` 和 `board/board.tsx`，可以照着 `rps` 写
2. 在 `src/games/` 的 `catalog.ts`、`rules.ts`、`boards.ts` 各加一行
3. 规则测试里调用 `testGameContract(rules)`，再补自己的规则

## 部署

线上地址：<https://game.unimx.top>。先登录一次 `npx cf auth login`，之后每次发布：

```bash
npm run check && npx cf deploy
```

密钥保存在 Cloudflare，平时发布不用再传。要改密钥或白名单时，编辑 `.env.deploy`（已被 git 忽略，格式同 `.env.example`），再运行：

```bash
npx cf deploy --secrets-file .env.deploy
```

- `HOST_ALLOWLIST` 是 JSON 数组，例如 `[{"id":123,"note":"小明"}]`。`id` 是 GitHub 数字 ID，打开 `https://api.github.com/users/<用户名>` 就能查到
- 换域名时，要同时改 `cloudflare.config.ts` 里的 `domains` 和 GitHub OAuth 应用的回调地址 `https://<域名>/api/auth/github/callback`
- 换 `SESSION_SECRET` 会让所有人退出登录，已有的房间链接也全部失效
