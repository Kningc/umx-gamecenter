import { createRng } from '../../engine/rng.ts'
import type { Rng } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import { COLORS, type Color, cardOf, DECK, type Face } from './cards.ts'
import { unoMeta } from './meta.ts'
import { parseOptions, type UnoOptions } from './options.ts'
import { unoRules as rules, type UnoAction, type UnoState, type UnoView } from './rules.ts'

// 只给测试用：随机玩家，以及直接摆出局面的工具

/** 会忘喊 UNO、会乱质疑的随机玩家 */
export function randomPlayer(raw: unknown, seat: Seat, rng: Rng): UnoAction | null {
  const view = raw as UnoView
  const color = COLORS[rng.int(4)]!
  if (view.exposed === seat && rng.int(2) === 0) return { type: 'uno' }
  if (view.exposed !== null && rng.int(3) === 0) return { type: 'catch' }
  if (view.turn !== seat) return rng.int(20) === 0 ? { type: 'draw' } : null
  switch (view.phase.kind) {
    case 'color':
      return { type: 'color', color }
    case 'penalty': {
      const card = view.playable[rng.int(Math.max(1, view.playable.length))]
      if (card !== undefined && rng.int(4) > 0) return { type: 'play', card, color, uno: rng.int(2) === 0 }
      return { type: view.phase.canChallenge && rng.int(2) === 0 ? 'challenge' : 'accept' }
    }
    case 'roundOver':
      return null
    default: {
      const card = view.playable[rng.int(Math.max(1, view.playable.length))]
      if (card !== undefined && rng.int(8) > 0) return { type: 'play', card, color, uno: rng.int(2) === 0 }
      return { type: view.phase.kind === 'drawn' ? 'pass' : 'draw' }
    }
  }
}

/** 把 viewer 看不到的牌打乱重发，张数不变；顺便翻转只有服务器知道的 guilty */
export function hiddenVariants(state: UnoState, viewer: Viewer): UnoState[] {
  const pool = [...state.hands.flatMap((hand, seat) => (seat === viewer ? [] : hand)), ...state.drawPile].reverse()
  const hands = state.hands.map((hand, seat) => (seat === viewer ? hand : pool.splice(0, hand.length)))
  let phase = state.phase
  if (phase.kind === 'penalty' && phase.guilty !== null) phase = { ...phase, guilty: !phase.guilty }
  if (phase.kind === 'drawn' && state.turn !== viewer) phase = { ...phase, card: hands[state.turn]![0]! }
  return [{ ...state, hands, drawPile: pool, phase }]
}

export function invariant(raw: unknown): void {
  const s = raw as UnoState
  const all = [...s.drawPile, ...s.discard, ...s.hands.flat()]
  // 每一步都要跑，合成一次比较，比逐条 expect 快得多
  const broken = [
    (all.length !== 108 || new Set(all).size !== 108) && '牌少了、多了或重复',
    !s.result && s.left[s.turn] && '轮到了已经离开的人',
    !s.result && (s.color === null) !== (s.phase.kind === 'color') && '颜色和阶段对不上',
    s.exposed !== null && s.options.unoPenalty === 0 && '约定了不用喊，却有人可以抓',
    s.phase.kind === 'penalty' && s.phase.count < 2 && '罚牌的张数不对',
    s.exposed !== null && s.hands[s.exposed]!.length !== 1 && '可抓的人不止剩一张',
    s.phase.kind !== 'roundOver' && s.hands.some((h, seat) => !s.left[seat] && h.length === 0) && '出完牌却没有结束',
  ].filter(Boolean)
  if (broken.length > 0) throw new Error(broken.join('；'))
}

// ---- 随机的村规组合 ----

export const houseRules = unoMeta.options.filter((option) => option.group)

/** 每一项都随机选一个值。种子固定，所以每次测的是同一批组合 */
export function randomCombos(count: number): Record<string, unknown>[] {
  const rng = createRng([21, 22, 23, 24])
  return Array.from({ length: count }, () =>
    Object.fromEntries(houseRules.map((o) => [o.key, o.choices[rng.int(o.choices.length)]!.value])),
  )
}

// ---- 直接摆出局面 ----

export const T0 = 1_000_000
export const ctx = (now = T0) => ({ now, rng: createRng([1, 2, 3, 4]) })

/** 'r5' 红 5，'gS' 绿跳过，'bR' 蓝反转，'y+2'，'W' 万能，'W4' 万能 +4 */
export function parseCard(code: string): { color: Color | null; face: Face } {
  if (code === 'W') return { color: null, face: { kind: 'wild' } }
  if (code === 'W4') return { color: null, face: { kind: 'wild4' } }
  const color = COLORS.find((c) => c[0] === code[0])!
  const rest = code.slice(1)
  if (rest === 'S') return { color, face: { kind: 'skip' } }
  if (rest === 'R') return { color, face: { kind: 'reverse' } }
  if (rest === '+2') return { color, face: { kind: 'draw2' } }
  return { color, face: { kind: 'number', value: Number(rest) } }
}

/** 从 108 张里取出指定的牌，剩下的作为牌堆 */
export function table(
  setup: { hands: string[]; top: string; draw?: string; options?: Partial<UnoOptions> } & Partial<
    Omit<UnoState, 'hands' | 'options'>
  >,
): UnoState {
  const rest = DECK.map((card) => card.id)
  const take = (code: string): number => {
    const want = JSON.stringify(parseCard(code))
    const at = rest.findIndex((id) => JSON.stringify({ color: cardOf(id).color, face: cardOf(id).face }) === want)
    if (at < 0) throw new Error(`没有更多的 ${code}`)
    return rest.splice(at, 1)[0]!
  }
  const { hands: handCodes, top, draw, options, ...override } = setup
  const hands = handCodes.map((codes) => codes.split(' ').filter(Boolean).map(take))
  const discard = [take(top)]
  const next = (draw ?? '').split(' ').filter(Boolean).map(take)
  const seats = hands.length
  return {
    options: { ...parseOptions({}), ...options },
    round: 1,
    dealer: seats - 1,
    scores: Array(seats).fill(0),
    hands,
    left: Array(seats).fill(false),
    // draw 里写在前面的先摸到
    drawPile: [...rest, ...next.reverse()],
    discard,
    color: cardOf(discard[0]!).color,
    direction: 1,
    turn: 0,
    phase: { kind: 'turn' },
    exposed: null,
    stuckTurns: 0,
    idleTimeouts: 0,
    misses: Array(seats).fill(0),
    deadline: T0 + 30_000,
    result: null,
    ...override,
  }
}

/** 找出手里的某张牌 */
export function held(state: UnoState, seat: Seat, code: string): number {
  const want = JSON.stringify(parseCard(code))
  const id = state.hands[seat]!.find((i) => JSON.stringify({ color: cardOf(i).color, face: cardOf(i).face }) === want)
  if (id === undefined) throw new Error(`座位 ${seat} 没有 ${code}`)
  return id
}

export function act(state: UnoState, seat: Seat, action: UnoAction, now = T0) {
  const result = rules.act(state, seat, action, ctx(now))
  if (!result.ok) throw new Error(result.code)
  return result.step
}
export function play(
  state: UnoState,
  seat: Seat,
  code: string,
  extra: { color?: Color; uno?: boolean } = {},
): UnoState {
  return act(state, seat, { type: 'play', card: held(state, seat, code), ...extra }).state
}
export function errorOf(state: UnoState, seat: Seat, action: UnoAction): string | null {
  const result = rules.act(state, seat, action, ctx())
  return result.ok ? null : result.code
}
export const counts = (state: UnoState) => state.hands.map((hand) => hand.length)
