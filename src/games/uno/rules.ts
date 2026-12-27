import type { ActResult, Ctx, GameRules, Step } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import {
  type Card,
  COLORS,
  type Color,
  cardOf,
  classicIds,
  DARK_COLORS,
  FLIP_START,
  faceRank,
  flipIds,
  isPenalty,
  isPenaltyWild,
  PENALTY,
  type PenaltyKind,
  pointsOf,
  type Side,
} from './cards.ts'
import {
  canKeep,
  hasColor,
  isRun,
  jumpableCards,
  mismatch,
  partnersOf,
  playableCards,
  runOf,
  topCard,
  whyNot,
} from './legal.ts'
import { unoMeta } from './meta.ts'
import { DRAW_LIMIT, decksFor, parseOptions, penaltyWaits, swapRule, type UnoOptions } from './options.ts'

export type { Card, Color, Side } from './cards.ts'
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
  /** 桌面是没定颜色的万能牌，等 turn 选。passOn 表示选完轮到下家，否则由他接着出 */
  | { kind: 'color'; passOn?: true }
  /** turn 刚摸到一张能出的牌，选择打出或留下 */
  | { kind: 'drawn'; card: number }
  | PenaltyPhase
  /** 计分赛制中，两局之间的间歇 */
  | RoundOver

interface RoundOver {
  kind: 'roundOver'
  /** null 表示僵局：所有牌都在手里，谁也动不了 */
  winner: Seat | null
  /** 赢家得到的分；各自扣分时为 null */
  points: number | null
}

/** turn 被罚，还没摸。可以接受；看规则，也可以质疑，或者出牌推给别人 */
export interface PenaltyPhase {
  kind: 'penalty'
  /** 谁把罚牌推过来的 */
  by: Seat
  /** 张数；万能抽色时是要摸几轮 */
  count: number
  /** 最近一张罚牌的种类，决定还能叠什么 */
  last: PenaltyKind
  /** 出 +4 的人是否违规；null 表示这次不能质疑 */
  guilty: boolean | null
}

/** 翻转牌组的正反面。每一局重新随机配对 */
interface Flip {
  /** 现在朝上的一面 */
  side: Side
  /** 正面编号（减去起点）对应的反面编号，以及反过来 */
  toDark: number[]
  toLight: number[]
}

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
  /** 计分赛制里已经淘汰，后面的局不再参加 */
  knocked: boolean[]
  /** 这一局出完手牌的人，按先后 */
  done: Seat[]
  /** 这一局因为手牌太多出局的人，按先后 */
  outs: Seat[]
  /** 出局时手牌的分数，结算时仍然算他的 */
  lost: number[]
  /** 这一局的赢家得到的分 */
  winnerPoints: number
  /** 只有翻转牌组才有。手牌、牌堆里存的都是朝上那一面的编号 */
  flip: Flip | null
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
  result: { winners: Seat[]; ranking?: Seat[][] } | null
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

export type DrawReason = 'turn' | PenaltyKind | 'challenge' | 'uno' | 'start'

type PublicEvent =
  | { type: 'roundStarted'; round: number; top: Card }
  /** 最后一张是新的桌面牌 */
  | { type: 'played'; seat: Seat; cards: Card[]; color: Color; jumped: boolean }
  | { type: 'swapped'; seat: Seat; target: Seat }
  | { type: 'handsPassed' }
  | { type: 'colorChosen'; seat: Seat; color: Color }
  | { type: 'skipped'; seat: Seat }
  | { type: 'reversed' }
  | { type: 'skippedAll'; seat: Seat }
  /** 全部翻面，top 是新的桌面牌 */
  | { type: 'flipped'; side: Side; top: Card }
  | { type: 'reshuffled' }
  | { type: 'uno'; seat: Seat }
  | { type: 'caught'; seat: Seat; by: Seat }
  | { type: 'challenged'; seat: Seat; target: Seat; guilty: boolean }
  /** 罚牌被叠加或挡开，轮到 seat 面对 count 张 */
  | { type: 'penaltyPassed'; seat: Seat; count: number }
  | { type: 'timedOut'; seat: Seat }
  | { type: 'left'; seat: Seat }
  /** 出完手牌，但其他人还要接着打 */
  | { type: 'finished'; seat: Seat; place: number }
  /** 手牌太多，出局 */
  | { type: 'out'; seat: Seat }
  /** 计分赛制里扣分到了，淘汰 */
  | { type: 'knockedOut'; seat: Seat }
  | { type: 'roundOver'; winner: Seat | null; points: number | null }

