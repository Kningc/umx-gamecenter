import { describe, expect, it } from 'vitest'
import { createRng } from '../../engine/rng.ts'
import type { Seat } from '../../engine/types.ts'
import { cardOf } from './cards.ts'
import type { UnoOptions } from './options.ts'
import { unoRules as rules, type UnoState } from './rules.ts'
import { act, counts, ctx, errorOf, held, play, T0, table } from './testkit.ts'

// ---- 每一项 ----

const playError = (s: UnoState, seat: Seat, code: string) =>
  errorOf(s, seat, { type: 'play', card: held(s, seat, code), color: 'red' })
const penaltyOf = (s: UnoState) => (s.phase.kind === 'penalty' ? s.phase.count : null)

describe('叠加', () => {
  const start = (stack: UnoOptions['stack'], hand1 = 'b+2 r+2 W4 r3 b9') =>
    table({ hands: ['r+2 W4 r1 r2', hand1, 'g+2 r4 r6', 'r7 r8 r9'], top: 'r5', options: { stack } })

  it('张数累加给下一家，接不住的人全摸并失去回合', () => {
    let s = play(start('same'), 0, 'r+2')
    expect([s.turn, penaltyOf(s), counts(s)]).toEqual([1, 2, [3, 5, 3, 3]])
    s = play(s, 1, 'b+2')
    expect([s.turn, penaltyOf(s), s.color]).toEqual([2, 4, 'blue'])
    s = play(s, 2, 'g+2')
    const done = act(s, 3, { type: 'accept' })
    expect([done.state.turn, done.state.phase.kind, counts(done.state)]).toEqual([0, 'turn', [3, 4, 2, 9]])
    expect(done.events).toContainEqual(expect.objectContaining({ type: 'drew', seat: 3, reason: 'draw2' }))
  })

  it('手里有罚牌也可以不叠；不能改出普通牌，也不能去摸牌', () => {
    const s = play(start('any'), 0, 'r+2')
    expect(playError(s, 1, 'r3')).toBe('cannot_answer')
    expect(errorOf(s, 1, { type: 'draw' })).toBe('bad_phase')
    expect(errorOf(s, 2, { type: 'accept' })).toBe('not_your_turn')
    expect(counts(act(s, 1, { type: 'accept' }).state)).toEqual([3, 7, 3, 3])
  })

  // 1 号手里有：蓝 +2、红 +2、+4。选的颜色是红
  it.each<[UnoOptions['stack'], string[], string[]]>([
    ['same', ['b+2', 'r+2'], ['W4']],
    ['up', ['b+2', 'r+2', 'W4'], ['W4']],
    ['color', ['b+2', 'r+2', 'W4'], ['r+2', 'W4']],
    ['any', ['b+2', 'r+2', 'W4'], ['b+2', 'r+2', 'W4']],
  ])('%s：+2 上能接 %j，+4 上能接 %j', (stack, onDraw2, onWild4) => {
    const all = ['b+2', 'r+2', 'W4']
    const base = start(stack)
    const allowed = (s: UnoState) => all.filter((code) => playError(s, 1, code) === null)
    expect(allowed(play(base, 0, 'r+2'))).toEqual(onDraw2)
    expect(allowed(play(base, 0, 'W4', { color: 'red' }))).toEqual(onWild4)
    // 亮出来的牌和服务器允许的一致
    const s = play(base, 0, 'r+2')
    expect(new Set(rules.view(s, 1).playable)).toEqual(new Set(onDraw2.map((code) => held(s, 1, code))))
  })

  it('+4 压在 +2 上：共 6 张，由叠的人选颜色，不能再质疑', () => {
    const s = play(play(start('up'), 0, 'r+2'), 1, 'W4', { color: 'green' })
    expect([s.turn, penaltyOf(s), s.color]).toEqual([2, 6, 'green'])
    expect(rules.view(s, 2).phase).toMatchObject({ canChallenge: false })
    expect(errorOf(s, 2, { type: 'challenge' })).toBe('cannot_challenge')
    expect(playError(s, 2, 'g+2')).toBe('cannot_answer')
  })

  it('第一张 +4 还是可以质疑；质疑的张数照旧', () => {
    const s = play(start('same'), 0, 'W4', { color: 'red' })
    expect(rules.view(s, 1).phase).toMatchObject({ canChallenge: true })
    expect(counts(act(s, 1, { type: 'challenge' }).state)).toEqual([7, 5, 3, 3])
  })

  it('最后一张是 +2：累计的罚牌都由下家摸，计入分数，不能再叠', () => {
    const base = table({ hands: ['r+2 r1 r2', 'b+2', 'g+2 r4'], top: 'r5', options: { stack: 'same' } })
    const s = play(play(base, 0, 'r+2'), 1, 'b+2')
    expect(s.result).toEqual({ winners: [1] })
    expect(counts(s)).toEqual([2, 0, 6])
  })

  it('叠加后只剩一张，也要喊 UNO', () => {
    const base = table({ hands: ['r+2 r1 r2', 'b+2 r3', 'r4 r6'], top: 'r5', options: { stack: 'same' } })
    const s = play(base, 0, 'r+2')
    expect(play(s, 1, 'b+2').exposed).toEqual([1])
    expect(play(s, 1, 'b+2', { uno: true }).exposed).toEqual([])
  })

  it('超时算接受', () => {
    const s = play(play(start('same'), 0, 'r+2'), 1, 'b+2')
    const after = rules.timeout(s, ctx(s.deadline)).state
    expect([after.turn, counts(after)]).toEqual([3, [3, 4, 7, 3]])
  })

  it('推罚牌的人离开：不能再质疑，但还能接着叠；被罚的人离开：罚牌作废', () => {
    const s = play(start('same'), 0, 'W4', { color: 'red' })
    const byLeft = rules.leave(s, 0, ctx()).state
    expect([byLeft.turn, penaltyOf(byLeft)]).toEqual([1, 4])
    expect(errorOf(byLeft, 1, { type: 'challenge' })).toBe('cannot_challenge')
    expect(penaltyOf(play(byLeft, 1, 'W4', { color: 'blue' }))).toBe(8)
    const targetLeft = rules.leave(s, 1, ctx()).state
    expect([targetLeft.turn, targetLeft.phase.kind, counts(targetLeft)]).toEqual([2, 'turn', [3, 0, 3, 3]])
  })
})

