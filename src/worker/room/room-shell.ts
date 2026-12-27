import { DurableObject, exports } from 'cloudflare:workers'
import type { GameMeta, Seat, Viewer } from '../../engine/types.ts'
import {
  CLOSE,
  type ClientMessage,
  type GameCommand,
  MAX_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  type RoomCommand,
  type RoomView,
  type ServerMessage,
} from '../../protocol/messages.ts'
import { cleanNickname, parseClientMessage } from '../../protocol/parse.ts'
import type { MatchHost, MatchRunner, Reply, RunnerKind } from '../runners/types.ts'
import { type MatchRecord, type Member, type RoomRecord, RoomStore } from './store.ts'

export interface RoomSetup {
  games: Readonly<Record<string, GameMeta>>
  defaultGameId: string
  runners: Readonly<Record<string, RunnerKind>>
}

export const EMPTY_ROOM_TTL = 30 * 60_000
export const HOST_AWAY_TTL = 60_000
export const MAX_CONNECTIONS = 20
const ROOM_MESSAGES_PER_SECOND = 10
const MAX_VIOLATIONS = 50
const ACKS_PER_SEAT = 8

/** 跟着连接走，休眠后仍在。memberId 在 hello 之后才有。 */
interface Attachment {
  playerId: string
  memberId: number | null
}

const OK: Reply = { ok: true }
const fail = (code: string): Reply => ({ ok: false, code })

/**
 * 房间外壳：管成员、座位、连接、计时和存档，不懂任何玩法。
 * 具体的游戏和运行器由子类的 setup() 提供。
 */
export abstract class RoomShell extends DurableObject<Env> {
  protected abstract setup(): RoomSetup

  // 以下都是存储的缓存，休眠后由 load() 重建
  private readonly store: RoomStore
  private room: RoomRecord | null = null
  private members: Member[] = []
  private match: MatchRecord | null = null
  private runner: MatchRunner | null = null
  private alarmAt: number | null = null

  // 一次 commit 内的待办
  private roomDirty = false
  private matchDirty = false
  private roomChanged = false
  private outbox: (() => void)[] = []
  /** 要断开的连接；等回复发出后再关，否则对方收不到原因 */
  private closing: (() => void)[] = []
  private lastSummary = ''