export type UnoEvent =
  /** open 表示这局是明牌，谁都能看到摸了什么 */
  PublicEvent | { type: 'drew'; seat: Seat; reason: DrawReason; cards: number[]; open: boolean }
/** 除了明牌，只有摸牌的人自己能看到 cards */
export type UnoVisibleEvent =
  PublicEvent | { type: 'drew'; seat: Seat; reason: DrawReason; count: number; cards: Card[] | null }

/** 没有编号，否则能认出是哪张牌，等于看到了另一面 */
export type CardBack = Omit<Card, 'id'>

export interface UnoView {
  options: UnoOptions
  decks: number
  round: number
  scores: number[]
  hand: Card[]
  /** 每人剩几张；离开、出完和出局的人为 null */
  handCounts: (number | null)[]
  /** 明牌时每人的手牌，否则为 null */
  openHands: Card[][] | null
  /** 这一局出完手牌的人，按先后 */
  done: Seat[]
  /** 出局和淘汰的人 */
  outs: Seat[]
  /** 翻转牌组现在朝上的一面；经典牌组为 null */
  side: Side | null
  /** 翻转牌组里，对手手牌和牌堆顶朝外的那一面，不带编号。自己的看不到，所以是空的 */
  backs: CardBack[][] | null
  drawPileBack: CardBack | null
  drawPileCount: number
  top: Card
  color: Color | null
  direction: 1 | -1
  turn: Seat
  phase:
    | { kind: 'turn' | 'color' }
    /** 只有本人知道摸到的是哪张 */
    | { kind: 'drawn'; card: number | null }
    /** until 表示不按张数，摸到这种颜色为止；这时 count 是要摸几轮 */
    | { kind: 'penalty'; by: Seat; count: number; until: Color | null; canChallenge: boolean }
    | RoundOver
  /** 现在能打出的牌的编号 */
  playable: number[]
  /** 能抢出来的牌的编号；已经在 playable 里的不重复列 */
  jumpable: number[]
  /** 能出的牌各自还能带上哪些牌一起出，没有就不列 */
  partners: Record<number, number[]>
  /** 能出的牌各自所在的最长顺子（包括它自己，从小到大），没有就不列 */
  runs: Record<number, number[]>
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

const seatsWhere = (s: UnoState, test: (seat: Seat) => boolean): Seat[] =>
  s.left.flatMap((_, seat) => (test(seat) ? [seat] : []))
/** 还在参加这场对局的人，包括这一局已经出完或出局的 */
const isMember = (s: UnoState, seat: Seat) => s.left[seat] === false && !s.knocked[seat]
const members = (s: UnoState) => seatsWhere(s, (seat) => isMember(s, seat))
/** 这一局里还拿着牌的人 */
const inPlay = (s: UnoState, seat: Seat) => isMember(s, seat) && !s.done.includes(seat) && !s.outs.includes(seat)
const alive = (s: UnoState) => seatsWhere(s, (seat) => inPlay(s, seat))
const handPoints = (s: UnoState, seat: Seat) => s.hands[seat]!.reduce((sum, id) => sum + pointsOf(cardOf(id)), 0)

function nextSeat(s: UnoState, from: Seat): Seat {
  const count = s.hands.length
  let seat = from
  do seat = (seat + s.direction + count) % count
  while (!inPlay(s, seat))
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
  events.push({ type: 'drew', seat, reason, cards, open: s.options.openHands })
  return cards
}

/** 摸牌，手牌到了上限就出局，剩下的不用再摸。出局后由 settle 决定轮到谁 */
function takeCards(s: UnoState, seat: Seat, count: number, ...rest: DrawArgs): number[] {
  const { mercy } = s.options
  const room = mercy > 0 ? mercy - s.hands[seat]!.length : count
  const cards = drawCards(s, seat, Math.min(count, room), ...rest)
  if (mercy > 0 && s.hands[seat]!.length >= mercy) {
    const [, events, ctx] = rest
    s.outs.push(seat)
    s.lost[seat] = handPoints(s, seat)
    s.exposed = s.exposed.filter((other) => other !== seat)
    returnHand(s, seat, ctx)
    events.push({ type: 'out', seat })
  }
  return cards
}

/** 摸完罚牌，extra 是质疑失败多摸的。draw 是 drawCards 时，不会因此出局 */
function drawPenalty(
  s: UnoState,
  seat: Seat,
  { count, last }: Pick<PenaltyPhase, 'count' | 'last'>,
  extra: number,
  draw: typeof takeCards,
  reason: DrawReason,
  events: Events,
  ctx: Ctx,
): void {
  if (last !== 'wildColor') {
    draw(s, seat, count + extra, reason, events, ctx)
    return
  }
  const { color } = s
  const found = (id: number) => cardOf(id).color === color
  for (let i = 0; i < count && inPlay(s, seat); i++) draw(s, seat, Number.POSITIVE_INFINITY, reason, events, ctx, found)
  if (extra > 0 && inPlay(s, seat)) draw(s, seat, extra, reason, events, ctx)
}
type DrawArgs = [reason: DrawReason, events: Events, ctx: Ctx, until?: (id: number) => boolean]

/** 手牌洗回牌堆，不公开内容 */
function returnHand(s: UnoState, seat: Seat, ctx: Ctx): void {
  s.drawPile = ctx.rng.shuffle([...s.drawPile, ...s.hands[seat]!])
  s.hands[seat] = []
  s.stuckTurns = 0
}

/** 让 seat 失去这个回合，轮到再下一家 */
function skipOver(s: UnoState, seat: Seat, events: Events, ctx: Ctx): void {
  events.push({ type: 'skipped', seat })
  setTurn(s, nextSeat(s, seat), { kind: 'turn' }, ctx)
}

// ---- 一局的开始和结束 ----

/** 随机决定每张牌的反面是什么。官方的配对没有公开；随机还能避免从反面推算出正面 */
function pairSides(decks: number, ctx: Ctx): Flip {
  const toDark = ctx.rng.shuffle(flipIds('dark', decks))
  const toLight: number[] = Array(toDark.length).fill(0)
  toDark.forEach((dark, index) => {
    toLight[dark - FLIP_START.dark] = FLIP_START.light + index
  })
  return { side: 'light', toDark, toLight }
}

const backOf = ({ toDark, toLight }: Flip, id: number): number =>
  id >= FLIP_START.dark ? toLight[id - FLIP_START.dark]! : toDark[id - FLIP_START.light]!

/** 现在能选的颜色 */
const palette = (s: UnoState): readonly Color[] => (s.flip?.side === 'dark' ? DARK_COLORS : COLORS)

/** 手牌和两个牌堆都翻过来。牌堆整个倒过来，所以最底下那张的反面成了新的桌面牌，它不生效 */
function flipEverything(s: UnoState, flip: Flip, events: Events): void {
  const turnOver = (ids: number[]) => ids.map((id) => backOf(flip, id))
  s.hands = s.hands.map(turnOver)
  s.drawPile = turnOver(s.drawPile).reverse()
  s.discard = turnOver(s.discard).reverse()
  flip.side = flip.side === 'light' ? 'dark' : 'light'
  const top = topCard(s)
  s.color = top.color
  events.push({ type: 'flipped', side: flip.side, top })
}

function startRound(s: UnoState, events: Events, ctx: Ctx): void {
  s.flip = s.options.deck === 'flip' ? pairSides(s.decks, ctx) : null
  let pile = ctx.rng.shuffle(s.flip ? flipIds('light', s.decks) : classicIds(s.decks))
  s.done = []
  s.outs = []
  s.lost = s.left.map(() => 0)
  s.winnerPoints = 0
  s.hands = s.left.map((_, seat) => (isMember(s, seat) ? pile.splice(-s.options.handSize) : []))
  // 首张不能是 +4，放回去重洗；也可以约定只要数字牌
  const { firstCard } = s.options
  const unfit = ({ kind }: Card['face']) =>
    isPenaltyWild(kind) || kind === 'flip' || (firstCard === 'number' && kind !== 'number')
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
    case 'draw1':
    case 'draw2':
      drawCards(s, first, PENALTY[top.face.kind], 'start', events, ctx)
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

/** 一个人出完时能得的分：其他人手里的牌，第一名还能得到出局的人的 */
function pointsFor(s: UnoState, first: boolean): number {
  const held = alive(s).reduce((sum, seat) => sum + handPoints(s, seat), 0)
  return first ? held + s.outs.reduce((sum, seat) => sum + s.lost[seat]!, 0) : held
}

/** 赢家得分的赛制。一局定胜负时，计分方式不起作用，也按这个显示分数 */
const winnerScores = ({ target, scoring }: UnoOptions) => target === 0 || scoring === 'winner'

/** 有人出完手牌 */
function finish(s: UnoState, seat: Seat, events: Events): void {
  s.done.push(seat)
  const place = s.done.length
  if (s.options.playOn) events.push({ type: 'finished', seat, place })
  if (!winnerScores(s.options)) return
  const points = pointsFor(s, place === 1)
  s.scores[seat]! += points
  if (place === 1) s.winnerPoints = points
}

function endRound(s: UnoState, events: Events, ctx: Ctx): void {
  const rest = alive(s)
  let winner = s.done[0] ?? null
  if (winner === null && rest.length === 1) {
    // 其他人都出局了，剩下的人赢
    winner = rest[0]!
    if (winnerScores(s.options)) {
      s.winnerPoints = pointsFor(s, true) - handPoints(s, winner)
      s.scores[winner]! += s.winnerPoints
    }
  }
  const points = winnerScores(s.options) ? s.winnerPoints : null
  s.exposed = []
  events.push({ type: 'roundOver', winner, points })

  if (s.options.target === 0) s.result = singleResult(s, winner, rest)
  else if (winnerScores(s.options)) s.result = raceResult(s)
  else s.result = penaltyResult(s, events)
  s.phase = { kind: 'roundOver', winner, points }
  s.deadline = ctx.now + ROUND_BREAK_MS
}

/** 分数从低到高排，同分并列 */
function groupByPoints(seats: Seat[], points: (seat: Seat) => number): Seat[][] {
  const groups = new Map<number, Seat[]>()
  for (const seat of seats) groups.set(points(seat), [...(groups.get(points(seat)) ?? []), seat])
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => group)
}

/** 一局定胜负。僵局时，手里分数最少的人获胜，可以并列 */
function singleResult(s: UnoState, winner: Seat | null, rest: Seat[]): UnoState['result'] {
  const holding = groupByPoints(rest, (seat) => handPoints(s, seat))
  if (!s.options.playOn) return { winners: winner !== null ? [winner] : holding[0]! }
  // 先出完的在前，然后是手里还有牌的，最后是出局的，越晚出局越靠前
  const ranking = [...s.done.map((seat) => [seat]), ...holding, ...s.outs.map((seat) => [seat]).reverse()]
  return { winners: ranking[0]!, ranking }
}

/** 赢家得分：先到目标的人赢。同一局有几个人都到了，分高的赢 */
function raceResult(s: UnoState): UnoState['result'] {
  const best = Math.max(...members(s).map((seat) => s.scores[seat]!))
  return best >= s.options.target ? { winners: members(s).filter((seat) => s.scores[seat] === best) } : null
}

/** 各自扣分：手里剩的牌都算自己的，出局的人按出局时的手牌算 */
function penaltyResult(s: UnoState, events: Events): UnoState['result'] {
  const players = members(s)
  for (const seat of players) s.scores[seat]! += s.outs.includes(seat) ? s.lost[seat]! : handPoints(s, seat)
  const over = players.filter((seat) => s.scores[seat]! >= s.options.target)
  if (over.length === 0) return null
  const lowest = groupByPoints(players, (seat) => s.scores[seat]!)
  if (s.options.scoring === 'penalty') return { winners: lowest[0]!, ranking: lowest }
  // 所有人一起到了，还是扣得最少的赢
  if (over.length === players.length) return { winners: lowest[0]! }
  for (const seat of over) {
    s.knocked[seat] = true
    events.push({ type: 'knockedOut', seat })
  }
  const survivors = members(s)
  return survivors.length === 1 ? { winners: survivors } : null
}

/** 每次操作之后调用：有人出局、离开时，决定这一局要不要结束、轮到谁 */
function settle(s: UnoState, events: Events, ctx: Ctx): void {
  if (s.result || s.phase.kind === 'roundOver') return
  if (alive(s).length <= 1) endRound(s, events, ctx)
  else if (!inPlay(s, s.turn)) setTurn(s, nextSeat(s, s.turn), { kind: 'turn' }, ctx)
}

// ---- 回合内的动作 ----

interface Play {
  /** 最后一张是新的桌面牌 */
  cards: Card[]
  color: Color
  uno: boolean
  jumped: boolean
  /** 和谁换手牌；不换就是 null */
  target: Seat | null
  /** 顺子里的 0 不触发传牌 */
  isRun: boolean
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
  // 血战到底时，还剩至少两个人就接着打，最后一张的效果照常
  const over = won && (!s.options.playOn || alive(s).length <= 2)
  if (!won) {
    const changed = exchangeHands(s, seat, play, events)
    checkUno(s, [seat, ...changed], play.uno ? seat : null, events)
  }

