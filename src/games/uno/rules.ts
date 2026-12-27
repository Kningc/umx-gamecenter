import type { ActResult, Ctx, GameRules, Step } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import { type Card, COLORS, type Color, cardIds, cardOf, pointsOf } from './cards.ts'
import { canKeep, hasColor, jumpableCards, mismatch, partnersOf, playableCards, topCard, whyNot } from './legal.ts'
import { unoMeta } from './meta.ts'
import { DRAW_LIMIT, decksFor, parseOptions, penaltyWaits, swapRule, type UnoOptions } from './options.ts'

export type { Card, Color } from './cards.ts'
export type { UnoOptions } from './options.ts'

// 规则依据和各版本差异的取舍，见 docs/games/uno.md；村规见 docs/games/uno-house-rules.md

/** 质疑失败，在原来的罚牌之外多摸的张数 */
const CHALLENGE_EXTRA = 2
const ROUND_BREAK_MS = 8_000
/** 连续超时的人先按离开处理，缩短等待；一有操作就恢复正常时限 */
const AWAY_AFTER_MISSES = 2
const AWAY_TURN_MS = 5_000

export type UnoPhase =
  /** 轮到 turn 出牌或摸牌 */
  | { kind: 'turn' }
  /** 首张翻出万能牌，等 turn 选颜色 */
  | { kind: 'color' }
  /** turn 刚摸到一张能出的牌，选择打出或留下 */
  | { kind: 'drawn'; card: number }
  | PenaltyPhase
  /** 计分赛制中，两局之间的间歇 */
  | { kind: 'roundOver'; winner: Seat | null; points: number }

/** turn 被罚，还没摸。可以接受；看规则，也可以质疑，或者出牌推给别人 */
export interface PenaltyPhase {
  kind: 'penalty'
  /** 谁把罚牌推过来的 */
  by: Seat
  count: number
  /** 最近一张罚牌的种类，决定还能叠什么 */
  last: PenaltyKind
  /** 出 +4 的人是否违规；null 表示这次不能质疑 */
  guilty: boolean | null
}
type PenaltyKind = 'draw2' | 'wild4'

export interface UnoState {
  options: UnoOptions
  /** 实际用几副牌 */
  decks: number
  round: number
  dealer: Seat
  scores: number[]
  /** 牌都存编号 */
  hands: number[][]
  left: boolean[]
  /** 末尾是牌堆顶 */
  drawPile: number[]
  /** 末尾是最上面那张 */
  discard: number[]
  /** 当前颜色；只有在等待选色时为 null */
  color: Color | null
  direction: 1 | -1
  turn: Seat
  phase: UnoPhase
  /** 只剩一张却没喊 UNO，正可以被抓的人。传手牌后可能有好几个 */
  exposed: Seat[]
  /** 连续多少个回合没有任何牌移动，用来发现僵局 */
  stuckTurns: number
  /** 连续多少次超时没人操作，用来结束没人玩的对局 */
  idleTimeouts: number
  /** 每人连续超时的次数 */
  misses: number[]
  deadline: number
  result: { winners: Seat[] } | null
}

export type UnoAction =
  | ({ type: 'play' /** 和 card 一起打出的牌 */; more?: number[] } & PlayDetails)
  /** 不按轮次，抢出和桌上一模一样的牌 */
  | ({ type: 'jump' } & PlayDetails)
  | { type: 'draw' }
  | { type: 'pass' }
  | { type: 'color'; color: Color }
  | { type: 'accept' }
  | { type: 'challenge' }
  | { type: 'uno' }
  | { type: 'catch' }

interface PlayDetails {
  card: number
  /** 万能牌必须选颜色；几种颜色一起出时，从里面选一种，不选就按 card 的颜色 */
  color?: Color
  /** 打完剩一张时，表示同时喊了 */
  uno?: boolean
  /** 出 7 或 0 要换手牌时，和谁换 */
  target?: Seat
}

export type DrawReason = 'turn' | 'draw2' | 'wild4' | 'challenge' | 'uno' | 'start'

