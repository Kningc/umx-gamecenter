import { createRng } from '../../engine/rng.ts'
import type { Rng } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import { COLORS, type Color, cardOf, DARK_COLORS, DECK, type Face, FLIP_DECK, FLIP_START, type Side } from './cards.ts'
import { unoMeta } from './meta.ts'
import { parseOptions, type UnoOptions } from './options.ts'
import { unoRules as rules, type UnoAction, type UnoState, type UnoView } from './rules.ts'

// 只给测试用：随机玩家，以及直接摆出局面的工具

/** 会忘喊 UNO、会乱质疑的随机玩家 */
export function randomPlayer(raw: unknown, seat: Seat, rng: Rng): UnoAction | null {
  const view = raw as UnoView
  const color = (view.side === 'dark' ? DARK_COLORS : COLORS)[rng.int(4)]!
  const uno = rng.int(2) === 0
  if (view.exposed.includes(seat) && rng.int(2) === 0) return { type: 'uno' }
  if (view.exposed.length > 0 && rng.int(3) === 0) return { type: 'catch' }
  // 随便选一个人换，可能选到自己或已经离开的人，那样会被拒绝
  const target = rng.int(view.handCounts.length)
  const swap = (card: number) => (view.swaps[card] === 'must' || (view.swaps[card] && uno) ? { target } : {})
  const [jump] = view.jumpable
  if (jump !== undefined && rng.int(2) === 0) return { type: 'jump', card: jump, color, uno, ...swap(jump) }
  const playSome = (card: number): UnoAction => {
    const run = (view.runs[card] ?? []).filter((id) => id !== card)
    if (run.length > 0 && uno) return { type: 'play', card, more: run, uno }
    const more = (view.partners[card] ?? []).filter(() => rng.int(2) === 0)
    return { type: 'play', card, more, color, uno, ...swap(card) }
  }
  if (view.turn !== seat) return rng.int(20) === 0 ? { type: 'draw' } : null
  switch (view.phase.kind) {
    case 'color':
      return { type: 'color', color }
    case 'penalty': {
      const card = view.playable[rng.int(Math.max(1, view.playable.length))]
      if (card !== undefined && rng.int(4) > 0) return playSome(card)
      return { type: view.phase.canChallenge && rng.int(2) === 0 ? 'challenge' : 'accept' }
    }
    case 'roundOver':
      return null
    default: {
      const card = view.playable[rng.int(Math.max(1, view.playable.length))]
      if (card !== undefined && rng.int(8) > 0) return playSome(card)
      return { type: view.phase.kind === 'drawn' ? 'pass' : 'draw' }
    }
  }
}

/** 把 viewer 看不到的牌打乱重发，张数不变；顺便翻转只有服务器知道的 guilty */
export function hiddenVariants(state: UnoState, viewer: Viewer): UnoState[] {
  if (state.flip) return [flipVariant(state, viewer)]
  // 明牌时只有牌堆是隐藏的
  if (state.options.openHands) return [{ ...state, drawPile: [...state.drawPile].reverse() }]
  const pool = [...state.hands.flatMap((hand, seat) => (seat === viewer ? [] : hand)), ...state.drawPile].reverse()
  const hands = state.hands.map((hand, seat) => (seat === viewer ? hand : pool.splice(0, hand.length)))
  let phase = state.phase
  if (phase.kind === 'penalty' && phase.guilty !== null) phase = { ...phase, guilty: !phase.guilty }
  if (phase.kind === 'drawn' && state.turn !== viewer) phase = { ...phase, card: hands[state.turn]![0]! }
  return [{ ...state, hands, drawPile: pool, phase }]
}

/** 另一面的编号 */
export function backId(state: UnoState, id: number): number {
  const { toDark, toLight } = state.flip!
  return id >= FLIP_START.dark ? toLight[id - FLIP_START.dark]! : toDark[id - FLIP_START.light]!
}

/** 按 [朝上的编号, 另一面的编号] 重新配对，其余不变 */
function rePair(state: UnoState, pairs: [number, number][]): UnoState {
  const flip = structuredClone(state.flip!)
  for (const [a, b] of pairs) {
    const [light, dark] = a < b ? [a, b] : [b, a]
    flip.toDark[light - FLIP_START.light] = dark
    flip.toLight[dark - FLIP_START.dark] = light
  }
  return { ...state, flip }
}

/**
 * 翻转牌组里 viewer 看得到的：自己手牌朝上的一面、别人手牌和牌堆顶的另一面。
 * 其余都打乱：别人手牌和牌堆朝上的一面，自己手牌和牌堆里其他牌的另一面。
 */
