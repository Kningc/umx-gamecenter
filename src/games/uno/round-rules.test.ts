import { describe, expect, it } from 'vitest'
import { cardOf } from './cards.ts'
import type { UnoOptions } from './options.ts'
import { unoRules as rules, type UnoState } from './rules.ts'
import { act, counts, ctx, errorOf, held, jump, move, play, table } from './testkit.ts'

// 改变一局怎么结束、怎么算分的村规，以及顺子和明牌

const penaltyOf = (s: UnoState) => (s.phase.kind === 'penalty' ? s.phase.count : null)
/** n 张不同的牌，凑手牌张数用 */
const filler = (color: 'y' | 'g' | 'b', n: number) =>
  Array.from(
    { length: n },
    (_, i) => `${color}${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'S', 'R'][i % 11]}`,
  ).join(' ')

describe('手牌太多就出局', () => {
  const start = (cards: number, options: Partial<UnoOptions> = {}, players = 3) =>
    table({
      hands: ['r+2 r1 r2', filler('y', cards), 'g3 g4', 'g5 g6'].slice(0, players),
      top: 'r5',
      options: { mercy: 20, ...options },
    })

  it('摸到上限就出局：手牌洗回牌堆，轮到下一家', () => {
    const s = start(18)
    const result = act(s, 0, move(s, 0, 'play', 'r+2'))
    expect([result.state.outs, result.state.turn, counts(result.state)]).toEqual([[1], 2, [2, 0, 2]])
    expect(result.state.drawPile).toHaveLength(s.drawPile.length + 18)
    expect(result.events).toContainEqual({ type: 'out', seat: 1 })
    expect(result.events).not.toContainEqual({ type: 'skipped', seat: 1 })
    expect(rules.view(result.state, 0)).toMatchObject({ outs: [1], handCounts: [2, null, 2] })
  })

  it('差一张不出局', () => {
    expect(play(start(17), 0, 'r+2').outs).toEqual([])
  })

  it('罚牌途中到了上限，剩下的不用再摸', () => {
    const base = start(18, { stack: 'same' })
    const s: UnoState = { ...base, turn: 1, phase: { kind: 'penalty', by: 0, count: 8, last: 'draw2', guilty: null } }
    const { events } = act(s, 1, { type: 'accept' })
    expect(events[0]).toMatchObject({ type: 'drew', cards: { length: 2 } })
  })

  it('出局的人不能再操作，出牌和换牌都跳过他', () => {
    const s = play(start(18, { zero: 'pass', seven: 'must' }, 4), 0, 'r+2')
    expect(errorOf(s, 1, { type: 'draw' })).toBe('not_playing')
    expect(rules.view(s, 1)).toMatchObject({ playable: [], jumpable: [] })
    const later = table({
      hands: ['r7 r0 r1', '', 'g3 g4 g6'],
      top: 'r5',
      outs: [1],
      options: { seven: 'must', zero: 'pass' },
    })
    expect(errorOf(later, 0, move(later, 0, 'play', 'r7', { target: 1 }))).toBe('bad_target')
    expect(counts(play(later, 0, 'r0'))).toEqual([3, 0, 2])
    expect(play(later, 0, 'r1').turn).toBe(2)
  })

  it('正常摸牌、超时、被抓漏喊都会出局', () => {
    const drawing = { ...start(19), turn: 1 }
    expect(act(drawing, 1, { type: 'draw' }).state).toMatchObject({ outs: [1], turn: 2, phase: { kind: 'turn' } })
    expect(rules.timeout(drawing, ctx(drawing.deadline)).state).toMatchObject({ outs: [1], turn: 2 })
    const caught = { ...start(14, { unoPenalty: 7 }), exposed: [1] }
    expect(act(caught, 2, { type: 'catch' }).state).toMatchObject({ outs: [1], turn: 0 })
  })

  it('质疑成功让出 +4 的人出局，质疑的人照常出牌', () => {
    const s = table({ hands: [`W4 r1 ${filler('y', 16)}`, 'g3', 'g4'], top: 'r5', options: { mercy: 20 } })
    const after = act(play(s, 0, 'W4', { color: 'green' }), 1, { type: 'challenge' }).state
    expect([after.outs, after.turn, after.phase.kind]).toEqual([[0], 1, 'turn'])
  })

  it('罚完能出牌时，出局的人也不再出牌', () => {
    expect(play(start(18, { playAfterPenalty: true }), 0, 'r+2').turn).toBe(2)
  })

  it('只剩一个人时他赢，得到出局的人的分', () => {
    const s = play(start(18, {}, 2), 0, 'r+2')
    expect(s.result).toEqual({ winners: [0] })
    expect(s.scores[0]).toBe(s.lost[1])
    expect(s.lost[1]).toBeGreaterThanOrEqual(90)
  })

  it('后来有人出完时，也得到出局的人的分', () => {
    const s = table({ hands: ['r1', '', 'g3'], top: 'r5', outs: [1], lost: [0, 100, 0], options: { mercy: 20 } })
    expect(play(s, 0, 'r1').scores).toEqual([103, 0, 0])
  })

  it('一局结束时下家摸的罚牌只用来算分，不会出局', () => {
    const s = table({ hands: ['r+2', filler('y', 19)], top: 'r5', options: { mercy: 20 } })
    const after = play(s, 0, 'r+2')
    expect([after.outs, counts(after), after.result]).toEqual([[], [0, 21], { winners: [0] }])
  })
})

