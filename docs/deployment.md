# 部署与运维

只有维护者能部署。合并到 `main` 不会自动上线，CI 也没有任何线上权限。

线上地址：<https://game.unimx.top>。Cloudflare 上的 Worker 叫 `game-center`，和仓库名不同，不要改，否则会变成一个新的 Worker，原有房间数据不会跟过去。

## 发布

```bash
npx cf auth login     # 登录过期时
npm run deploy        # 先跑全部检查，再部署
```

发布会让正在玩的人短暂断线，之后自动重连。状态版本变了的对局会作废，尽量避开大家在玩的时候。

发布后确认：首页能打开、能登录建房、另一个身份能凭链接进房玩一局。

## 出问题时

| 情况 | 做法 |
|---|---|
| 新版本有 bug | `git revert` 对应的提交，再发布一次 |
| 需要马上停止建房和进房 | 把 `cloudflare.config.ts` 里的 `MAINTENANCE` 改成 `'1'` 并发布 |
| 有人滥用额度 | 在 Cloudflare 后台用 WAF 自定义规则拦截来源 |
| 玩家反馈掉线 | 记下时间，在 Cloudflare 后台看 `game-center` 的日志 |

不要用后台的“回滚版本”跨越 Durable Object 类的变更，Cloudflare 不支持。

## 密钥和白名单

密钥保存在 Cloudflare，平时发布不用再传。需要修改时，编辑本地的 `.env.deploy`（已被 git 忽略，格式同 `.env.example`），再运行：

```bash
npx cf deploy --secrets-file .env.deploy
```

| 名称 | 说明 |
|---|---|
| `SESSION_SECRET` | 至少 32 个字符的随机串。更换后所有人退出登录，已有的房间链接全部失效 |
| `HOST_ALLOWLIST` | 能建房的人，例如 `[{"id":123,"note":"小明"}]`。`id` 是 GitHub 数字 ID，打开 `https://api.github.com/users/<用户名>` 就能查到 |
| `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` | 来自 GitHub OAuth 应用 |

能参与开发和能建房是两回事：给仓库权限不会自动加入白名单。

## 换域名

同时改两处：`cloudflare.config.ts` 里的 `domains`，以及 GitHub OAuth 应用的回调地址 `https://<域名>/api/auth/github/callback`。
