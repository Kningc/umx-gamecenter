import { describe, expect, it } from 'vitest'
import { createRng } from '../../engine/rng.ts'
import { testGameContract } from '../../engine/testkit.ts'
import type { Seat } from '../../engine/types.ts'
import { type Color, cardOf, DARK_COLORS, FLIP_DECK, type Kind, pointsOf } from './cards.ts'
import type { UnoOptions } from './options.ts'
import { unoRules as rules, type UnoState } from './rules.ts'
import {
  act,
  backId,
  counts,
  ctx,
  errorOf,
  held,
  hiddenVariants,
  invariant,
  jump,
  move,
  parseCard,
  play,
  randomPlayer,
  T0,
  table,
  withBack,
} from './testkit.ts'

// 翻转牌组：每张牌有正反两面

testGameContract(rules, {
  pick: randomPlayer,
  hiddenVariants,
  invariant,
  games: 3,
  seats: [2, 6],
  maxSteps: 300_000,
  options: { deck: 'flip' },
})

const penaltyOf = (s: UnoState) => (s.phase.kind === 'penalty' ? s.phase.count : null)
const playError = (s: UnoState, seat: Seat, code: string, color: Color = 'pink') =>
  errorOf(s, seat, { type: 'play', card: held(s, seat, code), color })
const setup = (options: Partial<UnoOptions>, seed = 1, seatCount = 4) =>
  rules.setup(
    { seatCount, options: rules.parseOptions({ deck: 'flip', ...options }) },
    { now: T0, rng: createRng([seed, 8, 8, 8]) },
  ).state

describe('牌组', () => {
  it('两面各 112 张，数量和说明书一致', () => {
    const count = (side: 'light' | 'dark', kind: Kind) => FLIP_DECK[side].filter((c) => c.face.kind === kind).length
    for (const side of ['light', 'dark'] as const) {
      expect(FLIP_DECK[side]).toHaveLength(112)
      expect(count(side, 'number')).toBe(72)
      expect(FLIP_DECK[side].some((c) => c.face.kind === 'number' && c.face.value === 0)).toBe(false)
      for (const kind of ['reverse', 'flip'] as const) expect(count(side, kind)).toBe(8)
      expect(count(side, 'wild')).toBe(4)
    }
    expect((['draw1', 'skip', 'wild2'] as const).map((kind) => count('light', kind))).toEqual([8, 8, 4])
    expect((['draw5', 'skipAll', 'wildColor'] as const).map((kind) => count('dark', kind))).toEqual([8, 8, 4])
    expect(new Set(FLIP_DECK.dark.map((c) => c.color))).toEqual(new Set([...DARK_COLORS, null]))
  })

  it('分值按说明书', () => {
    const points = (side: 'light' | 'dark', code: string) => {
      const want = parseCard(code)
      return pointsOf(FLIP_DECK[side].find((c) => c.color === want.color && c.face.kind === want.face.kind)!)
    }
    expect(['r+1', 'rS', 'rR', 'rF', 'W', 'W2'].map((c) => points('light', c))).toEqual([10, 20, 20, 20, 40, 50])
    expect(['p+5', 'pA', 'pR', 'pF', 'W', 'WC'].map((c) => points('dark', c))).toEqual([20, 30, 20, 20, 40, 60])
  })

  it('从正面开始；正反面一一对应，每局重新配对', () => {
    const s = setup({ target: 200 })
    expect(s.flip!.side).toBe('light')
    expect(new Set(s.flip!.toDark).size).toBe(112)
    const over: UnoState = { ...s, phase: { kind: 'roundOver', winner: 0, points: 1 } }
    expect(rules.timeout(over, ctx()).state.flip!.toDark).not.toEqual(s.flip!.toDark)
    const both = setup({ decks: 2 })
    expect(both.drawPile.length + both.discard.length + both.hands.flat().length).toBe(224)
  })

  it('开局不会翻出“翻转”和万能 +2；+1 让第一家摸一张', () => {
    const kinds = new Map<string, UnoState>()
    for (let seed = 1; seed <= 300; seed++) {
      const s = setup({}, seed)
      kinds.set(cardOf(s.discard[0]!).face.kind, s)
    }
    expect([...kinds.keys()].sort()).toEqual(['draw1', 'number', 'reverse', 'skip', 'wild'])
    const s = kinds.get('draw1')!
    expect(s.hands[(s.dealer + 1) % 4]).toHaveLength(8)
    expect(s.turn).toBe((s.dealer + 2) % 4)
  })
})