type PublicEvent =
  | { type: 'roundStarted'; round: number; top: Card }
  /** 最后一张是新的桌面牌 */
  | { type: 'played'; seat: Seat; cards: Card[]; color: Color; jumped: boolean }
  | { type: 'swapped'; seat: Seat; target: Seat }
  | { type: 'handsPassed' }
  | { type: 'colorChosen'; seat: Seat; color: Color }
  | { type: 'skipped'; seat: Seat }
  | { type: 'reversed' }
  | { type: 'reshuffled' }
  | { type: 'uno'; seat: Seat }
  | { type: 'caught'; seat: Seat; by: Seat }
  | { type: 'challenged'; seat: Seat; target: Seat; guilty: boolean }
  /** 罚牌被叠加或挡开，轮到 seat 面对 count 张 */
  | { type: 'penaltyPassed'; seat: Seat; count: number }
  | { type: 'timedOut'; seat: Seat }
  | { type: 'left'; seat: Seat }
  | { type: 'roundOver'; winner: Seat | null; points: number }

export type UnoEvent = PublicEvent | { type: 'drew'; seat: Seat; reason: DrawReason; cards: number[] }
/** 只有摸牌的人自己能看到 cards */
export type UnoVisibleEvent =
  PublicEvent | { type: 'drew'; seat: Seat; reason: DrawReason; count: number; cards: Card[] | null }

export interface UnoView {
  options: UnoOptions
  decks: number
  round: number
  scores: number[]
  hand: Card[]
  /** 每人剩几张；离开的人为 null */
  handCounts: (number | null)[]
  drawPileCount: number
  top: Card
  color: Color | null
  direction: 1 | -1
  turn: Seat
  phase:
    | { kind: 'turn' | 'color' }
    /** 只有本人知道摸到的是哪张 */
    | { kind: 'drawn'; card: number | null }
    | { kind: 'penalty'; by: Seat; count: number; canChallenge: boolean }
    | { kind: 'roundOver'; winner: Seat | null; points: number }
  /** 现在能打出的牌的编号 */
  playable: number[]
  /** 能抢出来的牌的编号；已经在 playable 里的不重复列 */
  jumpable: number[]
  /** 能出的牌各自还能带上哪些牌一起出，没有就不列 */
  partners: Record<number, number[]>
  /** 哪些牌出了以后要（must）或可以（may）和一个人换手牌 */
  swaps: Record<number, 'must' | 'may'>
  /** 现在能摸牌；以及摸到能出的牌之后，能不能留下 */
  canDraw: boolean
  canPass: boolean
  /** 手里还有当前颜色的牌，这时打 +4 会在质疑中败诉 */
  wild4Risky: boolean
  exposed: Seat[]
  deadline: number | null
}

type Events = UnoEvent[]

// ---- 基础操作。下面的函数都直接修改 s，它总是 change() 里的副本 ----

const alive = (s: UnoState): Seat[] => s.left.flatMap((left, seat) => (left ? [] : [seat]))
const handPoints = (s: UnoState, seat: Seat) => s.hands[seat]!.reduce((sum, id) => sum + pointsOf(cardOf(id)), 0)

function nextSeat(s: UnoState, from: Seat): Seat {
  const count = s.hands.length
  let seat = from
  do seat = (seat + s.direction + count) % count
  while (s.left[seat])
  return seat
}

function setTurn(s: UnoState, seat: Seat, phase: UnoPhase, ctx: Ctx): void {
  s.turn = seat
  s.phase = phase
  const away = s.misses[seat]! >= AWAY_AFTER_MISSES
  s.deadline = ctx.now + (away ? AWAY_TURN_MS : s.options.turnSeconds * 1000)
}

/**
 * 摸牌。牌堆空了就把弃牌堆洗回去；全都在大家手里时，能摸几张算几张。
 * 传了 until 时，摸到符合的牌就停。
 */
