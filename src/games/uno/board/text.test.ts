import { expect, it } from 'vitest'
import { DECK, FLIP_DECK } from '../cards.ts'
import type { Card, UnoVisibleEvent } from '../rules.ts'
import { cardName, describe, othersInOrder, penaltyAmount, penaltyStatus, shortName, sortHand } from './text.ts'

const find = (name: string): Card => DECK.find((card) => cardName(card) === name)!
const nameOf = (seat: number) => ['甲', '乙', '丙'][seat]!

it('每种牌的名字都不同，颜色不同也分得清', () => {
  expect(new Set(DECK.map(cardName)).size).toBe(4 * 13 + 2)
  expect([find('红 5').color, find('万能 +4').color]).toEqual(['red', null])
})

it('手牌按颜色和大小排，和拿到的先后无关', () => {
  const hand = ['万能 +4', '蓝 +2', '红 9', '蓝 3', '红 0', '万能牌', '绿 跳过'].map(find)
  const sorted = sortHand(hand).map(cardName)
  expect(sorted).toEqual(['红 0', '红 9', '绿 跳过', '蓝 3', '蓝 +2', '万能牌', '万能 +4'])
  expect(sortHand([...hand].reverse()).map(cardName)).toEqual(sorted)
})

it('对手从自己的下一家开始排', () => {
  expect(othersInOrder(4, 2)).toEqual([3, 0, 1])
  expect(othersInOrder(3, null)).toEqual([0, 1, 2])
})

it.each<[UnoVisibleEvent, string]>([
  [{ type: 'played', seat: 0, cards: [find('红 5')], color: 'red', jumped: false }, '甲出了红 5'],
  [{ type: 'played', seat: 0, cards: [find('红 5')], color: 'red', jumped: true }, '甲抢出红 5'],
  [{ type: 'played', seat: 0, cards: [find('万能牌')], color: 'blue', jumped: false }, '甲出了万能牌，选了蓝色'],
  [
    { type: 'played', seat: 0, cards: [find('红 5'), find('蓝 5')], color: 'blue', jumped: false },
    '甲一起出了红 5、蓝 5，选了蓝色',
  ],
  [{ type: 'swapped', seat: 0, target: 2 }, '甲和丙换了手牌'],
  [{ type: 'drew', seat: 1, reason: 'draw2', count: 2, cards: null }, '乙摸了 2 张'],
  [{ type: 'drew', seat: 1, reason: 'turn', count: 1, cards: [find('绿 7')] }, '乙摸了 1 张：绿 7'],
  [{ type: 'caught', seat: 0, by: 2 }, '丙抓到甲没喊 UNO'],
  [{ type: 'challenged', seat: 1, target: 0, guilty: false }, '乙质疑失败'],
  [{ type: 'penaltyPassed', seat: 2, count: 6 }, '罚牌轮到丙，共 6 张'],
  [{ type: 'flipped', side: 'dark', top: FLIP_DECK.dark[0]! }, '翻到反面，桌面是粉 1'],
  [{ type: 'skippedAll', seat: 0 }, '其他人都被跳过，甲再出一张'],
  [{ type: 'roundOver', winner: 2, points: 87 }, '丙赢了这一局，得 87 分'],
  [{ type: 'roundOver', winner: 2, points: null }, '丙赢了这一局'],
  [{ type: 'finished', seat: 1, place: 2 }, '乙出完了，第 2 名'],
  [{ type: 'out', seat: 0 }, '甲手牌太多，出局'],
])('事件 %#：%s', (event, text) => {
  expect(describe(event, nameOf)).toBe(text)
})

it('被罚时只说真正能做的选择', () => {
  const phase = { count: 6, until: null, canChallenge: false } as const
  expect(penaltyStatus(phase, false, '甲')).toBe('甲罚你摸 6 张')
  expect(penaltyStatus(phase, true, '甲')).toBe('甲罚你摸 6 张，亮着的牌能挡')
  expect(penaltyStatus({ ...phase, count: 4, canChallenge: true }, false, '甲')).toBe(
    '甲罚你摸 4 张。觉得对方违规就质疑',
  )
})

it('翻转牌组：每一面的牌名都不同，也能按颜色排', () => {
  for (const deck of [FLIP_DECK.light, FLIP_DECK.dark]) expect(new Set(deck.map(cardName)).size).toBe(4 * 13 + 2)
  const dark = ['万能抽色', '紫 1', '粉 +5', '粉 9', '粉 全员跳过', '万能牌'].map(
    (name) => FLIP_DECK.dark.find((card) => cardName(card) === name)!,
  )
  expect(sortHand(dark).map(cardName)).toEqual(['粉 9', '粉 +5', '粉 全员跳过', '紫 1', '万能牌', '万能抽色'])
})

it('万能抽色说的是摸到哪种颜色为止', () => {
  expect(penaltyAmount({ count: 1, until: 'teal' })).toBe('摸到青色为止')
  expect(penaltyAmount({ count: 2, until: 'teal' })).toBe('摸到 2 张青色为止')
})

it('句子里的昵称太长就截短，不会切坏表情', () => {
  expect(shortName('小红')).toBe('小红')
  expect(shortName('一二三四五六')).toBe('一二三四五六')
  expect(shortName('一二三四五六七')).toBe('一二三四五…')
  expect(shortName('🐼🐼🐼🐼🐼🐼🐼')).toBe('🐼🐼🐼🐼🐼…')
})