describe('跳过、反转挡罚牌', () => {
  const start = (deflect: UnoOptions['deflect'], top = 'r+2') => {
    const base = table({
      hands: ['r+2 W4 r1 r2', 'rR rS bR bS r3', 'r4 r6 b+2', 'r7 r8 r9'],
      top: 'r5',
      options: { deflect },
    })
    return play(base, 0, top, top === 'W4' ? { color: 'red' } : {})
  }

  it('反转：罚牌弹回上家，方向也变', () => {
    const s = play(start('reverse'), 1, 'rR')
    expect([s.turn, s.direction, penaltyOf(s)]).toEqual([0, -1, 2])
    const done = act(s, 0, { type: 'accept' }).state
    expect([done.turn, counts(done)]).toEqual([3, [5, 4, 3, 3]])
  })

  it('挡开后告诉大家罚牌轮到谁；正常出罚牌时不用说', () => {
    const base = start('both')
    const { events } = act(base, 1, { type: 'play', card: held(base, 1, 'rS') })
    expect(events).toContainEqual({ type: 'penaltyPassed', seat: 2, count: 2 })
    const first = table({ hands: ['r+2 r1 r2', 'r3'], top: 'r5', options: { deflect: 'both' } })
    const opening = act(first, 0, { type: 'play', card: held(first, 0, 'r+2') })
    expect(opening.events.map((e) => e.type)).toEqual(['played'])
  })

  it('跳过：罚牌推给下家', () => {
    const s = play(start('both'), 1, 'rS')
    expect([s.turn, s.direction, penaltyOf(s)]).toEqual([2, 1, 2])
  })

  it.each<[UnoOptions['deflect'], string[]]>([
    ['none', []],
    ['reverse', ['rR']],
    ['both', ['rR', 'rS']],
  ])('%s：能挡的是 %j，颜色不同的不行', (deflect, expected) => {
    // 不能挡时，+2 会直接罚掉，所以看 +4 之后的反应
    const s = start(deflect, 'W4')
    expect(['rR', 'rS', 'bR', 'bS'].filter((code) => playError(s, 1, code) === null)).toEqual(expected)
  })

  it('+4 之后看指定的颜色；挡开以后不能再质疑', () => {
    const base = table({ hands: ['W4 r1 r2', 'gR r3 r8', 'r4 r6'], top: 'r5', options: { deflect: 'both' } })
    const s = play(play(base, 0, 'W4', { color: 'green' }), 1, 'gR')
    expect([s.turn, penaltyOf(s), rules.view(s, 0).phase]).toEqual([
      0,
      4,
      { kind: 'penalty', by: 1, count: 4, until: null, canChallenge: false },
    ])
  })

  it('只剩两人时，跳过和反转都把罚牌推回给对方', () => {
    for (const code of ['rR', 'rS']) {
      const base = table({ hands: ['r+2 r1 r2', 'rR rS r3'], top: 'r5', options: { deflect: 'both' } })
      const s = play(play(base, 0, 'r+2'), 1, code)
      expect([s.turn, penaltyOf(s)]).toEqual([0, 2])
    }
  })

  it('最后一张是反转：罚牌弹回去，照样要摸', () => {
    const base = table({ hands: ['r+2 r1 r2', 'rR', 'r4 r6'], top: 'r5', options: { deflect: 'reverse' } })
    const s = play(play(base, 0, 'r+2'), 1, 'rR')
    expect([s.result, counts(s)]).toEqual([{ winners: [1] }, [4, 0, 2]])
  })

  it('可以和叠加接着用', () => {
    const base = table({
      hands: ['r+2 b+2 r1 r2', 'rR r3 r8', 'r4 r6'],
      top: 'r5',
      options: { deflect: 'both', stack: 'same' },
    })
    const s = play(play(play(base, 0, 'r+2'), 1, 'rR'), 0, 'b+2')
    expect([s.turn, s.direction, penaltyOf(s)]).toEqual([2, -1, 4])
  })
})

