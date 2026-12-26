import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOSE, type RoomView } from '../../protocol/messages.ts'
import { RoomConnection } from './room-connection.ts'

/** 假的 WebSocket，可以模拟“连接没断，但什么都收不到”。 */
class FakeSocket {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  /** 新连接会不会成功；false 表示一直停在连接中 */
  static reachable = true
  readyState = 0
  dead = false
  sent: { t?: string; id?: string }[] = []
  pings = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null

  constructor() {
    FakeSocket.all.push(this)
    if (FakeSocket.reachable)
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()
      }, 10)
  }
  send(data: string) {
    if (data === 'ping') {
      this.pings++
      if (!this.dead) setTimeout(() => this.onmessage?.({ data: 'pong' }), 10)
      return
    }
    const msg = JSON.parse(data) as { t: string; id: string }
    this.sent.push(msg)
    if (this.dead) return
    if (msg.t === 'hello')
      this.reply(
        { t: 'room.state', room: room('playing'), serverNow: Date.now() },
        { t: 'game.state', matchId: 'm', rev: 1, view: {}, events: [], serverNow: Date.now() },
      )
    this.reply({ t: 'ack', id: msg.id })
  }
  reply(...messages: object[]) {
    for (const m of messages) setTimeout(() => this.dead || this.onmessage?.({ data: JSON.stringify(m) }), 10)
  }
  /** 网络断了的时候，浏览器迟迟不会触发 close 事件 */
  close() {
    this.readyState = 2
  }
  static get last() {
    return FakeSocket.all.at(-1)!
  }
}

const room = (phase: RoomView['phase']) =>
  ({
    phase,
    match: phase === 'waiting' ? null : { id: 'm' },
    you: { memberId: 1, matchSeat: 0 },
  }) as unknown as RoomView

let connection: RoomConnection
beforeEach(async () => {
  vi.useFakeTimers()
  FakeSocket.all = []
  FakeSocket.reachable = true
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('location', { origin: 'https://game.test' })
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' })
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  connection = new RoomConnection('room', '甲')
  connection.start()
  await vi.advanceTimersByTimeAsync(100)
  expect(connection.getState()).toMatchObject({ status: 'open', pending: false })
})
afterEach(() => {
  connection.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('网络卡住时', () => {
  it('操作 5 秒内没有回应就换新连接，并用同一个 id 重发', async () => {
    const first = FakeSocket.last
    first.dead = true
    connection.act({ pick: 'rock' })
    const { id } = first.sent.at(-1)!
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeSocket.all).toHaveLength(2)
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ t: 'game.act', id })
    expect(connection.getState()).toMatchObject({ status: 'open', pending: false })
  })

  it('对局中即使没有操作，也能在 10 秒内发现', async () => {
    FakeSocket.last.dead = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(FakeSocket.all).toHaveLength(2)
    expect(connection.getState().status).toBe('open')
  })

  it('新连接一直连不上时会放弃并重试，不会永远停在连接中', async () => {
    FakeSocket.reachable = false
    FakeSocket.last.dead = true
    await vi.advanceTimersByTimeAsync(45_000)
    expect(FakeSocket.all.length).toBeGreaterThanOrEqual(3)
    expect(connection.getState().status).toBe('connecting')
    FakeSocket.reachable = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(connection.getState().status).toBe('open')
  })

  it('等待稍久时提示网络慢，恢复后提示消失', async () => {
    const socket = FakeSocket.last
    socket.dead = true
    connection.act({ pick: 'rock' })
    expect(connection.getState().slow).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(connection.getState().slow).toBe(true)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(connection.getState().slow).toBe(false)
  })
})

it('网络正常时不会误判：长时间挂着只有一条连接', async () => {
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(FakeSocket.all).toHaveLength(1)
})

it('等待中心跳放慢，省额度', async () => {
  const socket = FakeSocket.last
  socket.reply({ t: 'room.state', room: room('waiting'), serverNow: Date.now() })
  await vi.advanceTimersByTimeAsync(100)
  const before = socket.pings
  await vi.advanceTimersByTimeAsync(60_000)
  expect(socket.pings - before).toBeLessThanOrEqual(3)
})

it('被移出或房间关闭后不再重连', async () => {
  FakeSocket.last.onclose?.({ code: CLOSE.forbidden, reason: 'kicked' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(FakeSocket.all).toHaveLength(1)
  expect(connection.getState()).toMatchObject({ status: 'closed', fatal: 'kicked' })
})
