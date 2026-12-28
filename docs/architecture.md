# 游戏中心架构

状态：骨架已按本文实现并上线 · 2026-12-27

朋友间一起玩的网页游戏大厅，部署在 Cloudflare Workers，第一个游戏是 UNO。本文确定哪些边界现在就要定死、哪些故意留到以后，以及第一版骨架包含什么。

## 1. 核心决定

以后改起来最贵的是下面这些，所以现在就定：

| # | 决定 | 原因 |
|---|---|---|
| 1 | 每个房间是一个 Durable Object（DO） | 同一房间的操作天然排队处理，不用自己加锁 |
| 2 | 房间不绑定游戏，一个房间可以连着玩多局、换游戏 | 朋友聚在一起后不必重新拉人 |
| 3 | 房间分两层：外壳管人，对局运行器管玩法 | 回合制、实时等不同玩法能在同一个房间里切换 |
| 4 | 回合制游戏的规则是纯函数，不碰网络、存储、时钟和随机源 | 能单独测试；换掉房间实现时规则不用动 |
| 5 | 服务器说了算，客户端只收到自己该看到的内容 | 防偷看，也省掉客户端同步逻辑 |
| 6 | 玩家、座位、连接是三个概念 | 断线重连、多标签页、观战、机器人都靠它 |
| 7 | 协议、对局状态都带版本号 | 发布新版时，旧页面和进行中的对局有明确的处理方式 |
| 8 | 登录且在白名单里的人才能建房；拿到链接的人不登录就能玩 | 陌生人用不了额度，朋友没有门槛 |

## 2. 总体结构

```
浏览器 (React)
  │  HTTP /api/*          WebSocket /api/rooms/:id/ws
  ▼
Worker 入口 ── 校验身份、白名单和房间链接，再转发
  ├─► LobbyDO（全站 1 个）   房间登记、建房上限、大厅列表
  └─► RoomDO（每房间 1 个）
        ├─ 房间外壳          成员、座位、连接、换游戏
        └─ 对局运行器        按玩法选一个，每局新建
             ├─ 回合制       现在做 ──► 规则模块：uno、rps
             └─ 实时         以后做 ──► 例如 2D 坦克
```

前端静态文件和 Worker 一起部署，只有一个 Worker、一个域名。

### 目录

一个 `package.json`，用目录划分边界，暂不拆 monorepo。边界守住的话，以后拆包只是搬文件。

```
docs/architecture.md
src/
  engine/            游戏接口、随机数、通用测试套件
  protocol/          客户端与服务器之间的消息定义和校验
  games/
    catalog.ts       游戏元信息（名称、人数、封面），两端都能用
    rules.ts         规则注册表，只给服务器用
    boards.ts        牌桌注册表，按需加载，只给前端用
    uno/
      rules.ts  rules.test.ts  meta.ts
      board/         牌桌界面和素材
    rps/             猜拳，用来检验接口的最小游戏
  worker/
    index.ts  lobby-do.ts
    auth/            身份、GitHub 登录、白名单、房间链接签名
    room/            房间外壳：room-do.ts、成员、存储、计时、广播
    runners/         对局运行器：接口、turn.ts，以后加 realtime.ts
  client/
    pages/           大厅、房间、全屏横屏的舞台
    net/             连接、重连、时钟校准
    ui/              通用组件
```

### 依赖规则

由 `scripts/check-deps.mjs` 强制检查，违反就不能通过：

| 目录 | 可以引用 | 不可以引用 |
|---|---|---|
| `engine` | 无 | 其他所有目录 |
| `protocol` | `engine` 的类型 | `worker`、`client`、具体游戏 |
| `games/*/rules` | `engine` | React、Cloudflare API、其他游戏 |
| `games/*/board` | 自己的规则类型、`engine` 的类型、`client/ui` | `worker`、其他游戏 |
| `worker/auth` | `protocol` | `worker/room`、`worker/runners`、任何具体游戏 |
| `worker/room` | `engine` 的类型、`protocol`、`games/catalog`、运行器接口 | 任何具体运行器或游戏 |
| `worker/runners` | `engine`、`protocol`、`games/rules` | `worker/room`、任何具体游戏 |
| `client` | `protocol`、`games/boards`、`games/catalog` | `worker`、任何具体游戏 |

