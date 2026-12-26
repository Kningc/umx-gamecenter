import type { GameMeta } from '../../src/engine/types.ts'
import { RoomShell } from '../../src/worker/room/room-shell.ts'
import type { MatchHost, MatchRunner, RunnerKind } from '../../src/worker/runners/types.ts'

export { default, LobbyDO, RoomDO } from '../../src/worker/index.ts'

const meta = (id: string, min: number, max: number): GameMeta => ({
  id,
  name: id,
  tagline: '',
  mode: 'turn',
  seats: { min, max },
  options: [],
})

/**
 * 假运行器：只会回显和计数，没有任何“轮到谁”的概念。
 * 用它测房间外壳，确认外壳不依赖回合制。
 */
class EchoRunner implements MatchRunner {
  readonly limits = { messagesPerSecond: 30 }
  private saved = { count: 0, left: [] as number[], wakeAt: null as number | null }
  private readonly host: MatchHost
  constructor(host: MatchHost) {
    this.host = host
  }
  start() {
    this.host.save(this.saved)
  }
  resume(saved: unknown) {
    if ((saved as { broken?: boolean }).broken) return false
    this.saved = saved as typeof this.saved
    return true
  }
  message(seat: number, msg: { action: unknown }) {
    const action = msg.action as { do: string; at?: number }
    if (action.do === 'reject') return { ok: false as const, code: 'rejected' }
    this.saved.count++
    if (action.do === 'wake') this.saved.wakeAt = action.at!
    this.host.save(this.saved)
    if (action.do === 'crash') throw new Error('假运行器故意出错')
    this.host.send((viewer) => ({ t: 'game.state', rev: this.saved.count, view: { viewer, from: seat }, events: [] }))
    if (action.do === 'finish') this.host.finish({ winners: [seat] })
    return { ok: true as const }
  }
  leave(seat: number) {
    this.saved.left.push(seat)
    this.host.save(this.saved)
  }
  snapshot(viewer: number | 'spectator') {
    return { t: 'game.state' as const, rev: this.saved.count, view: { viewer, left: this.saved.left }, events: [] }
  }
  nextWake() {
    return this.saved.wakeAt
  }
  wake() {
    if (this.saved.count >= 100) throw new Error('唤醒出错')
    this.saved.wakeAt = null
    this.saved.count += 10
    this.host.save(this.saved)
  }
  stop() {}
}

const echo: RunnerKind = {
  parseOptions: (_gameId, raw) => ({ size: (raw as { size?: unknown }).size === 2 ? 2 : 1 }),
  create: (host) => new EchoRunner(host),
}

export class FakeRoomDO extends RoomShell {
  protected override setup() {
    return {
      games: { big: meta('big', 2, 4), small: meta('small', 1, 2) },
      defaultGameId: 'big',
      runners: { turn: echo },
    }
  }
}