describe('翻面', () => {
  const start = (options: Partial<UnoOptions> = {}) =>
    table({ hands: ['rF r1 r2', 'y1 y2', 'g1 g2'], top: 'r5', side: 'light', options })

  it('所有牌都换成另一面；最底下那张的反面成为桌面牌，颜色跟着变', () => {
    const base = start()
    const before = withBack(base, base.discard[0]!, 't7')
    const result = act(before, 0, move(before, 0, 'play', 'rF'))
    const s = result.state
    expect([s.flip!.side, s.color, s.turn]).toEqual(['dark', 'teal', 1])
    expect(cardOf(s.discard.at(-1)!)).toMatchObject({ color: 'teal', face: { kind: 'number', value: 7 } })
    expect(s.hands[1]).toEqual(before.hands[1]!.map((id) => backId(before, id)))
    expect(s.discard).toHaveLength(2)
    // 牌堆整个倒过来
    expect(s.drawPile[0]).toBe(backId(before, before.drawPile.at(-1)!))
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'flipped', side: 'dark' }))
  })

  it('再出一张“翻转”就翻回来，牌还是原来的牌', () => {
    let s = start()
    s = withBack(withBack(s, s.discard[0]!, 't7'), held(s, 1, 'y1'), 'tF')
    const dark = play(s, 0, 'rF')
    const light = play(dark, 1, 'tF')
    expect(light.flip!.side).toBe('light')
    expect(light.hands[2]).toEqual(s.hands[2])
    // 底下的牌轮流露出来：这次是第一张“翻转”的正面压在最底下
    expect(light.color).not.toBeNull()
  })

  it('翻出功能牌不生效', () => {
    for (const code of ['t+5', 'tA', 'tR', 'tF']) {
      const base = start()
      const s = play(withBack(base, base.discard[0]!, code), 0, 'rF')
      expect([s.turn, s.direction, s.phase.kind, counts(s)], code).toEqual([1, 1, 'turn', [2, 2, 2]])
    }
  })

  it('翻出万能牌：由翻面的人选这一面的颜色，再轮到下家', () => {
    const base = start()
    const s = play(withBack(base, base.discard[0]!, 'WC'), 0, 'rF')
    expect([s.turn, s.phase.kind, s.color]).toEqual([0, 'color', null])
    expect(rules.view(s, 0).phase).toEqual({ kind: 'color' })
    expect(errorOf(s, 1, { type: 'color', color: 'pink' })).toBe('not_your_turn')
    expect(errorOf(s, 0, { type: 'color', color: 'red' })).toBe('bad_color')
    const chosen = act(s, 0, { type: 'color', color: 'violet' }).state
    expect([chosen.turn, chosen.phase.kind, chosen.color]).toEqual([1, 'turn', 'violet'])
    const late = rules.timeout(s, ctx(s.deadline)).state
    expect([late.turn, DARK_COLORS.includes(late.color as 'pink')]).toEqual([1, true])
    // 选颜色的人走了，由下家选，然后下家出牌
    const left = rules.leave(s, 0, ctx()).state
    expect([left.turn, left.phase]).toEqual([1, { kind: 'color' }])
    expect(act(left, 1, { type: 'color', color: 'pink' }).state.turn).toBe(1)
  })

  it('一次出两张“翻转”等于没翻', () => {
    const base = table({ hands: ['rF bF r1', 'y1 y2'], top: 'r5', side: 'light', options: { multi: 'symbol' } })
    const s = play(base, 0, 'rF', { more: 'bF', color: 'blue' })
    expect([s.flip!.side, s.color, s.turn]).toEqual(['light', 'blue', 1])
  })

  it('最后一张是“翻转”：赢了，按翻过来的那一面算分', () => {
    let s = table({ hands: ['rF', 'y1', 'y2'], top: 'r5', side: 'light' })
    s = withBack(withBack(withBack(s, held(s, 1, 'y1'), 'WC'), held(s, 2, 'y2'), 'p+5'), s.discard[0]!, 'W')
    expect(rules.outcome(play(s, 0, 'rF'))).toEqual({ winners: [0], scores: [80, 0, 0] })
  })

  it('血战到底时用“翻转”出完，翻出万能牌由下家选颜色', () => {
    const base = table({ hands: ['rF', 'y1 y2', 'y3 y4'], top: 'r5', side: 'light', options: { playOn: true } })
    const s = play(withBack(base, base.discard[0]!, 'W'), 0, 'rF')
    expect([s.done, s.turn, s.phase]).toEqual([[0], 1, { kind: 'color' }])
  })

  it('有罚牌没结算时不能出“翻转”', () => {
    const base = table({
      hands: ['r+1 r1 r2', 'rF y1', 'g1'],
      top: 'r5',
      side: 'light',
      options: { stack: 'any', deflect: 'both' },
    })
    expect(playError(play(base, 0, 'r+1'), 1, 'rF')).toBe('cannot_answer')
  })

  it('选的颜色必须是这一面的', () => {
    const s = table({ hands: ['W r1', 'y1'], top: 'r5', side: 'light' })
    expect(playError(s, 0, 'W', 'pink')).toBe('bad_color')
    expect(playError(s, 0, 'W', 'blue')).toBeNull()
    // 经典牌组也不能选反面的颜色
    expect(playError(table({ hands: ['W r1', 'y1'], top: 'r5' }), 0, 'W', 'pink')).toBe('bad_color')
  })
})