规则文件里也不能出现 `Date.now`、`Math.random` 等时钟、随机源和网络调用。

`worker/index.ts` 负责组装，把运行器交给房间外壳。

两条简单的判断标准：

- `worker` 和 `client` 里不应该出现 “uno” 这个词。
- `worker/room` 里不应该出现“回合”“轮到谁”这类概念。

## 3. 三类玩法

| 玩法 | 例子 | 怎么支持 | 状态 |
|---|---|---|---|
| 回合制、同时出手 | UNO、斗地主、狼人杀 | 回合制运行器 | 骨架里实现 |
| 回合制 + 连续数据 | 你画我猜 | 回合制运行器加一条数据流 | 只留位置 |
| 实时动作 | 2D 坦克、贪吃蛇 | 实时运行器 | 只留位置 |

FPS、格斗这类对延迟极敏感的游戏不在目标内。

每个游戏在 `catalog.ts` 里用 `mode` 声明玩法，目前只有 `'turn'`，以后加 `'realtime'`。房间外壳根据它挑选运行器，服务器其他地方不判断玩法。

### 运行器接口

房间外壳只通过这份接口和对局打交道：

```ts
interface RunnerKind {                          // 一种玩法，在 worker/index.ts 里按 mode 登记
  parseOptions(gameId: string, raw: unknown): Record<string, unknown>
  create(host: MatchHost, match: { gameId: string; options: unknown }): MatchRunner
}

interface MatchRunner {                         // 每局新建一个
  readonly limits: { messagesPerSecond: number }  // 每条连接的限流上限
  start(): void                                 // 开一局
  resume(saved: unknown): boolean               // 从存档恢复；false 表示这局作废
  message(seat: Seat, msg: GameCommand): Reply  // 所有 game.* 消息
  leave(seat: Seat): void                       // 永久离开，不是断线
  snapshot(viewer: Viewer): GamePayload         // 刚进来或重连的人需要的完整数据
  nextWake(): number | null                     // 需要在什么时刻被叫醒
  wake(): void
  stop(): void                                  // 清理定时器等资源
}

interface MatchHost {                           // 房间外壳提供给运行器
  readonly seatCount: number
  now(): number
  save(data: unknown, log?: unknown): void      // 存档，以及可选的一条日志
  send(build: (viewer: Viewer) => GamePayload | null): void
  finish(outcome: Outcome): void
}
```

外壳调用运行器时遵守三点：

- 每次调用包在一个事务里，`save` 和消息去重记录一起提交，`send` 的内容等提交成功后才发出。
- 每次调用后重新读取 `nextWake`，由外壳安排唤醒。
- 运行器抛出异常时，事务回滚，并从上次的存档恢复；被叫醒时出错则作废这一局。

做实时运行器时，定时器里的调用不在外壳的事务中，`MatchHost` 需要为此扩充。

运行器不直接接触连接、昵称或 `playerId`，只认识座位。不管哪种玩法，对局结束都交回同一种 `Outcome`，所以结算、再来一局和以后的战绩可以共用。

### 预留：连续数据流

用于笔迹这类量大、单条不重要的数据。以后作为回合制游戏的一个可选能力加入，不需要新的运行器：

- 规则根据当前状态决定谁能发送，例如只有画画的人可以。
- 收到后立即转发，不经过 `act`，也不改变对局状态。
- 在内存里累积，每 1～2 秒合并写入一次，用 `nextWake` 触发。服务器意外重启时，最多丢失最后这一小段。
- 重连或中途进来的人，会收到已有的全部数据。

### 预留：实时运行器