  private readonly buckets = new WeakMap<WebSocket, { tokens: number; at: number; violations: number }>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.store = new RoomStore(ctx.storage.sql)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    void ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = await ctx.storage.getAlarm()
      this.load()
    })
  }

  // ---- 给 Worker 和 LobbyDO 调用 ----

  init(input: { roomId: string; creatorId: string; creatorName: string }): void {
    if (this.room) throw new Error('房间已存在')
    const { defaultGameId } = this.setup()
    this.ctx.storage.transactionSync(() => {
      this.store.create()
      this.store.saveRoom({
        ...input,
        hostId: null,
        locked: false,
        listed: false,
        phase: 'waiting',
        gameId: defaultGameId,
        options: this.parseOptions(defaultGameId, {}),
        notice: null,
        emptyAt: Date.now(),
        hostAwayAt: null,
      })
    })
    this.load()
    this.syncAlarm()
  }

  exists(): boolean {
    return this.room !== null
  }

  /** 建房的人从大厅关闭房间 */
  async closeRoom(playerId: string): Promise<'ok' | 'gone' | 'forbidden'> {
    if (!this.room) return 'gone'
    if (this.room.creatorId !== playerId) return 'forbidden'
    await this.destroy()
    return 'ok'
  }

  // ---- 连接 ----

  /** 身份由 Worker 校验后放进请求头，这里不接受客户端自报。 */
  override async fetch(request: Request): Promise<Response> {
    const playerId = request.headers.get('X-Player-Id')
    if (!playerId) return new Response('missing player', { status: 400 })
    if (!this.room) {
      // 大厅里可能还留着这个房间，顺便清掉
      const roomId = request.headers.get('X-Room-Id')
      if (roomId) this.ctx.waitUntil(this.lobby().remove(roomId))
      return this.refuse('room_gone', CLOSE.gone)
    }
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS) return this.refuse('room_full', CLOSE.forbidden)

    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ playerId, memberId: null } satisfies Attachment)
    return new Response(null, { status: 101, webSocket: client })
  }

  /** 浏览器读不到握手失败的原因，所以先接受再带着原因关闭。 */
  private refuse(code: string, closeCode: number): Response {
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    server.accept()
    server.close(closeCode, code)
    return new Response(null, { status: 101, webSocket: client })
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    if (!this.room) return ws.close(CLOSE.gone, 'room_gone')
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) return ws.close(1009, 'too_big')
    if (!this.takeToken(ws)) return

    const msg = parseClientMessage(raw)
    if (!msg) return this.sendTo(ws, { t: 'error', id: null, code: 'bad_message' })

    let reply: Reply
    try {
      reply = this.commit(() => this.handle(ws, msg))
    } catch (error) {
      console.error('处理消息出错', msg.t, error)
      reply = fail('internal_error')
    }
    this.sendTo(ws, reply.ok ? { t: 'ack', id: msg.id } : { t: 'error', id: msg.id, code: reply.code })
    for (const close of this.closing.splice(0)) close()
  }

  override webSocketClose(ws: WebSocket): void {
    this.onDisconnect(ws)
  }

  override webSocketError(ws: WebSocket): void {
    this.onDisconnect(ws)
  }

  private onDisconnect(ws: WebSocket): void {
    if (!this.room || this.attachment(ws)?.memberId == null) return
    this.commit(() => this.refreshPresence(ws))
  }

  override async alarm(): Promise<void> {
    this.alarmAt = null
    if (!this.room) return
    const now = Date.now()
    if (this.room.emptyAt !== null && now >= this.room.emptyAt + EMPTY_ROOM_TTL) return this.destroy()
    try {
      this.commit(() => {
        if (this.room!.hostAwayAt !== null && now >= this.room!.hostAwayAt + HOST_AWAY_TTL) this.reassignHost()
        const wake = this.nextWake()
        if (wake !== null && wake <= now) this.runner!.wake()
      })
    } catch (error) {
      // 重试也会走到同一处，不如作废这一局，让房间能继续用
      console.error('对局唤醒出错，作废', error)
      this.commit(() => this.voidMatch())
    }
  }

  // ---- 消息处理，全部在 commit 里执行 ----

  private handle(ws: WebSocket, msg: ClientMessage): Reply {
    if (msg.t === 'hello') return this.hello(ws, msg.v, msg.nickname)
    const member = this.members.find((m) => m.id === this.attachment(ws)?.memberId)
    if (!member) return fail('hello_first')
    if (msg.t === 'game.act') return this.gameMessage(member, msg, msg.id)
    return this.roomCommand(member, msg)
  }

  private hello(ws: WebSocket, version: number, rawNickname: string): Reply {
    const reject = (code: string, closeCode: number) => {
      this.closing.push(() => ws.close(closeCode, code))
      return fail(code)
    }
    if (version !== PROTOCOL_VERSION) return reject('client_outdated', CLOSE.outdated)

    const room = this.room!
    const { playerId } = this.attachment(ws)!
    const nickname = cleanNickname(rawNickname)
    let member = this.members.find((m) => m.playerId === playerId)
    if (member?.kicked) return reject('kicked', CLOSE.forbidden)
    if (!member) {
      if (room.locked) return reject('room_locked', CLOSE.forbidden)
      member = {
        id: Math.max(0, ...this.members.map((m) => m.id)) + 1,
        playerId,
        nickname,
        seat: room.phase === 'waiting' ? this.takeSeat() : null,
        ready: false,
        kicked: false,
      }
      this.members.push(member)
      this.store.saveMember(member)
    } else if (member.nickname !== nickname) {
      this.updateMember(member, { nickname })
    }

    ws.serializeAttachment({ playerId, memberId: member.id } satisfies Attachment)
    if (room.hostId === null) this.updateRoom({ hostId: member.id })
    this.refreshPresence()
    this.roomChanged = true
    if (this.runner) {
      const payload = this.runner.snapshot(this.viewerOf(member.id))
      const matchId = this.match!.id
      this.outbox.push(() => this.sendTo(ws, { ...payload, matchId, serverNow: Date.now() }))
    }
    return OK
  }

  private gameMessage(member: Member, msg: GameCommand, id: string): Reply {
    const { match, runner } = this
    if (!match || !runner || match.id !== msg.matchId) return fail('match_gone')
    const seat = this.viewerOf(member.id)
    if (seat === 'spectator') return fail('not_playing')
    const acks = match.acks[seat]!
    if (acks.includes(id)) return OK
    if (this.room!.phase !== 'playing') return fail('game_over')
    const reply = runner.message(seat, msg)
    if (reply.ok) {
      acks.push(id)
      if (acks.length > ACKS_PER_SEAT) acks.shift()
      this.matchDirty = true
    }
    return reply
  }

  private roomCommand(member: Member, msg: RoomCommand): Reply {
    const room = this.room!
    const waiting = room.phase === 'waiting'
    switch (msg.t) {
      case 'room.sit': {
        if (!waiting) return fail('not_waiting')
        if (member.seat !== null) return OK
        const seat = this.takeSeat()
        if (seat === null) return fail('no_seat')
        this.updateMember(member, { seat, ready: false })
        return OK
      }
      case 'room.stand':
        if (!waiting) return fail('not_waiting')
        this.updateMember(member, { seat: null, ready: false })
        return OK
      case 'room.ready':
        if (!waiting) return fail('not_waiting')
        if (member.seat === null) return fail('not_seated')
        this.updateMember(member, { ready: msg.ready })
        return OK
      case 'room.leave':
        this.removeMember(member)
        return OK
    }

    if (room.hostId !== member.id) return fail('host_only')
    switch (msg.t) {
      case 'room.lock':
        this.updateRoom({ locked: msg.locked })
        return OK
      case 'room.kick': {
        const target = this.members.find((m) => m.id === msg.memberId && !m.kicked)
        if (!target || target.id === member.id) return fail('no_member')
        this.removeMember(target, true)
        return OK
      }
      case 'room.configure':
        return this.configure(msg)
      case 'room.start':
        return this.startMatch()
      case 'room.again':
        if (room.phase !== 'finished') return fail('not_finished')
        this.endMatch()
        return OK
    }
  }

  private configure(msg: Extract<RoomCommand, { t: 'room.configure' }>): Reply {
    const room = this.room!
    if (msg.gameId !== undefined || msg.options !== undefined) {
      if (room.phase !== 'waiting') return fail('not_waiting')
      const gameId = msg.gameId ?? room.gameId
      const meta = this.game(gameId)
      if (!meta) return fail('no_game')
      const base = gameId === room.gameId ? room.options : {}
      this.updateRoom({ gameId, options: this.parseOptions(gameId, { ...base, ...msg.options }) })
      // 规则变了要重新准备；新游戏座位更少时，多出来的人站起来
      for (const m of this.members) {
        const seat = m.seat !== null && m.seat >= meta.seats.max ? null : m.seat
        if (m.ready || seat !== m.seat) this.updateMember(m, { ready: false, seat })
      }
    }
    if (msg.listed !== undefined) this.updateRoom({ listed: msg.listed })
    return OK
  }

  // ---- 对局 ----

  private startMatch(): Reply {
    const room = this.room!
    if (room.phase !== 'waiting') return fail('not_waiting')
    const meta = this.game(room.gameId)!
    const seated = this.members.filter((m) => m.seat !== null).sort((a, b) => a.seat! - b.seat!)
    if (seated.length < meta.seats.min) return fail('need_players')
    if (seated.some((m) => (m.id !== room.hostId && !m.ready) || !this.isOnline(m.id))) return fail('not_ready')

    this.match = {
      id: crypto.randomUUID(),
      gameId: room.gameId,
      // 房间可能是更新之前建的，存下来的选项会缺少后来新加的开关
      options: this.parseOptions(room.gameId, room.options),
      players: seated.map((m) => ({ memberId: m.id, nickname: m.nickname, left: false })),
      result: null,
      acks: seated.map(() => []),
      data: null,
    }
    this.matchDirty = true
    this.updateRoom({ phase: 'playing', notice: null })
    this.runner = this.createRunner(this.match)
    this.runner.start()
    return OK
  }

  private endMatch(notice: RoomRecord['notice'] = null): void {
    this.runner?.stop()
    this.runner = null
    this.match = null
    this.matchDirty = false
    this.store.deleteMatch()
    this.updateRoom({ phase: 'waiting', notice })
    for (const m of this.members) if (m.ready) this.updateMember(m, { ready: false })
  }

  private voidMatch(): void {
    if (this.match) this.endMatch('match_voided')
  }

  private createRunner(match: MatchRecord): MatchRunner {
    const host: MatchHost = {
      seatCount: match.players.length,
      now: () => Date.now(),
      save: (data, log) => {
        match.data = data
        this.matchDirty = true
        if (log !== undefined) this.store.log(match.id, Date.now(), log)
      },
      send: (build) =>
        this.outbox.push(() => {
          const cache = new Map<Viewer, ReturnType<typeof build>>()
          for (const [ws, memberId] of this.connections()) {
            const viewer = this.viewerOf(memberId, match)
            if (!cache.has(viewer)) cache.set(viewer, build(viewer))
            const payload = cache.get(viewer)
            if (payload) this.sendTo(ws, { ...payload, matchId: match.id, serverNow: Date.now() })
          }
        }),
      finish: (outcome) => {
        match.result = outcome
        this.matchDirty = true
        this.updateRoom({ phase: 'finished' })
      },
    }
    const { mode } = this.game(match.gameId)!
    return this.setup().runners[mode]!.create(host, { gameId: match.gameId, options: match.options })
  }

  private nextWake(): number | null {
    return this.room?.phase === 'playing' ? (this.runner?.nextWake() ?? null) : null
  }

  // ---- 成员 ----

  private removeMember(member: Member, kicked = false): void {
    const seat = this.viewerOf(member.id)
    if (seat !== 'spectator') {
      this.match!.players[seat]!.left = true
      this.matchDirty = true
      if (this.room!.phase === 'playing') this.runner!.leave(seat)
    }
    if (kicked) {
      // 保留记录，同一身份不能再进来
      this.updateMember(member, { kicked: true, seat: null, ready: false })
    } else {
      this.members = this.members.filter((m) => m !== member)
      this.store.deleteMember(member.id)
      this.roomChanged = true
    }
    const sockets = [...this.connections()].filter(([, id]) => id === member.id).map(([ws]) => ws)
    for (const ws of sockets) ws.serializeAttachment({ playerId: member.playerId, memberId: null } satisfies Attachment)
    this.closing.push(() => sockets.forEach((ws) => void ws.close(CLOSE.forbidden, kicked ? 'kicked' : 'left')))
    if (this.room!.hostId === member.id) this.reassignHost()
    this.refreshPresence()
  }

  /** 交给最早进房的在线玩家；没人在线就先空着，等下一个进来的人 */
  private reassignHost(): void {
    const next = this.members.find((m) => !m.kicked && m.id !== this.room!.hostId && this.isOnline(m.id))
    const current = this.members.find((m) => !m.kicked && m.id === this.room!.hostId)
    this.updateRoom({ hostId: next?.id ?? current?.id ?? null, hostAwayAt: null })
  }

  /** 连接增减后，更新“全员离线”和“房主离线”的起点 */
  private refreshPresence(closing?: WebSocket): void {
    const room = this.room!
    const now = Date.now()
    const online = new Set([...this.connections(closing)].map(([, id]) => id))
    const emptyAt = online.size === 0 ? (room.emptyAt ?? now) : null
    const hostAway = room.hostId !== null && !online.has(room.hostId) && online.size > 0
    const hostAwayAt = hostAway ? (room.hostAwayAt ?? now) : null
    if (emptyAt !== room.emptyAt || hostAwayAt !== room.hostAwayAt) this.updateRoom({ emptyAt, hostAwayAt })
    this.roomChanged = true
  }

  /** 找一个空座位；坐满时，让离线的人让出来。只在等待中使用。 */
  private takeSeat(): Seat | null {
    const taken = new Set(this.members.map((m) => m.seat))
    const { max } = this.game(this.room!.gameId)!.seats
    for (let seat = 0; seat < max; seat++) if (!taken.has(seat)) return seat
    const away = this.members.find((m) => m.seat !== null && !this.isOnline(m.id))
    if (!away) return null
    const { seat } = away
    this.updateMember(away, { seat: null, ready: false })
    return seat
  }

  private viewerOf(memberId: number, match = this.match): Viewer {
    const seat = match?.players.findIndex((p) => p.memberId === memberId && !p.left) ?? -1
    return seat >= 0 ? seat : 'spectator'
  }

  private attachment(ws: WebSocket): Attachment | null {
    return ws.deserializeAttachment() as Attachment | null
  }

  /** 已经 hello 过的连接 */
  private *connections(except?: WebSocket): Generator<[WebSocket, number]> {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== WebSocket.OPEN) continue
      const id = this.attachment(ws)?.memberId
      if (id != null) yield [ws, id]
    }
  }

  private isOnline(memberId: number): boolean {
    return [...this.connections()].some(([, id]) => id === memberId)
  }

  // ---- 存档、广播、计时 ----

  private updateRoom(patch: Partial<RoomRecord>): void {
    Object.assign(this.room!, patch)
    this.roomDirty = true
    this.roomChanged = true
  }

  private updateMember(member: Member, patch: Partial<Member>): void {
    Object.assign(member, patch)
    this.store.saveMember(member)
    this.roomChanged = true
  }

  /** 先保存，后发送。出错就回滚，并丢掉内存里改了一半的状态。 */
  private commit<T>(work: () => T): T {
    this.outbox = []
    this.roomDirty = this.matchDirty = this.roomChanged = false
    let result: T
    try {
      result = this.ctx.storage.transactionSync(() => {
        const value = work()
        if (this.roomDirty) this.store.saveRoom(this.room!)
        if (this.matchDirty && this.match) this.store.saveMatch(this.match)
        return value
      })
    } catch (error) {
      this.outbox = []
      this.closing = []
      this.load()
      throw error
    }
    const queued = this.outbox
    this.outbox = []
    if (this.roomChanged) this.broadcastRoom()
    for (const send of queued) send()
    this.syncAlarm()
    return result
  }

  private load(): void {
    this.runner?.stop()
    this.room = this.match = this.runner = null
    this.members = []
    if (!this.store.exists()) return
    this.room = this.store.loadRoom()
    this.members = this.store.loadMembers()
    this.match = this.store.loadMatch()
    if (!this.room || !this.match) return
    // 游戏下架、存档版本不符或运行器放弃恢复，都让这局作废
    const runner = this.game(this.match.gameId) ? this.createRunner(this.match) : null
    if (runner?.resume(this.match.data)) this.runner = runner
    else this.commit(() => this.voidMatch())
  }

  private broadcastRoom(): void {
    const room = this.room!
    const online = new Set([...this.connections()].map(([, id]) => id))
    const members = this.members.filter((m) => !m.kicked)
    const base: Omit<RoomView, 'you'> = {
      phase: room.phase,
      gameId: room.gameId,
      options: room.options,
      locked: room.locked,
      listed: room.listed,
      hostId: room.hostId,
      members: members.map((m) => ({
        id: m.id,
        nickname: m.nickname,
        seat: m.seat,
        ready: m.ready,
        online: online.has(m.id),
      })),
      match: this.match && {
        id: this.match.id,
        seats: this.match.players.map((p) => ({ nickname: p.nickname, online: online.has(p.memberId), left: p.left })),
        result: this.match.result,
      },
      notice: room.notice,
    }
    for (const [ws, memberId] of this.connections()) {
      const viewer = this.viewerOf(memberId)
      const you = { memberId, matchSeat: viewer === 'spectator' ? null : viewer }
      this.sendTo(ws, { t: 'room.state', room: { ...base, you }, serverNow: Date.now() })
    }
    // 大厅只是目录，推送失败不影响房间
    const summary = { gameId: room.gameId, phase: room.phase, players: online.size, listed: room.listed }
    const key = JSON.stringify(summary)
    if (key === this.lastSummary) return
    this.lastSummary = key
    this.ctx.waitUntil(
      this.lobby()
        .update(room.roomId, summary)
        .catch((error: unknown) => console.warn('推送大厅失败', error)),
    )
  }

  /** 一个 DO 只有一个 alarm。更晚的时间不用改，等它触发后会重新计算，少写一次。 */
  private syncAlarm(): void {
    if (!this.room) return
    const times = [this.nextWake()]
    if (this.room.emptyAt !== null) times.push(this.room.emptyAt + EMPTY_ROOM_TTL)
    if (this.room.hostAwayAt !== null) times.push(this.room.hostAwayAt + HOST_AWAY_TTL)
    const next = Math.min(...times.filter((t) => t !== null))
    if (next === Infinity || (this.alarmAt !== null && this.alarmAt <= next)) return
    this.alarmAt = next
    void this.ctx.storage.setAlarm(next)
  }

  private async destroy(): Promise<void> {
    const { roomId } = this.room!
    this.runner?.stop()
    this.room = this.match = this.runner = null
    this.members = []
    this.alarmAt = null
    for (const ws of this.ctx.getWebSockets()) ws.close(CLOSE.gone, 'room_closed')
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    await this.lobby().remove(roomId)
  }

  private sendTo(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }

  /** 令牌桶限流；只在内存里，休眠后重新计 */
  private takeToken(ws: WebSocket): boolean {
    const rate = Math.max(ROOM_MESSAGES_PER_SECOND, this.runner?.limits.messagesPerSecond ?? 0)
    const now = Date.now()
    const bucket = this.buckets.get(ws) ?? { tokens: rate * 2, at: now, violations: 0 }
    bucket.tokens = Math.min(rate * 2, bucket.tokens + ((now - bucket.at) / 1000) * rate)
    bucket.at = now
    this.buckets.set(ws, bucket)
    if (bucket.tokens >= 1) {
      bucket.tokens--
      return true
    }
    if (++bucket.violations > MAX_VIOLATIONS) ws.close(CLOSE.tooMuch, 'rate_limited')
    else this.sendTo(ws, { t: 'error', id: null, code: 'rate_limited' })
    return false
  }

  private game(gameId: string): GameMeta | undefined {
    const { games } = this.setup()
    return Object.hasOwn(games, gameId) ? games[gameId] : undefined
  }

  private parseOptions(gameId: string, raw: unknown): Record<string, unknown> {
    return this.setup().runners[this.game(gameId)!.mode]!.parseOptions(gameId, raw)
  }

  private lobby() {
    return exports.LobbyDO.getByName('main')
  }
}
