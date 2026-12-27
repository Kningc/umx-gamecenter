import type { ActResult, Ctx, GameRules, Step } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import { type Card, COLORS, type Color, cardOf, DECK, matches, pointsOf } from './cards.ts'
import { unoMeta } from './meta.ts'
import { canAnswerPenalty, canFinishWith, DRAW_LIMIT, parseOptions, type UnoOptions } from './options.ts'

export type { Card, Color } from './cards.ts'
export type { UnoOptions } from './options.ts'

// 规则依据和各版本差异的取舍，见 docs/games/uno.md；村规见 docs/games/uno-house-rules.md

const HAND_SIZE = 7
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
  /** 只剩一张却没喊 UNO，正可以被抓的人 */
  exposed: Seat | null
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
  /** 打出万能牌时要带 color；打完剩一张时带 uno 表示同时喊了 */
  | { type: 'play'; card: number; color?: Color; uno?: boolean }
  | { type: 'draw' }
  | { type: 'pass' }
  | { type: 'color'; color: Color }
  | { type: 'accept' }
  | { type: 'challenge' }
  | { type: 'uno' }
  | { type: 'catch' }

export type DrawReason = 'turn' | 'draw2' | 'wild4' | 'challenge' | 'uno' | 'start'

type PublicEvent =
  | { type: 'roundStarted'; round: number; top: Card }
  | { type: 'played'; seat: Seat; card: Card; color: Color }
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
  /** 现在能摸牌；以及摸到能出的牌之后，能不能留下 */
  canDraw: boolean
  canPass: boolean
  /** 手里还有当前颜色的牌，这时打 +4 会在质疑中败诉 */
  wild4Risky: boolean
  exposed: Seat | null
  deadline: number | null
}

type Events = UnoEvent[]

// ---- 基础操作。下面的函数都直接修改 s，它总是 change() 里的副本 ----

const alive = (s: UnoState): Seat[] => s.left.flatMap((left, seat) => (left ? [] : [seat]))
const topCard = (s: UnoState): Card => cardOf(s.discard.at(-1)!)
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

// ---- 判断能不能出 ----

const hasColor = (s: UnoState, seat: Seat, color: Color | null) =>
  color !== null && s.hands[seat]!.some((id) => cardOf(id).color === color)

/** 被罚时，这张牌能不能把罚牌推给别人 */
function answersPenalty(s: UnoState, phase: PenaltyPhase, card: Card): boolean {
  const { stack, deflect } = s.options
  const sameColor = card.color === s.color
  switch (card.face.kind) {
    case 'draw2':
      if (stack === 'none') return false
      return phase.last === 'draw2' || stack === 'any' || (stack === 'color' && sameColor)
    case 'wild4':
      return stack !== 'none' && (phase.last === 'wild4' || stack !== 'same')
    case 'reverse':
      return deflect !== 'none' && sameColor
    case 'skip':
      return deflect === 'both' && sameColor
    default:
      return false
  }
}

/** 正常出牌时，这张牌为什么接不上；能接就返回 null */
function mismatch(s: UnoState, seat: Seat, card: Card): string | null {
  if (!matches(card, topCard(s), s.color)) return 'card_not_match'
  if (card.face.kind === 'wild4' && s.options.wild4 === 'strict' && hasColor(s, seat, s.color))
    return 'wild4_not_allowed'
  return null
}

/** 轮到 seat 时，手里的这张牌为什么不能出；能出就返回 null */
function whyNot(s: UnoState, seat: Seat, card: Card): string | null {
  if (s.phase.kind === 'penalty') {
    if (!answersPenalty(s, s.phase, card)) return 'cannot_answer'
  } else {
    const problem = mismatch(s, seat, card)
    if (problem) return problem
  }
  if (s.hands[seat]!.length === 1 && !canFinishWith(card, s.options.lastCard)) return 'last_card_not_allowed'
  return null
}

const playableCards = (s: UnoState, seat: Seat) => s.hands[seat]!.filter((id) => whyNot(s, seat, cardOf(id)) === null)

/** 摸到能出的牌之后，能不能留下。不能逼人违规出 +4，所以那种情况总是可以留下。 */
function canKeep(s: UnoState, seat: Seat, id: number): boolean {
  if (!s.options.mustPlayDrawn) return true
  return cardOf(id).face.kind === 'wild4' && s.options.wild4 === 'challenge' && hasColor(s, seat, s.color)
}

// ---- 一局的开始和结束 ----