- 对局中用定时器每秒运算 20～30 次，期间房间不休眠；对局结束必须停掉定时器。
- 玩家只上传输入，位置和碰撞由服务器计算，客户端负责补间。
- 不逐帧存档。服务器中途重启时，`resume` 返回 `false`，这局作废，房间和成员保留。
- 游戏规则使用单独的接口，不强行套用下一节的回合制接口。

这两部分现在**只确定边界，不写代码**，具体接口等做第一个对应的游戏时再定。

## 4. 回合制游戏接口

UNO 和大多数桌游都用这份约定：

```ts
type Seat = number
type Viewer = Seat | 'spectator'

interface Rng { int(maxExclusive: number): number; shuffle<T>(items: readonly T[]): T[] }
interface Ctx { now: number; rng: Rng }          // 时间和随机都由运行器传入
interface Step<S, E> { state: S; events: E[] }
type ActResult<S, E> = { ok: true; step: Step<S, E> } | { ok: false; code: string }
interface Outcome { winners: Seat[]; ranking?: Seat[][]; scores?: number[] }

interface GameRules<S, A, V, O, E, PE = E> {
  id: string
  stateVersion: number
  seats: { min: number; max: number }

  parseOptions(raw: unknown): O                  // 房间开关，例如村规
  parseAction(raw: unknown): A | null            // 不信任客户端输入

  setup(input: { seatCount: number; options: O }, ctx: Ctx): Step<S, E>
  act(state: S, seat: Seat, action: A, ctx: Ctx): ActResult<S, E>
  leave(state: S, seat: Seat, ctx: Ctx): Step<S, E>   // 永久离开，不是断线

  deadline(state: S): number | null              // 下一次超时的时刻
  timeout(state: S, ctx: Ctx): Step<S, E>

  view(state: S, viewer: Viewer): V              // 该玩家能看到的局面
  redact(event: E, viewer: Viewer): PE | null    // 该玩家能看到的事件
  outcome(state: S): Outcome | null              // 非空即结束

  bot?(view: V, rng: Rng): A | null              // 只拿得到 view，不能作弊
}
```

房间选项写在 `GameMeta` 里，和规则代码分开，浏览器也能用：

- `options` 列出每个选项的可选值和默认值，设置页按它自动生成。带 `group` 的选项归预设管。
- `hiddenWhen` 表示另一个选项取某个值时，这一项不起作用，设置页就不显示。
- `presets` 是搭配好的几套选项。房间只保存选项的值，不保存选了哪个预设，界面通过比较得出，所以名字和内容不会对不上。
- 房间保存的选项可能来自旧版本，开局时外壳会重新调用 `parseOptions`，补上后来新加的选项。

游戏必须遵守：

- **状态能存成 JSON。** 不用 `Map`、`Date`、类实例。
- **不修改传入的状态。** 返回新状态；操作被拒绝时，状态和随机数都不变。
- **接口里没有“当前玩家”。** 轮到谁由游戏自己判断。UNO 的抓人和猜拳的同时出手都不按轮次来。
- **状态和事件都要过滤。** “某人摸了两张牌”这个事件，本人看到牌面，别人只看到张数。
- **每次超时都要有进展。** 处理后要么对局结束，要么截止时间往后移。

`state` 是局面的唯一依据，`events` 只用来播动画和写日志。客户端漏掉事件也能从 `view` 恢复。

### 前端接口

```ts
interface BoardProps<V, A, PE> {
  view: V
  events: PE[]                     // 本次更新带来的事件
  seats: SeatInfo[]                // 昵称、是否在线、是否已离开
  mySeat: Seat | null              // null 表示观战
  pending: boolean                 // 有操作还在等服务器确认
  serverNow(): number              // 校准过的服务器时间，用来画倒计时
  act(action: A): void
}
```

昵称、在线状态、聊天、结算弹窗属于房间，牌桌只画对局本身。

`GameMeta.layout` 决定对局时怎么显示：

