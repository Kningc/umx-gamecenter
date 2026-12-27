import type { Seat } from '../../engine/types.ts'
import { type Card, type Color, cardOf, goesWith, identical, matches } from './cards.ts'
import { canFinishWith, canJumpOn } from './options.ts'
import type { PenaltyPhase, UnoState } from './rules.ts'

// 判断现在能不能这样出牌。只读状态，不修改

export const topCard = (s: UnoState): Card => cardOf(s.discard.at(-1)!)

export const hasColor = (s: UnoState, seat: Seat, color: Color | null) =>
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
export function mismatch(s: UnoState, seat: Seat, card: Card): string | null {
  if (!matches(card, topCard(s), s.color)) return 'card_not_match'
  if (card.face.kind === 'wild4' && s.options.wild4 === 'strict' && hasColor(s, seat, s.color))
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
  return cardOf(id).face.kind === 'wild4' && s.options.wild4 === 'challenge' && hasColor(s, seat, s.color)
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
