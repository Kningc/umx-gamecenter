import { expect, it } from 'vitest'
import { DECK } from '../cards.ts'
import type { Card } from '../rules.ts'
import { canToggle, nextStep, otherMode, select, toggle } from './selection.ts'
import { cardName } from './text.ts'

const find = (name: string): Card => DECK.find((card) => cardName(card) === name)!
const hand = ['红 3', '红 4', '红 5', '红 6', '红 7', '蓝 5', '绿 5', '万能牌'].map(find)
const [r3, r4, r5, r6, r7, b5, g5, wild] = hand.map((card) => card.id) as [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]
const run = [r3, r4, r5, r6, r7]
const view = {
  hand,
  partners: { [r5]: [b5, g5] },
  runs: Object.fromEntries(run.map((id) => [id, run])),
  swaps: { [r7]: 'must' as const },
  side: null,
}
const sorted = (cards: number[]) => [...cards].sort((a, b) => a - b)

it('点一张牌：能一起出的默认全选，同样的牌优先', () => {
  expect(select(view, r5)).toEqual({ cards: [r5, b5, g5], mode: 'same' })
  expect(select(view, r4)).toEqual({ cards: [r4, r3, r5, r6, r7], mode: 'run' })
  expect(select(view, b5)).toEqual({ cards: [b5], mode: 'same' })
})

it('两种都能出时可以换', () => {
  expect(otherMode(view, select(view, r5))).toBe('run')
  expect(otherMode(view, select(view, r5, 'run'))).toBe('same')
  expect(otherMode(view, select(view, r4))).toBeNull()
  expect(otherMode(view, { ...select(view, r5), confirmed: true })).toBeNull()
})

it('同样的牌一张一张加减', () => {
  const less = toggle(view, select(view, r5), b5)
  expect(less.cards).toEqual([r5, g5])
  expect(toggle(view, less, b5).cards).toEqual([r5, g5, b5])
})

it('顺子始终连着：去掉一张，它外侧的也去掉；加一张，中间的也加上', () => {
  const all = select(view, r4)
  const less = toggle(view, all, r6)
  expect(sorted(less.cards)).toEqual([r3, r4, r5])
  expect(sorted(toggle(view, less, r7).cards)).toEqual(run)
  // 去掉下面的
  expect(sorted(toggle(view, all, r3).cards)).toEqual([r4, r5, r6, r7])
})

it('顺子不够 3 张就只剩点的那张；再点又补足 3 张', () => {
  const one = toggle(view, select(view, r4), r5)
  expect(one.cards).toEqual([r4])
  expect(sorted(toggle(view, one, r5).cards)).toEqual([r4, r5, r6])
  // 到头了就往另一边补
  expect(sorted(toggle(view, { cards: [r7], mode: 'run' }, r6).cards)).toEqual([r5, r6, r7])
})

it('只能加减同一组的牌', () => {
  expect(canToggle(view, select(view, r5), b5)).toBe(true)
  expect(canToggle(view, select(view, r5), r4)).toBe(false)
  expect(canToggle(view, select(view, r5, 'run'), r4)).toBe(true)
  expect(canToggle(view, select(view, r5), r5)).toBe(false)
  expect(canToggle(view, { ...select(view, r5), confirmed: true }, b5)).toBe(false)
})

it('还差哪一步：先定牌和颜色，再选换牌的人', () => {
  expect(nextStep(view, select(view, wild))).toEqual({ kind: 'color', colors: ['red', 'yellow', 'green', 'blue'] })
  expect(nextStep(view, select(view, r5))).toEqual({ kind: 'color', colors: ['red', 'green', 'blue'] })
  expect(nextStep(view, { cards: [r5], mode: 'same' })).toEqual({ kind: 'confirm' })
  expect(nextStep(view, { cards: [r5], mode: 'same', confirmed: true })).toBeNull()
  expect(nextStep(view, { cards: [b5], mode: 'same' })).toBeNull()
})

it('单独出 7 要选人；顺子里的 7、一次出完时不用', () => {
  expect(nextStep(view, { cards: [r7], mode: 'run', confirmed: true })).toEqual({ kind: 'target', optional: false })
  expect(nextStep(view, { cards: [r7, r6, r5], mode: 'run', confirmed: true })).toBeNull()
  const last = { ...view, hand: [find('红 7')], runs: {} }
  expect(nextStep(last, { cards: [r7], mode: 'same' })).toBeNull()
})