- **不写：** 牌桌放在普通页面里，上面是房间标题，下面是成员列表。
- **`landscape`：** 全屏横屏，由 `client/pages/stage.tsx` 提供。邀请、规则、成员和离开都收进左上角的菜单，结算盖在牌桌上。

网页不能要求所有手机都横过来，所以分两种办法：

| 手机 | 怎么做 |
|---|---|
| 能锁定方向的，主要是安卓 | 第一次点屏幕时进全屏，并锁成横屏 |
| 其他，包括 iPhone | 竖着拿时，用 CSS 把整个画面转 90 度 |

等待开局的页面仍然是普通页面，改规则和发邀请更方便。

这是回合制牌桌的接口，界面可以用普通组件，也可以用 Canvas。实时游戏以后使用自己的一套，直接收发输入和画面数据。

### 已经验证过的部分

写文档前，用一次性原型实现了 UNO 核心规则和猜拳，只检验本节的回合制接口，不涉及运行器和联网。随机对局的检查结果：

- 两个游戏用同一份接口跑通，每局都能结束。UNO 测了 2、3、4、6、7、10 人，其中 3 人以上的局包含玩家中途离开。
- 按记录的输入重放，能得到完全相同的终局。
- UNO 始终保持 108 张牌，任何玩家的 `view` 里都没有别人的手牌。
- 接口只需要一个 `deadline`，不需要多个计时器。
- 10 人局会把摸牌堆和弃牌堆都摸到见底，所以“摸不到牌”必须是合法情况。

原型简化了部分规则，例如最后一张功能牌的结算，不作为正式代码。

## 5. 房间

### 三个概念

- **玩家：** 一个稳定的 `playerId`，代表一个人。
- **座位：** 对局里的位置 0、1、2……游戏只认识座位。座位上可以是人或机器人。
- **连接：** 一条 WebSocket。同一玩家可以有多条，全部断开才算离线。

### 状态流转

```
等待中 ──房主开始──► 对局中 ──分出胜负──► 结算 ──再来一局 / 换游戏──► 等待中
```

- 对局中进来的人是观战者，下一局可以入座。
- 断线不等于离开：对局中座位保留，轮到时按超时处理，回来后继续。等待中如果坐满了，新来的人可以坐到离线玩家的位置。
- 房主离线超过 1 分钟，也会移交。
- 主动退出或被房主移出才调用 `leave`。
- 换游戏只能在“等待中”进行。旧运行器先停止，开始时再新建一个，成员和连接都不变。
- 房主离开后，自动交给最早进房的在线玩家。接手的游客只能管理这个房间，不会因此获得建房权限。
- 房主可以锁定房间，锁定后只有已在房间里的人能重连，新人进不来。
- 建房的人随时可以在大厅关闭自己开的房间，即使本人不在房间里。
- 全员离线 30 分钟后清空房间，旧链接随之失效。房间号不重复使用。

### 处理一次操作

房间外壳：

1. 校验外层消息格式、玩家座位和 `matchId`。
2. 检查 `game.*` 消息的 `id`，已经处理过的直接回复成功。
3. 把 `game.*` 消息交给当前运行器。

回合制运行器：

1. 如果 `deadline` 已过，先处理超时。
2. 调用 `act`；被拒绝就只回复发送者。
3. 保存状态、随机数状态、版本号和日志。
4. 为每个座位和观战者分别生成 `view` 和事件，交给外壳发送。

回合制**先保存，后广播**，玩家看到的局面一定已经存下来了。数据流和实时对局不遵守这一条，它们用少量丢失换取速度。

### 存储

房间数据存在 RoomDO 自带的 SQLite：

| 表 | 内容 |
|---|---|
| `room` | 房间号、建房人、房主、是否锁定、阶段、当前游戏和选项 |
| `member` | 玩家、昵称、座位、是否准备、是否被移出 |
| `match` | 公共部分：对局 ID、游戏、选项、玩家、结果、最近处理的消息 `id`；其余是运行器自己的存档，外壳不解析 |
| `match_log` | 对局 ID、时间、内容。回合制记录每次操作、超时和离开，用于重放和排查问题 |