describe('+4 的限制', () => {
  const start = (wild4: UnoOptions['wild4'], hand = 'r1 b2') =>
    table({ hands: [`W4 ${hand}`, 'r3 r4', 'r6 r7'], top: 'r5', options: { wild4 } })

  it('随便出：下家直接摸四张，不能质疑，也不提示风险', () => {
    const s = play(start('free'), 0, 'W4', { color: 'red' })
    expect([s.turn, s.phase.kind, counts(s)]).toEqual([2, 'turn', [2, 6, 2]])
    expect(rules.view(start('free'), 0).wild4Risky).toBe(false)
  })

  it('有同色牌就打不出去；没有时能出，不能质疑', () => {
    expect(playError(start('strict'), 0, 'W4')).toBe('wild4_not_allowed')
    expect(rules.view(start('strict'), 0).playable).not.toContain(held(start('strict'), 0, 'W4'))
    expect(counts(play(start('strict', 'b1 b2'), 0, 'W4', { color: 'red' }))).toEqual([2, 6, 2])
  })

  it('有同色牌时，摸到 +4 也打不出去；叠加时不受限制', () => {
    const drawn = table({ hands: ['r1 b2', 'r3'], top: 'r5', draw: 'W4', options: { wild4: 'strict' } })
    expect(act(drawn, 0, { type: 'draw' }).state.turn).toBe(1)
    const stacking = table({
      hands: ['r+2 b1 b2', 'W4 r3 r4', 'r6'],
      top: 'r5',
      options: { wild4: 'strict', stack: 'up' },
    })
    expect(penaltyOf(play(play(stacking, 0, 'r+2'), 1, 'W4', { color: 'red' }))).toBe(6)
  })
})

