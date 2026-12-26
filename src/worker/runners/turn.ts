import { createRng, randomSeed, type RngState, type StatefulRng } from '../../engine/rng.ts'
import type { AnyGameRules, Step } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import type { GameCommand, GamePayload } from '../../protocol/messages.ts'
import type { MatchHost, MatchRunner, Reply, RunnerKind } from './types.ts'

interface Saved {
  version: number
  rev: number
  rng: RngState
  state: unknown
}

/** 一次唤醒最多补几个超时，防止规则写错时死循环 */
const MAX_CATCH_UP = 100

class TurnRunner implements MatchRunner {
  readonly limits = { messagesPerSecond: 10 }
  private readonly host: MatchHost
  private readonly rules: AnyGameRules
  private readonly options: unknown
  private state: unknown
  private rng!: StatefulRng
  private rev = 0

  constructor(host: MatchHost, rules: AnyGameRules, options: unknown) {
    this.host = host
    this.rules = rules
    this.options = options
  }

  start(): void {
    const seed = randomSeed()
    this.rng = createRng(seed)
    const { seatCount } = this.host
    const step = this.rules.setup({ seatCount, options: this.options }, this.ctx())
    // 有了种子、选项和后面的每一步，就能完整重放
    this.commit(step, { kind: 'start', version: this.rules.stateVersion, seed, seatCount, options: this.options })
  }

  resume(saved: unknown): boolean {
    const data = saved as Saved | null
    if (data?.version !== this.rules.stateVersion) return false
    this.state = data.state
    this.rng = createRng(data.rng)
    this.rev = data.rev
    return true
  }

  message(seat: Seat, msg: GameCommand): Reply {
    // 唤醒可能晚到，先把已经到点的超时处理掉
    this.catchUp()
    if (this.rules.outcome(this.state)) return { ok: false, code: 'game_over' }
    const action = this.rules.parseAction(msg.action)
    if (action === null) return { ok: false, code: 'bad_action' }
    const result = this.rules.act(this.state, seat, action, this.ctx())
    if (!result.ok) return result
    this.commit(result.step, { kind: 'act', seat, action })
    return { ok: true }
  }

  leave(seat: Seat): void {
    if (this.rules.outcome(this.state)) return
    this.commit(this.rules.leave(this.state, seat, this.ctx()), { kind: 'leave', seat })
  }

  snapshot(viewer: Viewer): GamePayload {
    return { t: 'game.state', rev: this.rev, view: this.rules.view(this.state, viewer), events: [] }
  }

  nextWake(): number | null {
    return this.rules.deadline(this.state)
  }

  wake(): void {
    this.catchUp()
  }

  stop(): void {}

  private ctx() {
    return { now: this.host.now(), rng: this.rng }
  }

  private catchUp(): void {
    for (let i = 0; i < MAX_CATCH_UP; i++) {
      const deadline = this.rules.deadline(this.state)
      if (deadline === null || deadline > this.host.now()) return
      this.commit(this.rules.timeout(this.state, this.ctx()), { kind: 'timeout' })
    }
    throw new Error(`${this.rules.id}：连续 ${MAX_CATCH_UP} 次超时没有进展`)
  }

  private commit(step: Step<unknown, unknown>, log: Record<string, unknown>): void {
    this.state = step.state
    this.rev++
    const { state, rev, rules } = this
    const saved: Saved = { version: rules.stateVersion, rev, rng: this.rng.state(), state }
    this.host.save(saved, log)
    this.host.send((viewer) => ({
      t: 'game.state',
      rev,
      view: rules.view(state, viewer),
      events: step.events.map((e) => rules.redact(e, viewer)).filter((e) => e !== null),
    }))
    const outcome = rules.outcome(state)
    if (outcome) this.host.finish(outcome)
  }
}

export function turnRunnerKind(registry: Readonly<Record<string, AnyGameRules>>): RunnerKind {
  const get = (gameId: string): AnyGameRules => {
    const rules = registry[gameId]
    if (!rules) throw new Error(`没有登记的游戏：${gameId}`)
    return rules
  }
  return {
    parseOptions: (gameId, raw) => get(gameId).parseOptions(raw) as Record<string, unknown>,
    create: (host, match) => new TurnRunner(host, get(match.gameId), match.options),
  }
}