  // 两张反转等于没转。出完就结束，方向不再重要；但弹回罚牌时，要先转向才知道罚谁
  const turned = face.kind === 'reverse' && n % 2 === 1
  if (turned && (!over || pending)) {
    s.direction = s.direction === 1 ? -1 : 1
    events.push({ type: 'reversed' })
  }

  if (face.kind === 'flip' && n % 2 === 1 && s.flip) flipEverything(s, s.flip, events)

  const own = isPenalty(face.kind) ? PENALTY[face.kind] * n : 0
  // 抢出罚牌时，不能叠加就让前一张失效，只算新的这张
  const stacks = s.options.stack !== 'none' && face.kind !== 'wildColor'
  const carried = pending && !(jumped && own > 0 && !stacks) ? pending : null
  const count = own + (carried?.count ?? 0)
  if (count > 0) {
    const last = own > 0 ? (face.kind as PenaltyKind) : carried!.last
    const target = penaltyTarget(s, seat, face.kind === 'skip' ? n : 1)
    if (over) {
      // 最后一张带罚牌时，下家照样要摸，算进分数；这一局已经结束，不会因此出局
      drawPenalty(s, target, { count, last }, 0, drawCards, last, events, ctx)
      finish(s, seat, events)
      return endRound(s, events, ctx)
    }
    if (won) finish(s, seat, events)
    if (carried) events.push({ type: 'penaltyPassed', seat: target, count })
    // 只有主动打出的第一张 +4 能质疑；只看颜色，手里有同数字或同符号的其他颜色不算违规
    const canChallenge = isPenaltyWild(face.kind) && !won && !pending && !jumped && s.options.wild4 === 'challenge'
    const guilty = canChallenge ? hasColor(s, seat, previousColor) : null
    return facePenalty(s, target, { kind: 'penalty', by: seat, count, last, guilty }, events, ctx)
  }

