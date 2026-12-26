import type { Outcome, Seat, SeatInfo, Viewer } from './types.ts'

/** 由运行器传入，规则里不要自己取随机数。 */
export interface Rng {
  /** [0, maxExclusive) 内的整数 */
  int(maxExclusive: number): number
  shuffle<T>(items: readonly T[]): T[]
}

/** 时间和随机都由运行器传入，规则因此可以重放。 */
export interface Ctx {
  now: number
  rng: Rng
}

export interface Step<S, E> {
  state: S
  events: E[]
}

export type ActResult<S, E> = { ok: true; step: Step<S, E> } | { ok: false; code: string }

/**
 * 回合制（含同时出手）游戏的规则。必须遵守：
 * - 状态能存成 JSON；
 * - 不修改传入的状态，拒绝操作时不消耗随机数；
 * - timeout 之后，要么对局结束，要么 deadline 往后移；
 * - view 和 redact 只返回该玩家能看到的内容。
 */
export interface GameRules<S, A, V, O, E, PE = E> {
  id: string
  /** 状态结构变了就加 1，进行中的旧对局会作废 */
  stateVersion: number
  seats: { min: number; max: number }

  /** 不信任输入；缺失或非法的字段用默认值 */
  parseOptions(raw: unknown): O
  parseAction(raw: unknown): A | null

  setup(input: { seatCount: number; options: O }, ctx: Ctx): Step<S, E>
  act(state: S, seat: Seat, action: A, ctx: Ctx): ActResult<S, E>
  /** 玩家永久离开，不是断线 */
  leave(state: S, seat: Seat, ctx: Ctx): Step<S, E>

  /** 下一次超时的时刻；对局结束后返回 null */
  deadline(state: S): number | null
  timeout(state: S, ctx: Ctx): Step<S, E>

  view(state: S, viewer: Viewer): V
  redact(event: E, viewer: Viewer): PE | null
  /** 非空即结束 */
  outcome(state: S): Outcome | null

  /** 只拿得到 view，不能作弊 */
  bot?(view: V, rng: Rng): A | null
}

// 注册表里放着各种游戏，具体类型在这里擦除
// biome-ignore lint/suspicious/noExplicitAny: 注册表里各游戏的类型不同，只能在这里擦除
export type AnyGameRules = GameRules<any, any, any, any, any, any>

/** 回合制牌桌组件的属性。 */
export interface BoardProps<V, A, PE> {
  view: V
  /** 本次更新带来的事件，只用来播动画；重连后为空 */
  events: PE[]
  seats: SeatInfo[]
  /** null 表示观战 */
  mySeat: Seat | null
  /** 有操作还在等服务器确认 */
  pending: boolean
  /** 校准过的服务器时间，用来画倒计时 */
  serverNow(): number
  act(action: A): void
}