describe('反面的功能牌', () => {
  const start = (hand: string, options: Partial<UnoOptions> = {}, others = ['p6 t1', 'p7 t2', 'p8 t3']) =>
    table({ hands: [hand, ...others], top: 'p5', side: 'dark', options })

  it('+5：下家摸五张，失去回合；正面的 +1 摸一张', () => {
    const s = play(start('p+5 p1 p2'), 0, 'p+5')
    expect([s.turn, counts(s)]).toEqual([2, [2, 7, 2, 2]])
    const light = play(table({ hands: ['r+1 r1 r2', 'y1', 'y2'], top: 'r5', side: 'light' }), 0, 'r+1')
    expect([light.turn, counts(light)]).toEqual([2, [2, 2, 1]])
  })

  it('正面的万能 +2：下家摸两张，质疑失败摸四张', () => {
    const s = table({ hands: ['W2 b1 b2', 'y1', 'y2'], top: 'r5', side: 'light' })
    const facing = play(s, 0, 'W2', { color: 'green' })
    expect([facing.color, counts(act(facing, 1, { type: 'accept' }).state)]).toEqual(['green', [2, 3, 1]])
    expect(counts(act(facing, 1, { type: 'challenge' }).state)).toEqual([2, 5, 1])
  })

  it('全员跳过：自己再出一张', () => {
    const base = start('pA p1 p2')
    const { state, events } = act(base, 0, move(base, 0, 'play', 'pA'))
    expect([state.turn, state.phase.kind, counts(state)[0]]).toEqual([0, 'turn', 2])
    expect(events).toContainEqual({ type: 'skippedAll', seat: 0 })
    // 用它出完时，轮到下家
    expect(play(start('pA', { playOn: true }), 0, 'pA').turn).toBe(1)
  })

  describe('万能抽色', () => {
    /** 牌堆里先是两张粉，再是一张青 */
    const colorStart = (hand: string, options: Partial<UnoOptions> = {}) =>
      table({
        hands: [hand, 'p6 v1', 'p7 v2'],
        top: 'p5',
        draw: 'p1 p2 t9 o1 o2 o3',
        side: 'dark',
        options,
      })

    it('下家一直摸，直到摸到指定的颜色', () => {
      const s = play(colorStart('WC o4 o5'), 0, 'WC', { color: 'teal' })
      expect(rules.view(s, 1).phase).toEqual({ kind: 'penalty', by: 0, count: 1, until: 'teal', canChallenge: true })
      const done = act(s, 1, { type: 'accept' }).state
      expect([done.turn, done.color, counts(done)]).toEqual([2, 'teal', [2, 5, 2]])
    })

    it('质疑成功：出牌的人摸到那种颜色为止；失败：自己摸到为止，再多摸两张', () => {
      const guilty = play(colorStart('WC p3 o5'), 0, 'WC', { color: 'teal' })
      const won = act(guilty, 1, { type: 'challenge' }).state
      expect([won.turn, won.phase.kind, counts(won)]).toEqual([1, 'turn', [5, 2, 2]])
      const innocent = play(colorStart('WC o4 o5'), 0, 'WC', { color: 'teal' })
      const lost = act(innocent, 1, { type: 'challenge' }).state
      expect([lost.turn, counts(lost)]).toEqual([2, [2, 7, 2]])
    })

    it('一次出两张，就要摸两轮', () => {
      const s = play(colorStart('WC WC o5', { multi: 'symbol', wild4: 'free' }), 0, 'WC', {
        more: 'WC',
        color: 'orange',
      })
      expect([s.turn, counts(s)]).toEqual([2, [1, 7, 2]])
    })

    it('摸到出局张数就停', () => {
      const many = table({
        hands: ['WC o4 o5', 'p1 p2 p3 p4 p6 p7 p8 p9 v1 v2 v3 v4 v5', 'p7 v2'],
        top: 'p5',
        draw: 'v6 v7 v8 t9',
        side: 'dark',
        options: { mercy: 15, wild4: 'free' },
      })
      const s = play(many, 0, 'WC', { color: 'teal' })
      expect([s.outs, s.turn]).toEqual([[1], 2])
      // 要摸两轮的，第一轮就出局了，第二轮不再摸
      const twice = { ...many, options: { ...many.options, wild4: 'challenge' as const } }
      const facing: UnoState = {
        ...twice,
        turn: 1,
        color: 'teal',
        phase: { kind: 'penalty', by: 0, count: 2, last: 'wildColor', guilty: false },
      }
      const out = act(facing, 1, { type: 'challenge' }).state
      expect([out.outs, counts(out)[1]]).toEqual([[1], 0])
    })

    it('牌摸光了还没有，就到此为止', () => {
      const base = colorStart('WC o4 o5', { wild4: 'free' })
      const s = play({ ...base, drawPile: base.drawPile.slice(-2) }, 0, 'WC', { color: 'pink' })
      expect(s.hands[1]!.length).toBeGreaterThan(2)
      expect(s.turn).toBe(2)
    })

    it('有同色牌就不该出：可以约定打不出去', () => {
      expect(playError(colorStart('WC p3', { wild4: 'strict' }), 0, 'WC')).toBe('wild4_not_allowed')
      expect(rules.view(colorStart('WC p3'), 0).wild4Risky).toBe(true)
    })
  })
})