describe('血战到底', () => {
  const start = (
    hands: string[],
    options: Partial<UnoOptions> = {},
    extra: Partial<Omit<UnoState, 'hands' | 'options'>> = {},
  ) => table({ hands, top: 'r5', options: { playOn: true, ...options }, ...extra })

  it('有人出完，其他人接着打', () => {
    const s = start(['r1', 'r2 r3', 'r6 g4'])
    const { state, events } = act(s, 0, move(s, 0, 'play', 'r1'))
    expect([state.result, state.done, state.turn, state.phase.kind]).toEqual([null, [0], 1, 'turn'])
    expect(events).toContainEqual({ type: 'finished', seat: 0, place: 1 })
    expect(errorOf(state, 0, { type: 'draw' })).toBe('not_playing')
    expect(rules.view(state, 1)).toMatchObject({ done: [0], handCounts: [null, 2, 2] })
    // 轮次跳过他
    expect(play(state, 1, 'r2').turn).toBe(2)
    expect(play({ ...state, turn: 2 }, 2, 'r6').turn).toBe(1)
  })

  it('剩最后一个人时结束，给出完整名次', () => {
    const s = play(start(['', 'r2', 'g3 g4', ''], {}, { done: [3, 0], turn: 1 }), 1, 'r2')
    expect(rules.outcome(s)).toMatchObject({ winners: [3], ranking: [[3], [0], [1], [2]] })
  })

  it('最后一张的效果照常：跳过、反转、罚牌、叠加', () => {
    expect(play(start(['rS', 'r2 r3', 'g3 g4', 'g5 g6']), 0, 'rS').turn).toBe(2)
    expect(play(start(['rR', 'r2 r3', 'g3 g4', 'g5 g6']), 0, 'rR')).toMatchObject({ turn: 3, direction: -1 })
    expect(counts(play(start(['r+2', 'r2 r3', 'g3 g4']), 0, 'r+2'))).toEqual([0, 4, 2])
    const stacked = play(start(['r+2', 'g+2 r3', 'g3 g4'], { stack: 'same' }), 0, 'r+2')
    expect([stacked.turn, penaltyOf(stacked), stacked.done]).toEqual([1, 2, [0]])
    expect(penaltyOf(play(stacked, 1, 'g+2'))).toBe(4)
  })

  it('用反转出完，剩下两个人时不算跳过', () => {
    expect(play(start(['rR', 'r2 r3', 'g3 g4']), 0, 'rR').turn).toBe(2)
  })

  it('用 +4 出完不能质疑：他手里已经没有牌了', () => {
    const s = play(start(['W4', 'r2 r3', 'g3 g4']), 0, 'W4', { color: 'blue' })
    expect([s.turn, s.phase.kind, counts(s)]).toEqual([2, 'turn', [0, 6, 2]])
  })

  it('每个出完的人都得到当时其他人手里的分', () => {
    const s = play(start(['r1', 'r2', 'r9 g4']), 0, 'r1')
    expect(s.scores).toEqual([15, 0, 0])
    expect(play(s, 1, 'r2').scores).toEqual([15, 13, 0])
  })

  it('出局的人的分只给第一名', () => {
    const s = start(['r1', 'r2', 'r9', ''], { mercy: 20 }, { outs: [3], lost: [0, 0, 0, 100] })
    expect(play(play(s, 0, 'r1'), 1, 'r2').scores).toEqual([111, 9, 0, 0])
  })

  it('只剩最后一个人时，他要先摸完罚牌再算分', () => {
    const s = start(
      ['', 'r+2', 'g3 g4'],
      { stack: 'same' },
      { done: [0], turn: 1, drawPile: [cardOf(1).id, cardOf(2).id] },
    )
    const after = play(s, 1, 'r+2')
    expect(counts(after)).toEqual([0, 0, 4])
    expect(after.scores[1]).toBe(3 + 4 + 1 + 2)
  })

  it('没开这条规则时，出完就结束，不报名次', () => {
    const s = table({ hands: ['r1', 'r2', 'r9'], top: 'r5' })
    const { state, events } = act(s, 0, move(s, 0, 'play', 'r1'))
    expect(events.map((e) => e.type)).toEqual(['played', 'roundOver'])
    expect(rules.outcome(state)).toEqual({ winners: [0], scores: [11, 0, 0] })
  })

  it('计分赛制里，结算显示第一名和他的分', () => {
    const s = play(play(start(['r1', 'r2', 'r9 g4'], { target: 200 }), 0, 'r1'), 1, 'r2')
    expect(s.phase).toEqual({ kind: 'roundOver', winner: 0, points: 15 })
    const next = rules.timeout(s, ctx(s.deadline)).state
    expect([next.done, next.outs]).toEqual([[], []])
    expect(next.hands.every((hand) => hand.length >= 7)).toBe(true)
  })

  it('出局的人排在最后，越晚出局越靠前', () => {
    const s = start(['r1', '', '', 'g3 g4'], { mercy: 20 }, { outs: [2, 1] })
    expect(rules.outcome(play(s, 0, 'r1'))?.ranking).toEqual([[0], [3], [1], [2]])
  })

  it('谁也动不了时，手里分少的排前面，同分并列', () => {
    const base = start(['', 'b1', 'b9', 'g1'], {}, { done: [0], turn: 1, drawPile: [], stuckTurns: 2 })
    const s = act({ ...base, discard: [base.discard[0]!] }, 1, { type: 'draw' }).state
    expect(rules.outcome(s)).toMatchObject({ winners: [0], ranking: [[0], [1, 3], [2]] })
  })

  it('出完以后离开，名次还在；其他人走光了，也按名次结束', () => {
    const s = start(['', 'r2 r3', 'g3 g4'], {}, { done: [0], turn: 1 })
    const left = rules.leave(s, 0, ctx()).state
    expect([left.result, left.turn]).toEqual([null, 1])
    const ended = rules.leave(left, 1, ctx()).state
    expect(rules.outcome(ended)).toMatchObject({ winners: [0], ranking: [[0], [2]] })
  })

  it('传手牌、抓漏喊都不算出完的人', () => {
    const s = start(['', 'r0 r1', 'g3 g4 g6', 'g5'], { zero: 'pass' }, { done: [0], turn: 1 })
    expect(counts(play(s, 1, 'r0'))).toEqual([0, 1, 1, 3])
  })
})

