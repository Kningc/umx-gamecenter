import { describe, expect, it } from 'vitest'
import { createRng } from '../../engine/rng.ts'
import type { Seat } from '../../engine/types.ts'
import { cardOf } from './cards.ts'
import type { UnoOptions } from './options.ts'
import { unoRules as rules, type UnoState } from './rules.ts'
import { act, counts, ctx, errorOf, held, jump, move, play, T0, table } from './testkit.ts'

// 改变怎么出牌的村规：抢出、一次出多张、换手牌、发牌

const penaltyOf = (s: UnoState) => (s.phase.kind === 'penalty' ? s.phase.count : null)
const jumpError = (s: UnoState, seat: Seat, code: string) =>
  errorOf(s, seat, move(s, seat, 'jump', code, { color: 'red' }))
const hand = (s: UnoState, seat: Seat) => [...s.hands[seat]!].sort((a, b) => a - b)

describe('抢出', () => {
  const start = (jumpIn: UnoOptions['jumpIn'] = 'colored', options: Partial<UnoOptions> = {}) =>
    table({
      hands: ['r7 r1 r2', 'g3 g4 g6', 'r7 b7 r9', 'y1 y2 y3'],
      top: 'r5',
      options: { jumpIn, ...options },
    })

  it('不用轮到自己，抢完从抢的人的下家继续', () => {
    const s = play(start(), 0, 'r7')
    expect(s.turn).toBe(1)
    const result = act(s, 2, move(s, 2, 'jump', 'r7'))
    expect([result.state.turn, counts(result.state)]).toEqual([3, [2, 3, 2, 3]])
    expect(result.state.deadline).toBe(T0 + 30_000)
    expect(result.events[0]).toMatchObject({ type: 'played', seat: 2, jumped: true })
  })

  it('必须颜色和数字都一样，牌要真的在手里', () => {
    const s = play(start(), 0, 'r7')
    expect(jumpError(s, 2, 'b7')).toBe('cannot_jump')
    expect(jumpError(s, 2, 'r9')).toBe('cannot_jump')
    expect(errorOf(s, 3, move(s, 2, 'jump', 'r7'))).toBe('no_such_card')
  })

  it('只有自己知道能抢；没开这条规则就不能抢', () => {
    const s = play(start(), 0, 'r7')
    expect(rules.view(s, 2).jumpable).toEqual([held(s, 2, 'r7')])
    for (const viewer of [0, 1, 3, 'spectator'] as const) expect(rules.view(s, viewer).jumpable).toEqual([])
    const off = play(start('none'), 0, 'r7')
    expect(rules.view(off, 2).jumpable).toEqual([])
    expect(jumpError(off, 2, 'r7')).toBe('cannot_jump')
  })

  it.each<[UnoOptions['jumpIn'], string[]]>([
    ['none', []],
    ['number', ['r1']],
    ['colored', ['r1', 'rS', 'rR']],
    ['any', ['r1', 'rS', 'rR', 'W', 'W4']],
  ])('%s：能抢的是 %j', (jumpIn, expected) => {
    const able = ['r1', 'rS', 'rR', 'W', 'W4'].filter((code) => {
      const base = table({ hands: [`${code} g1 g2`, 'b1 b2', `${code} b3 b4`, 'b6'], top: 'r5', options: { jumpIn } })
      const s = play(base, 0, code, { color: 'red' })
      return jumpError(s, 2, code) === null
    })
    expect(able).toEqual(expected)
  })

  it('刚出牌的人可以接着抢自己的；轮到的人直接出就行，不重复列', () => {
    const s = play(table({ hands: ['r7 r7 r1', 'r3'], top: 'r5', options: { jumpIn: 'colored' } }), 0, 'r7')
    expect(jump(s, 0, 'r7').turn).toBe(1)
    const mine = { ...play(start(), 0, 'r7'), turn: 2 }
    expect(rules.view(mine, 2).playable).toContain(held(mine, 2, 'r7'))
    expect(rules.view(mine, 2).jumpable).toEqual([])
  })

  it('抢跳过：只跳过抢的人的下家', () => {
    const base = table({ hands: ['rS r1 r2', 'g3', 'g4', 'rS y1 y2'], top: 'r5', options: { jumpIn: 'colored' } })
    expect(jump(play(base, 0, 'rS'), 3, 'rS').turn).toBe(1)
  })

  it('抢反转：方向再变一次', () => {
    const base = table({ hands: ['rR r1 r2', 'g3', 'rR y1 y2', 'g4'], top: 'r5', options: { jumpIn: 'colored' } })
    const s = jump(play(base, 0, 'rR'), 2, 'rR')
    expect([s.turn, s.direction]).toEqual([3, 1])
  })

  describe('抢 +2', () => {
    const base = (options: Partial<UnoOptions>) =>
      play(
        table({
          hands: ['r+2 r1 r2', 'g3 g4', 'r+2 y1 y2', 'g6 g7'],
          top: 'r5',
          options: { jumpIn: 'colored', ...options },
        }),
        0,
        'r+2',
      )

    it('先停下来等，被罚的人自己点接受', () => {
      const s = base({})
      expect([s.turn, penaltyOf(s)]).toEqual([1, 2])
      expect(counts(act(s, 1, { type: 'accept' }).state)).toEqual([2, 4, 3, 2])
    })

    it('不能叠加时，前一张失效，只罚抢的人的下家', () => {
      const s = jump(base({}), 2, 'r+2')
      expect([s.turn, penaltyOf(s), counts(s)]).toEqual([3, 2, [2, 2, 2, 2]])
    })

    it('能叠加时，累加给抢的人的下家', () => {
      expect(penaltyOf(jump(base({ stack: 'same' }), 2, 'r+2'))).toBe(4)
    })

    it('只能抢数字牌时，不用停下来等', () => {
      expect(counts(base({ jumpIn: 'number' }))).toEqual([2, 4, 3, 2])
    })

    it('被罚的人自己有一样的，也可以抢出来推给下家', () => {
      const s = table({ hands: ['r+2 r1 r2', 'r+2 g4', 'g6'], top: 'r5', options: { jumpIn: 'colored' } })
      const after = jump(play(s, 0, 'r+2'), 1, 'r+2')
      expect([after.turn, penaltyOf(after)]).toEqual([2, 2])
    })

    it('推罚牌的人走了，别人还能抢，所以继续等', () => {
      expect(penaltyOf(rules.leave(base({}), 0, ctx()).state)).toBe(2)
    })
  })

  it('抢用来挡罚牌的跳过：罚牌继续往后推', () => {
    const base = table({
      hands: ['r+2 r1 r2', 'rS g4 g6', 'g7', 'rS y1 y2'],
      top: 'r5',
      options: { jumpIn: 'colored', deflect: 'both' },
    })
    const s = jump(play(play(base, 0, 'r+2'), 1, 'rS'), 3, 'rS')
    expect([s.turn, penaltyOf(s)]).toEqual([0, 2])
  })

  it('抢 +4：可以换颜色，不能质疑', () => {
    const base = table({ hands: ['W4 b1 b2', 'g3', 'W4 y1 y2', 'g4'], top: 'r5', options: { jumpIn: 'any' } })
    const s = play(base, 0, 'W4', { color: 'red' })
    expect(errorOf(s, 2, { type: 'jump', card: held(s, 2, 'W4') })).toBe('color_required')
    const after = jump(s, 2, 'W4', { color: 'blue' })
    expect([after.color, penaltyOf(after), rules.view(after, 3).phase]).toEqual([
      'blue',
      4,
      { kind: 'penalty', by: 2, count: 4, until: null, canChallenge: false },
    ])
  })

  it('罚牌已经摸走之后再抢 +4，也不能质疑', () => {
    const base = table({ hands: ['W4 b1 b2', 'g3', 'W4 r1 y2', 'g4'], top: 'r5', options: { jumpIn: 'any' } })
    const taken = act(play(base, 0, 'W4', { color: 'red' }), 1, { type: 'accept' }).state
    const s = jump(taken, 2, 'W4', { color: 'blue' })
    expect(rules.view(s, 3).phase).toEqual({ kind: 'penalty', by: 2, count: 4, until: null, canChallenge: false })
  })

  it('选颜色、摸到牌还没决定时不能抢', () => {
    const color = table({ hands: ['b1', 'W b2'], top: 'W', phase: { kind: 'color' }, options: { jumpIn: 'any' } })
    expect(jumpError(color, 1, 'W')).toBe('cannot_jump')
    const base = table({ hands: ['b1 b2', 'g3', 'r5 b3'], top: 'r5', draw: 'r9', options: { jumpIn: 'any' } })
    expect(jumpError(base, 2, 'r5')).toBeNull()
    expect(jumpError(act(base, 0, { type: 'draw' }).state, 2, 'r5')).toBe('cannot_jump')
  })

  it('最后一张可以抢出来直接赢，但要符合最后一张的规则', () => {
    const last = (code: string, lastCard: UnoOptions['lastCard']) =>
      play(
        table({ hands: [`${code} r1 r2`, 'g3', code], top: 'r5', options: { jumpIn: 'colored', lastCard } }),
        0,
        code,
      )
    expect(jump(last('r7', 'number'), 2, 'r7').result).toEqual({ winners: [2] })
    expect(jumpError(last('rS', 'number'), 2, 'rS')).toBe('cannot_jump')
    expect(jump(last('rS', 'any'), 2, 'rS').result).toEqual({ winners: [2] })
  })

  it('抢完剩一张也要喊 UNO；上一个漏喊的人就安全了', () => {
    const s = play(table({ hands: ['r7 r1', 'g3 g4', 'r7 b9'], top: 'r5', options: { jumpIn: 'colored' } }), 0, 'r7')
    expect(s.exposed).toEqual([0])
    expect(jump(s, 2, 'r7').exposed).toEqual([2])
    expect(jump(s, 2, 'r7', { uno: true }).exposed).toEqual([])
  })

  it('离开的人、结束以后都不能抢', () => {
    const s = play(start(), 0, 'r7')
    expect(rules.view({ ...s, left: [false, false, true, false] }, 2).jumpable).toEqual([])
    expect(rules.view({ ...s, result: { winners: [0] } }, 2).jumpable).toEqual([])
  })
})

