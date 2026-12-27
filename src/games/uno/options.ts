import { type Card, DECK, isPenalty, type PenaltyKind } from './cards.ts'
import { unoMeta } from './meta.ts'

/** 每一项的含义见 meta.ts 里的说明 */
export interface UnoOptions {
  /** 0 表示一局定胜负，否则是获胜所需的分数 */
  target: number
  /** target 为 0 时不起作用 */
  scoring: 'winner' | 'penalty' | 'knockout'
  turnSeconds: number
  deck: 'classic' | 'flip'
  stack: 'none' | 'same' | 'up' | 'color' | 'any'
  deflect: 'none' | 'reverse' | 'both'
  wild4: 'challenge' | 'free' | 'strict'
  playAfterPenalty: boolean
  draw: 'one' | 'five' | 'until'
  mustPlayDrawn: boolean
  mustPlay: boolean
  jumpIn: 'none' | 'number' | 'colored' | 'any'
  multi: 'one' | 'pair' | 'number' | 'symbol'
  run: boolean
  seven: 'none' | 'must' | 'may'
  zero: 'none' | 'pass' | 'swap'
  /** 0 表示不用喊 */
  unoPenalty: number
  lastCard: 'any' | 'colored' | 'numberOrDraw' | 'number'
  /** 手牌到这个数就出局，0 表示不会 */
  mercy: number
  /** 有人出完后，其他人接着打 */
  playOn: boolean
  handSize: number
  /** 约定的副数；不够发时实际会多用一副，见 decksFor */
  decks: number
  firstCard: 'effect' | 'plain' | 'number'
  openHands: boolean
  reverseTwo: 'skip' | 'none'
}

/** 只接受 meta 里列出的值，其余一律用默认值 */
export function parseOptions(raw: unknown): UnoOptions {
  const given = (raw ?? {}) as Record<string, unknown>
  const entries = unoMeta.options.map((field) => {
    const value = given[field.key]
    return [field.key, field.choices.some((choice) => choice.value === value) ? value : field.default]
  })
  return Object.fromEntries(entries) as UnoOptions
}

export const DRAW_LIMIT: Record<UnoOptions['draw'], number> = { one: 1, five: 5, until: Number.POSITIVE_INFINITY }

/** 只剩这一张时，能不能用它结束 */
export function canFinishWith(card: Card, rule: UnoOptions['lastCard']): boolean {
  const { kind } = card.face
  switch (rule) {
    case 'any':
      return true
    case 'colored':
      return card.color !== null
    case 'numberOrDraw':
      return kind === 'number' || isPenalty(kind)
    case 'number':
      return kind === 'number'
  }
}

/** 发完牌，一副至少要剩这么多，否则很快就没牌可摸 */
const MIN_LEFT = 35

/** 实际用几副牌。翻转牌组只多 4 张，按同样的标准算 */
export const decksFor = (options: UnoOptions, seatCount: number) =>
  DECK.length - seatCount * options.handSize < MIN_LEFT ? 2 : options.decks

/** 桌上这张牌能不能被抢 */
export function canJumpOn(top: Card, rule: UnoOptions['jumpIn']): boolean {
  if (rule === 'none') return false
  if (rule === 'number') return top.face.kind === 'number'
  return rule === 'any' || top.color !== null
}

/**
 * 罚牌要不要停下来等。能叠、能挡、能抢时都要等。
 * 只看规则，不看手牌：直接罚就等于告诉别人他没有能应对的牌。
 */
export const penaltyWaits = (options: UnoOptions, last: PenaltyKind, top: Card) =>
  (options.stack !== 'none' && last !== 'wildColor') || options.deflect !== 'none' || canJumpOn(top, options.jumpIn)

/** 这张牌打出后，要不要和一个人换手牌 */
export function swapRule(card: Card, options: UnoOptions): 'must' | 'may' | null {
  if (card.face.kind !== 'number') return null
  if (card.face.value === 7 && options.seven !== 'none') return options.seven
  if (card.face.value === 0 && options.zero === 'swap') return 'must'
  return null
}
