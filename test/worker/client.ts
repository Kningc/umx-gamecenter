import { expect, vi } from 'vitest'
import { PROTOCOL_VERSION, type RoomView, type ServerMessage } from '../../src/protocol/messages.ts'

type Send = { t: string; [key: string]: unknown }
type GameState = Extract<ServerMessage, { t: 'game.state' }>
let nextId = 0

/** 测试用的浏览器端，直接连到 DO 或 Worker。 */
export class TestClient {
  readonly messages: ServerMessage[] = []
  closed: { code: number; reason: string } | null = null
  readonly ws: WebSocket

  constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (e) => {
      this.messages.push(JSON.parse(e.data as string))
    })
    ws.addEventListener('close', (e) => {
      this.closed = { code: e.code, reason: e.reason }
    })
    ws.accept()
  }

  static async open(target: { fetch: (r: Request) => Promise<Response> }, playerId: string): Promise<TestClient> {
    const response = await target.fetch(
      new Request('https://game.test/ws', {
        headers: { Upgrade: 'websocket', 'X-Player-Id': playerId, 'X-Room-Id': 'x' },
      }),
    )
    expect(response.status).toBe(101)
    return new TestClient(response.webSocket!)
  }

  static async join(target: { fetch: (r: Request) => Promise<Response> }, playerId: string, nickname = playerId) {
    const client = await TestClient.open(target, playerId)
    await client.ok({ t: 'hello', v: PROTOCOL_VERSION, nickname })
    return client
  }

  /** 发送并等到回复，返回错误码；成功返回 null */
  async send(msg: Send, id = `m${++nextId}`): Promise<string | null> {
    const from = this.messages.length
    this.ws.send(JSON.stringify({ id, ...msg }))
    const reply = await this.until((m) => (m.t === 'ack' || m.t === 'error') && m.id === id, from)
    return reply.t === 'error' ? reply.code : null
  }

  async ok(msg: Send, id?: string): Promise<void> {
    expect(await this.send(msg, id)).toBeNull()
  }

  async until(test: (m: ServerMessage) => boolean, from = 0): Promise<ServerMessage> {
    return vi.waitFor(
      () => {
        const found = this.messages.slice(from).find(test)
        if (!found) throw new Error('没等到消息')
        return found
      },
      { timeout: 2000, interval: 5 },
    )
  }

  async untilClosed(): Promise<{ code: number; reason: string }> {
    return vi.waitFor(() => {
      if (!this.closed) throw new Error('连接没有关闭')
      return this.closed
    })
  }

  async untilRoom(test: (room: RoomView) => boolean): Promise<RoomView> {
    return vi.waitFor(() => {
      const room = this.room
      if (!test(room)) throw new Error(`房间状态不符：${JSON.stringify(room)}`)
      return room
    })
  }

  get room(): RoomView {
    const last = this.messages.findLast((m) => m.t === 'room.state')
    if (!last) throw new Error('还没有房间状态')
    return last.room
  }

  get game(): GameState {
    const last = this.messages.findLast((m) => m.t === 'game.state')
    if (!last) throw new Error('还没有对局状态')
    return last
  }

  act(action: unknown, id?: string): Promise<string | null> {
    return this.send({ t: 'game.act', matchId: this.room.match!.id, action }, id)
  }
}