日志留到房间清空时一起删，因为逐条删除也算写入量。`room` 和 `match` 各存成一行 JSON，每次操作只写一行。

DO 休眠会清空内存，所以房间外壳和回合制对局只把内存当缓存，任何时候都要能从 SQLite 恢复。回合制的存档包括游戏状态、状态版本、随机数状态和局面版本号。

### 计时

一个 DO 同时只能有一个 alarm，而房间有多种计时（对局的 `nextWake`、空房清理）。因此由房间外壳统一计算最早的到期时间，再设置 alarm。

- 不用 `setTimeout` 和 `setInterval`，它们会阻止休眠。唯一的例外是以后的实时运行器，而且只限对局进行中。
- alarm 可能重复触发，处理前要重新检查是否真的到期。
- 新的到期时间比已有 alarm 更晚时，不改 alarm，等它触发后再重设，可以少写一次。

### 随机数

开局时用系统安全随机源生成 128 位种子，之后用可保存状态的伪随机数生成器。种子不发给客户端，对局结束前也不出现在任何接口里。

## 6. 身份与权限

| | 游客 | 已登录，不在白名单 | 已登录，在白名单 |
|---|---|---|---|
| 凭链接进房、游戏 | ✓ | ✓ | ✓ |
| 被移交后管理当前房间 | ✓ | ✓ | ✓ |
| 看大厅的房间列表 | | | ✓ |
| 创建房间 | | | ✓ |

**身份和权限是两件事。** 登录只说明“你是谁”，白名单决定“你能不能建房”。以后换登录方式或加新权限，互不影响。

### 身份

- `playerId` 有两种：登录用户是 `gh:<GitHub 数字 ID>`，游客是 `guest:<随机串>`。两者都不需要数据库。
- 身份放在带签名的 `HttpOnly` Cookie 里，浏览器连 WebSocket 时会自动带上。
- 昵称不是身份，可以重名、可以随时改。登录用户默认用 GitHub 名字。
- Worker 校验 Cookie 后，把 `playerId` 传给 RoomDO；RoomDO 不接受客户端自报的 `playerId`。

### GitHub 登录

- 使用标准 OAuth 流程，带 `state` 和 PKCE，不申请任何额外权限。
- 只取数字 ID 和名字，取完立即丢弃 GitHub 的访问令牌。
- 本地开发使用假登录，只存在于开发构建里，生产构建不包含这段代码。

### 白名单

- 记录 GitHub 数字 ID 和备注名。不用用户名，因为用户名可以改，改掉的名字还可能被别人注册。
- 第一版放在 Worker 的加密配置 `HOST_ALLOWLIST` 里，用命令行更新。以后人多了再做管理页面。
- **每次建房和查看大厅时都检查，不是只在登录时检查。** 移除某人后，他马上就不能再建房；已经开着的房间不受影响。

### 房间链接

房间号由随机串和签名组成，例如 `/r/k7Qm2xVb9T4hTn8sWpLcRd`。

- Worker 用密钥就能判断房间号是不是自己签发的，乱猜的房间号当场拒绝，不会唤醒任何 DO。
- 拿到链接就能进房，所以链接本身就是钥匙。外传了就锁定房间并移出陌生人。
- 不提供手输的短房间码。手机上用系统分享，电脑上复制链接；二维码以后再加。
- 页面设置 `Referrer-Policy: same-origin`，避免链接被带到其他网站。

已知限制：

- 游客换浏览器就是新玩家，从微信内置浏览器切到 Safari 也算，回不到原座位。登录用户不受影响。
- 游客在房间里登录后会变成新的 `playerId`，因此对局中不提供登录入口。

## 7. 通信协议

### HTTP