  if (won) finish(s, seat, events)
  if (over) return endRound(s, events, ctx)
  // 只剩两人时，反转等于跳过，除非约定没有效果
  const reverseSkips = turned && !won && alive(s).length === 2 && s.options.reverseTwo === 'skip'
  let next = nextSeat(s, seat)
  for (let skips = face.kind === 'skip' ? n : reverseSkips ? 1 : 0; skips > 0; skips--) {
    events.push({ type: 'skipped', seat: next })
    next = nextSeat(s, next)
  }
  if (face.kind === 'skipAll') {
    events.push({ type: 'skippedAll', seat })
    // 自己再出一张；已经出完的话，还是轮到下家
    if (!won) next = seat
  }
  if (s.color !== null) return setTurn(s, next, { kind: 'turn' }, ctx)
  // 翻面后桌面是万能牌：由翻面的人选颜色，再轮到下家；他已经出完的话，由下家选
  if (won) setTurn(s, next, { kind: 'color' }, ctx)
  else setTurn(s, seat, { kind: 'color', passOn: true }, ctx)
}

/** 罚牌往后推 steps 家。绕回自己时再推一家，不会罚到推的人 */
function penaltyTarget(s: UnoState, from: Seat, steps: number): Seat {
  let seat = from
  for (let i = 0; i < steps; i++) seat = nextSeat(s, seat)
  return seat === from ? nextSeat(s, from) : seat
}

/** 出 7 和 0 的换牌。返回手牌变了的人 */
function exchangeHands(s: UnoState, seat: Seat, { cards, target, isRun }: Play, events: Events): Seat[] {
  if (target !== null) {
    ;[s.hands[seat], s.hands[target]] = [s.hands[target]!, s.hands[seat]!]
    events.push({ type: 'swapped', seat, target })
    return [seat, target]
  }
  const { face } = cards[0]!
  if (isRun || s.options.zero !== 'pass' || face.kind !== 'number' || face.value !== 0) return []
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
  if (phase.guilty === null && !penaltyWaits(s.options, phase.last, topCard(s))) takePenalty(s, phase, events, ctx)
}

function chooseColor(s: UnoState, color: Color, passOn: boolean, events: Events, ctx: Ctx): void {
  s.color = color
  events.push({ type: 'colorChosen', seat: s.turn, color })
  setTurn(s, passOn ? nextSeat(s, s.turn) : s.turn, { kind: 'turn' }, ctx)
}

/** 轮到的人摸走罚牌。timedOut 表示他没在操作，不再给他出牌的机会；extra 是质疑失败多摸的 */
function takePenalty(
  s: UnoState,
  phase: PenaltyPhase,
  events: Events,
  ctx: Ctx,
  { timedOut = false, extra = 0 } = {},
): void {
  drawPenalty(s, s.turn, phase, extra, takeCards, extra > 0 ? 'challenge' : phase.last, events, ctx)
  if (!inPlay(s, s.turn)) return
  if (s.options.playAfterPenalty && !timedOut) setTurn(s, s.turn, { kind: 'turn' }, ctx)
  else skipOver(s, s.turn, events, ctx)
}

/** 回合结束但没有出牌。所有人轮完一圈都没有牌移动，就是僵局。 */
function endTurnWithoutPlay(s: UnoState, drew: number, events: Events, ctx: Ctx): void {
  if (drew === 0 && ++s.stuckTurns >= alive(s).length) return endRound(s, events, ctx)
  setTurn(s, nextSeat(s, s.turn), { kind: 'turn' }, ctx)
}

function resolveChallenge(s: UnoState, phase: PenaltyPhase & { guilty: boolean }, events: Events, ctx: Ctx): void {
  const seat = s.turn
  events.push({ type: 'challenged', seat, target: phase.by, guilty: phase.guilty })
  if (phase.guilty) {
    drawPenalty(s, phase.by, phase, 0, takeCards, 'challenge', events, ctx)
    setTurn(s, seat, { kind: 'turn' }, ctx)
  } else {
    takePenalty(s, phase, events, ctx, { extra: CHALLENGE_EXTRA })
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
  if (!palette(s).includes(color)) return 'bad_color'

  // 出完就赢了，不用换牌
  const run = cards.length > 1 && isRun(s, seat, ids)
  const rule = !run && ids.length < s.hands[seat]!.length ? swapRule(lead, s.options) : null
  const target = rule ? (action.target ?? null) : null
  if (rule === 'must' && target === null) return 'bad_target'
  if (target !== null && (target === seat || !inPlay(s, target))) return 'bad_target'

  const play: Play = {
    cards: run ? orderRun(cards) : [...cards.filter((card) => card !== chosen), chosen], // 选了颜色的那张放最上面
    color,
    uno: action.uno === true,
    jumped: action.type === 'jump',
    target,
    isRun: run,
  }
  playCards(s, seat, play, events, ctx)
  return null
}

/** 顺子从小到大放；接得上的那张正好最大时，反过来放 */
function orderRun(cards: Card[]): Card[] {
  const value = ({ face }: Card) => (face.kind === 'number' ? face.value : 0)
  const sorted = [...cards].sort((a, b) => value(a) - value(b))
  return sorted.at(-1) === cards[0] ? sorted.reverse() : sorted
}

/** 只有轮到的人能做的操作。返回错误代码，或 null 表示成功。先检查，再修改。 */
function turnAction(s: UnoState, action: UnoAction, events: Events, ctx: Ctx): string | null {
  const seat = s.turn
  const { phase } = s
  switch (action.type) {
    case 'color':
      if (phase.kind !== 'color') return 'bad_phase'
      if (!palette(s).includes(action.color)) return 'bad_color'
      chooseColor(s, action.color, phase.passOn === true, events, ctx)
      return null

    case 'accept':
      if (phase.kind !== 'penalty') return 'bad_phase'
      s.exposed = []
      takePenalty(s, phase, events, ctx)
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
      const together = more.every((id) => partners.includes(id)) || isRun(s, seat, [action.card, ...more])
      if (new Set(more).size !== more.length || !together) return 'not_together'
      return finishPlay(s, seat, action, [action.card, ...more], events, ctx)
    }

    case 'draw': {
      if (phase.kind !== 'turn') return 'bad_phase'
      if (s.options.mustPlay && playableCards(s, seat).length > 0) return 'must_play'
      s.exposed = []
      const fits = (id: number) => mismatch(s, seat, cardOf(id)) === null
      const drawn = takeCards(s, seat, DRAW_LIMIT[s.options.draw], 'turn', events, ctx, fits)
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
const isColor = (value: unknown): value is Color => [...COLORS, ...DARK_COLORS].includes(value as Color)

export const unoRules: GameRules<UnoState, UnoAction, UnoView, UnoOptions, UnoEvent, UnoVisibleEvent> = {
  id: unoMeta.id,
  stateVersion: 5,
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
        // 同数字的牌，两副也只有 16 张；顺子最多 10 张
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
      knocked: Array<boolean>(seatCount).fill(false),
      done: [],
      outs: [],
      lost: zeros(),
      winnerPoints: 0,
      flip: null,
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
    if (state.phase.kind === 'roundOver') return { ok: false, code: 'round_over' }
    if (!inPlay(state, seat)) return { ok: false, code: 'not_playing' }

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
          takeCards(s, target, s.options.unoPenalty, 'uno', events, ctx)
        }
      } else if (action.type === 'jump') {
        if (jumpableCards(s, seat).includes(action.card))
          error = finishPlay(s, seat, action, [action.card], events, ctx)
        else error = s.hands[seat]!.includes(action.card) ? 'cannot_jump' : 'no_such_card'
      } else {
        error = s.turn === seat ? turnAction(s, action, events, ctx) : 'not_your_turn'
      }
      if (error === null) settle(s, events, ctx)
    })
    return error === null ? { ok: true, step } : { ok: false, code: error }
  },

  leave(state, seat, ctx) {
    if (state.result || state.left[seat] !== false) return { state, events: [] }
    return change(state, (s, events) => {
      const wasTurn = s.turn === seat
      s.left[seat] = true
      returnHand(s, seat, ctx)
      s.exposed = s.exposed.filter((other) => other !== seat)
      events.push({ type: 'left', seat })

      const rest = members(s)
      // 一局定胜负里已经有人出完，名次照常算
      if (rest.length <= 1 && !(s.options.target === 0 && s.done.length > 0)) {
        s.result = { winners: rest }
        return
      }
      if (s.phase.kind === 'roundOver') return
      if (alive(s).length <= 1) return settle(s, events, ctx)
      if (wasTurn) {
        // 还没选颜色就走了，由下一家来选；其他情况下一家正常开始
        setTurn(s, nextSeat(s, seat), s.phase.kind === 'color' ? { kind: 'color' } : { kind: 'turn' }, ctx)
      } else if (s.phase.kind === 'penalty' && s.phase.by === seat) {
        // 出牌的人走了，没法再质疑；也没有别的选择时，按接受处理
        const phase = { ...s.phase, guilty: null }
        s.phase = phase
        if (!penaltyWaits(s.options, phase.last, topCard(s))) takePenalty(s, phase, events, ctx)
        settle(s, events, ctx)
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
      if (s.phase.kind === 'color') {
        const colors = palette(s)
        chooseColor(s, colors[ctx.rng.int(colors.length)]!, s.phase.passOn === true, events, ctx)
      } else if (s.phase.kind === 'penalty') {
        takePenalty(s, s.phase, events, ctx, { timedOut: true })
      } else if (s.phase.kind === 'drawn') {
        endTurnWithoutPlay(s, 1, events, ctx)
      } else {
        // 摸到能出的牌也不代打；不管约定摸几张，都只摸一张，不惩罚掉线的人
        endTurnWithoutPlay(s, takeCards(s, seat, 1, 'turn', events, ctx).length, events, ctx)
      }
      settle(s, events, ctx)
    })
  },

  view: viewOf,

  redact(event, viewer) {
    if (event.type !== 'drew') return event
    const { cards, open, ...rest } = event
    return { ...rest, count: cards.length, cards: open || event.seat === viewer ? cards.map(cardOf) : null }
  },

  outcome: (state) => (state.result ? { ...state.result, scores: state.scores } : null),
}