function drawCards(
  s: UnoState,
  seat: Seat,
  count: number,
  reason: DrawReason,
  events: Events,
  ctx: Ctx,
  until?: (id: number) => boolean,
): number[] {
  const cards: number[] = []
  while (cards.length < count) {
    if (s.drawPile.length === 0) {
      if (s.discard.length <= 1) break
      const top = s.discard.pop()!
      s.drawPile = ctx.rng.shuffle(s.discard)
      s.discard = [top]
      events.push({ type: 'reshuffled' })
    }
    const id = s.drawPile.pop()!
    cards.push(id)
    if (until?.(id)) break
  }
  s.hands[seat]!.push(...cards)
  if (cards.length > 0) s.stuckTurns = 0
  events.push({ type: 'drew', seat, reason, cards })
  return cards
}

/** 让 seat 失去这个回合，轮到再下一家 */
function skipOver(s: UnoState, seat: Seat, events: Events, ctx: Ctx): void {
  events.push({ type: 'skipped', seat })
  setTurn(s, nextSeat(s, seat), { kind: 'turn' }, ctx)
}

// ---- 一局的开始和结束 ----

function startRound(s: UnoState, events: Events, ctx: Ctx): void {
  let pile = ctx.rng.shuffle(cardIds(s.decks))
  s.hands = s.left.map((left) => (left ? [] : pile.splice(-s.options.handSize)))
  // 首张不能是 +4，放回去重洗；也可以约定只要数字牌
  const { firstCard } = s.options
  const unfit = ({ kind }: Card['face']) => kind === 'wild4' || (firstCard === 'number' && kind !== 'number')
  while (unfit(cardOf(pile.at(-1)!).face)) pile = ctx.rng.shuffle(pile)
  const top = cardOf(pile.pop()!)
  s.drawPile = pile
  s.discard = [top.id]
  s.color = top.color
  s.direction = 1
  s.exposed = []
  s.stuckTurns = 0
  events.push({ type: 'roundStarted', round: s.round, top })

  const first = nextSeat(s, s.dealer)
  if (top.face.kind === 'wild') {
    setTurn(s, first, { kind: 'color' }, ctx)
    return
  }
  if (firstCard === 'plain') {
    setTurn(s, first, { kind: 'turn' }, ctx)
    return
  }
  switch (top.face.kind) {
    case 'skip':
      skipOver(s, first, events, ctx)
      return
    case 'draw2':
      drawCards(s, first, 2, 'start', events, ctx)
      skipOver(s, first, events, ctx)
      return
    case 'reverse':
      // 庄家先出，然后反方向进行
      s.direction = -1
      events.push({ type: 'reversed' })
      setTurn(s, s.dealer, { kind: 'turn' }, ctx)
      return
    default:
      setTurn(s, first, { kind: 'turn' }, ctx)
  }
}

/** winner 为 null 表示僵局：所有牌都在手里，谁也动不了 */
function endRound(s: UnoState, winner: Seat | null, events: Events, ctx: Ctx): void {
  const players = alive(s)
  const points = winner === null ? 0 : players.reduce((sum, seat) => sum + handPoints(s, seat), 0)
  if (winner !== null) s.scores[winner]! += points
  s.exposed = []
  events.push({ type: 'roundOver', winner, points })

  const { target } = s.options
  if (target === 0) {
    // 僵局时，手里分数最少的人获胜，可以并列
    const lowest = Math.min(...players.map((seat) => handPoints(s, seat)))
    s.result = { winners: winner !== null ? [winner] : players.filter((seat) => handPoints(s, seat) === lowest) }
  } else if (winner !== null && s.scores[winner]! >= target) {
    s.result = { winners: [winner] }
  }
  s.phase = { kind: 'roundOver', winner, points }
  s.deadline = ctx.now + ROUND_BREAK_MS
}

// ---- 回合内的动作 ----

const PENALTY: Partial<Record<Card['face']['kind'], number>> = { draw2: 2, wild4: 4 }

interface Play {
  /** 最后一张是新的桌面牌 */
  cards: Card[]
  color: Color
  uno: boolean
  jumped: boolean
  /** 和谁换手牌；不换就是 null */
  target: Seat | null
}

