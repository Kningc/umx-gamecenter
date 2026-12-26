import {
  CLOSE,
  type GameCommand,
  PROTOCOL_VERSION,
  type RoomCommand,
  type RoomView,
  type ServerMessage,
} from '../../protocol/messages.ts'

export interface GameSnapshot {
  matchId: string
  rev: number
  view: unknown
  events: unknown[]
}

export interface ConnectionState {
  status: 'connecting' | 'open' | 'closed'
  room: RoomView | null
  game: GameSnapshot | null
  /** 有对局操作还没得到确认 */
  pending: boolean
  /** 操作等了一阵还没确认，提示玩家网络慢 */
  slow: boolean
  /** 不会再重连的原因 */
  fatal: string | null
  /** 最近一次操作失败的原因 */
  error: { code: string; at: number } | null
}

// 网络卡住时浏览器往往不会通知，只能靠没有回应来判断。
// 对局有回合时限，所以要在几秒内发现；心跳由服务器自动回复，不会唤醒房间。
const PING_EVERY = { playing: 5_000, idle: 25_000 }
const REPLY_WITHIN = 4_000
const SLOW_AFTER = 1_500
/** 从开始连接到进房成功的总时限；跨国线路握手可能要好几秒 */
const CONNECT_WITHIN = 10_000
/** 第一次几乎立刻重连，之后逐渐放慢 */
const RETRY_DELAYS = [200, 1_000, 2_000, 4_000, 8_000, 15_000]
const FATAL: number[] = [CLOSE.forbidden, CLOSE.gone, CLOSE.outdated]

/** 一个房间的连接：自动重连、校准时钟、重发没确认的对局操作。 */
export class RoomConnection {
  private state: ConnectionState = {
    status: 'connecting',
    room: null,
    game: null,
    pending: false,
    slow: false,
    fatal: null,
    error: null,
  }
  private readonly listeners = new Set<() => void>()
  private readonly url: string
  private readonly nickname: string
  private ws: WebSocket | null = null
  private retries = 0
  private stopped = false
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  /** 下一次心跳，或等心跳回应 */
  private pingTimer: ReturnType<typeof setTimeout> | undefined
  private connectTimer: ReturnType<typeof setTimeout> | undefined
  private ackTimer: ReturnType<typeof setTimeout> | undefined
  private slowTimer: ReturnType<typeof setTimeout> | undefined
  private offset: number | null = null
  private unconfirmed: ({ id: string } & GameCommand) | null = null

