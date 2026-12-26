import {
  CLOSE,
  PROTOCOL_VERSION,
  type GameCommand,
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
  /** 不会再重连的原因 */
  fatal: string | null
  /** 最近一次操作失败的原因 */
  error: { code: string; at: number } | null
}

const PING_EVERY = 25_000
const PONG_WITHIN = 8_000
const MAX_RETRY = 15_000
const FATAL: number[] = [CLOSE.forbidden, CLOSE.gone, CLOSE.outdated]

/** 一个房间的连接：自动重连、校准时钟、重发没确认的对局操作。 */
export class RoomConnection {
  private state: ConnectionState = { status: 'connecting', room: null, game: null, pending: false, fatal: null, error: null }
  private readonly listeners = new Set<() => void>()
  private readonly url: string
  private readonly nickname: string
  private ws: WebSocket | null = null
  private retries = 0
  private stopped = false
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimer: ReturnType<typeof setTimeout> | undefined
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
    clearTimeout(this.retryTimer)
    clearTimeout(this.pingTimer)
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
    this.post(this.unconfirmed)
  }

  private connect(): void {
    clearTimeout(this.retryTimer)
    const ws = new WebSocket(this.url)
    this.ws = ws
    ws.onopen = () => {
      this.post({ id: 'hello', t: 'hello', v: PROTOCOL_VERSION, nickname: this.nickname })
      this.schedulePing()
    }
    ws.onmessage = (event) => {
      if (this.ws !== ws) return
      this.schedulePing()
      if (event.data !== 'pong') this.receive(JSON.parse(event.data as string) as ServerMessage)
    }
    ws.onclose = (event) => {
      if (this.ws !== ws) return
      this.ws = null
      clearTimeout(this.pingTimer)
      if (this.stopped) return
      if (FATAL.includes(event.code)) return this.set({ status: 'closed', fatal: event.reason || 'room_closed' })
      this.set({ status: 'connecting' })
      this.retryTimer = setTimeout(() => this.connect(), Math.min(MAX_RETRY, 1000 * 2 ** this.retries++))
    }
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
          this.retries = 0
          this.set({ status: 'open' })
          // 断线前没确认的操作用同一个 id 重发，服务器会识别重复
          if (this.unconfirmed) this.post(this.unconfirmed)
          return
        }
        if (msg.id === this.unconfirmed?.id) {
          this.unconfirmed = null
          this.set({ pending: false })
        }
        if (msg.t === 'error') this.set({ error: { code: msg.code, at: Date.now() } })
    }
  }

  /** 一段时间没消息就探一下，没回应说明连接已经断了 */
  private schedulePing(): void {
    clearTimeout(this.pingTimer)
    this.pingTimer = setTimeout(() => this.ping(), PING_EVERY)
  }

  private ping(): void {
    const ws = this.ws
    if (ws?.readyState !== WebSocket.OPEN) return
    ws.send('ping')
    clearTimeout(this.pingTimer)
    this.pingTimer = setTimeout(() => {
      // 网络已断时 close 事件可能很久才来，直接当作断开处理
      ws.close()
      ws.onclose?.(new CloseEvent('close', { code: 1006 }))
    }, PONG_WITHIN)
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
    this.listeners.forEach((listener) => listener())
  }
}