describe('一次出多张', () => {
  const start = (multi: UnoOptions['multi'], cards = 'r7 r7 b7 g7 r1 r2', options: Partial<UnoOptions> = {}) =>
    table({ hands: [cards, 'y1 y2 y3', 'y4 y6 y8', 'g1 g2 g3'], top: 'r5', options: { multi, ...options } })
  const names = (ids: number[]) =>
    ids.map((id) => `${cardOf(id).color?.[0]}${(cardOf(id).face as { value: number }).value}`).sort()

  it.each<[UnoOptions['multi'], string[]]>([
    ['one', []],
    ['pair', ['r7']],
    ['number', ['b7', 'g7', 'r7']],
    ['symbol', ['b7', 'g7', 'r7']],
  ])('%s：红 7 能带上 %j', (multi, expected) => {
    const s = start(multi)
    const partners = rules.view(s, 0).partners[held(s, 0, 'r7')] ?? []
    expect(names(partners)).toEqual(expected)
    expect(rules.view(s, 1).partners).toEqual({})
  })

  it('一起打出，颜色从里面选；没选就按第一张', () => {
    const s = start('number')
    const blue = play(s, 0, 'r7', { more: 'b7 g7', color: 'blue' })
    expect([blue.color, cardOf(blue.discard.at(-1)!).color, blue.turn, counts(blue)[0]]).toEqual(['blue', 'blue', 1, 3])
    expect(blue.discard).toHaveLength(4)
    expect(play(s, 0, 'r7', { more: 'b7' }).color).toBe('red')
    expect(play(s, 0, 'r7', { more: 'b7', color: 'yellow' }).color).toBe('red')
  })

  it('接不上的牌不能领头；不是一组的、重复的都拒绝', () => {
    const s = start('number')
    expect(errorOf(s, 0, move(s, 0, 'play', 'b7', { more: 'r7' }))).toBe('card_not_match')
    expect(errorOf(s, 0, move(s, 0, 'play', 'r7', { more: 'r1' }))).toBe('not_together')
    const [a, b] = [held(s, 0, 'r7'), held(s, 0, 'b7')]
    expect(errorOf(s, 0, { type: 'play', card: a, more: [b, b] })).toBe('not_together')
    expect(errorOf(s, 0, { type: 'play', card: a, more: [a] })).toBe('not_together')
    expect(errorOf(s, 0, { type: 'play', card: a, more: [held(s, 1, 'y1')] })).toBe('not_together')
    const pair = start('pair')
    expect(errorOf(pair, 0, move(pair, 0, 'play', 'r7', { more: 'b7' }))).toBe('not_together')
  })

  it('同数字不包括功能牌', () => {
    const s = start('number', 'rS bS r1')
    expect(rules.view(s, 0).partners).toEqual({})
  })

  it('功能牌效果累加：两张跳过跳两人，两张 +2 罚四张', () => {
    expect(play(start('symbol', 'rS bS r1 r2'), 0, 'rS', { more: 'bS' }).turn).toBe(3)
    expect(counts(play(start('symbol', 'r+2 b+2 r1 r2'), 0, 'r+2', { more: 'b+2' }))).toEqual([2, 7, 3, 3])
    const wild4 = play(start('symbol', 'W4 W4 b1 b2'), 0, 'W4', { more: 'W4', color: 'green' })
    expect([wild4.color, penaltyOf(wild4)]).toEqual(['green', 8])
    // 质疑失败还是只多摸两张
    expect(counts(act(wild4, 1, { type: 'challenge' }).state)[1]).toBe(3 + 8 + 2)
  })

  it('反转：双数等于没转，单数转一次', () => {
    const two = play(start('symbol', 'rR bR r1 r2'), 0, 'rR', { more: 'bR' })
    expect([two.turn, two.direction]).toEqual([1, 1])
    const three = play(start('symbol', 'rR bR gR r1 r2'), 0, 'rR', { more: 'bR gR' })
    expect([three.turn, three.direction]).toEqual([3, -1])
    const duel = table({ hands: ['rR bR r1 r2', 'y1'], top: 'r5', options: { multi: 'symbol' } })
    expect(play(duel, 0, 'rR', { more: 'bR' }).turn).toBe(1)
  })

  it('两张变色只算一张', () => {
    const s = play(start('symbol', 'W W r1 r2'), 0, 'W', { more: 'W', color: 'blue' })
    expect([s.turn, s.color, counts(s)[0]]).toEqual([1, 'blue', 2])
  })

  it('叠加、挡罚牌时也能出多张；跳过绕一圈也不会罚到自己', () => {
    const options = { stack: 'same', deflect: 'both' } as const
    const stacked = { ...start('symbol', 'g+2 b+2 r1', options), turn: 0 }
    const facing: UnoState = {
      ...stacked,
      phase: { kind: 'penalty', by: 3, count: 2, last: 'draw2', guilty: null },
    }
    expect(penaltyOf(play(facing, 0, 'g+2', { more: 'b+2' }))).toBe(6)
    const four = play({ ...start('symbol', 'rS bS r1', options), phase: facing.phase }, 0, 'rS', { more: 'bS' })
    expect([four.turn, penaltyOf(four)]).toEqual([2, 2])
    const duel = table({ hands: ['rS bS r1', 'y1'], top: 'r+2', options: { multi: 'symbol', ...options } })
    const s = play({ ...duel, phase: { ...facing.phase, by: 1 } as UnoState['phase'] }, 0, 'rS', { more: 'bS' })
    expect([s.turn, penaltyOf(s)]).toEqual([1, 2])
  })

  it('一次出完直接赢，不用喊；打完剩一张要喊', () => {
    expect(play(start('number', 'r7 b7'), 0, 'r7', { more: 'b7' }).result).toEqual({ winners: [0] })
    expect(play(start('number', 'r7 b7 g1'), 0, 'r7', { more: 'b7' }).exposed).toEqual([0])
    // 剩一对时不提示要喊，否则等于告诉别人他手里是一对
    expect(play(start('number', 'r1 b7 g7'), 0, 'r1').exposed).toEqual([])
  })

  it('不能用功能牌结束时，一对功能牌只能先出一张', () => {
    const s = start('symbol', 'rS bS', { lastCard: 'number' })
    expect(rules.view(s, 0).partners).toEqual({})
    expect(errorOf(s, 0, move(s, 0, 'play', 'rS', { more: 'bS' }))).toBe('not_together')
    expect(counts(play(s, 0, 'rS'))[0]).toBe(1)
  })

  it('摸到的那张只能单独出', () => {
    const base = table({ hands: ['b7 b1', 'y1'], top: 'r5', draw: 'r7', options: { multi: 'number' } })
    const s = act(base, 0, { type: 'draw' }).state
    expect(rules.view(s, 0).partners).toEqual({})
    expect(errorOf(s, 0, move(s, 0, 'play', 'r7', { more: 'b7' }))).toBe('not_together')
  })
})