function playCards(s: UnoState, seat: Seat, play: Play, events: Events, ctx: Ctx): void {
  const { cards, color, jumped } = play
  const pending = s.phase.kind === 'penalty' ? s.phase : null
  const previousColor = s.color
  const { face } = cards[0]!
  const n = cards.length
  const played = new Set(cards.map((card) => card.id))
  const hand = s.hands[seat]!.filter((id) => !played.has(id))
  s.hands[seat] = hand
  s.discard.push(...played)
  s.color = color
  s.stuckTurns = 0
  s.exposed = []
  events.push({ type: 'played', seat, cards, color, jumped })

  const won = hand.length === 0
  if (!won) {
    const changed = exchangeHands(s, seat, play, events)
    checkUno(s, [seat, ...changed], play.uno ? seat : null, events)
  }

  // 两张反转等于没转。出完就结束，方向不再重要；但弹回罚牌时，要先转向才知道罚谁
  const turned = face.kind === 'reverse' && n % 2 === 1
  if (turned && (!won || pending)) {
    s.direction = s.direction === 1 ? -1 : 1
    events.push({ type: 'reversed' })
  }

  const own = (PENALTY[face.kind] ?? 0) * n
  // 抢出罚牌时，不能叠加就让前一张失效，只算新的这张
  const carried = pending && !(jumped && own > 0 && s.options.stack === 'none') ? pending : null
  const count = own + (carried?.count ?? 0)
  if (count > 0) {
    const last = own > 0 ? (face.kind as PenaltyKind) : carried!.last
    const target = penaltyTarget(s, seat, face.kind === 'skip' ? n : 1)
    if (won) {
      // 最后一张带罚牌时，下家照样要摸，算进分数
      drawCards(s, target, count, last, events, ctx)
      return endRound(s, seat, events, ctx)
    }
    if (carried) events.push({ type: 'penaltyPassed', seat: target, count })
    // 只有主动打出的第一张 +4 能质疑；只看颜色，手里有同数字或同符号的其他颜色不算违规
    const canChallenge = face.kind === 'wild4' && !pending && !jumped && s.options.wild4 === 'challenge'
    const guilty = canChallenge ? hasColor(s, seat, previousColor) : null
    return facePenalty(s, target, { kind: 'penalty', by: seat, count, last, guilty }, events, ctx)
  }

  if (won) return endRound(s, seat, events, ctx)
  // 只剩两人时，反转等于跳过，除非约定没有效果
  const reverseSkips = turned && alive(s).length === 2 && s.options.reverseTwo === 'skip'
  let next = nextSeat(s, seat)
  for (let skips = face.kind === 'skip' ? n : reverseSkips ? 1 : 0; skips > 0; skips--) {
    events.push({ type: 'skipped', seat: next })
    next = nextSeat(s, next)
  }
  setTurn(s, next, { kind: 'turn' }, ctx)
}

/** 罚牌往后推 steps 家。绕回自己时再推一家，不会罚到推的人 */
function penaltyTarget(s: UnoState, from: Seat, steps: number): Seat {
  let seat = from
  for (let i = 0; i < steps; i++) seat = nextSeat(s, seat)
  return seat === from ? nextSeat(s, from) : seat
}

/** 出 7 和 0 的换牌。返回手牌变了的人 */
function exchangeHands(s: UnoState, seat: Seat, { cards, target }: Play, events: Events): Seat[] {
  if (target !== null) {
    ;[s.hands[seat], s.hands[target]] = [s.hands[target]!, s.hands[seat]!]
    events.push({ type: 'swapped', seat, target })
    return [seat, target]
  }
  const { face } = cards[0]!
  if (s.options.zero !== 'pass' || face.kind !== 'number' || face.value !== 0) return []
  const old = [...s.hands]
  for (const from of alive(s)) s.hands[nextSeat(s, from)] = old[from]!
  events.push({ type: 'handsPassed' })
  return alive(s)
}