| 接口 | 谁能用 | 用途 |
|---|---|---|
| `GET /api/auth/github` 及 `/callback` | 所有人 | GitHub 登录 |
| `POST /api/auth/logout` | 已登录 | 退出 |
| `GET /api/me` | 所有人 | 当前身份，以及能否建房 |
| `GET /api/rooms` | 白名单 | 大厅列表 |
| `POST /api/rooms` | 白名单 | 创建房间，返回链接 |
| `DELETE /api/rooms/:id` | 建房的人 | 关闭房间 |
| `POST /api/rooms/:id/join` | 有链接的人 | 校验链接；没有身份的话签发游客身份 |
| `GET /api/rooms/:id/ws` | 有链接且有身份的人 | 进入房间，升级为 WebSocket |

页面只有 `/`（大厅）和 `/r/:id`（房间，也是邀请链接）。没有建房权限的人打开 `/`，看到的是游戏介绍和登录按钮。

### WebSocket

除预留的高频消息外，客户端发出的消息都带 `id`，服务器用同一个 `id` 回复成功或错误。

| 方向 | 消息 | 说明 |
|---|---|---|
| → | `hello` | 协议版本、昵称 |
| → | `room.sit` / `room.stand` / `room.ready` | 座位与准备 |
| → | `room.configure` / `room.start` / `room.again` / `room.kick` / `room.lock` | 仅房主 |
| → | `room.leave` | 主动离开 |
| → | `game.act` | `matchId` + 游戏自己的操作 |
| ← | `room.state` | 完整房间信息 |
| ← | `game.state` | `matchId`、版本号、完整 `view`、事件、服务器时间 |
| ↔ | `game.stream` | 预留：笔迹等连续数据，只发增量，不需要 `id` 和确认 |
| ↔ | `game.input` / `game.frame` | 预留：实时游戏的输入和画面数据 |
| ← | `ack` / `error` | 对应某个 `id`；错误用固定代码，文案由前端决定 |

三条约定：

- **`game.state` 总是发完整局面，不发差量。** 棋牌局面很小，发出的消息也不计费。重连就是再收一次完整局面。
- **外层协议不解析游戏内容。** `game.*` 原样交给运行器，再由对应游戏校验，例如 `parseAction`。
- **协议版本不一致时，** 服务器返回 `client_outdated`，页面提示刷新。

## 8. 大厅

LobbyDO 登记所有开着的房间：房间号、建房人、游戏、人数、阶段、是否在大厅显示。它有两个用途：

- **建房把关：** 建房先经过 LobbyDO，检查数量上限后才创建 RoomDO。
- **大厅列表：** 给白名单用户看选择了“在大厅显示”的房间。房间默认不显示。

房间变化和关闭时由 RoomDO 推送过去。**房间本身才是准确信息，大厅只是目录。** 推送失败不影响对局；有人点进已关闭的房间，或者有人建房时达到上限，就向相关房间核实一次，删掉已经失效的记录。

第一版在打开页面和切回页面时刷新列表，另有手动刷新按钮，不做实时推送。

## 9. 发布与兼容

- 发布可能让 WebSocket 断开，客户端自动重连：第一次几乎立刻，之后按 1、2、4、8 秒递增，最长 15 秒。
- 网络卡住时，浏览器往往不会报告断开，所以客户端自己判断：操作 4 秒没有回应、对局中心跳 4 秒没有回应、或连接 10 秒还没进房，都会换一条新连接。对局中每 5 秒一次心跳，由平台自动回复，不唤醒房间。
- 对局状态的结构变了，就把该游戏的 `stateVersion` 加 1。版本对不上的进行中对局直接作废，房间回到等待中并提示原因。不为朋友局写状态迁移。
- 房间自己的表结构变化则要写迁移，在 DO 启动时执行。
- DO 类用 Cloudflare 新的 `exports` 配置声明。启用后不能退回旧的 `migrations`。重命名类要分几次发布，所以 `RoomDO` 和 `LobbyDO` 的名字现在就定下来。

关键配置：

```ts
// cloudflare.config.ts
worker: {
  entrypoint,
  workersDev: false,
  previewUrls: false,
  assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*'] },
  exports: {
    RoomDO: exports.durableObject({ storage: 'sqlite' }),
    LobbyDO: exports.durableObject({ storage: 'sqlite' }),
  },
}
```