function flipVariant(state: UnoState, viewer: Viewer): UnoState {
  const mine = viewer === 'spectator' ? [] : state.hands[viewer]!
  const theirs = state.hands.flatMap((hand, seat) => (seat === viewer ? [] : hand))
  const { openHands } = state.options

  // 换掉朝上的一面，另一面留在原来的位置
  const hidden = [...(openHands ? [] : theirs), ...state.drawPile]
  const swapped = new Map(hidden.map((id, i) => [id, hidden[hidden.length - 1 - i]!]))
  const replace = (ids: number[]) => ids.map((id) => swapped.get(id) ?? id)
  const fronts = rePair(
    { ...state, hands: state.hands.map(replace), drawPile: replace(state.drawPile) },
    hidden.map((id) => [swapped.get(id)!, backId(state, id)]),
  )
  // 自己的牌和牌堆里除了最上面那张，另一面也互换
  const unseen = [...mine, ...fronts.drawPile.slice(0, -1)]
  const backs = unseen.map((id) => backId(fronts, id)).reverse()
  const result = rePair(
    fronts,
    unseen.map((id, i) => [id, backs[i]!]),
  )

  let { phase } = result
  if (phase.kind === 'penalty' && phase.guilty !== null) phase = { ...phase, guilty: !phase.guilty }
  if (phase.kind === 'drawn' && state.turn !== viewer && !openHands)
    phase = { ...phase, card: result.hands[state.turn]![0]! }
  return { ...result, phase }
}

const playing = (s: UnoState, seat: Seat) =>
  !s.left[seat] && !s.knocked[seat] && !s.done.includes(seat) && !s.outs.includes(seat)

export function invariant(raw: unknown): void {
  const s = raw as UnoState
  const over = s.phase.kind === 'roundOver' || s.result !== null
  const all = [...s.drawPile, ...s.discard, ...s.hands.flat()]
  // 每一步都要跑，合成一次比较，比逐条 expect 快得多
  const broken = [
    (all.length !== (s.flip ? 112 : 108) * s.decks || new Set(all).size !== all.length) && '牌少了、多了或重复',
    s.flip && all.some((id) => id >= FLIP_START.dark !== (s.flip!.side === 'dark')) && '有的牌没有翻过来',
    s.flip && all.some((id) => backId(s, backId(s, id)) !== id) && '正反面对不上',
    !s.result && s.phase.kind !== 'roundOver' && !playing(s, s.turn) && '轮到了不在局里的人',
    s.options.mercy > 0 && s.hands.some((h) => h.length >= s.options.mercy) && !over && '该出局的人还在',
    !over && (s.color === null) !== (s.phase.kind === 'color') && '颜色和阶段对不上',
    s.exposed.length > 0 && s.options.unoPenalty === 0 && '约定了不用喊，却有人可以抓',
    s.phase.kind === 'penalty' && s.phase.count < 1 && '罚牌的张数不对',
    s.exposed.some((seat) => s.hands[seat]!.length !== 1) && '可抓的人不止剩一张',
    s.phase.kind !== 'roundOver' &&
      s.hands.some((h, seat) => (h.length === 0) === playing(s, seat)) &&
      '出完牌却没有结束',
  ].filter(Boolean)
  if (broken.length > 0) throw new Error(broken.join('；'))
}

// ---- 随机的村规组合 ----

export const houseRules = unoMeta.options.filter((option) => option.group)

/** 每一项都随机选一个值。种子固定，所以每次测的是同一批组合 */
export function randomCombos(count: number): Record<string, unknown>[] {
  const rng = createRng([41, 42, 43, 44])
  return Array.from({ length: count }, () =>
    Object.fromEntries(houseRules.map((o) => [o.key, o.choices[rng.int(o.choices.length)]!.value])),
  )
}

// ---- 直接摆出局面 ----

export const T0 = 1_000_000
export const ctx = (now = T0) => ({ now, rng: createRng([1, 2, 3, 4]) })

/**
 * 'r5' 红 5，'gS' 绿跳过，'bR' 蓝反转，'y+2'，'W' 万能，'W4' 万能 +4。
 * 翻转牌组：'r+1'，'rF' 翻转，'W2' 万能 +2；反面 'p'、'o'、't'、'v' 是粉橙青紫，'p+5'，'pA' 全员跳过，'WC' 万能抽色
 */
export function parseCard(code: string): { color: Color | null; face: Face } {
  if (code === 'W') return { color: null, face: { kind: 'wild' } }
  if (code === 'W4') return { color: null, face: { kind: 'wild4' } }
  if (code === 'W2') return { color: null, face: { kind: 'wild2' } }
  if (code === 'WC') return { color: null, face: { kind: 'wildColor' } }
  const color = [...COLORS, ...DARK_COLORS].find((c) => c[0] === code[0])!
  const rest = code.slice(1)
  if (rest === 'S') return { color, face: { kind: 'skip' } }
  if (rest === 'R') return { color, face: { kind: 'reverse' } }
  if (rest === '+2') return { color, face: { kind: 'draw2' } }
  if (rest === '+1') return { color, face: { kind: 'draw1' } }
  if (rest === '+5') return { color, face: { kind: 'draw5' } }
  if (rest === 'F') return { color, face: { kind: 'flip' } }
  if (rest === 'A') return { color, face: { kind: 'skipAll' } }
  return { color, face: { kind: 'number', value: Number(rest) } }
}