describe('和村规一起用', () => {
  const answers = (side: 'light' | 'dark', options: Partial<UnoOptions>, lead: string, cards: string[]) => {
    const color: Color = side === 'light' ? 'red' : 'pink'
    const top = side === 'light' ? 'r5' : 'p5'
    const s = play(
      table({
        hands: [`${lead} ${side === 'light' ? 'y1 y2' : 'o1 o2'}`, cards.join(' '), side === 'light' ? 'y3' : 'o3'],
        top,
        side,
        options,
      }),
      0,
      lead,
      { color },
    )
    return cards.filter((code) => playError(s, 1, code, color) === null)
  }

  it.each<[UnoOptions['stack'], string[], string[]]>([
    ['same', ['b+1', 'r+1'], ['W2']],
    ['up', ['b+1', 'r+1', 'W2'], ['W2']],
    ['color', ['b+1', 'r+1', 'W2'], ['r+1', 'W2']],
    ['any', ['b+1', 'r+1', 'W2'], ['b+1', 'r+1', 'W2']],
  ])('正面叠加 %s：+1 上能接 %j，万能 +2 上能接 %j', (stack, onSmall, onBig) => {
    const cards = ['b+1', 'r+1', 'W2']
    expect(answers('light', { stack }, 'r+1', cards)).toEqual(onSmall)
    expect(answers('light', { stack }, 'W2', cards)).toEqual(onBig)
  })

  it('反面：+5 只能叠 +5，万能抽色不能叠', () => {
    expect(answers('dark', { stack: 'any' }, 'p+5', ['o+5', 'p+5', 'WC'])).toEqual(['o+5', 'p+5'])
    expect(answers('dark', { stack: 'any', deflect: 'both' }, 'WC', ['p+5', 'WC'])).toEqual([])
  })

  it('反面挡罚牌：只有同色反转能挡，全员跳过不能', () => {
    for (const lead of ['p+5', 'WC'])
      expect(answers('dark', { deflect: 'both' }, lead, ['pR', 'oR', 'pA'])).toEqual(['pR'])
    expect(answers('light', { deflect: 'both' }, 'r+1', ['rR', 'rS', 'yS'])).toEqual(['rR', 'rS'])
  })

  it('挡开万能抽色：还是摸到那种颜色为止', () => {
    const base = table({
      hands: ['WC o1 o2', 'tR t1', 'v3'],
      top: 'p5',
      draw: 'p1 t2',
      side: 'dark',
      options: { deflect: 'reverse' },
    })
    const s = play(play(base, 0, 'WC', { color: 'teal' }), 1, 'tR')
    expect([s.turn, rules.view(s, 0).phase]).toEqual([
      0,
      { kind: 'penalty', by: 1, count: 1, until: 'teal', canChallenge: false },
    ])
    expect(counts(act(s, 0, { type: 'accept' }).state)).toEqual([4, 1, 1])
  })

  it('没有任何应对的办法时直接罚，不用等', () => {
    const only = (options: Partial<UnoOptions>) =>
      play(
        table({ hands: ['WC o1 o2', 't1', 'v3'], top: 'p5', side: 'dark', options: { wild4: 'free', ...options } }),
        0,
        'WC',
        { color: 'pink' },
      ).phase.kind
    expect(only({ stack: 'any' })).toBe('turn')
    expect(only({ deflect: 'reverse' })).toBe('penalty')
    expect(only({ jumpIn: 'any' })).toBe('penalty')
  })

  it('抢出只看朝上的一面；抢万能抽色时，前一张失效', () => {
    const base = table({
      hands: ['WC o1 o2', 't1', 'WC v3 v4', 'v5'],
      top: 'p5',
      side: 'dark',
      options: { jumpIn: 'any', stack: 'any', wild4: 'free' },
    })
    const s = jump(play(base, 0, 'WC', { color: 'pink' }), 2, 'WC', { color: 'teal' })
    expect([s.turn, penaltyOf(s), s.color]).toEqual([3, 1, 'teal'])
    const five = table({
      hands: ['p+5 o1 o2', 't1', 'p+5 v3 v4', 'v5'],
      top: 'p5',
      side: 'dark',
      options: { jumpIn: 'any', stack: 'any' },
    })
    expect(penaltyOf(jump(play(five, 0, 'p+5'), 2, 'p+5'))).toBe(10)
  })

  it('抢全员跳过：抢的人再出一张', () => {
    const base = table({
      hands: ['pA o1 o2', 't1', 'pA v3 v4'],
      top: 'p5',
      side: 'dark',
      options: { jumpIn: 'colored' },
    })
    expect(jump(play(base, 0, 'pA'), 2, 'pA').turn).toBe(2)
  })

  it('“数字牌、+2、+4”包括翻转牌组里的罚牌', () => {
    const can = (code: string, side: 'light' | 'dark') => {
      const top = side === 'light' ? 'r5' : 'p5'
      const s = table({
        hands: [code, side === 'light' ? 'y1' : 'o1'],
        top,
        side,
        options: { lastCard: 'numberOrDraw' },
      })
      return playError(s, 0, code, side === 'light' ? 'red' : 'pink') === null
    }
    expect(['r+1', 'W2', 'rF', 'rS'].map((c) => can(c, 'light'))).toEqual([true, true, false, false])
    expect(['p+5', 'WC', 'pA'].map((c) => can(c, 'dark'))).toEqual([true, true, false])
  })
})