Cloudflare 的 Vite 插件从 v2 起使用 `cloudflare.config.ts`，不再读 `wrangler.jsonc`。代码里通过 `exports.RoomDO` 访问自己的 DO，不需要另外声明绑定。

## 10. 安全与防滥用

### 输入与连接

- 线上只接受 HTTPS：接口拒绝 HTTP，页面自动跳转，并设置 HSTS。
- WebSocket 升级时检查 `Origin`，防止别的网站冒用玩家的 Cookie 连接。
- 单条消息限制 8 KB。每条连接限制发送频率，上限由运行器给出，为以后的高频消息留余地。
- 所有输入先校验再使用；昵称限制长度，按纯文本显示。

### 保护额度

原则：**不合格的请求在 Worker 里只靠签名和配置就能拒绝，不碰 DO，也不写数据库。**

| 层 | 做法 |
|---|---|
| 建房 | 必须登录且在白名单 |
| 进房 | 房间号必须有合法签名 |
| 数量 | 每人最多同时开 2 个房间，全站每天最多新建 100 个，每个房间最多 20 条连接 |
| 入口 | Cloudflare 按 IP 对 `/api/*` 限流；关闭 `workers.dev` 和预览地址，防止绕过自有域名上的规则 |
| 应急 | 维护开关：打开后拒绝所有建房和进房 |

挡不住的情况：被拒绝的请求只要到达 Worker，仍会计入每天 10 万次的账号总额，同账号下的其他 Worker 也会受影响。免费版只有 1 条限流规则，窗口和封禁都只有 10 秒，拦不住存心的攻击者。真遇到时，用 WAF 自定义规则拦截来源。

最坏的结果是当天停服，到 UTC 0 点恢复。只要不升级到 Workers 付费版，就不会产生 Workers 账单。

不使用 Cloudflare Access，因为开通时需要填写付款信息。

## 11. 免费额度

对回合制游戏来说，最先碰到的上限不是请求数，而是**每天 10 万行的写入量**。

每次操作大约写 3 行：对局状态、日志、alarm。按正常打法模拟，4 人 UNO 一局的中位数约 54 次操作，较长的（第 95 百分位）约 120 次，即每局约 160～360 行，每天大约能玩 280～620 局。真人会更常喊、抓和质疑，以实际用量为准。

超出后，当天的房间会无法启动，要等 UTC 0 点重置。接近上限时，第一步是把日志合并成批量写入，能省约三分之一。

预留玩法的粗略估算，未经实测：

| 场景 | 假设 | 每局消耗 | 结论 |
|---|---|---|---|
| 你画我猜 | 8 人 2 轮，每回合 80 秒，每秒 10 条笔迹 | 约 640 次请求；每 2 秒合并写入约 640 行，alarm 另计约 640 行 | 够用 |
| 同上，但笔迹走 `act` | 同上，每条写 3 行 | 约 38,000 行 | 一天只够 2 局，所以必须用数据流 |
| 2D 坦克 | 4 人 10 分钟，每人每秒 20 条输入 | 约 2,400 次请求 | 一天约 40 局，只在按键变化时发送会更省 |

实时游戏还有两项风险要先做原型：免费版的 CPU 限制能否支撑持续运算；玩家离服务器较远或丢包时，手感能否接受。

## 12. 测试

| 层 | 测什么 |
|---|---|
| 通用套件 | 每个注册的游戏自动运行：状态可存 JSON、不修改输入、随机对局能结束、重放结果一致、改动隐藏信息后 `view` 不变 |
| 游戏规则 | 每条规则和边界情况；`view` 和 `redact` 不泄露隐藏信息 |
| 身份与权限 | 游客和非白名单用户不能建房或看列表；移出白名单立即生效；伪造的 Cookie 和房间号被拒绝，且没有唤醒 DO；生产构建不含假登录 |
| 房间外壳 | 用假运行器测：重连、重复消息、房主转移、锁定、换游戏、恢复失败时对局作废 |
| 回合制运行器 | 超时、保存与广播、休眠后恢复 |
| 客户端连接 | 用假的 WebSocket 模拟网络卡住：及时重连、重发不丢操作、连不上时继续重试 |
| 端到端 | 两个浏览器从建房玩到结算 |