describe('扣分制和淘汰制', () => {
  const start = (scoring: UnoOptions['scoring'], scores: number[], options: Partial<UnoOptions> = {}) =>
    table({ hands: ['r1', 'W', 'r9 r8'], top: 'r5', scores, options: { target: 200, scoring, ...options } })

  it('各自扣自己手里的分，赢的人不扣', () => {
    const s = play(start('penalty', [10, 20, 30]), 0, 'r1')
    expect([s.scores, s.result, s.phase]).toEqual([[10, 70, 47], null, { kind: 'roundOver', winner: 0, points: null }])
  })

  it('扣分制：有人到了就结束，扣得最少的赢，可以并列', () => {
    const s = play(start('penalty', [60, 150, 43]), 0, 'r1')
    expect(rules.outcome(s)).toEqual({ winners: [0, 2], ranking: [[0, 2], [1]], scores: [60, 200, 60] })
  })

  it('淘汰制：到了就淘汰，其他人继续，不再给他发牌', () => {
    const s = play(start('knockout', [60, 150, 0]), 0, 'r1')
    expect([s.result, s.knocked]).toEqual([null, [false, true, false]])
    const next = rules.timeout({ ...s, dealer: 0 }, ctx(s.deadline)).state
    expect(next.hands[1]).toEqual([])
    // 庄家也跳过他
    expect(next.dealer).toBe(2)
    expect(rules.view(next, 0)).toMatchObject({ outs: [1] })
    expect(errorOf(next, 1, { type: 'draw' })).toBe('not_playing')
  })

  it('淘汰制：剩最后一人赢；都到了就扣得最少的赢', () => {
    expect(play(start('knockout', [60, 150, 190]), 0, 'r1').result).toEqual({ winners: [0] })
    // 赢家不扣分，所以要僵局才会一起到
    const base = start('knockout', [199, 150, 190])
    const s = act(
      {
        ...base,
        hands: [[...base.hands[0]!], ...base.hands.slice(1)],
        color: 'blue',
        discard: [cardOf(9).id],
        drawPile: [],
        stuckTurns: 2,
      },
      0,
      { type: 'draw' },
    ).state
    expect([s.scores, s.result]).toEqual([[200, 200, 207], { winners: [0, 1] }])
  })

  it('出局的人按出局时的手牌扣分', () => {
    const base = table({
      hands: ['r1', '', 'g3'],
      top: 'r5',
      outs: [1],
      lost: [0, 120, 0],
      options: { target: 200, scoring: 'penalty', mercy: 20 },
    })
    expect(play(base, 0, 'r1').scores).toEqual([0, 120, 3])
  })

  it('中途离开的人不参加结算', () => {
    const s = {
      ...start('penalty', [60, 0, 150]),
      left: [false, true, false],
      hands: start('penalty', []).hands.map((h, i) => (i === 1 ? [] : h)),
    }
    const after = play({ ...s, scores: [60, 0, 190] }, 0, 'r1')
    expect(rules.outcome(after)).toMatchObject({ winners: [0], ranking: [[0], [2]] })
  })

  it('淘汰制里有人离开，只剩一人就赢', () => {
    const s = { ...start('knockout', [0, 200, 0]), knocked: [false, true, false] }
    expect(rules.leave(s, 0, ctx()).state.result).toEqual({ winners: [2] })
  })

  it('一局定胜负时，计分方式不起作用', () => {
    const s = play(start('penalty', [0, 0, 0], { target: 0 }), 0, 'r1')
    expect(rules.outcome(s)).toEqual({ winners: [0], scores: [67, 0, 0] })
  })
})