describe('换手牌', () => {
  const start = (options: Partial<UnoOptions>, mine = 'r7 r0 r1 r2') =>
    table({ hands: [mine, 'y1', 'y2 y3', 'y4 y6 y8 y9 b1'], top: 'r5', options })

  it('出 7：和选的人换全部手牌，轮次不变', () => {
    const s = start({ seven: 'must' })
    const result = act(s, 0, move(s, 0, 'play', 'r7', { target: 2 }))
    expect(hand(result.state, 0)).toEqual(hand(s, 2))
    expect(hand(result.state, 2)).toEqual(hand(s, 0).filter((id) => id !== held(s, 0, 'r7')))
    expect(result.state.turn).toBe(1)
    expect(result.events).toContainEqual({ type: 'swapped', seat: 0, target: 2 })
  })

  it('必须换时要选人；不能选自己、离开的人和不存在的人', () => {
    const s = { ...start({ seven: 'must' }), left: [false, false, false, true] }
    for (const target of [undefined, 0, 3, 9])
      expect(errorOf(s, 0, { type: 'play', card: held(s, 0, 'r7'), ...(target === undefined ? {} : { target }) })).toBe(
        'bad_target',
      )
  })

  it('可以换时，不选人就是不换', () => {
    const s = start({ seven: 'may' })
    expect(counts(play(s, 0, 'r7'))).toEqual([3, 1, 2, 5])
    expect(counts(play(s, 0, 'r7', { target: 3 }))).toEqual([5, 1, 2, 3])
  })

  it('哪些牌要选人，看得到；没开这条规则时选了人也不起作用', () => {
    const s = start({ seven: 'may', zero: 'swap' })
    expect(rules.view(s, 0).swaps).toEqual({ [held(s, 0, 'r7')]: 'may', [held(s, 0, 'r0')]: 'must' })
    expect(rules.view(s, 1).swaps).toEqual({})
    expect(counts(play(start({}), 0, 'r7', { target: 3 }))).toEqual([3, 1, 2, 5])
    for (const zero of ['none', 'swap'] as const)
      expect(counts(play(start({ zero }, 'r0 r1 r2 r3'), 0, 'r0', { target: 1 }))[1]).toBe(zero === 'none' ? 1 : 3)
    expect(play(start({ seven: 'must' }), 0, 'r0').hands[1]).toEqual(start({}).hands[1])
  })

  it('出 0：所有人把手牌传给下家，跟着出牌方向，跳过离开的人', () => {
    const s = start({ zero: 'pass' })
    expect(counts(play(s, 0, 'r0'))).toEqual([5, 3, 1, 2])
    expect(counts(play({ ...s, direction: -1 }, 0, 'r0'))).toEqual([1, 2, 5, 3])
    const gone = { ...s, left: [false, true, false, false], hands: s.hands.map((h, i) => (i === 1 ? [] : h)) }
    expect(counts(play(gone, 0, 'r0'))).toEqual([5, 0, 3, 2])
  })

  it('出 0 和一个人换', () => {
    expect(counts(play(start({ zero: 'swap' }), 0, 'r0', { target: 1 }))).toEqual([1, 3, 2, 5])
  })

  it('最后一张是 7 或 0：直接赢，不用选人，不换牌', () => {
    for (const code of ['r7', 'r0']) {
      const s = play(start({ seven: 'must', zero: 'pass' }, code), 0, code)
      expect([s.result, counts(s)]).toEqual([{ winners: [0] }, [0, 1, 2, 5]])
    }
    expect(rules.view(start({ seven: 'must' }, 'r7'), 0).swaps).toEqual({})
  })

  it('一次出两张 7 只换一次', () => {
    const s = start({ seven: 'must', multi: 'number' }, 'r7 b7 r1')
    expect(counts(play(s, 0, 'r7', { more: 'b7', target: 3 }))).toEqual([5, 1, 2, 1])
  })

  it('抢出 7 也要换', () => {
    const base = table({
      hands: ['r7 r1 r2', 'y1 y2', 'r7 b1 b2 b3'],
      top: 'r5',
      options: { seven: 'must', jumpIn: 'colored' },
    })
    const s = play(base, 0, 'r7', { target: 1 })
    expect(errorOf(s, 2, { type: 'jump', card: held(s, 2, 'r7') })).toBe('bad_target')
    expect(counts(jump(s, 2, 'r7', { target: 0 }))).toEqual([3, 2, 2])
  })

  it('换到一张牌的人要喊，不喊能被抓；出牌时喊的是自己换到的那一张', () => {
    const given = play(start({ seven: 'must' }, 'r7 r1'), 0, 'r7', { target: 3 })
    expect(given.exposed).toEqual([3])
    expect(play(start({ seven: 'must' }, 'r7 r1'), 0, 'r7', { target: 3, uno: true }).exposed).toEqual([3])
    expect(play(start({ seven: 'must' }), 0, 'r7', { target: 1 }).exposed).toEqual([0])
    expect(play(start({ seven: 'must' }), 0, 'r7', { target: 1, uno: true }).exposed).toEqual([])
  })

  it('传牌后几个人都剩一张：一次全抓；自己补喊只保住自己', () => {
    const base = table({ hands: ['r0 r1', 'y1', 'y2 y3', 'y4'], top: 'r5', options: { zero: 'pass' } })
    const s = play(base, 0, 'r0')
    expect([...s.exposed].sort()).toEqual([0, 1, 2])
    const caught = act(s, 3, { type: 'catch' })
    expect(counts(caught.state)).toEqual([3, 3, 3, 2])
    expect(caught.events.filter((e) => e.type === 'caught')).toHaveLength(3)
    // 自己也漏喊的人能抓别人，但自己还可以被抓
    const bySelf = act(s, 1, { type: 'catch' }).state
    expect([bySelf.exposed, counts(bySelf)]).toEqual([[1], [3, 1, 3, 2]])
    const saved = act(s, 1, { type: 'uno' }).state
    expect([...saved.exposed].sort()).toEqual([0, 2])
  })

  it('换牌后，每个人只看得到自己的新手牌', () => {
    const s = start({ seven: 'must' })
    const { state, events } = act(s, 0, move(s, 0, 'play', 'r7', { target: 2 }))
    expect(
      rules
        .view(state, 0)
        .hand.map((c) => c.id)
        .sort(),
    ).toEqual([...s.hands[2]!].sort())
    for (const viewer of [1, 'spectator'] as const)
      expect(JSON.stringify(events.map((e) => rules.redact(e, viewer)))).not.toContain(`"id":${s.hands[2]![0]},`)
  })
})