## 13. 加一个新的回合制游戏

步骤见[加一个新游戏](adding-a-game.md)。

如果还需要改 `worker` 或 `client`，说明框架缺了东西，或者它属于另一种玩法。先改接口，不要在房间里写特例。

## 14. 以后的变化会影响哪里

| 变化 | 要改的地方 | 不受影响 |
|---|---|---|
| 新的回合制或同时出手游戏 | `games/<id>` 和注册表 | 房间、协议、大厅 |
| 你画我猜 | 回合制运行器加数据流，实现 `game.stream` | 房间外壳、大厅、已有游戏 |
| UNO 村规 | UNO 的选项、预设和规则 | 其他全部 |
| 机器人 | 各游戏的 `bot`，房间加调度 | 协议、规则主体 |
| 战绩、排行榜 | 对局结束时把 `Outcome` 写入 D1，加查询接口 | 游戏、房间流程 |
| 其他登录方式 | `worker/auth` 增加一种登录来源 | 白名单、房间、游戏 |
| 白名单管理页面 | 把名单从配置移到存储，加管理接口 | 登录、房间、游戏 |
| 聊天、表情 | 协议加消息，房间加转发 | 游戏 |
| 实时动作游戏 | 新增实时运行器和对应的前端接口，实现 `game.input` / `game.frame` | 房间外壳、大厅、身份、已有游戏 |

### 现在不做

数据流、实时运行器、白名单管理页面、其他登录方式、D1、聊天、机器人、排行榜、多语言、游戏插件热加载。预留的内容只写在本文里，或到类型为止，不写空实现。

## 15. 骨架范围

骨架先用猜拳跑通全流程，不做 UNO（UNO 已在之后加入）。猜拳规则极少，出了问题一定是框架的问题。

1. 工程：Vite + React + Worker + TypeScript 严格模式、依赖规则检查、测试。
2. `engine`：接口、随机数、通用测试套件。
3. GitHub 登录、本地假登录、白名单、房间链接签名。
4. LobbyDO、协议，以及 RoomDO 的房间外壳和回合制运行器。
5. 朴素的大厅和房间页面，接上猜拳。

完成标准：

- 白名单用户登录后能建房；另一个浏览器不登录，凭链接加入，玩完一局、再来一局。
- 游客和非白名单用户无法建房，伪造的房间链接进不去。
- 对局中刷新页面，能回到原座位和原局面。
- 清空 DO 内存后，对局能从存储恢复。
- 所有测试、类型检查和依赖规则检查通过。
- `worker` 和 `client` 目录里没有任何具体游戏的名字。
- 房间外壳的测试使用假运行器，不依赖回合制代码。

完成情况：以上各项已完成并上线，GitHub 登录和跨网络的完整对局都实际用过。以下还没有验证：

- 限流规则、实际写入量和大陆直连情况。

## 16. 待确认

| 问题 | 默认做法 |
|---|---|
| UNO 最多几人 | 10 人；手机上超过 6 人时，对手信息会很挤 |
| 回合时限 | 30 秒，房主可调 |
| 是否有朋友在中国大陆 | 按有处理：使用自有域名，上线前实测 |
| 新房间是否在大厅显示 | 默认不显示，只能通过链接进入 |
| 数量上限 | 每人 2 个房间，全站每天 100 个，每房间 20 条连接 |

## 参考

- [Durable Objects 计费与额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Durable Objects 生命周期](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
- [WebSocket 休眠](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Alarm](https://developers.cloudflare.com/durable-objects/api/alarms/)
- [DO 类的声明与变更](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- [单页应用路由](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)