describe('罚完还能出牌', () => {
  const options = { playAfterPenalty: true }

  it('摸完 +2，回合还是他的', () => {
    const s = play(table({ hands: ['r+2 r1 r2', 'r3', 'r4'], top: 'r5', options }), 0, 'r+2')
    expect([s.turn, s.phase.kind, counts(s)]).toEqual([1, 'turn', [2, 3, 1]])
    expect(play(s, 1, 'r3').turn).toBe(2)
  })

  it('接受 +4、质疑失败也一样', () => {
    const s = play(table({ hands: ['W4 b1 b2', 'r3', 'r4'], top: 'r5', options }), 0, 'W4', { color: 'red' })
    for (const [type, cards] of [
      ['accept', 5],
      ['challenge', 7],
    ] as const) {
      const after = act(s, 1, { type }).state
      expect([after.turn, after.phase.kind, counts(after)[1]]).toEqual([1, 'turn', cards])
    }
  })

  it('超时的人不再等他出牌', () => {
    const s = play(table({ hands: ['W4 b1 b2', 'r3', 'r4'], top: 'r5', options }), 0, 'W4', { color: 'red' })
    expect(rules.timeout(s, ctx(s.deadline)).state.turn).toBe(2)
  })
})

describe('摸到能出为止', () => {
  const start = (draw: UnoOptions['draw'], cards: string) =>
    table({ hands: ['b1 b2', 'r3'], top: 'r5', draw: cards, options: { draw } })

  it('一直摸到能出的那张，只能出那一张，或者留下', () => {
    const s = act(start('until', 'b3 b4 g6 g7 g8 g9 r9'), 0, { type: 'draw' })
    expect(s.events).toHaveLength(1)
    expect([s.state.turn, s.state.phase, counts(s.state)]).toEqual([
      0,
      { kind: 'drawn', card: held(s.state, 0, 'r9') },
      [9, 1],
    ])
    expect(act(s.state, 0, { type: 'pass' }).state.turn).toBe(1)
  })

  it('最多 5 张：摸满还是不能出，就轮到下家；提前摸到就停', () => {
    const full = act(start('five', 'b3 b4 g6 g7 g8 r9'), 0, { type: 'draw' }).state
    expect([full.turn, counts(full)]).toEqual([1, [7, 1]])
    const early = act(start('five', 'b3 r9'), 0, { type: 'draw' }).state
    expect([early.phase.kind, counts(early)]).toEqual(['drawn', [4, 1]])
  })

  it('中途牌堆空了，把弃牌洗回去接着摸；全摸完了就停', () => {
    const base = start('until', 'b3')
    const top = base.discard[0]!
    const only = base.drawPile.at(-1)!
    const blues = base.drawPile.filter(
      (id) => id !== only && cardOf(id).color === 'blue' && cardOf(id).face.kind !== 'number',
    )
    const rest = base.drawPile.filter((id) => id !== only && !blues.includes(id))
    const s: UnoState = {
      ...base,
      drawPile: [only],
      discard: [...blues, top],
      hands: [base.hands[0]!, [...base.hands[1]!, ...rest]],
    }
    const after = act(s, 0, { type: 'draw' })
    expect(after.events[0]).toEqual({ type: 'reshuffled' })
    expect([after.state.turn, after.state.hands[0]!.length]).toEqual([1, 2 + 1 + blues.length])
  })

  it('超时只摸一张，不惩罚掉线的人', () => {
    const s = start('until', 'b3 b4 g6 r9')
    expect(counts(rules.timeout(s, ctx(s.deadline)).state)).toEqual([3, 1])
  })

  it('其他人只看到张数', () => {
    const { events } = act(start('until', 'b3 b4 r9'), 0, { type: 'draw' })
    expect(rules.redact(events[0]!, 1)).toEqual({ type: 'drew', seat: 0, reason: 'turn', count: 3, cards: null })
  })
})