describe('谁能看到什么', () => {
  const s = table({ hands: ['r1 r2', 'y1 y2', 'g1'], top: 'r5', side: 'light' })
  const faces = (ids: number[]) =>
    ids
      .map((id) => cardOf(backId(s, id)))
      .map(({ color, face }) => JSON.stringify({ color, face }))
      .sort()

  it('看得到对手和牌堆顶朝外的一面，看不到自己的', () => {
    const view = rules.view(s, 0)
    expect(view.side).toBe('light')
    expect(view.backs![0]).toEqual([])
    for (const seat of [1, 2])
      expect(view.backs![seat]!.map((c) => JSON.stringify(c)).sort()).toEqual(faces(s.hands[seat]!))
    expect([JSON.stringify(view.drawPileBack)]).toEqual(faces(s.drawPile.slice(-1)))
    expect(rules.view(s, 'spectator').backs!.map((b) => b.length)).toEqual([2, 2, 1])
  })

  it('朝外的一面不带编号，顺序也和手牌无关', () => {
    const { backs, drawPileBack } = rules.view(s, 0)
    expect(JSON.stringify([backs, drawPileBack])).not.toContain('"id"')
    const shuffled = { ...s, hands: s.hands.map((h) => [...h].reverse()) }
    expect(rules.view(shuffled, 0).backs).toEqual(backs)
  })

  it('经典牌组没有这些', () => {
    expect(rules.view(table({ hands: ['r1', 'y1'], top: 'r5' }), 0)).toMatchObject({
      side: null,
      backs: null,
      drawPileBack: null,
    })
  })
})
