import type { Outcome, Seat, Viewer } from '../../engine/types.ts'
import type { GameCommand, GamePayload } from '../../protocol/messages.ts'

export type Reply = { ok: true } | { ok: false; code: string }

/**
 * 一局对局的运行器。房间外壳只通过这份接口和对局打交道。
 *
 * 外壳保证：
 * - 每次调用都在一个存储事务里，send 的内容等提交成功后才发出；
 * - 抛出异常时事务回滚，这个实例被丢弃，再从上次的存档恢复；
 * - 每次调用后重新读取 nextWake 并安排唤醒。
 */
export interface MatchRunner {
  /** 每条连接的限流上限 */
  readonly limits: { messagesPerSecond: number }
  start(): void
  /** 从存档恢复；false 表示这局作废 */
  resume(saved: unknown): boolean
  message(seat: Seat, msg: GameCommand): Reply
  /** 永久离开，不是断线 */
  leave(seat: Seat): void
  /** 刚进来或重连的人需要的完整数据 */
  snapshot(viewer: Viewer): GamePayload
  /** 需要在什么时刻被叫醒 */
  nextWake(): number | null
  wake(): void
  /** 清理定时器等资源 */
  stop(): void
}

/** 房间外壳提供给运行器的能力。运行器只认识座位，不知道玩家是谁。 */
export interface MatchHost {
  readonly seatCount: number
  now(): number
  /** 存档，以及可选的一条日志 */
  save(data: unknown, log?: unknown): void
  send(build: (viewer: Viewer) => GamePayload | null): void
  finish(outcome: Outcome): void
}

/** 一种玩法。在 worker/index.ts 里按 mode 登记。 */
export interface RunnerKind {
  /** 把房主传来的选项整理成合法值 */
  parseOptions(gameId: string, raw: unknown): Record<string, unknown>
  create(host: MatchHost, match: { gameId: string; options: unknown }): MatchRunner
}