describe('必须出牌', () => {
  it('摸到能出的必须打出；超时算留下', () => {
    const base = table({ hands: ['b1 b2', 'r3'], top: 'r5', draw: 'r9', options: { mustPlayDrawn: true } })
    const s = act(base, 0, { type: 'draw' }).state
    expect(rules.view(s, 0).canPass).toBe(false)
    expect(errorOf(s, 0, { type: 'pass' })).toBe('must_play')
    expect(play(s, 0, 'r9').turn).toBe(1)
    expect(rules.timeout(s, ctx(s.deadline)).state.turn).toBe(1)
  })

  it('摸到 +4 但出了会违规时，可以留下', () => {
    const drawn = (hand: string, wild4: UnoOptions['wild4']) =>
      act(table({ hands: [hand, 'r3'], top: 'r5', draw: 'W4', options: { mustPlayDrawn: true, wild4 } }), 0, {
        type: 'draw',
      }).state
    expect(rules.view(drawn('r1 b2', 'challenge'), 0).canPass).toBe(true)
    expect(rules.view(drawn('b1 b2', 'challenge'), 0).canPass).toBe(false)
    expect(rules.view(drawn('r1 b2', 'free'), 0).canPass).toBe(false)
  })

  it('能不能留下、能不能摸，只告诉轮到的人', () => {
    const s = act(table({ hands: ['b1 b2', 'r3'], top: 'r5', draw: 'r9' }), 0, { type: 'draw' }).state
    expect(rules.view(s, 0).canPass).toBe(true)
    const waiting = table({ hands: ['b1 b2', 'r3'], top: 'r5' })
    expect(rules.view(waiting, 0).canDraw).toBe(true)
    for (const viewer of [1, 'spectator'] as const) {
      expect(rules.view(s, viewer).canPass).toBe(false)
      expect(rules.view(waiting, viewer).canDraw).toBe(false)
    }
  })

  it('手里有能出的就不能摸；没有才能摸。别人看不出来', () => {
    const start = (hand: string) => table({ hands: [hand, 'r3'], top: 'r5', options: { mustPlay: true } })
    expect(errorOf(start('r1 b2'), 0, { type: 'draw' })).toBe('must_play')
    expect(rules.view(start('r1 b2'), 0).canDraw).toBe(false)
    expect(errorOf(start('b1 b2'), 0, { type: 'draw' })).toBeNull()
    expect(rules.view(start('b1 b2'), 0).canDraw).toBe(true)
    expect(rules.view(start('r1 b2'), 1)).toEqual({ ...rules.view(start('b1 b2'), 1), drawPileCount: 104 })
  })

  it('只剩一张不能用来结束的牌时，可以摸', () => {
    const s = table({ hands: ['rS', 'r3'], top: 'r5', options: { mustPlay: true, lastCard: 'number' } })
    expect(errorOf(s, 0, { type: 'draw' })).toBeNull()
  })
})

describe('漏喊 UNO', () => {
  const start = (unoPenalty: number) =>
    play(table({ hands: ['r1 b2', 'r3 r4'], top: 'r5', options: { unoPenalty } }), 0, 'r1')

  it('按约定的张数罚', () => {
    expect(counts(act(start(4), 1, { type: 'catch' }).state)[0]).toBe(5)
    expect(counts(act(start(7), 1, { type: 'catch' }).state)[0]).toBe(8)
  })

  it('约定不用喊时，没人能抓', () => {
    expect(start(0).exposed).toEqual([])
    expect(errorOf(start(0), 1, { type: 'catch' })).toBe('nobody_to_catch')
  })
})