  constructor(roomId: string, nickname: string) {
    this.url = `${location.origin.replace(/^http/, 'ws')}/api/rooms/${roomId}/ws`
    this.nickname = nickname
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  readonly getState = () => this.state
  readonly serverNow = () => Date.now() + (this.offset ?? 0)

  start(): void {
    this.stopped = false
    document.addEventListener('visibilitychange', this.onWake)
    window.addEventListener('online', this.onWake)
    this.connect()
  }

  stop(): void {
    this.stopped = true
    document.removeEventListener('visibilitychange', this.onWake)
    window.removeEventListener('online', this.onWake)
    this.clearTimers()
    const ws = this.ws
    this.ws = null
    ws?.close()
  }

  send(command: RoomCommand): void {
    this.post({ id: crypto.randomUUID(), ...command })
  }

  act(action: unknown): void {
    const matchId = this.state.game?.matchId
    if (!matchId || this.unconfirmed) return
    this.unconfirmed = { id: crypto.randomUUID(), t: 'game.act', matchId, action }
    this.set({ pending: true })
    this.slowTimer = setTimeout(() => this.set({ slow: true }), SLOW_AFTER)
    this.postUnconfirmed()
  }

  /** 发出还没确认的操作；迟迟没有回应就换一条连接，到时用同一个 id 重发 */
  private postUnconfirmed(): void {
    const ws = this.ws
    if (!this.unconfirmed || !ws) return
    this.post(this.unconfirmed)
    clearTimeout(this.ackTimer)
    this.ackTimer = setTimeout(() => this.drop(ws), REPLY_WITHIN)
  }

  private connect(): void {
    clearTimeout(this.retryTimer)
    const ws = new WebSocket(this.url)
    this.ws = ws
    this.connectTimer = setTimeout(() => this.drop(ws), CONNECT_WITHIN)
    ws.onopen = () => this.post({ id: 'hello', t: 'hello', v: PROTOCOL_VERSION, nickname: this.nickname })
    ws.onmessage = (event) => {
      if (this.ws !== ws) return
      if (event.data !== 'pong') this.receive(JSON.parse(event.data as string) as ServerMessage)
      this.schedulePing()
    }
    ws.onclose = (event) => this.onClose(ws, event.code, event.reason)
  }

  /** 认定连接已经没用。网络断开时 close 事件可能很久才来，所以不等它。 */
  private drop(ws: WebSocket): void {
    ws.close()
    this.onClose(ws, 1006, '')
  }

  private onClose(ws: WebSocket, code: number, reason: string): void {
    if (this.ws !== ws) return
    this.ws = null
    clearTimeout(this.pingTimer)
    clearTimeout(this.connectTimer)
    clearTimeout(this.ackTimer)
    if (this.stopped) return
    if (FATAL.includes(code)) {
      this.clearTimers()
      return this.set({ status: 'closed', fatal: reason || 'room_closed' })
    }
    this.set({ status: 'connecting' })
    const delay = RETRY_DELAYS[Math.min(this.retries++, RETRY_DELAYS.length - 1)]
    this.retryTimer = setTimeout(() => this.connect(), delay)
  }

  private clearTimers(): void {
    for (const timer of [this.retryTimer, this.pingTimer, this.connectTimer, this.ackTimer, this.slowTimer])
      clearTimeout(timer)
  }

  private receive(msg: ServerMessage): void {
    // 延迟只会让差值偏小，所以取见过的最大值
    if ('serverNow' in msg) this.offset = Math.max(this.offset ?? -Infinity, msg.serverNow - Date.now())
    switch (msg.t) {
      case 'room.state': {
        const sameMatch = this.state.game?.matchId === msg.room.match?.id
        return this.set({ room: msg.room, game: sameMatch ? this.state.game : null })
      }
      case 'game.state':
        return this.set({ game: { matchId: msg.matchId, rev: msg.rev, view: msg.view, events: msg.events } })
      case 'ack':
      case 'error':
        if (msg.id === 'hello' && msg.t === 'ack') {
          clearTimeout(this.connectTimer)
          this.retries = 0
          this.set({ status: 'open' })
          // 断线前没确认的操作用同一个 id 重发，服务器会识别重复
          this.postUnconfirmed()
          return
        }
        if (msg.id === this.unconfirmed?.id) {
          this.unconfirmed = null
          clearTimeout(this.ackTimer)
          clearTimeout(this.slowTimer)
          this.set({ pending: false, slow: false })
        }
        if (msg.t === 'error') this.set({ error: { code: msg.code, at: Date.now() } })
    }
  }

  /** 一段时间没消息就探一下，没回应说明连接已经断了 */
  private schedulePing(): void {
    clearTimeout(this.pingTimer)
    const playing = this.state.room?.phase === 'playing'
    this.pingTimer = setTimeout(() => this.ping(), playing ? PING_EVERY.playing : PING_EVERY.idle)
  }

  private ping(): void {
    const ws = this.ws
    if (ws?.readyState !== WebSocket.OPEN) return
    ws.send('ping')
    clearTimeout(this.pingTimer)
    this.pingTimer = setTimeout(() => this.drop(ws), REPLY_WITHIN)
  }

  /** 手机从后台切回来时，马上确认连接还在 */
  private readonly onWake = () => {
    if (document.visibilityState !== 'visible' || this.stopped || this.state.fatal) return
    if (this.ws) this.ping()
    else this.connect()
  }

  private post(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  private set(patch: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
}