function startRound(s: UnoState, events: Events, ctx: Ctx): void {
  let pile = ctx.rng.shuffle(DECK.map((card) => card.id))
  s.hands = s.left.map((left) => (left ? [] : pile.splice(-HAND_SIZE)))
  // 首张不能是 +4，放回去重洗；也可以约定只要数字牌
  const { firstCard } = s.options
  const unfit = ({ kind }: Card['face']) => kind === 'wild4' || (firstCard === 'number' && kind !== 'number')
  while (unfit(cardOf(pile.at(-1)!).face)) pile = ctx.rng.shuffle(pile)
  const top = cardOf(pile.pop()!)
  s.drawPile = pile
  s.discard = [top.id]
  s.color = top.color
  s.direction = 1
  s.exposed = null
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
  s.exposed = null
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

function playCard(s: UnoState, seat: Seat, card: Card, color: Color, uno: boolean, events: Events, ctx: Ctx): void {
  const pending = s.phase.kind === 'penalty' ? s.phase : null
  const previousColor = s.color
  const hand = s.hands[seat]!.filter((id) => id !== card.id)
  s.hands[seat] = hand
  s.discard.push(card.id)
  s.color = color
  s.stuckTurns = 0
  events.push({ type: 'played', seat, card, color })

  if (hand.length === 1 && s.options.unoPenalty > 0) {
    if (uno) events.push({ type: 'uno', seat })
    else s.exposed = seat
  }

  const { kind } = card.face
  const won = hand.length === 0
  // 出完就结束，方向不再重要；但弹回罚牌时，要先转向才知道罚谁
  if (kind === 'reverse' && (!won || pending)) {
    s.direction = s.direction === 1 ? -1 : 1
    events.push({ type: 'reversed' })
  }

  const own = PENALTY[kind] ?? 0
  const count = own + (pending?.count ?? 0)
  if (count > 0) {
    const last = own > 0 ? (kind as PenaltyKind) : pending!.last
    // 只有第一张 +4 能质疑；只看颜色，手里有同数字或同符号的其他颜色不算违规
    const canChallenge = kind === 'wild4' && !pending && s.options.wild4 === 'challenge'
    const guilty = canChallenge ? hasColor(s, seat, previousColor) : null
    if (won) {
      // 最后一张带罚牌时，下家照样要摸，算进分数
      drawCards(s, nextSeat(s, seat), count, last, events, ctx)
      return endRound(s, seat, events, ctx)
    }
    if (pending) events.push({ type: 'penaltyPassed', seat: nextSeat(s, seat), count })
    return facePenalty(s, nextSeat(s, seat), { kind: 'penalty', by: seat, count, last, guilty }, events, ctx)
  }

  if (won) return endRound(s, seat, events, ctx)
  const next = nextSeat(s, seat)
  // 只剩两人时，反转等于跳过，除非约定没有效果
  const skips = kind === 'skip' || (kind === 'reverse' && alive(s).length === 2 && s.options.reverseTwo === 'skip')
  if (skips) return skipOver(s, next, events, ctx)
  setTurn(s, next, { kind: 'turn' }, ctx)
}

/** 轮到 seat 面对罚牌。规则上没有别的选择时，直接摸 */
function facePenalty(s: UnoState, seat: Seat, phase: PenaltyPhase, events: Events, ctx: Ctx): void {
  setTurn(s, seat, phase, ctx)
  if (phase.guilty === null && !canAnswerPenalty(s.options)) takePenalty(s, phase.count, phase.last, events, ctx)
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
      s.exposed = null
      takePenalty(s, phase.count, phase.last, events, ctx)
      return null

    case 'challenge': {
      if (phase.kind !== 'penalty') return 'bad_phase'
      const { guilty } = phase
      if (guilty === null) return 'cannot_challenge'
      s.exposed = null
      resolveChallenge(s, { ...phase, guilty }, events, ctx)
      return null
    }

    case 'play': {
      if (phase.kind !== 'turn' && phase.kind !== 'drawn' && phase.kind !== 'penalty') return 'bad_phase'
      if (!s.hands[seat]!.includes(action.card)) return 'no_such_card'
      if (phase.kind === 'drawn' && phase.card !== action.card) return 'only_drawn_card'
      const card = cardOf(action.card)
      const problem = whyNot(s, seat, card)
      if (problem) return problem
      const color = card.color ?? action.color
      if (!color) return 'color_required'
      s.exposed = null
      playCard(s, seat, card, color, action.uno === true, events, ctx)
      return null
    }

    case 'draw': {
      if (phase.kind !== 'turn') return 'bad_phase'
      if (s.options.mustPlay && playableCards(s, seat).length > 0) return 'must_play'
      s.exposed = null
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

const isColor = (value: unknown): value is Color => COLORS.includes(value as Color)

export const unoRules: GameRules<UnoState, UnoAction, UnoView, UnoOptions, UnoEvent, UnoVisibleEvent> = {
  id: unoMeta.id,
  stateVersion: 2,
  seats: unoMeta.seats,

  parseOptions,

  parseAction(raw) {
    const action = raw as { type?: unknown; card?: unknown; color?: unknown; uno?: unknown } | null | undefined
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
        if (!Number.isInteger(action.card)) return null
        if (action.color !== undefined && !isColor(action.color)) return null
        return {
          type: 'play',
          card: action.card as number,
          ...(action.color ? { color: action.color } : {}),
          ...(action.uno === true ? { uno: true } : {}),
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
      exposed: null,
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
        if (s.exposed !== seat) error = 'no_uno'
        else {
          s.exposed = null
          events.push({ type: 'uno', seat })
        }
      } else if (action.type === 'catch') {
        const target = s.exposed
        if (target === null || target === seat) error = 'nobody_to_catch'
        else {
          s.exposed = null
          events.push({ type: 'caught', seat: target, by: seat })
          drawCards(s, target, s.options.unoPenalty, 'uno', events, ctx)
        }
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
      if (s.exposed === seat) s.exposed = null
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
        if (!canAnswerPenalty(s.options)) takePenalty(s, s.phase.count, s.phase.last, events, ctx)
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
      s.exposed = null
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

  let visiblePhase: UnoView['phase']
  if (phase.kind === 'drawn') visiblePhase = { kind: 'drawn', card: viewer === state.turn ? phase.card : null }
  // guilty 只有服务器知道，质疑之后才揭晓
  else if (phase.kind === 'penalty')
    visiblePhase = { kind: 'penalty', by: phase.by, count: phase.count, canChallenge: phase.guilty !== null }
  else visiblePhase = phase

  return {
    options,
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