describe('最后一张', () => {
  it.each<[UnoOptions['lastCard'], string[]]>([
    ['any', ['r1', 'rS', 'rR', 'r+2', 'W', 'W4']],
    ['colored', ['r1', 'rS', 'rR', 'r+2']],
    ['numberOrDraw', ['r1', 'r+2', 'W4']],
    ['number', ['r1']],
  ])('%s：能用来结束的是 %j', (lastCard, expected) => {
    const all = ['r1', 'rS', 'rR', 'r+2', 'W', 'W4']
    const start = (code: string) => table({ hands: [code, 'r3 r4'], top: 'r5', options: { lastCard } })
    expect(all.filter((code) => playError(start(code), 0, code) === null)).toEqual(expected)
    for (const code of all) expect(rules.view(start(code), 0).playable).toHaveLength(expected.includes(code) ? 1 : 0)
  })

  it('打不出去时说明原因，可以摸牌；手里不止一张时不受限制', () => {
    const s = table({ hands: ['rS', 'r3 r4'], top: 'r5', draw: 'b7', options: { lastCard: 'number' } })
    expect(playError(s, 0, 'rS')).toBe('last_card_not_allowed')
    const drew = act(s, 0, { type: 'draw' }).state
    expect(play({ ...drew, turn: 0 }, 0, 'rS').hands[0]).toHaveLength(1)
  })

  it('被罚时也一样：不能用最后一张功能牌挡罚牌来结束', () => {
    const options = { stack: 'same', deflect: 'both', lastCard: 'number' } as const
    const s = play(table({ hands: ['r+2 r1 r2', 'r+2', 'r4'], top: 'r5', options }), 0, 'r+2')
    expect(playError(s, 1, 'r+2')).toBe('last_card_not_allowed')
  })
})

describe('第一张翻出功能牌', () => {
  /** 用很多种子开局，按首张的种类归类 */
  function openings(firstCard: UnoOptions['firstCard']) {
    const byKind = new Map<string, UnoState>()
    for (let seed = 1; seed <= 400; seed++) {
      const rng = createRng([seed, 8, 8, 8])
      const { state } = rules.setup({ seatCount: 4, options: rules.parseOptions({ firstCard }) }, { now: T0, rng })
      byKind.set(cardOf(state.discard[0]!).face.kind, state)
    }
    return byKind
  }

  it('不生效：都由庄家的下一家先出，没人多摸；万能牌仍要先选颜色', () => {
    const all = openings('plain')
    expect([...all.keys()].sort()).toEqual(['draw2', 'number', 'reverse', 'skip', 'wild'])
    for (const [kind, s] of all) {
      expect([s.turn, s.direction, counts(s)]).toEqual([(s.dealer + 1) % 4, 1, [7, 7, 7, 7]])
      expect(s.phase.kind).toBe(kind === 'wild' ? 'color' : 'turn')
    }
  })

  it('重翻：首张一定是数字牌', () => {
    expect([...openings('number').keys()]).toEqual(['number'])
  })
})

it('两人时反转没有效果：轮到对方', () => {
  const s = table({ hands: ['rR r1 r2', 'r3'], top: 'r5', options: { reverseTwo: 'none' } })
  expect(play(s, 0, 'rR').turn).toBe(1)
  expect(play(table({ hands: ['rS r1 r2', 'r3'], top: 'r5', options: { reverseTwo: 'none' } }), 0, 'rS').turn).toBe(0)
})

it('被罚的人有没有应对的牌，别人看不出来', () => {
  const options = { stack: 'any', deflect: 'both' } as const
  const facing = (hand: string) => play(table({ hands: ['r+2 r1 r2', hand, 'r4'], top: 'r5', options }), 0, 'r+2')
  for (const viewer of [0, 2, 'spectator'] as const)
    expect(rules.view(facing('rR b+2'), viewer)).toEqual(rules.view(facing('b1 b2'), viewer))
})