/** 手牌刚变成一张的人要喊 UNO。换到别人的一张牌也算；called 是出牌时已经喊了的人 */
function checkUno(s: UnoState, seats: Seat[], called: Seat | null, events: Events): void {
  if (s.options.unoPenalty === 0) return
  for (const seat of new Set(seats)) {
    if (s.hands[seat]!.length !== 1) continue
    if (seat === called) events.push({ type: 'uno', seat })
    else s.exposed.push(seat)
  }
}

/** 轮到 seat 面对罚牌。规则上没有别的选择时，直接摸 */
function facePenalty(s: UnoState, seat: Seat, phase: PenaltyPhase, events: Events, ctx: Ctx): void {
  setTurn(s, seat, phase, ctx)
  if (phase.guilty === null && !penaltyWaits(s.options, topCard(s)))
    takePenalty(s, phase.count, phase.last, events, ctx)
}

/** 轮到的人摸走罚牌。timedOut 表示他没在操作，不再给他出牌的机会 */
function takePenalty(
  s: UnoState,
  count: number,
  reason: DrawReason,
  events: Events,
  ctx: Ctx,
  { timedOut = false } = {},
): void {
  drawCards(s, s.turn, count, reason, events, ctx)
  if (s.options.playAfterPenalty && !timedOut) setTurn(s, s.turn, { kind: 'turn' }, ctx)
  else skipOver(s, s.turn, events, ctx)
}

/** 回合结束但没有出牌。所有人轮完一圈都没有牌移动，就是僵局。 */
function endTurnWithoutPlay(s: UnoState, drew: number, events: Events, ctx: Ctx): void {
  if (drew === 0 && ++s.stuckTurns >= alive(s).length) return endRound(s, null, events, ctx)
  setTurn(s, nextSeat(s, s.turn), { kind: 'turn' }, ctx)
}

function resolveChallenge(s: UnoState, phase: PenaltyPhase & { guilty: boolean }, events: Events, ctx: Ctx): void {
  const seat = s.turn
  events.push({ type: 'challenged', seat, target: phase.by, guilty: phase.guilty })
  if (phase.guilty) {
    drawCards(s, phase.by, phase.count, 'challenge', events, ctx)
    setTurn(s, seat, { kind: 'turn' }, ctx)
  } else {
    takePenalty(s, phase.count + CHALLENGE_EXTRA, 'challenge', events, ctx)
  }
}

/** 牌已经确认能出，再检查颜色和换牌的人，然后打出 */
function finishPlay(
  s: UnoState,
  seat: Seat,
  action: UnoAction & { type: 'play' | 'jump' },
  ids: number[],
  events: Events,
  ctx: Ctx,
): string | null {
  const lead = cardOf(ids[0]!)
  const cards = ids.map(cardOf)
  // 有颜色的牌只能从打出的颜色里选，选别的不起作用
  const chosen = cards.find((card) => card.color !== null && card.color === action.color) ?? lead
  const color = chosen.color ?? action.color
  if (!color) return 'color_required'

  // 出完就赢了，不用换牌
  const rule = ids.length < s.hands[seat]!.length ? swapRule(lead, s.options) : null
  const target = rule ? (action.target ?? null) : null
  if (rule === 'must' && target === null) return 'bad_target'
  if (target !== null && (target === seat || s.left[target] !== false)) return 'bad_target'

  const play: Play = {
    // 选了颜色的那张放最上面
    cards: [...cards.filter((card) => card !== chosen), chosen],
    color,
    uno: action.uno === true,
    jumped: action.type === 'jump',
    target,
  }
  playCards(s, seat, play, events, ctx)
  return null
}

