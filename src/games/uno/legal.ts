import type { Seat } from '../../engine/types.ts'
import { type Card, type Color, cardOf, goesWith, identical, isPenaltyWild, matches } from './cards.ts'
import { canFinishWith, canJumpOn } from './options.ts'
import type { PenaltyPhase, UnoState } from './rules.ts'

// 判断现在能不能这样出牌。只读状态，不修改

/** 顺子至少几张 */
const MIN_RUN = 3

export const topCard = (s: UnoState): Card => cardOf(s.discard.at(-1)!)

export const hasColor = (s: UnoState, seat: Seat, color: Color | null) =>
  color !== null && s.hands[seat]!.some((id) => cardOf(id).color === color)

/** 被罚时，这张牌能不能把罚牌推给别人 */
function answersPenalty(s: UnoState, phase: PenaltyPhase, card: Card): boolean {
  const { stack, deflect } = s.options
  const { last } = phase
  const sameColor = card.color === s.color
  // 反面的 +5 和万能抽色自成一类，不和别的罚牌互相压
  const small = last === 'draw2' || last === 'draw1'
  const big = last === 'wild4' || last === 'wild2'
  switch (card.face.kind) {
    case 'draw2':
    case 'draw1':
      if (stack === 'none') return false
      return small || (big && (stack === 'any' || (stack === 'color' && sameColor)))
    case 'wild4':
    case 'wild2':
      return stack !== 'none' && (big || (small && stack !== 'same'))
    case 'draw5':
      return stack !== 'none' && last === 'draw5'
    case 'reverse':
      return deflect !== 'none' && sameColor
    case 'skip':
      return deflect === 'both' && sameColor
    default:
      return false
  }
}

/** 正常出牌时，这张牌为什么接不上；能接就返回 null */
export function mismatch(s: UnoState, seat: Seat, card: Card): string | null {
  if (!matches(card, topCard(s), s.color)) return 'card_not_match'
  if (isPenaltyWild(card.face.kind) && s.options.wild4 === 'strict' && hasColor(s, seat, s.color))
    return 'wild4_not_allowed'
  return null
}

/** 轮到 seat 时，手里的这张牌为什么不能出；能出就返回 null */
export function whyNot(s: UnoState, seat: Seat, card: Card): string | null {
  if (s.phase.kind === 'penalty') {
    if (!answersPenalty(s, s.phase, card)) return 'cannot_answer'
  } else {
    const problem = mismatch(s, seat, card)
    if (problem) return problem
  }
  if (s.hands[seat]!.length === 1 && !canFinishWith(card, s.options.lastCard)) return 'last_card_not_allowed'
  return null
}

export const playableCards = (s: UnoState, seat: Seat) =>
  s.hands[seat]!.filter((id) => whyNot(s, seat, cardOf(id)) === null)

/** 摸到能出的牌之后，能不能留下。不能逼人违规出 +4，所以那种情况总是可以留下。 */
export function canKeep(s: UnoState, seat: Seat, id: number): boolean {
  if (!s.options.mustPlayDrawn) return true
  return isPenaltyWild(cardOf(id).face.kind) && s.options.wild4 === 'challenge' && hasColor(s, seat, s.color)
}

/** 不管轮到谁，手里哪些牌现在能抢出来 */
export function jumpableCards(s: UnoState, seat: Seat): number[] {
  const { kind } = s.phase
  const top = topCard(s)
  if ((kind !== 'turn' && kind !== 'penalty') || !canJumpOn(top, s.options.jumpIn)) return []
  const hand = s.hands[seat]!
  const fits = (id: number) => identical(cardOf(id), top)
  return hand.filter((id) => fits(id) && (hand.length > 1 || canFinishWith(cardOf(id), s.options.lastCard)))
}

/** 能和 lead 一次打出的其他牌。摸到的那张只能单独出 */
export function partnersOf(s: UnoState, seat: Seat, lead: number): number[] {
  if (s.phase.kind === 'drawn') return []
  const hand = s.hands[seat]!
  const card = cardOf(lead)
  const partners = hand.filter((id) => id !== lead && goesWith(card, cardOf(id), s.options.multi))
  // 全打出去就结束了，而这种牌不能用来结束时，留一张在手里
  const finishing = partners.length + 1 === hand.length && !canFinishWith(card, s.options.lastCard)
  return finishing ? partners.slice(1) : partners
}

/** 手里包含 lead 的最长同色顺子，从小到大；不够 3 张就是空的。同样的牌有两张时只取一张 */
export function runOf(s: UnoState, seat: Seat, lead: number): number[] {
  if (!s.options.run || s.phase.kind === 'drawn') return []
  const { color, face } = cardOf(lead)
  if (face.kind !== 'number') return []
  const byValue = new Map<number, number>()
  for (const id of s.hands[seat]!) {
    const card = cardOf(id)
    if (card.color === color && card.face.kind === 'number') byValue.set(card.face.value, id)
  }
  byValue.set(face.value, lead)
  let from = face.value
  while (byValue.has(from - 1)) from--
  const run: number[] = []
  for (let value = from; byValue.has(value); value++) run.push(byValue.get(value)!)
  return run.length >= MIN_RUN ? run : []
}

/** 这几张是不是手里的一条同色顺子，先后不限 */
export function isRun(s: UnoState, seat: Seat, ids: number[]): boolean {
  if (!s.options.run || s.phase.kind === 'drawn' || ids.length < MIN_RUN) return false
  if (!ids.every((id) => s.hands[seat]!.includes(id))) return false
  const cards = ids.map(cardOf)
  const values = cards.flatMap(({ face }) => (face.kind === 'number' ? [face.value] : [])).sort((a, b) => a - b)
  return (
    values.length === ids.length &&
    cards.every((card) => card.color === cards[0]!.color) &&
    values.every((value, i) => value === values[0]! + i)
  )
}