/** 庄家按座位顺序轮换，不受出牌方向影响 */
function nextSeatClockwise(s: UnoState, from: Seat): Seat {
  let seat = from
  do seat = (seat + 1) % s.hands.length
  while (!isMember(s, seat))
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

  const { flip } = state
  // 按牌面排，不按手牌的先后，免得从顺序看出是哪张
  const backs = (list: number[]): CardBack[] =>
    flip
      ? list
          .map((id) => backOf(flip, id))
          .sort((a, b) => faceRank(a) - faceRank(b))
          .map((id) => ({ color: cardOf(id).color, face: cardOf(id).face }))
      : []

  const canPlay = viewer !== 'spectator' && !state.result && inPlay(state, viewer)
  const jumpable = canPlay ? jumpableCards(state, viewer).filter((id) => !playable.includes(id)) : []
  const partners: UnoView['partners'] = {}
  const runs: UnoView['runs'] = {}
  const swaps: UnoView['swaps'] = {}
  for (const id of playable) {
    const others = partnersOf(state, state.turn, id)
    if (others.length > 0) partners[id] = others
    const run = runOf(state, state.turn, id)
    if (run.length > 0) runs[id] = run
  }
  for (const id of [...playable, ...jumpable]) {
    const rule = ids.length > 1 ? swapRule(cardOf(id), options) : null
    if (rule) swaps[id] = rule
  }

  let visiblePhase: UnoView['phase']
  if (phase.kind === 'drawn') visiblePhase = { kind: 'drawn', card: viewer === state.turn ? phase.card : null }
  // guilty 只有服务器知道，质疑之后才揭晓
  else if (phase.kind === 'penalty')
    visiblePhase = {
      kind: 'penalty',
      by: phase.by,
      count: phase.count,
      until: phase.last === 'wildColor' ? state.color : null,
      canChallenge: phase.guilty !== null,
    }
  else if (phase.kind === 'color') visiblePhase = { kind: 'color' }
  else visiblePhase = phase

  return {
    options,
    decks: state.decks,
    round: state.round,
    scores: state.scores,
    hand,
    handCounts: state.hands.map((cards, seat) => (inPlay(state, seat) ? cards.length : null)),
    openHands: options.openHands ? state.hands.map((cards) => cards.map(cardOf)) : null,
    done: state.done,
    outs: seatsWhere(state, (seat) => state.outs.includes(seat) || state.knocked[seat] === true),
    side: flip?.side ?? null,
    backs: flip ? state.hands.map((cards, seat) => (seat === viewer ? [] : backs(cards))) : null,
    drawPileBack: backs(state.drawPile.slice(-1))[0] ?? null,
    drawPileCount: state.drawPile.length,
    top: topCard(state),
    color: state.color,
    direction: state.direction,
    turn: state.turn,
    phase: visiblePhase,
    playable,
    jumpable,
    partners,
    runs,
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