describe('同色顺子', () => {
  const start = (hand = 'r3 r4 r5 r7 b4 rS', options: Partial<UnoOptions> = {}, top = 'r9') =>
    table({ hands: [hand, 'y1 y2', 'y3 y4'], top, options: { run: true, ...options } })
  const values = (ids: number[]) => ids.map((id) => (cardOf(id).face as { value: number }).value)

  it('一起打出，从小到大放，最大的在上面', () => {
    const s = play(start(), 0, 'r3', { more: 'r5 r4' })
    expect([values(s.discard.slice(1)), s.color, s.turn, counts(s)[0]]).toEqual([[3, 4, 5], 'red', 1, 3])
  })

  it('接得上的那张最大时，反过来放', () => {
    const s = play(start('b3 b4 b9 b8 b7 r1', {}, 'r9'), 0, 'b9', { more: 'b7 b8' })
    expect([values(s.discard.slice(1)), s.color]).toEqual([[9, 8, 7], 'blue'])
  })

  it('告诉玩家每张牌所在的最长顺子；没有就不列', () => {
    const s = start('r3 r4 r5 r5 r7 r8 b6 rS')
    const { runs } = rules.view(s, 0)
    expect(values(runs[held(s, 0, 'r4')]!)).toEqual([3, 4, 5])
    // 两张红 5 各自都能用
    for (const id of s.hands[0]!.filter((i) => JSON.stringify(cardOf(i).face) === '{"kind":"number","value":5}'))
      expect(runs[id]).toContain(id)
    expect(runs[held(s, 0, 'r7')]).toBeUndefined()
    expect(runs[held(s, 0, 'rS')]).toBeUndefined()
    expect(rules.view(s, 1).runs).toEqual({})
  })

  it('不连着、颜色不同、不够 3 张、重复、没开规则，都不行', () => {
    const s = start('r3 r4 r4 r5 r7 b5 rS')
    for (const more of ['r4 r7', 'r4 b5', 'r4', 'r4 r4', 'r4 rS'])
      expect(errorOf(s, 0, move(s, 0, 'play', 'r3', { more })), more).toBe('not_together')
    const id = held(s, 0, 'r3')
    expect(errorOf(s, 0, { type: 'play', card: id, more: [held(s, 1, 'y1'), held(s, 1, 'y2')] })).toBe('not_together')
    // 别人手里的牌，即使正好连得上
    const theirs = table({ hands: ['r3 b1', 'r4 r5'], top: 'r9', options: { run: true } })
    const stolen = [held(theirs, 1, 'r4'), held(theirs, 1, 'r5')]
    expect(errorOf(theirs, 0, { type: 'play', card: held(theirs, 0, 'r3'), more: stolen })).toBe('not_together')
    const off = start('r3 r4 r5 r1', { run: false })
    expect(errorOf(off, 0, move(off, 0, 'play', 'r3', { more: 'r4 r5' }))).toBe('not_together')
    expect(rules.view(off, 0).runs).toEqual({})
  })

  it('领头的那张要接得上', () => {
    const s = start('b3 b4 b5 r1', {}, 'r4')
    expect(errorOf(s, 0, move(s, 0, 'play', 'b3', { more: 'b4 b5' }))).toBe('card_not_match')
    expect(play(s, 0, 'b4', { more: 'b3 b5' }).color).toBe('blue')
  })

  it('9 和 0 不相连，0 和 1 相连；最长 10 张', () => {
    const s = start('r8 r9 r0 r1 r2', {}, 'r5')
    expect(values(rules.view(s, 0).runs[held(s, 0, 'r0')]!)).toEqual([0, 1, 2])
    const all = start('r0 r1 r2 r3 r4 r5 r6 r7 r8 r9 b1', {}, 'rS')
    expect(counts(play(all, 0, 'r0', { more: 'r1 r2 r3 r4 r5 r6 r7 r8 r9' }))[0]).toBe(1)
  })

  it('顺子里的 7 和 0 不换手牌，也不用选人', () => {
    const s = start('r6 r7 r8 b1', { seven: 'must', zero: 'pass' })
    expect(counts(play(s, 0, 'r7', { more: 'r6 r8' }))).toEqual([1, 2, 2])
    const low = start('r0 r1 r2 b1', { zero: 'pass' })
    expect(counts(play(low, 0, 'r0', { more: 'r1 r2' }))).toEqual([1, 2, 2])
  })

  it('一次出完直接赢；打完剩一张要喊；摸到的那张不能组顺子', () => {
    expect(play(start('r3 r4 r5'), 0, 'r3', { more: 'r4 r5' }).result).toEqual({ winners: [0] })
    expect(play(start('r3 r4 r5 b1'), 0, 'r3', { more: 'r4 r5' }).exposed).toEqual([0])
    const base = table({ hands: ['b3 b4', 'y1'], top: 'r5', draw: 'b5', options: { run: true } })
    const s = act(base, 0, { type: 'draw' }).state
    expect(rules.view(s, 0).runs).toEqual({})
    expect(errorOf(s, 0, move(s, 0, 'play', 'b5', { more: 'b3 b4' }))).toBe('not_together')
  })

  it('抢顺子最上面那张也行', () => {
    const base = table({
      hands: ['r3 r4 r5 b1 b2', 'y1', 'r5 y2 y3'],
      top: 'r9',
      options: { run: true, jumpIn: 'number' },
    })
    expect(jump(play(base, 0, 'r3', { more: 'r4 r5' }), 2, 'r5').turn).toBe(0)
  })
})

describe('明牌', () => {
  const start = (openHands: boolean) => table({ hands: ['b1 b2', 'r3'], top: 'r5', draw: 'r9', options: { openHands } })

  it('所有人都看得到每个人的手牌；默认看不到', () => {
    for (const viewer of [0, 1, 'spectator'] as const) {
      expect(rules.view(start(true), viewer).openHands?.map((hand) => hand.map((c) => c.id))).toEqual(start(true).hands)
      expect(rules.view(start(false), viewer).openHands).toBeNull()
    }
  })

  it('摸到什么也公开；牌堆仍然看不到', () => {
    const { events } = act(start(true), 0, { type: 'draw' })
    expect(rules.redact(events[0]!, 1)).toMatchObject({ count: 1, cards: [{ color: 'red' }] })
    const s = start(true)
    expect(JSON.stringify(rules.view(s, 0))).not.toContain(`"id":${s.drawPile.at(-1)},`)
  })
})