/** 只有轮到的人能做的操作。返回错误代码，或 null 表示成功。先检查，再修改。 */
function turnAction(s: UnoState, action: UnoAction, events: Events, ctx: Ctx): string | null {
  const seat = s.turn
  const { phase } = s
  switch (action.type) {
    case 'color':
      if (phase.kind !== 'color') return 'bad_phase'
      s.color = action.color
      events.push({ type: 'colorChosen', seat, color: action.color })
      setTurn(s, seat, { kind: 'turn' }, ctx)
      return null

    case 'accept':
      if (phase.kind !== 'penalty') return 'bad_phase'
      s.exposed = []
      takePenalty(s, phase.count, phase.last, events, ctx)
      return null

    case 'challenge': {
      if (phase.kind !== 'penalty') return 'bad_phase'
      const { guilty } = phase
      if (guilty === null) return 'cannot_challenge'
      s.exposed = []
      resolveChallenge(s, { ...phase, guilty }, events, ctx)
      return null
    }

    case 'play': {
      if (phase.kind !== 'turn' && phase.kind !== 'drawn' && phase.kind !== 'penalty') return 'bad_phase'
      if (!s.hands[seat]!.includes(action.card)) return 'no_such_card'
      if (phase.kind === 'drawn' && phase.card !== action.card) return 'only_drawn_card'
      const problem = whyNot(s, seat, cardOf(action.card))
      if (problem) return problem
      const more = action.more ?? []
      const partners = partnersOf(s, seat, action.card)
      if (new Set(more).size !== more.length || !more.every((id) => partners.includes(id))) return 'not_together'
      return finishPlay(s, seat, action, [action.card, ...more], events, ctx)
    }

    case 'draw': {
      if (phase.kind !== 'turn') return 'bad_phase'
      if (s.options.mustPlay && playableCards(s, seat).length > 0) return 'must_play'
      s.exposed = []
      const fits = (id: number) => mismatch(s, seat, cardOf(id)) === null
      const drawn = drawCards(s, seat, DRAW_LIMIT[s.options.draw], 'turn', events, ctx, fits)
      const last = drawn.at(-1)
      if (last !== undefined && fits(last)) setTurn(s, seat, { kind: 'drawn', card: last }, ctx)
      else endTurnWithoutPlay(s, drawn.length, events, ctx)
      return null
    }

    case 'pass':
      if (phase.kind !== 'drawn') return 'bad_phase'
      if (!canKeep(s, seat, phase.card)) return 'must_play'
      endTurnWithoutPlay(s, 1, events, ctx)
      return null

    default:
      return 'bad_action'
  }
}

/** 在副本上修改，原状态保持不变 */
function change(state: UnoState, edit: (s: UnoState, events: Events) => void): Step<UnoState, UnoEvent> {
  const s = structuredClone(state)
  const events: Events = []
  edit(s, events)
  return { state: s, events }
}

const isIndex = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const isColor = (value: unknown): value is Color => COLORS.includes(value as Color)