/** 从一副牌里取出指定的牌，剩下的作为牌堆。side 表示用翻转牌组，并且这一面朝上 */
export function table(
  setup: { hands: string[]; top: string; draw?: string; side?: Side; options?: Partial<UnoOptions> } & Partial<
    Omit<UnoState, 'hands' | 'options'>
  >,
): UnoState {
  const deck = setup.side ? FLIP_DECK[setup.side] : DECK
  const rest = deck.map((card) => card.id)
  const take = (code: string): number => {
    const want = JSON.stringify(parseCard(code))
    const at = rest.findIndex((id) => JSON.stringify({ color: cardOf(id).color, face: cardOf(id).face }) === want)
    if (at < 0) throw new Error(`没有更多的 ${code}`)
    return rest.splice(at, 1)[0]!
  }
  const { hands: handCodes, top, draw, side, options, ...override } = setup
  const hands = handCodes.map((codes) => codes.split(' ').filter(Boolean).map(take))
  const discard = [take(top)]
  const next = (draw ?? '').split(' ').filter(Boolean).map(take)
  const seats = hands.length
  return {
    options: { ...parseOptions({}), ...(side ? { deck: 'flip' } : {}), ...options },
    decks: 1,
    round: 1,
    dealer: seats - 1,
    scores: Array(seats).fill(0),
    hands,
    left: Array(seats).fill(false),
    knocked: Array(seats).fill(false),
    done: [],
    outs: [],
    lost: Array(seats).fill(0),
    winnerPoints: 0,
    // 没有指定时，同样位置的牌互为正反面
    flip: side
      ? {
          side,
          toDark: FLIP_DECK.dark.map((card) => card.id),
          toLight: FLIP_DECK.light.map((card) => card.id),
        }
      : null,
    // draw 里写在前面的先摸到
    drawPile: [...rest, ...next.reverse()],
    discard,
    color: cardOf(discard[0]!).color,
    direction: 1,
    turn: 0,
    phase: { kind: 'turn' },
    exposed: [],
    stuckTurns: 0,
    idleTimeouts: 0,
    misses: Array(seats).fill(0),
    deadline: T0 + 30_000,
    result: null,
    ...override,
  }
}

/** 找出手里的某张牌 */
export function held(state: UnoState, seat: Seat, code: string, except: number[] = []): number {
  const want = JSON.stringify(parseCard(code))
  const id = state.hands[seat]!.find(
    (i) => !except.includes(i) && JSON.stringify({ color: cardOf(i).color, face: cardOf(i).face }) === want,
  )
  if (id === undefined) throw new Error(`座位 ${seat} 没有 ${code}`)
  return id
}

export function act(state: UnoState, seat: Seat, action: UnoAction, now = T0) {
  const result = rules.act(state, seat, action, ctx(now))
  if (!result.ok) throw new Error(result.code)
  return result.step
}
interface Extra {
  /** 一起打出的牌 */
  more?: string
  color?: Color
  uno?: boolean
  target?: Seat
}
/** 按牌名组成操作；more 里可以有和 code 一样的牌 */
export function move(state: UnoState, seat: Seat, type: 'play' | 'jump', code: string, extra: Extra = {}): UnoAction {
  const { more: codes, ...rest } = extra
  const card = held(state, seat, code)
  const used = [card]
  for (const other of codes?.split(' ') ?? []) used.push(held(state, seat, other, used))
  return { type, card, ...(codes ? { more: used.slice(1) } : {}), ...rest } as UnoAction
}
export const play = (state: UnoState, seat: Seat, code: string, extra?: Extra): UnoState =>
  act(state, seat, move(state, seat, 'play', code, extra)).state
export const jump = (state: UnoState, seat: Seat, code: string, extra?: Extra): UnoState =>
  act(state, seat, move(state, seat, 'jump', code, extra)).state

export function errorOf(state: UnoState, seat: Seat, action: UnoAction): string | null {
  const result = rules.act(state, seat, action, ctx())
  return result.ok ? null : result.code
}
export const counts = (state: UnoState) => state.hands.map((hand) => hand.length)

/** 让 id 这张牌的另一面是 code，和原来是 code 的那张对调 */
export function withBack(state: UnoState, id: number, code: string): UnoState {
  const want = JSON.stringify(parseCard(code))
  const other = id >= FLIP_START.dark ? FLIP_DECK.light : FLIP_DECK.dark
  const target = other.find((card) => JSON.stringify({ color: card.color, face: card.face }) === want)!.id
  return rePair(state, [
    [id, target],
    [backId(state, target), backId(state, id)],
  ])
}