describe('发牌和两副牌', () => {
  const deal = (seatCount: number, options: Partial<UnoOptions>) =>
    rules.setup({ seatCount, options: rules.parseOptions(options) }, { now: T0, rng: createRng([5, 6, 7, 8]) }).state
  const total = (s: UnoState) => s.drawPile.length + s.discard.length + s.hands.flat().length

  it('按约定的张数发，开第二局也一样', () => {
    const s = deal(4, { handSize: 5, firstCard: 'number', target: 200 })
    expect(counts(s)).toEqual([5, 5, 5, 5])
    const over: UnoState = { ...s, phase: { kind: 'roundOver', winner: 0, points: 1 } }
    expect(counts(rules.timeout(over, ctx()).state)).toEqual([5, 5, 5, 5])
  })

  it('两副牌共 216 张，编号不重复，每种牌都是两倍', () => {
    const s = deal(4, { decks: 2 })
    const all = [...s.drawPile, ...s.discard, ...s.hands.flat()]
    expect([total(s), new Set(all).size, rules.view(s, 0).decks]).toEqual([216, 216, 2])
    expect(all.filter((id) => cardOf(id).face.kind === 'wild4')).toHaveLength(8)
  })

  it('一副不够发时自动用两副', () => {
    // 默认规则下 10 个人还是一副
    expect(total(deal(10, {}))).toBe(108)
    expect(total(deal(7, { handSize: 10 }))).toBe(108)
    expect(total(deal(8, { handSize: 10 }))).toBe(216)
  })
})

it('新的操作只保留认识的字段，格式不对就拒绝', () => {
  expect(rules.parseAction({ type: 'play', card: 1, more: [2, 3], target: 0, hack: 1 })).toEqual({
    type: 'play',
    card: 1,
    more: [2, 3],
    target: 0,
  })
  expect(rules.parseAction({ type: 'jump', card: 1, more: [2], uno: true })).toEqual({
    type: 'jump',
    card: 1,
    uno: true,
  })
  for (const bad of [
    { type: 'jump' },
    { type: 'jump', card: -1 },
    { type: 'play', card: 1, more: 2 },
    { type: 'play', card: 1, more: ['2'] },
    { type: 'play', card: 1, more: Array(17).fill(2) },
    { type: 'play', card: 1, target: '0' },
    { type: 'play', card: 1, target: -1 },
  ])
    expect(rules.parseAction(bad)).toBeNull()
})