export const unoRules: GameRules<UnoState, UnoAction, UnoView, UnoOptions, UnoEvent, UnoVisibleEvent> = {
  id: unoMeta.id,
  stateVersion: 3,
  seats: unoMeta.seats,

  parseOptions,

  parseAction(raw) {
    const action = raw as
      | Partial<Record<'type' | 'card' | 'more' | 'color' | 'uno' | 'target', unknown>>
      | null
      | undefined
    switch (action?.type) {
      case 'draw':
      case 'pass':
      case 'accept':
      case 'challenge':
      case 'uno':
      case 'catch':
        return { type: action.type } as UnoAction
      case 'color':
        return isColor(action.color) ? { type: 'color', color: action.color } : null
      case 'play':
      case 'jump': {
        const { type, card, more, color, target } = action
        if (!isIndex(card)) return null
        if (color !== undefined && !isColor(color)) return null
        if (target !== undefined && !isIndex(target)) return null
        // 同数字的牌，两副也只有 16 张
        if (more !== undefined && (!Array.isArray(more) || more.length > 16 || !more.every(isIndex))) return null
        return {
          type,
          card,
          ...(type === 'play' && more?.length ? { more } : {}),
          ...(color ? { color } : {}),
          ...(action.uno === true ? { uno: true } : {}),
          ...(target !== undefined ? { target } : {}),
        } as UnoAction
      }
      default:
        return null
    }
  },

  setup({ seatCount, options }, ctx) {
    // 每次都要新建：同一个数组用在两处，复制后仍然是同一个
    const zeros = () => Array<number>(seatCount).fill(0)
    const state: UnoState = {
      options,
      decks: decksFor(options, seatCount),
      round: 1,
      dealer: ctx.rng.int(seatCount),
      scores: zeros(),
      hands: [],
      left: Array<boolean>(seatCount).fill(false),
      drawPile: [],
      discard: [],
      color: null,
      direction: 1,
      turn: 0,
      phase: { kind: 'turn' },
      exposed: [],
      stuckTurns: 0,
      idleTimeouts: 0,
      misses: zeros(),
      deadline: 0,
      result: null,
    }
    return change(state, (s, events) => startRound(s, events, ctx))
  },

  act(state, seat, action, ctx): ActResult<UnoState, UnoEvent> {
    if (state.result) return { ok: false, code: 'game_over' }
    if (state.left[seat] !== false) return { ok: false, code: 'not_playing' }
    if (state.phase.kind === 'roundOver') return { ok: false, code: 'round_over' }

    let error: string | null = null
    const step = change(state, (s, events) => {
      // 有人操作就说明还在；放在前面，新的时限才按正常算
      s.idleTimeouts = 0
      s.misses[seat] = 0
      if (action.type === 'uno') {
        // 自己抢在别人之前补喊，不罚
        if (!s.exposed.includes(seat)) error = 'no_uno'
        else {
          s.exposed = s.exposed.filter((other) => other !== seat)
          events.push({ type: 'uno', seat })
        }
      } else if (action.type === 'catch') {
        const targets = s.exposed.filter((other) => other !== seat)
        if (targets.length === 0) error = 'nobody_to_catch'
        s.exposed = s.exposed.filter((other) => other === seat)
        for (const target of targets) {
          events.push({ type: 'caught', seat: target, by: seat })
          drawCards(s, target, s.options.unoPenalty, 'uno', events, ctx)
        }
      } else if (action.type === 'jump') {
        if (jumpableCards(s, seat).includes(action.card))
          error = finishPlay(s, seat, action, [action.card], events, ctx)
        else error = s.hands[seat]!.includes(action.card) ? 'cannot_jump' : 'no_such_card'
      } else {
        error = s.turn === seat ? turnAction(s, action, events, ctx) : 'not_your_turn'
      }
    })
    return error === null ? { ok: true, step } : { ok: false, code: error }
  },

  leave(state, seat, ctx) {
    if (state.result || state.left[seat] !== false) return { state, events: [] }
    return change(state, (s, events) => {
      const wasTurn = s.turn === seat
      const next = nextSeat(s, seat)
      s.left[seat] = true
      // 手牌洗回牌堆，不公开内容
      s.drawPile = ctx.rng.shuffle([...s.drawPile, ...s.hands[seat]!])
      s.hands[seat] = []
      s.stuckTurns = 0
      s.exposed = s.exposed.filter((other) => other !== seat)
      events.push({ type: 'left', seat })

      const rest = alive(s)
      if (rest.length === 1) {
        s.result = { winners: rest }
        return
      }
      if (s.phase.kind === 'roundOver') return
      if (wasTurn) {
        // 还没选颜色就走了，由下一家来选；其他情况下一家正常开始
        setTurn(s, next, s.phase.kind === 'color' ? { kind: 'color' } : { kind: 'turn' }, ctx)
      } else if (s.phase.kind === 'penalty' && s.phase.by === seat) {
        // 出牌的人走了，没法再质疑；也没有别的选择时，按接受处理
        s.phase = { ...s.phase, guilty: null }
        if (!penaltyWaits(s.options, topCard(s))) takePenalty(s, s.phase.count, s.phase.last, events, ctx)
      }
    })
  },

  deadline: (state) => (state.result ? null : state.deadline),

  timeout(state, ctx) {
    return change(state, (s, events) => {
      if (s.phase.kind === 'roundOver') {
        s.round++
        s.dealer = nextSeatClockwise(s, s.dealer)
        startRound(s, events, ctx)
        return
      }
      const seat = s.turn
      events.push({ type: 'timedOut', seat })
      s.misses[seat]!++
      if (++s.idleTimeouts >= alive(s).length * 2) {
        // 整整两圈没人操作，当作都走了
        s.result = { winners: [] }
        return
      }
      s.exposed = []
      switch (s.phase.kind) {
        case 'color': {
          const color = COLORS[ctx.rng.int(COLORS.length)]!
          s.color = color
          events.push({ type: 'colorChosen', seat, color })
          setTurn(s, seat, { kind: 'turn' }, ctx)
          return
        }
        case 'penalty':
          takePenalty(s, s.phase.count, s.phase.last, events, ctx, { timedOut: true })
          return
        case 'drawn':
          endTurnWithoutPlay(s, 1, events, ctx)
          return
        case 'turn':
          // 摸到能出的牌也不代打；不管约定摸几张，都只摸一张，不惩罚掉线的人
          endTurnWithoutPlay(s, drawCards(s, seat, 1, 'turn', events, ctx).length, events, ctx)
      }
    })
  },

  view: viewOf,

  redact(event, viewer) {
    if (event.type !== 'drew') return event
    const { cards, ...rest } = event
    return { ...rest, count: cards.length, cards: event.seat === viewer ? cards.map(cardOf) : null }
  },

  outcome: (state) => (state.result ? { winners: state.result.winners, scores: state.scores } : null),
}

