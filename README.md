# 游戏中心

[![CI](https://github.com/Kningc/umx-gamecenter/actions/workflows/ci.yml/badge.svg)](https://github.com/Kningc/umx-gamecenter/actions/workflows/ci.yml)

和朋友一起玩的网页游戏大厅。一个人开房，把链接发到群里，朋友点开就能玩，不用注册。

线上地址：<https://game.unimx.top>。建房需要维护者加入名单；拿到房间链接的人可以直接玩。

## 现在有什么

- **房间：** 邀请链接、观战、断线重连、房主移交、同一个房间连续换游戏
- **游戏：** UNO（2–10 人，官方规则，有欢乐、老村规、血战到底、翻转等 8 个预设，也能逐项调整）、猜拳

<p>
  <img src="docs/images/uno-night.jpg" width="400" alt="手机横屏的 UNO 牌桌，夜场皮肤：被 +4 时选择接受还是质疑">
  <img src="docs/images/uno-ten.jpg" width="400" alt="10 人局，手里 17 张牌，正可以抓没喊 UNO 的人">
  <img src="docs/images/uno-hall.jpg" width="400" alt="牌馆皮肤：绿毛毡和木桌边">
  <img src="docs/images/uno-day.jpg" width="400" alt="白天皮肤：浅色明亮">
</p>

## 技术

跑在 Cloudflare Workers 上，每个房间是一个 Durable Object，前端用 React 和 Vite，全部是 TypeScript。

服务器决定一切，玩家只会收到自己该看到的内容。游戏规则是独立的纯函数，加一个游戏不需要改房间和大厅的代码。

## 本地运行

需要 Node.js 24 或更高版本。

1. `npm ci`
2. 把 `.env.example` 复制一份，命名为 `.env.local`
3. `npm run dev`，打开 <http://localhost:5173>，点“本地假登录”

不需要 Cloudflare 账号。

## 文档

| 想做什么 | 看这里 |
|---|---|
| 参与开发、提 PR | [CONTRIBUTING.md](CONTRIBUTING.md) |
| 用 AI 写代码 | [AGENTS.md](AGENTS.md) |
| 加一个新游戏 | [docs/adding-a-game.md](docs/adding-a-game.md) |
| 编码规范 | [docs/coding-standards.md](docs/coding-standards.md) |
| 看 UNO 采用的规则 | [docs/games/uno.md](docs/games/uno.md) |
| 了解设计 | [docs/architecture.md](docs/architecture.md) |
| 部署和运维 | [docs/deployment.md](docs/deployment.md) |
| 报告安全问题 | [SECURITY.md](SECURITY.md) |

## 许可

还没有选定开源许可证，目前保留所有权利。