/** 庄家按座位顺序轮换，不受出牌方向影响 */
function nextSeatClockwise(s: UnoState, from: Seat): Seat {
  let seat = from
  do seat = (seat + 1) % s.hands.length
  while (s.left[seat])
  return seat
}

function viewOf(state: UnoState, viewer: Viewer): UnoView {
  const { phase } = state
  const ids = viewer === 'spectator' ? [] : (state.hands[viewer] ?? [])
  const hand = ids.map(cardOf)
  const myTurn = viewer === state.turn && !state.result
  const { options } = state

  let playable: number[] = []
  if (myTurn && (phase.kind === 'turn' || phase.kind === 'penalty')) playable = playableCards(state, state.turn)
  else if (myTurn && phase.kind === 'drawn') playable = [phase.card]

  const canPlay = viewer !== 'spectator' && !state.result && state.left[viewer] === false
  const jumpable = canPlay ? jumpableCards(state, viewer).filter((id) => !playable.includes(id)) : []
  const partners: UnoView['partners'] = {}
  const swaps: UnoView['swaps'] = {}
  for (const id of playable) {
    const others = partnersOf(state, state.turn, id)
    if (others.length > 0) partners[id] = others
  }
  for (const id of [...playable, ...jumpable]) {
    const rule = ids.length > 1 ? swapRule(cardOf(id), options) : null
    if (rule) swaps[id] = rule
  }

  let visiblePhase: UnoView['phase']
  if (phase.kind === 'drawn') visiblePhase = { kind: 'drawn', card: viewer === state.turn ? phase.card : null }
  // guilty 只有服务器知道，质疑之后才揭晓
  else if (phase.kind === 'penalty')
    visiblePhase = { kind: 'penalty', by: phase.by, count: phase.count, canChallenge: phase.guilty !== null }
  else visiblePhase = phase

  return {
    options,
    decks: state.decks,
    round: state.round,
    scores: state.scores,
    hand,
    handCounts: state.hands.map((cards, seat) => (state.left[seat] ? null : cards.length)),
    drawPileCount: state.drawPile.length,
    top: topCard(state),
    color: state.color,
    direction: state.direction,
    turn: state.turn,
    phase: visiblePhase,
    playable,
    jumpable,
    partners,
    swaps,
    canDraw: myTurn && phase.kind === 'turn' && !(options.mustPlay && playable.length > 0),
    canPass: myTurn && phase.kind === 'drawn' && canKeep(state, state.turn, phase.card),
    wild4Risky:
      options.wild4 === 'challenge' &&
      phase.kind !== 'penalty' &&
      hand.some((card) => card.color !== null && card.color === state.color),
    exposed: state.exposed,
    deadline: unoRules.deadline(state),
  }
}
